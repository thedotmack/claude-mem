// SPDX-License-Identifier: Apache-2.0

import type { JsonObject, PostgresQueryable } from './utils.js';
import {
  assertProjectOwnership,
  assertSessionOwnership,
  deterministicKey,
  newId,
  queryOne,
  toDate,
  toEpoch,
  toJsonObject
} from './utils.js';

export type ObservationGenerationJobSourceType = 'agent_event' | 'session_summary' | 'observation_reindex';
export type ObservationGenerationJobStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'cancelled';
export type ObservationGenerationJobEventType =
  | 'queued'
  | 'enqueued'
  | 'processing'
  | 'retry_scheduled'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface PostgresObservationGenerationJob {
  id: string;
  projectId: string;
  teamId: string;
  agentEventId: string | null;
  sourceType: ObservationGenerationJobSourceType;
  sourceId: string;
  serverSessionId: string | null;
  jobType: string;
  status: ObservationGenerationJobStatus;
  idempotencyKey: string;
  bullmqJobId: string | null;
  attempts: number;
  maxAttempts: number;
  nextAttemptAtEpoch: number | null;
  lockedAtEpoch: number | null;
  /** Lossless Postgres lock timestamp; JS Date truncates microseconds. */
  lockedAtToken?: string | null;
  lockedBy: string | null;
  completedAtEpoch: number | null;
  failedAtEpoch: number | null;
  cancelledAtEpoch: number | null;
  lastError: JsonObject | null;
  payload: JsonObject;
  createdAtEpoch: number;
  updatedAtEpoch: number;
}

export interface PostgresObservationGenerationJobEvent {
  id: string;
  generationJobId: string;
  eventType: ObservationGenerationJobEventType;
  statusAfter: ObservationGenerationJobStatus;
  attempt: number;
  details: JsonObject;
  createdAtEpoch: number;
}

interface JobRow {
  id: string;
  project_id: string;
  team_id: string;
  agent_event_id: string | null;
  source_type: ObservationGenerationJobSourceType;
  source_id: string;
  server_session_id: string | null;
  job_type: string;
  status: ObservationGenerationJobStatus;
  idempotency_key: string;
  bullmq_job_id: string | null;
  attempts: number;
  max_attempts: number;
  next_attempt_at: Date | null;
  locked_at: Date | null;
  locked_at_token?: string | null;
  locked_by: string | null;
  completed_at: Date | null;
  failed_at: Date | null;
  cancelled_at: Date | null;
  last_error: unknown | null;
  payload: unknown;
  created_at: Date;
  updated_at: Date;
}

interface JobEventRow {
  id: string;
  generation_job_id: string;
  event_type: ObservationGenerationJobEventType;
  status_after: ObservationGenerationJobStatus;
  attempt: number;
  details: unknown;
  created_at: Date;
}

export class PostgresObservationGenerationJobRepository {
  constructor(private client: PostgresQueryable) {}

  async create(input: {
    id?: string;
    projectId: string;
    teamId: string;
    sourceType: ObservationGenerationJobSourceType;
    sourceId: string;
    agentEventId?: string | null;
    serverSessionId?: string | null;
    jobType: string;
    status?: ObservationGenerationJobStatus;
    bullmqJobId?: string | null;
    maxAttempts?: number;
    payload?: JsonObject;
  }): Promise<PostgresObservationGenerationJob> {
    await this.validateSource(input);
    const sourceModel = normalizeSourceModel(input);
    const idempotencyKey = buildObservationGenerationJobIdempotencyKey(input);
    const row = await queryOne<JobRow>(
      this.client,
      `
        INSERT INTO observation_generation_jobs (
          id, project_id, team_id, agent_event_id, source_type, source_id,
          server_session_id, job_type, status, idempotency_key, bullmq_job_id,
          max_attempts, payload
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
        ON CONFLICT (idempotency_key) DO UPDATE SET
          -- Redelivery can link an event that arrived before its session.
          -- Generation reads this row's session, not just the repaired event.
          server_session_id = COALESCE(observation_generation_jobs.server_session_id, excluded.server_session_id),
          -- The conflicting INSERT carries a freshly generated job id in both $1
          -- and payload.generation_job_id. ON CONFLICT keeps the existing row, so
          -- $1 is discarded -- but the merge below would otherwise let the new
          -- payload overwrite generation_job_id with that discarded id, leaving
          -- the row pointing at a job that never existed. The worker resolves the
          -- job via payload.generation_job_id, so such a row can never be locked
          -- and is silently dropped. Re-pin the pointer to the surviving row.
          payload = observation_generation_jobs.payload
                    || excluded.payload
                    || jsonb_build_object('generation_job_id', observation_generation_jobs.id),
          updated_at = now()
        RETURNING *, extract(epoch from locked_at)::text AS locked_at_token
      `,
      [
        input.id ?? newId(),
        input.projectId,
        input.teamId,
        sourceModel.agentEventId,
        input.sourceType,
        input.sourceId,
        sourceModel.serverSessionId,
        input.jobType,
        input.status ?? 'queued',
        idempotencyKey,
        input.bullmqJobId ?? null,
        input.maxAttempts ?? 3,
        JSON.stringify(input.payload ?? {})
      ]
    );
    return mapJobRow(row!);
  }

