// SPDX-License-Identifier: Apache-2.0
//
// The Stop hook ends the session after every turn, so one session is ended many
// times. Its summary has to follow the turns after the first.

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import pg from 'pg';
import type { Job } from 'bullmq';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
  type PostgresStorageRepositories,
} from '../../../src/storage/postgres/index.js';
import { ProviderObservationGenerator } from '../../../src/server/generation/ProviderObservationGenerator.js';
import type { ServerGenerationContext } from '../../../src/server/generation/providers/shared/types.js';
import { EndSessionService } from '../../../src/server/services/EndSessionService.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { createIsolatedSchema, poolForSchema, quoteIdentifier } from '../../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.CLAUDE_MEM_TEST_POSTGRES_URL;

describe('the summary of a session with several turns', () => {
  if (!testDatabaseUrl) {
    it.skip('requires CLAUDE_MEM_TEST_POSTGRES_URL', () => {});
    return;
  }

  ModeManager.getInstance().loadMode('code');

  let pool: pg.Pool;
  let client: PostgresPoolClient;
  let schemaName: string;
  let storage: PostgresStorageRepositories;
  let teamId: string;
  let projectId: string;
  let sessionId: string;
  // BullMQ keeps a finished job for days and ignores an add() with its id.
  let bullmq: Map<string, { data: unknown; done: boolean }>;
  let reply: (steps: number[]) => string;
  let modelCalls: number;

  beforeEach(async () => {
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'cm_summary_turns');
    pool = poolForSchema(testDatabaseUrl, schemaName);
    client = await pool.connect();
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);
    const team = await storage.teams.create({ name: 'team' });
    const project = await storage.projects.create({ teamId: team.id, name: 'p' });
    teamId = team.id;
    projectId = project.id;
    sessionId = (await storage.sessions.create({ projectId, teamId })).id;
    bullmq = new Map();
    modelCalls = 0;
    reply = steps => `<summary><completed>steps ${steps.join(', ')}</completed></summary>`;
  });

  afterEach(async () => {
    await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`);
    client.release();
    await pool.end();
  });

  async function recordStep(step: number): Promise<void> {
    await storage.agentEvents.create({
      projectId, teamId, serverSessionId: sessionId, sourceAdapter: 'api',
      eventType: 'tool_use', payload: { step }, occurredAt: new Date(),
    });
  }

  function endSession() {
    return new EndSessionService({
      pool,
      resolveSummaryQueue: () => ({
        async add(id: string, data: unknown) {
          if (!bullmq.has(id)) bullmq.set(id, { data, done: false });
        },
      }),
    }).end({ sessionId, projectId, teamId });
  }

  async function runQueuedJobs(): Promise<void> {
    const generator = new ProviderObservationGenerator({
      pool,
      provider: {
        providerLabel: 'claude',
        async generate(context: ServerGenerationContext) {
          modelCalls += 1;
          const steps = context.events.map(event => (event.payload as { step: number }).step);
          return { rawText: reply(steps), providerLabel: 'claude' as const };
        },
      },
    });
    for (const [id, job] of bullmq) {
      if (job.done) continue;
      job.done = true;
      await generator.process({ id, data: job.data, discard() {} } as unknown as Job<never>).catch(() => {});
    }
  }

  async function savedSummaries(): Promise<string[]> {
    const { rows } = await client.query(`SELECT content FROM observations WHERE kind = 'summary'`);
    return rows.map(row => String(row.content).replace(/\s+/g, ' ').trim());
  }

  it('covers every turn, and is replaced instead of added to', async () => {
    // More turns than a job has attempts.
    for (let turn = 1; turn <= 5; turn += 1) {
      await recordStep(turn);
      const { outbox, enqueueState } = await endSession();
      expect({ status: outbox?.status, enqueueState }).toEqual({ status: 'queued', enqueueState: 'enqueued' });
      await runQueuedJobs();
    }

    expect(await savedSummaries()).toEqual([expect.stringContaining('steps 1, 2, 3, 4, 5')]);
    expect(modelCalls).toBe(5);
    const { rows } = await client.query(`SELECT status FROM observation_generation_jobs WHERE source_type = 'session_summary'`);
    expect(rows).toEqual([{ status: 'completed' }]);
  });

  it('is not made again when nothing happened since', async () => {
    await recordStep(1);
    await endSession();
    await runQueuedJobs();

    expect((await endSession()).outbox?.status).toBe('completed');
    await runQueuedJobs();

    expect(modelCalls).toBe(1);
  });

  it('is made for a later turn after one that failed', async () => {
    reply = () => '';
    await recordStep(1);
    await endSession();
    await runQueuedJobs();
    expect(await savedSummaries()).toEqual([]);

    reply = steps => `<summary><completed>steps ${steps.join(', ')}</completed></summary>`;
    await recordStep(2);
    await endSession();
    await runQueuedJobs();

    expect(await savedSummaries()).toEqual([expect.stringContaining('steps 1, 2')]);
  });

  it('keeps the earlier one when the model skips a later turn', async () => {
    await recordStep(1);
    await endSession();
    await runQueuedJobs();

    reply = () => '<skip_summary reason="nothing new" />';
    await recordStep(2);
    await endSession();
    await runQueuedJobs();

    expect(modelCalls).toBe(2);
    expect(await savedSummaries()).toEqual([expect.stringContaining('steps 1')]);
  });
});
