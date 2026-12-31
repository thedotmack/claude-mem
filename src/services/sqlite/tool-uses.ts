import { projectScopeSql, scopedProjects } from './project-read-keys.js';
// Durable raw tool-use rows (schema v51; platform-qualified identity v75).
//
// `pending_messages` is the GENERATION QUEUE: rows are claimed, fed to the
// observer, then deleted. Nothing durable survives it, so raw tool I/O was
// unrecoverable once an observation had been written. `tool_uses` is the
// backup/side index for that same payload — written from the SAME ingest
// choke point (`ingestObservation`), never a second capture path, so the
// transcript-watch JSONL spine stays authoritative for transcripts and this
// table stays a progressive-disclosure side index for tool bodies.
//
// Receipt freeze 2026-09-06: this table carries tool IDENTITY only. Dollars
// live on OpenRouter call-time stamps / the Receipt spend log. `or_generation_id`
// and `or_session_id` are nullable JOIN keys back to those lines — never a
// `cost_usd` / micros column here. See docs/receipt-join.md.
import { Database } from 'bun:sqlite';
import { createHash } from 'crypto';
import { logger } from '../../utils/logger.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';
import { isRecursiveMemoryTool, MCP_TOOL_CALLS_SHOWN } from '../../shared/memory-retrieval-tools.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { asMs, MILLIS_EPOCH_FLOOR } from '../telemetry/common.js';
export { isRecursiveMemoryTool } from '../../shared/memory-retrieval-tools.js';

/**
 * Soft cap per stored payload field. The Pro hook envelope already truncates
 * `tool_input` / `tool_response` to 16 KB each on the wire
 * (`cowork/PRO-ENDPOINT-SPEC.md`), but the local worker path does not, and a
 * single Read of a large file would otherwise pin megabytes into a table that
 * — unlike `pending_messages` — is never drained. 64 KB keeps the in-row shape
 * the plan asked for (no blob sidecar) while bounding growth.
 *
 * Truncated values get a `…[truncated: N bytes]` marker so a reader can tell a
 * clipped payload from one that legitimately ends there. A truncated value is
 * NOT valid JSON any more; `get_tool_uses` consumers must tolerate that.
 */
export const MAX_TOOL_PAYLOAD_BYTES = 64 * 1024;

/**
 * claude-mem's own read tools, which must never be backed up into this table.
 *
 * `get_tool_uses` RETURNS raw tool bodies. Recording its own PostToolUse would
 * store those bodies a second time, and disclosing them again would store them
 * a third — the table grows with every read instead of every tool call. The
 * other layers are gated for the same reason at a smaller scale.
 *
 * The same lightweight classifier gates hook/ingest observation generation:
 * retrieval must not create a new paid observation of its own previous output.
 * OpenClaw already drops `memory_*` before it ever reaches the worker
 * (`openclaw/src/index.ts:802`); the prefix is mirrored here so every other
 * adapter gets the same protection.
 */
export interface ToolUseRow {
  id: number;
  tool_use_id: string;
  content_session_id: string;
  memory_session_id: string | null;
  session_db_id: number | null;
  project: string;
  platform_source: string;
  tool_name: string;
  tool_input: string | null;
  tool_response: string | null;
  cwd: string | null;
  prompt_number: number | null;
  agent_type: string | null;
  agent_id: string | null;
  observation_id: number | null;
  or_generation_id: string | null;
  or_session_id: string | null;
  content_hash: string | null;
  /** `mcp__<server>__<tool>` when `tool_name` alone does not say which connected app it was (Cursor keeps the bare name). */
  mcp_tool_name: string | null;
  created_at: string;
  created_at_epoch: number;
}

/** Metadata disclosed before a caller chooses which raw tool bodies to read. */
export type ToolUseIndexRow = Pick<ToolUseRow,
  'id' | 'tool_use_id' | 'tool_name' | 'project' | 'content_session_id' |
  'memory_session_id' | 'platform_source' | 'agent_id' | 'agent_type' |
  'observation_id' | 'or_generation_id' | 'or_session_id' | 'prompt_number' |
  'created_at' | 'created_at_epoch'> & {
    tool_input_bytes: number;
    tool_response_bytes: number;
  };

export interface UpsertToolUseInput {
  toolUseId: string;
  contentSessionId: string;
  sessionDbId?: number | null;
  memorySessionId?: string | null;
  project: string;
  platformSource?: string;
  toolName: string;
  toolInput?: string | null;
  toolResponse?: string | null;
  cwd?: string | null;
  promptNumber?: number | null;
  agentType?: string | null;
  agentId?: string | null;
  orGenerationId?: string | null;
  orSessionId?: string | null;
  /** See ToolUseRow.mcp_tool_name. */
  mcpToolName?: string | null;
  createdAtEpoch?: number;
}