  async getByIdForScope(input: {
    id: string;
    projectId: string;
    teamId: string;
    /** Hold ownership through a write transaction; use only on its client. */
    forUpdate?: boolean;
  }): Promise<PostgresObservationGenerationJob | null> {
    const row = await queryOne<JobRow>(
      this.client,
      `SELECT *, extract(epoch from locked_at)::text AS locked_at_token
       FROM observation_generation_jobs WHERE id = $1 AND project_id = $2 AND team_id = $3
       ${input.forUpdate ? 'FOR UPDATE' : ''}`,
      [input.id, input.projectId, input.teamId]
    );
    return row ? mapJobRow(row) : null;
  }

  async transitionStatus(input: {
    id: string;
    projectId: string;
    teamId: string;
    status: ObservationGenerationJobStatus;
    lockedBy?: string | null;
    lastError?: JsonObject | null;
    nextAttemptAt?: Date | null;
  }): Promise<PostgresObservationGenerationJob | null> {
    const row = await queryOne<JobRow>(
      this.client,
      `
        UPDATE observation_generation_jobs
        SET
          status = $2,
          attempts = CASE WHEN $2 = 'processing' THEN attempts + 1 ELSE attempts END,
          locked_at = CASE WHEN $2 = 'processing' THEN now() ELSE NULL END,
          locked_by = CASE WHEN $2 = 'processing' THEN $3 ELSE NULL END,
          next_attempt_at = CASE WHEN $2 = 'queued' THEN $4::timestamptz ELSE NULL::timestamptz END,
          completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE NULL END,
          failed_at = CASE WHEN $2 = 'failed' THEN now() ELSE NULL END,
          cancelled_at = CASE WHEN $2 = 'cancelled' THEN now() ELSE NULL END,
          last_error = $5::jsonb,
          updated_at = now()
        WHERE id = $1
          AND project_id = $6
          AND team_id = $7
          AND (
            (status = 'queued' AND $2 IN ('processing', 'failed', 'cancelled'))
            OR
            (status = 'processing' AND $2 IN ('queued', 'completed', 'failed', 'cancelled'))
          )
          AND ($2 <> 'processing' OR attempts < max_attempts)
          AND ($2 <> 'queued' OR attempts < max_attempts)
        RETURNING *, extract(epoch from locked_at)::text AS locked_at_token
      `,
      [
        input.id,
        input.status,
        input.lockedBy ?? null,
        input.nextAttemptAt ?? null,
        input.lastError == null ? null : JSON.stringify(input.lastError),
        input.projectId,
        input.teamId
      ]
    );
    if (row) {
      return mapJobRow(row);
    }

    const current = await queryOne<JobRow>(
      this.client,
      `SELECT *, extract(epoch from locked_at)::text AS locked_at_token
       FROM observation_generation_jobs WHERE id = $1 AND project_id = $2 AND team_id = $3`,
      [input.id, input.projectId, input.teamId]
    );
    if (!current) {
      return null;
    }
    assertValidJobStatusTransition(mapJobRow(current), input.status);
    throw new Error('observation generation job status transition was not applied');
  }

