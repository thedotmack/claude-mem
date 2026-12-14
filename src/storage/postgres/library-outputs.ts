import { createHash } from 'node:crypto';
import { validateLibraryRepresentation } from '../../shared/library-representation.js';
import type { QueryResultRow } from 'pg';
import type { LibraryOutput, LibraryOutputsPayload } from '../../shared/library-outputs.js';
import { libraryFailureReason } from '../../shared/library-outputs.js';
import { libraryOutputIdentity } from '../../shared/library-output-identity.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { withPostgresTransaction, type PostgresPool, type PostgresPoolClient } from './pool.js';
import { PostgresServerSessionsRepository } from './server-sessions.js';

export interface LibraryScope { teamId: string; projectId: string }
type Session = { id: string; label: string; session_agent_id: string | null };
export class LibraryVersionConflict extends Error {}
type CatalogRow = QueryResultRow & {
  asset_id: string; server_session_id: string; producer_id: string;
  event_at: string; request_started_at: string | null; agent_id: string | null; metadata: LibraryOutput; representation_hash: string | null;
};
const sessionColumns = `s.id, COALESCE(NULLIF(s.metadata->>'project',''),s.project_id) AS label,
    s.agent_id AS session_agent_id`;

function readableSession(scope: LibraryScope, session: Session): boolean {
  const excluded = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS ?? '';
  return !isProjectExcluded(scope.projectId, excluded) && !isProjectExcluded(session.label, excluded);
}

async function lockLibraryProject(client: PostgresPoolClient, scope: LibraryScope) {
  return (await client.query<{erased_at:string | null}>(`SELECT library_erased_at_epoch AS erased_at
    FROM projects WHERE id=$1 AND team_id=$2 FOR SHARE`, [scope.projectId,scope.teamId])).rows[0];
}

/** A server without uploaded bytes can still display the producer's outcome. */
function catalogItem(row: CatalogRow) {
  const { representation, ...metadata } = row.metadata;
  return { ...metadata, occurredAtEpoch: Number(row.event_at), id: row.asset_id, producerId: row.producer_id,
    serverSessionId: row.server_session_id, agentId: row.agent_id,
    ...(row.request_started_at !== null && {requestStartedAtEpoch:Number(row.request_started_at)}),
    availability: row.representation_hash ? 'available' : metadata.availability === 'available' ? 'origin-only' : metadata.availability,
    ...(row.representation_hash && representation ? { representation } : {}),
    ...(metadata.failureCode ? {failureReason: libraryFailureReason(metadata.failureCode)} : {}) };
}

/** All access goes through the session in the authenticated team and project.
 * Metadata registration has no path into the server's generation outbox. */
export class PostgresLibraryOutputs {
  constructor(private readonly pool: PostgresPool) {}

  /** Store only the turn boundary and its privacy decision, including private
   * submissions whose prompt text was stripped at the producer. */
  async recordTurn(scope: LibraryScope, sessionId: string, startsAt: number, prompt: unknown, bindRequest = false) {
    const text = typeof prompt === 'string' ? stripMemoryTags(prompt).trim() : '';
    const digest = text ? createHash('sha256').update(text).digest('hex') : null;
    return withPostgresTransaction(this.pool, async client => {
      const project = await lockLibraryProject(client, scope);
      if (!project || (project.erased_at !== null && startsAt <= Number(project.erased_at))) return;
      const session = await client.query<Session>(`SELECT ${sessionColumns} FROM server_sessions s
        WHERE s.id=$1 AND s.project_id=$2 AND s.team_id=$3 FOR UPDATE`, [sessionId,scope.projectId,scope.teamId]);
      if (!session.rowCount) return;
      const turn = await client.query<{permitted:boolean}>(`INSERT INTO library_turn_permissions AS t
        (server_session_id,starts_at,permitted,prompt_digest) VALUES($1,$2,$3,$4)
        ON CONFLICT(server_session_id,starts_at) DO UPDATE SET
          permitted=t.permitted AND EXCLUDED.permitted AND coalesce(t.prompt_digest=EXCLUDED.prompt_digest,false),
          prompt_digest=coalesce(t.prompt_digest,EXCLUDED.prompt_digest)
        RETURNING permitted`, [sessionId,startsAt,Boolean(text),digest]);
      // An out-of-order start can invalidate the original request binding,
      // including when both requests are public. Never reattribute that file.
      await client.query(`DELETE FROM library_outputs o WHERE server_session_id=$1 AND event_at >= $2
        AND (NOT $3::boolean OR o.request_started_at IS DISTINCT FROM $2)
        AND NOT EXISTS (SELECT 1 FROM library_turn_permissions t WHERE t.server_session_id=$1
          AND t.starts_at > $2 AND t.starts_at <= o.event_at)`, [sessionId,startsAt,turn.rows[0].permitted]);
      if (bindRequest && turn.rows[0].permitted && readableSession(scope,session.rows[0])) {
        const newer = await client.query('SELECT 1 FROM library_turn_permissions WHERE server_session_id=$1 AND starts_at>$2 LIMIT 1',
          [sessionId,startsAt]);
        if (!newer.rowCount) return startsAt;
      }
    });
  }

