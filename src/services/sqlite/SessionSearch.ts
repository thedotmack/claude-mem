import { configureToolUseIndex, configureToolUseIndexAsync, searchToolUses, emptyDeepResult, toolUseIndexStatus, type ToolUseIndexStatus, type DeepSearchResult } from './tool-use-search.js';
import { UNSEGMENTED_SCRIPT, MAX_SUBSTRING_TERMS, buildFTSMatchQuery, buildSubstringClause, matchNamedFiles, substringTerms, viewerRecordIdText } from './search-query.js';
import {
  SEARCH_STOP_WORDS, computeWorkspaceCommonTokens, conceptSiblings, countMatchedTopicTerms,
  foldDiacritics, isPriorDecisionQuery, queryTopicTerms, reorderDecisionChains,
  stemLookupPrefix, stemToken, tokenizeTopicTerms,
} from './hybrid-keyword-recall.js';
import {
  ensureMemorySubstringIndex, indexedMemorySubstringClause, memorySubstringMatch,
  pageMemorySubstringMatches, foldedSubstringMatch, foldSubstring, hasUnicodeCase, type MemorySubstringMatch,
} from './memory-substring-index.js';
import { Database, type Statement } from 'bun:sqlite';
import { TableNameRow } from '../../types/database.js';
import { DATA_DIR, DB_PATH, ensurePrivateDir } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import { isDirectChild, normalizePath } from '../../shared/path-utils.js';
import {
  ObservationSearchResult,
  SessionSummarySearchResult,
  UserPromptSearchResult,
  SearchOptions,
  SearchFilters,
  DateRange,
  ObservationRow
} from './types.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';
import { resolveDateBound } from '../../shared/date-bounds.js';
import { asMs } from '../telemetry/common.js';
import { epochMs } from '../../shared/epoch-ms.js';
import {
  applySqliteConnectionPragmas,
  assertSchemaWriterCompatible,
  checkAndRaiseSchemaWriterStampInTransaction,
  LATEST_SCHEMA_VERSION,
  SchemaNewerThanBinaryError,
} from './connection.js';
import { projectRowScopeSql, scopedProjects, smallProjectRowIds } from './project-read-keys.js';
import { searchProjectScopeSql } from './search-project-scope.js';
import { TOP_OF_MIND_PROJECT } from '../work-view/top-of-mind-lists.mjs';
import { hydratePageById, pageMatchingRows, streamRows } from './stream-rows.js';
import { VISIBLE_USER_PROMPT_SQL } from './user-prompt-visibility.js';
import { withObservationAttribution } from './observations/get.js';
import { projectToolErrorQualification, toolErrorMetadataSqlPredicate } from '../../shared/tool-error-qualification.js';
import type { DocKind } from '../vector/doc-kind.js';
import { eventLoopSlices } from '../vector/event-loop-slices.js';
import { branchScopeSql } from '../git/branch-visibility.js';

type VectorScopeFilters = Omit<SearchFilters, 'type'> & { type?: string | string[] };
type ObservationFileEvidence<Id = number> = { id: Id; files_read?: string | null; files_modified?: string | null };
type SummaryFileEvidence = { id: bigint; files_read: string | null; files_edited: string | null };
// Fetch the source alongside the result bodies, leaving the ID-only ranking queries unchanged.
function observationColumns(alias: 'o' | 'observations' = 'o'): string {
  return `${alias}.*, (SELECT s.platform_source FROM sdk_sessions s WHERE s.memory_session_id = ${alias}.memory_session_id) AS platform_source`;
}

const OBSERVATION_FILE_EVIDENCE = 'o.id, o.files_read, o.files_modified';

// Records one read of a search scope covers. It takes about 1 ms, so a scope over
// 735,000 records (0.2 s, or 0.5 s from a cold disk) can give other requests a turn.
const SCOPE_IDS_PER_READ = 4_096;

/**
 * Ascending row ids in one typed array: a scope can hold every row of a large store.
 * `read` returns the ids above `from`, up to and including `to`.
 */
async function compactScopeIds(
  maxId: number, read: (from: number, to: number) => Iterable<{ id: number }>,
  nextIdAfter: (id: number) => number | undefined,
): Promise<{ has(id: number): boolean }> {
  let ids = new Float64Array(256);
  let count = 0;
  let from = 0;
  const nextSlice = eventLoopSlices();
  while (from < maxId) {
    const before = count;
    const to = Math.min(from + SCOPE_IDS_PER_READ, maxId);
    for (const { id } of read(from, to)) {
      if (count === ids.length) {
        const expanded = new Float64Array(count * 2);
        expanded.set(ids);
        ids = expanded;
      }
      ids[count++] = id;
    }
    from = to;
    // Deletions leave gaps in AUTOINCREMENT ids. After an empty slice seek
    // to the next candidate instead of visiting every missing id range.
    if (count === before && from < maxId) {
      const next = nextIdAfter(from);
      if (next === undefined) break;
      from = next - 1; // The lower bound is exclusive.
    }
    await nextSlice();
  }
  return {
    has(id) {
      let first = 0;
      let last = count;
      while (first < last) {
        const middle = Math.floor((first + last) / 2);
        if (ids[middle] < id) first = middle + 1;
        else last = middle;
      }
      return first < count && ids[first] === id;
    },
  };
}

/**
 * The sync triggers each external-content index depends on. SQLite drops a
 * table's triggers along with the table, so any DROP TABLE rebuild (the v7/v9
 * migrations) removes them while the index itself survives — their presence is
 * introspected separately from the index tables' (#3609).
 */
export const OBSERVATIONS_FTS_TRIGGER_NAMES = ['observations_ai', 'observations_ad', 'observations_au'];
export const SESSION_SUMMARIES_FTS_TRIGGER_NAMES = [
  'session_summaries_ai',
  'session_summaries_ad',
  'session_summaries_au',
];

/**
 * Sync triggers for the external-content FTS5 indexes, shared by FTS setup here and by the
 * SessionStore migrations that rebuild these tables. The update triggers fire only when an
 * indexed column is written: an unscoped AFTER UPDATE also fired for bookkeeping writes
 * (sync_rev, merged_into_project, content_hash, ...), and every firing appended a delete
 * marker plus a full re-insert of the row's text to the index (#2793).
 */
export const OBSERVATIONS_FTS_TRIGGERS_SQL = `
  CREATE TRIGGER IF NOT EXISTS observations_ai AFTER INSERT ON observations BEGIN
    INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES (new.id, new.title, new.subtitle, new.narrative, new.text, new.facts, new.concepts);
  END;

  CREATE TRIGGER IF NOT EXISTS observations_ad AFTER DELETE ON observations BEGIN
    INSERT INTO observations_fts(observations_fts, rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES('delete', old.id, old.title, old.subtitle, old.narrative, old.text, old.facts, old.concepts);
  END;

  CREATE TRIGGER IF NOT EXISTS observations_au
  AFTER UPDATE OF title, subtitle, narrative, text, facts, concepts ON observations BEGIN
    INSERT INTO observations_fts(observations_fts, rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES('delete', old.id, old.title, old.subtitle, old.narrative, old.text, old.facts, old.concepts);
    INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
    VALUES (new.id, new.title, new.subtitle, new.narrative, new.text, new.facts, new.concepts);
  END;
`;

export const SESSION_SUMMARIES_FTS_TRIGGERS_SQL = `
  CREATE TRIGGER IF NOT EXISTS session_summaries_ai AFTER INSERT ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES (new.id, new.request, new.investigated, new.learned, new.completed, new.next_steps, new.notes);
  END;

  CREATE TRIGGER IF NOT EXISTS session_summaries_ad AFTER DELETE ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(session_summaries_fts, rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES('delete', old.id, old.request, old.investigated, old.learned, old.completed, old.next_steps, old.notes);
  END;

  CREATE TRIGGER IF NOT EXISTS session_summaries_au
  AFTER UPDATE OF request, investigated, learned, completed, next_steps, notes ON session_summaries BEGIN
    INSERT INTO session_summaries_fts(session_summaries_fts, rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES('delete', old.id, old.request, old.investigated, old.learned, old.completed, old.next_steps, old.notes);
    INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
    VALUES (new.id, new.request, new.investigated, new.learned, new.completed, new.next_steps, new.notes);
  END;
`;

// Keep the query tokenizer identical to both persistent memory indexes, including unicode61's default
// remove_diacritics=1 behavior. No schema migration is needed: existing indexes already use this default.
const MEMORY_FTS_TOKENIZER = 'unicode61';

type AnyTermFtsTable = 'observations_fts' | 'session_summaries_fts';

/** Keyword rows and whether FTS5 widened them from every word to any word. */
export interface KeywordSearchResult<T> {
  rows: T[];
  widened: boolean;
  /** Ordered observation IDs per decision in the bounded keyword window, for hybrid ranking. */
  decisionChains?: number[][];
}

/** Rows of an FTS table holding a word, and the table's row count, for one any-term query. */
interface DocFrequency {
  rows: (word: string) => number;
  total: number;
}

/** Across all projects, a type with this many observations is common enough to find its newest ones in date order. */
const COMMON_TYPE_ROWS = 2000;

export class SessionSearch {
  private db: Database;

  /**
   * `readOnly`: the caller opened `db` read-only and owns its pragmas (the
   * context read worker). Skip the connection pragmas, which include a
   * journal-mode switch, and the FTS table/trigger repair: both write, and the
   * writer connection owns them. Temp-schema tables (the FTS5 probe and the
   * fts5vocab term-frequency tables) still work on a read-only open.
   */
  constructor(dbPathOrDb: string | Database = DB_PATH, options: {
    readOnly?: boolean; toolUseIndexEnabled?: boolean;
  } = {}) {
    if (dbPathOrDb instanceof Database) {
      this.db = dbPathOrDb;
    } else {
      ensurePrivateDir(DATA_DIR);
      this.db = new Database(dbPathOrDb);
    }

    // Refuse before any DDL when the database's schema is newer than this
    // binary's chain (#3609 step 2); a refused open touches nothing.
    assertSchemaWriterCompatible(this.db, LATEST_SCHEMA_VERSION);

    if (!options.readOnly) applySqliteConnectionPragmas(this.db);

    this._fts5Available = this.isFts5Available();

    if (!options.readOnly) this.ensureFTSTables();
    // This optional capability must be checked outside core FTS's early return.
    if (!options.readOnly && options.toolUseIndexEnabled !== undefined) {
      if (!this.isFts5Available()) this.rawIndexFailure = 'unsupported';
      else {
        try { configureToolUseIndex(this.db, options.toolUseIndexEnabled); }
        catch (error) {
          this.rawIndexFailure = 'error';
          logger.error('DB', 'Raw tool search index initialization failed', {}, error instanceof Error ? error : undefined);
        }
      }
    }
  }

  private _fts5Available: boolean;
  private rawIndexFailure?: ToolUseIndexStatus;

  async initializeMemorySubstringIndexes(signal?: AbortSignal): Promise<void> {
    if (!this._fts5Available) return;
    await ensureMemorySubstringIndex(this.db, 'observations', signal);
    await ensureMemorySubstringIndex(this.db, 'session_summaries', signal);
  }

  async configureToolUseIndex(enabled: boolean, signal?: AbortSignal): Promise<void> {
    this.rawIndexFailure = undefined;
    if (!this.isFts5Available()) { this.rawIndexFailure = 'unsupported'; return; }
    try {
      const status = await configureToolUseIndexAsync(this.db, enabled, signal);
      logger.info('DB', 'Raw tool search index configured', { status });
    } catch (error) {
      this.rawIndexFailure = 'error';
      logger.error('DB', 'Raw tool search index initialization failed', {}, error instanceof Error ? error : undefined);
    }
  }

  getToolUseIndexStatus(): ToolUseIndexStatus {
    return this.rawIndexFailure ?? toolUseIndexStatus(this.db);
  }

  searchToolUses(query: string, options: SearchOptions = {}): DeepSearchResult {
    const status = this.getToolUseIndexStatus();
    return status === 'ready' ? searchToolUses(this.db, query, options) : emptyDeepResult(status);
  }