  // Ending a session again after more turns: its finished summary job runs once
  // more if events were saved since. The run needs its own BullMQ id, because
  // BullMQ keeps the finished job and ignores an add() with the same id.
  async requeueForNewSessionEvents(input: {
    id: string;
    projectId: string;
    teamId: string;
    bullmqJobId: string;
  }): Promise<PostgresObservationGenerationJob | null> {
    const row = await queryOne<JobRow>(
      this.client,
      `
        UPDATE observation_generation_jobs AS j
        SET
          status = 'queued',
          bullmq_job_id = $4,
          attempts = 0,
          completed_at = NULL,
          failed_at = NULL,
          last_error = NULL,
          updated_at = now()
        WHERE j.id = $1
          AND j.project_id = $2
          AND j.team_id = $3
          AND j.status IN ('completed', 'failed')
          AND EXISTS (
            SELECT 1 FROM agent_events e
            WHERE e.server_session_id = j.server_session_id
              AND e.project_id = j.project_id
              AND e.team_id = j.team_id
              AND e.created_at > COALESCE(j.completed_at, j.failed_at)
          )
        RETURNING *, extract(epoch from locked_at)::text AS locked_at_token
      `,
      [input.id, input.projectId, input.teamId, input.bullmqJobId]
    );
    return row ? mapJobRow(row) : null;
  }

  // Rows left in `processing` by a worker that died mid-job. Nothing else
  // moves them: lockOutbox skips a `processing` row on redelivery and retry
  // refuses one with 409. Server-wide by design.
  //
  // One statement selects and moves them, so the reclaim can't overwrite live
  // work: the rows are locked with SKIP LOCKED (a concurrent sweeper takes
  // other rows or none), and the stale predicate is re-checked under the row
  // lock, so a worker that re-locked the row in between (locked_at = now())
  // keeps it. Rows with attempts left go back to `queued`; spent ones go to
  // `failed`. Returns each moved row with the lock it was reclaimed from.
  async reclaimStaleProcessing(input: {
    staleAfterMs: number;
    limit?: number;
  }): Promise<Array<{ job: PostgresObservationGenerationJob; previousLockedBy: string | null; previousLockedAtEpoch: number | null }>> {
    const result = await this.client.query<JobRow & { previous_locked_by: string | null; previous_locked_at_epoch: string | null }>(
      `
        WITH stale AS (
          SELECT id, locked_by AS previous_locked_by, locked_at AS previous_locked_at
          FROM observation_generation_jobs
          WHERE status = 'processing'
            AND locked_at < now() - ($1::double precision * interval '1 millisecond')
          ORDER BY locked_at ASC
          LIMIT $2
          FOR UPDATE SKIP LOCKED
        )
        UPDATE observation_generation_jobs AS j
        SET
          status = CASE WHEN j.attempts >= j.max_attempts THEN 'failed' ELSE 'queued' END,
          locked_at = NULL,
          locked_by = NULL,
          next_attempt_at = NULL,
          failed_at = CASE WHEN j.attempts >= j.max_attempts THEN now() ELSE NULL END,
          last_error = CASE WHEN j.attempts >= j.max_attempts
            THEN jsonb_build_object(
              'reason', 'stale_processing_lock',
              'lockedBy', stale.previous_locked_by,
              'lockedAtEpoch', (extract(epoch from stale.previous_locked_at) * 1000)::bigint
            )
            ELSE NULL END,
          updated_at = now()
        FROM stale
        WHERE j.id = stale.id
          AND j.status = 'processing'
          AND j.locked_at < now() - ($1::double precision * interval '1 millisecond')
        RETURNING j.*, extract(epoch from j.locked_at)::text AS locked_at_token,
          stale.previous_locked_by,
          (extract(epoch from stale.previous_locked_at) * 1000)::bigint AS previous_locked_at_epoch
      `,
      [input.staleAfterMs, input.limit ?? 100]
    );
    return result.rows.map(row => ({
      job: mapJobRow(row),
      previousLockedBy: row.previous_locked_by,
      previousLockedAtEpoch: row.previous_locked_at_epoch == null ? null : Number(row.previous_locked_at_epoch),
    }));
  }

