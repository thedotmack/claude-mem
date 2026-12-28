import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { checkAndRaiseSchemaWriterStampInTransaction, LATEST_SCHEMA_VERSION } from './connection.js';
import { buildFTSMatchQuery, buildSubstringClause, substringTerms, UNSEGMENTED_SCRIPT, MAX_SUBSTRING_TERMS } from './search-query.js';
import { projectScopeSql, scopedProjects } from './project-read-keys.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { resolveDateBound } from '../../shared/date-bounds.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { asMs, MILLIS_EPOCH_FLOOR } from '../telemetry/common.js';
import type { SearchOptions } from './types.js';

// A derived, optional index: its version does not change the tool_uses writer schema.
const VERSION = 1;
export const TOOL_USE_FTS_TRIGGERS = ['tool_uses_fts_ai', 'tool_uses_fts_ad', 'tool_uses_fts_au'];
export type ToolUseIndexStatus = 'ready' | 'building' | 'disabled' | 'not_ready' | 'unsupported' | 'error';
export interface ToolUseHit {
  id: number;
  tool_use_id: string;
  tool_name: string;
  project: string;
  content_session_id: string;
  platform_source: string;
  created_at_epoch: number;
  snippet: string;
}
export interface DeepSearchResult {
  deep: { status: ToolUseIndexStatus | 'ok' | 'not_applicable' | 'observation_error' | 'observations_found' | 'busy' | 'timeout' | 'cancelled' | 'invalid_query'; complete: boolean; count: number | null; hasMore: boolean | null };
  toolUses: ToolUseHit[];
}
export function emptyDeepResult(status: DeepSearchResult['deep']['status']): DeepSearchResult {
  return { deep: { status, complete: false, count: null, hasMore: null }, toolUses: [] };
}

function exists(db: Database, name: string): boolean {
  return !!db.query('SELECT 1 FROM sqlite_master WHERE name = ?').get(name);
}

/** Read-only readiness check. Never builds an index on the search request path. */
export function toolUseIndexStatus(db: Database): ToolUseIndexStatus {
  if (!exists(db, 'tool_uses_fts')) return 'disabled';
  if (!exists(db, 'tool_uses_search_schema')) return 'not_ready';
  const version = db.query('SELECT version, state FROM tool_uses_search_schema WHERE id = 1').get() as { version: number; state: string } | null;
  if (version?.version !== VERSION || !TOOL_USE_FTS_TRIGGERS.every(name => exists(db, name))) return 'not_ready';
  return version.state === 'ready' ? 'ready' : 'building';
}

// While building, only rows at/below the committed cursor are indexed. The
// cursor and each batch commit together. New rows above it are picked up by a
// later batch; updates/deletes below it stay synchronized immediately.
const indexed = (row: 'old' | 'new') => `(SELECT state = 'ready' OR ${row}.id <= cursor FROM tool_uses_search_schema WHERE id = 1)`;
const TRIGGERS_SQL = `
CREATE TRIGGER tool_uses_fts_ai AFTER INSERT ON tool_uses WHEN ${indexed('new')} BEGIN
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response) VALUES(new.id, new.tool_input, new.tool_response);
END;
CREATE TRIGGER tool_uses_fts_ad AFTER DELETE ON tool_uses WHEN ${indexed('old')} BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    VALUES('delete', old.id, old.tool_input, old.tool_response);
END;
CREATE TRIGGER tool_uses_fts_au AFTER UPDATE OF id, tool_input, tool_response ON tool_uses
WHEN old.id IS NOT new.id OR old.tool_input IS NOT new.tool_input OR old.tool_response IS NOT new.tool_response BEGIN
  INSERT INTO tool_uses_fts(tool_uses_fts, rowid, tool_input, tool_response)
    SELECT 'delete', old.id, old.tool_input, old.tool_response WHERE ${indexed('old')};
  INSERT INTO tool_uses_fts(rowid, tool_input, tool_response)
    SELECT new.id, new.tool_input, new.tool_response WHERE ${indexed('new')};
END;`;