export interface ToolUseQueryFilters {
  project?: string;
  contentSessionId?: string;
  memorySessionId?: string;
  sessionDbId?: number;
  toolName?: string | string[];
  agentId?: string;
  platformSource?: string;
  dateStart?: number;
  dateEnd?: number;
  limit?: number;
  offset?: number;
  orderBy?: 'date_desc' | 'date_asc';
}

/**
 * UTF-8-safe byte truncation. Match the oversized-prompt guard's semantics:
 * retain only whole code points and report the original payload's byte size.
 */
export function truncatePayload(value: string, maxBytes: number = MAX_TOOL_PAYLOAD_BYTES): string {
  const byteLength = Buffer.byteLength(value, 'utf8');
  if (byteLength <= maxBytes) return value;

  // Encode only the retained prefix. Buffer.write stops before a code point
  // that cannot fit, without allocating a copy of the full tool response.
  const buf = Buffer.allocUnsafe(maxBytes);
  const end = buf.write(value, 'utf8');
  return `${buf.subarray(0, end).toString('utf8')}…[truncated: ${byteLength} bytes]`;
}

/**
 * Stable identity of the ORIGINAL (pre-truncation) payload, so a hash still
 * distinguishes two different oversized tool bodies that clip to the same
 * prefix. Same 16-hex shape as `computeObservationContentHash`.
 */
export function computeToolUseContentHash(
  toolName: string,
  toolInput: string | null | undefined,
  toolResponse: string | null | undefined
): string {
  return createHash('sha256')
    .update(toolName || '').update('\x00')
    .update(toolInput || '').update('\x00')
    .update(toolResponse || '')
    .digest('hex')
    .slice(0, 16);
}

/**
 * Creates the raw tool table and upgrades the v51 identity constraint to v75.
 * No FK on `session_db_id` / `observation_id` on purpose: a FK here would let a
 * single orphan row abort the whole constructor migration chain (#3378), and
 * `observation_id` is deliberately linked LATE (after generation), so it cannot
 * be required at insert time.
 */