  async listByStatusForScope(input: {
    status: ObservationGenerationJobStatus;
    projectId: string;
    teamId: string;
    limit?: number;
  }): Promise<PostgresObservationGenerationJob[]> {
    const result = await this.client.query<JobRow>(
      `
        SELECT *, extract(epoch from locked_at)::text AS locked_at_token FROM observation_generation_jobs
        WHERE status = $1 AND project_id = $2 AND team_id = $3
        ORDER BY created_at ASC
        LIMIT $4
      `,
      [input.status, input.projectId, input.teamId, input.limit ?? 100]
    );
    return result.rows.map(mapJobRow);
  }

  private async validateSource(input: {
    projectId: string;
    teamId: string;
    sourceType: ObservationGenerationJobSourceType;
    sourceId: string;
    agentEventId?: string | null;
    serverSessionId?: string | null;
  }): Promise<void> {
    await assertProjectOwnership(this.client, input.projectId, input.teamId);
    if (input.sourceType === 'agent_event') {
      const eventId = input.agentEventId ?? input.sourceId;
      const row = await queryOne<{ id: string; server_session_id: string | null }>(
        this.client,
        'SELECT id, server_session_id FROM agent_events WHERE id = $1 AND project_id = $2 AND team_id = $3',
        [eventId, input.projectId, input.teamId]
      );
      if (!row || input.sourceId !== eventId) {
        throw new Error('agent_event source_id must belong to project_id and team_id');
      }
      if (input.serverSessionId) {
        await assertSessionOwnership(this.client, input.serverSessionId, input.projectId, input.teamId);
        if (row.server_session_id && row.server_session_id !== input.serverSessionId) {
          throw new Error('server_session_id must match the agent_event server_session_id');
        }
      }
      return;
    }

    if (input.sourceType === 'session_summary') {
      const sessionId = input.serverSessionId ?? input.sourceId;
      await assertSessionOwnership(this.client, sessionId, input.projectId, input.teamId);
      if (input.sourceId !== sessionId) {
        throw new Error('session_summary source_id must equal server_session_id');
      }
      return;
    }

    const observation = await queryOne<{ id: string }>(
      this.client,
      'SELECT id FROM observations WHERE id = $1 AND project_id = $2 AND team_id = $3',
      [input.sourceId, input.projectId, input.teamId]
    );
    if (!observation) {
      throw new Error('observation_reindex source_id must belong to project_id and team_id');
    }
    if (input.serverSessionId) {
      await assertSessionOwnership(this.client, input.serverSessionId, input.projectId, input.teamId);
    }
  }
}

export class PostgresObservationGenerationJobEventsRepository {
  constructor(private client: PostgresQueryable) {}

  async append(input: {
    id?: string;
    generationJobId: string;
    projectId: string;
    teamId: string;
    eventType: ObservationGenerationJobEventType;
    statusAfter: ObservationGenerationJobStatus;
    attempt?: number;
    details?: JsonObject;
  }): Promise<PostgresObservationGenerationJobEvent> {
    const row = await queryOne<JobEventRow>(
      this.client,
      `
        INSERT INTO observation_generation_job_events (
          id, generation_job_id, event_type, status_after, attempt, details
        )
        SELECT $1, jobs.id, $4, $5, $6, $7::jsonb
        FROM observation_generation_jobs jobs
        WHERE jobs.id = $2
          AND jobs.project_id = $3
          AND jobs.team_id = $8
        RETURNING observation_generation_job_events.*
      `,
      [
        input.id ?? newId(),
        input.generationJobId,
        input.projectId,
        input.eventType,
        input.statusAfter,
        input.attempt ?? 0,
        JSON.stringify(input.details ?? {}),
        input.teamId
      ]
    );
    if (!row) {
      throw new Error('generation_job_id must belong to project_id and team_id');
    }
    return mapJobEventRow(row!);
  }

  async listByJobForScope(input: {
    generationJobId: string;
    projectId: string;
    teamId: string;
  }): Promise<PostgresObservationGenerationJobEvent[]> {
    const result = await this.client.query<JobEventRow>(
      `
        SELECT events.*
        FROM observation_generation_job_events events
        INNER JOIN observation_generation_jobs jobs ON jobs.id = events.generation_job_id
        WHERE events.generation_job_id = $1 AND jobs.project_id = $2 AND jobs.team_id = $3
        ORDER BY events.created_at ASC
      `,
      [input.generationJobId, input.projectId, input.teamId]
    );
    return result.rows.map(mapJobEventRow);
  }
}