  async register(scope: LibraryScope, payload: LibraryOutputsPayload) {
    if (payload.requestNativeId) return null; // This catalog authenticates timestamp-bound turns.
    return withPostgresTransaction(this.pool, async client => {
      const project = await lockLibraryProject(client, scope);
      if (!project) return null;
      const id = await new PostgresServerSessionsRepository(client).findIdByContentSessionId({
        ...scope, contentSessionId: payload.contentSessionId, platformSource: normalizePlatformSource(payload.platformSource),
      });
      if (!id) return null;
      const session = (await client.query<Session>(`
        SELECT ${sessionColumns} FROM server_sessions s
        WHERE s.id=$1 AND s.team_id=$2 AND s.project_id=$3 FOR SHARE OF s`, [id, scope.teamId, scope.projectId])).rows[0];
      if (!session || !readableSession(scope, session)) return null;
      const results: Array<{id: string; stored: boolean}> = [];
      for (const file of payload.files) {
        if (project.erased_at !== null && file.occurredAtEpoch <= Number(project.erased_at)) continue;
        const turn = await client.query<{permitted:boolean; starts_at:string}>(`SELECT permitted,starts_at FROM library_turn_permissions
          WHERE server_session_id=$1 AND starts_at <= $2 ORDER BY starts_at DESC LIMIT 1`, [id,file.occurredAtEpoch]);
        const binding = turn.rows[0];
        if (!binding?.permitted || (payload.requestStartedAtEpoch !== undefined &&
          payload.requestStartedAtEpoch !== Number(binding.starts_at))) continue;
        const key = libraryOutputIdentity(payload, file).id;
        const erased = await client.query('SELECT 1 FROM library_erased_outputs WHERE project_id=$1 AND asset_id=$2',
          [scope.projectId,key]);
        if (erased.rowCount) continue;
        const row = await client.query<{representation_hash:string | null}>(`
          INSERT INTO library_outputs AS o (project_id,asset_id,server_session_id,producer_id,agent_id,event_at,metadata,request_started_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
          ON CONFLICT(project_id,asset_id) DO UPDATE SET metadata=CASE
            WHEN o.representation_hash IS NOT NULL THEN o.metadata
            WHEN EXCLUDED.metadata->>'failureCode' IS NULL AND EXCLUDED.metadata->'representation' IS NULL
              AND (o.metadata ? 'failureCode' OR o.metadata ? 'representation') THEN o.metadata
            ELSE o.metadata - 'failureCode' || EXCLUDED.metadata ||
              jsonb_strip_nulls(jsonb_build_object('representation',o.metadata->'representation',
                'contentHash',o.metadata->'contentHash','occurredAtEpoch',o.event_at)) END
          WHERE o.server_session_id=EXCLUDED.server_session_id AND o.producer_id=EXCLUDED.producer_id
            AND o.request_started_at=EXCLUDED.request_started_at
            AND (o.metadata->>'contentHash' IS NULL OR EXCLUDED.metadata->>'contentHash' IS NULL
              OR o.metadata->>'contentHash'=EXCLUDED.metadata->>'contentHash')
            AND (o.metadata->'representation' IS NULL OR EXCLUDED.metadata->'representation' IS NULL
              OR o.metadata->'representation'=EXCLUDED.metadata->'representation')
          RETURNING representation_hash`, [scope.projectId, key, id, payload.originDeviceId,
          payload.agentId ?? session.session_agent_id, file.occurredAtEpoch, JSON.stringify(file),binding.starts_at]);
        if (!row.rowCount) throw new LibraryVersionConflict('Inconsistent Library output version');
        results.push({id:key, stored:row.rows[0].representation_hash !== null});
      }
      return results.length ? results : null;
    });
  }

  private async visible(scope: LibraryScope, id: string) {
    const row = (await this.pool.query<CatalogRow & Session>(`SELECT o.*, ${sessionColumns} FROM library_outputs o
      JOIN server_sessions s ON s.id=o.server_session_id AND s.project_id=o.project_id
      WHERE s.team_id=$1 AND o.project_id=$2 AND o.asset_id=$3 AND o.request_started_at IS NOT NULL`, [scope.teamId, scope.projectId, id])).rows[0];
    return row && readableSession(scope, row) ? row : null;
  }

  async detail(scope: LibraryScope, id: string) {
    const row = await this.visible(scope, id);
    return row && catalogItem(row);
  }