function prepareToolUseIndex(db: Database, enabled: boolean): ToolUseIndexStatus {
  if (!enabled && !exists(db, 'tool_uses_fts') && !exists(db, 'tool_uses_search_schema')
    && !TOOL_USE_FTS_TRIGGERS.some(name => exists(db, name))) return 'disabled';
  if (enabled && toolUseIndexStatus(db) === 'ready') return 'ready';
  return db.transaction(() => {
    checkAndRaiseSchemaWriterStampInTransaction(db, LATEST_SCHEMA_VERSION);
    const existing = exists(db, 'tool_uses_search_schema')
      ? db.query('SELECT version FROM tool_uses_search_schema WHERE id = 1').get() as { version: number } | null : null;
    if (existing && existing.version > VERSION) throw new Error('Raw tool search index was created by a newer version');
    const status = toolUseIndexStatus(db);
    if (enabled && (status === 'ready' || status === 'building')) return status;
    // Missing triggers invalidate the cursor: restart the derived index under
    // the write lock. Never reattach delete triggers to a stale full index.
    for (const name of TOOL_USE_FTS_TRIGGERS) db.run(`DROP TRIGGER IF EXISTS ${name}`);
    db.run('DROP TABLE IF EXISTS tool_uses_fts');
    db.run('DROP TABLE IF EXISTS tool_uses_search_schema');
    if (!enabled) return 'disabled' as const;
    db.run(`CREATE VIRTUAL TABLE tool_uses_fts USING fts5(
      tool_input, tool_response, content='tool_uses', content_rowid='id', tokenize='unicode61'
    )`);
    db.run(`CREATE TABLE tool_uses_search_schema(
      id INTEGER PRIMARY KEY CHECK(id = 1), version INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('building', 'ready')), cursor INTEGER NOT NULL
    )`);
    db.run("INSERT INTO tool_uses_search_schema VALUES(1, ?, 'building', 0)", [VERSION]);
    db.run(TRIGGERS_SQL);
    return 'building' as const;
  }).immediate();
}

/** One bounded transaction. Also used by the synchronous fixture path. */
export function buildToolUseIndexBatch(db: Database): boolean {
  return db.transaction(() => {
    const state = db.query('SELECT state, cursor FROM tool_uses_search_schema WHERE id = 1').get() as {state: string; cursor: number};
    if (state.state === 'ready') return false;
    const last = db.query('SELECT max(id) AS id FROM (SELECT id FROM tool_uses WHERE id > ? ORDER BY id LIMIT 64)').get(state.cursor) as {id: number | null};
    if (last.id === null) {
      db.run("UPDATE tool_uses_search_schema SET state = 'ready' WHERE id = 1");
      return false;
    }
    db.run(`INSERT INTO tool_uses_fts(rowid, tool_input, tool_response)
      SELECT id, tool_input, tool_response FROM tool_uses WHERE id > ? AND id <= ? ORDER BY id`, [state.cursor, last.id]);
    db.run('UPDATE tool_uses_search_schema SET cursor = ? WHERE id = 1', [last.id]);
    return true;
  }).immediate();
}

/** Synchronous setup for isolated readers/tests; production uses the yielding path below. */
export function configureToolUseIndex(db: Database, enabled: boolean): ToolUseIndexStatus {
  const status = prepareToolUseIndex(db, enabled);
  if (status !== 'building') return status;
  while (buildToolUseIndexBatch(db)) { /* one atomic batch */ }
  return 'ready';
}