export function buildObservationGenerationJobIdempotencyKey(input: {
  teamId: string;
  projectId: string;
  sourceType: ObservationGenerationJobSourceType;
  sourceId: string;
  jobType: string;
}): string {
  return `observation_generation_job:v1:${deterministicKey([
    input.teamId,
    input.projectId,
    input.sourceType,
    input.sourceId,
    input.jobType
  ])}`;
}

function normalizeSourceModel(input: {
  sourceType: ObservationGenerationJobSourceType;
  sourceId: string;
  agentEventId?: string | null;
  serverSessionId?: string | null;
}): { agentEventId: string | null; serverSessionId: string | null } {
  if (input.sourceType === 'agent_event') {
    return { agentEventId: input.agentEventId ?? input.sourceId, serverSessionId: input.serverSessionId ?? null };
  }
  if (input.sourceType === 'session_summary') {
    return { agentEventId: null, serverSessionId: input.serverSessionId ?? input.sourceId };
  }
  return { agentEventId: null, serverSessionId: input.serverSessionId ?? null };
}

const TERMINAL_JOB_STATUSES = new Set<ObservationGenerationJobStatus>(['completed', 'failed', 'cancelled']);

const ALLOWED_JOB_TRANSITIONS: Record<ObservationGenerationJobStatus, readonly ObservationGenerationJobStatus[]> = {
  queued: ['processing', 'failed', 'cancelled'],
  processing: ['queued', 'completed', 'failed', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: []
};

function assertValidJobStatusTransition(
  current: PostgresObservationGenerationJob,
  nextStatus: ObservationGenerationJobStatus
): void {
  if (TERMINAL_JOB_STATUSES.has(current.status)) {
    throw new Error(`cannot transition observation generation job from terminal status ${current.status}`);
  }

  if (!ALLOWED_JOB_TRANSITIONS[current.status].includes(nextStatus)) {
    throw new Error(`illegal observation generation job transition from ${current.status} to ${nextStatus}`);
  }

  if (nextStatus === 'processing' && current.attempts >= current.maxAttempts) {
    throw new Error('cannot process observation generation job after max_attempts is reached');
  }

  if (nextStatus === 'queued' && current.attempts >= current.maxAttempts) {
    throw new Error('cannot retry observation generation job after max_attempts is reached');
  }
}

function mapJobRow(row: JobRow): PostgresObservationGenerationJob {
  return {
    id: row.id,
    projectId: row.project_id,
    teamId: row.team_id,
    agentEventId: row.agent_event_id,
    sourceType: row.source_type,
    sourceId: row.source_id,
    serverSessionId: row.server_session_id,
    jobType: row.job_type,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    bullmqJobId: row.bullmq_job_id,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    nextAttemptAtEpoch: toDate(row.next_attempt_at)?.getTime() ?? null,
    lockedAtEpoch: toDate(row.locked_at)?.getTime() ?? null,
    lockedAtToken: row.locked_at_token ?? null,
    lockedBy: row.locked_by,
    completedAtEpoch: toDate(row.completed_at)?.getTime() ?? null,
    failedAtEpoch: toDate(row.failed_at)?.getTime() ?? null,
    cancelledAtEpoch: toDate(row.cancelled_at)?.getTime() ?? null,
    lastError: row.last_error == null ? null : toJsonObject(row.last_error),
    payload: toJsonObject(row.payload),
    createdAtEpoch: toEpoch(row.created_at),
    updatedAtEpoch: toEpoch(row.updated_at)
  };
}

function mapJobEventRow(row: JobEventRow): PostgresObservationGenerationJobEvent {
  return {
    id: row.id,
    generationJobId: row.generation_job_id,
    eventType: row.event_type,
    statusAfter: row.status_after,
    attempt: row.attempt,
    details: toJsonObject(row.details),
    createdAtEpoch: toEpoch(row.created_at)
  };
}