  private ensureFTSTables(): void {
    const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all() as TableNameRow[];
    const hasObservationsFTS = tables.some(t => t.name === 'observations_fts');
    const hasSummariesFTS = tables.some(t => t.name === 'session_summaries_fts');

    // #3609 — the tables alone are not proof of a working index: a DROP TABLE
    // rebuild (v7/v9) drops the sync triggers with the table while the index
    // survives, and writes then silently stopped reaching it. Introspect the
    // triggers too; missing ones are recreated in the transaction below.
    if (
      hasObservationsFTS &&
      hasSummariesFTS &&
      this.hasAllFtsTriggers(OBSERVATIONS_FTS_TRIGGER_NAMES) &&
      this.hasAllFtsTriggers(SESSION_SUMMARIES_FTS_TRIGGER_NAMES)
    ) {
      return;
    }

    if (!this.isFts5Available()) {
      logger.warn('DB', 'FTS5 not available on this platform — skipping FTS table creation (keyword search uses LIKE)');
      return;
    }

    const repairingTriggersOnly = hasObservationsFTS && hasSummariesFTS;
    logger.info('DB', repairingTriggersOnly ? 'Converging FTS5 indexes and recreating missing sync triggers' : 'Creating FTS5 tables');

    try {
      this.db.transaction(() => {
        // The FTS DDL below is this constructor's only schema write, so the
        // writer stamp is re-checked and raised under the same write lock
        // first (#3609 step 2, #4602 review): a newer worker that stamped
        // after the constructor's initial check still refuses this one, and
        // the stamp commits only together with the DDL. A connection that
        // writes nothing — FTS tables already present, no FTS5 — records no
        // writer.
        checkAndRaiseSchemaWriterStampInTransaction(this.db, LATEST_SCHEMA_VERSION);
        // Another connection may have completed setup after the initial read.
        // Hold the writer reservation while deciding which indexes we own.
        const currentTables = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts'").all() as TableNameRow[];
        const createObservations = !currentTables.some(t => t.name === 'observations_fts');
        const createSummaries = !currentTables.some(t => t.name === 'session_summaries_fts');
        // Recreate triggers only for indexes that already exist, converging
        // each one first: rows written while the triggers were gone are absent
        // from the index, and the _ad/_au triggers would fail every
        // UPDATE/DELETE of those rows with "database disk image is malformed"
        // once they re-attach and serve their FTS 'delete' commands (#3609).
        const repairObservations = !createObservations && !this.hasAllFtsTriggers(OBSERVATIONS_FTS_TRIGGER_NAMES);
        const repairSummaries = !createSummaries && !this.hasAllFtsTriggers(SESSION_SUMMARIES_FTS_TRIGGER_NAMES);
        this.createFTSTablesAndTriggers(createObservations, createSummaries);
        if (repairObservations) {
          this.rebuildFtsIndex('observations_fts');
          this.db.run(OBSERVATIONS_FTS_TRIGGERS_SQL);
        }
        if (repairSummaries) {
          this.rebuildFtsIndex('session_summaries_fts');
          this.db.run(SESSION_SUMMARIES_FTS_TRIGGERS_SQL);
        }
      }).immediate();
      logger.info('DB', repairingTriggersOnly ? 'FTS5 indexes converged and sync triggers recreated' : 'FTS5 tables created successfully');
    } catch (error) {
      if (error instanceof SchemaNewerThanBinaryError) {
        throw error;
      }
      this._fts5Available = false;
      logger.warn('DB', 'FTS5 table creation failed — keyword search will use LIKE queries', {}, error instanceof Error ? error : undefined);
    }
  }

  /** True when every trigger in `names` exists — presence, not its DDL (v54 owns the shape). */
  private hasAllFtsTriggers(names: string[]): boolean {
    const placeholders = names.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND name IN (${placeholders})`)
      .all(...names) as { name: string }[];
    return rows.length === names.length;
  }

  /**
   * Converge a surviving external-content index with its content table by
   * re-deriving the whole index from the content table. Rows written while the
   * sync triggers were gone (the v7/v9 window, #3609) never reached the index,
   * and the _ad/_au triggers answer every UPDATE/DELETE of such a row with an
   * FTS 'delete' command — for a rowid the index does not hold, FTS5 fails the
   * write with SQLITE_CORRUPT, surfaced by Bun SQLite as "database disk image
   * is malformed". 'rebuild' is the documented, idempotent resync: no drift
   * detection, no per-row backfill bookkeeping, and a fully consistent index
   * converges to itself. One-time cost — the repair only runs while triggers
   * are missing.
   */
  private rebuildFtsIndex(ftsTable: 'observations_fts' | 'session_summaries_fts'): void {
    this.db.run(`INSERT INTO ${ftsTable}(${ftsTable}) VALUES('rebuild')`);
  }

  private isFts5Available(): boolean {
    try {
      this.db.run('CREATE VIRTUAL TABLE temp._fts5_probe USING fts5(test_column)');
      this.db.run('DROP TABLE temp._fts5_probe');
      return true;
    } catch (error) {
      logger.debug('DB', 'FTS5 probe failed — FTS5 unavailable on this platform', undefined, error instanceof Error ? error : new Error(String(error)));
      return false;
    }
  }

  /** An existing index can still be read when the writable probe is denied. */
  private canReadFtsIndex(table: 'observations_fts' | 'session_summaries_fts'): boolean {
    try {
      // Preparing this read loads the virtual table and checks MATCH support
      // without creating tables, changing the connection or scanning rows.
      this.db.prepare(`SELECT rowid FROM ${table} WHERE ${table} MATCH ? LIMIT 0`).all('"fts_read_probe"');
      return true;
    } catch {
      return false;
    }
  }

  private createFTSTablesAndTriggers(createObservations: boolean, createSummaries: boolean): void {
    // Backfill only newly created indexes: reinserting into an existing FTS5
    // external-content index can corrupt its delete/update bookkeeping.
    if (createObservations) {
      this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts USING fts5(
          title,
          subtitle,
          narrative,
          text,
          facts,
          concepts,
          content='observations',
          content_rowid='id',
          tokenize='${MEMORY_FTS_TOKENIZER}'
        );
      `);

      this.db.run(`
        INSERT INTO observations_fts(rowid, title, subtitle, narrative, text, facts, concepts)
        SELECT id, title, subtitle, narrative, text, facts, concepts
        FROM observations;
      `);