/** Worker-owned startup job, after core search is ready; no extra process or timer loop. */
export async function configureToolUseIndexAsync(db: Database, enabled: boolean, signal?: AbortSignal): Promise<ToolUseIndexStatus> {
  const status = prepareToolUseIndex(db, enabled);
  if (status !== 'building') return status;
  while (!signal?.aborted) {
    if (!buildToolUseIndexBatch(db)) return 'ready';
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  return 'building'; // committed cursor and guarded triggers survive restart
}

/** Keep match text ahead of surrounding context within the shared snippet budget. */
function matchingSnippet(columns: string[], terms: string[], markers?: [string, string]): string {
  const matches = new Map<string, { before: string[]; hit: string[]; after: string[] }>();
  // SQLite LIKE folds ASCII only. Keep offsets aligned with the original body.
  const fold = (text: string) => text.replace(/[A-Z]/g, char => char.toLowerCase());
  const add = (text: string, start: number, length: number) => {
    const hit = text.slice(start, start + length);
    const key = fold(hit);
    // Share 480 code points across distinct matches, with room for context.
    if (matches.has(key) || matches.size >= 10) return;
    // At most two UTF-16 code units per code point. Bound the string windows
    // before expanding them so a short excerpt never materializes the whole
    // raw payload as an array for each matched term.
    matches.set(key, { before: Array.from(text.slice(Math.max(0, start - 120), start)).slice(-60), hit: Array.from(hit),
      after: Array.from(text.slice(start + length, start + length + 120)).slice(0, 60) });
  };
  for (const column of columns) {
    if (markers) {
      // FTS supplies the actual matched spans, including unicode61 case/accent
      // folding and phrase punctuation. Do not try to retokenize them in JS.
      const [open, close] = markers;
      const chunks = column.split(open);
      let text = chunks[0];
      const spans: Array<[number, number]> = [];
      for (const chunk of chunks.slice(1)) {
        const end = chunk.indexOf(close);
        spans.push([text.length, end]);
        text += chunk.slice(0, end) + chunk.slice(end + close.length);
      }
      for (const [start, length] of spans) add(text, start, length);
    } else {
      const folded = fold(column);
      for (const term of terms) {
        const start = folded.indexOf(fold(term));
        if (start !== -1) add(column, start, term.length);
      }
    }
  }
  const separator = ' … ';
  const budget = Math.floor((480 - separator.length * (matches.size - 1)) / Math.max(1, matches.size));
  return [...matches.values()].map(({before, hit, after}) => {
    if (hit.length > budget) return hit.slice(0, budget - 1).join('') + '…';
    const context = budget - hit.length;
    const leading = Math.min(before.length, Math.floor(context / 2));
    return [...before.slice(before.length - leading), ...hit, ...after.slice(0, context - leading)].join('');
  }).join(separator);
}

/** Only already-stored, privacy-filtered bodies are indexed. No raw bodies leave this query. */
export function searchToolUses(db: Database, query: string, options: SearchOptions = {}): DeepSearchResult {
  const status = toolUseIndexStatus(db);
  if (status !== 'ready') return emptyDeepResult(status);
  if (!query.trim() || query.length > 4096
    || substringTerms(query, MAX_SUBSTRING_TERMS + 1).length > MAX_SUBSTRING_TERMS) return emptyDeepResult('invalid_query');
  const conditions: string[] = [];
  const params: (string | number)[] = [];
  const projects = scopedProjects(options);
  if (projects.length) {
    const scope = projectScopeSql('t', projects, { includeMerged: false });
    conditions.push(scope.sql); params.push(...scope.params);
  }
  if (options.platformSource) {
    conditions.push('t.platform_source = ?'); params.push(normalizePlatformSource(options.platformSource));
  }
  const dateStart = options.dateRange?.start != null && options.dateRange.start !== ''
    ? resolveDateBound(options.dateRange.start, 'start') : undefined;
  const dateEnd = options.dateRange?.end != null && options.dateRange.end !== ''
    ? resolveDateBound(options.dateRange.end, 'end') : undefined;
  // FTS cannot tokenize a query with no letter or digit (e.g. "->", "&&"):
  // buildFTSMatchQuery would return it as a quoted phrase that tokenizes to
  // an empty phrase matching no row. Search those literally, like
  // unsegmented scripts, instead of silently returning zero results.
  const literal = UNSEGMENTED_SCRIPT.test(query) || !/[\p{L}\p{N}]/u.test(query);
  // LIMIT+1 is a bounded probe, not an exact corpus count or a second paging cursor.
  const limit = Math.min(10, Math.max(1, Math.floor(Number(options.limit) || 5)));

  type RawToolUseHit = Omit<ToolUseHit, 'snippet'> & {
    input_excerpt: string | null;
    response_excerpt: string | null;
  };

  let rows: RawToolUseHit[];
  let markers: [string, string] | undefined;

  if (literal) {
    // created_at_epoch holds seconds on legacy rows and milliseconds on current
    // rows, and tool_uses indexes the bare column (not an asMs() expression).
    // Query each unit range through its own index-ordered scan and merge the
    // bounded top-(limit + 1) candidates in JS so literal search never falls
    // back to a full table scan + temp B-tree sort.
    const match = buildSubstringClause(query, ['t.tool_input', 't.tool_response']);
    const dir = options.orderBy === 'date_asc' ? 'ASC' : 'DESC';
    const sign = dir === 'ASC' ? 1 : -1;
    const readUnitRange = (msPerUnit: 1 | 1000): RawToolUseHit[] => {
      if (dateStart !== undefined && dateEnd !== undefined && dateStart > dateEnd) return [];
      const rangeConditions = [...conditions];
      const rangeParams = [...params];
      if (msPerUnit === 1) {
        if (dateEnd !== undefined && dateEnd < MILLIS_EPOCH_FLOOR) return [];
        const lower = dateStart !== undefined ? Math.max(MILLIS_EPOCH_FLOOR, dateStart) : MILLIS_EPOCH_FLOOR;
        rangeConditions.push('t.created_at_epoch >= ?');
        rangeParams.push(lower);
        if (dateEnd !== undefined) {
          rangeConditions.push('t.created_at_epoch <= ?');
          rangeParams.push(dateEnd);
        }
      } else {
        if (dateStart !== undefined && dateStart / 1000 >= MILLIS_EPOCH_FLOOR) return [];
        if (dateStart !== undefined) {
          rangeConditions.push('t.created_at_epoch >= ?');
          rangeParams.push(dateStart / 1000);
        }
        if (dateEnd !== undefined && dateEnd / 1000 < MILLIS_EPOCH_FLOOR) {
          rangeConditions.push('t.created_at_epoch <= ?');
          rangeParams.push(dateEnd / 1000);
        } else {
          rangeConditions.push(`t.created_at_epoch < ${MILLIS_EPOCH_FLOOR}`);
        }
      }
      rangeConditions.push(match.clause);
      return db.query(`SELECT t.id, t.tool_use_id, t.tool_name, t.project,
        t.content_session_id, t.platform_source, t.created_at_epoch,
        COALESCE(t.tool_input, '') AS input_excerpt, COALESCE(t.tool_response, '') AS response_excerpt
        FROM tool_uses t
        WHERE ${rangeConditions.join(' AND ')}
        ORDER BY t.created_at_epoch ${dir}, t.id ${dir} LIMIT ?
      `).all(...rangeParams, ...match.params, limit + 1) as RawToolUseHit[];
    };
    rows = [...readUnitRange(1), ...readUnitRange(1000)];
    rows.sort((a, b) => sign * (epochMs(a.created_at_epoch) - epochMs(b.created_at_epoch))
      || sign * (a.id - b.id));
  } else {
    const epoch = asMs('t.created_at_epoch');
    const ftsConditions = [...conditions];
    const ftsParams = [...params];
    if (dateStart !== undefined) {
      ftsConditions.push(`${epoch} >= ?`);
      ftsParams.push(dateStart);
    }
    if (dateEnd !== undefined) {
      ftsConditions.push(`${epoch} <= ?`);
      ftsParams.push(dateEnd);
    }
    ftsConditions.push('tool_uses_fts MATCH ?');
    const order = options.orderBy === 'date_asc' ? `${epoch} ASC, t.id ASC`
      : options.orderBy === 'date_desc' ? `${epoch} DESC, t.id DESC`
      : `tool_uses_fts.rank, ${epoch} DESC, t.id DESC`;
    // Random delimiters cannot be confused with ordinary stored text. Bind them
    // so the prepared query remains reusable. Only bounded snippets leave the reader.
    const nonce = randomUUID();
    markers = [`\u0001${nonce}\u0002`, `\u0003${nonce}\u0004`];
    rows = db.query(`SELECT t.id, t.tool_use_id, t.tool_name, t.project,
      t.content_session_id, t.platform_source, t.created_at_epoch,
      snippet(tool_uses_fts, 0, ?, ?, ' … ', 24) AS input_excerpt,
      snippet(tool_uses_fts, 1, ?, ?, ' … ', 24) AS response_excerpt
      FROM tool_uses t JOIN tool_uses_fts ON tool_uses_fts.rowid = t.id
      WHERE ${ftsConditions.join(' AND ')} ORDER BY ${order} LIMIT ?
    `).all(...markers, ...markers, ...ftsParams, buildFTSMatchQuery(query), limit + 1) as RawToolUseHit[];
  }
  const terms = substringTerms(query);
  const toolUses = rows.slice(0, limit).map(({input_excerpt, response_excerpt, ...row}) => ({ ...row,
    snippet: matchingSnippet([input_excerpt ?? '', response_excerpt ?? ''], terms, markers),
  }));
  return { deep: { status: 'ok', complete: true, count: toolUses.length, hasMore: rows.length > limit }, toolUses };
}