export function createToolUsesSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS tool_uses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_use_id TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      memory_session_id TEXT,
      session_db_id INTEGER,
      project TEXT NOT NULL,
      platform_source TEXT NOT NULL DEFAULT '${DEFAULT_PLATFORM_SOURCE}',
      tool_name TEXT NOT NULL,
      tool_input TEXT,
      tool_response TEXT,
      cwd TEXT,
      prompt_number INTEGER,
      agent_type TEXT,
      agent_id TEXT,
      observation_id INTEGER,
      or_generation_id TEXT,
      or_session_id TEXT,
      content_hash TEXT,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL,
      UNIQUE(platform_source, content_session_id, tool_use_id)
    )
  `);

  // v75: host IDs are only unique within a platform, as sdk_sessions and the
  // committed-result marker already reflect. Rebuild the old inline UNIQUE
  // constraint while preserving every stored column, rowid and derived index.
  db.transaction(() => {
    const schema = db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_uses'")
      .get() as { sql: string };
    const oldIdentity = /UNIQUE\s*\(\s*content_session_id\s*,\s*tool_use_id\s*\)/i;
    if (!oldIdentity.test(schema.sql)) return;
    const dependents = db.query(`SELECT sql FROM sqlite_master
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`)
      .all() as Array<{ sql: string }>;
    const sequence = db.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'")
      .get() as { seq: number } | null;
    db.run(schema.sql
      .replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i, 'CREATE TABLE tool_uses_platform_new (')
      .replace(oldIdentity, 'UNIQUE(platform_source, content_session_id, tool_use_id)'));
    db.run('INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses');
    db.run('DROP TABLE tool_uses');
    db.run('ALTER TABLE tool_uses_platform_new RENAME TO tool_uses');
    // The external-content FTS table still holds exactly these same rowids.
    // Restore its triggers without replaying inserts or deleting its documents.
    for (const dependent of dependents) db.run(dependent.sql);
    if (sequence) db.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'", [sequence.seq]);
  }).immediate();

  // Which connected app a tool use belongs to when its name does not say so
  // (TeamBrain app choices). Nullable and added in place, so an older worker
  // sharing the database keeps working; no version row, like the table itself.
  const columns = db.query('PRAGMA table_info(tool_uses)').all() as Array<{ name: string }>;
  if (!columns.some(column => column.name === 'mcp_tool_name')) db.run('ALTER TABLE tool_uses ADD COLUMN mcp_tool_name TEXT');

  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)');

  // Every observation of the batch a tool use was summarized in. tool_uses.observation_id
  // keeps only the batch's first one; Endless Mode shows each of them as a timeline row.
  // The rows go with their tool use, whoever deletes it (a session delete, the retention purge).
  db.run(`
    CREATE TABLE IF NOT EXISTS tool_use_observation_batches (
      platform_source TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      tool_use_id TEXT NOT NULL,
      observation_id INTEGER NOT NULL,
      PRIMARY KEY (platform_source, content_session_id, tool_use_id, observation_id)
    ) WITHOUT ROWID
  `);
  // Reading a selected observation needs the reverse of the per-call primary key.
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_use_batches_observation_id ON tool_use_observation_batches(observation_id)');
  db.run(`
    CREATE TRIGGER IF NOT EXISTS tool_use_observation_batches_follow_tool_use
    AFTER DELETE ON tool_uses
    BEGIN
      DELETE FROM tool_use_observation_batches
      WHERE platform_source = OLD.platform_source AND content_session_id = OLD.content_session_id AND tool_use_id = OLD.tool_use_id;
    END
  `);
}

/**
 * Idempotent write. A replayed PostToolUse (hook retry, transcript re-scan)
 * carries the same `(platform_source, content_session_id, tool_use_id)` and must not duplicate;
 * it refreshes the payload instead, because the replay may be the first one to
 * carry a `tool_response`. Fields the replay does not carry are preserved via
 * COALESCE — notably `observation_id`, which is linked later.
 *
 * Returns the row id, or null when the caller gave no `tool_use_id` (a tool
 * event with no stable identity cannot be de-duplicated, so it is skipped
 * rather than inserted as an unbounded duplicate).
 */
export function upsertToolUse(db: Database, input: UpsertToolUseInput): number | null {
  if (!input.toolUseId || !input.contentSessionId || !input.toolName) return null;
  if (isRecursiveMemoryTool(input.toolName)) return null;

  const createdAtEpoch = input.createdAtEpoch ?? Date.now();
  const createdAt = new Date(createdAtEpoch).toISOString();
  const contentHash = computeToolUseContentHash(input.toolName, input.toolInput, input.toolResponse);

  const toolInput = input.toolInput != null ? truncatePayload(input.toolInput) : null;
  const toolResponse = input.toolResponse != null ? truncatePayload(input.toolResponse) : null;

  const row = (db.prepare(`
    INSERT INTO tool_uses (
      tool_use_id, content_session_id, memory_session_id, session_db_id, project,
      platform_source, tool_name, tool_input, tool_response, cwd, prompt_number,
      agent_type, agent_id, or_generation_id, or_session_id, content_hash,
      mcp_tool_name, created_at, created_at_epoch
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(platform_source, content_session_id, tool_use_id) DO UPDATE SET
      memory_session_id = CASE WHEN tool_uses.observation_id IS NULL
        THEN COALESCE(excluded.memory_session_id, tool_uses.memory_session_id)
        ELSE tool_uses.memory_session_id END,
      session_db_id     = COALESCE(excluded.session_db_id, tool_uses.session_db_id),
      project           = CASE WHEN excluded.project != '' THEN excluded.project ELSE tool_uses.project END,
      platform_source   = excluded.platform_source,
      tool_input        = COALESCE(excluded.tool_input, tool_uses.tool_input),
      tool_response     = COALESCE(excluded.tool_response, tool_uses.tool_response),
      cwd               = COALESCE(excluded.cwd, tool_uses.cwd),
      prompt_number     = COALESCE(excluded.prompt_number, tool_uses.prompt_number),
      agent_type        = COALESCE(excluded.agent_type, tool_uses.agent_type),
      agent_id          = COALESCE(excluded.agent_id, tool_uses.agent_id),
      or_generation_id  = COALESCE(excluded.or_generation_id, tool_uses.or_generation_id),
      or_session_id     = COALESCE(excluded.or_session_id, tool_uses.or_session_id),
      mcp_tool_name     = COALESCE(excluded.mcp_tool_name, tool_uses.mcp_tool_name),
      content_hash      = excluded.content_hash
    RETURNING id
  `).all(
    input.toolUseId,
    input.contentSessionId,
    input.memorySessionId ?? null,
    input.sessionDbId ?? null,
    input.project ?? '',
    normalizePlatformSource(input.platformSource),
    input.toolName,
    toolInput,
    toolResponse,
    input.cwd ?? null,
    input.promptNumber ?? null,
    input.agentType ?? null,
    input.agentId ?? null,
    input.orGenerationId ?? null,
    input.orSessionId ?? null,
    contentHash,
    input.mcpToolName ?? null,
    createdAt,
    createdAtEpoch
  ) as { id: number }[])[0] ?? null;

  return row ? row.id : null;
}

/**
 * Late link, called once the observer has actually stored observations for the
 * batch these tool uses were claimed into. `observation_id` is only ever set
 * when it is still NULL: the first observation that consumed a tool use owns
 * the link, and a later batch that happens to re-claim the same id must not
 * steal it. `memory_session_id` is backfilled at the same time because it does
 * not exist yet at ingest.
 *
 * Returns the number of rows updated.
 */
export function linkToolUsesToObservation(
  db: Database,
  params: {
    contentSessionId: string;
    platformSource?: string;
    toolUseIds: string[];
    observationId: number;
    memorySessionId?: string | null;
    /**
     * Every observation the batch stored, `observationId` (its first) among them. Recorded for
     * the tool uses this batch owns (their observation_id is `observationId`), so a batch that
     * re-claims a tool use another batch owns adds nothing to it.
     */
    batchObservationIds?: number[];
  }
): number {
  const ids = params.toolUseIds.filter(id => typeof id === 'string' && id.length > 0);
  if (ids.length === 0) return 0;
  const batchObservationIds = [...new Set([params.observationId, ...(params.batchObservationIds ?? [])])];

  const placeholders = ids.map(() => '?').join(',');
  const result = db.prepare(`
    UPDATE tool_uses
    SET observation_id = COALESCE(observation_id, ?),
        memory_session_id = CASE WHEN observation_id IS NULL
          THEN COALESCE(?, memory_session_id)
          ELSE COALESCE(memory_session_id, ?)
        END
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${placeholders})
      AND (observation_id IS NULL OR observation_id = ?)
  `).run(
    params.observationId,
    params.memorySessionId ?? null,
    params.memorySessionId ?? null,
    params.contentSessionId,
    normalizePlatformSource(params.platformSource),
    ...ids,
    params.observationId
  );

  const recordBatchObservation = db.prepare(`
    INSERT OR IGNORE INTO tool_use_observation_batches (platform_source, content_session_id, tool_use_id, observation_id)
    SELECT platform_source, content_session_id, tool_use_id, ? FROM tool_uses
    WHERE content_session_id = ? AND platform_source = ? AND tool_use_id IN (${placeholders}) AND observation_id = ?
  `);
  const platformSource = normalizePlatformSource(params.platformSource);
  for (const batchObservationId of batchObservationIds) {
    recordBatchObservation.run(batchObservationId, params.contentSessionId, platformSource, ...ids, params.observationId);
  }

  return Number(result.changes ?? 0);
}

/**
 * Whether the tool use `(platformSource, contentSessionId, toolUseId)` already
 * produced an observation (its `observation_id` is linked). A replay of such a
 * tool use after a worker restart must not be queued again: the in-memory
 * dedupe in SessionMessageBuffer lasts one worker lifetime only. A row with no
 * linked observation yet is not "done": its generation may have been lost.
 * Host ids are unique only within a platform (v75), so the platform is part
 * of the identity.
 */
export function isToolUseLinkedToObservation(db: Database, contentSessionId: string, toolUseId: string, platformSource?: string): boolean {
  const row = db.prepare(
    'SELECT 1 AS linked FROM tool_uses WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ? AND observation_id IS NOT NULL'
  ).get(normalizePlatformSource(platformSource), contentSessionId, toolUseId) as { linked: number } | null;
  return row !== null && row !== undefined;
}

function mapPlatformFilter(platformSource: string | undefined): { clause: string; param: string } | null {
  if (!platformSource) return null;
  return {
    clause: `COALESCE(NULLIF(platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`,
    param: normalizePlatformSource(platformSource),
  };
}

/**
 * Default row ceiling for `getToolUsesByIds` when the caller omits `limit`.
 *
 * The route caps the id array, but `tool_use_id` is only unique per
 * `(platform_source, content_session_id, tool_use_id)` — `upsertToolUse` stores the same id under
 * a new session as a distinct row — so the id cap alone does not bound the row
 * count. An omitted `limit` must not mean "every matching row", or a single
 * accepted id can still page hundreds of raw payloads.
 */
export const TOOL_USES_BATCH_DEFAULT_ROWS = 100;

/**
 * Calls belong to a batch, not to a single fact. Older batches recorded only
 * the first observation. Check the originating session as well: a repeat may
 * link to an older canonical row.
 */
export function withLinkedToolUses<T extends { id: number }>(db: Database, observations: T[], projects: string[]) {
  const scope = projects.length ? projectScopeSql('t', projects, { includeMerged: false }) : null;
  // IN counts a call only once even when both indexes point to the first
  // observation. Apply the display limit after checking the raw project scope.
  const shown = MCP_TOOL_CALLS_SHOWN;
  const lookup = db.prepare(`
    SELECT t.id, substr(t.tool_name, 1, 64) AS tool_name
    FROM observations o
    JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
    JOIN tool_uses t ON t.id IN (
      SELECT id FROM tool_uses WHERE observation_id = ?1
      UNION ALL
      SELECT u.id FROM tool_use_observation_batches b
      JOIN tool_uses u USING (platform_source, content_session_id, tool_use_id)
      WHERE b.observation_id = ?1
    )
    WHERE o.id = ?1 AND t.project = o.project COLLATE NOCASE
      AND t.content_session_id = s.content_session_id AND t.platform_source = s.platform_source
      ${scope ? `AND ${scope.sql}` : ''}
    ORDER BY t.id DESC LIMIT ?
  `);
  try {
    return observations.map(observation => {
      const refs = lookup.all(observation.id, ...(scope?.params ?? []), shown + 1);
      return refs.length ? { ...observation, tool_use_refs: refs.slice(0, shown), more_tool_uses: refs.length > shown } : observation;
    });
  } finally {
    lookup.finalize();
  }
}

/**
 * Layer-4 fetch: full tool bodies for an explicitly filtered set of ids.
 *
 * Accepts BOTH numeric `tool_uses.id` (what `queryToolUses` / the search index
 * hand back) and string `tool_use_id` (what a transcript or an observation ref
 * carries), because callers legitimately hold either one.
 *
 * The result is always bounded: an explicit `limit` wins, and an omitted `limit`
 * falls back to `TOOL_USES_BATCH_DEFAULT_ROWS` rather than returning every row.
 */
export function getToolUsesByIds(
  db: Database,
  ids: Array<number | string>,
  options: { limit?: number; project?: string; projects?: string[]; platformSource?: string; contentSessionId?: string } = {}
): ToolUseRow[] {
  const numericIds: number[] = [];
  const stringIds: string[] = [];
  for (const id of ids) {
    if (typeof id === 'number' && Number.isInteger(id)) {
      numericIds.push(id);
      continue;
    }
    if (typeof id === 'string' && id.trim().length > 0) {
      // A numeric-looking string is ambiguous; match it on BOTH columns rather
      // than guessing, since tool_use_id values are opaque provider strings.
      const asNumber = Number(id);
      if (Number.isInteger(asNumber) && String(asNumber) === id.trim()) numericIds.push(asNumber);
      stringIds.push(id.trim());
    }
  }

  if (numericIds.length === 0 && stringIds.length === 0) return [];

  // One subquery per column: a rowid seek, and a read of the identity index. An OR
  // over both columns makes SQLite read the whole table, tool bodies included. So
  // does a plain UNION, which it merges in rowid order.
  const idQueries: string[] = [];
  const params: Array<string | number> = [];
  if (numericIds.length > 0) {
    idQueries.push(`SELECT id AS hit FROM tool_uses WHERE id IN (${numericIds.map(() => '?').join(',')})`);
    params.push(...numericIds);
  }
  if (stringIds.length > 0) {
    const session = options.contentSessionId ? [options.contentSessionId] : [];
    idQueries.push(`SELECT id AS hit FROM tool_uses
      WHERE tool_use_id IN (${stringIds.map(() => '?').join(',')}) ${session.length ? 'AND content_session_id = ?' : ''}`);
    params.push(...stringIds, ...session);
  }

  const conditions = ['id = hit'];

  const projects = scopedProjects(options);
  if (projects.length) {
    const scope = projectScopeSql('tool_uses', projects, { includeMerged: false });
    conditions.push(scope.sql); params.push(...scope.params);
  }
  if (options.contentSessionId) {
    conditions.push('content_session_id = ?');
    params.push(options.contentSessionId);
  }
  const platform = mapPlatformFilter(options.platformSource);
  if (platform) {
    conditions.push(platform.clause);
    params.push(platform.param);
  }

  const rowLimit = options.limit && options.limit > 0 ? Math.floor(options.limit) : TOOL_USES_BATCH_DEFAULT_ROWS;

  return db.prepare(`
    SELECT tool_uses.* FROM (SELECT DISTINCT hit FROM (${idQueries.join(' UNION ALL ')})) CROSS JOIN tool_uses
    WHERE ${conditions.join(' AND ')}
    ORDER BY ${asMs('created_at_epoch')} DESC, id DESC
    LIMIT ${rowLimit}
  `).all(...params) as ToolUseRow[];
}

/** A tool use's observation as the wire gateway's Endless Mode needs it: no tool bodies. */
export interface ToolUseObservationRow {
  tool_use_id: string;
  observation_id: number;
  type: string;
  title: string | null;
  subtitle: string | null;
  narrative: string | null;
  facts: string | null;
  files_read: string | null;
  files_modified: string | null;
  created_at_epoch: number;
}

/**
 * For each of `toolUseIds` of one session that is linked to an observation,
 * one row per observation of its batch (tool_use_observation_batches; a link
 * made before that table existed has only the batch's first), with each
 * observation's type, title, subtitle, narrative, facts, files and creation time (POST
 * /api/wire/tool-observations). Ids with no observation yet are left out.
 */
export function getToolUseObservations(
  db: Database,
  query: { contentSessionId: string; platformSource?: string; toolUseIds: string[] },
): ToolUseObservationRow[] {
  const toolUseIds = [...new Set(query.toolUseIds.filter(id => typeof id === 'string' && id.length > 0))];
  if (toolUseIds.length === 0) return [];
  const params: Array<string | number> = [query.contentSessionId, ...toolUseIds];
  const conditions = ['t.content_session_id = ?', `t.tool_use_id IN (${toolUseIds.map(() => '?').join(',')})`];
  const platform = mapPlatformFilter(query.platformSource);
  if (platform) {
    conditions.push(platform.clause.replace('platform_source', 't.platform_source'));
    params.push(platform.param);
  }
  return db.prepare(`
    SELECT t.tool_use_id AS tool_use_id, o.id AS observation_id, o.type AS type, o.title AS title, o.subtitle AS subtitle, o.narrative AS narrative, o.facts AS facts,
      o.files_read AS files_read, o.files_modified AS files_modified, o.created_at_epoch AS created_at_epoch
    FROM tool_uses t
    JOIN observations o ON o.id IN (
      SELECT t.observation_id
      UNION
      SELECT b.observation_id FROM tool_use_observation_batches b
      WHERE b.platform_source = t.platform_source AND b.content_session_id = t.content_session_id AND b.tool_use_id = t.tool_use_id
    )
    WHERE ${conditions.join(' AND ')}
    ORDER BY t.tool_use_id, o.id
  `).all(...params) as ToolUseObservationRow[];
}

/** Which of `toolUseIds` were captured in this session, observed or not. */
export function getCapturedToolUseIds(
  db: Database,
  query: { contentSessionId: string; platformSource?: string; toolUseIds: string[] },
): string[] {
  if (query.toolUseIds.length === 0) return [];
  const conditions = ['content_session_id = ?', `tool_use_id IN (${query.toolUseIds.map(() => '?').join(',')})`];
  const params = [query.contentSessionId, ...query.toolUseIds];
  const platform = mapPlatformFilter(query.platformSource);
  if (platform) {
    conditions.push(platform.clause);
    params.push(platform.param);
  }
  const rows = db.prepare(`SELECT tool_use_id FROM tool_uses WHERE ${conditions.join(' AND ')}`).all(...params) as Array<{ tool_use_id: string }>;
  return rows.map(row => row.tool_use_id);
}

/** One call that ran a script (Codex's `exec`), and when it ran. */
export interface ScriptCall {
  toolUseId: string;
  fromEpochMs: number;
  untilEpochMs: number;
}

/** Codex names a tool call its script made `exec-<uuid>`. */
const CALL_MADE_BY_A_SCRIPT = 'exec-*';

/**
 * getToolUseObservations for script calls. Hooks capture the calls a script
 * made, never the script call itself, so each script call gets the
 * observations of the calls captured while it ran, under its own id. It has
 * them only once its last call is covered (an observation exists of that call
 * or a later one), so a script half observed is not taken as remembered.
 */
export function getScriptCallObservations(
  db: Database,
  query: { contentSessionId: string; platformSource?: string; subagentId: string | null; scriptCalls: ScriptCall[] },
): ToolUseObservationRow[] {
  const conditions = ['content_session_id = ?', 'agent_id IS ?'];
  const params: Array<string | null> = [query.contentSessionId, query.subagentId];
  const platform = mapPlatformFilter(query.platformSource);
  if (platform) {
    conditions.push(platform.clause);
    params.push(platform.param);
  }
  const latestObserved = db.prepare(`SELECT max(id) AS id FROM tool_uses WHERE ${conditions.join(' AND ')} AND observation_id IS NOT NULL`)
    .get(...params) as { id: number | null };
  if (latestObserved.id === null) return [];
  const callsWhileItRan = db.prepare(`
    SELECT id, tool_use_id FROM tool_uses
    WHERE ${conditions.join(' AND ')} AND tool_use_id GLOB '${CALL_MADE_BY_A_SCRIPT}'
      AND created_at_epoch > ? AND created_at_epoch <= ?
    ORDER BY id
  `);
  return query.scriptCalls.flatMap(({ toolUseId, fromEpochMs, untilEpochMs }) => {
    const calls = callsWhileItRan.all(...params, fromEpochMs, untilEpochMs) as Array<{ id: number; tool_use_id: string }>;
    if (calls.length === 0 || calls[calls.length - 1].id > latestObserved.id!) return [];
    const seen = new Set<number>();
    return getToolUseObservations(db, { ...query, toolUseIds: calls.map(call => call.tool_use_id) })
      .filter(row => !seen.has(row.observation_id) && seen.add(row.observation_id))
      .map(row => ({ ...row, tool_use_id: toolUseId }));
  });
}

/** Bounded full-row listing for callers that explicitly need stored bodies. */
export function queryToolUses(db: Database, filters: ToolUseQueryFilters = {}): ToolUseRow[] {
  return queryToolUseRows(db, filters, '*') as ToolUseRow[];
}

/**
 * Keep raw payloads inside SQLite for the progressive-disclosure index. Count
 * BLOB bytes, not TEXT characters, so Unicode and embedded NULs agree with
 * the sizes an explicit body fetch returns.
 */
export function queryToolUseIndex(db: Database, filters: ToolUseQueryFilters = {}): ToolUseIndexRow[] {
  return queryToolUseRows(db, filters, `
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `) as ToolUseIndexRow[];
}

/** From this many calls on, a tool is common enough to find its newest calls in date order. */
const COMMON_TOOL_CALLS = 2000;

function queryToolUseRows(db: Database, filters: ToolUseQueryFilters, projection: string): unknown[] {
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (filters.project) {
    conditions.push('project COLLATE NOCASE = ?');
    params.push(filters.project);
  }
  if (filters.contentSessionId) {
    conditions.push('content_session_id = ?');
    params.push(filters.contentSessionId);
  }
  if (filters.memorySessionId) {
    conditions.push('memory_session_id = ?');
    params.push(filters.memorySessionId);
  }
  if (typeof filters.sessionDbId === 'number') {
    conditions.push('session_db_id = ?');
    params.push(filters.sessionDbId);
  }
  if (filters.toolName) {
    const names = Array.isArray(filters.toolName) ? filters.toolName : [filters.toolName];
    if (names.length > 0) {
      const inNames = `tool_name IN (${names.map(() => '?').join(',')})`;
      // The name index holds no dates, so SQLite reads and sorts every call of a
      // tool. A common tool fills a page sooner by date: `+` leaves that index out.
      const calls = db.query<{ total: number }, string[]>(
        `SELECT COUNT(*) AS total FROM (SELECT 1 FROM tool_uses WHERE ${inNames} LIMIT ${COMMON_TOOL_CALLS})`).get(...names)!;
      conditions.push(calls.total < COMMON_TOOL_CALLS ? inNames : `+${inNames}`);
      params.push(...names);
    }
  }
  if (filters.agentId) {
    conditions.push('agent_id = ?');
    params.push(filters.agentId);
  }
  const platform = mapPlatformFilter(filters.platformSource);
  if (platform) {
    conditions.push(platform.clause);
    params.push(platform.param);
  }

  const order = filters.orderBy === 'date_asc' ? 'ASC' : 'DESC';
  const limit = Math.min(Math.max(Math.floor(filters.limit ?? 50), 1), 500);
  const offset = Math.max(Math.floor(filters.offset ?? 0), 0);

  // created_at_epoch holds seconds on legacy rows and milliseconds on current
  // rows. Read each unit range through its own index-ordered scan, then merge
  // by the instant and id, instead of sorting every row by a CASE expression.
  // The merge reads ids only, so a deep page never loads the bodies it skips.
  const readRange = (rangeSql: string, msPerUnit: number): Array<{ id: number; created_at_epoch: number }> => {
    const rangeConditions = [...conditions, rangeSql];
    const rangeParams = [...params];
    if (typeof filters.dateStart === 'number') {
      rangeConditions.push('created_at_epoch >= ?');
      rangeParams.push(filters.dateStart / msPerUnit);
    }
    if (typeof filters.dateEnd === 'number') {
      rangeConditions.push('created_at_epoch <= ?');
      rangeParams.push(filters.dateEnd / msPerUnit);
    }
    return db.prepare(`
      SELECT id, created_at_epoch FROM tool_uses
      WHERE ${rangeConditions.join(' AND ')}
      ORDER BY created_at_epoch ${order}, id ${order}
      LIMIT ?
    `).all(...rangeParams, offset + limit) as Array<{ id: number; created_at_epoch: number }>;
  };
  const combined = [
    ...readRange(`created_at_epoch >= ${MILLIS_EPOCH_FLOOR}`, 1),
    ...readRange(`created_at_epoch < ${MILLIS_EPOCH_FLOOR}`, 1000),
  ];
  const direction = order === 'ASC' ? 1 : -1;
  combined.sort((a, b) => direction * (epochMs(a.created_at_epoch) - epochMs(b.created_at_epoch))
    || direction * (a.id - b.id));
  const pageIds = combined.slice(offset, offset + limit).map(row => row.id);
  if (pageIds.length === 0) return [];
  const rows = db.prepare(`SELECT ${projection} FROM tool_uses WHERE id IN (${pageIds.map(() => '?').join(',')})`)
    .all(...pageIds) as Array<{ id: number }>;
  const position = new Map(pageIds.map((id, index) => [id, index]));
  return rows.sort((a, b) => position.get(a.id)! - position.get(b.id)!);
}

/**
 * Receipt's headline number: usage COUNT by tool, never a dollar figure.
 * `COUNT(DISTINCT tool_use_id)` per the frozen join contract, so a row that got
 * upserted twice still counts once.
 */
export function countToolUses(
  db: Database,
  filters: ToolUseQueryFilters = {}
): Array<{ tool_name: string; uses: number }> {
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (filters.project) {
    conditions.push('project COLLATE NOCASE = ?');
    params.push(filters.project);
  }
  if (filters.contentSessionId) {
    conditions.push('content_session_id = ?');
    params.push(filters.contentSessionId);
  }
  if (filters.agentId) {
    conditions.push('agent_id = ?');
    params.push(filters.agentId);
  }
  if (typeof filters.dateStart === 'number') {
    conditions.push(`${asMs('created_at_epoch')} >= ?`);
    params.push(filters.dateStart);
  }
  if (typeof filters.dateEnd === 'number') {
    conditions.push(`${asMs('created_at_epoch')} <= ?`);
    params.push(filters.dateEnd);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  return db.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${whereClause}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...params) as Array<{ tool_name: string; uses: number }>;
}

export interface McpToolUse {
  project: string;
  toolName: string;
  lastUsedAt: number;
  platform?: string;
}

/**
 * The newest tool uses read for the TeamBrain sharing page. Measured
 * 2026-12-16 on a synthetic in-memory table: 1M rows take 606 ms unbounded and
 * 64 ms bounded, 3M rows 2,059 ms and 125 ms, and the read runs on the
 * worker's thread at each page load and save. An app used only before this
 * window is not listed; it stays undecided, so it is still held back in a
 * shared folder and asked about at its next use. A bounded read is logged.
 */
const MCP_TOOL_USE_ROWS = 100_000;

/**
 * Each tool that may belong to an MCP server, with each folder it was used in.
 * The name range ('`' follows '_') is answered by idx_tool_uses_tool_name.
 * OpenCode's names have no prefix, so its rows are found by platform, and a
 * Cursor or Windsurf call that kept its bare name is found by `mcp_tool_name`.
 */
export function listMcpToolUses(db: Database, rowLimit = MCP_TOOL_USE_ROWS): McpToolUse[] {
  const recent = 'id > (SELECT COALESCE(MAX(id), 0) FROM tool_uses) - ?';
  const uses = db.prepare(`
    SELECT project, tool_name AS toolName, platform_source AS platform, MAX(${asMs('created_at_epoch')}) AS lastUsedAt
    FROM tool_uses WHERE tool_name >= 'mcp_' AND tool_name < 'mcp\`' AND ${recent}
    GROUP BY project, tool_name, platform_source
    UNION
    SELECT project, tool_name, platform_source, MAX(${asMs('created_at_epoch')})
    FROM tool_uses WHERE platform_source = 'opencode' AND instr(tool_name, '_') > 0 AND ${recent}
    GROUP BY project, tool_name
    UNION
    SELECT project, mcp_tool_name, platform_source, MAX(${asMs('created_at_epoch')})
    FROM tool_uses WHERE mcp_tool_name IS NOT NULL AND ${recent}
    GROUP BY project, mcp_tool_name, platform_source
  `).all(rowLimit, rowLimit, rowLimit) as McpToolUse[];
  const older = db.prepare('SELECT EXISTS(SELECT 1 FROM tool_uses WHERE id <= (SELECT COALESCE(MAX(id), 0) FROM tool_uses) - ?) AS found')
    .get(rowLimit) as { found: number };
  if (older.found) {
    logger.warn('DB', `Connected apps were read from the newest ${rowLimit} tool uses only; an app used only before them is not listed and stays held back in shared folders until chosen`);
  }
  return uses;
}

/** Diagnostic helper used by the worker health/stat surfaces. */
export function toolUsesTableExists(db: Database): boolean {
  const row = db
    .query("SELECT name FROM sqlite_master WHERE type='table' AND name='tool_uses'")
    .get() as { name: string } | null;
  if (!row) {
    logger.debug('DB', 'tool_uses table not present');
    return false;
  }
  return true;
}

/**
 * Opt-in retention for the raw tool I/O index. Deletes rows older than
 * `retentionDays` that are linked to an observation that still exists, because
 * that observation carries the distilled result. `observation_id` is not a
 * foreign key, so deleting an observation leaves the link behind: a row whose
 * observation is gone is, like a row with no `observation_id` at all, the only
 * copy of that I/O and is never touched. `retentionDays` of 0 keeps
 * everything. Freed pages are reused by SQLite; returning disk space to the OS
 * is the job of VACUUM / auto_vacuum, not of this purge.
 *
 * Returns the number of rows removed.
 */
export function purgeLinkedToolUses(db: Database, retentionDays: number, nowEpoch: number = Date.now()): number {
  if (!Number.isSafeInteger(retentionDays) || retentionDays <= 0) return 0;
  try {
    if (!toolUsesTableExists(db)) return 0;
    const cutoffEpoch = nowEpoch - retentionDays * 24 * 60 * 60 * 1000;
    db
      .prepare(
        `DELETE FROM tool_uses
          WHERE observation_id IS NOT NULL
            AND ((created_at_epoch >= ${MILLIS_EPOCH_FLOOR} AND created_at_epoch < ?)
              OR (created_at_epoch < ${MILLIS_EPOCH_FLOOR} AND created_at_epoch < ?))
            AND EXISTS (SELECT 1 FROM observations WHERE observations.id = tool_uses.observation_id)`
      )
      .run(cutoffEpoch, cutoffEpoch / 1000);
    // Bun's run().changes includes FTS shadow-table writes from triggers.
    const { changes } = db.query('SELECT changes() AS changes').get() as { changes: number };
    if (changes > 0) {
      logger.info('DB', 'Purged tool_uses rows past retention that are already linked to an observation', {
        rows: changes,
        retentionDays,
      });
    }
    return changes;
  } catch (error) {
    logger.warn('DB', 'tool_uses retention purge failed', {},
      error instanceof Error ? error : new Error(String(error)));
    return 0;
  }
}