      this.db.run(OBSERVATIONS_FTS_TRIGGERS_SQL);
    }

    if (createSummaries) {
      this.db.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS session_summaries_fts USING fts5(
          request,
          investigated,
          learned,
          completed,
          next_steps,
          notes,
          content='session_summaries',
          content_rowid='id',
          tokenize='${MEMORY_FTS_TOKENIZER}'
        );
      `);

      this.db.run(`
        INSERT INTO session_summaries_fts(rowid, request, investigated, learned, completed, next_steps, notes)
        SELECT id, request, investigated, learned, completed, next_steps, notes
        FROM session_summaries;
      `);

      this.db.run(SESSION_SUMMARIES_FTS_TRIGGERS_SQL);
    }
  }

  /** A project's own and merged-in rows, counted in the project indexes without reading a row. */
  private countProjectObservations(projects: string[]): number {
    return this.db.query<{ total: number }, [string]>(`
      SELECT (SELECT COUNT(*) FROM observations WHERE project COLLATE NOCASE IN (SELECT value FROM json_each(?1)))
        + (SELECT COUNT(*) FROM observations WHERE merged_into_project COLLATE NOCASE IN (SELECT value FROM json_each(?1))) AS total
    `).get(JSON.stringify(projects))!.total;
  }

  private buildFilterClause(
    filters: VectorScopeFilters,
    params: any[],
    tableAlias: string = 'o',
    requireCriterion = false,
    excludeTopOfMind = true,
    dateOrdered = false,
  ): string {
    const conditions: string[] = [];

    if (tableAlias === 'o' && filters.excludeSuperseded === true) {
      conditions.push('o.superseded_by IS NULL');
    }

    if (filters.recordId !== undefined) {
      conditions.push(`${tableAlias}.id = ?`);
      params.push(filters.recordId);
    }

    // Source-scoping (#2389): when a platformSource is supplied, restrict to
    // rows whose owning sdk_session has that platform_source. observations and
    // session_summaries both carry memory_session_id, which is the FK into
    // sdk_sessions. COALESCE mirrors PaginationHelper: legacy rows with a NULL
    // platform_source are treated as 'claude' so they never bleed into a
    // codex/other-agent search.
    if (filters.platformSource) {
      conditions.push(
        `COALESCE(NULLIF((SELECT s2.platform_source FROM sdk_sessions s2 WHERE s2.memory_session_id = ${tableAlias}.memory_session_id), ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`
      );
      params.push(normalizePlatformSource(filters.platformSource));
    }

    if (filters.type) {
      const types = Array.isArray(filters.type) ? filters.type : [filters.type];
      const ofType = `type IN (${types.map(() => '?').join(',')})`;
      // The type index holds no dates, so SQLite reads and sorts every row of a type.
      // A common type fills a page sooner by date: `+` leaves that index out. These
      // other filters can leave too few rows to fill one, so they keep it.
      const narrowed = filters.concepts || filters.files || filters.hasToolError || filters.platformSource;
      let common = false;
      if (dateOrdered && !narrowed) {
        // Without the type index a project read goes through the project's own rows,
        // which only pays off when the type has at least as many.
        const projects = scopedProjects(filters);
        const commonFrom = projects.length > 0 ? this.countProjectObservations(projects) : COMMON_TYPE_ROWS;
        common = this.db.query<{ total: number }, Array<string | number>>(
          `SELECT COUNT(*) AS total FROM (SELECT 1 FROM observations WHERE ${ofType} LIMIT ?)`,
        ).get(...types, commonFrom)!.total === commonFrom;
      }
      conditions.push(`${common ? '+' : ''}${tableAlias}.${ofType}`);
      params.push(...types);
    }

    if (filters.dateRange) {
      const { start, end } = filters.dateRange;
      // Imported seconds rows must use the same date window as their millisecond peers.
      const epoch = asMs(`${tableAlias}.created_at_epoch`);
      if (start != null && start !== '') {
        conditions.push(`${epoch} >= ?`);
        params.push(resolveDateBound(start, 'start'));
      }
      if (end != null && end !== '') {
        conditions.push(`${epoch} <= ?`);
        params.push(resolveDateBound(end, 'end'));
      }
    }

    if (filters.concepts) {
      const concepts = Array.isArray(filters.concepts) ? filters.concepts : [filters.concepts];
      const conceptColumn = `${tableAlias}.concepts`;
      // Legacy concepts can be a plain string or JSON string, matching sync's list reader.
      const conceptArray = `CASE WHEN json_valid(${conceptColumn}) THEN CASE
        WHEN json_type(${conceptColumn}) = 'array' THEN ${conceptColumn}
        WHEN json_type(${conceptColumn}) = 'text' THEN json_array(json_extract(${conceptColumn}, '$'))
        ELSE json_array(${conceptColumn}) END ELSE json_array(${conceptColumn}) END`;
      const conceptConditions = concepts.map(() => {
        return `EXISTS (SELECT 1 FROM json_each(${conceptArray}) WHERE type = 'text' AND value = ?)`;
      });
      if (conceptConditions.length > 0) {
        conditions.push(`(${conceptConditions.join(' OR ')})`);
        params.push(...concepts);
      }
    }

    if (filters.files) {
      const files = Array.isArray(filters.files) ? filters.files : [filters.files];
      const changedFilesColumn = tableAlias === 's' ? 'files_edited' : 'files_modified';
      const fileConditions = files.map(() => {
        return `(
          EXISTS (SELECT 1 FROM json_each(${SessionSearch.fileArrayJson(`${tableAlias}.files_read`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
          OR EXISTS (SELECT 1 FROM json_each(${SessionSearch.fileArrayJson(`${tableAlias}.${changedFilesColumn}`)}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\')
        )`;
      });
      if (fileConditions.length > 0) {
        conditions.push(`(${fileConditions.join(' OR ')})`);
        files.forEach(file => {
          // Compare equivalent separators before escaping literal LIKE characters.
          const literal = file.replace(/\\/g, '/').replace(/[\\%_]/g, '\\$&');
          params.push(`%${literal}%`, `%${literal}%`);
        });
      }
    }

    if (filters.hasToolError === true && tableAlias === 'o') {
      conditions.push(toolErrorMetadataSqlPredicate(tableAlias));
    }

    // An explicit project is a criterion. The viewer's default exclusion only narrows a search.
    const projects = scopedProjects(filters);
    const scope = projects.length > 0
      ? projectRowScopeSql(this.db, tableAlias === 's' ? 'session_summaries' : 'observations', tableAlias, projects)
      : searchProjectScopeSql(tableAlias, {
        viewerSearch: filters.viewerSearch && (!requireCriterion || conditions.length > 0),
        // Outside the viewer only observations need it: top of mind writes no summaries or prompts.
        defaultExclusion: (!requireCriterion || conditions.length > 0) && (filters.viewerSearch === true || (tableAlias === 'o' && excludeTopOfMind)),
      }, { includeMerged: true });
    if (scope) {
      conditions.push(scope.sql);
      params.push(...scope.params);
    }

    if (requireCriterion && conditions.length === 0) return '';

    // Branch-scoped memory narrows a search; it is never a criterion by itself.
    const branchFilter = branchScopeSql(`${tableAlias}.commit_sha`, filters.branchScope);
    if (branchFilter) {
      conditions.push(branchFilter.sql);
      params.push(...branchFilter.params);
    }

    // The viewer feed requires a session for summaries and keeps orphaned observations.
    if (filters.viewerSearch && tableAlias === 's') {
      conditions.push('EXISTS (SELECT 1 FROM sdk_sessions owner WHERE owner.memory_session_id = s.memory_session_id)');
    }

    return conditions.join(' AND ');
  }

  /**
   * Scripts whose runs FTS5's unicode61 tokenizer cannot split: Hiragana, Katakana, the CJK
   * ideograph blocks, Bopomofo, and Hangul. unicode61 breaks on Unicode whitespace and
   * punctuation, and these scripts put neither between the characters of a run — so a run
   * folds into a single token and no substring of it can ever match (#3801), which is every
   * query a user types in them.
   *
   * Korean does space its words, so only the sub-word case is affected there — but that is
   * still every partial-word query. Measured directly against `tokenize='unicode61'`:
   *
   *   설정   inside 설정을            -> 0 rows
   *   설정을 as a whole token         -> 1 row
   *   ㄓㄨ   inside ㄓㄨㄛ            -> 0 rows
   *   项目   inside 修改了项目配置    -> 0 rows
   *
   * Bopomofo and Hangul were raised in review on #3810. The blocks are adjacent, so
   * \u3100-\u318F covers Bopomofo together with the Hangul compatibility jamo beside it.
   *
   * Thai, Lao, Myanmar and Khmer write words without spaces too, so a run of them folds
   * into one token the same way (`ภาษาไทย` inside a longer Thai run -> 0 rows).
   */
  private static readonly UNSEGMENTED_SCRIPT = UNSEGMENTED_SCRIPT;
  static readonly MAX_SUBSTRING_TERMS = MAX_SUBSTRING_TERMS;

  /** Fewest query terms before an AND query with no match is widened to any term (see buildFTSAnyTermQuery). */
  private static readonly MIN_ANY_TERM_TOKENS = 3;

  /**
   * Build an FTS5 query that preserves literal-token safety while allowing multi-word
   * input to behave as an AND of terms instead of an exact phrase.
   *
   * Tokens with no letter or digit (a lone `-`, `&`, `—`) are dropped: unicode61 indexes
   * nothing for them, so each would become an empty phrase that matches no row and, ANDed
   * in, would zero out the whole query.
   */
  private static readonly buildFTSMatchQuery = buildFTSMatchQuery;

  /**
   * The same quoted tokens as buildFTSMatchQuery, joined with OR, for a query whose terms never all appear in one
   * row. A natural-language question ("when did we change the retry limit") almost never has every word in one
   * observation, so the AND query matches nothing; OR lets FTS5's bm25 rank the rows that share the most, and the
   * rarest, terms first. Queries of one or two terms stay keyword queries, matched with AND as #4130 intends
   * ("authentication bug" must not widen to every row that mentions "bug"); widening starts at three terms, where
   * a query reads as a question. Null when the query is not widened.
   *
   * The OR is bounded by prompt size (#4804): FTS5 scores every row holding any term before the filters apply, so
   * an OR of every word of a long prompt ran for minutes on a large store. Document frequencies come from an
   * fts5vocab table in this connection's temp schema, looked up one term at a time.
   *
   *   prompt chars | terms kept
   *   < 200        | its tokens, deduplicated, minus those whose rarest word is in >= 30% of rows; at most 40, rarest first
   *   200..600     | the same, at most 60
   *   >= 600       | the first 40 distinct words of >= 3 characters that are in at least one row and in < 2% of rows
   *
   * If the short/medium selection has no positive-frequency token, admit the least frequent excluded tokens within a
   * fixed candidate-document budget. Relative frequency alone can otherwise exclude every matching word in a
   * small or topic-focused store, leaving only absent question words.
   *
   * Without the vocabulary (no FTS5 vocab module, or a connection that cannot create temp tables) the tokens are
   * deduplicated and capped at 40.
   */
  private buildFTSAnyTermQuery(query: string, ftsTable: AnyTermFtsTable): string | null {
    const tokens = (query.match(/\S+/g) ?? []).filter(token => /[\p{L}\p{N}]/u.test(token));
    if (tokens.length < SessionSearch.MIN_ANY_TERM_TOKENS) {
      return null;
    }

    const docFrequency = this.termDocFrequency(ftsTable);
    const length = [...query].length;
    let picked: string[];
    if (!docFrequency) {
      picked = SessionSearch.dedupeTokens(tokens).slice(0, SessionSearch.ANY_TERM_LONG_PROMPT_CAP);
    } else if (length < SessionSearch.ANY_TERM_SHORT_PROMPT_CHARS) {
      picked = SessionSearch.pickRareTokens(tokens, docFrequency, SessionSearch.ANY_TERM_SHORT_PROMPT_CAP);
    } else if (length < SessionSearch.ANY_TERM_MEDIUM_PROMPT_CHARS) {
      picked = SessionSearch.pickRareTokens(tokens, docFrequency, SessionSearch.ANY_TERM_MEDIUM_PROMPT_CAP);
    } else {
      const words = this.indexedQueryWords(query);
      picked = words === null
        ? SessionSearch.dedupeTokens(tokens).slice(0, SessionSearch.ANY_TERM_LONG_PROMPT_CAP)
        : SessionSearch.pickRareWords(words, docFrequency);
    }

    if (picked.length === 0) {
      return null;
    }
    return picked
      .map(token => `"${token.replace(/"/g, '""')}"`)
      .join(' OR ');
  }

  private static readonly ANY_TERM_SHORT_PROMPT_CHARS = 200;
  private static readonly ANY_TERM_MEDIUM_PROMPT_CHARS = 600;
  private static readonly ANY_TERM_SHORT_PROMPT_CAP = 40;
  private static readonly ANY_TERM_MEDIUM_PROMPT_CAP = 60;
  private static readonly ANY_TERM_LONG_PROMPT_CAP = 40;
  /** Short and medium prompts drop a token whose rarest word is in this share of rows or more. */
  private static readonly ANY_TERM_COMMON_SHARE = 0.30;
  /** Candidate-document upper bound for new terms admitted when the short/medium selection has no positive frequency. */
  private static readonly ANY_TERM_MATCHING_DOCUMENT_BUDGET = 1024;
  /** Long prompts keep only words in less than this share of rows. */
  private static readonly ANY_TERM_LONG_PROMPT_MAX_SHARE = 0.02;
  private static readonly ANY_TERM_LONG_PROMPT_MIN_WORD_CHARS = 3;
  private static readonly ANY_TERM_CONTENT_TABLES: Record<AnyTermFtsTable, string> = {
    observations_fts: 'observations',
    session_summaries_fts: 'session_summaries',
  };

  /** Per FTS table: the temp-schema vocabulary lookup, or null once it could not be created on this connection. */
  private readonly vocabLookups = new Map<AnyTermFtsTable, Statement | null>();

  /**
   * A document-frequency reader for one query: `(word) => rows holding it`, plus the row count. Null when the
   * vocabulary is unavailable. The lookup accepts the exact indexed spelling; JavaScript Unicode folding
   * differs from unicode61 for Greek accents/final sigma, Cyrillic breve and compound Latin accents.
   */
  private termDocFrequency(ftsTable: AnyTermFtsTable): DocFrequency | null {
    if (!this.vocabLookups.has(ftsTable)) {
      let lookup: Statement | null = null;
      try {
        this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.${ftsTable}_vocab USING fts5vocab(main, '${ftsTable}', 'row')`);
        lookup = this.db.prepare(`SELECT doc FROM temp.${ftsTable}_vocab WHERE term = ?`);
      } catch (error) {
        logger.debug('DB', 'FTS5 vocabulary unavailable; any-term queries are capped without frequencies', { ftsTable }, error instanceof Error ? error : undefined);
      }
      this.vocabLookups.set(ftsTable, lookup);
    }
    const lookup = this.vocabLookups.get(ftsTable);
    if (!lookup) {
      return null;
    }
    try {
      const contentTable = SessionSearch.ANY_TERM_CONTENT_TABLES[ftsTable];
      const stored = (this.db.prepare(`SELECT count(*) AS n FROM ${contentTable}`).get() as { n: number }).n;
      // Top of mind keeps its records among the observations, one for each memory search that found nothing.
      // A search of the notes leaves them out, so they must not make a word common either: the more searches
      // failed, the less of what is saved would be found.
      const hidden = ftsTable === 'observations_fts'
        ? (this.db.prepare('SELECT count(*) AS n FROM observations WHERE project = ?').get(TOP_OF_MIND_PROJECT) as { n: number }).n
        : 0;
      // `+rowid` filters the matches; a plain rowid would look every hidden row up in the index on its own.
      const hiddenRows = hidden === 0 ? null : this.db.prepare(`
        SELECT count(*) AS n FROM observations_fts
        WHERE observations_fts MATCH ? AND +rowid IN (SELECT id FROM observations WHERE project = ?)`);
      const total = stored - hidden;
      const common = SessionSearch.commonRowLimit(total, SessionSearch.ANY_TERM_COMMON_SHARE);
      const cache = new Map<string, number>();
      const rows = (term: string): number => {
        let doc = cache.get(term);
        if (doc === undefined) {
          doc = (lookup.get(term) as { doc: number } | null)?.doc ?? 0;
          // A word that is common without any of the hidden rows needs no exact count.
          if (hiddenRows && doc > 0 && doc - hidden < common) {
            doc -= (hiddenRows.get(`"${term.replace(/"/g, '""')}"`, TOP_OF_MIND_PROJECT) as { n: number }).n;
          }
          cache.set(term, doc);
        }
        return doc;
      };
      return { rows, total };
    } catch (error) {
      logger.debug('DB', 'FTS5 vocabulary lookup failed; any-term queries are capped without frequencies', { ftsTable }, error instanceof Error ? error : undefined);
      this.vocabLookups.set(ftsTable, null);
      return null;
    }
  }

  private queryWordReader: { clear: Statement; insert: Statement; read: Statement } | null | undefined;

  /**
   * Read the words SQLite actually indexes, in their original order. NFD accent stripping is not unicode61:
   * it keeps non-Latin accents, folds final sigma, and preserves compound Latin accents in its default mode.
   * The one-document contentless index lives only in this connection's temp schema, including on read-only
   * database opens. Clear it after every query so neither indexed query words nor content accumulate.
   */
  private indexedQueryWords(query: string): string[] | null {
    try {
      if (this.queryWordReader === undefined) {
        this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words
          USING fts5(text, content='', tokenize='${MEMORY_FTS_TOKENIZER}')`);
        this.db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp._any_term_words_vocab
          USING fts5vocab(temp, '_any_term_words', 'instance')`);
        this.queryWordReader = {
          clear: this.db.prepare("INSERT INTO temp._any_term_words(_any_term_words) VALUES ('delete-all')"),
          insert: this.db.prepare('INSERT INTO temp._any_term_words(rowid, text) VALUES (1, ?)'),
          read: this.db.prepare('SELECT term FROM temp._any_term_words_vocab ORDER BY offset'),
        };
      }
      const reader = this.queryWordReader;
      if (!reader) return null;
      // A failed read or cleanup must also undo the insertion. Contentless FTS inserts at the same rowid
      // do not remove its old indexed words, so leaving any behind would pollute another reader's query.
      return this.db.transaction(() => {
        reader.insert.run(query);
        const words = (reader.read.all() as { term: string }[]).map(row => row.term);
        reader.clear.run();
        return words;
      })();
    } catch (error) {
      this.queryWordReader = null;
      logger.debug('DB', 'FTS5 query tokenizer unavailable; any-term queries are capped without frequencies', {}, error instanceof Error ? error : undefined);
      return null;
    }
  }

  /** A token is as common as its rarest word: FTS splits `qa-hub,` into `qa` and `hub`, and a phrase needs both. */
  private static tokenRows(token: string, docFrequency: DocFrequency): number {
    const words = token.match(/[\p{L}\p{N}]+/gu) ?? [];
    // Preserve the short/medium selection contract and its conservative non-ASCII admission cost (#4956).
    // Long prompts use indexedQueryWords instead: they require a proven positive frequency to retain a word.
    return words.length === 0 ? 0 : Math.min(...words.map(word =>
      docFrequency.rows(word.toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, ''))));
  }

  /**
   * Rows at or above which a word counts as common. A word in a single row is never common, so a small store
   * still widens: 2% of 30 rows is less than one row.
   */
  private static commonRowLimit(total: number, share: number): number {
    return Math.max(total * share, 2);
  }

  /** Tokens deduplicated case-insensitively, keeping each one's first spelling: `Retry retry RETRY` is one term. */
  private static dedupeTokens(tokens: string[]): string[] {
    const seen = new Set<string>();
    return tokens.filter(token => {
      const key = token.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  private static pickRareTokens(tokens: string[], docFrequency: DocFrequency, cap: number): string[] {
    const limit = SessionSearch.commonRowLimit(docFrequency.total, SessionSearch.ANY_TERM_COMMON_SHARE);
    const distinct = SessionSearch.dedupeTokens(tokens);
    const kept = distinct.filter(token => SessionSearch.tokenRows(token, docFrequency) < limit);
    const picked = kept.length <= cap ? kept : kept
      .map(token => ({ token, rows: SessionSearch.tokenRows(token, docFrequency) }))
      .sort((a, b) => a.rows - b.rows)
      .slice(0, cap)
      .map(entry => entry.token);
    if (picked.some(token => SessionSearch.tokenRows(token, docFrequency) > 0)) {
      return picked;
    }

    // Zero estimated frequency does not prove a Unicode token cannot match. Preserve the original selection;
    // only its remaining term slots and the new-candidate budget are available for excluded terms.
    const matching = [...picked];
    let documents = 0;
    const excluded = distinct
      .map(token => ({ token, rows: SessionSearch.tokenRows(token, docFrequency) }))
      .filter(entry => entry.rows >= limit)
      .sort((a, b) => a.rows - b.rows);
    for (const { token, rows } of excluded) {
      if (matching.length === cap) break;
      // Short/medium tokenRows folding is approximate: unicode61 preserves some non-Latin accents.
      // Charge non-ASCII tokens for the whole store so a different indexed spelling cannot exceed the budget.
      const candidates = /[^\x00-\x7F]/.test(token) ? docFrequency.total : rows;
      if (documents + candidates > SessionSearch.ANY_TERM_MATCHING_DOCUMENT_BUDGET) continue;
      matching.push(token);
      documents += candidates;
    }
    return matching;
  }

  private static pickRareWords(indexedWords: string[], docFrequency: DocFrequency): string[] {
    const limit = SessionSearch.commonRowLimit(docFrequency.total, SessionSearch.ANY_TERM_LONG_PROMPT_MAX_SHARE);
    const words = new Set(indexedWords.filter(word =>
      [...word].length >= SessionSearch.ANY_TERM_LONG_PROMPT_MIN_WORD_CHARS));
    const kept: string[] = [];
    for (const word of words) {
      const rows = docFrequency.rows(word);
      if (rows > 0 && rows < limit) {
        kept.push(word);
        if (kept.length === SessionSearch.ANY_TERM_LONG_PROMPT_CAP) {
          break;
        }
      }
    }
    return kept;
  }

  private buildOrderClause(
    orderBy: SearchOptions['orderBy'] = 'relevance', hasFTS = true, ftsTable = 'observations_fts', viewerEpoch?: string,
  ): string {
    const epoch = viewerEpoch ?? asMs('o.created_at_epoch');
    const tieBreaker = viewerEpoch ? ', o.id DESC' : '';
    switch (orderBy) {
      case 'relevance':
        return hasFTS ? `ORDER BY ${ftsTable}.rank ASC${tieBreaker}` : `ORDER BY ${epoch} DESC${tieBreaker}`;
      case 'date_desc':
        return `ORDER BY ${epoch} DESC, o.id DESC`;
      case 'date_asc':
        return `ORDER BY ${epoch} ASC, o.id ASC`;
      default:
        return `ORDER BY ${epoch} DESC${tieBreaker}`;
    }
  }

  private static projectObservationRow(
    row: ObservationSearchResult & { metadata?: unknown },
    keepMetadata = false,
  ): ObservationSearchResult {
    const { metadata, ...rest } = withObservationAttribution(row);
    return {
      ...rest,
      ...(keepMetadata ? { metadata } : {}),
      ...projectToolErrorQualification(metadata),
    };
  }

  /**
   * The rows a search by meaning may rank, by the same row predicates keyword
   * search applies. Undefined means every row of the kind.
   */
  async getVectorScopeIds(kind: DocKind, filters: VectorScopeFilters): Promise<{ has(id: number): boolean } | undefined> {
    const params: any[] = [];
    const maxId = (table: string) =>
      this.db.query<{ id: number | null }, []>(`SELECT MAX(id) AS id FROM ${table}`).get()?.id ?? 0;
    const readScope = (table: string, id: string, from: string, where: string) => {
      const statement = this.db.query(`SELECT ${id} FROM ${from} WHERE (${where}) AND ${id} > ? AND ${id} <= ? ORDER BY ${id}`);
      // Seek by primary key only. Searching for the next filtered match
      // could scan the entire table without yielding to the event loop.
      return compactScopeIds(
        maxId(table),
        (above, upTo) => streamRows(statement, ...params, above, upTo) as Iterable<{ id: number }>,
        above => this.db.query<{ id: number }, [number]>(`SELECT id FROM ${table} WHERE id > ? ORDER BY id LIMIT 1`).get(above)?.id,
      );
    };
    if (kind === 'prompt') {
      const conditions = this.promptFilterConditions(filters, params);
      this.addPromptScope(filters, conditions, params);
      if (filters.viewerSearch) conditions.push(VISIBLE_USER_PROMPT_SQL);
      if (conditions.length === 0) return undefined;
      return readScope('user_prompts', 'up.id', 'user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id', conditions.join(' AND '));
    }

    const scoped = kind === 'summary' ? { ...filters, type: undefined, concepts: undefined } : filters;
    const alias = kind === 'summary' ? 's' : 'o';
    // Top of mind's observations are never embedded, so a vector scope needs no clause for them.
    const where = this.buildFilterClause(scoped, params, alias, false, false);
    if (!where) return undefined;
    const table = kind === 'summary' ? 'session_summaries' : 'observations';
    const projects = scopedProjects(scoped);
    const onlyProject = projects.length > 0 && where === projectRowScopeSql(this.db, table, alias, projects).sql;
    if (!onlyProject) return readScope(table, `${alias}.id`, `${table} ${alias}`, where);

    // The project and merged-project indexes hold the row id, so a project's ids come from them alone.
    // `project = … OR merged_into_project = …` can make SQLite read every row of the store, bodies included.
    // Another filter needs the rows anyway. Looking each one up by id was up to six times slower on macOS's SQLite.
    const keys = JSON.stringify(projects);
    const columns = ['project', 'merged_into_project'];
    const statement = this.db.query(`${columns.map(column => `
      SELECT id FROM ${table}
      WHERE ${column} COLLATE NOCASE IN (SELECT value FROM json_each(?1)) AND id > ?2 AND id <= ?3`).join(' UNION ')} ORDER BY id`);
    // Seek in the same covering indexes, one entry per project and column.
    const next = this.db.query<{ id: number | null }, [string, number]>(`
      SELECT MIN(id) AS id FROM (${columns.map(column => `
        SELECT (SELECT id FROM ${table} WHERE ${column} COLLATE NOCASE = p.value AND id > ?2 ORDER BY id LIMIT 1) AS id
        FROM json_each(?1) p`).join(' UNION ALL ')})`);
    return compactScopeIds(
      maxId(table),
      (above, upTo) => streamRows(statement, keys, above, upTo) as Iterable<{ id: number }>,
      above => next.get(keys, above)?.id ?? undefined,
    );
  }

  /**
   * Relevance order for scripts FTS5 cannot segment: a match in a title counts
   * for more than one in the body. The viewer keeps its date-ordered matches.
   */
  private substringRelevanceOrder(
    query: string,
    alias: 'o' | 's',
    filters: VectorScopeFilters,
    orderBy: SearchOptions['orderBy'],
    weights: Record<string, number>,
  ): { sql: string; params: string[] } | undefined {
    if (filters.viewerSearch || orderBy !== 'relevance' || !SessionSearch.UNSEGMENTED_SCRIPT.test(query)) return undefined;
    const terms = buildSubstringClause(query, [`${alias}.id`]).params;
    const score = Object.entries(weights).map(([column, weight]) =>
      `${weight} * COALESCE(${alias}.${column} LIKE term.value ESCAPE '\\', 0)`,
    ).join(' + ');
    return {
      sql: `ORDER BY (SELECT SUM(${score}) FROM json_each(?) term) DESC, ${asMs(`${alias}.created_at_epoch`)} DESC, ${alias}.id DESC`,
      params: [JSON.stringify(terms)],
    };
  }

  private searchObservationsBySubstring(
    query: string,
    filters: SearchFilters,
    orderBy: SearchOptions['orderBy'],
    limit: number,
    offset: number,
  ): ObservationSearchResult[] {
    const { viewerSearch = false } = filters;
    // The viewer's columns include the file lists. A query with non-ASCII case is rechecked against the text alone.
    const named = viewerSearch || hasUnicodeCase(query) ? null
      : matchNamedFiles(query, words => indexedMemorySubstringClause(this.db, 'observations', 'o', words));
    const match = named ?? indexedMemorySubstringClause(this.db, 'observations', 'o', query, viewerSearch);
    const filterParams: any[] = [];
    const filterClause = this.buildFilterClause(filters, filterParams, 'o');
    const relevance = this.substringRelevanceOrder(query, 'o', filters, orderBy, { title: 3, subtitle: 2, narrative: 1, facts: 1, text: 0.5 });

    const idsSql = `
      SELECT o.id
      FROM observations o
      WHERE ${match.clause}
      ${filterClause ? 'AND ' + filterClause : ''}
      ${relevance?.sql ?? this.buildOrderClause(orderBy, false, undefined, viewerSearch ? asMs('o.created_at_epoch') : undefined)}
    `;

    return pageMemorySubstringMatches<ObservationSearchResult & { metadata?: unknown }>(this.db, {
      idsSql, params: [...match.params, ...filterParams, ...(relevance?.params ?? [])], source: 'observations o', alias: 'o', projection: observationColumns(),
    }, match, limit, offset).rows.map(row => SessionSearch.projectObservationRow(row));
  }

  private searchSessionsBySubstring(
    query: string,
    filters: SearchFilters,
    orderBy: SearchOptions['orderBy'],
    limit: number,
    offset: number,
  ): SessionSummarySearchResult[] {
    const match = indexedMemorySubstringClause(this.db, 'session_summaries', 's', query, filters.viewerSearch);
    const filterOptions = { ...filters };
    delete filterOptions.type;
    delete filterOptions.concepts;
    const filterParams: any[] = [];
    const filterClause = this.buildFilterClause(filterOptions, filterParams, 's');
    const epoch = asMs('s.created_at_epoch');
    const orderClause = orderBy === 'date_asc'
      ? `ORDER BY ${epoch} ASC, s.id ASC`
      : `ORDER BY ${epoch} DESC, s.id DESC`;
    const relevance = this.substringRelevanceOrder(query, 's', filters, orderBy, {
      request: 3, learned: 2, completed: 2, investigated: 1, next_steps: 1, notes: 1,
    });

    const idsSql = `
      SELECT s.id
      FROM session_summaries s
      WHERE ${match.clause}
      ${filterClause ? 'AND ' + filterClause : ''}
      ${relevance?.sql ?? orderClause}
    `;

    return pageMemorySubstringMatches<SessionSummarySearchResult>(this.db, {
      idsSql, params: [...match.params, ...filterParams, ...(relevance?.params ?? [])], source: 'session_summaries s', alias: 's', projection: 's.*',
    }, match, limit, offset).rows;
  }

  searchObservations(query: string | undefined, options: SearchOptions = {}): ObservationSearchResult[] {
    return this.searchObservationsWithMatch(query, options).rows;
  }

  searchObservationsWithMatch(query: string | undefined, options: SearchOptions = {}): KeywordSearchResult<ObservationSearchResult> {
    const params: any[] = [];
    const { limit = 50, offset = 0, orderBy = 'relevance', ...filters } = options;
    const { viewerSearch = false } = filters;
    const epoch = viewerSearch ? asMs('o.created_at_epoch') : undefined;

    if (!query) {
      const filterClause = this.buildFilterClause(filters, params, 'o', true, true, true);
      if (!filterClause) {
        // No query text and no filters: nothing to match, so return an empty
        // result set rather than treating a benign empty search as an error.
        return { rows: [], widened: false };
      }

      const orderClause = this.buildOrderClause(orderBy, false, undefined, epoch);

      const sql = `
        SELECT ${observationColumns()}
        FROM observations o
        WHERE ${filterClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `;

      params.push(limit, offset);
      return {
        rows: (this.db.prepare(sql).all(...params) as Array<ObservationSearchResult & { metadata?: unknown }>)
          .map(row => SessionSearch.projectObservationRow(row)),
        widened: false,
      };
    }

    if (SessionSearch.UNSEGMENTED_SCRIPT.test(query) || (viewerSearch && viewerRecordIdText(query) !== undefined)) {
      return { rows: this.searchObservationsBySubstring(query, filters, orderBy, limit, offset), widened: false };
    }

    if (this._fts5Available || this.canReadFtsIndex('observations_fts')) {
      const filterClause = this.buildFilterClause(filters, params, 'o');
      const orderClause = this.buildOrderClause(orderBy, true, 'observations_fts', epoch);

      const sql = SessionSearch.ftsPageSql('observations', 'o', filterClause, orderClause, orderBy);

      params.unshift(SessionSearch.buildFTSMatchQuery(query));

      if (viewerSearch) {
        const match = indexedMemorySubstringClause(this.db, 'observations', 'o', query, true);
        const substringRows = this.searchFtsWithSubstrings<ObservationSearchResult & { metadata?: unknown }>(
          'observations_fts', 'observations o', 'o', match,
          filterClause, params, orderBy === 'relevance' ? undefined : orderClause, limit, offset,
        );
        if (substringRows) return { rows: substringRows.map(row => SessionSearch.projectObservationRow(row)), widened: false };
        const anyTermRows = this.searchFtsAnyTerm<ObservationSearchResult & { metadata?: unknown }>(sql, query, params, limit, offset, 'observations_fts');
        return {
          rows: (anyTermRows ?? []).map(row => SessionSearch.projectObservationRow(row)),
          widened: anyTermRows !== null,
        };
      }

      const isRelevance = orderBy === 'relevance';
      const decisionChains: number[][] = [];
      const named = matchNamedFiles(query, words => ({
        clause: 'o.id IN (SELECT rowid FROM observations_fts WHERE observations_fts MATCH ?)',
        params: [SessionSearch.buildFTSMatchQuery(words)],
      }));
      // Text matches keep their rank. Observations that only read or changed a named file follow, newest first.
      const readRows = (count: number, start: number) => (named
        ? this.searchFtsWithSubstrings(
            'observations_fts', 'observations o', 'o', named,
            filterClause, params, isRelevance ? undefined : orderClause, count, start,
          ) ?? []
        : this.db.prepare(sql).all(...params, count, start)) as Array<ObservationSearchResult & { metadata?: unknown }>;

      let exactRows: Array<ObservationSearchResult & { metadata?: unknown }> | null;
      try {
        if (isRelevance) {
          exactRows = this.queryWithDecisionChainOrdering(
            readRows,
            limit,
            offset,
            headRows => reorderDecisionChains(
              headRows.map(row => ({ row, score: 1 })),
              query,
              { isExactMatch: true, orderedChains: decisionChains },
            ).map(entry => entry.row),
          );
        } else {
          const rows = readRows(limit, offset);
          exactRows = (rows.length > 0 || (offset > 0 && readRows(1, 0).length > 0))
            ? rows
            : null;
        }
      } catch (error) {
        logger.warn('DB', 'FTS5 observation search failed', {}, error instanceof Error ? error : undefined);
        throw error;
      }
      // An empty page past the end of real FTS matches stays empty.
      if (exactRows !== null) {
        return {
          rows: exactRows.map(row => SessionSearch.projectObservationRow(row)),
          widened: false,
          ...(decisionChains.length > 0 && { decisionChains }),
        };
      }
      // No FTS match at all. unicode61 folds a Latin run glued to ideographs (`payload优先使用LLM`)
      // into one token that no FTS term can reach, so answer by substring, the same way queries in
      // unsegmented scripts are answered. A query FTS already answers is never widened.
      const substringRows = this.searchObservationsBySubstring(query, filters, orderBy, limit, offset);
      if (substringRows.length > 0 || (offset > 0 && this.searchObservationsBySubstring(query, filters, orderBy, 1, 0).length > 0)) {
        return { rows: substringRows, widened: false };
      }
      // No row holds every term, as a token or as a substring: widen to the query's topic words, ranked by bm25.
      // A query with no topic word (all stopwords) keeps the plain any-term form.
      const { topicTokens, workspaceWords } = this.queryTopicContext(query, filters);
      const widenedRows = topicTokens.length > 0
        ? this.searchObservationTopics<ObservationSearchResult & { metadata?: unknown }>(
            sql, query, topicTokens, workspaceWords, params, limit, offset, isRelevance, decisionChains,
          )
        : this.searchFtsAnyTerm<ObservationSearchResult & { metadata?: unknown }>(sql, query, params, limit, offset, 'observations_fts');
      if (widenedRows) {
        return {
          rows: widenedRows.map(row => SessionSearch.projectObservationRow(row)),
          widened: true,
          ...(decisionChains.length > 0 && { decisionChains }),
        };
      }
      return { rows: substringRows, widened: false };
    }

    return { rows: this.searchObservationsBySubstring(query, filters, orderBy, limit, offset), widened: false };
  }

  searchSessions(query: string | undefined, options: SearchOptions = {}): SessionSummarySearchResult[] {
    return this.searchSessionsWithMatch(query, options).rows;
  }

  searchSessionsWithMatch(query: string | undefined, options: SearchOptions = {}): KeywordSearchResult<SessionSummarySearchResult> {
    const params: any[] = [];
    const { limit = 50, offset = 0, orderBy = 'relevance', ...filters } = options;
    const { viewerSearch = false } = filters;
    const epoch = asMs('s.created_at_epoch');

    if (!query) {
      const filterOptions = { ...filters };
      delete filterOptions.type;
      delete filterOptions.concepts;
      const filterClause = this.buildFilterClause(filterOptions, params, 's', true);
      if (!filterClause) {
        // No query text and no filters: nothing to match, so return an empty
        // result set rather than treating a benign empty search as an error.
        return { rows: [], widened: false };
      }

      const orderClause = orderBy === 'date_asc'
        ? `ORDER BY ${epoch} ASC, s.id ASC`
        : `ORDER BY ${epoch} DESC, s.id DESC`;

      const sql = `
        SELECT s.*, s.discovery_tokens
        FROM session_summaries s
        WHERE ${filterClause}
        ${orderClause}
        LIMIT ? OFFSET ?
      `;

      params.push(limit, offset);
      return { rows: this.db.prepare(sql).all(...params) as SessionSummarySearchResult[], widened: false };
    }

    if (SessionSearch.UNSEGMENTED_SCRIPT.test(query) || (viewerSearch && viewerRecordIdText(query) !== undefined)) {
      return { rows: this.searchSessionsBySubstring(query, filters, orderBy, limit, offset), widened: false };
    }

    if (this._fts5Available || this.canReadFtsIndex('session_summaries_fts')) {
      const filterOptions = { ...filters };
      delete filterOptions.type;
      delete filterOptions.concepts;
      const filterClause = this.buildFilterClause(filterOptions, params, 's');

      const orderClause = orderBy === 'date_asc'
        ? `ORDER BY ${epoch} ASC, s.id ASC`
        : orderBy === 'date_desc'
          ? `ORDER BY ${epoch} DESC, s.id DESC`
          : `ORDER BY session_summaries_fts.rank ASC${viewerSearch ? ', s.id DESC' : ''}`;

      const sql = SessionSearch.ftsPageSql('session_summaries', 's', filterClause, orderClause, orderBy);

      params.unshift(SessionSearch.buildFTSMatchQuery(query));

      if (viewerSearch) {
        const match = indexedMemorySubstringClause(this.db, 'session_summaries', 's', query, true);
        const substringRows = this.searchFtsWithSubstrings<SessionSummarySearchResult>(
          'session_summaries_fts', 'session_summaries s', 's', match,
          filterClause, params, orderBy === 'relevance' ? undefined : orderClause, limit, offset,
        );
        if (substringRows) return { rows: substringRows, widened: false };
        const anyTermRows = this.searchFtsAnyTerm<SessionSummarySearchResult>(sql, query, params, limit, offset, 'session_summaries_fts');
        return { rows: anyTermRows ?? [], widened: anyTermRows !== null };
      }

      let rows: SessionSummarySearchResult[];
      try {
        rows = this.db.prepare(sql).all(...params, limit, offset) as SessionSummarySearchResult[];
      } catch (error) {
        logger.warn('DB', 'FTS5 session search failed', {}, error instanceof Error ? error : undefined);
        throw error;
      }
      if (rows.length > 0 || (offset > 0 && this.db.prepare(sql).all(...params, 1, 0).length > 0)) {
        return { rows, widened: false };
      }
      // No FTS match at all: answer by substring, then widen to any term (see searchObservations).
      const substringRows = this.searchSessionsBySubstring(query, filters, orderBy, limit, offset);
      if (substringRows.length > 0 || (offset > 0 && this.searchSessionsBySubstring(query, filters, orderBy, 1, 0).length > 0)) {
        return { rows: substringRows, widened: false };
      }
      const anyTermRows = this.searchFtsAnyTerm<SessionSummarySearchResult>(sql, query, params, limit, offset, 'session_summaries_fts');
      return anyTermRows ? { rows: anyTermRows, widened: true } : { rows: substringRows, widened: false };
    }

    return { rows: this.searchSessionsBySubstring(query, filters, orderBy, limit, offset), widened: false };
  }

  /**
   * One page of keyword matches; bind the MATCH query, the filters, then limit and offset.
   * FTS5 returns rows already in rank order, but a date order is sorted by SQLite, and every
   * match goes through that sort. Sort ids alone and read the bodies of the page afterwards.
   */
  private static ftsPageSql(
    table: 'observations' | 'session_summaries', alias: string, filterClause: string, orderClause: string,
    orderBy: SearchOptions['orderBy'],
  ): string {
    const page = (columns: string) => `
      SELECT ${columns}
      FROM ${table} ${alias}
      JOIN ${table}_fts ON ${table}_fts.rowid = ${alias}.id
      WHERE ${table}_fts MATCH ?
      ${filterClause ? 'AND ' + filterClause : ''}
      ${orderClause}
      LIMIT ? OFFSET ?
    `;
    const row = table === 'observations' ? observationColumns() : `${alias}.*, ${alias}.discovery_tokens`;
    if (orderBy !== 'date_desc' && orderBy !== 'date_asc') return page(row);
    return `SELECT ${row} FROM (${page(`${alias}.id`)}) page JOIN ${table} ${alias} ON ${alias}.id = page.id ${orderClause}`;
  }

  /** Run FTS independently, merge the two legs by id, then page their union. */
  private searchFtsWithSubstrings<T>(
    ftsTable: AnyTermFtsTable,
    source: string,
    alias: string,
    match: MemorySubstringMatch,
    filterClause: string,
    [matchQuery, ...filterParams]: any[],
    dateOrder: string | undefined,
    limit: number,
    offset: number,
  ): T[] | null {
    const { requiresLiteralMatch } = match;
    // FTS5 can drop punctuation. Use its rank only for rows the substring leg also finds.
    const requireSubstringCandidate = requiresLiteralMatch ? 'HAVING max(rank IS NULL)' : '';
    const idsSql = `
      WITH candidates AS (
        SELECT rowid, rank FROM ${ftsTable} WHERE ${ftsTable} MATCH ?
        UNION ALL
        SELECT ${alias}.id, NULL FROM ${source}
        WHERE ${match.clause} ${filterClause ? 'AND ' + filterClause : ''}
      )
      SELECT ${alias}.id${match.recheck && !requiresLiteralMatch ? ', hit.rank IS NOT NULL AS already_matched' : ''}
      FROM (SELECT rowid, min(rank) AS rank FROM candidates GROUP BY rowid ${requireSubstringCandidate}) hit
      CROSS JOIN ${source} ON ${alias}.id = hit.rowid
      ${filterClause ? 'WHERE ' + filterClause : ''}
      ${dateOrder ?? `ORDER BY hit.rank IS NULL, hit.rank, ${asMs(`${alias}.created_at_epoch`)} DESC, ${alias}.id DESC`}
    `;
    const bindings = [matchQuery, ...match.params, ...filterParams, ...filterParams];
    const filter = filterClause ? `AND ${filterClause}` : '';
    // Literal queries never widen, even when the requested page is empty.
    const existenceProbe = requiresLiteralMatch ? undefined : {
      sql: `SELECT EXISTS (
        SELECT 1 FROM ${ftsTable} CROSS JOIN ${source} ON ${alias}.id = ${ftsTable}.rowid
        WHERE ${ftsTable} MATCH ? ${filter}
      ) OR EXISTS (
        SELECT 1 FROM ${source} WHERE ${match.clause} ${filter}
      ) AS found`,
      params: [matchQuery, ...filterParams, ...match.params, ...filterParams],
    };
    const { rows, hasMatches } = pageMemorySubstringMatches<T>(this.db, {
      idsSql, params: bindings, source, alias, projection: ftsTable === 'observations_fts' ? observationColumns() : `${alias}.*`, existenceProbe,
    }, match, limit, offset);
    return hasMatches || requiresLiteralMatch ? rows : null;
  }

  /**
   * Re-run an FTS search whose AND form, and the substring fallback, matched nothing with the any-term form. `params[0]` is the MATCH
   * argument and the rest are the filter parameters, as built by the callers. Returns null when the query has
   * nothing to widen or the any-term form matches nothing either.
   */
  private searchFtsAnyTerm<T>(
    sql: string,
    query: string,
    params: any[],
    limit: number,
    offset: number,
    ftsTable: AnyTermFtsTable,
  ): T[] | null {
    const matchQuery = this.buildFTSAnyTermQuery(query, ftsTable);
    if (!matchQuery) {
      return null;
    }
    const anyTermParams = [matchQuery, ...params.slice(1)];
    const rows = this.db.prepare(sql).all(...anyTermParams, limit, offset) as T[];
    if (rows.length > 0 || (offset > 0 && this.db.prepare(sql).all(...anyTermParams, 1, 0).length > 0)) {
      return rows;
    }
    return null;
  }

  /**
   * The query's words minus stopwords, and minus words that name the project or fill half its notes. When only
   * those are left, they are the topic. Empty when every word is a stopword.
   */
  private queryTopicContext(query: string, filters: SearchFilters): {
    topicTokens: string[];
    workspaceWords: Set<string>;
  } {
    const contentTokens = queryTopicTerms(query);
    const projectKeys = scopedProjects(filters);
    if (contentTokens.length === 0 || projectKeys.length === 0) {
      return { topicTokens: contentTokens, workspaceWords: new Set() };
    }
    const scopeParams: any[] = [];
    const scopeClause = this.buildFilterClause(filters, scopeParams, 'o');
    // 200 notes are enough to spot a word in half of them; no ORDER BY, so a large store is never sorted for it.
    const sample = this.db
      .prepare(`SELECT o.title, o.narrative, o.text FROM observations o ${scopeClause ? 'WHERE ' + scopeClause : ''} LIMIT 200`)
      .all(...scopeParams) as Array<{ title: string | null; narrative: string | null; text: string | null }>;
    const workspaceWords = computeWorkspaceCommonTokens(projectKeys, sample);
    const topics = contentTokens.filter(token => {
      const words = tokenizeTopicTerms(token);
      return words.length === 0 || words.some(word => !workspaceWords.has(word));
    });
    return { topicTokens: topics.length > 0 ? topics : contentTokens, workspaceWords };
  }

  private static readonly DECISION_CHAIN_REORDER_WINDOW = 200;

  /**
   * Run an FTS relevance query using a fixed DECISION_CHAIN_REORDER_WINDOW head window so
   * pagination across any page size (including pages crossing or past row 200) is deterministic
   * with zero missed or duplicated rows. Returns null when the query matches nothing.
   */
  private queryWithDecisionChainOrdering<T extends ObservationSearchResult & { metadata?: unknown }>(
    readRows: (count: number, start: number) => T[],
    limit: number,
    offset: number,
    reorder: (rows: T[]) => T[],
  ): T[] | null {
    const start = Math.max(0, offset);
    const take = Math.max(0, limit);
    const windowSize = SessionSearch.DECISION_CHAIN_REORDER_WINDOW;

    if (start >= windowSize) {
      const tailRows = readRows(take, start);
      if (tailRows.length > 0 || readRows(1, 0).length > 0) {
        return tailRows;
      }
      return null;
    }

    // One statement reads the window and whatever the page needs past it, so a note saved meanwhile
    // cannot shift a row between two reads and repeat or drop it within the page.
    const end = start + take;
    const rows = readRows(Math.max(windowSize, end), 0);
    if (rows.length === 0) return null;

    const head = rows.slice(0, windowSize);
    const orderedHead = head.length > 1 ? reorder(head) : head;
    return [...orderedHead, ...rows.slice(windowSize)].slice(start, end);
  }

  /**
   * Widen a query that matched nothing to its topic words and the indexed words sharing their stem; when none of
   * those is in any note and the query reads as a question, to related engineering terms. Every term is a whole indexed word, never a prefix, so
   * SQLite ranks, filters and pages the exact matches and no note is read to be rejected. Two topic words stay a
   * keyword query (#4130). Null when nothing matches.
   */
  private searchObservationTopics<T extends ObservationSearchResult & { metadata?: unknown }>(
    sql: string,
    query: string,
    topicTokens: string[],
    workspaceWords: ReadonlySet<string>,
    params: any[],
    limit: number,
    offset: number,
    isRelevance: boolean,
    decisionChains: number[][],
  ): T[] | null {
    const queryTokens = (query.match(/\S+/g) ?? []).filter(token => /[\p{L}\p{N}]/u.test(token));
    if (queryTokens.length === 2 && topicTokens.length === 2) return null;

    const docFrequency = this.termDocFrequency('observations_fts');
    const picked = this.pickTopicTokens(query, topicTokens, docFrequency);
    if (picked.length === 0) return null;
    // A long prompt keeps main's rare words as they are: a stem family can be far more common than its rare member.
    const isLongPrompt = [...query].length >= SessionSearch.ANY_TERM_MEDIUM_PROMPT_CHARS;
    const families = isLongPrompt || !docFrequency ? [] : picked.flatMap(token => this.indexedStemFamily(token));
    const related = queryTokens.length < SessionSearch.MIN_ANY_TERM_TOKENS ? [] : conceptSiblings(picked);

    for (const terms of [[...picked, ...families], related]) {
      const kept = SessionSearch.dedupeTokens(terms)
        .filter(term => picked.includes(term) || !docFrequency || SessionSearch.isAffordableTerm(term, docFrequency))
        .slice(0, SessionSearch.ANY_TERM_MEDIUM_PROMPT_CAP);
      if (kept.length === 0) continue;
      const topicParams = [kept.map(term => `"${term.replace(/"/g, '""')}"`).join(' OR '), ...params.slice(1)];
      if (isRelevance) {
        const reordered = this.queryWithDecisionChainOrdering<T>(
          (count, start) => this.db.prepare(sql).all(...topicParams, count, start) as T[],
          limit,
          offset,
          headRows => reorderDecisionChains(
            headRows.map(row => ({ row, score: countMatchedTopicTerms(row, topicTokens) })),
            query,
            { isExactMatch: false, qTopicToks: topicTokens, wsCommon: workspaceWords, orderedChains: decisionChains },
          ).map(entry => entry.row),
        );
        if (reordered !== null) return reordered;
        continue;
      }
      const rows = this.db.prepare(sql).all(...topicParams, limit, offset) as T[];
      if (rows.length > 0 || (offset > 0 && this.db.prepare(sql).all(...topicParams, 1, 0).length > 0)) {
        return rows;
      }
    }
    return null;
  }

  /** The same bounds by prompt size as buildFTSAnyTermQuery, applied to topic words. */
  private pickTopicTokens(query: string, topicTokens: string[], docFrequency: DocFrequency | null): string[] {
    const length = [...query].length;
    if (!docFrequency) return topicTokens.slice(0, SessionSearch.ANY_TERM_LONG_PROMPT_CAP);
    if (length < SessionSearch.ANY_TERM_SHORT_PROMPT_CHARS) {
      const picked = SessionSearch.pickRareTokens(topicTokens, docFrequency, SessionSearch.ANY_TERM_SHORT_PROMPT_CAP);
      return this.retainPriorDecisionSubjectTokens(query, topicTokens, picked, docFrequency, SessionSearch.ANY_TERM_SHORT_PROMPT_CAP);
    }
    if (length < SessionSearch.ANY_TERM_MEDIUM_PROMPT_CHARS) {
      const picked = SessionSearch.pickRareTokens(topicTokens, docFrequency, SessionSearch.ANY_TERM_MEDIUM_PROMPT_CAP);
      return this.retainPriorDecisionSubjectTokens(query, topicTokens, picked, docFrequency, SessionSearch.ANY_TERM_MEDIUM_PROMPT_CAP);
    }
    const words = this.indexedQueryWords(query);
    return words === null
      ? topicTokens.slice(0, SessionSearch.ANY_TERM_LONG_PROMPT_CAP)
      : SessionSearch.pickRareWords(words.filter(word => !SEARCH_STOP_WORDS.has(word)), docFrequency);
  }

  private retainPriorDecisionSubjectTokens(
    query: string,
    topicTokens: readonly string[],
    picked: readonly string[],
    docFrequency: DocFrequency,
    cap: number,
  ): string[] {
    if (!isPriorDecisionQuery(query) || picked.length >= cap || picked.length >= topicTokens.length) {
      return [...picked];
    }
    const result = [...picked];
    const seen = new Set(result.map(t => t.toLowerCase()));
    let budget = 0;
    for (const tok of topicTokens) {
      if (result.length >= cap) break;
      const key = tok.toLowerCase();
      if (seen.has(key)) continue;
      const rows = SessionSearch.tokenRows(tok, docFrequency);
      const cost = /[^\x00-\x7F]/.test(tok) ? docFrequency.total : rows;
      if (budget + cost > SessionSearch.ANY_TERM_MATCHING_DOCUMENT_BUDGET) continue;
      result.push(tok);
      seen.add(key);
      budget += cost;
    }
    return result;
  }

  /** Below the common-word share, or few enough rows to fit the candidate budget of a small store. */
  private static isAffordableTerm(term: string, docFrequency: DocFrequency): boolean {
    const rows = docFrequency.rows(term);
    return rows > 0 && (rows <= SessionSearch.ANY_TERM_MATCHING_DOCUMENT_BUDGET
      || rows < SessionSearch.commonRowLimit(docFrequency.total, SessionSearch.ANY_TERM_COMMON_SHARE));
  }

  /** Indexed words with the token's stem ("retries" → retry, retried, retrying), read from the vocabulary alone. */
  private indexedStemFamily(token: string): string[] {
    const stem = stemToken(foldDiacritics(token));
    const prefix = stemLookupPrefix(stem);
    if (prefix === null) return [];
    return (this.db
      .prepare('SELECT term FROM temp.observations_fts_vocab WHERE term >= ? AND term < ?')
      .all(prefix, `${prefix}\u{10FFFF}`) as Array<{ term: string }>)
      .map(row => row.term)
      .filter(term => stemToken(term) === stem);
  }

  findByConcept(concept: string, options: SearchOptions = {}): ObservationSearchResult[] {
    const params: any[] = [];
    const { limit = 50, offset = 0, orderBy = 'date_desc', ...filters } = options;

    const conceptFilters = { ...filters, concepts: concept };
    const filterClause = this.buildFilterClause(conceptFilters, params, 'o');
    const orderClause = this.buildOrderClause(orderBy, false);

    const sql = `
      SELECT ${observationColumns()}
      FROM observations o
      WHERE ${filterClause}
      ${orderClause}
      LIMIT ? OFFSET ?
    `;

    params.push(limit, offset);

    return (this.db.prepare(sql).all(...params) as Array<ObservationSearchResult & { metadata?: unknown }>)
      .map(row => SessionSearch.projectObservationRow(row, true));
  }

  private hasDirectChildFile(obs: ObservationFileEvidence<number | bigint>, folderPath: string): boolean {
    const checkFiles = (filesJson: string | null | undefined): boolean => {
      if (!filesJson) return false;
      try {
        const files = JSON.parse(filesJson);
        if (Array.isArray(files)) {
          return files.some(f => typeof f === 'string' && isDirectChild(f, folderPath));
        }
      } catch (error) {
        logger.debug('DB', `Failed to parse files JSON for observation ${obs.id}`, undefined, error instanceof Error ? error : undefined);
      }
      return false;
    };

    return checkFiles(obs.files_modified) || checkFiles(obs.files_read);
  }

  private hasDirectChildFileSession(session: SummaryFileEvidence, folderPath: string): boolean {
    const checkFiles = (filesJson: string | null): boolean => {
      if (!filesJson) return false;
      try {
        const files = JSON.parse(filesJson);
        if (Array.isArray(files)) {
          return files.some(f => typeof f === 'string' && isDirectChild(f, folderPath));
        }
      } catch (error) {
        logger.debug('DB', `Failed to parse files JSON for session summary ${session.id}`, undefined, error instanceof Error ? error : undefined);
      }
      return false;
    };

    return checkFiles(session.files_read) || checkFiles(session.files_edited);
  }

  /**
   * LIKE patterns that find a path in a files JSON column.
   *
   * Stored paths come in two forms: absolute when they come from a tool's
   * input (Claude Code's Read/Edit/Write), project-relative when they come
   * from the observer's output or a Codex patch, and neither records the
   * project root. So a folder given as an absolute path also matches paths
   * stored under any trailing part of it, which is the rule isDirectChild
   * applies to the fetched rows. Without these anchored prefixes the
   * project-relative rows never reached that check and folder lookups missed
   * them.
   */
  private static filePathPatterns(filePath: string, isFolder: boolean): string[] {
    // A dot names the relative root, not a character required in its filenames.
    // Let the direct-child predicate select root files (including Makefile and
    // LICENSE) before pagination, just as it does for other folder candidates.
    const normalized = normalizePath(filePath);
    if (isFolder && normalized === '.') return ['%'];

    const pathPattern = (value: string) => {
      const literal = value.replace(/[\\%_]/g, '\\$&');
      if (!isFolder) return literal;

      // LIKE folds only ASCII. Either path can supply the Windows drive, so
      // leave case and repeated separators to isDirectChild before pagination.
      // İ lowercases to two characters and K lowercases to ASCII k.
      return literal.toLowerCase()
        .replaceAll('i\u0307', '_%')
        .replace(/./gu, ch => ch === 'k' || hasUnicodeCase(ch) ? '_' : ch)
        .replaceAll('/', '/%');
    };
    const variants = [filePath.replaceAll('\\', '/'), normalized];
    const patterns = [...new Set(variants)].map(value => `%${pathPattern(value)}%`);
    if (!isFolder || !/^([A-Za-z]:)?[\\/]/.test(filePath)) {
      return patterns;
    }
    const segments = normalized.split('/').filter(segment => segment.length > 0);
    const firstRelativeSegment = /^[A-Za-z]:$/.test(segments[0] ?? '') ? 1 : 0;
    for (let start = firstRelativeSegment; start < segments.length; start += 1) {
      const prefix = pathPattern(segments.slice(start).join('/'));
      patterns.push(`${prefix}/%`, `./%${prefix}/%`);
    }
    return patterns;
  }

  /** Invalid persisted file lists are absent evidence, rather than a query-wide JSON error. */
  private static fileArrayJson(column: string): string {
    return `CASE WHEN json_valid(${column}) THEN CASE WHEN json_type(${column}) = 'array' THEN ${column} ELSE '[]' END ELSE '[]' END`;
  }

  /** Any of `columns` (JSON arrays) holds a value matching any pattern; bind every pattern once per column. */
  private static jsonArrayLikeClause(columns: string[], patternCount: number): string {
    // A stored path can mix separators, e.g. C:\repo\src/main.ts.
    const anyPattern = Array.from({ length: patternCount }, () => "type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'").join(' OR ');
    return `(${columns.map(column => `EXISTS (SELECT 1 FROM json_each(${SessionSearch.fileArrayJson(column)}) WHERE ${anyPattern})`).join(' OR ')})`;
  }

  /**
   * The same test for one file, read from observation_files, which holds every
   * path of both observation lists. Each distinct path is tested once, instead of
   * parsing the lists of every observation. A folder matches too many rows for
   * that to pay off: its page fills sooner in date order. Nor does it for a project
   * with few rows, whose own lists are fewer than the paths of the whole store.
   * Bind every pattern once.
   */
  private static indexedFileClause(patternCount: number): string {
    const anyPattern = Array.from({ length: patternCount }, () => "replace(paths.path, '\\', '/') LIKE ? ESCAPE '\\'").join(' OR ');
    return `o.id IN (
      WITH RECURSIVE paths(path) AS (
        SELECT MIN(path) FROM observation_files
        UNION ALL
        SELECT (SELECT MIN(f.path) FROM observation_files f WHERE f.path > paths.path) FROM paths WHERE path IS NOT NULL
      )
      SELECT f.observation_id FROM paths CROSS JOIN observation_files f ON f.path = paths.path
      WHERE ${anyPattern}
    )`;
  }

  private fileObservationQuery(filePath: string, options: SearchOptions, columns: string): { sql: string; params: any[] } {
    const params: any[] = [];
    const { orderBy = 'date_desc', isFolder = false, ...filters } = options;
    // filePath is the file filter; a caller's own `files` filter is not added on top.
    delete filters.files;

    const pathPatterns = SessionSearch.filePathPatterns(filePath, isFolder);
    const filterClause = this.buildFilterClause(filters, params, 'o');
    const projects = scopedProjects(filters);
    const parseLists = isFolder || (projects.length > 0 && smallProjectRowIds(this.db, 'observations', projects) !== null);
    params.push(...pathPatterns, ...(parseLists ? pathPatterns : []));
    const whereClause = [
      filterClause,
      parseLists
        ? SessionSearch.jsonArrayLikeClause(['o.files_read', 'o.files_modified'], pathPatterns.length)
        : SessionSearch.indexedFileClause(pathPatterns.length),
    ].filter(Boolean).join(' AND ');
    const orderClause = `${this.buildOrderClause(orderBy, false)}, o.id ${orderBy === 'date_asc' ? 'ASC' : 'DESC'}`;

    const sql = `
      SELECT ${columns}
      FROM observations o
      WHERE ${whereClause}
      ${orderClause}
    `;
    return { sql, params };
  }

  /** Every matching observation id in date order, with exact folder matching, for ranking by meaning. */
  findFileObservationIds(filePath: string, options: SearchOptions): Set<number> {
    const { isFolder } = options;
    const columns = isFolder ? OBSERVATION_FILE_EVIDENCE : 'o.id';
    const { sql, params } = this.fileObservationQuery(filePath, options, columns);
    const statement = this.db.prepare(sql);
    try {
      const ids = new Set<number>();
      for (const row of streamRows(statement, ...params) as Iterable<ObservationFileEvidence>) {
        if (!isFolder || this.hasDirectChildFile(row, filePath)) ids.add(row.id);
      }
      return ids;
    } finally {
      statement.finalize();
    }
  }

  /**
   * The path predicate skips nested descendants before counting the page.
   * Sort only file evidence, then fetch the selected bodies in page order
   * from the same snapshot.
   */
  private folderPage<Evidence extends { id: bigint }, Row>(
    table: 'observations' | 'session_summaries',
    sql: string,
    params: any[],
    matches: (row: Evidence) => boolean,
    page: { limit: number; offset: number },
  ): Row[] {
    return this.db.transaction(() => {
      const rows = pageMatchingRows(this.db.prepare(sql).safeIntegers(true), params, matches, page);
      const projection = table === 'observations' ? observationColumns(table) : `${table}.*`;
      return hydratePageById<Row>(this.db, rows, { source: table, alias: table, projection });
    })();
  }

  findByFile(filePath: string, options: SearchOptions = {}): {
    observations: ObservationSearchResult[];
    sessions: SessionSummarySearchResult[];
  } {
    const { limit = 50, offset = 0, isFolder = false } = options;
    const columns = isFolder ? OBSERVATION_FILE_EVIDENCE : observationColumns();
    const { sql, params } = this.fileObservationQuery(filePath, options, columns);
    const observations = (isFolder
      ? this.folderPage<ObservationFileEvidence<bigint>, ObservationSearchResult>(
          'observations', sql, params, row => this.hasDirectChildFile(row, filePath), { limit, offset },
        )
      : this.db.prepare(`${sql} LIMIT ? OFFSET ?`).all(...params, limit, offset) as ObservationSearchResult[]
    ).map(row => SessionSearch.projectObservationRow(row));

    return { observations, sessions: this.findFileSessions(filePath, options) };
  }

  /** Summaries carry no tool evidence, so a tool-error file search returns none. */
  findFileSessions(filePath: string, options: SearchOptions): SessionSummarySearchResult[] {
    if (options.hasToolError === true) return [];
    const { limit = 50, offset = 0, orderBy, isFolder = false } = options;
    const paginationSql = isFolder ? '' : 'LIMIT ? OFFSET ?';
    const pathPatterns = SessionSearch.filePathPatterns(filePath, isFolder);
    const sessionParams: any[] = [];

    const { project, projects, platformSource, dateRange, branchScope } = options;
    const baseConditions = [
      this.buildFilterClause({ project, projects, platformSource, dateRange, branchScope }, sessionParams, 's'),
      SessionSearch.jsonArrayLikeClause(['s.files_read', 's.files_edited'], pathPatterns.length),
    ].filter(Boolean);
    sessionParams.push(...pathPatterns, ...pathPatterns);

    const sessionsSql = `
      SELECT ${isFolder ? 's.id, s.files_read, s.files_edited' : 's.*, s.discovery_tokens'}
      FROM session_summaries s
      WHERE ${baseConditions.join(' AND ')}
      ORDER BY ${asMs('s.created_at_epoch')} ${orderBy === 'date_asc' ? 'ASC' : 'DESC'}, s.id ${orderBy === 'date_asc' ? 'ASC' : 'DESC'}
      ${paginationSql}
    `;

    return isFolder
      ? this.folderPage<SummaryFileEvidence, SessionSummarySearchResult>(
          'session_summaries', sessionsSql, sessionParams, row => this.hasDirectChildFileSession(row, filePath), { limit, offset },
        )
      : this.db.prepare(sessionsSql).all(...sessionParams, limit, offset) as SessionSummarySearchResult[];
  }

  findByType(
    type: ObservationRow['type'] | ObservationRow['type'][],
    options: SearchOptions = {}
  ): ObservationSearchResult[] {
    const params: any[] = [];
    const { limit = 50, offset = 0, orderBy = 'date_desc', ...filters } = options;

    const typeFilters = { ...filters, type };
    const filterClause = this.buildFilterClause(typeFilters, params, 'o', false, true, true);
    const orderClause = this.buildOrderClause(orderBy, false);

    const sql = `
      SELECT ${observationColumns()}
      FROM observations o
      WHERE ${filterClause}
      ${orderClause}
      LIMIT ? OFFSET ?
    `;

    params.push(limit, offset);

    return (this.db.prepare(sql).all(...params) as Array<ObservationSearchResult & { metadata?: unknown }>)
      .map(row => SessionSearch.projectObservationRow(row, true));
  }

  private promptFilterConditions(filters: VectorScopeFilters, params: any[]): string[] {
    const epoch = asMs('up.created_at_epoch');
    const conditions: string[] = [];
    if (filters.recordId !== undefined) {
      conditions.push('up.id = ?');
      params.push(filters.recordId);
    }
    if (filters.platformSource) {
      conditions.push(`COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`);
      params.push(normalizePlatformSource(filters.platformSource));
    }

    if (filters.dateRange) {
      const { start, end } = filters.dateRange;
      if (start != null && start !== '') {
        conditions.push(`${epoch} >= ?`);
        params.push(resolveDateBound(start, 'start'));
      }
      if (end != null && end !== '') {
        conditions.push(`${epoch} <= ?`);
        params.push(resolveDateBound(end, 'end'));
      }
    }
    return conditions;
  }

  private addPromptScope(scopeFilters: VectorScopeFilters, conditions: string[], params: any[]): void {
    // Top of mind writes no prompts, so only the viewer's exclusion applies here.
    const scope = searchProjectScopeSql('s', { ...scopeFilters, defaultExclusion: scopeFilters.viewerSearch === true }, { includeMerged: false });
    if (scope) {
      conditions.push(scope.sql);
      params.push(...scope.params);
    }
  }

  searchUserPrompts(query: string | undefined, options: SearchOptions = {}): UserPromptSearchResult[] {
    const params: any[] = [];
    const { limit = 20, offset = 0, orderBy = 'relevance', ...filters } = options;
    const { viewerSearch = false } = filters;
    const epoch = asMs('up.created_at_epoch');
    const orderClause = orderBy === 'date_asc'
      ? `ORDER BY ${epoch} ASC, up.id ASC`
      : `ORDER BY ${epoch} DESC, up.id DESC`;

    const baseConditions = this.promptFilterConditions(filters, params);
    this.addPromptScope({
      ...filters,
      viewerSearch: viewerSearch && (Boolean(query) || baseConditions.length > 0 || scopedProjects(filters).length > 0),
    }, baseConditions, params);

    const source = 'user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id';
    const projection = `up.*, s.project, s.memory_session_id,
      COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') AS platform_source`;
    if (!query && baseConditions.length === 0) return [];
    if (viewerSearch) baseConditions.push(VISIBLE_USER_PROMPT_SQL);
    if (!query) {
      return this.db.prepare(`SELECT ${projection} FROM ${source}
        WHERE ${baseConditions.join(' AND ')} ${orderClause} LIMIT ? OFFSET ?`)
        .all(...params, limit, offset) as UserPromptSearchResult[];
    }

    // Every term must appear, in any order, as in observation and summary search.
    // Relevance order ranks prompts by BM25 (#6816). The viewer's full-history
    // search keeps its date-ordered, project-aware substring match.
    if (!viewerSearch && orderBy !== 'date_asc' && orderBy !== 'date_desc') {
      return this.searchUserPromptsByRelevance(query, baseConditions, params, limit, offset);
    }
    const match = memorySubstringMatch(query, viewerSearch ? ['up.prompt_text', 's.project'] : ['up.prompt_text'], viewerSearch);
    baseConditions.push(match.clause);
    params.push(...match.params);

    return pageMemorySubstringMatches<UserPromptSearchResult>(this.db, {
      idsSql: `SELECT up.id FROM ${source} WHERE ${baseConditions.join(' AND ')} ${orderClause}`,
      params, source, alias: 'up', projection,
    }, match, limit, offset).rows;
  }

  /**
   * Relevance order: Okapi BM25 (k1 = 1.2, b = 0.75) over the prompts that
   * hold every term, as FTS5's bm25() ranks observations. Prompts have no
   * full-text index (v54 dropped `user_prompts_fts`, #2793), so one scan of
   * the search scope (project, platform and date filters) reads each term's
   * document frequency, the average length, and the term counts of the
   * matching prompts. A term count is its case-insensitive occurrences, the
   * way LIKE matches it (ASCII only; see searchUserPromptsByFoldedRelevance). A tie goes to the newer prompt.
   */
  private searchUserPromptsByRelevance(
    query: string,
    scopeConditions: string[],
    scopeParams: any[],
    limit: number,
    offset: number
  ): UserPromptSearchResult[] {
    if (limit === 0) return [];
    let terms = substringTerms(query);
    if (terms.length === 0) terms = [query];
    if (terms.some(hasUnicodeCase)) return this.searchUserPromptsByFoldedRelevance(terms, scopeConditions, scopeParams, limit, offset);
    const patterns = terms.map(term => `%${term.replace(/[\\%_]/g, '\\$&')}%`);
    const where = scopeConditions.length > 0 ? `WHERE ${scopeConditions.join(' AND ')}` : '';
    const index = terms.map((_, i) => i);
    // SQLite's lower() on both sides: LIKE folds ASCII case only.
    const statement = this.db.prepare(`
      WITH scope AS MATERIALIZED (
        SELECT up.id, up.created_at_epoch, length(up.prompt_text) AS len,
          ${index.map(i => `(up.prompt_text LIKE ? ESCAPE '\\') AS m${i}`).join(', ')}
        FROM user_prompts up
        JOIN sdk_sessions s ON up.session_db_id = s.id
        ${where}
      ),
      stats AS (
        SELECT COUNT(*) AS n, AVG(len) AS avg_len, ${index.map(i => `SUM(m${i}) AS df${i}`).join(', ')}
        FROM scope
      )
      SELECT scope.id, scope.created_at_epoch, scope.len, stats.*,
        ${index.map(i => `length(up.prompt_text) - length(replace(lower(up.prompt_text), lower(?), '')) AS c${i}`).join(', ')}
      FROM scope
      CROSS JOIN stats
      JOIN user_prompts up ON up.id = scope.id
      WHERE ${index.map(i => `scope.m${i}`).join(' AND ')}
    `);

    const k1 = 1.2;
    const b = 0.75;
    let avgLength = 1;
    let idf: number[] | undefined;
    // SQLite's length() counts code points; a JS string's length counts UTF-16
    // units, so a supplementary character such as 𠮷 would count as half an occurrence.
    const termLengths = terms.map(term => Array.from(term).length);
    type RankedPrompt = { id: number; createdAt: number; score: number };
    const compare = (x: RankedPrompt, y: RankedPrompt) =>
      y.score - x.score || y.createdAt - x.createdAt || y.id - x.id;
    let ranked: RankedPrompt[] = [];
    // Only the prefix through the requested page can be returned. Stream the
    // term-statistic rows and prune at twice that size, so a common query does
    // not retain every match (and every term's statistics) in the JS heap.
    // Unusual direct callers keep Array.slice's existing coercion semantics.
    const keep = Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit > 0
      ? offset + limit : Infinity;
    try {
      for (const row of streamRows(statement, ...patterns, ...scopeParams, ...terms) as Iterable<Record<string, number>>) {
        if (!idf) {
          avgLength = row.avg_len || 1;
          idf = index.map(i => Math.log(1 + (row.n - row[`df${i}`] + 0.5) / (row[`df${i}`] + 0.5)));
        }
        const norm = k1 * (1 - b + b * row.len / avgLength);
        const score = index.reduce((sum, i) => {
          const tf = row[`c${i}`] / termLengths[i];
          return sum + idf![i] * tf * (k1 + 1) / (tf + norm);
        }, 0);
        ranked.push({ id: row.id, createdAt: epochMs(row.created_at_epoch), score });
        if (ranked.length >= keep * 2) {
          ranked.sort(compare);
          ranked.length = keep;
        }
      }
    } finally {
      statement.finalize();
    }
    ranked = ranked.sort(compare).slice(offset, offset + limit);
    if (ranked.length === 0) return [];

    return this.hydrateRankedPrompts(ranked);
  }

  /**
   * Relevance order when a term holds a non-ASCII letter. SQLite's LIKE and
   * lower() fold ASCII only, so SQL narrows the scope to prompts that may hold
   * a term (a case-blind superset) and the exact match, document frequencies
   * and term counts come from the Unicode fold in JS, the way the substring
   * recheck folds. The order equals the SQL path's for the same matches.
   */
  private searchUserPromptsByFoldedRelevance(
    terms: string[],
    scopeConditions: string[],
    scopeParams: any[],
    limit: number,
    offset: number,
  ): UserPromptSearchResult[] {
    const foldedTerms = terms.map(foldSubstring);
    const matches = terms.map(term => foldedSubstringMatch(term, ['up.prompt_text']));
    const where = scopeConditions.length > 0 ? `WHERE ${scopeConditions.join(' AND ')}` : '';
    const scopeStats = this.db.prepare(`
      SELECT COUNT(*) AS n, AVG(length(up.prompt_text)) AS avgLen
      FROM user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id ${where}
    `);
    const candidates = this.db.prepare(`
      SELECT up.id, up.created_at_epoch, length(up.prompt_text) AS len, CAST(up.prompt_text AS TEXT) AS text
      FROM user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE ${[...scopeConditions, `(${matches.map(match => match.clause).join(' OR ')})`].join(' AND ')}
    `);

    const candidateParams = [...scopeParams, ...matches.flatMap(match => match.params)];
    const countedCandidates = function* () {
      for (const row of streamRows(candidates, ...candidateParams) as Iterable<{
        id: number; created_at_epoch: number; len: number; text: string | null;
      }>) {
        const text = foldSubstring(row.text ?? '');
        const counts = foldedTerms.map(term => {
          let count = 0;
          for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + term.length)) count += 1;
          return count;
        });
        yield { row, counts };
      }
    };

    const k1 = 1.2;
    const b = 0.75;
    type RankedPrompt = { id: number; createdAt: number; score: number };
    const compare = (x: RankedPrompt, y: RankedPrompt) =>
      y.score - x.score || y.createdAt - x.createdAt || y.id - x.id;
    // As in the SQL path: retain only the prefix through the requested page.
    const keep = Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit > 0
      ? offset + limit : Infinity;
    // Both reads share one snapshot, so the frequencies describe the ranked rows.
    const ranked = this.db.transaction(() => {
      const { n, avgLen } = scopeStats.get(...scopeParams) as { n: number; avgLen: number | null };
      const avgLength = avgLen || 1;
      const documentFrequency = terms.map(() => 0);
      // With one term, idf scales every score alike and cannot change the order.
      if (terms.length > 1) {
        for (const { counts } of countedCandidates()) {
          counts.forEach((count, i) => { if (count > 0) documentFrequency[i] += 1; });
        }
      }
      const idf = documentFrequency.map(df => Math.log(1 + (n - df + 0.5) / (df + 0.5)));
      const kept: RankedPrompt[] = [];
      for (const { row, counts } of countedCandidates()) {
        if (counts.some(count => count === 0)) continue;
        const norm = k1 * (1 - b + b * row.len / avgLength);
        const score = counts.reduce((sum, tf, i) => sum + idf[i] * tf * (k1 + 1) / (tf + norm), 0);
        kept.push({ id: row.id, createdAt: epochMs(row.created_at_epoch), score });
        if (kept.length >= keep * 2) {
          kept.sort(compare);
          kept.length = keep;
        }
      }
      return kept.sort(compare).slice(offset, offset + limit);
    });
    try {
      const page = ranked();
      return page.length === 0 ? [] : this.hydrateRankedPrompts(page);
    } finally {
      scopeStats.finalize();
      candidates.finalize();
    }
  }

  private hydrateRankedPrompts(ranked: { id: number }[]): UserPromptSearchResult[] {
    const byId = new Map((this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (${ranked.map(() => '?').join(', ')})
    `).all(...ranked.map(row => row.id)) as UserPromptSearchResult[]).map(row => [row.id, row]));
    return ranked.flatMap(row => byId.get(row.id) ?? []);
  }

  close(): void {
    this.db.close();
  }
}