  async list(scope: LibraryScope, before: {at:number;id:string} | null, limit: number) {
    const items: ReturnType<typeof catalogItem>[] = [];
    // Each database read is bounded, even across excluded or private sessions.
    let position = before;
    while (items.length <= limit) {
      const rows: (CatalogRow & Session)[] = (await this.pool.query<CatalogRow & Session>(`
        SELECT o.*, ${sessionColumns} FROM library_outputs o
        JOIN server_sessions s ON s.id=o.server_session_id AND s.project_id=o.project_id
        WHERE o.project_id=$1 AND s.team_id=$2 AND o.request_started_at IS NOT NULL
          AND ($3::bigint IS NULL OR (o.event_at,o.asset_id)<($3,$4))
        ORDER BY o.event_at DESC,o.asset_id DESC LIMIT $5`,
        [scope.projectId, scope.teamId, position?.at ?? null, position?.id ?? '', limit + 1])).rows;
      for (const row of rows) if (readableSession(scope, row)) items.push(catalogItem(row));
      if (rows.length <= limit) break;
      const last = rows[rows.length - 1];
      position = { at: Number(last.event_at), id: last.asset_id };
    }
    const page = items.slice(0,limit);
    const last = page[page.length - 1];
    return {items:page, nextCursor:items.length > limit ? {at:last.occurredAtEpoch, id:last.id} : null};
  }

  async expectsBytes(scope: LibraryScope, payload: LibraryOutputsPayload): Promise<boolean> {
    if (payload.requestNativeId) return false; // This catalog authenticates timestamp-bound turns.
    const file = payload.files[0];
    const row = await this.visible(scope, libraryOutputIdentity(payload, file).id);
    return !!row && this.matchesUpload(row, file, payload.requestStartedAtEpoch);
  }

  private matchesUpload(row: CatalogRow, file: LibraryOutput, requestStartedAt?: number): boolean {
    const expected = row.metadata.representation, offered = file.representation;
    return !!expected && !!offered && row.metadata.contentHash === file.contentHash
      && Number(row.event_at) === file.occurredAtEpoch
      && (requestStartedAt === undefined || Number(row.request_started_at) === requestStartedAt)
      && expected.sha256 === offered.sha256 && expected.bytes === offered.bytes
      && expected.recipe === offered.recipe && expected.mimeType === offered.mimeType && expected.extension === offered.extension;
  }

  async attach(scope: LibraryScope, payload: LibraryOutputsPayload, bytes: Buffer): Promise<boolean> {
    if (payload.requestNativeId) return false; // This catalog authenticates timestamp-bound turns.
    const file = payload.files[0];
    const declared = file?.representation;
    if (!declared || bytes.length !== declared.bytes || createHash('sha256').update(bytes).digest('hex') !== declared.sha256
        || !validateLibraryRepresentation(bytes, declared)) return false;
    const key = libraryOutputIdentity(payload, file).id;
    return withPostgresTransaction(this.pool, async client => {
      if (!(await lockLibraryProject(client, scope))) return false;
      // The session and metadata can change between prepare and PUT.
      const row = (await client.query<CatalogRow & Session>(`SELECT o.*, ${sessionColumns} FROM library_outputs o
        JOIN server_sessions s ON s.id=o.server_session_id AND s.project_id=o.project_id
        WHERE o.project_id=$1 AND o.asset_id=$2 AND s.team_id=$3 AND o.request_started_at IS NOT NULL FOR UPDATE OF o FOR SHARE OF s`,
        [scope.projectId,key,scope.teamId])).rows[0];
      if (!row || !readableSession(scope,row) || !this.matchesUpload(row,file,payload.requestStartedAtEpoch)) return false;
      if (!row.representation_hash) {
        const hash = file.representation!.sha256;
        await client.query(`INSERT INTO library_representations (project_id,sha256,content) VALUES ($1,$2,$3)
          ON CONFLICT(project_id,sha256) DO NOTHING`, [scope.projectId,hash,bytes]);
        await client.query(`UPDATE library_outputs SET representation_hash=$1,
          metadata=metadata - 'failureCode' || '{"availability":"available"}'::jsonb
          WHERE project_id=$2 AND asset_id=$3`,
          [hash,scope.projectId,key]);
      }
      return true;
    });
  }

  async content(scope: LibraryScope, id: string) {
    const row = (await this.pool.query<CatalogRow & Session & {content:Buffer}>(`SELECT o.*, ${sessionColumns}, r.content
      FROM library_outputs o JOIN server_sessions s ON s.id=o.server_session_id AND s.project_id=o.project_id
      JOIN library_representations r ON r.project_id=o.project_id AND r.sha256=o.representation_hash
      WHERE o.project_id=$1 AND s.team_id=$2 AND o.asset_id=$3 AND o.request_started_at IS NOT NULL`, [scope.projectId,scope.teamId,id])).rows[0];
    if (!row || !readableSession(scope,row) || !row.metadata.representation) return null;
    return {bytes:row.content, representation:row.metadata.representation};
  }
}
