import { emitContextInvalidation } from '../../shared/context-invalidation.js';
import { Database, type SQLQueryBindings, type Statement } from 'bun:sqlite';
import { createHash, randomUUID } from 'crypto';
import { DATA_DIR, DB_PATH, ensurePrivateDir, OBSERVER_SESSIONS_PROJECT, USER_SETTINGS_PATH } from '../../shared/paths.js';
import { hiddenDisplayProjectsSql } from '../../shared/hidden-projects.js';
import { logger } from '../../utils/logger.js';
import { historyContentId, isHistoryMemorySessionOf } from '../history-import/content-id.js';
import type { ProjectKeySource } from '../../utils/project-name.js';
import type { ProjectExclusionCatalog } from '../../shared/project-list.js';
import { foldSqliteProjectKey, projectMergeTargets, projectReadKeys, projectScopeSql, projectRowScopeSql, scopedProjects } from './project-read-keys.js';
import { searchProjectScopeSql, type SearchProjectScope } from './search-project-scope.js';
import { VISIBLE_USER_PROMPT_SQL } from './user-prompt-visibility.js';
import { projectToolErrorQualification, toolErrorMetadataSqlPredicate } from '../../shared/tool-error-qualification.js';
import {
  TableColumnInfo,
  IndexInfo,
  TableNameRow,
  SchemaVersion,
  ObservationRecord,
  SessionSummaryRecord,
  UserPromptRecord,
  AdvisorCallRecord,
  LatestPromptResult
} from '../../types/database.js';
import type { ObservationSearchResult, SessionSummarySearchResult } from './types.js';
import { computeObservationContentHash, computeLegacyObservationContentHash, computeObservationDetailsHash, hasStorableTitle, type ObservationDetails } from './observations/store.js';
import { withObservationAttribution } from './observations/get.js';
import { rowPlatformSourceSql, SUPERSEDE_TYPES } from './observations/supersede.js';
import { parseFileList, parseIndexedFilePaths, replaceObservationFileIndex } from './observations/files.js';
import { seedReinforcement, reinforceObservation } from '../reinforcement/persist.js';
import {
  createToolUsesSchema,
  upsertToolUse as upsertToolUseRow,
  linkToolUsesToObservation as linkToolUsesToObservationRows,
  isToolUseLinkedToObservation as isToolUseLinkedToObservationRow,
  getToolUsesByIds as getToolUsesByIdsRows,
  getToolUseObservations as getToolUseObservationsRows,
  getScriptCallObservations as getScriptCallObservationRows,
  getCapturedToolUseIds as getCapturedToolUseIdRows,
  type ToolUseObservationRow,
  queryToolUses as queryToolUsesRows,
  queryToolUseIndex as queryToolUseIndexRows,
  countToolUses as countToolUsesRows,
  type ToolUseRow,
  type ToolUseIndexRow,
  type UpsertToolUseInput,
  type ToolUseQueryFilters,
} from './tool-uses.js';
import {
  createDeliverablesSchema,
  recordDeliverable as recordDeliverableRow,
  getDeliverable as getDeliverableRow,
  type DeliverableRow,
  type RecordDeliverableInput,
} from './deliverables.js';
import {
  createWorkStateSchema,
  appendWorkStateEntry as appendWorkStateEntryRow,
  getWorkStateEntries as getWorkStateEntriesRows,
  scopeWorkStateEntries,
  type WorkStateEntry,
  type WorkStateFields,
} from './work-state.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import {
  computePreFoldCaseTitleNormKey, computeTitleNormKey, findTier0Canonical, bumpTokenDf, isFuzzyReady, recordTier1Candidates,
  runDedupScan as runDedupScanAll,
  type DedupRuntimeConfig, type DedupCandidateStatus, type DedupCandidateVerdict,
} from './dedup-store.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource, sortPlatformSources } from '../../shared/platform-source.js';
import { isSubagentEvent, mainAgentRowSql } from '../../shared/subagent-predicate.js';
import { findRecentDuplicateUserPrompt as findRecentDuplicateUserPromptRecord, getMainThreadPromptHistory, type ThreadPromptHistory } from './prompts/get.js';
import { normalizeStoredPromptText, MEDIA_PROMPT_PLACEHOLDER } from './prompt-storage.js';
import { sessionFirstPrompt } from '../../shared/session-first-prompt.js';
import { sanitizeGitHeadFields } from '../../utils/git-head.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { applySqliteConnectionPragmas, assertSchemaWriterCompatible, claimSchemaWriter, LATEST_SCHEMA_VERSION, SQLITE_BUSY_TIMEOUT_MS } from './connection.js';
import { streamRows } from './stream-rows.js';
import { ensureObserverUsageSchema } from './observer-usage-store.js';
import { ensureMediaSchema } from './media.js';
import { OBSERVATIONS_FTS_TRIGGERS_SQL, SESSION_SUMMARIES_FTS_TRIGGERS_SQL } from './SessionSearch.js';
import { ensureSyncRecoverySchema } from '../sync/SyncRecovery.js';
import {
  assertCanonicalDecimal,
  incrementCanonicalDecimal,
  validateCanonicalMutation,
  type CanonicalMutation,
} from '../sync/CanonicalContent.js';
import { CONCEPT_ARRAY_JSON_SQL } from './concept-array-sql.js';
import { asMs, MILLIS_EPOCH_FLOOR } from '../telemetry/common.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { createSearchVectorsSchema } from './search-vectors.js';
import { createTranscriptSegmentsSchema } from './transcript-segments.js';
import type { DocKind } from '../vector/doc-kind.js';
import { branchScopeSql, type BranchScope } from '../git/branch-visibility.js';

// A Telegram send normally completes in seconds. A five-minute lease absorbs
// a slow request while allowing a later SessionEnd delivery to recover work
// abandoned by a process crash between claiming and marking the row sent.
export const TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS = 5 * 60_000;

// The sync ledgers whose `kind` CHECK must name every content kind
// (CanonicalContent ContentKind). Their DDL lives here so widenSyncKindCheck
// can rebuild a table created before a kind existed from the same text.
const SYNC_ENTITY_HEADS_DDL = `
  CREATE TABLE IF NOT EXISTS sync_entity_heads (
    entity_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_device_id TEXT NOT NULL,
    origin_local_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL,
    operation_sha256 TEXT NOT NULL,
    deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
    updated_at_epoch INTEGER NOT NULL
  )`;
const SYNC_CONTENT_OUTBOX_DDL = `
  CREATE TABLE IF NOT EXISTS sync_content_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    entity_rev TEXT NOT NULL,
    body TEXT NOT NULL,
    operation_sha256 TEXT NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
    created_at_epoch INTEGER NOT NULL,
    UNIQUE(entity_id, entity_rev)
  )`;
const SYNC_LAUNCH_EXCLUSIONS_DDL = `
  CREATE TABLE IF NOT EXISTS sync_launch_exclusions (
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    through_rev TEXT NOT NULL,
    PRIMARY KEY (kind, origin_local_id)
  )`;
export const SYNC_ACCOUNT_EXCLUSIONS_DDL = `
  CREATE TABLE IF NOT EXISTS sync_account_exclusions (
    kind TEXT NOT NULL CHECK (kind IN ('observation', 'summary', 'prompt', 'work_state')),
    origin_local_id TEXT NOT NULL,
    through_rev TEXT NOT NULL,
    owner_user_id TEXT,
    held INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (kind, origin_local_id)
  )`;

/**
 * Coerce a value to something bun:sqlite can bind. The cloud/export shape
 * (CloudSync `toCloud`) carries columns like facts/concepts/files_read as real
 * arrays, but locally they are stored as JSON strings. bun's driver rejects
 * arrays/objects with "Binding expected string, TypedArray, boolean, number,
 * bigint or null", so re-stringify any non-primitive right before binding.
 */
const coerceBindValue = <T>(value: T): T | string | null =>
  typeof value === 'object' && value !== null ? JSON.stringify(value) : value ?? null;

interface IndexColumnInfo {
  seqno: number;
  cid: number;
  name: string;
}

interface RecentSessionStatusRow {
  memory_session_id: string | null;
  status: string;
  started_at: string;
  user_prompt: string | null;
  has_summary: boolean;
}

/** Roll observation file lists into session_summaries.files_read / files_edited. */
export function rollupObservationFileLists(
  observations: Array<{ files_read?: string[] | null; files_modified?: string[] | null }>
): { files_read: string[]; files_edited: string[] } {
  const filesRead: string[] = [];
  const filesEdited: string[] = [];
  const seenRead = new Set<string>();
  const seenEdited = new Set<string>();

  for (const observation of observations) {
    for (const filePath of observation.files_read ?? []) {
      if (!filePath || seenRead.has(filePath)) continue;
      seenRead.add(filePath);
      filesRead.push(filePath);
    }
    for (const filePath of observation.files_modified ?? []) {
      if (!filePath || seenEdited.has(filePath)) continue;
      seenEdited.add(filePath);
      filesEdited.push(filePath);
    }
  }

  return { files_read: filesRead, files_edited: filesEdited };
}

interface SessionObservationRow {
  title: string;
  subtitle: string;
  type: string;
  prompt_number: number | null;
}

interface SummaryDetailRow {
  request: string | null;
  investigated: string | null;
  learned: string | null;
  completed: string | null;
  next_steps: string | null;
  files_read: string | null;
  files_edited: string | null;
  notes: string | null;
  prompt_number: number | null;
  created_at: string;
  created_at_epoch: number;
}

export interface SessionStoreOptions {
  /**
   * Whether this store may enqueue mutation ops into sync_outbox. The only
   * consumer of that queue is CloudSync's drain, and DatabaseManager
   * constructs CloudSync iff cloud sync is fully credentialed — so the
   * worker bootstrap passes the same configuration state here, and an
   * unconfigured install produces no ops it can never drain. Defaults to
   * true (the pre-flag behavior) for direct constructions that never wire
   * the flag.
   */
  syncOpsEnabled?: boolean;
  onSearchDocumentSaved?: (kind: DocKind, id: number) => void;
}

interface SdkSessionDetailRow {
  id: number;
  content_session_id: string;
  memory_session_id: string | null;
  project: string;
  platform_source: string;
  user_prompt: string;
  custom_title: string | null;
  status: string;
  observed_model: string | null;
  observed_billing: string | null;
}

export interface SessionCatalogRow {
  content_session_id: string;
  project: string;
  /** Requested project when a whole-project merge brought this session into the page. */
  merged_into_project?: string;
  platform_source: string;
  custom_title: string | null;
  /**
   * What the session was about: the trimmed `request` of its newest summary (by created_at_epoch, then id) that
   * has words. Null when the session has no such summary. The viewer titles a Sessions row with it.
   */
  summary_title: string | null;
  /**
   * How the session opened: its stored first prompt (`sdk_sessions.user_prompt`), trimmed and cut to
   * SESSION_FIRST_PROMPT_MAX_CHARS. Null when it has no words or is the `[media prompt]` stand-in (sessionFirstPrompt).
   * The viewer names a session by it, as "First prompt", when there is no custom title and no summary.
   */
  first_prompt: string | null;
  started_at_epoch: number;
  item_count: number;
}

const SESSION_CATALOG_DEFAULT_LIMIT = 200;
const SESSION_CATALOG_MAX_LIMIT = 1000;

/**
 * The code points JavaScript's String.prototype.trim() removes (ECMAScript WhiteSpace and LineTerminator), as a
 * SQLite char() call, so "a summary request with words" means the same in the catalog query and in the viewer.
 * SQLite's one-argument TRIM() removes spaces only, so a request of "\n" would otherwise count as a title.
 */
const JS_TRIM_WHITESPACE_SQL = `char(${[
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
].join(', ')})`;

/** #3038 near-duplicate dedup tables/columns. v50–55 are taken on main (v53: sdk_sessions.cwd, #3525; v54: FTS trigger scoping, #3284; v55: NOCASE project indexes, #3536). */
const DEDUP_SCHEMA_VERSION = 56;

/** ACT-R reinforcement columns (v56 is the dedup tables above, v58 advisor_calls). */
const REINFORCEMENT_SCHEMA_VERSION = 57;

// The viewer feed can only display summaries with a matching owner.
function summarySearchSource(viewerSearch: boolean | undefined): string {
  const join = viewerSearch ? 'JOIN' : 'LEFT JOIN';
  return `session_summaries ss ${join} sdk_sessions s ON s.memory_session_id = ss.memory_session_id`;
}

/**
 * A by-ids lookup's row limit: a positive integer, or undefined for no limit.
 * Callers can pass a raw query-string value, so it is coerced and checked here
 * and then bound as a parameter, never written into the SQL text. Only safe
 * integers count: SQLite rejects a bound LIMIT beyond its integer range.
 */
function positiveIntegerRowLimit(limit: unknown): number | undefined {
  const parsedLimit = Number(limit);
  return Number.isSafeInteger(parsedLimit) && parsedLimit > 0 ? parsedLimit : undefined;
}

/** The projects whose context an imported row changes: its own and the one it is merged into. */
function importedRowProjects(row: { project: string; merged_into_project?: string | null }): string[] {
  return typeof row.merged_into_project === 'string' && row.merged_into_project
    ? [row.project, row.merged_into_project] : [row.project];
}

/**
 * One observer turn's discovery tokens across the rows it inserted. Readers sum
 * discovery_tokens per observation, so giving each row the whole turn counts the
 * turn once per row. The first row carries the turn and the others carry 0.
 * An even split would also add up, but the agent-cost-report skill counts a turn
 * once by (memory session, created_at_epoch, discovery_tokens), and every row of
 * a turn shares one timestamp: equal shares would collapse into one key there.
 */
export function splitTurnDiscoveryTokens(turnTokens: number, rowCount: number): number[] {
  if (rowCount <= 0) return [];
  return Array.from({ length: rowCount }, (_, index) => (index === 0 ? turnTokens : 0));
}

/** Who opened observations, as the request carried it. Unset fields stay NULL. */
export interface ObservationOpenContext {
  atEpochMs?: number;
  /** Shared by the rows of one request; a fresh id when unset. */
  readId?: string;
  contentSessionId?: string | null;
  project?: string | null;
  platformSource?: string | null;
  agentId?: string | null;
}

export class SessionStore {
  public db: Database;
  private readonly syncOpsEnabled: boolean;
  private readonly onSearchDocumentSaved?: SessionStoreOptions['onSearchDocumentSaved'];
  /** See cachedStatement. Keyed by SQL text; only fixed SQL ever goes in. */
  private readonly statementCache = new Map<string, Statement>();
  /** This device's sync id; native work-state rows fold as its writes (setLocalSyncDeviceId). */
  private localSyncDeviceId = '';

  constructor(dbPathOrDb: string | Database = DB_PATH, options: SessionStoreOptions = {}) {
    this.syncOpsEnabled = options.syncOpsEnabled ?? true;
    this.onSearchDocumentSaved = options.onSearchDocumentSaved;
    if (dbPathOrDb instanceof Database) {
      this.db = dbPathOrDb;
    } else {
      if (dbPathOrDb !== ':memory:') {
        ensurePrivateDir(DATA_DIR);
      }
      this.db = new Database(dbPathOrDb);
    }

    // Refuse before any DDL — pragmas included — when the database's schema
    // is newer than this binary's chain (#3609 step 2); a refused open
    // touches nothing.
    assertSchemaWriterCompatible(this.db, LATEST_SCHEMA_VERSION);

    applySqliteConnectionPragmas(this.db);

    // Record the highest schema version this binary knows before the first
    // schema write, not after the chain: the chain's steps commit separately,
    // so a mid-chain failure (say the v46 REAL-revision refusal) leaves
    // earlier DDL on disk, and a stamp deferred to the end would leave that
    // partially-upgraded database adoptable by an older binary — the exact
    // downgrade the stamp exists to refuse (#4602 review). Stamping first
    // names this schema on any state it touched; the idempotent chain re-runs
    // to completion on the next open by this same or a newer-chain binary.
    // The re-check and the stamp commit under one write lock, so a newer
    // worker that stamped after the check above still refuses this one.
    claimSchemaWriter(this.db, LATEST_SCHEMA_VERSION);

    this.initializeSchema();

    this.ensureWorkerPortColumn();
    this.ensurePromptTrackingColumns();
    this.removeSessionSummariesUniqueConstraint();
    this.addObservationHierarchicalFields();
    this.makeObservationsTextNullable();
    this.createUserPromptsTable();
    this.ensureDiscoveryTokensColumn();
    this.createPendingMessagesTable();
    this.renameSessionIdColumns();
    this.addFailedAtEpochColumn();
    this.addOnUpdateCascadeToForeignKeys();
    this.addObservationContentHashColumn();
    this.addSessionCustomTitleColumn();
    this.addSessionPlatformSourceColumn();
    this.addObservationModelColumns();
    this.ensureMergedIntoProjectColumns();
    this.addObservationSubagentColumns();
    this.addObservationsUniqueContentHashIndex();
    this.addObservationsMetadataColumn();
    this.dropDeadPendingMessagesColumns();
    this.ensurePendingMessagesToolUseIdColumn();
    this.dropWorkerPidColumn();
    this.ensureSDKSessionsPlatformContentIdentity();
    this.ensureUserPromptsSessionDbId();
    this.ensurePendingMessagesSessionToolUniqueIndex();
    this.ensureSyncedAtColumns();
    this.ensureSyncOriginColumns();
    this.ensureSyncOutbox();
    this.ensureSyncEntityLedger();
    this.ensureSyncRevisionTextAffinity();
    this.initializeSyncHubLaunchBaseline();
    this.normalizeConceptTags();
    this.ensureSDKSessionsObservedColumns();
    this.ensureToolUsesTable();
    this.ensureCommittedToolUsesTable();
    this.ensureDeletedSessionCutoffTriggers();
    this.ensureTelegramWrapupsTable();
    this.addDedupTables();
    this.refreshUnicodeTitleNormKeys();
    this.ensureReinforcementColumns();
    this.ensureSessionCwdColumn();
    this.dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers();
    this.ensureProjectNocaseIndexes();
    this.ensureAdvisorCallsTable();
    this.ensureSessionProjectKeySourceColumn();
    this.requeuePromptsDeadLetteredForSize();
    this.ensureWorkStateTable();
    this.ensureDeliverablesTable();
    this.ensureHookSpoolConsumedTable();
    this.ensureProjectRecencyIndexes();
    this.ensureViewerDateIndexes();
    this.ensureSessionCatalogRecencyIndex();
    this.ensureMergedIntoProjectCoveringIndexes();
    this.ensureNativePromptIdentity();
    this.ensureObservationFileIndex();
    this.ensureHistoryReplayReceiptsTable();
    this.ensurePrivatePromptTurnsTable();
    this.ensureHistoryReplayProjects();
    this.ensureBranchScopeColumns();
    this.ensureSyncAccountExclusionsTable();
    this.ensureObservationAccessColumn();
    this.ensureObservationSupersededColumn();
    this.ensureObservationOpensTable();
    ensureMediaSchema(this.db);
    ensureObserverUsageSchema(this.db, Date.now());
    this.ensureSearchVectors();
    this.ensureTranscriptSegments();
  }

  /**
   * When an agent last opened each observation (epoch ms), next to the
   * relevance_count that counts those opens. Device-local like relevance_count:
   * the sync body is an allowlist (SyncApply.ts), so neither column travels.
   * Additive and nullable like the search vectors: no schema_versions stamp, so
   * rolling back to an older worker still opens the database. NULL = never opened.
   */
  private ensureObservationAccessColumn(): void {
    const columns = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    if (!columns.some(col => col.name === 'last_accessed_at_epoch')) {
      this.db.run('ALTER TABLE observations ADD COLUMN last_accessed_at_epoch INTEGER');
    }
  }

  // Row IDs are device-local. Like last_accessed_at_epoch, this nullable column
  // stays unstamped for rollback and outside the CanonicalContent, CloudSync
  // and SyncApply allowlists.
  private ensureObservationSupersededColumn(): void {
    const columns = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    if (!columns.some(col => col.name === 'superseded_by')) {
      this.db.run('ALTER TABLE observations ADD COLUMN superseded_by INTEGER');
    }
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_observations_superseded_by
      ON observations(superseded_by) WHERE superseded_by IS NOT NULL`);
    this.db.run(`CREATE TRIGGER IF NOT EXISTS clear_superseded_by_on_delete
      AFTER DELETE ON observations BEGIN
        UPDATE observations SET superseded_by = NULL WHERE superseded_by = OLD.id;
      END`);
  }

  /**
   * One append-only row per observation an agent opened, in the order opened:
   * the timeline of opens that relevance_count and last_accessed_at_epoch
   * total up. read_id is shared by the rows of one request (opened together),
   * position is each one's place in that answer. Session, project, platform
   * and agent are set only when the request carries them; never guessed.
   * Device-local: not part of sync. A deleted observation takes its opens
   * with it (the trigger), as transcript-meta does. Additive like the
   * search vectors: no schema_versions stamp, so a rollback still opens.
   */
  private ensureObservationOpensTable(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS observation_opens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        observation_id INTEGER NOT NULL,
        opened_at_epoch INTEGER NOT NULL,
        read_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        content_session_id TEXT,
        project TEXT,
        platform_source TEXT,
        agent_id TEXT
      )
    `);
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observation_opens_observation ON observation_opens(observation_id, opened_at_epoch)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observation_opens_opened_at ON observation_opens(opened_at_epoch)');
    this.db.run(`
      CREATE TRIGGER IF NOT EXISTS forget_observation_opens AFTER DELETE ON observations BEGIN
        DELETE FROM observation_opens WHERE observation_id = OLD.id;
      END
    `);
  }


  /** Layer 3 transcript storage (transcript-segments.ts). Additive like the
   *  search vectors: no schema_versions stamp, so a rollback still opens. */
  private ensureTranscriptSegments(): void {
    this.db.transaction(() => {
      createTranscriptSegmentsSchema(this.db);
    }).immediate();
  }

  /** Additive per-document vector tables and triggers for local search by meaning.
   *  Intentionally does not bump schema_versions so rolling back to an older
   *  worker keeps opening the database without a downgrade refusal; older
   *  workers ignore these tables while the triggers keep them invalidated. */
  private ensureSearchVectors(): void {
    this.db.transaction(() => {
      createSearchVectorsSchema(this.db);
      // It reads before it writes. Another process committing in between would fail a
      // deferred transaction at once, without the busy wait.
    }).immediate();
  }

  /**
   * v76: per-turn receipts for `claude-mem import chats --apply`. One row per
   * source message that finished replay (stored or a genuine skip), keyed by the
   * source message and a digest of its words, so a rerun resumes with no model
   * call and a changed source turn is refused. Holds no transcript text or model
   * output. Idempotent DDL, like v51/v75, so fresh and migrating DBs converge.
   */
  private ensureHistoryReplayReceiptsTable(): void {
    this.db.run(`CREATE TABLE IF NOT EXISTS history_replay_receipts (
      source_key TEXT PRIMARY KEY, source_digest TEXT NOT NULL, observation_ids TEXT NOT NULL
    )`);
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(76, new Date().toISOString());
  }

  /** v78: pin the local destination of an exported project across catalog renames. */
  private ensureHistoryReplayProjects(): void {
    if (this.db.query('SELECT 1 FROM schema_versions WHERE version = 78').get()) return;
    this.db.transaction(() => {
      this.db.run(`CREATE TABLE IF NOT EXISTS history_replay_projects (
        provider TEXT NOT NULL, conversation_id TEXT NOT NULL, project_id TEXT NOT NULL, project TEXT NOT NULL,
        PRIMARY KEY (provider, conversation_id, project_id)
      ) WITHOUT ROWID`);
      // Recover the original destination from observations still owned by a v76 receipt.
      // A row's project can be renamed after import, so a name counts only when it
      // reproduces the row's session identity. Skips, deletions or a remap can leave no
      // proof of the former name; such a group stays unbound and is verified on import.
      const rows = this.db.query<{
        provider: string; conversation_id: string; project_id: string; project: string; memory_session_id: string | null;
      }, []>(`SELECT json_extract(o.metadata, '$.importSource.provider') AS provider,
               json_extract(o.metadata, '$.importSource.conversationId') AS conversation_id,
               json_extract(o.metadata, '$.importSource.projectId') AS project_id,
               o.project, o.memory_session_id
        FROM history_replay_receipts r
        JOIN json_each(r.observation_ids) ids
        JOIN observations o ON o.id = ids.value
        WHERE CASE WHEN json_valid(o.metadata) THEN json_extract(o.metadata, '$.sourceFingerprint') END = 'history:' || r.source_key
          AND json_extract(o.metadata, '$.importSource.provider') IN ('claude', 'chatgpt')
          AND json_extract(o.metadata, '$.importSource.projectId') IS NOT NULL`).all();
      const groups = new Map<string, { key: [string, string, string]; names: Set<string | null> }>();
      for (const row of rows) {
        const key: [string, string, string] = [row.provider, row.conversation_id, row.project_id];
        const id = JSON.stringify(key);
        const group = groups.get(id) ?? { key, names: new Set() };
        groups.set(id, group);
        const proven = row.memory_session_id !== null && isHistoryMemorySessionOf(
          historyContentId(row.provider, row.conversation_id, row.project_id, row.project), row.memory_session_id);
        group.names.add(proven ? row.project : null);
      }
      const bind = this.db.prepare('INSERT OR IGNORE INTO history_replay_projects VALUES (?, ?, ?, ?)');
      for (const { key, names } of groups.values()) {
        const [name] = names;
        if (names.size === 1 && name !== null) bind.run(...key, name);
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(78, new Date().toISOString());
    }).immediate();
  }

  /**
   * v77: the numbering anchor for a fully-private turn. A turn whose whole
   * prompt is private saves no `user_prompts` row — every reader of that
   * table would see it (Cloud Sync's prompt drain, local search indexing,
   * /api/prompts, search, My Work) — so without an anchor a tool use during
   * the private turn resolves to the previous public prompt, whose text the
   * privacy validator then reads, and the private turn's tool output reaches
   * the observer. The anchor holds no text: only the fact that turn N of this
   * session happened at this time and must resolve to '' (see getUserPrompt).
   *
   * Idempotent DDL, like v51/v68/v75/v76, so fresh and migrating DBs converge.
   * The trigger keeps a deleted session from stranding its anchors.
   */
  private ensurePrivatePromptTurnsTable(): void {
    this.db.transaction(() => {
      this.db.run(`CREATE TABLE IF NOT EXISTS private_prompt_turns (
        session_db_id INTEGER NOT NULL,
        prompt_number INTEGER NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        PRIMARY KEY (session_db_id, prompt_number)
      )`);
      this.db.run(`CREATE TRIGGER IF NOT EXISTS forget_private_prompt_turns AFTER DELETE ON sdk_sessions
        BEGIN
          DELETE FROM private_prompt_turns WHERE session_db_id = OLD.id;
        END`);
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(77, new Date().toISOString());
    }).immediate();
  }

  /**
   * v68: file-context looks observations up by file path. json_each over
   * files_read/files_modified scanned the whole table on the one shared
   * connection, so concurrent lookups queued past the hook budget. Index each
   * path instead and answer the lookup from it.
   */
  private ensureObservationFileIndex(): void {
    this.db.transaction(() => {
      if (this.db.query('SELECT version FROM schema_versions WHERE version = 68').get()) return;
      this.db.run(`CREATE TABLE IF NOT EXISTS observation_files (
        path TEXT NOT NULL,
        observation_id INTEGER NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
        PRIMARY KEY (path, observation_id)
      )`);
      this.db.run('CREATE INDEX IF NOT EXISTS idx_observation_files_observation ON observation_files(observation_id)');
      // One statement, in SQL: expanding 90k rows in JS would reread every body.
      const expand = (column: string): string =>
        `SELECT o.id, je.value FROM observations o, json_each(o.${column}) je
         WHERE json_valid(o.${column}) AND json_type(o.${column}) = 'array' AND je.type = 'text'`;
      this.db.run(`INSERT OR IGNORE INTO observation_files(observation_id, path)
        ${expand('files_read')} UNION ${expand('files_modified')}`);
      this.db.prepare('INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)')
        .run(68, new Date().toISOString());
    }).immediate();
  }

  /** Record the file paths an observation touches so by-file lookup is an index seek. */
  private indexObservationFiles(observationId: number, filesRead: readonly string[], filesModified: readonly string[]): void {
    const paths = new Set<string>();
    for (const filePath of [...filesRead, ...filesModified]) {
      if (typeof filePath === 'string' && filePath.length > 0) paths.add(filePath);
    }
    if (paths.size === 0) return;
    const insert = this.cachedStatement(
      'INSERT OR IGNORE INTO observation_files(path, observation_id) VALUES (?, ?)',
    );
    for (const filePath of paths) insert.run(filePath, observationId);
  }

  /** Local host retry identity. Runs after every legacy user_prompts rebuild. */
  private ensureNativePromptIdentity(): void {
    this.db.transaction(() => {
      const columns = this.db.query('PRAGMA table_info(user_prompts)').all() as TableColumnInfo[];
      for (const column of ['native_prompt_id', 'native_prompt_hash', 'workspace_sync_account', 'submitted_by_agent_id']) {
        if (!columns.some(existing => existing.name === column)) this.db.run(`ALTER TABLE user_prompts ADD COLUMN ${column} TEXT`);
      }
      // A source survives deletion of its local row only as an identity tombstone (never prompt text).
      this.db.run(`CREATE TABLE IF NOT EXISTS workspace_prompt_sources (
        platform_source TEXT NOT NULL, content_session_id TEXT NOT NULL, transcript_id TEXT NOT NULL,
        prompt_row_id INTEGER REFERENCES user_prompts(id) ON DELETE SET NULL,
        PRIMARY KEY(platform_source, content_session_id, transcript_id))`);
      this.db.run('CREATE INDEX IF NOT EXISTS idx_workspace_prompt_rows ON workspace_prompt_sources(prompt_row_id)');
      this.db.run(`CREATE TRIGGER IF NOT EXISTS remember_deleted_transcript_prompt BEFORE DELETE ON user_prompts
        WHEN OLD.origin_device_id IS NULL AND OLD.native_prompt_id GLOB 'transcript:*'
        BEGIN
          INSERT OR IGNORE INTO workspace_prompt_sources(platform_source, content_session_id, transcript_id, prompt_row_id)
          SELECT COALESCE(NULLIF(s.platform_source,''), '${DEFAULT_PLATFORM_SOURCE}'), s.content_session_id,
            OLD.native_prompt_id, NULL FROM sdk_sessions s WHERE s.id = OLD.session_db_id;
        END`);
      this.db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_prompts_native_identity
        ON user_prompts(session_db_id, native_prompt_id) WHERE native_prompt_id IS NOT NULL`);
      // The feed checks only the next legacy retry window, not the whole session.
      this.db.run(`CREATE INDEX IF NOT EXISTS idx_user_prompts_legacy_window
        ON user_prompts(session_db_id, created_at_epoch) WHERE native_prompt_id IS NULL`);
    }).immediate();
  }

  /** v65: normalization now retains meaningful Unicode marks and canonicalizes NFC. */
  private refreshUnicodeTitleNormKeys(): void {
    this.db.transaction(() => {
      if (this.db.query('SELECT version FROM schema_versions WHERE version = 65').get()) return;
      const rows = this.db.prepare(`SELECT o.id, o.project, o.title, o.agent_id, o.agent_type,
        s.platform_source FROM observations o LEFT JOIN sdk_sessions s
        ON s.memory_session_id = o.memory_session_id ORDER BY o.id`);
      const update = this.db.prepare('UPDATE observations SET title_norm_key = ? WHERE id = ?');
      try {
        for (const value of streamRows(rows)) {
          const row = value as { id: number; project: string; title: string | null;
            agent_id: string | null; agent_type: string | null; platform_source: string | null };
          update.run(computeTitleNormKey(row.project, row.platform_source, row.title,
            isSubagentEvent(row.agent_id, row.agent_type)), row.id);
        }
        this.db.prepare('INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)')
          .run(65, new Date().toISOString());
      } finally { rows.finalize(); update.finalize(); }
    }).immediate();
  }

  private getIndexColumns(indexName: string): string[] {
    return (this.db.query(`PRAGMA index_info(${JSON.stringify(indexName)})`).all() as IndexColumnInfo[])
      .map(col => col.name);
  }

  private hasUniqueIndexOnColumns(table: string, columns: string[]): boolean {
    const indexes = this.db.query(`PRAGMA index_list(${table})`).all() as IndexInfo[];
    return indexes.some(index => {
      if (index.unique !== 1) return false;
      const indexColumns = this.getIndexColumns(index.name);
      return indexColumns.length === columns.length
        && indexColumns.every((column, i) => column === columns[i]);
    });
  }

  private resolvePromptSessionDbId(contentSessionId: string, sessionDbId?: number, platformSource?: string): number | null {
    if (sessionDbId !== undefined) return sessionDbId;

    const normalizedPlatformSource = platformSource ? normalizePlatformSource(platformSource) : undefined;
    if (normalizedPlatformSource) {
      const row = this.db.prepare(`
        SELECT id
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
        LIMIT 1
      `).get(DEFAULT_PLATFORM_SOURCE, normalizedPlatformSource, contentSessionId) as { id: number } | undefined;

      return row?.id ?? null;
    }

    const row = this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE content_session_id = ?
      ORDER BY CASE COALESCE(NULLIF(platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}')
        WHEN '${DEFAULT_PLATFORM_SOURCE}' THEN 0
        ELSE 1
      END, id
      LIMIT 1
    `).get(contentSessionId) as { id: number } | undefined;

    return row?.id ?? null;
  }

  // #3038 near-duplicate dedup: occurrence_count (Tier-0 merge bump), per-project
  // token document-frequency (IDF model), dedup bookkeeping, and the Tier-1
  // review-only candidates table. Pure DDL; the IDF model is filled forward on
  // insert and (re)built by the opt-in dedup-scan, never a JS backfill here.
  private addDedupTables(): void {

    const obsCols = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    if (!obsCols.some(c => c.name === 'occurrence_count')) {
      this.db.run('ALTER TABLE observations ADD COLUMN occurrence_count INTEGER NOT NULL DEFAULT 1');
    }
    // Precomputed exact-normalized-title key for O(1) Tier-0 lookup (SQLite can't
    // express the normalization itself). NON-unique index — dedup stays app-gated
    // on CLAUDE_MEM_DEDUP_ENABLED so disabled = byte-identical legacy behavior.
    if (!obsCols.some(c => c.name === 'title_norm_key')) {
      this.db.run('ALTER TABLE observations ADD COLUMN title_norm_key TEXT');
    }
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observations_title_norm ON observations(project, title_norm_key)');

    this.db.run(`
      CREATE TABLE IF NOT EXISTS token_df (
        project TEXT    NOT NULL,
        token   TEXT    NOT NULL,
        df      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (project, token)
      )
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS dedup_meta (
        project                TEXT    PRIMARY KEY,
        doc_count              INTEGER NOT NULL DEFAULT 0,
        last_rebuild_doc_count INTEGER NOT NULL DEFAULT 0,
        deleted_since_rebuild  INTEGER NOT NULL DEFAULT 0
      )
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS observation_dedup_candidates (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        observation_id   INTEGER NOT NULL,
        duplicate_of_id  INTEGER NOT NULL,
        project          TEXT    NOT NULL,
        method           TEXT    NOT NULL CHECK(method IN ('exact', 'idf_cosine')),
        score            REAL    NOT NULL,
        status           TEXT    NOT NULL DEFAULT 'pending'
                                 CHECK(status IN ('pending', 'merged', 'distinct', 'dismissed')),
        created_at       TEXT    NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        metadata         TEXT,
        FOREIGN KEY (observation_id)  REFERENCES observations(id) ON DELETE CASCADE,
        FOREIGN KEY (duplicate_of_id) REFERENCES observations(id) ON DELETE CASCADE,
        UNIQUE(observation_id, duplicate_of_id)
      )
    `);

    this.db.run('CREATE INDEX IF NOT EXISTS idx_token_df_project ON token_df(project)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_dedup_candidates_project ON observation_dedup_candidates(project, status)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_dedup_candidates_obs ON observation_dedup_candidates(observation_id)');

    // Every statement above is PRAGMA/IF NOT EXISTS guarded, so the version row
    // is bookkeeping only (v36 was consumed by the community-edge line).
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(DEDUP_SCHEMA_VERSION, new Date().toISOString());
  }

  private dropWorkerPidColumn(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(32) as SchemaVersion | undefined;

    const cols = this.db.query('PRAGMA table_info(pending_messages)').all() as TableColumnInfo[];
    const hasColumn = cols.some(c => c.name === 'worker_pid');
    if (applied && !hasColumn) return;

    if (hasColumn) {
      try {
        this.db.run('DROP INDEX IF EXISTS idx_pending_messages_worker_pid');
        this.db.run('ALTER TABLE pending_messages DROP COLUMN worker_pid');
        logger.debug('DB', 'Dropped worker_pid column and its index from pending_messages');
      } catch (error) {
        logger.warn('DB', 'Failed to drop worker_pid column from pending_messages', {}, error instanceof Error ? error : new Error(String(error)));
        return;
      }
    }

    if (!applied) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(32, new Date().toISOString());
    }
  }

  private ensureSDKSessionsPlatformContentIdentity(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(33) as SchemaVersion | undefined;
    const hasGlobalContentUnique = this.hasUniqueIndexOnColumns('sdk_sessions', ['content_session_id']);
    const hasCompositeUnique = this.hasUniqueIndexOnColumns('sdk_sessions', ['platform_source', 'content_session_id']);
    const columns = this.db.query('PRAGMA table_info(sdk_sessions)').all() as TableColumnInfo[];
    const hasPlatformSource = columns.some(col => col.name === 'platform_source');

    if (applied && !hasGlobalContentUnique && hasCompositeUnique && hasPlatformSource) return;

    if (!hasPlatformSource) {
      this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${DEFAULT_PLATFORM_SOURCE}'`);
    }

    this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${DEFAULT_PLATFORM_SOURCE}'
      WHERE platform_source IS NULL OR platform_source = ''
    `);

    if (hasGlobalContentUnique) {
      this.db.run('PRAGMA foreign_keys = OFF');
      this.db.run('BEGIN TRANSACTION');
      try {
        this.rebuildSdkSessionsWithCompositeIdentity(applied);
        this.db.run('COMMIT');
      } catch (error) {
        this.db.run('ROLLBACK');
        const err = error instanceof Error ? error : new Error(String(error));
        logger.error('DB', 'Failed to rebuild sdk_sessions with composite identity, rolled back', {}, err);
        throw error;
      } finally {
        this.db.run('PRAGMA foreign_keys = ON');
      }
      return;
    }

    this.db.run('CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)');

    if (!applied) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(33, new Date().toISOString());
    }
  }

  private rebuildSdkSessionsWithCompositeIdentity(applied: SchemaVersion | undefined): void {
    this.db.run('DROP TABLE IF EXISTS sdk_sessions_new');
    this.db.run(`
      CREATE TABLE sdk_sessions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT '${DEFAULT_PLATFORM_SOURCE}',
        user_prompt TEXT,
        started_at TEXT NOT NULL,
        started_at_epoch INTEGER NOT NULL,
        completed_at TEXT,
        completed_at_epoch INTEGER,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'failed')),
        worker_port INTEGER,
        prompt_counter INTEGER DEFAULT 0,
        custom_title TEXT
      )
    `);
    this.db.run(`
      INSERT INTO sdk_sessions_new (
        id, content_session_id, memory_session_id, project, platform_source,
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      )
      SELECT
        id, content_session_id, memory_session_id, project,
        COALESCE(NULLIF(platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}'),
        user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch,
        status, worker_port, prompt_counter, custom_title
      FROM sdk_sessions
    `);
    this.db.run('DROP TABLE sdk_sessions');
    this.db.run('ALTER TABLE sdk_sessions_new RENAME TO sdk_sessions');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)');
    this.db.run('CREATE UNIQUE INDEX IF NOT EXISTS ux_sdk_sessions_platform_content ON sdk_sessions(platform_source, content_session_id)');
    if (!applied) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(33, new Date().toISOString());
    }
  }

  private ensureUserPromptsSessionDbId(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(34) as SchemaVersion | undefined;
    const tables = this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='user_prompts'").all() as TableNameRow[];
    if (tables.length === 0) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(34, new Date().toISOString());
      return;
    }

    const cols = this.db.query('PRAGMA table_info(user_prompts)').all() as TableColumnInfo[];
    const hasSessionDbId = cols.some(col => col.name === 'session_db_id');
    const fks = this.db.query('PRAGMA foreign_key_list(user_prompts)').all() as Array<{ table: string; from: string; to: string }>;
    const hasContentSessionFk = fks.some(fk => fk.table === 'sdk_sessions' && fk.from === 'content_session_id');

    if (applied && hasSessionDbId && !hasContentSessionFk) return;

    const sessionDbIdSelect = hasSessionDbId
      ? `COALESCE(up.session_db_id, (
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}')
            WHEN '${DEFAULT_PLATFORM_SOURCE}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        ))`
      : `(
          SELECT s.id FROM sdk_sessions s
          WHERE s.content_session_id = up.content_session_id
          ORDER BY CASE COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}')
            WHEN '${DEFAULT_PLATFORM_SOURCE}' THEN 0
            ELSE 1
          END, s.id
          LIMIT 1
        )`;

    this.db.run('PRAGMA foreign_keys = OFF');
    this.db.run('BEGIN TRANSACTION');
    try {
      this.rebuildUserPromptsWithSessionDbId(applied, sessionDbIdSelect);
      this.db.run('COMMIT');
    } catch (error) {
      this.db.run('ROLLBACK');
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('DB', 'Failed to rebuild user_prompts with session_db_id, rolled back', {}, err);
      throw error;
    } finally {
      this.db.run('PRAGMA foreign_keys = ON');
    }
  }

  private rebuildUserPromptsWithSessionDbId(applied: SchemaVersion | undefined, sessionDbIdSelect: string): void {
    this.db.run('DROP TRIGGER IF EXISTS user_prompts_ai');
    this.db.run('DROP TRIGGER IF EXISTS user_prompts_ad');
    this.db.run('DROP TRIGGER IF EXISTS user_prompts_au');
    this.db.run('DROP TABLE IF EXISTS user_prompts_new');
    this.db.run(`
      CREATE TABLE user_prompts_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER,
        content_session_id TEXT NOT NULL,
        prompt_number INTEGER NOT NULL,
        prompt_text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      )
    `);
    this.db.run(`
      INSERT INTO user_prompts_new (
        id, session_db_id, content_session_id, prompt_number,
        prompt_text, created_at, created_at_epoch
      )
      SELECT
        up.id,
        ${sessionDbIdSelect},
        up.content_session_id,
        up.prompt_number,
        up.prompt_text,
        up.created_at,
        up.created_at_epoch
      FROM user_prompts up
    `);
    this.db.run('DROP TABLE user_prompts');
    this.db.run('ALTER TABLE user_prompts_new RENAME TO user_prompts');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_user_prompts_session ON user_prompts(session_db_id)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_user_prompts_claude_session ON user_prompts(content_session_id)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_user_prompts_created ON user_prompts(created_at_epoch DESC)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_user_prompts_prompt_number ON user_prompts(prompt_number)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number)');

    // The prompt FTS triggers dropped above are not recreated: user_prompts_fts is write-only
    // and v54 drops it (dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers).

    if (!applied) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(34, new Date().toISOString());
    }
  }

  private ensurePendingMessagesSessionToolUniqueIndex(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(35) as SchemaVersion | undefined;
    const tables = this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all() as TableNameRow[];
    if (tables.length === 0) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(35, new Date().toISOString());
      return;
    }

    const hasExpectedIndex = this.hasUniqueIndexOnColumns('pending_messages', ['session_db_id', 'tool_use_id']);
    if (applied && hasExpectedIndex) return;

    this.db.run('BEGIN TRANSACTION');
    try {
      this.recreatePendingSessionToolUniqueIndex(applied);
      this.db.run('COMMIT');
    } catch (error) {
      this.db.run('ROLLBACK');
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('DB', 'Failed to recreate ux_pending_session_tool index, rolled back', {}, err);
      throw error;
    }
  }

  private recreatePendingSessionToolUniqueIndex(applied: SchemaVersion | undefined): void {
    this.db.run('DROP INDEX IF EXISTS ux_pending_session_tool');
    this.db.run(`
      DELETE FROM pending_messages
       WHERE id IN (
         SELECT id
           FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY session_db_id, tool_use_id
                      ORDER BY CASE status
                        WHEN 'processing' THEN 0
                        WHEN 'pending' THEN 1
                        ELSE 2
                      END, id
                    ) AS duplicate_rank
               FROM pending_messages
              WHERE tool_use_id IS NOT NULL
           )
          WHERE duplicate_rank > 1
         )
    `);
    this.db.run(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_pending_session_tool
      ON pending_messages(session_db_id, tool_use_id)
      WHERE tool_use_id IS NOT NULL
    `);
    if (!applied) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(35, new Date().toISOString());
    }
  }

  private ensureSyncedAtColumns(): void {
    // Not gated on a schema_versions row: the community-edge line already
    // consumed versions 36-38 without adding synced_at, so affected DBs have
    // those version rows but not the columns. The PRAGMA checks are the real
    // guard; version 39 is recorded for bookkeeping only.
    for (const table of ['observations', 'session_summaries', 'user_prompts']) {
      const tableInfo = this.db.query(`PRAGMA table_info(${table})`).all() as TableColumnInfo[];
      const hasSyncedAt = tableInfo.some(col => col.name === 'synced_at');

      if (!hasSyncedAt) {
        this.db.run(`ALTER TABLE ${table} ADD COLUMN synced_at INTEGER`);
        logger.debug('DB', `Added synced_at column to ${table} table`);
      }

      this.db.run(`CREATE INDEX IF NOT EXISTS idx_${table}_unsynced ON ${table}(id) WHERE synced_at IS NULL`);
    }

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(39, new Date().toISOString());
  }

  /**
   * Two-lane sync origins (version 41): every synced table learns where a row
   * came from. Native rows keep the origin columns NULL (NULL = this device);
   * rows applied from the sync hub carry the origin device's id and that
   * device's local rowid, and the partial unique index makes re-applying the
   * same remote op an upsert instead of a duplicate (kind is implicit per
   * table, so the index needs only the device/local pair). `sync_rev` is the
   * entity revision used by the mutation-op rev guard (SyncApply); it starts
   * at 1 for every existing and native row. `sync_state` is the pull cursor
   * store (`cursor`, `epoch`) — advanced inside the same transaction as row
   * application for crash-safe exactly-once (see SyncApply.applyOps).
   *
   * Same shape as ensureSyncedAtColumns: the PRAGMA checks are the real
   * guard; version 41 is recorded for bookkeeping only.
   */
  private ensureSyncOriginColumns(): void {
    for (const table of ['observations', 'session_summaries', 'user_prompts']) {
      const tableInfo = this.db.query(`PRAGMA table_info(${table})`).all() as TableColumnInfo[];
      const columnNames = new Set(tableInfo.map(col => col.name));

      if (!columnNames.has('origin_device_id')) {
        this.db.run(`ALTER TABLE ${table} ADD COLUMN origin_device_id TEXT`);
        logger.debug('DB', `Added origin_device_id column to ${table} table`);
      }
      if (!columnNames.has('origin_local_id')) {
        this.db.run(`ALTER TABLE ${table} ADD COLUMN origin_local_id TEXT`);
        logger.debug('DB', `Added origin_local_id column to ${table} table`);
      }
      if (!columnNames.has('sync_rev')) {
        this.db.run(`ALTER TABLE ${table} ADD COLUMN sync_rev TEXT NOT NULL DEFAULT '1'`);
        logger.debug('DB', `Added sync_rev column to ${table} table`);
      }

      this.db.run(`
        CREATE UNIQUE INDEX IF NOT EXISTS ux_${table}_origin
        ON ${table}(origin_device_id, origin_local_id)
        WHERE origin_device_id IS NOT NULL
      `);
    }

    this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_state (
        k TEXT PRIMARY KEY,
        v TEXT
      )
    `);

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(41, new Date().toISOString());
  }

  /**
   * Mutation outbox (version 42): durable queue for the four mutation sites
   * (custom title, prompt→session repair, the two project remaps). Each row
   * is one `kind='mutation'` op for the sync hub: `op_uuid` is the op's
   * origin_id — minted ONCE at enqueue time and reused on every push retry
   * (the hub dedupes on (origin_device, kind, origin_id, rev)); `rev` follows
   * the REV MINTING RULES in SyncApply.ts; `body` is the mutation envelope
   * JSON. The push drain (CloudSync.drainMutations) DELETEs rows on ack —
   * unlike the row tables, outbox rows are pure queue entries, not data.
   *
   * Same shape as ensureSyncOriginColumns: CREATE IF NOT EXISTS is the real
   * guard; version 42 is recorded for bookkeeping only.
   */
  private ensureSyncOutbox(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        op_uuid TEXT NOT NULL UNIQUE,
        rev TEXT NOT NULL DEFAULT '1',
        body TEXT NOT NULL,
        canonical_body TEXT,
        operation_sha256 TEXT,
        created_at_epoch INTEGER NOT NULL
      )
    `);

    const columns = new Set(
      (this.db.query('PRAGMA table_info(sync_outbox)').all() as TableColumnInfo[]).map(column => column.name)
    );
    if (!columns.has('canonical_body')) {
      this.db.run('ALTER TABLE sync_outbox ADD COLUMN canonical_body TEXT');
    }
    if (!columns.has('operation_sha256')) {
      this.db.run('ALTER TABLE sync_outbox ADD COLUMN operation_sha256 TEXT');
    }

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(42, new Date().toISOString());
  }

  /**
   * Canonical uint64 revision storage (version 46). SQLite INTEGER tops out
   * at signed int64, so INTEGER affinity silently converts larger decimal
   * strings to REAL and destroys their exact value. Keep every row/content
   * revision as canonical decimal TEXT instead.
   *
   * v41 and the original v42 created INTEGER-affinity columns. SQLite cannot
   * alter a column's declared type in place, so each affected column is
   * replaced transactionally with ADD/COPY/DROP/RENAME. This leaves the
   * tables themselves (and therefore their indexes, triggers, and foreign
   * keys) intact. The PRAGMA affinity checks are the real idempotency guard;
   * the version row is bookkeeping only.
   *
   * A legacy REAL value is already rounded and cannot be recovered. Refuse
   * the upgrade loudly instead of freezing scientific notation as a fake
   * revision. Every copied INTEGER/TEXT value is also validated as a
   * positive canonical uint64 before any schema change commits.
   */
  private ensureSyncRevisionTextAffinity(): void {
    const targets = [
      { table: 'observations', column: 'sync_rev', temporary: 'sync_rev_text_v46' },
      { table: 'session_summaries', column: 'sync_rev', temporary: 'sync_rev_text_v46' },
      { table: 'user_prompts', column: 'sync_rev', temporary: 'sync_rev_text_v46' },
      { table: 'sync_outbox', column: 'rev', temporary: 'rev_text_v46' },
    ] as const;

    const columnInfo = (table: string, column: string): TableColumnInfo | undefined =>
      (this.db.query(`PRAGMA table_info(${table})`).all() as TableColumnInfo[])
        .find(info => info.name === column);
    const isText = (info: TableColumnInfo | undefined): boolean =>
      info?.type.trim().toUpperCase() === 'TEXT';
    const applied = this.db.prepare(
      'SELECT version FROM schema_versions WHERE version = ?'
    ).get(46) as SchemaVersion | undefined;

    if (applied && targets.every(target => isText(columnInfo(target.table, target.column)))) {
      return;
    }

    const tx = this.db.transaction(() => {
      for (const target of targets) {
        const columns = this.db.query(`PRAGMA table_info(${target.table})`).all() as TableColumnInfo[];
        const source = columns.find(info => info.name === target.column);
        if (!source) {
          throw new Error(`schema v46: missing ${target.table}.${target.column}`);
        }

        for (const raw of streamRows(this.db.query(`
          SELECT CAST(id AS TEXT) AS row_id,
                 typeof(${target.column}) AS storage_type,
                 CAST(${target.column} AS TEXT) AS revision
          FROM ${target.table}
        `))) {
          const row = raw as { row_id: string; storage_type: string; revision: string | null };
          if (row.storage_type === 'real') {
            throw new Error(
              `schema v46: ${target.table}.${target.column} row ${row.row_id} is REAL and unrecoverably rounded`
            );
          }
          if (row.storage_type !== 'integer' && row.storage_type !== 'text') {
            throw new Error(
              `schema v46: ${target.table}.${target.column} row ${row.row_id} has unsupported ${row.storage_type} storage`
            );
          }
          try {
            assertCanonicalDecimal(row.revision, { positive: true });
          } catch {
            throw new Error(
              `schema v46: ${target.table}.${target.column} row ${row.row_id} is not a positive canonical uint64 revision`
            );
          }
        }

        if (isText(source)) continue;
        if (columns.some(info => info.name === target.temporary)) {
          throw new Error(`schema v46: unexpected temporary column ${target.table}.${target.temporary}`);
        }

        this.db.run(
          `ALTER TABLE ${target.table} ADD COLUMN ${target.temporary} TEXT NOT NULL DEFAULT '1'`
        );
        this.db.run(
          `UPDATE ${target.table} SET ${target.temporary} = CAST(${target.column} AS TEXT)`
        );
        const mismatch = this.db.prepare(`
          SELECT CAST(id AS TEXT) AS row_id
          FROM ${target.table}
          WHERE ${target.temporary} <> CAST(${target.column} AS TEXT)
          LIMIT 1
        `).get() as { row_id: string } | undefined;
        if (mismatch) {
          throw new Error(
            `schema v46: failed to copy ${target.table}.${target.column} row ${mismatch.row_id} exactly`
          );
        }
        this.db.run(`ALTER TABLE ${target.table} DROP COLUMN ${target.column}`);
        this.db.run(
          `ALTER TABLE ${target.table} RENAME COLUMN ${target.temporary} TO ${target.column}`
        );
      }

      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)')
        .run(46, new Date().toISOString());
    });
    tx();
  }

  /**
   * Canonical-v2 entity heads and durable tombstone queue. Revisions remain
   * decimal TEXT so a remote value is never rounded through a JS number.
   */
  private ensureSyncEntityLedger(): void {
    ensureSyncRecoverySchema(this.db);
    this.db.run(SYNC_ENTITY_HEADS_DDL);
    this.widenSyncKindCheck('sync_entity_heads', SYNC_ENTITY_HEADS_DDL);
    this.db.run(SYNC_CONTENT_OUTBOX_DDL);
    const contentColumns = new Set(
      (this.db.query('PRAGMA table_info(sync_content_outbox)').all() as TableColumnInfo[]).map(column => column.name)
    );
    if (!contentColumns.has('deleted')) {
      this.db.run('ALTER TABLE sync_content_outbox ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0');
      this.db.run(`
        UPDATE sync_content_outbox
        SET deleted = CASE WHEN json_extract(body, '$.deleted') = 1 THEN 1 ELSE 0 END
      `);
    }
    this.widenSyncKindCheck('sync_content_outbox', SYNC_CONTENT_OUTBOX_DDL);
    // Per-kind fair pages must not sort/scan the other kinds' frozen backlog.
    this.db.run('CREATE INDEX IF NOT EXISTS idx_sync_content_outbox_kind_pending ON sync_content_outbox(kind, deleted DESC, id)');
    this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_dead_letter (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        lane TEXT NOT NULL CHECK (lane IN ('content', 'mutation')),
        queue_key TEXT NOT NULL,
        kind TEXT,
        origin_local_id TEXT,
        entity_rev TEXT,
        reason TEXT NOT NULL,
        raw_body TEXT,
        created_at_epoch INTEGER NOT NULL,
        UNIQUE(lane, queue_key, entity_rev, reason)
      )
    `);
    // Pull-side counterpart: hub ops this device can never apply (malformed,
    // equal-revision hash conflict, violated constraint), set aside by
    // SyncApply so the cursor moves past them instead of wedging. retryable
    // = 1 marks constraint violations SyncApply re-tries after each batch.
    this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_pull_quarantine (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        epoch TEXT NOT NULL,
        seq TEXT NOT NULL,
        kind TEXT,
        entity_id TEXT,
        origin_device_id TEXT,
        origin_local_id TEXT,
        entity_rev TEXT,
        operation_sha256 TEXT,
        reason TEXT NOT NULL,
        raw_body TEXT NOT NULL,
        retryable INTEGER NOT NULL DEFAULT 0 CHECK (retryable IN (0, 1)),
        created_at_epoch INTEGER NOT NULL,
        UNIQUE(epoch, seq)
      )
    `);
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)')
      .run(44, new Date().toISOString());
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)')
      .run(45, new Date().toISOString());
  }

  /**
   * v67 — a sync ledger's CHECK on `kind` was written for the three launch
   * kinds; work_state joined later (work-state.ts). SQLite cannot alter a
   * CHECK, so a table whose stored DDL predates the kind is rebuilt in place
   * from the current DDL, its rows copied by column name. Idempotent: the
   * rebuilt table's DDL names the kind, so later boots skip it.
   */
  private widenSyncKindCheck(table: string, createSql: string): void {
    const stored = this.db.prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`
    ).get(table) as { sql: string } | undefined;
    if (!stored || stored.sql.includes("'work_state'")) return;
    const columns = (this.db.query(`PRAGMA table_info(${table})`).all() as TableColumnInfo[])
      .map(column => column.name)
      .join(', ');
    const previous = `${table}_pre_work_state`;
    this.db.transaction(() => {
      this.db.run(`DROP TABLE IF EXISTS ${previous}`);
      this.db.run(`ALTER TABLE ${table} RENAME TO ${previous}`);
      this.db.run(createSql);
      this.db.run(`INSERT INTO ${table} (${columns}) SELECT ${columns} FROM ${previous}`);
      this.db.run(`DROP TABLE ${previous}`);
    }).immediate();
    logger.info('DB', `Rebuilt ${table} to admit the work_state sync kind`);
  }


  /**
   * One-time launch boundary (v47) plus its durable revision exclusions
   * (v48). This product line has no released cloud corpus to migrate, so the
   * exact native revisions present at launch are a local-only baseline. The
   * exclusion ledger survives Hub epoch changes; if one of those rows is
   * edited later, its higher revision is eligible for ordinary sync/rebuild.
   * Fresh databases run this while empty.
   */
  private initializeSyncHubLaunchBaseline(): void {
    const tables = [
      { table: 'observations', kind: 'observation' },
      { table: 'session_summaries', kind: 'summary' },
      { table: 'user_prompts', kind: 'prompt' },
    ] as const;
    // bun:sqlite returns null, not undefined, when no row matches.
    const exclusionTableExisted = this.db.prepare(`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = 'sync_launch_exclusions'
    `).get() != null;
    this.db.run(SYNC_LAUNCH_EXCLUSIONS_DDL);
    this.widenSyncKindCheck('sync_launch_exclusions', SYNC_LAUNCH_EXCLUSIONS_DDL);

    const applied = this.db.prepare(
      'SELECT version, applied_at FROM schema_versions WHERE version = ?'
    ).get(47) as { version: number; applied_at: string } | undefined;

    if (!applied) {
      const now = Date.now();
      const tx = this.db.transaction(() => {
        // Recompute if a migration fixture deliberately removes v47. In a
        // real pre-v47 database this table is newly created and already empty.
        this.db.run('DELETE FROM sync_launch_exclusions');
        for (const { table, kind } of tables) {
          this.db.prepare(`
            INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
            SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
            FROM ${table}
            WHERE origin_device_id IS NULL
          `).run(kind);
          this.db.prepare(`
            UPDATE ${table} SET synced_at = ?
            WHERE synced_at IS NULL AND origin_device_id IS NULL
          `).run(now);
        }
        this.db.run('DELETE FROM sync_outbox');
        this.db.run('DELETE FROM sync_content_outbox');
        this.db.run('DELETE FROM sync_dead_letter');
        // Adopt the launch Hub as a genuinely first epoch. Retaining a cursor
        // or epoch from a pre-launch test Hub would make SyncApply interpret
        // the first connection as a rebuild. Parked mutations belong to that
        // discarded test log, so pre-launch sync_state is stale control-plane
        // state; the exclusion ledger above is the only boundary state kept.
        this.db.run('DELETE FROM sync_state');
        const appliedAt = new Date(now).toISOString();
        this.db.prepare('INSERT INTO schema_versions (version, applied_at) VALUES (?, ?)').run(47, appliedAt);
        this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(48, appliedAt);
      });
      tx();
      return;
    }

    // Repair databases that ran the earlier v47 implementation before the
    // explicit exclusion ledger existed. v47 stamped the launch baseline at
    // its applied_at millisecond. Rows still stamped at/before that boundary
    // are the excluded launch revisions; NULL or later stamps are post-launch
    // writes/acks and must remain eligible for an epoch rebuild.
    const exclusionsApplied = this.db.prepare(
      'SELECT version FROM schema_versions WHERE version = ?'
    ).get(48) as SchemaVersion | undefined;
    if (exclusionsApplied && exclusionTableExisted) return;
    const boundaryMs = Date.parse(applied.applied_at);
    if (!Number.isSafeInteger(boundaryMs) || boundaryMs < 0) {
      throw new Error(`schema v48: invalid v47 applied_at ${applied.applied_at}`);
    }
    const repair = this.db.transaction(() => {
      for (const { table, kind } of tables) {
        this.db.prepare(`
          INSERT OR IGNORE INTO sync_launch_exclusions (kind, origin_local_id, through_rev)
          SELECT ?, CAST(id AS TEXT), CAST(sync_rev AS TEXT)
          FROM ${table}
          WHERE origin_device_id IS NULL
            AND synced_at > 0
            AND synced_at <= ?
        `).run(kind, boundaryMs);
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)')
        .run(48, new Date().toISOString());
    });
    repair();
  }

  // v49 (#3379): the context-injection query matches concepts exactly
  // (ObservationCompiler `WHERE value IN (...)`), so historical rows written
  // as "keyword: description" never matched. Truncate each stored concept at
  // the first ':' and trim; the parser now enforces the same shape on write.
  //
  // `json_valid` guard: a non-JSON concepts value containing ':' would make
  // json_each throw and abort the whole constructor migration chain (worker
  // never initializes — the #3378 failure class). Invalid-JSON rows are
  // equally unreadable before and after v49 for every json_each reader, so
  // skipping them changes no behavior; this is an explicit domain-state
  // check, not error swallowing.
  //
  // Corrected NATIVE rows must re-sync: the row body changed, so bump
  // sync_rev and re-null synced_at (mirroring requeuePromptSync) — the next
  // drain re-pushes the corrected body at the higher rev and replicas apply
  // it via the rev guard. Replica rows (origin_device_id NOT NULL) are
  // normalized locally only; their repair travels from THEIR origin device.
  private normalizeConceptTags(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(49) as SchemaVersion | undefined;
    if (applied) return;

    let changedCount = 0;
    const tx = this.db.transaction(() => {
      const affected = this.db.prepare(`
        SELECT CAST(id AS TEXT) AS id, origin_device_id, CAST(sync_rev AS TEXT) AS sync_rev
        FROM observations
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `).all() as Array<{ id: string; origin_device_id: string | null; sync_rev: string }>;
      changedCount = affected.length;

      this.db.run(`
        UPDATE observations
        SET concepts = (
          SELECT json_group_array(
            CASE WHEN instr(value, ':') > 0
                 THEN trim(substr(value, 1, instr(value, ':') - 1))
                 ELSE value END)
          FROM json_each(observations.concepts))
        WHERE concepts LIKE '%:%' AND json_valid(concepts)
      `);

      for (const row of affected) {
        if (row.origin_device_id !== null) continue;
        const nextRev = incrementCanonicalDecimal(row.sync_rev);
        this.db.prepare(`
          UPDATE observations SET sync_rev = ?, synced_at = NULL
          WHERE id = ? AND origin_device_id IS NULL
        `).run(nextRev, row.id);
      }

      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(49, new Date().toISOString());
    });
    tx();
    logger.debug('DB', `Normalized prefixed concept tags in ${changedCount} observations (v49)`);
  }

  private dropDeadPendingMessagesColumns(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(31) as SchemaVersion | undefined;

    const cols = this.db.query('PRAGMA table_info(pending_messages)').all() as TableColumnInfo[];
    const colNames = new Set(cols.map(c => c.name));
    const deadColumns = ['retry_count', 'failed_at_epoch', 'completed_at_epoch'];
    const toDrop = deadColumns.filter(name => colNames.has(name));
    if (applied && toDrop.length === 0) return;

    if (toDrop.length > 0) {
      this.db.run('BEGIN TRANSACTION');
      try {
        this.db.run(`DELETE FROM pending_messages WHERE status NOT IN ('pending', 'processing')`);
        for (const colName of toDrop) {
          this.db.run(`ALTER TABLE pending_messages DROP COLUMN ${colName}`);
          logger.debug('DB', `Dropped dead column ${colName} from pending_messages`);
        }
        if (!applied) {
          this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(31, new Date().toISOString());
        }
        this.db.run('COMMIT');
      } catch (error) {
        this.db.run('ROLLBACK');
        logger.warn('DB', 'Failed to drop dead columns from pending_messages', {}, error instanceof Error ? error : new Error(String(error)));
        return;
      }
      return;
    }

    if (!applied) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(31, new Date().toISOString());
    }
  }

  private initializeSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS schema_versions (
        id INTEGER PRIMARY KEY,
        version INTEGER UNIQUE NOT NULL,
        applied_at TEXT NOT NULL
      )
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS sdk_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_session_id TEXT NOT NULL,
        memory_session_id TEXT UNIQUE,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL DEFAULT 'claude',
        user_prompt TEXT,
        started_at TEXT NOT NULL,
        started_at_epoch INTEGER NOT NULL,
        completed_at TEXT,
        completed_at_epoch INTEGER,
        status TEXT CHECK(status IN ('active', 'completed', 'failed')) NOT NULL DEFAULT 'active'
      );

      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_claude_id ON sdk_sessions(content_session_id);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_sdk_id ON sdk_sessions(memory_session_id);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project ON sdk_sessions(project);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_status ON sdk_sessions(status);
      CREATE INDEX IF NOT EXISTS idx_sdk_sessions_started ON sdk_sessions(started_at_epoch DESC);

      CREATE TABLE IF NOT EXISTS observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        text TEXT NOT NULL,
        type TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_observations_sdk_session ON observations(memory_session_id);
      CREATE INDEX IF NOT EXISTS idx_observations_project ON observations(project);
      CREATE INDEX IF NOT EXISTS idx_observations_type ON observations(type);
      CREATE INDEX IF NOT EXISTS idx_observations_created ON observations(created_at_epoch DESC);

      CREATE TABLE IF NOT EXISTS session_summaries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT UNIQUE NOT NULL,
        project TEXT NOT NULL,
        request TEXT,
        investigated TEXT,
        learned TEXT,
        completed TEXT,
        next_steps TEXT,
        files_read TEXT,
        files_edited TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX IF NOT EXISTS idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX IF NOT EXISTS idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `);

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(4, new Date().toISOString());
    this.ensureObservationsTypeCheckRemoved();
  }

  /**
   * v79: drop the legacy six-value CHECK on observations.type.
   *
   * Databases created by older releases still declare
   * CHECK(type IN ('decision', ..., 'change')); CREATE TABLE IF NOT EXISTS
   * cannot change them, and the parser now emits security_alert,
   * security_note and sensitive. Rebuild the table from its live DDL minus
   * the CHECK, copy every column, and recreate its indexes and triggers in one
   * transaction, so no row, index or trigger is lost.
   */
  private ensureObservationsTypeCheckRemoved(): void {
    if (this.db.query('SELECT 1 FROM schema_versions WHERE version = 79').get()) return;

    const row = this.db
      .query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'observations'")
      .get();
    const legacyCheck = /\s*CHECK\s*\(\s*type\s+IN\s*\([^)]*\)\s*\)/i;
    if (!row?.sql || !legacyCheck.test(row.sql)) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(79, new Date().toISOString());
      return;
    }

    const newDdl = row.sql
      .replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?observations["`\]]?/i, 'CREATE TABLE observations_new')
      .replace(legacyCheck, '');
    const columns = this.db.query('PRAGMA table_info(observations)').all() as { name: string }[];
    const columnList = columns.map((column) => `"${column.name.replace(/"/g, '""')}"`).join(', ');
    const dependentSql = this.db
      .query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'observations' AND sql IS NOT NULL",
      )
      .all()
      .map((entry) => entry.sql);

    const foreignKeys = this.db.query('PRAGMA foreign_keys').get() as { foreign_keys: number };
    this.db.run('PRAGMA foreign_keys = OFF');
    try {
      this.db.transaction(() => {
        this.db.run(newDdl);
        this.db.run(`INSERT INTO observations_new (${columnList}) SELECT ${columnList} FROM observations`);
        // The copy records only surviving IDs, or zero when the table is empty.
        this.db.run(`
          UPDATE sqlite_sequence AS replacement SET seq = previous.seq
          FROM sqlite_sequence AS previous
          WHERE replacement.name = 'observations_new' AND previous.name = 'observations'
            AND replacement.seq < previous.seq
        `);
        this.db.run('DROP TABLE observations');
        this.db.run('ALTER TABLE observations_new RENAME TO observations');
        for (const sql of dependentSql) this.db.run(sql);
        this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(79, new Date().toISOString());
      }).immediate();
    } finally {
      this.db.run(`PRAGMA foreign_keys = ${foreignKeys.foreign_keys ? 'ON' : 'OFF'}`);
    }
    logger.debug('DB', 'Removed legacy CHECK constraint from observations.type');
  }

  private ensureWorkerPortColumn(): void {
    const tableInfo = this.db.query('PRAGMA table_info(sdk_sessions)').all() as TableColumnInfo[];
    const hasWorkerPort = tableInfo.some(col => col.name === 'worker_port');

    if (!hasWorkerPort) {
      this.db.run('ALTER TABLE sdk_sessions ADD COLUMN worker_port INTEGER');
      logger.debug('DB', 'Added worker_port column to sdk_sessions table');
    }

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(5, new Date().toISOString());
  }

  private ensurePromptTrackingColumns(): void {
    const sessionsInfo = this.db.query('PRAGMA table_info(sdk_sessions)').all() as TableColumnInfo[];
    const hasPromptCounter = sessionsInfo.some(col => col.name === 'prompt_counter');

    if (!hasPromptCounter) {
      this.db.run('ALTER TABLE sdk_sessions ADD COLUMN prompt_counter INTEGER DEFAULT 0');
      logger.debug('DB', 'Added prompt_counter column to sdk_sessions table');
    }

    const observationsInfo = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    const obsHasPromptNumber = observationsInfo.some(col => col.name === 'prompt_number');

    if (!obsHasPromptNumber) {
      this.db.run('ALTER TABLE observations ADD COLUMN prompt_number INTEGER');
      logger.debug('DB', 'Added prompt_number column to observations table');
    }

    const summariesInfo = this.db.query('PRAGMA table_info(session_summaries)').all() as TableColumnInfo[];
    const sumHasPromptNumber = summariesInfo.some(col => col.name === 'prompt_number');

    if (!sumHasPromptNumber) {
      this.db.run('ALTER TABLE session_summaries ADD COLUMN prompt_number INTEGER');
      logger.debug('DB', 'Added prompt_number column to session_summaries table');
    }

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(6, new Date().toISOString());
  }

  // #3378: legacy DBs contain child rows whose memory_session_id has no
  // sdk_sessions parent (written historically while foreign_keys was OFF).
  // The v7/v9 rebuilds copy those children into a freshly created table via
  // INSERT ... SELECT with foreign_keys = ON (the connection pragma; these
  // rebuilds, unlike v21/v33/v34, never disable it), so a single orphan
  // aborts the whole constructor migration chain with 'FOREIGN KEY
  // constraint failed' and the worker never reports ready. Orphaned children
  // are live user data served by context injection — the missing side is the
  // parent, so create a minimal completed stub session per orphaned
  // memory_session_id immediately before the copy, mirroring
  // SyncApply.ensureSessionForMemoryId (INSERT ... ON CONFLICT DO NOTHING;
  // content_session_id falls back to the memory id). COUNT-then-INSERT for
  // the log figure, per the bun:sqlite `.run().changes` trap documented in
  // SyncApply.ts.
  private repairOrphanedSessionParents(childTable: 'observations' | 'session_summaries'): void {
    const orphaned = (this.db.prepare(`
      SELECT COUNT(DISTINCT c.memory_session_id) AS n
      FROM ${childTable} c
      WHERE c.memory_session_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.memory_session_id = c.memory_session_id)
    `).get() as { n: number }).n;
    if (orphaned === 0) return;

    this.db.run(`
      INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, started_at, started_at_epoch, status)
      SELECT
        c.memory_session_id,
        c.memory_session_id,
        MIN(c.project),
        MIN(c.created_at),
        MIN(${asMs('c.created_at_epoch')}),
        'completed'
      FROM ${childTable} c
      WHERE c.memory_session_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM sdk_sessions s WHERE s.memory_session_id = c.memory_session_id)
      GROUP BY c.memory_session_id
      ON CONFLICT DO NOTHING
    `);
    logger.warn('DB', `Created ${orphaned} stub sdk_sessions parent(s) for orphaned ${childTable} rows before rebuild (#3378)`);
  }

  /**
   * Live FK clause, not the schema_versions row: a later table rebuild can
   * strip ON UPDATE CASCADE after v21 was already stamped (#3849).
   */
  private hasMemorySessionIdOnUpdateCascade(table: 'observations' | 'session_summaries'): boolean {
    const fks = this.db.query(`PRAGMA foreign_key_list(${table})`).all() as Array<{
      table: string;
      from: string;
      on_update: string;
    }>;
    return fks.some(fk =>
      fk.table === 'sdk_sessions' &&
      fk.from === 'memory_session_id' &&
      fk.on_update === 'CASCADE'
    );
  }

  /**
   * After CREATE TABLE <newTable> from a fixed historical column list, add
   * every live source column that list omitted (type and DEFAULT included)
   * and return the full copy order. Same discipline as the v7 rebuild (#3890)
   * so a repair of an already-migrated database cannot drop later columns.
   */
  private carryLiveColumnsOntoNewTable(
    sourceTable: string,
    newTable: string,
    knownColumns: string[]
  ): string[] {
    const liveColumns = this.db.query(`PRAGMA table_info(${sourceTable})`).all() as TableColumnInfo[];
    const extraColumns = liveColumns.filter(col => !knownColumns.includes(col.name));
    for (const col of extraColumns) {
      const type = col.type ? ` ${col.type}` : '';
      const dflt = col.dflt_value === null || col.dflt_value === undefined ? '' : ` DEFAULT ${col.dflt_value}`;
      this.db.run(`ALTER TABLE ${newTable} ADD COLUMN "${col.name}"${type}${dflt}`);
      logger.debug('DB', `Carried ${col.name} over the ${sourceTable} rebuild (#3849)`);
    }
    // Copy only columns the source actually has. Known CREATE columns that
    // the live table never grew (e.g. v8 hierarchical fields) stay at their
    // new-table defaults instead of failing the SELECT.
    return liveColumns.map(col => col.name);
  }

  private removeSessionSummariesUniqueConstraint(): void {
    const summariesIndexes = this.db.query('PRAGMA index_list(session_summaries)').all() as IndexInfo[];
    // Only table-level UNIQUE constraints (PRAGMA origin 'u' — the v7 target,
    // `memory_session_id TEXT UNIQUE`) require the rebuild; they cannot be
    // dropped any other way. Explicitly created unique indexes (origin 'c',
    // e.g. v41's ux_session_summaries_origin) were never this migration's
    // concern — matching them here would retrigger the rebuild on every boot
    // and silently drop every post-v7 column.
    const hasUniqueConstraint = summariesIndexes.some(idx => idx.unique === 1 && idx.origin === 'u');

    if (!hasUniqueConstraint) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(7, new Date().toISOString());
      return;
    }

    logger.debug('DB', 'Removing UNIQUE constraint from session_summaries.memory_session_id');

    this.db.run('BEGIN TRANSACTION');

    // The copy below runs with foreign_keys = ON; repair orphaned parents
    // first or a single orphan aborts the migration chain (#3378).
    this.repairOrphanedSessionParents('session_summaries');

    // The DDL below is the v7 column set. Fresh installs stamp every
    // migration at once, so a database whose base schema already carried a
    // later column (v11's discovery_tokens) next to the v7 UNIQUE constraint
    // lost that column here, and its ADD COLUMN migration never re-ran:
    // every summary write failed with "no column named discovery_tokens"
    // from then on (#3890). Carry the live table's extra columns over,
    // type and default included, so no later column is dropped again.
    const v7Columns = [
      'id', 'memory_session_id', 'project', 'request', 'investigated', 'learned',
      'completed', 'next_steps', 'files_read', 'files_edited', 'notes',
      'prompt_number', 'created_at', 'created_at_epoch',
    ];
    const liveColumns = this.db.query('PRAGMA table_info(session_summaries)').all() as TableColumnInfo[];
    const extraColumns = liveColumns.filter(col => !v7Columns.includes(col.name));

    this.db.run('DROP TABLE IF EXISTS session_summaries_new');

    this.db.run(`
      CREATE TABLE session_summaries_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        request TEXT,
        investigated TEXT,
        learned TEXT,
        completed TEXT,
        next_steps TEXT,
        files_read TEXT,
        files_edited TEXT,
        notes TEXT,
        prompt_number INTEGER,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `);

    for (const col of extraColumns) {
      const type = col.type ? ` ${col.type}` : '';
      const dflt = col.dflt_value === null || col.dflt_value === undefined ? '' : ` DEFAULT ${col.dflt_value}`;
      this.db.run(`ALTER TABLE session_summaries_new ADD COLUMN "${col.name}"${type}${dflt}`);
      logger.debug('DB', `Carried ${col.name} over the session_summaries UNIQUE-constraint rebuild (#3890)`);
    }

    const copyColumns = [...v7Columns, ...extraColumns.map(col => col.name)]
      .map(name => `"${name}"`)
      .join(', ');
    this.db.run(`
      INSERT INTO session_summaries_new (${copyColumns})
      SELECT ${copyColumns}
      FROM session_summaries
    `);

    this.db.run('DROP TABLE session_summaries');

    this.db.run('ALTER TABLE session_summaries_new RENAME TO session_summaries');

    this.db.run(`
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `);

    // DROP TABLE above dropped the summaries FTS sync triggers with the table;
    // recreate them when the index survived the rebuild, or writes would stop
    // reaching it from here on (#3609).
    this.recreateFtsTriggersIfIndexed('session_summaries');

    this.db.run('COMMIT');

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(7, new Date().toISOString());

    logger.debug('DB', 'Successfully removed UNIQUE constraint from session_summaries.memory_session_id');
  }

  private addObservationHierarchicalFields(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(8) as SchemaVersion | undefined;
    if (applied) return;

    const tableInfo = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    const hasTitle = tableInfo.some(col => col.name === 'title');

    if (hasTitle) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(8, new Date().toISOString());
      return;
    }

    logger.debug('DB', 'Adding hierarchical fields to observations table');

    this.db.run(`
      ALTER TABLE observations ADD COLUMN title TEXT;
      ALTER TABLE observations ADD COLUMN subtitle TEXT;
      ALTER TABLE observations ADD COLUMN facts TEXT;
      ALTER TABLE observations ADD COLUMN narrative TEXT;
      ALTER TABLE observations ADD COLUMN concepts TEXT;
      ALTER TABLE observations ADD COLUMN files_read TEXT;
      ALTER TABLE observations ADD COLUMN files_modified TEXT;
    `);

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(8, new Date().toISOString());

    logger.debug('DB', 'Successfully added hierarchical fields to observations table');
  }

  private makeObservationsTextNullable(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(9) as SchemaVersion | undefined;
    if (applied) return;

    const tableInfo = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    const textColumn = tableInfo.find(col => col.name === 'text');

    if (!textColumn || textColumn.notnull === 0) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(9, new Date().toISOString());
      return;
    }

    logger.debug('DB', 'Making observations.text nullable');

    this.db.run('BEGIN TRANSACTION');

    // The copy below runs with foreign_keys = ON; repair orphaned parents
    // first or a single orphan aborts the migration chain (#3378).
    this.repairOrphanedSessionParents('observations');

    this.db.run('DROP TABLE IF EXISTS observations_new');

    this.db.run(`
      CREATE TABLE observations_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        text TEXT,
        type TEXT NOT NULL,
        title TEXT,
        subtitle TEXT,
        facts TEXT,
        narrative TEXT,
        concepts TEXT,
        files_read TEXT,
        files_modified TEXT,
        prompt_number INTEGER,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `);

    this.db.run(`
      INSERT INTO observations_new
      SELECT id, memory_session_id, project, text, type, title, subtitle, facts,
             narrative, concepts, files_read, files_modified, prompt_number,
             created_at, created_at_epoch
      FROM observations
    `);

    this.db.run('DROP TABLE observations');

    this.db.run('ALTER TABLE observations_new RENAME TO observations');

    this.db.run(`
      CREATE INDEX idx_observations_sdk_session ON observations(memory_session_id);
      CREATE INDEX idx_observations_project ON observations(project);
      CREATE INDEX idx_observations_type ON observations(type);
      CREATE INDEX idx_observations_created ON observations(created_at_epoch DESC);
    `);

    // Same as the v7 rebuild: DROP TABLE removed the observations FTS sync
    // triggers, so recreate them when the index survived (#3609).
    this.recreateFtsTriggersIfIndexed('observations');

    this.db.run('COMMIT');

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(9, new Date().toISOString());

    logger.debug('DB', 'Successfully made observations.text nullable');
  }

  /**
   * DROP TABLE removes every trigger attached to the table, so a rebuild that
   * keeps its FTS5 index (external content: the index tables survive the base
   * table rebuild untouched) would otherwise leave every later write unindexed
   * with no error — MATCH searches silently miss them forever (#3609). Re-run
   * the sync-trigger SQL whenever the index is still present; the SQL is
   * CREATE TRIGGER IF NOT EXISTS, so this is idempotent. The index is rebuilt
   * from the content table first (same convergence as
   * SessionSearch.ensureFTSTables): a database can arrive at a rebuild with
   * rows that an earlier triggerless window never indexed, and once the
   * triggers re-attach, the _ad/_au FTS 'delete' commands for those rowids
   * fail every UPDATE/DELETE with "database disk image is malformed".
   */
  private recreateFtsTriggersIfIndexed(table: 'observations' | 'session_summaries'): void {
    const ftsTable = `${table}_fts`;
    const hasFTS = (this.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
      .all(ftsTable) as { name: string }[]).length > 0;
    if (!hasFTS) return;
    this.db.run(`INSERT INTO ${ftsTable}(${ftsTable}) VALUES('rebuild')`);
    this.db.run(table === 'observations' ? OBSERVATIONS_FTS_TRIGGERS_SQL : SESSION_SUMMARIES_FTS_TRIGGERS_SQL);
  }

  private createUserPromptsTable(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(10) as SchemaVersion | undefined;
    if (applied) return;

    const tableInfo = this.db.query('PRAGMA table_info(user_prompts)').all() as TableColumnInfo[];
    if (tableInfo.length > 0) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(10, new Date().toISOString());
      return;
    }

    logger.debug('DB', 'Creating user_prompts table');

    // No FTS index: prompts are searched by substring (searchUserPrompts), so an index would
    // only be written, never read (see dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers).
    this.db.run('BEGIN TRANSACTION');
    this.db.run(`
      CREATE TABLE user_prompts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER,
        content_session_id TEXT NOT NULL,
        prompt_number INTEGER NOT NULL,
        prompt_text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_user_prompts_session ON user_prompts(session_db_id);
      CREATE INDEX idx_user_prompts_claude_session ON user_prompts(content_session_id);
      CREATE INDEX idx_user_prompts_created ON user_prompts(created_at_epoch DESC);
      CREATE INDEX idx_user_prompts_prompt_number ON user_prompts(prompt_number);
      CREATE INDEX idx_user_prompts_lookup ON user_prompts(session_db_id, prompt_number);
      CREATE INDEX idx_user_prompts_content_lookup ON user_prompts(content_session_id, prompt_number);
    `);
    this.db.run('COMMIT');

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(10, new Date().toISOString());

    logger.debug('DB', 'Successfully created user_prompts table');
  }

  private ensureDiscoveryTokensColumn(): void {
    // Not gated on the schema_versions row: a table rebuild that ran after
    // version 11 was stamped could have dropped the column again (#3890),
    // and the PRAGMA presence checks below are idempotent anyway.
    const observationsInfo = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    const obsHasDiscoveryTokens = observationsInfo.some(col => col.name === 'discovery_tokens');

    if (!obsHasDiscoveryTokens) {
      this.db.run('ALTER TABLE observations ADD COLUMN discovery_tokens INTEGER DEFAULT 0');
      logger.debug('DB', 'Added discovery_tokens column to observations table');
    }

    const summariesInfo = this.db.query('PRAGMA table_info(session_summaries)').all() as TableColumnInfo[];
    const sumHasDiscoveryTokens = summariesInfo.some(col => col.name === 'discovery_tokens');

    if (!sumHasDiscoveryTokens) {
      this.db.run('ALTER TABLE session_summaries ADD COLUMN discovery_tokens INTEGER DEFAULT 0');
      logger.debug('DB', 'Added discovery_tokens column to session_summaries table');
    }

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(11, new Date().toISOString());
  }

  private createPendingMessagesTable(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(16) as SchemaVersion | undefined;
    if (applied) return;

    const tables = this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'").all() as TableNameRow[];
    if (tables.length > 0) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(16, new Date().toISOString());
      return;
    }

    logger.debug('DB', 'Creating pending_messages table');

    this.db.run(`
      CREATE TABLE pending_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER NOT NULL,
        content_session_id TEXT NOT NULL,
        message_type TEXT NOT NULL CHECK(message_type IN ('observation', 'summarize')),
        tool_name TEXT,
        tool_input TEXT,
        tool_response TEXT,
        cwd TEXT,
        last_user_message TEXT,
        last_assistant_message TEXT,
        prompt_number INTEGER,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing')),
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY (session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      )
    `);

    this.db.run('CREATE INDEX IF NOT EXISTS idx_pending_messages_session ON pending_messages(session_db_id)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_pending_messages_status ON pending_messages(status)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_pending_messages_claude_session ON pending_messages(content_session_id)');

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(16, new Date().toISOString());

    logger.debug('DB', 'pending_messages table created successfully');
  }

  private renameSessionIdColumns(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(17) as SchemaVersion | undefined;
    if (applied) return;

    logger.debug('DB', 'Checking session ID columns for semantic clarity rename');

    let renamesPerformed = 0;

    const safeRenameColumn = (table: string, oldCol: string, newCol: string): boolean => {
      const tableInfo = this.db.query(`PRAGMA table_info(${table})`).all() as TableColumnInfo[];
      const hasOldCol = tableInfo.some(col => col.name === oldCol);
      const hasNewCol = tableInfo.some(col => col.name === newCol);

      if (hasNewCol) {
        return false;
      }

      if (hasOldCol) {
        this.db.run(`ALTER TABLE ${table} RENAME COLUMN ${oldCol} TO ${newCol}`);
        logger.debug('DB', `Renamed ${table}.${oldCol} to ${newCol}`);
        return true;
      }

      logger.warn('DB', `Column ${oldCol} not found in ${table}, skipping rename`);
      return false;
    };

    if (safeRenameColumn('sdk_sessions', 'claude_session_id', 'content_session_id')) renamesPerformed++;
    if (safeRenameColumn('sdk_sessions', 'sdk_session_id', 'memory_session_id')) renamesPerformed++;

    if (safeRenameColumn('pending_messages', 'claude_session_id', 'content_session_id')) renamesPerformed++;

    if (safeRenameColumn('observations', 'sdk_session_id', 'memory_session_id')) renamesPerformed++;

    if (safeRenameColumn('session_summaries', 'sdk_session_id', 'memory_session_id')) renamesPerformed++;

    if (safeRenameColumn('user_prompts', 'claude_session_id', 'content_session_id')) renamesPerformed++;

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(17, new Date().toISOString());

    if (renamesPerformed > 0) {
      logger.debug('DB', `Successfully renamed ${renamesPerformed} session ID columns`);
    } else {
      logger.debug('DB', 'No session ID column renames needed (already up to date)');
    }
  }

  private addFailedAtEpochColumn(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(20) as SchemaVersion | undefined;
    if (applied) return;

    const tableInfo = this.db.query('PRAGMA table_info(pending_messages)').all() as TableColumnInfo[];
    const hasColumn = tableInfo.some(col => col.name === 'failed_at_epoch');

    if (!hasColumn) {
      this.db.run('ALTER TABLE pending_messages ADD COLUMN failed_at_epoch INTEGER');
      logger.debug('DB', 'Added failed_at_epoch column to pending_messages table');
    }

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(20, new Date().toISOString());
  }

  private addOnUpdateCascadeToForeignKeys(): void {
    // Introspection, not the version row: v7 (and v9) can rebuild these
    // tables after v21 is already stamped and silently drop ON UPDATE
    // CASCADE. The live FK clause is the only reliable guard (#3849).
    const observationsNeedsCascade = !this.hasMemorySessionIdOnUpdateCascade('observations');
    const summariesNeedsCascade = !this.hasMemorySessionIdOnUpdateCascade('session_summaries');

    if (!observationsNeedsCascade && !summariesNeedsCascade) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(21, new Date().toISOString());
      return;
    }

    logger.debug('DB', 'Adding ON UPDATE CASCADE to FK constraints on observations and session_summaries');

    this.db.run('PRAGMA foreign_keys = OFF');
    this.db.run('BEGIN TRANSACTION');

    const observationsKnownColumns = [
      'id', 'memory_session_id', 'project', 'text', 'type', 'title', 'subtitle',
      'facts', 'narrative', 'concepts', 'files_read', 'files_modified',
      'prompt_number', 'discovery_tokens', 'created_at', 'created_at_epoch',
    ];
    const observationsNewSQL = `
      CREATE TABLE observations_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        text TEXT,
        type TEXT NOT NULL,
        title TEXT,
        subtitle TEXT,
        facts TEXT,
        narrative TEXT,
        concepts TEXT,
        files_read TEXT,
        files_modified TEXT,
        prompt_number INTEGER,
        discovery_tokens INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `;
    const observationsIndexesSQL = `
      CREATE INDEX idx_observations_sdk_session ON observations(memory_session_id);
      CREATE INDEX idx_observations_project ON observations(project);
      CREATE INDEX idx_observations_type ON observations(type);
      CREATE INDEX idx_observations_created ON observations(created_at_epoch DESC);
    `;
    const summariesKnownColumns = [
      'id', 'memory_session_id', 'project', 'request', 'investigated', 'learned',
      'completed', 'next_steps', 'files_read', 'files_edited', 'notes',
      'prompt_number', 'discovery_tokens', 'created_at', 'created_at_epoch',
    ];
    const summariesNewSQL = `
      CREATE TABLE session_summaries_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memory_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        request TEXT,
        investigated TEXT,
        learned TEXT,
        completed TEXT,
        next_steps TEXT,
        files_read TEXT,
        files_edited TEXT,
        notes TEXT,
        prompt_number INTEGER,
        discovery_tokens INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY(memory_session_id) REFERENCES sdk_sessions(memory_session_id) ON DELETE CASCADE ON UPDATE CASCADE
      )
    `;
    const summariesIndexesSQL = `
      CREATE INDEX idx_session_summaries_sdk_session ON session_summaries(memory_session_id);
      CREATE INDEX idx_session_summaries_project ON session_summaries(project);
      CREATE INDEX idx_session_summaries_created ON session_summaries(created_at_epoch DESC);
    `;

    try {
      if (observationsNeedsCascade) {
        this.db.run('DROP TRIGGER IF EXISTS observations_ai');
        this.db.run('DROP TRIGGER IF EXISTS observations_ad');
        this.db.run('DROP TRIGGER IF EXISTS observations_au');
        this.db.run('DROP TABLE IF EXISTS observations_new');
        this.recreateObservationsWithCascade(observationsNewSQL, observationsKnownColumns, observationsIndexesSQL);
      }
      if (summariesNeedsCascade) {
        this.db.run('DROP TRIGGER IF EXISTS session_summaries_ai');
        this.db.run('DROP TRIGGER IF EXISTS session_summaries_ad');
        this.db.run('DROP TRIGGER IF EXISTS session_summaries_au');
        this.db.run('DROP TABLE IF EXISTS session_summaries_new');
        this.recreateSessionSummariesWithCascade(summariesNewSQL, summariesKnownColumns, summariesIndexesSQL);
      }

      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(21, new Date().toISOString());
      this.db.run('COMMIT');
      this.db.run('PRAGMA foreign_keys = ON');
      logger.debug('DB', 'Successfully added ON UPDATE CASCADE to FK constraints');
    } catch (error) {
      this.db.run('ROLLBACK');
      this.db.run('PRAGMA foreign_keys = ON');
      if (error instanceof Error) {
        throw error;
      }
      throw new Error(String(error));
    }
  }

  private recreateObservationsWithCascade(
    createSQL: string,
    knownColumns: string[],
    indexesSQL: string
  ): void {
    this.db.run(createSQL);
    const copyColumns = this.carryLiveColumnsOntoNewTable('observations', 'observations_new', knownColumns);
    const quoted = copyColumns.map(name => `"${name}"`).join(', ');
    this.db.run(`INSERT INTO observations_new (${quoted}) SELECT ${quoted} FROM observations`);
    this.db.run('DROP TABLE observations');
    this.db.run('ALTER TABLE observations_new RENAME TO observations');
    this.db.run(indexesSQL);
    this.recreateFtsTriggersIfIndexed('observations');
  }

  private recreateSessionSummariesWithCascade(
    createSQL: string,
    knownColumns: string[],
    indexesSQL: string
  ): void {
    this.db.run(createSQL);
    const copyColumns = this.carryLiveColumnsOntoNewTable('session_summaries', 'session_summaries_new', knownColumns);
    const quoted = copyColumns.map(name => `"${name}"`).join(', ');
    this.db.run(`INSERT INTO session_summaries_new (${quoted}) SELECT ${quoted} FROM session_summaries`);
    this.db.run('DROP TABLE session_summaries');
    this.db.run('ALTER TABLE session_summaries_new RENAME TO session_summaries');
    this.db.run(indexesSQL);
    this.recreateFtsTriggersIfIndexed('session_summaries');
  }

  private addObservationContentHashColumn(): void {
    const tableInfo = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    const hasColumn = tableInfo.some(col => col.name === 'content_hash');

    if (hasColumn) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(22, new Date().toISOString());
      return;
    }

    this.db.run('ALTER TABLE observations ADD COLUMN content_hash TEXT');
    this.db.run("UPDATE observations SET content_hash = substr(hex(randomblob(8)), 1, 16) WHERE content_hash IS NULL");
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observations_content_hash ON observations(content_hash, created_at_epoch)');
    logger.debug('DB', 'Added content_hash column to observations table with backfill and index');

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(22, new Date().toISOString());
  }

  private addSessionCustomTitleColumn(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(23) as SchemaVersion | undefined;
    const tableInfo = this.db.query('PRAGMA table_info(sdk_sessions)').all() as TableColumnInfo[];
    const hasColumn = tableInfo.some(col => col.name === 'custom_title');

    if (applied && hasColumn) return;

    if (!hasColumn) {
      this.db.run('ALTER TABLE sdk_sessions ADD COLUMN custom_title TEXT');
      logger.debug('DB', 'Added custom_title column to sdk_sessions table');
    }

    if (!applied) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(23, new Date().toISOString());
    }
  }

  private addSessionPlatformSourceColumn(): void {
    const tableInfo = this.db.query('PRAGMA table_info(sdk_sessions)').all() as TableColumnInfo[];
    const hasColumn = tableInfo.some(col => col.name === 'platform_source');
    const indexInfo = this.db.query('PRAGMA index_list(sdk_sessions)').all() as IndexInfo[];
    const hasIndex = indexInfo.some(index => index.name === 'idx_sdk_sessions_platform_source');
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(24) as SchemaVersion | undefined;

    if (applied && hasColumn && hasIndex) return;

    if (!hasColumn) {
      this.db.run(`ALTER TABLE sdk_sessions ADD COLUMN platform_source TEXT NOT NULL DEFAULT '${DEFAULT_PLATFORM_SOURCE}'`);
      logger.debug('DB', 'Added platform_source column to sdk_sessions table');
    }

    this.db.run(`
      UPDATE sdk_sessions
      SET platform_source = '${DEFAULT_PLATFORM_SOURCE}'
      WHERE platform_source IS NULL OR platform_source = ''
    `);

    if (!hasIndex) {
      this.db.run('CREATE INDEX IF NOT EXISTS idx_sdk_sessions_platform_source ON sdk_sessions(platform_source)');
    }

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(24, new Date().toISOString());
  }

  private addObservationModelColumns(): void {
    const columns = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    const hasGeneratedByModel = columns.some(col => col.name === 'generated_by_model');
    const hasRelevanceCount = columns.some(col => col.name === 'relevance_count');

    if (hasGeneratedByModel && hasRelevanceCount) return;

    if (!hasGeneratedByModel) {
      this.db.run('ALTER TABLE observations ADD COLUMN generated_by_model TEXT');
    }
    if (!hasRelevanceCount) {
      this.db.run('ALTER TABLE observations ADD COLUMN relevance_count INTEGER DEFAULT 0');
    }

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(26, new Date().toISOString());
  }

  // Identity of the OBSERVED IDE session (the model the user ran and its
  // billing posture), reported by the Stop hook. Distinct from
  // observations.generated_by_model, which is the observer model.
  private ensureSDKSessionsObservedColumns(): void {
    const columns = this.db.query('PRAGMA table_info(sdk_sessions)').all() as TableColumnInfo[];
    const hasObservedModel = columns.some(col => col.name === 'observed_model');
    const hasObservedBilling = columns.some(col => col.name === 'observed_billing');

    if (hasObservedModel && hasObservedBilling) return;

    if (!hasObservedModel) {
      this.db.run('ALTER TABLE sdk_sessions ADD COLUMN observed_model TEXT');
    }
    if (!hasObservedBilling) {
      this.db.run('ALTER TABLE sdk_sessions ADD COLUMN observed_billing TEXT');
    }

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(50, new Date().toISOString());
  }

  // v51 — durable `tool_uses` backup index for raw tool I/O.
  //
  // `pending_messages` stays exactly what it is (the generation queue, drained
  // and deleted); this table is the side index that survives it, so mem-search
  // can disclose a tool body by reference and Receipt can COUNT usages without
  // re-parsing transcripts. Not gated on the version row alone: the DDL is
  // idempotent, so a DB that was created fresh (table already present) and one
  // migrating up both converge, and a fixture that deliberately drops the row
  // re-runs harmlessly.
  private ensureToolUsesTable(): void {
    createToolUsesSchema(this.db);
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(51, new Date().toISOString());
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(75, new Date().toISOString());
  }

  // v61 — the agent's to-do lists and working state (./work-state.ts). Idempotent
  // DDL like v51, so fresh and migrating databases converge.
  /** The deliverables bucket's records (deliverables.ts): CREATE IF NOT EXISTS, no version row, so an older worker sharing the database is unaffected. */
  private ensureDeliverablesTable(): void {
    createDeliverablesSchema(this.db);
  }

  recordDeliverable(input: RecordDeliverableInput): { id: number; inserted: boolean } {
    return recordDeliverableRow(this.db, input);
  }

  getDeliverable(id: number): DeliverableRow | null {
    return getDeliverableRow(this.db, id);
  }

  private ensureWorkStateTable(): void {
    createWorkStateSchema(this.db);
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(61, new Date().toISOString());
    // Both work-state sync steps are introspection-guarded, so a database that
    // already ran v65 still gets them; v65 itself is the run-once gate of
    // refreshUnicodeTitleNormKeys, which these rows must never claim.
    // v66 — cloud sync columns on the same table (work-state.ts ensureWorkStateSyncColumns).
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(66, new Date().toISOString());
    // v67 — the sync ledgers admit the work_state kind (widenSyncKindCheck).
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(67, new Date().toISOString());
  }

  // v63 — SessionStart reads the newest N rows per project key. Ordered
  // (key COLLATE NOCASE, created_at_epoch DESC) indexes let each key's scan stop
  // after N rows; the single-column v55 indexes made SQLite fetch every row of
  // the project and sort them (~21k rows / 63 MB per SessionStart on a large db).
  private ensureProjectRecencyIndexes(): void {
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observations_project_nocase_recent ON observations(project COLLATE NOCASE, created_at_epoch DESC)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_recent ON observations(merged_into_project COLLATE NOCASE, created_at_epoch DESC)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase_recent ON session_summaries(project COLLATE NOCASE, created_at_epoch DESC)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_recent ON session_summaries(merged_into_project COLLATE NOCASE, created_at_epoch DESC)');
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(63, new Date().toISOString());
  }

  private ensureViewerDateIndexes(): void {
    // Use the same expression as SessionSearch so SQLite can seek and page mixed-unit dates in order.
    const epoch = asMs('created_at_epoch');
    for (const table of ['observations', 'session_summaries', 'user_prompts']) {
      this.db.run(`CREATE INDEX IF NOT EXISTS idx_${table}_created_ms ON ${table}(${epoch} DESC, id DESC)`);
    }
  }

  // A project-filtered viewer catalog needs only its next page. Include both
  // ordering keys so SQLite can stop in index order instead of sorting every
  // session in the project, including sessions tied at the same millisecond.
  private ensureSessionCatalogRecencyIndex(): void {
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase_recent
      ON sdk_sessions(project COLLATE NOCASE, started_at_epoch DESC, id DESC)`);
  }

  // v64 — projectReadKeys (context cache, every SessionStart render) reads
  // `project` for rows whose merged_into_project matches. With only the
  // single-column v55 index SQLite loaded every merged row from the table to
  // read one column (~9k rows / 7.5k pages per call on a large db); these
  // covering indexes answer it from the index alone.
  private ensureMergedIntoProjectCoveringIndexes(): void {
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase_project ON observations(merged_into_project COLLATE NOCASE, project)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase_project ON session_summaries(merged_into_project COLLATE NOCASE, project)');
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(64, new Date().toISOString());
  }

  // v62 — exactly-once hand-off marker for hook spool entries (HookSpool.drain):
  // written the moment ingest irrevocably accepts an entry, cleared once its file is gone.
  private ensureHookSpoolConsumedTable(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS hook_spool_consumed (
        entry_key TEXT PRIMARY KEY,
        consumed_at_epoch_ms INTEGER NOT NULL
      )
    `);
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(62, new Date().toISOString());
  }

  // v73: terminal capture and explicit deletion must both survive transcript replay.
  private ensureCommittedToolUsesTable(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS committed_observation_tool_uses (
        platform_source TEXT NOT NULL,
        content_session_id TEXT NOT NULL,
        tool_use_id TEXT NOT NULL,
        committed_at_epoch_ms INTEGER NOT NULL,
        PRIMARY KEY (platform_source, content_session_id, tool_use_id)
      )
    `);
    this.db.run(`
      CREATE TABLE IF NOT EXISTS deleted_content_sessions (
        platform_source TEXT NOT NULL,
        content_session_id TEXT NOT NULL,
        deleted_at_epoch_ms INTEGER NOT NULL,
        PRIMARY KEY (platform_source, content_session_id)
      )
    `);
    // Memory IDs are globally unique in sdk_sessions and sync row payloads can
    // arrive with only this identity, without the original content session ID.
    this.db.run(`
      CREATE TABLE IF NOT EXISTS deleted_memory_sessions (
        memory_session_id TEXT PRIMARY KEY,
        deleted_at_epoch_ms INTEGER NOT NULL
      )
    `);
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(73, new Date().toISOString());
  }

  // v74: a deleted session's tombstone is a cutoff, not a permanent block.
  // Content from before the deletion stays out; new work in the same
  // conversation (a resumed Claude Code session) recreates the session.
  // Replaces v73's triggers, which blocked the content session id forever.
  private ensureDeletedSessionCutoffTriggers(): void {
    this.db.transaction(() => {
      for (const v73Trigger of [
        'prevent_deleted_sdk_session_insert',
        'prevent_deleted_sdk_session_update',
        'prevent_deleted_tool_use_insert',
        'prevent_deleted_tool_use_update',
      ]) {
        this.db.run(`DROP TRIGGER IF EXISTS ${v73Trigger}`);
      }
      // The trigger closes the race between the caller's preflight and INSERT on
      // another SQLite connection. createSDKSession stamps started_at_epoch
      // before its preflight, so a row whose preflight ran before a DELETE that
      // committed in between is never newer than that deletion.
      this.db.run(`
        CREATE TRIGGER IF NOT EXISTS block_pre_deletion_sdk_session_insert
        BEFORE INSERT ON sdk_sessions
        WHEN EXISTS (
          SELECT 1 FROM deleted_content_sessions
          WHERE platform_source = NEW.platform_source
            AND content_session_id = NEW.content_session_id
            AND NEW.started_at_epoch <= deleted_at_epoch_ms
        ) OR EXISTS (
          SELECT 1 FROM deleted_memory_sessions
          WHERE memory_session_id = NEW.memory_session_id
        )
        BEGIN SELECT RAISE(ABORT, 'session_deleted'); END
      `);
      // No row may take a deleted memory identity, and no other row may be
      // re-keyed into a deleted content identity. A recreated row keeps its
      // own identity and may still record its new memory session id.
      this.db.run(`
        CREATE TRIGGER IF NOT EXISTS block_deleted_sdk_session_rekey
        BEFORE UPDATE OF memory_session_id, content_session_id, platform_source ON sdk_sessions
        WHEN EXISTS (
          SELECT 1 FROM deleted_memory_sessions
          WHERE memory_session_id = NEW.memory_session_id
        ) OR (
          (NEW.content_session_id IS NOT OLD.content_session_id OR NEW.platform_source IS NOT OLD.platform_source)
          AND EXISTS (
            SELECT 1 FROM deleted_content_sessions
            WHERE platform_source = NEW.platform_source
              AND content_session_id = NEW.content_session_id
          )
        )
        BEGIN SELECT RAISE(ABORT, 'session_deleted'); END
      `);
      // Media conversion can yield after session resolution. Guard the raw side
      // index at the write boundary as well as at ingest so another connection's
      // completed DELETE cannot be undone between a preflight and this INSERT.
      // Only a session row recreated after the deletion (ids are AUTOINCREMENT,
      // so the deleted row's id never comes back) may hold raw tool data again.
      for (const [name, event] of [
        ['block_pre_deletion_tool_use_insert', 'INSERT'],
        ['block_pre_deletion_tool_use_update', 'UPDATE'],
      ]) {
        this.db.run(`
          CREATE TRIGGER IF NOT EXISTS ${name}
          BEFORE ${event} ON tool_uses
          WHEN EXISTS (
            SELECT 1 FROM deleted_content_sessions
            WHERE platform_source = NEW.platform_source
              AND content_session_id = NEW.content_session_id
          ) AND NOT EXISTS (
            SELECT 1 FROM sdk_sessions
            WHERE id = NEW.session_db_id
              AND platform_source = NEW.platform_source
              AND content_session_id = NEW.content_session_id
          )
          BEGIN SELECT RAISE(ABORT, 'session_deleted'); END
        `);
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(74, new Date().toISOString());
    })();
  }

  hasCommittedToolUse(platformSource: string, contentSessionId: string, toolUseId: string): boolean {
    if (!contentSessionId || !toolUseId) return false;
    return this.db.prepare(`
      SELECT 1 FROM committed_observation_tool_uses
      WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ?
    `).get(normalizePlatformSource(platformSource), contentSessionId, toolUseId) != null;
  }

  markSessionDeleted(platformSource: string, contentSessionId: string, memorySessionId?: string | null): void {
    // A conversation can be deleted, resumed and deleted again: the cutoff
    // moves to the newest deletion, so work between the two stays out too.
    const deletedAtEpochMs = Date.now();
    this.db.prepare(`
      INSERT INTO deleted_content_sessions
        (platform_source, content_session_id, deleted_at_epoch_ms)
      VALUES (?, ?, ?)
      ON CONFLICT(platform_source, content_session_id)
      DO UPDATE SET deleted_at_epoch_ms = MAX(deleted_at_epoch_ms, excluded.deleted_at_epoch_ms)
    `).run(normalizePlatformSource(platformSource), contentSessionId, deletedAtEpochMs);
    if (memorySessionId) {
      this.db.prepare(`
        INSERT OR IGNORE INTO deleted_memory_sessions
          (memory_session_id, deleted_at_epoch_ms)
        VALUES (?, ?)
      `).run(memorySessionId, deletedAtEpochMs);
    }
  }

  isSessionDeleted(platformSource: string, contentSessionId: string): boolean {
    return this.getSessionDeletedAtEpochMs(platformSource, contentSessionId) !== null;
  }

  /** When the user last deleted this session, or null if they never did. */
  getSessionDeletedAtEpochMs(platformSource: string, contentSessionId: string): number | null {
    const row = this.db.prepare(`
      SELECT deleted_at_epoch_ms FROM deleted_content_sessions
      WHERE platform_source = ? AND content_session_id = ?
    `).get(normalizePlatformSource(platformSource), contentSessionId) as { deleted_at_epoch_ms: number } | null;
    return row?.deleted_at_epoch_ms ?? null;
  }

  /**
   * True when this event belongs to a deleted session and cannot prove it
   * happened after the deletion: content that existed when the user deleted
   * the session must never come back. Only a source time (the hook's clock,
   * a transcript line's timestamp) later than the deletion marks new work in
   * the same conversation. An event without one stays out.
   */
  isBeforeSessionDeletion(
    platformSource: string,
    contentSessionId: string,
    eventOccurredAtEpochMs: number | null | undefined,
  ): boolean {
    const deletedAtEpochMs = this.getSessionDeletedAtEpochMs(platformSource, contentSessionId);
    if (deletedAtEpochMs === null) return false;
    return !(typeof eventOccurredAtEpochMs === 'number'
      && Number.isFinite(eventOccurredAtEpochMs)
      && eventOccurredAtEpochMs > deletedAtEpochMs);
  }

  /**
   * Its own transaction, which nests as a savepoint inside the result
   * transaction: a failure there rolls back the stored result too.
   */
  markCommittedToolUses(input: {
    platformSource: string;
    contentSessionId: string;
    toolUseIds: string[];
  }): void {
    if (!input.contentSessionId) throw new Error('Committed tool uses require a content session');
    const insert = this.cachedStatement(`
      INSERT OR IGNORE INTO committed_observation_tool_uses
      (platform_source, content_session_id, tool_use_id, committed_at_epoch_ms)
      VALUES (?, ?, ?, ?)
    `);
    const platformSource = normalizePlatformSource(input.platformSource);
    const now = Date.now();
    this.db.transaction(() => {
      for (const toolUseId of new Set(input.toolUseIds)) {
        if (!toolUseId) continue;
        insert.run(platformSource, input.contentSessionId, toolUseId, now);
      }
    })();
  }

  isHookSpoolEntryConsumed(entryKey: string): boolean {
    return this.db.prepare('SELECT 1 FROM hook_spool_consumed WHERE entry_key = ?').get(entryKey) != null;
  }

  markHookSpoolEntryConsumed(entryKey: string, consumedAtEpochMs: number): void {
    this.db.prepare(
      'INSERT INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?) ON CONFLICT(entry_key) DO UPDATE SET consumed_at_epoch_ms = excluded.consumed_at_epoch_ms'
    ).run(entryKey, consumedAtEpochMs);
  }

  clearHookSpoolEntryConsumed(entryKey: string): void {
    this.db.prepare('DELETE FROM hook_spool_consumed WHERE entry_key = ?').run(entryKey);
  }

  pruneHookSpoolConsumedMarkersBefore(epochMs: number): void {
    this.db.prepare('DELETE FROM hook_spool_consumed WHERE consumed_at_epoch_ms < ?').run(epochMs);
  }

  // v52 — durable claim ledger for one Telegram session wrap-up per route.
  // The DDL is intentionally idempotent so fresh installs and existing DBs
  // converge even if a fixture has an incomplete schema_versions ledger.
  private ensureTelegramWrapupsTable(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS telegram_wrapups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform_source TEXT NOT NULL,
        content_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        route_key TEXT NOT NULL,
        summary_created_at_epoch INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('claimed', 'sent')),
        claimed_at_epoch INTEGER NOT NULL,
        sent_at_epoch INTEGER,
        UNIQUE(platform_source, content_session_id, project, route_key)
      )
    `);
    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_telegram_wrapups_platform_content ON telegram_wrapups(platform_source, content_session_id)'
    );
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(52, new Date().toISOString());
  }

  /**
   * ACT-R reinforcement history for observations (opt-in ranking, see
   * src/services/reinforcement):
   *   - reinforcement_dates: JSON array of ISO `YYYY-MM-DD` days the
   *     observation was (re-)confirmed, seeded with its creation day
   *   - last_reinforced: the most recent of those days
   * Device-local, like relevance_count. No backfill: a NULL history ranks on
   * its creation time alone. The PRAGMA checks are the guard; the version row
   * is bookkeeping, so a DB that already recorded it still gets the columns.
   */
  private ensureReinforcementColumns(): void {
    const columns = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    if (!columns.some(col => col.name === 'reinforcement_dates')) {
      this.db.run('ALTER TABLE observations ADD COLUMN reinforcement_dates TEXT');
    }
    if (!columns.some(col => col.name === 'last_reinforced')) {
      this.db.run('ALTER TABLE observations ADD COLUMN last_reinforced TEXT');
    }
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(REINFORCEMENT_SCHEMA_VERSION, new Date().toISOString());
  }

  // v54 — stop FTS5 shadow-index bloat at the source (plan-21, #2793).
  //
  // 1. observations_au / session_summaries_au become column-scoped (AFTER UPDATE OF the
  //    indexed columns). Unscoped, every bookkeeping update (sync_rev, merged_into_project,
  //    content_hash, session_db_id, ...) appended a delete marker plus a full re-insert of the
  //    row's text to the index.
  // 2. user_prompts_fts and its three triggers are dropped: prompt search uses LIKE and nothing
  //    reads the index, yet every prompt write grew it (the 12 GB table in #2793).
  //
  // Introspection-driven and idempotent, like v51/v52, so a later table rebuild that recreated
  // an old-style trigger converges again on the next start.
  private dropWriteOnlyUserPromptsFtsAndScopeFtsUpdateTriggers(): void {
    const unscopedUpdateTriggers = (this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'trigger'
        AND name IN ('observations_au', 'session_summaries_au')
        AND sql NOT LIKE '%UPDATE OF%'
    `).all() as { name: string }[]).map(row => row.name);
    const userPromptsFtsObjects = this.db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name IN ('user_prompts_fts', 'user_prompts_ai', 'user_prompts_ad', 'user_prompts_au')
    `).all() as { name: string }[];

    if (unscopedUpdateTriggers.length > 0 || userPromptsFtsObjects.length > 0) {
      this.db.run('BEGIN TRANSACTION');
      try {
        if (unscopedUpdateTriggers.includes('observations_au')) {
          this.db.run('DROP TRIGGER observations_au');
          this.db.run(OBSERVATIONS_FTS_TRIGGERS_SQL);
        }
        if (unscopedUpdateTriggers.includes('session_summaries_au')) {
          this.db.run('DROP TRIGGER session_summaries_au');
          this.db.run(SESSION_SUMMARIES_FTS_TRIGGERS_SQL);
        }
        this.db.run('DROP TRIGGER IF EXISTS user_prompts_ai');
        this.db.run('DROP TRIGGER IF EXISTS user_prompts_ad');
        this.db.run('DROP TRIGGER IF EXISTS user_prompts_au');
        this.db.run('DROP TABLE IF EXISTS user_prompts_fts');
        this.db.run('COMMIT');
      } catch (error) {
        this.db.run('ROLLBACK');
        logger.error('DB', 'Failed to scope FTS update triggers / drop user_prompts_fts, rolled back', {}, error instanceof Error ? error : new Error(String(error)));
        throw error;
      }
      logger.info('DB', 'Scoped FTS update triggers to indexed columns and dropped the write-only user_prompts_fts', {
        rescopedTriggers: unscopedUpdateTriggers,
        droppedUserPromptsFts: userPromptsFtsObjects.length > 0,
      });
    }

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(54, new Date().toISOString());
  }

  private ensureMergedIntoProjectColumns(): void {
    const obsCols = this.db
      .query('PRAGMA table_info(observations)')
      .all() as TableColumnInfo[];
    if (!obsCols.some(c => c.name === 'merged_into_project')) {
      this.db.run('ALTER TABLE observations ADD COLUMN merged_into_project TEXT');
    }
    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_observations_merged_into ON observations(merged_into_project)'
    );

    const sumCols = this.db
      .query('PRAGMA table_info(session_summaries)')
      .all() as TableColumnInfo[];
    if (!sumCols.some(c => c.name === 'merged_into_project')) {
      this.db.run('ALTER TABLE session_summaries ADD COLUMN merged_into_project TEXT');
    }
    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_summaries_merged_into ON session_summaries(merged_into_project)'
    );
  }

  // v60 — re-queue prompts dead-lettered for size before #3537's clamp. A
  // prompt whose canonical body passed CONTENT_BODY_MAX_BYTES was quarantined
  // (synced_at = -1 plus a sync_dead_letter row), and the drain reads
  // synced_at IS NULL only, so it never synced again. The drain now bounds
  // prompt_text (prompt-text-clamp.ts), so those prompts fit: re-null them
  // and drop their size dead-letter rows, once. Native rows only; a prompt
  // quarantined for any other reason keeps its quarantine.
  private requeuePromptsDeadLetteredForSize(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(60);
    if (applied) return;
    const sizeReason = "canonical content: body exceeds % UTF-8 bytes";
    this.db.transaction(() => {
      const requeued = this.db.prepare(`
        UPDATE user_prompts SET synced_at = NULL
        WHERE synced_at = -1 AND origin_device_id IS NULL
          AND CAST(id AS TEXT) IN (
            SELECT origin_local_id FROM sync_dead_letter
            WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
          )
      `).run(sizeReason);
      this.db.prepare(`
        DELETE FROM sync_dead_letter WHERE lane = 'content' AND kind = 'prompt' AND reason LIKE ?
      `).run(sizeReason);
      if (requeued.changes > 0) {
        logger.info('DB', 'Re-queued prompts quarantined for size before the cloud-sync prompt clamp', {
          prompts: requeued.changes,
        });
      }
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(60, new Date().toISOString());
    })();
  }

  // v59 — sdk_sessions.project_key_source: how the session's project key was
  // derived ('path' | 'git-remote' | 'environment'), recorded with its checkout
  // (cwd). Worktree adoption treats a checkout that no longer exists as a
  // deleted worktree only for a folder-derived key: a slug or an environment
  // name is not tied to one folder (gate P1-2). Local-only, like cwd. Runs last,
  // after v33's sdk_sessions rebuild, for the reason given at v53 below.
  private ensureSessionProjectKeySourceColumn(): void {
    const cols = this.db
      .query('PRAGMA table_info(sdk_sessions)')
      .all() as TableColumnInfo[];
    if (!cols.some(c => c.name === 'project_key_source')) {
      this.db.run('ALTER TABLE sdk_sessions ADD COLUMN project_key_source TEXT');
      logger.debug('DB', 'Added project_key_source column to sdk_sessions table');
    }

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(59, new Date().toISOString());
  }

  // v81 — branch-scoped memory (#1246, #2038): the checkout branch and HEAD
  // commit each observation and summary was made on. Reads show a row only
  // when its commit is in the current branch's history; NULL (older rows,
  // non-git folders, rows synced from other devices) stays visible everywhere.
  // Local-only like sdk_sessions.cwd: the sync payloads list their columns
  // explicitly, so neither column leaves this device. Runs late in the
  // constructor so no fixed-column table rebuild can drop it.
  private ensureBranchScopeColumns(): void {
    for (const table of ['observations', 'session_summaries'] as const) {
      const cols = this.db.query(`PRAGMA table_info(${table})`).all() as TableColumnInfo[];
      if (!cols.some(c => c.name === 'branch')) {
        this.db.run(`ALTER TABLE ${table} ADD COLUMN branch TEXT`);
      }
      if (!cols.some(c => c.name === 'commit_sha')) {
        this.db.run(`ALTER TABLE ${table} ADD COLUMN commit_sha TEXT`);
      }
    }
    // Reads list the distinct commits per project; partial so unstamped rows cost nothing.
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observations_project_commit ON observations(project, commit_sha) WHERE commit_sha IS NOT NULL');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_session_summaries_project_commit ON session_summaries(project, commit_sha) WHERE commit_sha IS NOT NULL');

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(81, new Date().toISOString());
  }

  // Which local rows a sync account switch keeps from the new account.
  // owner_user_id names the account an unsent row belongs to; NULL is a row no
  // account may send. held = 1 while that row waits for its account to return.
  // Additive, so like search_vectors it does not bump schema_versions: a
  // rollback to an older worker must still open the database.
  private ensureSyncAccountExclusionsTable(): void {
    this.db.run(SYNC_ACCOUNT_EXCLUSIONS_DDL);
    const cols = this.db.query('PRAGMA table_info(sync_account_exclusions)').all() as TableColumnInfo[];
    if (!cols.some(c => c.name === 'owner_user_id')) {
      this.db.run('ALTER TABLE sync_account_exclusions ADD COLUMN owner_user_id TEXT');
    }
    if (!cols.some(c => c.name === 'held')) {
      this.db.run('ALTER TABLE sync_account_exclusions ADD COLUMN held INTEGER NOT NULL DEFAULT 0');
    }
  }

  // v53 — sdk_sessions.cwd. Worktree adoption discovers repos from this;
  // sdk_sessions is local-only, so no sync-lane plumbing (#2864).
  //
  // Runs LAST in the constructor, after every migration that rebuilds
  // sdk_sessions from a fixed column list (v33's composite-identity rebuild):
  // added any earlier, a pre-v33 database would lose the column in that
  // rebuild and every ingest would then fail on setSessionCwd.
  private ensureSessionCwdColumn(): void {
    const cols = this.db
      .query('PRAGMA table_info(sdk_sessions)')
      .all() as TableColumnInfo[];
    if (!cols.some(c => c.name === 'cwd')) {
      this.db.run('ALTER TABLE sdk_sessions ADD COLUMN cwd TEXT');
      logger.debug('DB', 'Added cwd column to sdk_sessions table (#2864)');
    }
    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_sdk_sessions_cwd ON sdk_sessions(cwd)'
    );

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(53, new Date().toISOString());
  }

  // v55 — #3531: retrieval compares `project`/`merged_into_project` with COLLATE
  // NOCASE, so checkouts whose directory names differ only in case read one
  // bucket. Stored keys are NOT rewritten (no re-key, nothing to remap for
  // cloud sync). The BINARY indexes cannot serve a NOCASE predicate, so these
  // keep the hot read paths on an index seek. Runs last: v33 rebuilds
  // sdk_sessions and would drop an index created on the old table.
  private ensureProjectNocaseIndexes(): void {
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observations_project_nocase ON observations(project COLLATE NOCASE)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observations_merged_into_nocase ON observations(merged_into_project COLLATE NOCASE)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_summaries_project_nocase ON session_summaries(project COLLATE NOCASE)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_summaries_merged_into_nocase ON session_summaries(merged_into_project COLLATE NOCASE)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_sdk_sessions_project_nocase ON sdk_sessions(project COLLATE NOCASE)');
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(55, new Date().toISOString());
  }

  // v58 — advisor_calls: a durable, verbatim record of every `advisor` tool
  // call. The advisor is a server-side tool (server_tool_use in the
  // transcript): it never fires PostToolUse and never enters the observation
  // pipeline, so rows come from the Stop hook's transcript scan (see
  // shared/advisor-transcript.ts) via POST /api/advisor-calls, and only when
  // CLAUDE_MEM_CAPTURE_ADVISOR_CALLS is on. The advice is stored in full; the
  // forwarded context is not (it already lives in the transcript), only a
  // pointer to it (transcript path + byte offset) and the turn's user message.
  // tool_use_id is UNIQUE so replayed scans are no-ops. Local only: not synced.
  //
  // Guarded by introspection (CREATE ... IF NOT EXISTS) like the other late
  // migrations, and runs last so no older sdk_sessions rebuild can drop it.
  private ensureAdvisorCallsTable(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS advisor_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_db_id INTEGER NOT NULL,
        content_session_id TEXT NOT NULL,
        project TEXT NOT NULL,
        platform_source TEXT NOT NULL,
        tool_use_id TEXT NOT NULL,
        advisor_model TEXT,
        cwd TEXT,
        last_user_message TEXT,
        transcript_path TEXT,
        transcript_byte_offset INTEGER,
        advice TEXT NOT NULL,
        occurred_at_epoch INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        created_at_epoch INTEGER NOT NULL,
        FOREIGN KEY (session_db_id) REFERENCES sdk_sessions(id) ON DELETE CASCADE
      )
    `);
    this.db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_advisor_calls_tool_use ON advisor_calls(tool_use_id)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_advisor_calls_session ON advisor_calls(session_db_id)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_advisor_calls_project ON advisor_calls(project)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_advisor_calls_project_nocase ON advisor_calls(project COLLATE NOCASE)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_advisor_calls_occurred ON advisor_calls(occurred_at_epoch DESC)');

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(58, new Date().toISOString());
  }

  /**
   * Insert an advisor call; a duplicate tool_use_id (replayed transcript
   * scan, re-fired Stop hook) is ignored. Returns the row id and whether
   * this call actually inserted it.
   */
  recordAdvisorCall(input: {
    sessionDbId: number;
    contentSessionId: string;
    project: string;
    platformSource: string;
    toolUseId: string;
    advisorModel?: string | null;
    cwd?: string | null;
    lastUserMessage?: string | null;
    transcriptPath?: string | null;
    transcriptByteOffset?: number | null;
    advice: string;
    occurredAtEpoch: number;
  }): { id: number; inserted: boolean } {
    const now = new Date();

    const result = this.db.prepare(`
      INSERT OR IGNORE INTO advisor_calls
      (session_db_id, content_session_id, project, platform_source, tool_use_id, advisor_model, cwd, last_user_message, transcript_path, transcript_byte_offset, advice, occurred_at_epoch, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.sessionDbId,
      input.contentSessionId,
      input.project,
      input.platformSource,
      input.toolUseId,
      input.advisorModel ?? null,
      input.cwd ?? null,
      input.lastUserMessage ?? null,
      input.transcriptPath ?? null,
      input.transcriptByteOffset ?? null,
      input.advice,
      input.occurredAtEpoch,
      now.toISOString(),
      now.getTime()
    );

    if (result.changes > 0) {
      return { id: Number(result.lastInsertRowid), inserted: true };
    }

    const existing = this.db.prepare('SELECT id FROM advisor_calls WHERE tool_use_id = ?').get(input.toolUseId) as { id: number } | undefined;
    return { id: existing?.id ?? 0, inserted: false };
  }

  getAdvisorCalls(offset: number, limit: number, project?: string, platformSource?: string): { items: AdvisorCallRecord[]; hasMore: boolean; offset: number; limit: number } {
    let query = 'SELECT * FROM advisor_calls';
    const params: SQLQueryBindings[] = [];
    const conditions: string[] = [];

    if (project) {
      conditions.push('project COLLATE NOCASE = ?');
      params.push(project);
    } else {
      conditions.push('project != ?');
      params.push(OBSERVER_SESSIONS_PROJECT);
    }
    if (platformSource) {
      conditions.push('platform_source = ?');
      params.push(platformSource);
    }
    query += ` WHERE ${conditions.join(' AND ')}`;

    query += ' ORDER BY occurred_at_epoch DESC LIMIT ? OFFSET ?';
    params.push(limit + 1, offset);

    const results = this.db.prepare(query).all(...params) as AdvisorCallRecord[];

    return {
      items: results.slice(0, limit),
      hasMore: results.length > limit,
      offset,
      limit
    };
  }

  getAdvisorCallById(id: number): AdvisorCallRecord | null {
    const row = this.db.prepare('SELECT * FROM advisor_calls WHERE id = ?').get(id) as AdvisorCallRecord | undefined;
    return row ?? null;
  }

  private addObservationSubagentColumns(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(27) as SchemaVersion | undefined;

    const obsCols = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    const obsHasAgentType = obsCols.some(col => col.name === 'agent_type');
    const obsHasAgentId = obsCols.some(col => col.name === 'agent_id');

    if (!obsHasAgentType) {
      this.db.run('ALTER TABLE observations ADD COLUMN agent_type TEXT');
    }
    if (!obsHasAgentId) {
      this.db.run('ALTER TABLE observations ADD COLUMN agent_id TEXT');
    }
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observations_agent_type ON observations(agent_type)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_observations_agent_id ON observations(agent_id)');

    const pendingCols = this.db.query('PRAGMA table_info(pending_messages)').all() as TableColumnInfo[];
    if (pendingCols.length > 0) {
      const pendingHasAgentType = pendingCols.some(col => col.name === 'agent_type');
      const pendingHasAgentId = pendingCols.some(col => col.name === 'agent_id');
      if (!pendingHasAgentType) {
        this.db.run('ALTER TABLE pending_messages ADD COLUMN agent_type TEXT');
      }
      if (!pendingHasAgentId) {
        this.db.run('ALTER TABLE pending_messages ADD COLUMN agent_id TEXT');
      }
    }

    if (!applied) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(27, new Date().toISOString());
    }
  }

  private ensurePendingMessagesToolUseIdColumn(): void {
    const tables = this.db.query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='pending_messages'"
    ).all() as TableNameRow[];
    if (tables.length === 0) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(28, new Date().toISOString());
      return;
    }

    const cols = this.db.query('PRAGMA table_info(pending_messages)').all() as TableColumnInfo[];
    const hasToolUseId = cols.some(c => c.name === 'tool_use_id');

    if (!hasToolUseId) {
      this.db.run('ALTER TABLE pending_messages ADD COLUMN tool_use_id TEXT');
    }

    this.db.run('BEGIN TRANSACTION');
    try {
      this.dedupePendingMessagesByToolUseId();
      this.db.run('COMMIT');
    } catch (error) {
      this.db.run('ROLLBACK');
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('DB', 'Failed to de-dupe pending_messages by tool_use_id, rolled back', {}, err);
      throw error;
    }
  }

  private dedupePendingMessagesByToolUseId(): void {
    this.db.run(`
      DELETE FROM pending_messages
       WHERE id IN (
         SELECT id
           FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY session_db_id, tool_use_id
                      ORDER BY CASE status
                        WHEN 'processing' THEN 0
                        WHEN 'pending' THEN 1
                        ELSE 2
                      END, id
                    ) AS duplicate_rank
               FROM pending_messages
              WHERE tool_use_id IS NOT NULL
           )
          WHERE duplicate_rank > 1
         )
    `);
    this.db.run(`
      -- tool_use_id is optional for summaries and legacy rows; enforce de-dupe
      -- only for rows that came from a concrete tool-use event.
      CREATE UNIQUE INDEX IF NOT EXISTS ux_pending_session_tool
      ON pending_messages(session_db_id, tool_use_id)
      WHERE tool_use_id IS NOT NULL
    `);

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(28, new Date().toISOString());
  }

  private addObservationsUniqueContentHashIndex(): void {
    const applied = this.db.prepare('SELECT version FROM schema_versions WHERE version = ?').get(29) as SchemaVersion | undefined;
    if (applied) return;

    const obsCols = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    const hasMem = obsCols.some(c => c.name === 'memory_session_id');
    const hasHash = obsCols.some(c => c.name === 'content_hash');
    if (!hasMem || !hasHash) {
      this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(29, new Date().toISOString());
      return;
    }

    this.db.run('BEGIN TRANSACTION');
    try {
      this.dedupeObservationsByContentHash();
      this.db.run('COMMIT');
    } catch (error) {
      this.db.run('ROLLBACK');
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('DB', 'Failed to de-dupe observations by content_hash, rolled back', {}, err);
      throw error;
    }
  }

  private dedupeObservationsByContentHash(): void {
    this.db.run(`
      UPDATE observations
         SET content_hash = '__null_migration_' || id || '__'
       WHERE content_hash IS NULL
    `);

    this.db.run(`
      DELETE FROM observations
       WHERE id IN (
         SELECT id
           FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY memory_session_id, content_hash
                      ORDER BY id
                    ) AS duplicate_rank
               FROM observations
           )
          WHERE duplicate_rank > 1
       )
    `);
    this.db.run(`
      CREATE UNIQUE INDEX IF NOT EXISTS ux_observations_session_hash
      ON observations(memory_session_id, content_hash)
    `);
    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(29, new Date().toISOString());
  }

  private addObservationsMetadataColumn(): void {
    const cols = this.db.query('PRAGMA table_info(observations)').all() as TableColumnInfo[];
    const hasColumn = cols.some(c => c.name === 'metadata');

    if (!hasColumn) {
      this.db.run('ALTER TABLE observations ADD COLUMN metadata TEXT');
      logger.debug('DB', 'Added metadata column to observations table (#2116)');
    }

    // Match saveMemory's guarded JSON expression so replay checks can seek to
    // a fingerprint while holding the write lock. Ordinary observations do not
    // need an entry, and malformed legacy metadata must remain safe to read.
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_observations_source_fingerprint ON observations(
        project,
        CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END,
        id DESC
      ) WHERE CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.sourceFingerprint') END IS NOT NULL
    `);

    this.db.prepare('INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?, ?)').run(30, new Date().toISOString());
  }

  updateMemorySessionId(sessionDbId: number, memorySessionId: string | null): void {
    const current = this.db.prepare(`
      SELECT memory_session_id
      FROM sdk_sessions
      WHERE id = ?
    `).get(sessionDbId) as { memory_session_id: string | null } | undefined;

    if (!current || current.memory_session_id === memorySessionId) return;

    this.db.transaction(() => {
      this.db.prepare(`
        UPDATE sdk_sessions
        SET memory_session_id = ?
        WHERE id = ?
      `).run(memorySessionId, sessionDbId);
      // Observations cascade this deliberate identity change through their FK;
      // receipts have no FK, so carry the same session identity explicitly.
      this.db.prepare(`
        UPDATE tool_uses
        SET memory_session_id = ?
        WHERE session_db_id = ?
      `).run(memorySessionId, sessionDbId);
      // The same-id guard must not skip a repair whose outbox write failed.
      if (memorySessionId) this.requeuePromptSync(sessionDbId);
    })();
  }

  /**
   * Enqueue one mutation op for the sync hub (kind='mutation'). The op UUID
   * is minted HERE, once, and stored with the queued op — CloudSync's drain
   * reuses it on every push retry so the hub's
   * (origin_device, kind, origin_id, rev) index dedupes replays (REV MINTING
   * RULES, SyncApply.ts). Pure SQL, no notify(): callers on the worker
   * connection nudge CloudSync themselves; the startup drain catches the
   * rest.
   *
   * Producer gate: acked ops are DELETEd by CloudSync's drain — the queue's
   * ONLY retention path — and CloudSync exists iff cloud sync is fully
   * credentialed. With syncOpsEnabled false (unconfigured install) this
   * no-ops instead of growing sync_outbox forever.
   *
   * Supersede, don't append (set_prompt_session): every session
   * re-registration re-emits the repair for EVERY prompt in the session
   * (requeuePromptSync), and the mutation site bumps the prompt's sync_rev
   * before each enqueue — so per target the newest op always carries the
   * complete field set at the highest rev, and a still-queued older op is
   * dead weight. Replicas apply by the op.rev >= row sync_rev guard, so
   * dropping an unsent superseded op cannot regress them; one already pushed
   * (ack lost mid-flight) is ordered before the newer op in the hub log and
   * converges the same way. This bounds the outbox at one
   * set_prompt_session row per prompt regardless of re-registration count.
   *
   * Its statements are cached (cachedStatement): requeuePromptSync calls this
   * once per prompt.
   */
  private enqueueMutationOp(rev: string | number, body: CanonicalMutation): void {
    if (!this.syncOpsEnabled) return;
    // set_prompt_session records NULL as the durable "this device" marker;
    // validate the exact mutation shape/UTF-8 bounds with a temporary valid
    // device id before appending. CloudSync substitutes the resolved device
    // id exactly once when it snapshots the canonical wire operation.
    const candidate = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
    if (candidate.op === 'set_prompt_session') {
      const target = candidate.target as Record<string, unknown> | undefined;
      if (target?.origin_device_id === null) target.origin_device_id = 'self';
    }
    validateCanonicalMutation(candidate);
    if (body.op === 'set_prompt_session') {
      // json_valid guards tampered rows from aborting the enqueue (the v49
      // precedent); every writer stores JSON.stringify output. No rev guard:
      // the sync_rev bump above each enqueue makes revs monotonic per
      // target, so the incoming op always supersedes what is queued.
      this.cachedStatement(`
        DELETE FROM sync_outbox
        WHERE json_valid(body)
          AND json_extract(body, '$.op') = 'set_prompt_session'
          AND json_extract(body, '$.target.origin_device_id') IS ?
          AND json_extract(body, '$.target.origin_local_id') = ?
      `).run(
        (body.target?.origin_device_id ?? null) as string | null,
        String(body.target?.origin_local_id ?? ''),
      );
    }
    this.cachedStatement(`
      INSERT INTO sync_outbox (op_uuid, rev, body, created_at_epoch)
      VALUES (?, ?, ?, ?)
    `).run(randomUUID(), String(rev), JSON.stringify(body), Date.now());
  }

  /**
   * Prompt→session repair as an ordered sync op (plan Phase 3 task 2):
   * prompts are captured (and pushed) before the SDK session registers its
   * memory_session_id, so their first push carries NULL join fields. Once
   * the mapping lands, each affected NATIVE prompt row gets sync_rev bumped
   * by 1 with synced_at re-nulled — the next flush re-pushes the corrected
   * row body at the higher rev (replicas apply it via the row-op rev guard),
   * and a set_prompt_session mutation op is enqueued at that same post-bump
   * rev (SyncApply REV MINTING RULES) so replicas that already hold the
   * rev-1 row link it to the session even before the corrected row op lands.
   * target.origin_device_id is stored as NULL ("this device") — CloudSync's
   * drain substitutes its resolved device id at push time, keeping device
   * identity single-sourced (see DEVICE IDENTITY in SyncApply.ts).
   *
   * Replica prompt rows (origin_device_id NOT NULL) are untouched: their
   * repair travels through the log from THEIR origin device.
   *
   * This bump-then-repush ordering is also what made CloudSync's old
   * stampGuard unnecessary: the drain stamps synced_at only where the acked
   * rev still equals the row's sync_rev, so a registration landing while a
   * POST is in flight leaves the row unsynced and it re-pushes corrected.
   *
   * With sync ops disabled the whole repair is skipped: the bump + re-null
   * exist only so already-pushed rows re-push corrected, nothing pushes
   * without CloudSync, and a prompt that first syncs after a later
   * enablement resolves its session join fields at snapshot time anyway
   * (the drain SELECT joins sdk_sessions). Skipping also keeps v47
   * launch-baseline rows excluded instead of promoting them into sync
   * eligibility via the rev bump.
   */
  private requeuePromptSync(sessionDbId: number): void {
    if (!this.syncOpsEnabled) return;
    // Cached statements throughout (cachedStatement): this runs on every
    // session registration, once per prompt inside the loop below.
    const session = this.cachedStatement(`
      SELECT memory_session_id, project, content_session_id, platform_source
      FROM sdk_sessions WHERE id = ?
    `).get(sessionDbId) as {
      memory_session_id: string | null;
      project: string | null;
      content_session_id: string | null;
      platform_source: string | null;
    } | undefined;
    if (!session?.memory_session_id) return;

    const tx = this.db.transaction(() => {
      const prompts = this.cachedStatement(`
        SELECT CAST(id AS TEXT) AS id, CAST(sync_rev AS TEXT) AS sync_rev FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
      `).all(sessionDbId) as Array<{ id: string; sync_rev: string }>;
      if (prompts.length === 0) return;

      const bumpPromptRev = this.cachedStatement(`
        UPDATE user_prompts SET sync_rev = ?, synced_at = NULL
        WHERE id = ? AND origin_device_id IS NULL
      `);
      for (const prompt of prompts) {
        const nextRev = incrementCanonicalDecimal(prompt.sync_rev);
        bumpPromptRev.run(nextRev, prompt.id);
        this.enqueueMutationOp(nextRev, {
          op: 'set_prompt_session',
          target: { origin_device_id: null, origin_local_id: prompt.id },
          fields: {
            memory_session_id: session.memory_session_id,
            project: session.project,
            content_session_id: session.content_session_id,
            platform_source: session.platform_source,
          },
        });
      }
    });
    tx();
  }

  markSessionCompleted(sessionDbId: number): void {
    const nowEpoch = Date.now();
    const nowIso = new Date(nowEpoch).toISOString();
    this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'completed', completed_at = ?, completed_at_epoch = ?
      WHERE id = ?
    `).run(nowIso, nowEpoch, sessionDbId);
  }

  /**
   * Put a completed row back to 'active' because the session it labels carried
   * on (#4080).
   *
   * `markSessionCompleted` above is the only writer of `status`, and it only
   * ever writes 'completed'; `finalizeSession` returns early on every later
   * end once it reads that. So a session that continues after a finalize — a
   * `claude --resume`, or one finalized while it was still live — keeps the
   * FIRST end's `completed_at` for the rest of its life while new prompts land
   * under the same row. Every reader of `status` is then wrong about it:
   * SearchManager prints **In Progress** only for 'active', and anything
   * counting sessions by status counts this one at an end it has already
   * passed.
   *
   * Guarded on `status = 'completed'`, so it is a no-op for a row that is
   * already active, and it clears BOTH completion stamps — leaving the row
   * active with a stale `completed_at` would trade one wrong label for
   * another. sdk_sessions rows do not sync, so there is no op to enqueue.
   */
  reopenCompletedSession(sessionDbId: number): void {
    this.db.prepare(`
      UPDATE sdk_sessions
      SET status = 'active', completed_at = NULL, completed_at_epoch = NULL
      WHERE id = ? AND status = 'completed'
    `).run(sessionDbId);
  }

  ensureMemorySessionIdRegistered(
    sessionDbId: number,
    memorySessionId: string,
    workerPort?: number
  ): string {
    const session = this.db.prepare(`
      SELECT id, memory_session_id, worker_port FROM sdk_sessions WHERE id = ?
    `).get(sessionDbId) as { id: number; memory_session_id: string | null; worker_port: number | null } | undefined;

    if (!session) {
      throw new Error(`Session ${sessionDbId} not found in sdk_sessions`);
    }

    // REGISTER, DO NOT RE-REGISTER. `memory_session_id` is the FK parent key of
    // `observations` and `session_summaries` (ON UPDATE CASCADE) and the join
    // field `requeuePromptSync` pushes to replicas, so overwriting it is not a
    // field update — it rewrites every memory the session owns and re-enqueues
    // every prompt it has.
    //
    // The caller that made this matter is ClaudeProvider: a fresh SDK process
    // mints a new session_id every turn, `resetCarriedMemorySessionId` clears the
    // in-memory copy before each one, and nothing consumes a later turn's id
    // (`shouldResume` is a hardcoded false, so `resume` never receives it). The
    // condition below used to be `!==`, so every turn looked like a new identity.
    //
    // MEASURED on one store: sync_outbox held 1,100,783 rows for 6,930 distinct
    // prompts — 158.8x, 393 MB of an 854 MB database — with its worst single
    // prompt carrying 3,464 rows and 3,464 DISTINCT memory_session_ids. That is
    // `requeuePromptSync`, whose own docstring describes a one-time repair
    // ("Once the mapping lands"), running once per turn per prompt instead.
    //
    // A deliberate change of identity is still available through
    // `updateMemorySessionId`. "Ensure registered" means make sure one exists.
    if (session.memory_session_id === null) {
      this.db.transaction(() => {
        this.db.prepare(`
          UPDATE sdk_sessions SET memory_session_id = ? WHERE id = ?
        `).run(memorySessionId, sessionDbId);
        this.requeuePromptSync(sessionDbId);
      })();

      logger.info('DB', 'Registered memory_session_id before storage (FK fix)', {
        sessionDbId,
        newId: memorySessionId
      });
    } else if (session.memory_session_id !== memorySessionId) {
      logger.debug('DB', 'Keeping the registered memory_session_id', {
        sessionDbId,
        registered: session.memory_session_id,
        offered: memorySessionId
      });
    }

    // Session identity (#2533): record which worker owns this session before
    // any observation is accepted, so a row is never persisted for a session
    // whose identity is half-set. Only write when we have a port and it isn't
    // already recorded, to avoid churn on every storage round.
    if (typeof workerPort === 'number' && session.worker_port !== workerPort) {
      this.db.prepare(`
        UPDATE sdk_sessions SET worker_port = ? WHERE id = ?
      `).run(workerPort, sessionDbId);
    }

    return session.memory_session_id ?? memorySessionId;
  }

  /**
   * Every stored key a read of `projects` has to match: their stored spellings
   * (#3531) and the projects merged into them, one hop (gate P2-4). Search
   * uses these keys when filtering SQLite rows.
   */
  getProjectReadKeys(projects: string[]): string[] {
    return projectReadKeys(this.db, projects);
  }

  getAllProjects(platformSource?: string): string[] {
    const normalizedPlatformSource = platformSource ? normalizePlatformSource(platformSource) : undefined;
    let query = `
      SELECT DISTINCT project
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND ${hiddenDisplayProjectsSql('project').sql}
    `;
    const params: SQLQueryBindings[] = [...hiddenDisplayProjectsSql('project').params];

    if (normalizedPlatformSource) {
      query += ' AND COALESCE(platform_source, ?) = ?';
      params.push(DEFAULT_PLATFORM_SOURCE, normalizedPlatformSource);
    }

    query += ' ORDER BY project ASC';

    const rows = this.db.prepare(query).all(...params) as Array<{ project: string }>;
    return rows.map(row => row.project);
  }

  /** With `foldMerged`, a project merged wholesale into another is listed once, under its target. */
  getProjectCatalog(includeCheckoutPaths = false, { foldMerged = false } = {}): Partial<ProjectExclusionCatalog> & {
    projects: string[];
    sources: string[];
    projectsBySource: Record<string, string[]>;
  } {
    const rows = this.db.prepare(`
      SELECT
        COALESCE(platform_source, '${DEFAULT_PLATFORM_SOURCE}') as platform_source,
        project,
        ${includeCheckoutPaths ? 'cwd,' : ''}
        MAX(${asMs('started_at_epoch')}) as latest_epoch
      FROM sdk_sessions
      WHERE project IS NOT NULL AND project != ''
        AND ${hiddenDisplayProjectsSql('project').sql}
      GROUP BY COALESCE(platform_source, '${DEFAULT_PLATFORM_SOURCE}'), project${includeCheckoutPaths ? ', cwd' : ''}
      ORDER BY latest_epoch DESC
    `).all(...hiddenDisplayProjectsSql('project').params) as Array<{ platform_source: string; project: string; cwd?: string | null }>;

    const projects: string[] = [];
    const seenProjects = new Set<string>();
    const projectsBySource = new Map<string, Set<string>>();
    const checkoutPaths = new Map<string, Set<string>>();
    let listedName = (project: string) => project;
    if (foldMerged) {
      const targetOf = projectMergeTargets(this.db);
      // A merge can spell its target differently from the target's own sessions.
      const newestSpelling = new Map(rows.map(row => [foldSqliteProjectKey(row.project), row.project] as const).reverse());
      listedName = project => {
        const target = targetOf(project);
        return target === project ? project : newestSpelling.get(foldSqliteProjectKey(target)) ?? target;
      };
    }

    for (const row of rows) {
      const source = normalizePlatformSource(row.platform_source);
      const project = listedName(row.project);

      let sourceProjects = projectsBySource.get(source);
      if (!sourceProjects) projectsBySource.set(source, sourceProjects = new Set());
      sourceProjects.add(project);

      if (row.cwd) {
        let paths = checkoutPaths.get(row.project);
        if (!paths) checkoutPaths.set(row.project, paths = new Set());
        paths.add(row.cwd);
      }

      if (!seenProjects.has(project)) {
        seenProjects.add(project);
        projects.push(project);
      }
    }

    const sources = sortPlatformSources([...projectsBySource.keys()]);

    return {
      projects,
      sources,
      ...(includeCheckoutPaths && {
        checkoutPathsByProject: Object.fromEntries([...checkoutPaths].map(([key, paths]) => [key, [...paths]])),
        // A single adopted observation or summary is enough to read its source through the target.
        // DISTINCT in each arm: the UNION merge sorts each arm's output, so
        // reduce it to distinct (source, target) pairs first instead of
        // sorting one row per merged observation or summary.
        // `>= ''` is every stored target, as IS NOT NULL is, but SQLite can seek to it:
        // most rows were never merged, and IS NOT NULL reads all of them.
        projectMerges: this.db.query<ProjectExclusionCatalog['projectMerges'][number], []>(`
          SELECT DISTINCT project AS source, merged_into_project AS target FROM observations
          WHERE merged_into_project COLLATE NOCASE >= ''
          UNION
          SELECT DISTINCT project, merged_into_project FROM session_summaries
          WHERE merged_into_project COLLATE NOCASE >= ''
        `).all(),
      }),
      projectsBySource: Object.fromEntries(
        sources.map(source => [source, [...(projectsBySource.get(source) ?? [])]])
      )
    };
  }

  /**
   * Session catalog for the viewer's Sessions view: newest first across legacy
   * seconds and current milliseconds epochs, one row per
   * (platform_source, content_session_id), with the session's combined
   * observation + summary + prompt count, its newest summary's request as
   * `summary_title` and its opening prompt as `first_prompt`. Paged by `limit`/`offset` and filterable by project and
   * platform so the payload stays small on large databases; `hasMore` says
   * whether older sessions follow this page. Read-only: every per-session
   * subquery is an index search, never a table scan or a sort.
   */
  getSessionCatalog(
    options: { project?: string; platformSource?: string; limit?: number; offset?: number } = {}
  ): { sessions: SessionCatalogRow[]; hasMore: boolean } {
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? SESSION_CATALOG_DEFAULT_LIMIT), 1), SESSION_CATALOG_MAX_LIMIT);
    const offset = Math.max(Math.trunc(options.offset ?? 0), 0);
    const selectRow = `
      SELECT
        s.id AS session_row_id,
        s.content_session_id,
        s.project,
        COALESCE(s.platform_source, '${DEFAULT_PLATFORM_SOURCE}') as platform_source,
        s.custom_title,
        -- Compare in milliseconds because imported summaries can use seconds.
        -- The index's rowid order breaks ties without a per-session sort.
        (
          SELECT TRIM(ss.request, ${JS_TRIM_WHITESPACE_SQL})
          FROM session_summaries ss
          WHERE ss.memory_session_id = s.memory_session_id
            AND TRIM(ss.request, ${JS_TRIM_WHITESPACE_SQL}) != ''
            AND ${asMs('ss.created_at_epoch')} = (
              SELECT MAX(${asMs('newest.created_at_epoch')})
              FROM session_summaries newest
              WHERE newest.memory_session_id = s.memory_session_id
                AND TRIM(newest.request, ${JS_TRIM_WHITESPACE_SQL}) != ''
            )
          ORDER BY ss.id DESC
          LIMIT 1
        ) as summary_title,
        -- The session row's own column: no lookup, so the plan is unchanged. Read whole (the store caps it at
        -- MAX_STORED_PROMPT_CHARS): today's writes strip its <private> blocks before storing, but older rows, imports
        -- and synced copies may hold them, and only the whole prompt can be stripped safely. sessionFirstPrompt strips
        -- and cuts it below; a row never carries more than its cut.
        s.user_prompt as first_prompt,
        s.started_at_epoch,
        (
          (SELECT COUNT(*) FROM observations o WHERE o.memory_session_id = s.memory_session_id)
          + (SELECT COUNT(*) FROM session_summaries ss WHERE ss.memory_session_id = s.memory_session_id)
          + (SELECT COUNT(*) FROM user_prompts up WHERE up.session_db_id = s.id)
        ) as item_count
    `;
    const sessionFilter = `
      FROM sdk_sessions s
      WHERE s.project IS NOT NULL AND s.project != ''
        AND ${hiddenDisplayProjectsSql('s.project').sql}
    `;
    const params: SQLQueryBindings[] = [...hiddenDisplayProjectsSql('s.project').params];

    let platformClause = '';
    if (options.platformSource) {
      platformClause = ` AND COALESCE(s.platform_source, '${DEFAULT_PLATFORM_SOURCE}') = ?`;
      params.push(normalizePlatformSource(options.platformSource));
    }

    const project = options.project;
    const readPage = (): SessionCatalogRow[] => {
      // Match whole merges on the same snapshot as the page. A NOCASE read
      // omits the spelling scan so a single project still reads in index order.
      const projectKeys = project ? projectReadKeys(this.db, [project], { includeStoredSpellings: false }) : [];
      const scope = project ? projectScopeSql('s', projectKeys.length ? projectKeys : [project], { includeMerged: false }) : null;
      const filter = `${sessionFilter}${platformClause}${scope ? ` AND ${scope.sql}` : ''}`;
      const filterParams = [...params, ...(scope?.params ?? [])];
      // Legacy sessions hold started_at_epoch in seconds, so raw order puts them
      // behind every millisecond session. Page ids through the epoch index one
      // unit at a time and merge them by normalized time. Reading offset +
      // limit + 1 ids per unit covers this page and its hasMore probe; the full
      // row, with its counts and title, is read only for the page itself.
      const pageIds = this.db.prepare(`
        SELECT s.id, s.started_at_epoch
        ${filter}
          AND s.started_at_epoch >= ? AND s.started_at_epoch < ?
        ORDER BY s.started_at_epoch DESC, s.id DESC LIMIT ?
      `);
      const readUnit = (low: number, high: number) =>
        pageIds.all(...filterParams, low, high, offset + limit + 1) as Array<{ id: number; started_at_epoch: number }>;
      const ids = [...readUnit(MILLIS_EPOCH_FLOOR, Number.MAX_SAFE_INTEGER), ...readUnit(Number.MIN_SAFE_INTEGER, MILLIS_EPOCH_FLOOR)]
        .sort((a, b) => epochMs(b.started_at_epoch) - epochMs(a.started_at_epoch) || b.id - a.id)
        .slice(offset, offset + limit + 1)
        .map(row => row.id);
      if (ids.length === 0) return [];
      const rowById = new Map((this.db.prepare(`${selectRow}
        FROM sdk_sessions s WHERE s.id IN (${ids.map(() => '?').join(',')})
      `).all(...ids) as Array<SessionCatalogRow & { session_row_id: number }>)
        .map(({ session_row_id, ...row }) => [session_row_id, row as SessionCatalogRow]));
      const rows = ids.flatMap(id => rowById.get(id) ?? []);
      if (project && projectKeys.length > 1) {
        const requested = foldSqliteProjectKey(project);
        for (const row of rows) {
          if (foldSqliteProjectKey(row.project) !== requested) row.merged_into_project = project;
        }
      }
      return rows;
    };
    // One row past the page tells whether older sessions follow it.
    // The ids and their rows are read on one snapshot.
    const rows = this.db.transaction(readPage)();
    return {
      sessions: rows.slice(0, limit).map(row => ({ ...row, first_prompt: sessionFirstPrompt(row.first_prompt) })),
      hasMore: rows.length > limit,
    };
  }

  /** One saved prompt with its session's fields, by the row id its save returned. */
  getUserPromptById(userPromptId: number): LatestPromptResult | undefined {
    const stmt = this.db.prepare(`
      SELECT
        up.*,
        s.memory_session_id,
        s.project,
        COALESCE(s.platform_source, '${DEFAULT_PLATFORM_SOURCE}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id = ?
    `);

    return stmt.get(userPromptId) as LatestPromptResult | undefined;
  }

  findRecentDuplicateUserPrompt(
    contentSessionId: string,
    promptText: string,
    windowMs: number,
    sessionDbId?: number
  ): LatestPromptResult | undefined {
    return findRecentDuplicateUserPromptRecord(
      this.db,
      contentSessionId,
      normalizeStoredPromptText(promptText),
      windowMs,
      this.resolvePromptSessionDbId(contentSessionId, sessionDbId) ?? undefined
    );
  }

  getRecentSessionsWithStatus(
    project: string, limit: number = 3, platformSource?: string, readKeys = this.getProjectReadKeys([project])
  ): RecentSessionStatusRow[] {
    // Adoption retains the session's original project. Use the same complete
    // merge chains as search, without promoting a partially adopted source.
    const scope = projectScopeSql('s', readKeys.length ? readKeys : [project], { includeMerged: false });
    const params: any[] = [...scope.params];
    let platformClause = '';
    if (platformSource) {
      platformClause = `AND COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`;
      params.push(normalizePlatformSource(platformSource));
    }
    params.push(limit);

    // Within each unit the raw recency index is already in time order.
    // Only the newest limit rows from each range can make the final page.
    const pageSize = `?${params.length}`;
    const stmt = this.db.prepare(`
      WITH scoped AS NOT MATERIALIZED (
        SELECT s.id, s.started_at_epoch
        FROM sdk_sessions s
        WHERE ${scope.sql} AND s.memory_session_id IS NOT NULL
        ${platformClause}
      )
      SELECT
        s.memory_session_id,
        s.status,
        s.started_at,
        s.started_at_epoch,
        s.user_prompt,
        EXISTS (SELECT 1 FROM session_summaries sum
          WHERE sum.memory_session_id = s.memory_session_id) as has_summary
      FROM sdk_sessions s
      WHERE s.id IN (
        SELECT id FROM (SELECT id FROM scoped WHERE started_at_epoch >= ${MILLIS_EPOCH_FLOOR}
          ORDER BY started_at_epoch DESC, id DESC LIMIT ${pageSize})
        UNION ALL
        SELECT id FROM (SELECT id FROM scoped WHERE started_at_epoch < ${MILLIS_EPOCH_FLOOR}
          ORDER BY started_at_epoch DESC, id DESC LIMIT ${pageSize})
      )
      ORDER BY ${asMs('s.started_at_epoch')} DESC, s.id DESC
      LIMIT ${pageSize}
    `);

    // Recent context renders the selected sessions oldest first.
    return (stmt.all(...params) as RecentSessionStatusRow[]).reverse();
  }

  getObservationsForSession(memorySessionId: string, platformSource?: string, projects?: string[]): SessionObservationRow[] {
    const params: any[] = [memorySessionId];
    let platformClause = '';
    if (platformSource) {
      platformClause = `
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions s
          WHERE s.memory_session_id = observations.memory_session_id
            AND COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?
        )
      `;
      params.push(normalizePlatformSource(platformSource));
    }

    const scope = projects ? projectScopeSql('observations', projects, { includeMerged: true }) : null;
    if (scope) params.push(...scope.params);
    const stmt = this.db.prepare(`
      SELECT title, subtitle, type, prompt_number
      FROM observations
      WHERE memory_session_id = ?
      ${platformClause}
      ${scope ? `AND ${scope.sql}` : ''}
      ORDER BY ${asMs('created_at_epoch')} ASC, id ASC
    `);

    return stmt.all(...params) as SessionObservationRow[];
  }

  /** Rows confirmed again while a supersession score is pending; each open watch collects their ids. */
  private readonly reconfirmationWatches = new Set<Set<number>>();

  /**
   * A score describes the rows as they were read. Watch from before that read
   * until the last write, so a late score cannot hide a memory recorded again
   * in between. Always stop the watch.
   */
  watchReconfirmations(): { has(id: number): boolean; stop(): void } {
    const ids = new Set<number>();
    this.reconfirmationWatches.add(ids);
    return { has: id => ids.has(id), stop: () => { this.reconfirmationWatches.delete(ids); } };
  }

  markObservationSuperseded(olderId: number, newerId: number): boolean {
    if (!(olderId < newerId)) return false;
    // During scoring, deletion can remove the replacement, a later pass can
    // supersede it, and deduplication can widen either row to all branches.
    // Recheck scope, liveness, and main/subagent boundary in the same write.
    // Automatic context reads one tool's rows by default, so a Codex row that
    // retired a Claude row would leave Claude with neither.
    return this.db.query(`
      UPDATE observations SET superseded_by = ?
      WHERE id = ? AND superseded_by IS NULL
        AND substr(observations.memory_session_id, 1, 7) <> 'manual-'
        AND observations.type NOT IN ('security_alert', 'security_note')
        AND EXISTS (
          SELECT 1 FROM observations newer WHERE newer.id = ?
            AND newer.superseded_by IS NULL
            AND newer.project COLLATE NOCASE = observations.project
            AND newer.branch IS observations.branch
            AND (${mainAgentRowSql('newer')} = ${mainAgentRowSql('observations')})
            AND ${rowPlatformSourceSql('newer')} = ${rowPlatformSourceSql('observations')}
        )
    `).run(newerId, olderId, newerId).changes === 1;
  }

  /** Carry a replacement recorded in an export over to the rows its import created. */
  restoreImportedSupersede(olderId: number, newerId: number): void {
    this.db.query(`
      UPDATE observations SET superseded_by = ?
      WHERE id = ? AND superseded_by IS NULL AND id <> ?
        AND EXISTS (SELECT 1 FROM observations newer WHERE newer.id = ?)
    `).run(newerId, olderId, newerId, newerId);
  }

  findSupersedeCandidates(input: {
    project: string;
    excludeId: number;
    maxId: number;
    maxCreatedAtEpoch: number;
    branch?: string | null;
    isSubagent?: boolean;
    filesModified?: string[];
    title?: string | null;
    limit: number;
  }): ObservationRecord[] {
    if (!Number.isSafeInteger(input.limit) || input.limit <= 0) return [];
    const epoch = asMs('o.created_at_epoch');
    const agentBoundary = input.isSubagent ? `NOT ${mainAgentRowSql('o')}` : mainAgentRowSql('o');
    // IS matches NULL only to NULL. Unstamped observations cannot cross branches.
    return this.db.query(`
      SELECT o.* FROM observations o
      WHERE o.project COLLATE NOCASE = ? AND o.branch IS ?
        AND substr(o.memory_session_id, 1, 7) <> 'manual-'
        AND o.type NOT IN ('security_alert', 'security_note')
        AND ${agentBoundary}
        AND ${rowPlatformSourceSql('o')} = (SELECT ${rowPlatformSourceSql('fresh')} FROM observations fresh WHERE fresh.id = ?)
        AND o.superseded_by IS NULL AND o.id <> ? AND o.id < ? AND ${epoch} <= ?
      ORDER BY o.id IN (
        SELECT observation_id FROM observation_files WHERE path IN (SELECT value FROM json_each(?))
      ) DESC, (o.title COLLATE NOCASE IS ?) DESC,
        o.type IN (${SUPERSEDE_TYPES.map(() => '?').join(', ')}) DESC, ${epoch} DESC, o.id DESC
      LIMIT ?
    `).all(input.project, input.branch || null, input.excludeId, input.excludeId, input.maxId, input.maxCreatedAtEpoch,
      JSON.stringify(input.filesModified ?? []), input.title ?? '', ...SUPERSEDE_TYPES, input.limit) as ObservationRecord[];
  }

  listSupersededObservations({ project, limit = 20, offset = 0 }: {
    project?: string;
    limit?: number;
    offset?: number;
  } = {}): { items: Array<ObservationRecord & { superseded_by_title: string | null }>; total: number } {
    const where = 'o.superseded_by IS NOT NULL' + (project ? ' AND o.project COLLATE NOCASE = ?' : '');
    const params = project ? [project] : [];
    const pageSize = Number.isSafeInteger(limit) ? Math.min(100, Math.max(1, limit)) : 20;
    const start = Number.isSafeInteger(offset) ? Math.max(0, offset) : 0;
    return this.db.transaction(() => {
      const { total } = this.db.query(`SELECT COUNT(*) AS total FROM observations o WHERE ${where}`)
        .get(...params) as { total: number };
      const items = this.db.query(`
        SELECT o.*, r.title AS superseded_by_title
        FROM observations o LEFT JOIN observations r ON r.id = o.superseded_by
        WHERE ${where}
        ORDER BY ${asMs('o.created_at_epoch')} DESC, o.id DESC
        LIMIT ? OFFSET ?
      `).all(...params, pageSize, start) as Array<ObservationRecord & { superseded_by_title: string | null }>;
      return { items, total };
    })();
  }

  private clearSupersededIfSet(id: number): boolean {
    for (const ids of this.reconfirmationWatches) ids.add(id);
    return this.cachedStatement(
      'UPDATE observations SET superseded_by = NULL WHERE id = ? AND superseded_by IS NOT NULL'
    ).run(id).changes === 1;
  }

  restoreSupersededObservation(id: number): { found: boolean; restored: boolean; project: string | null } {
    return this.db.transaction(() => {
      const row = this.db.query('SELECT project, superseded_by FROM observations WHERE id = ?')
        .get(id) as Pick<ObservationRecord, 'project' | 'superseded_by'> | null;
      if (!row) return { found: false, restored: false, project: null };
      const restored = this.clearSupersededIfSet(id);
      return { found: true, restored, project: row.project };
    }).immediate();
  }

  getObservationById(id: number, platformSource?: string): ObservationRecord | null {
    const params: SQLQueryBindings[] = [id];
    if (platformSource) params.push(normalizePlatformSource(platformSource));
    const row = this.db.prepare(`
      SELECT o.*, s.platform_source
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.id = ?
      ${platformSource ? `AND COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?` : ''}
    `).get(...params) as ObservationRecord | null;
    return row && withObservationAttribution(row);
  }

  // ---------------------------------------------------------------------
  // tool_uses (v51) — durable raw tool I/O side index. See ./tool-uses.ts for
  // why this is separate from pending_messages and why no cost column exists.
  // ---------------------------------------------------------------------

  upsertToolUse(input: UpsertToolUseInput): number | null {
    return upsertToolUseRow(this.db, input);
  }

  isToolUseLinkedToObservation(contentSessionId: string, toolUseId: string, platformSource?: string): boolean {
    return isToolUseLinkedToObservationRow(this.db, contentSessionId, toolUseId, platformSource);
  }

  linkToolUsesToObservation(params: {
    contentSessionId: string;
    platformSource?: string;
    toolUseIds: string[];
    observationId: number;
    memorySessionId?: string | null;
    batchObservationIds?: number[];
  }): number {
    return linkToolUsesToObservationRows(this.db, params);
  }

  getToolUsesByIds(
    ids: Array<number | string>,
    options: { limit?: number; project?: string; projects?: string[]; platformSource?: string; contentSessionId?: string } = {}
  ): ToolUseRow[] {
    return getToolUsesByIdsRows(this.db, ids, options);
  }

  queryToolUses(filters: ToolUseQueryFilters = {}): ToolUseRow[] {
    return queryToolUsesRows(this.db, filters);
  }

  getToolUseObservations(query: { contentSessionId: string; platformSource?: string; toolUseIds: string[] }): ToolUseObservationRow[] {
    return getToolUseObservationsRows(this.db, query);
  }

  getCapturedToolUseIds(query: { contentSessionId: string; platformSource?: string; toolUseIds: string[] }): string[] {
    return getCapturedToolUseIdRows(this.db, query);
  }

  getScriptCallObservations(query: Parameters<typeof getScriptCallObservationRows>[1]): ToolUseObservationRow[] {
    return getScriptCallObservationRows(this.db, query);
  }

  queryToolUseIndex(filters: ToolUseQueryFilters = {}): ToolUseIndexRow[] {
    return queryToolUseIndexRows(this.db, filters);
  }

  appendWorkStateEntry(entry: { project: string; listName: string; fields: WorkStateFields; createdAtEpoch?: number }): number {
    const entryId = appendWorkStateEntryRow(this.db, entry);
    emitContextInvalidation({ projects: [entry.project] }, 'appendWorkStateEntry', 'additive', { kinds: ['work_state'], workStateLists: [entry.listName] });
    return entryId;
  }

  /**
   * The id CloudSync syncs this device under, once it is resolved: work-state
   * reads order native rows as this device's writes, the way other devices
   * and cmem.ai order them. Empty (the default) when sync has no device id.
   */
  setLocalSyncDeviceId(deviceId: string): void {
    this.localSyncDeviceId = deviceId;
  }

  getLocalSyncDeviceId(): string {
    return this.localSyncDeviceId;
  }

  getWorkStateEntries(projects: string[], listName?: string, checkoutProjects = projects): WorkStateEntry[] {
    return scopeWorkStateEntries(
      getWorkStateEntriesRows(this.db, this.getProjectReadKeys(projects), listName, this.localSyncDeviceId),
      checkoutProjects,
    );
  }

  countToolUses(filters: ToolUseQueryFilters = {}): Array<{ tool_name: string; uses: number }> {
    return countToolUsesRows(this.db, filters);
  }

  /**
   * Record that an agent opened these observations, in the order its answer
   * returned them: append one observation_opens row each (sharing one read_id),
   * and in the same transaction add 1 to relevance_count and stamp
   * last_accessed_at_epoch as quick totals. Only the record, no scoring.
   * Touches no indexed or synced observation column, so no search trigger
   * fires and nothing is queued for sync. Returns observations updated.
   *
   * Never waits for a lock: while another connection holds the write lock this
   * throws SQLITE_BUSY at once instead of blocking the worker for the busy
   * timeout, and the caller drops this one record (rows and totals together).
   * The connection's busy timeout is restored before returning.
   */
  recordObservationAccess(ids: readonly number[], opened: ObservationOpenContext = {}): number {
    const unique = [...new Set(ids.filter(id => Number.isSafeInteger(id) && id > 0))];
    if (unique.length === 0) return 0;
    const at = opened.atEpochMs ?? Date.now();
    const readId = opened.readId ?? randomUUID();
    const optional = (value: string | null | undefined): string | null =>
      typeof value === 'string' && value.trim() ? value.trim() : null;
    const previous = (this.db.query('PRAGMA busy_timeout').get() as { timeout: number } | null)?.timeout ?? SQLITE_BUSY_TIMEOUT_MS;
    this.db.run('PRAGMA busy_timeout = 0');
    try {
      return this.db.transaction(() => {
        const existing = new Set((this.db.prepare(
          'SELECT id FROM observations WHERE id IN (SELECT value FROM json_each(?))',
        ).all(JSON.stringify(unique)) as Array<{ id: number }>).map(row => row.id));
        const insert = this.db.prepare(`
          INSERT INTO observation_opens
            (observation_id, opened_at_epoch, read_id, position, content_session_id, project, platform_source, agent_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        let position = 0;
        for (const id of unique) {
          if (!existing.has(id)) continue;
          insert.run(id, at, readId, position++, optional(opened.contentSessionId), optional(opened.project),
            optional(opened.platformSource), optional(opened.agentId));
        }
        return this.db.prepare(`
          UPDATE observations
          SET relevance_count = COALESCE(relevance_count, 0) + 1,
              last_accessed_at_epoch = ?
          WHERE id IN (SELECT value FROM json_each(?))
        `).run(at, JSON.stringify(unique)).changes;
      }).immediate();
    } finally {
      this.db.run(`PRAGMA busy_timeout = ${Number.isSafeInteger(previous) && previous >= 0 ? previous : SQLITE_BUSY_TIMEOUT_MS}`);
    }
  }

  getObservationsByIds(
    ids: number[],
    options: SearchProjectScope & { orderBy?: 'date_desc' | 'date_asc' | 'relevance'; limit?: number; platformSource?: string; type?: string | string[]; concepts?: string | string[]; files?: string | string[]; hasToolError?: boolean; omitMetadata?: boolean; branchScope?: BranchScope | null; excludeSuperseded?: boolean } = {}
  ): ObservationSearchResult[] {
    if (ids.length === 0) return [];

    const { orderBy = 'date_desc', platformSource, type, concepts, files, hasToolError, omitMetadata } = options;
    const limit = positiveIntegerRowLimit(options.limit);
    const preserveIdOrder = orderBy === 'relevance';
    const direction = orderBy === 'date_asc' ? 'ASC' : 'DESC';
    const orderClause = preserveIdOrder ? '' : `ORDER BY ${asMs('o.created_at_epoch')} ${direction}, o.id ${direction}`;
    const limitClause = limit && !preserveIdOrder ? 'LIMIT ?' : '';

    // Corpus builds can select more rows than SQLite permits bind parameters.
    // Keep one native ID membership query, with filters/order/limit applied once.
    const params: any[] = [JSON.stringify(ids)];
    const additionalConditions: string[] = [];
    if (options.excludeSuperseded) additionalConditions.push('o.superseded_by IS NULL');

    // Opening by id is never narrowed by the default exclusion (top of mind's records open by id).
    const scope = searchProjectScopeSql('o', { ...options, defaultExclusion: options.viewerSearch === true }, { includeMerged: true });
    if (scope) {
      additionalConditions.push(scope.sql);
      params.push(...scope.params);
    }

    const branchFilter = branchScopeSql('o.commit_sha', options.branchScope);
    if (branchFilter) {
      additionalConditions.push(branchFilter.sql);
      params.push(...branchFilter.params);
    }

    if (platformSource) {
      additionalConditions.push(`COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`);
      params.push(normalizePlatformSource(platformSource));
    }

    if (type) {
      if (Array.isArray(type)) {
        const typePlaceholders = type.map(() => '?').join(',');
        additionalConditions.push(`o.type IN (${typePlaceholders})`);
        params.push(...type);
      } else {
        additionalConditions.push('o.type = ?');
        params.push(type);
      }
    }

    if (concepts) {
      const conceptsList = Array.isArray(concepts) ? concepts : [concepts];
      // Legacy concepts may be plain strings or JSON strings.
      const conceptConditions = conceptsList.map(() =>
        `EXISTS (SELECT 1 FROM json_each(${CONCEPT_ARRAY_JSON_SQL}) WHERE type = 'text' AND value = ?)`
      );
      if (conceptConditions.length > 0) {
        params.push(...conceptsList);
        additionalConditions.push(`(${conceptConditions.join(' OR ')})`);
      }
    }

    if (files) {
      const filesList = Array.isArray(files) ? files : [files];
      // Imported non-array file metadata is absent evidence, as in SessionSearch.
      const fileArrayJson = (column: string): string =>
        `CASE WHEN json_valid(${column}) THEN CASE WHEN json_type(${column}) = 'array' THEN ${column} ELSE '[]' END ELSE '[]' END`;
      const fileConditions = filesList.map(() => {
        return `(EXISTS (SELECT 1 FROM json_each(${fileArrayJson('o.files_read')}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(${fileArrayJson('o.files_modified')}) WHERE type = 'text' AND replace(value, '\\', '/') LIKE ? ESCAPE '\\'))`;
      });
      if (fileConditions.length > 0) {
        filesList.forEach(file => {
          // Match SQLite search's separator normalization and literal LIKE escaping.
          const literal = file.replace(/\\/g, '/').replace(/[\\%_]/g, '\\$&');
          params.push(`%${literal}%`, `%${literal}%`);
        });
        additionalConditions.push(`(${fileConditions.join(' OR ')})`);
      }
    }

    if (hasToolError === true) {
      additionalConditions.push(toolErrorMetadataSqlPredicate('o'));
    }

    const whereClause = additionalConditions.length > 0
      ? `WHERE o.id IN (SELECT value FROM json_each(?)) AND ${additionalConditions.join(' AND ')}`
      : `WHERE o.id IN (SELECT value FROM json_each(?))`;
    if (limitClause) params.push(limit);

    const stmt = this.db.prepare(`
      SELECT o.*, s.platform_source
      FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      ${whereClause}
      ${orderClause}
      ${limitClause}
    `);

    const rows: ObservationSearchResult[] = (stmt.all(...params) as Array<ObservationSearchResult & { metadata?: unknown }>).map(row => {
      const { metadata, ...rest } = withObservationAttribution(row);
      return { ...rest, ...(!omitMetadata && { metadata }), ...projectToolErrorQualification(metadata) };
    });
    if (!preserveIdOrder) return rows;

    const rowMap = new Map(rows.map(r => [r.id, r]));
    const ordered = ids.map(id => rowMap.get(id)).filter((r): r is ObservationSearchResult => !!r);
    return limit ? ordered.slice(0, limit) : ordered;
  }

  getSummaryForSession(memorySessionId: string, platformSource?: string, projects?: string[]): SummaryDetailRow | null {
    const params: any[] = [memorySessionId];
    let platformClause = '';
    if (platformSource) {
      platformClause = `
        AND EXISTS (
          SELECT 1
          FROM sdk_sessions sdk
          WHERE sdk.memory_session_id = session_summaries.memory_session_id
            AND COALESCE(NULLIF(sdk.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?
        )
      `;
      params.push(normalizePlatformSource(platformSource));
    }

    const scope = projects ? projectScopeSql('session_summaries', projects, { includeMerged: true }) : null;
    if (scope) params.push(...scope.params);
    const stmt = this.db.prepare(`
      SELECT
        request, investigated, learned, completed, next_steps,
        files_read, files_edited, notes, prompt_number, created_at,
        created_at_epoch
      FROM session_summaries
      WHERE memory_session_id = ?
      ${platformClause}
      ${scope ? `AND ${scope.sql}` : ''}
      ORDER BY ${asMs('created_at_epoch')} DESC, id DESC
      LIMIT 1
    `);

    return (stmt.get(...params) as SummaryDetailRow | null) || null;
  }

  getSessionById(id: number): SdkSessionDetailRow | null {
    const stmt = this.db.prepare(`
      SELECT id, content_session_id, memory_session_id, project,
             COALESCE(platform_source, '${DEFAULT_PLATFORM_SOURCE}') as platform_source,
             user_prompt, custom_title, status,
             observed_model, observed_billing
      FROM sdk_sessions
      WHERE id = ?
      LIMIT 1
    `);

    return (stmt.get(id) as SdkSessionDetailRow | null) || null;
  }

  findSessionDbIdByContentSessionId(contentSessionId: string, platformSource: string): number | null {
    const row = this.db.prepare(`
      SELECT id
      FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
        AND content_session_id = ?
      LIMIT 1
    `).get(
      DEFAULT_PLATFORM_SOURCE,
      normalizePlatformSource(platformSource),
      contentSessionId,
    ) as { id: number } | null;

    return row?.id ?? null;
  }

  claimTelegramWrapup({
    platformSource,
    contentSessionId,
    project,
    routeKey,
    summaryCreatedAtEpoch,
  }: {
    platformSource: string;
    contentSessionId: string;
    project: string;
    routeKey: string;
    summaryCreatedAtEpoch: number;
  }): boolean {
    const claimedAtEpoch = Date.now();
    const result = this.db.prepare(`
      INSERT OR IGNORE INTO telegram_wrapups
      (platform_source, content_session_id, project, route_key, summary_created_at_epoch, status, claimed_at_epoch, sent_at_epoch)
      VALUES (?, ?, ?, ?, ?, 'claimed', ?, NULL)
    `).run(
      normalizePlatformSource(platformSource),
      contentSessionId,
      project,
      routeKey,
      summaryCreatedAtEpoch,
      claimedAtEpoch,
    );

    if (result.changes === 1) return true;

    // A process can die after recording its claim but before it attempts the
    // Telegram POST (or before it marks the result sent). Treat a long-held
    // claim as an abandoned lease, while sent rows remain permanent dedupe
    // records. The compare-and-set predicate lets only one racing recovery
    // caller reclaim the row.
    const reclaim = this.db.prepare(`
      UPDATE telegram_wrapups
      SET summary_created_at_epoch = ?, claimed_at_epoch = ?, sent_at_epoch = NULL
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
        AND claimed_at_epoch <= ?
    `).run(
      summaryCreatedAtEpoch,
      claimedAtEpoch,
      normalizePlatformSource(platformSource),
      contentSessionId,
      project,
      routeKey,
      claimedAtEpoch - TELEGRAM_WRAPUP_CLAIM_STALE_AFTER_MS,
    );

    return reclaim.changes === 1;
  }

  markTelegramWrapupSent({
    platformSource,
    contentSessionId,
    project,
    routeKey,
  }: {
    platformSource: string;
    contentSessionId: string;
    project: string;
    routeKey: string;
  }): void {
    this.db.prepare(`
      UPDATE telegram_wrapups
      SET status = 'sent', sent_at_epoch = ?
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(
      Date.now(),
      normalizePlatformSource(platformSource),
      contentSessionId,
      project,
      routeKey,
    );
  }

  releaseTelegramWrapupClaim({
    platformSource,
    contentSessionId,
    project,
    routeKey,
  }: {
    platformSource: string;
    contentSessionId: string;
    project: string;
    routeKey: string;
  }): void {
    this.db.prepare(`
      DELETE FROM telegram_wrapups
      WHERE platform_source = ?
        AND content_session_id = ?
        AND project = ?
        AND route_key = ?
        AND status = 'claimed'
    `).run(
      normalizePlatformSource(platformSource),
      contentSessionId,
      project,
      routeKey,
    );
  }

  /**
   * Record the observed IDE session's model id and billing posture (from the
   * Stop hook). Each field only overwrites when supplied, so a turn that could
   * not determine one of them keeps the previously stored value.
   */
  setSessionObservedMetadata(sessionDbId: number, observedModel?: string, observedBilling?: string): void {
    this.db.prepare(`
      UPDATE sdk_sessions
      SET observed_model = COALESCE(?, observed_model),
          observed_billing = COALESCE(?, observed_billing)
      WHERE id = ?
    `).run(observedModel || null, observedBilling || null, sessionDbId);
  }

  getSdkSessionsBySessionIds(memorySessionIds: string[], promptIds: number[] = []): {
    id: number;
    content_session_id: string;
    memory_session_id: string;
    project: string;
    platform_source: string;
    user_prompt: string;
    custom_title: string | null;
    started_at: string;
    started_at_epoch: number;
    completed_at: string | null;
    completed_at_epoch: number | null;
    status: string;
  }[] {
    if (memorySessionIds.length === 0 && promptIds.length === 0) return [];

    // Memory and prompt references share a 500-binding budget. Deduplicate
    // both references and returned rows; one parent can span many chunks.
    const references: Array<string | number> = [...new Set(memorySessionIds), ...new Set(promptIds)];
    const sessions = new Map<number, ReturnType<SessionStore['getSdkSessionsBySessionIds']>[number]>();
    for (let offset = 0; offset < references.length; offset += 500) {
      const batch = references.slice(offset, offset + 500);
      const memoryIds = batch.filter((id): id is string => typeof id === 'string');
      const prompts = batch.filter((id): id is number => typeof id === 'number');
      const conditions: string[] = [];
      if (memoryIds.length) conditions.push(`memory_session_id IN (${memoryIds.map(() => '?').join(',')})`);
      if (prompts.length) conditions.push(`id IN (SELECT session_db_id FROM user_prompts WHERE id IN (${prompts.map(() => '?').join(',')}))`);
      const stmt = this.db.prepare(`
        SELECT id, content_session_id, memory_session_id, project,
               COALESCE(platform_source, '${DEFAULT_PLATFORM_SOURCE}') as platform_source,
               user_prompt, custom_title,
               started_at, started_at_epoch, completed_at, completed_at_epoch, status
        FROM sdk_sessions
        WHERE ${conditions.join(' OR ')}
        ORDER BY started_at_epoch DESC
      `);
      for (const row of stmt.all(...batch) as ReturnType<SessionStore['getSdkSessionsBySessionIds']>) sessions.set(row.id, row);
    }
    return [...sessions.values()].sort((a, b) => epochMs(b.started_at_epoch) - epochMs(a.started_at_epoch) || b.id - a.id);
  }

  /**
   * The session's current persisted prompt number, including gaps from partial imports.
   * `createdAtOrBeforeEpochMs` answers "which prompt was current at that
   * moment" instead — for an event that happened earlier than it is being
   * ingested (a hook spool entry drained after an outage).
   *
   * Private-turn anchors (v77) count too: a fully-private turn saves no
   * `user_prompts` row, but a tool use during it must resolve to the anchor
   * so its output is suppressed, and the next legacy or native-id turn must
   * be numbered after it. Under the same at-or-before bound, the larger of
   * the two maxima wins.
   *
   * `includePrivateTurns: false` counts the recorded turns only. A caller that
   * attributes an event to a turn (a summary) uses it when it has no event
   * time: without a moment there is no answer to "which turn was current", and
   * a Stop that lands after a later private turn would otherwise be filed
   * under that private turn and dropped.
   */
  getPromptNumberFromUserPrompts(
    contentSessionId: string,
    sessionDbId?: number,
    createdAtOrBeforeEpochMs?: number,
    options: { includePrivateTurns?: boolean } = {},
  ): number {
    const resolvedSessionDbId = this.resolvePromptSessionDbId(contentSessionId, sessionDbId);
    const sessionClause = resolvedSessionDbId !== null ? 'session_db_id = ?' : 'content_session_id = ?';
    const sessionParam = resolvedSessionDbId !== null ? resolvedSessionDbId : contentSessionId;
    let count: number;
    // The cutoff can come from a stored row, so it gets the same unit rule as the
    // rows it is compared with. A seconds cutoff would match no turn at all, and a
    // private turn's output would then pass the privacy check.
    if (createdAtOrBeforeEpochMs !== undefined && createdAtOrBeforeEpochMs < MILLIS_EPOCH_FLOOR) {
      createdAtOrBeforeEpochMs *= 1000;
    }
    if (createdAtOrBeforeEpochMs !== undefined) {
      const result = this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${sessionClause} AND ${asMs('created_at_epoch')} <= ?
      `).get(sessionParam, createdAtOrBeforeEpochMs) as { count: number };
      count = result.count;
    } else {
      const result = this.db.prepare(`
        SELECT COALESCE(MAX(prompt_number), 0) as count FROM user_prompts WHERE ${sessionClause}
      `).get(sessionParam) as { count: number };
      count = result.count;
    }
    if (resolvedSessionDbId !== null && options.includePrivateTurns !== false) {
      // Anchors are keyed by session_db_id only; a session this resolver
      // cannot name cannot hold one.
      const anchored = createdAtOrBeforeEpochMs !== undefined
        ? this.db.prepare(`SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ? AND ${asMs('created_at_epoch')} <= ?`)
          .get(resolvedSessionDbId, createdAtOrBeforeEpochMs)
        : this.db.prepare('SELECT COALESCE(MAX(prompt_number), 0) as count FROM private_prompt_turns WHERE session_db_id = ?')
          .get(resolvedSessionDbId);
      count = Math.max(count, (anchored as { count: number }).count);
    }
    return count;
  }

  /**
   * Anchor a fully-private turn (v77). Computes the turn's number inside an
   * immediate transaction, reuses an existing anchor with the same event time
   * (a hook retry re-sends the same turn), and returns the anchored number.
   * `occurredAtEpochMs` of null or a non-finite value falls back to now: the
   * at-or-before bound still resolves the turn's own tool uses, which arrive
   * after this call.
   */
  savePrivatePromptTurn(contentSessionId: string, sessionDbId: number, occurredAtEpochMs: number | null | undefined): number {
    return this.db.transaction(() => {
      const at = occurredAtEpochMs !== null && occurredAtEpochMs !== undefined
        && Number.isSafeInteger(occurredAtEpochMs) && occurredAtEpochMs > 0
        ? occurredAtEpochMs
        : Date.now();
      const reused = this.db.prepare('SELECT prompt_number FROM private_prompt_turns WHERE session_db_id = ? AND created_at_epoch = ?')
        .get(sessionDbId, at) as { prompt_number: number } | undefined;
      if (reused) return reused.prompt_number;
      const promptNumber = this.getPromptNumberFromUserPrompts(contentSessionId, sessionDbId) + 1;
      this.db.prepare('INSERT OR IGNORE INTO private_prompt_turns(session_db_id, prompt_number, created_at_epoch) VALUES (?, ?, ?)')
        .run(sessionDbId, promptNumber, at);
      const row = this.db.prepare('SELECT COALESCE(MAX(prompt_number), 0) as n FROM private_prompt_turns WHERE session_db_id = ?')
        .get(sessionDbId) as { n: number };
      return row.n;
    }).immediate();
  }

  /**
   * Whether a private-turn anchor (v77) sits after prompt `promptNumber` in
   * this session. Only then can a legacy same-text re-ask that dedupes onto
   * that row have its tool uses resolve to a newer private anchor.
   */
  hasPrivatePromptTurnAfter(sessionDbId: number, promptNumber: number): boolean {
    return this.db.prepare('SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number > ? LIMIT 1')
      .get(sessionDbId, promptNumber) !== null;
  }

  /**
   * The newest turn boundary this session has recorded: the larger of the
   * newest `user_prompts` row's time and the newest private-turn anchor's
   * time, or null when the session has neither. A legacy re-ask whose source
   * time is strictly newer than this boundary is a genuine new turn, not a
   * retry of an already-recorded one. Returned in milliseconds, normalizing
   * legacy seconds rows.
   */
  latestPromptTurnBoundaryAt(sessionDbId: number): number | null {
    const row = this.db.prepare(`
      SELECT MAX(at) AS at FROM (
        SELECT MAX(${asMs('created_at_epoch')}) AS at FROM user_prompts WHERE session_db_id = ?
        UNION ALL
        SELECT MAX(${asMs('created_at_epoch')}) AS at FROM private_prompt_turns WHERE session_db_id = ?
      )
    `).get(sessionDbId, sessionDbId) as { at: number | null };
    return row?.at ?? null;
  }

  /** What the main thread of one host's session was asked, or null when that host has no such session. */
  getMainThreadPrompts(contentSessionId: string, platformSource: string): ThreadPromptHistory | null {
    const sessionDbId = this.resolvePromptSessionDbId(contentSessionId, undefined, platformSource);
    return sessionDbId === null ? null : getMainThreadPromptHistory(this.db, sessionDbId);
  }

  getLatestPromptTextFromUserPrompts(contentSessionId: string, sessionDbId?: number): string | null {
    const resolvedSessionDbId = this.resolvePromptSessionDbId(contentSessionId, sessionDbId);
    const whereClause = resolvedSessionDbId !== null ? 'session_db_id = ?' : 'content_session_id = ?';
    const param = resolvedSessionDbId !== null ? resolvedSessionDbId : contentSessionId;
    const result = this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE ${whereClause}
        AND prompt_text IS NOT NULL
        AND length(trim(prompt_text)) > 0
      ORDER BY prompt_number DESC, created_at_epoch DESC
      LIMIT 1
    `).get(param) as { prompt_text: string } | undefined;
    return result?.prompt_text ?? null;
  }

  /**
   * Epoch ms of this device's newest user prompt or captured tool use, or null
   * when the database holds neither. It is the auto-updater's durable "quiet"
   * signal (src/services/auto-update/auto-update-check.ts
   * isWorkerQuietBySignals): every host's prompts are saved to user_prompts
   * (SessionRoutes) and every captured tool use to tool_uses (the one
   * choke point in http/shared.ts), and unlike the in-memory session map it
   * survives a worker restart.
   *
   * Prompts synced from another device (origin_device_id set by SyncApply) are
   * activity on that device, so they are left out; tool_uses is never synced.
   * Each half reads its created_at_epoch index from the newest end in each
   * epoch-unit range (idx_user_prompts_created, idx_tool_uses_created_at_epoch),
   * normalizing legacy seconds, and the prompt half stops at the first local
   * row. So it is quick when the newest prompt is local, and otherwise steps
   * past every synced prompt newer than the newest local one: the cost grows
   * with that count, with no fixed worst case.
   * Measured 2026-11-08 with bun:sqlite on an in-memory database holding
   * 200,000 tool uses: 0.01 ms when the newest prompt is local; 35 ms past
   * 200,000 synced prompts, 90 ms past 500,000 and 176 ms past 1,000,000 (a
   * second measurement of 1,000,000 synced prompts and no local one: 256 ms).
   * The auto-updater calls it at most twice per hourly tick.
   */
  getNewestCapturedActivityEpoch(): number | null {
    const row = this.db.prepare(`
      SELECT MAX(newest) AS newest FROM (
        SELECT MAX(created_at_epoch) AS newest FROM user_prompts
          WHERE origin_device_id IS NULL AND created_at_epoch >= ${MILLIS_EPOCH_FLOOR}
        UNION ALL
        SELECT MAX(created_at_epoch) * 1000 AS newest FROM user_prompts
          WHERE origin_device_id IS NULL AND created_at_epoch < ${MILLIS_EPOCH_FLOOR}
        UNION ALL
        SELECT MAX(created_at_epoch) AS newest FROM tool_uses
          WHERE created_at_epoch >= ${MILLIS_EPOCH_FLOOR}
        UNION ALL
        SELECT MAX(created_at_epoch) * 1000 AS newest FROM tool_uses
          WHERE created_at_epoch < ${MILLIS_EPOCH_FLOOR}
      )
    `).get() as { newest: number | null } | null;
    return row?.newest ?? null;
  }

  createSDKSession(
    contentSessionId: string,
    project: string,
    userPrompt: string,
    customTitle?: string,
    platformSource?: string,
    /** When the event creating or resolving the session happened at its source; see isBeforeSessionDeletion. */
    eventOccurredAtEpochMs?: number | null,
  ): number {
    // Stamped before the deletion preflight: the insert trigger relies on it.
    const now = new Date();
    const nowEpoch = now.getTime();
    const normalizedPlatformSource = platformSource ? normalizePlatformSource(platformSource) : DEFAULT_PLATFORM_SOURCE;
    if (this.isBeforeSessionDeletion(normalizedPlatformSource, contentSessionId, eventOccurredAtEpochMs)) {
      throw new Error('session_deleted');
    }
    const storedUserPrompt = normalizeStoredPromptText(userPrompt);
    if (customTitle) {
      this.validateSetTitleMutation(contentSessionId, normalizedPlatformSource, customTitle);
    }

    // The title has no independently synced session row: its outbox mutation
    // is the only way another device learns it. Commit both together so a
    // failed enqueue cannot leave a filled title that retries will skip.
    return this.db.transaction(() => {
      const existing = this.db.prepare(`
        SELECT id, platform_source
        FROM sdk_sessions
        WHERE COALESCE(NULLIF(platform_source, ''), ?) = ?
          AND content_session_id = ?
      `).get(DEFAULT_PLATFORM_SOURCE, normalizedPlatformSource, contentSessionId) as { id: number; platform_source: string | null } | undefined;

      if (existing) {
        if (project) {
          // 'unknown' is the placeholder ingest paths register when a payload has
          // no cwd (#4772); a later init with the real project must repair it, but
          // a real project is never demoted back to the placeholder. 'unknown' is
          // also a legitimate path-mode project name — a non-git checkout literally
          // named `unknown` resolves to it (#4774 review) — so only repair rows
          // that provably hold the placeholder: every ingest/init path that
          // resolves a real cwd also records it via setSessionCwd (first-write-wins,
          // guarded on cwd IS NULL), so a stored 'unknown' with a NULL cwd can only
          // come from a no-cwd payload.
          this.db.prepare(`
            UPDATE sdk_sessions SET project = ?
            WHERE id = ? AND (project IS NULL OR project = '' OR (project = 'unknown' AND cwd IS NULL))
          `).run(project, existing.id);
        }
        // A tool-first init persists the placeholder; the first real prompt repairs it.
        // Real prompts are never overwritten by later real prompts.
        if (storedUserPrompt && storedUserPrompt !== MEDIA_PROMPT_PLACEHOLDER) {
          this.db.prepare(`
            UPDATE sdk_sessions SET user_prompt = ?
            WHERE id = ? AND (user_prompt IS NULL OR user_prompt = '' OR user_prompt = ?)
          `).run(storedUserPrompt, existing.id, MEDIA_PROMPT_PLACEHOLDER);
        }
        if (customTitle) {
          // SELECT-then-UPDATE, never a decision on `.run().changes`
          // (bun:sqlite reports unreliable `changes` after RETURNING statements
          // on this connection — see the note in SyncApply.applySetTitle). The
          // set_title op is emitted only when the NULL-guarded fill actually
          // landed, mirroring what replicas will apply.
          const current = this.db.prepare(
            'SELECT custom_title FROM sdk_sessions WHERE id = ?'
          ).get(existing.id) as { custom_title: string | null } | undefined;
          if (current && current.custom_title === null) {
            this.db.prepare(`
              UPDATE sdk_sessions SET custom_title = ?
              WHERE id = ? AND custom_title IS NULL
            `).run(customTitle, existing.id);
            this.enqueueSetTitleOp(contentSessionId, normalizedPlatformSource, customTitle);
          }
        }
        return existing.id;
      }

      const result = this.db.prepare(`
        INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title, started_at, started_at_epoch, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
      `).run(contentSessionId, project, normalizedPlatformSource, storedUserPrompt, customTitle || null, now.toISOString(), nowEpoch);

      if (customTitle) {
        this.enqueueSetTitleOp(contentSessionId, normalizedPlatformSource, customTitle);
      }

      return Number(result.lastInsertRowid);
    }).immediate();
  }

  // First write wins: cwd drifts when the agent `cd`s into a subdirectory, and
  // the launch directory is the one that identifies the repo. The key source
  // (how the session's project key was derived from that checkout) is recorded
  // in the same write, so the two always describe the same resolution.
  setSessionCwd(sessionDbId: number, cwd: string, projectKeySource?: ProjectKeySource | null): void {
    if (!cwd.trim()) return;
    this.db.prepare(
      'UPDATE sdk_sessions SET cwd = ?, project_key_source = ? WHERE id = ? AND cwd IS NULL'
    ).run(cwd, projectKeySource ?? null, sessionDbId);
  }

  /** The checkout the session was launched in, or null when none was recorded. */
  getSessionCwd(sessionDbId: number): string | null {
    const row = this.db.prepare('SELECT cwd FROM sdk_sessions WHERE id = ?').get(sessionDbId) as
      | { cwd: string | null }
      | null;
    return row?.cwd ?? null;
  }

  /**
   * Whether this computer recorded the conversation a work-view conversation key names, and the checkout it was
   * launched in (null when none was recorded). Served by the unique index ux_sdk_sessions_platform_content.
   */
  getRecordedFolderForConversation(platformSource: string, contentSessionId: string): { sessionIsRecorded: boolean; recordedFolder: string | null } {
    const row = this.db.prepare('SELECT cwd FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?')
      .get(platformSource, contentSessionId) as { cwd: string | null } | null | undefined;
    if (!row) return { sessionIsRecorded: false, recordedFolder: null };
    return { sessionIsRecorded: true, recordedFolder: row.cwd ?? null };
  }

  /**
   * Custom-title mutation op (plan Phase 3 task 2). sdk_sessions rows do not
   * sync, so there is no sync_rev to bump and no synced_at to null — the
   * title travels ONLY as a set_title mutation op. Per the SyncApply REV
   * MINTING RULES, set_title always emits rev 1 (rev is not consulted on
   * apply; titles converge by hub-log order plus parking), and the target is
   * the (platform_source, content_session_id) identity because no
   * memory_session_id is registered at session-creation time.
   */
  private enqueueSetTitleOp(contentSessionId: string, platformSource: string, customTitle: string): void {
    const mutation = this.validateSetTitleMutation(contentSessionId, platformSource, customTitle);
    this.enqueueMutationOp('1', mutation);
  }

  private validateSetTitleMutation(
    contentSessionId: string,
    platformSource: string,
    customTitle: string,
  ): CanonicalMutation {
    const mutation: CanonicalMutation = {
      op: 'set_title',
      target: { content_session_id: contentSessionId, platform_source: platformSource },
      fields: { custom_title: customTitle },
    };
    validateCanonicalMutation(mutation);
    return mutation;
  }

  /** Notify only at an owned commit boundary. A caller already inside a
   * transaction must announce its whole committed operation after it returns;
   * publishing here could otherwise expose a prompt that later rolls back. */
  private promptCommitted(reason: string, sessionDbId: number | null, id: number): void {
    if (this.db.inTransaction) return;
    this.notifySearchDocumentSaved('prompt', id);
    const session = sessionDbId === null ? null : this.db.prepare('SELECT project FROM sdk_sessions WHERE id = ?')
      .get(sessionDbId) as { project: string } | null;
    emitContextInvalidation(session ? { projects: [session.project] } : 'all', reason, 'additive', { kinds: ['prompt'] });
  }

  /**
   * `createdAtEpoch` is for a prompt ingested after it was said (a hook
   * spool entry): it is dated when the producer saw it, so observations
   * spooled after it are attributed to it. Omitted, it is now.
   */
  saveUserPrompt(contentSessionId: string, promptNumber: number, promptText: string, sessionDbId?: number, nativePromptId?: string, nativePromptHash?: string, createdAtEpoch?: number, submittedByAgentId?: string): number {
    const now = new Date(createdAtEpoch ?? Date.now());
    const nowEpoch = now.getTime();
    const storedPromptText = normalizeStoredPromptText(promptText);
    const resolvedSessionDbId = this.resolvePromptSessionDbId(contentSessionId, sessionDbId);

    const stmt = this.db.prepare(`
      INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch, native_prompt_id, native_prompt_hash, submitted_by_agent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(resolvedSessionDbId, contentSessionId, promptNumber, storedPromptText, now.toISOString(), nowEpoch, nativePromptId ?? null, nativePromptHash ?? null, submittedByAgentId ?? null);
    const id = Number(result.lastInsertRowid);
    this.promptCommitted('saveUserPrompt', resolvedSessionDbId, id);
    return id;
  }

  /** The worker may have committed a Codex submit even if its reply timed out.
   * Check the exact row chosen for the event, never an older public prompt. */
  hasNativePrompt(sessionDbId: number, promptNumber: number, nativePromptId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM user_prompts
      WHERE session_db_id = ? AND prompt_number = ? AND native_prompt_id = ?`)
      .get(sessionDbId, promptNumber, nativePromptId);
  }

  // OpenCode uses the same message ID in live events and the local transcript.
  // Keep the original row's provenance: a transcript-only prompt is not a live submission.
  private localOpenCodePrompt(sessionDbId: number, key: string) {
    return this.db.prepare(`SELECT p.id, p.prompt_number, p.native_prompt_hash
      FROM user_prompts p JOIN sdk_sessions s ON s.id = p.session_db_id
      WHERE p.session_db_id = ? AND p.native_prompt_id = ? AND p.origin_device_id IS NULL
        AND s.platform_source = 'opencode'`).get(sessionDbId, key) as
      { id: number; prompt_number: number; native_prompt_hash: string | null } | null;
  }

  private nativePromptHash(text: string): string {
    return createHash('sha256').update(stripMemoryTags(text).trim()).digest('hex');
  }

  /** The native key claims one prompt atomically, including across worker restarts.
   * Equal text with a different key is a new real turn. No time window applies.
   * It is scoped by the DB session (platform_source + content_session_id).
   */
  saveNativeUserPrompt(contentSessionId: string, sessionDbId: number, nativePromptId: string, promptText: string, identityPromptText = promptText,
    options: { createdAtEpoch?: number; reopenSession?: boolean; submittedByAgentId?: string } = {}): {
    id: number; promptNumber: number; duplicate: boolean;
  } {
    if (!nativePromptId || nativePromptId.length > 256 || /[\s\x00-\x1f\x7f]/.test(nativePromptId)) {
      throw new Error('Invalid native prompt identity');
    }
    const text = normalizeStoredPromptText(promptText);
    // Compare the entire cleaned ask, before storage/HTTP truncation. Equal
    // 4,000-character previews must not hide different bodies on a stale retry.
    const promptHash = this.nativePromptHash(identityPromptText);
    const result = this.db.transaction(() => {
      const receipt = this.db.prepare(`SELECT id, prompt_number, native_prompt_hash FROM user_prompts
        WHERE session_db_id = ? AND native_prompt_id = ?`).get(sessionDbId, nativePromptId) as
        { id: number; prompt_number: number; native_prompt_hash: string | null } | null;
      const existing = receipt ?? (nativePromptId.startsWith('msg_')
        ? this.localOpenCodePrompt(sessionDbId, `transcript:${nativePromptId}`) : null);
      if (existing) {
        if (existing.native_prompt_hash !== promptHash) throw new Error('Native prompt identity was reused with different text');
        return { id: existing.id, promptNumber: existing.prompt_number, duplicate: true };
      }
      const promptNumber = this.getPromptNumberFromUserPrompts(contentSessionId, sessionDbId) + 1;
      if (options.reopenSession !== false) this.reopenCompletedSession(sessionDbId);
      const id = this.saveUserPrompt(contentSessionId, promptNumber, text, sessionDbId, nativePromptId, promptHash,
        options.createdAtEpoch, options.submittedByAgentId);
      return { id, promptNumber, duplicate: false };
    }).immediate();
    if (!result.duplicate) this.promptCommitted('saveNativeUserPrompt', sessionDbId, result.id);
    return result;
  }

  /**
   * A prompt read back from an agent's own transcript (setup prompt import).
   * It joins the session claude-mem's hooks recorded for the same conversation,
   * keeps the transcript's time, and never reopens a finished session.
   *
   * Two copies of one prompt count once:
   * - a re-scan finds the transcript's native key (`transcript:` prefix + the
   *   agent's message id, compared with its SHA-256 by saveNativeUserPrompt);
   * - an OpenCode hook with a message ID matches that exact message, regardless of time;
   * - a hook-recorded row without a shared key is matched by session,
   *   stored text (or one of `hookTextVariants`, e.g. a slash command's short
   *   form) and the nearest time within `hookMatchWindowMs`. Each hook row is
   *   claimed by one transcript prompt at most (`claimedHookRowIds`), so a
   *   prompt typed twice is still two prompts.
   * A prompt that is entirely private stores nothing.
   */
  importTranscriptUserPrompt(prompt: {
    platformSource: string; contentSessionId: string; project: string;
    nativePromptId: string; promptText: string; createdAtEpoch: number;
    hookTextVariants?: string[]; hookMatchWindowMs: number; claimedHookRowIds: Set<number>;
  }): { reason: 'new' | 'already-imported' | 'recorded-by-hook' | 'private' | 'deleted'; hookRowId?: number; promptRowId?: number } {
    const text = normalizeStoredPromptText(prompt.promptText);
    if (!text) return { reason: 'private' };
    const platformSource = normalizePlatformSource(prompt.platformSource);
    // A resumed conversation has a new session row, but its old transcript
    // still contains the asks the owner deleted. Only later source times return.
    const transcriptId = `transcript:${prompt.nativePromptId}`;
    if (this.isBeforeSessionDeletion(platformSource, prompt.contentSessionId, prompt.createdAtEpoch)
      || this.db.prepare(`SELECT 1 FROM workspace_prompt_sources WHERE platform_source = ? AND content_session_id = ?
        AND transcript_id = ? AND prompt_row_id IS NULL`).get(platformSource, prompt.contentSessionId, transcriptId)) {
      return { reason: 'deleted' };
    }
    const session = this.db.prepare(`SELECT id FROM sdk_sessions
      WHERE COALESCE(NULLIF(platform_source, ''), ?) = ? AND content_session_id = ?`)
      .get(DEFAULT_PLATFORM_SOURCE, platformSource, prompt.contentSessionId) as { id: number } | null;
    let sessionDbId = session?.id;
    const nativePromptId = transcriptId;
    // A replay already owns its native row. It must not claim a nearby hook
    // row belonging to another turn; saveNativeUserPrompt below still checks
    // the replay's full-text hash before reporting it as already imported.
    const alreadyImported = sessionDbId !== undefined && this.db.prepare(`SELECT id, native_prompt_hash FROM user_prompts
      WHERE session_db_id = ? AND native_prompt_id = ?`).get(sessionDbId, nativePromptId) as
      { id: number; native_prompt_hash: string | null } | null;
    // Older OpenCode imports omitted line comments. Only accept the reader's
    // exact old spelling for this transcript ID, never a different live body.
    if (alreadyImported && platformSource === 'opencode' &&
      prompt.hookTextVariants?.some(variant => this.nativePromptHash(variant) === alreadyImported.native_prompt_hash)) {
      return { reason: 'already-imported', promptRowId: alreadyImported.id };
    }
    if (sessionDbId !== undefined && !alreadyImported) {
      if (platformSource === 'opencode' && prompt.nativePromptId.startsWith('msg_')) {
        const live = this.localOpenCodePrompt(sessionDbId, prompt.nativePromptId);
        if (live) {
          // A later OpenCode hook can edit the text before the transcript is written.
          // Match the message ID without replacing what the live hook captured.
          prompt.claimedHookRowIds.add(live.id);
          return { reason: 'recorded-by-hook', hookRowId: live.id };
        }
      }
      const texts = [text, ...(prompt.hookTextVariants ?? []).map(normalizeStoredPromptText).filter(Boolean)];
      const hookRows = this.db.prepare(`SELECT id, created_at_epoch FROM user_prompts
        WHERE session_db_id = ? AND origin_device_id IS NULL
          AND (native_prompt_id IS NULL OR (? = 'codex' AND native_prompt_id GLOB 'codex-turn:*'))
          AND prompt_text IN (${texts.map(() => '?').join(', ')})
          AND ABS(${asMs('created_at_epoch')} - ?) <= ?
        ORDER BY ABS(${asMs('created_at_epoch')} - ?), id`)
        .all(sessionDbId, platformSource, ...texts, prompt.createdAtEpoch, prompt.hookMatchWindowMs, prompt.createdAtEpoch) as Array<{ id: number }>;
      const hookRow = hookRows.find(row => !prompt.claimedHookRowIds.has(row.id));
      if (hookRow) {
        prompt.claimedHookRowIds.add(hookRow.id);
        return { reason: 'recorded-by-hook', hookRowId: hookRow.id };
      }
    } else if (sessionDbId === undefined) {
      // The tagged user_prompts row is the local source for this opening.
      // Copying it onto the session loses its import origin during publication.
      const at = new Date(prompt.createdAtEpoch).toISOString();
      const inserted = this.db.prepare(`INSERT INTO sdk_sessions
        (content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch, completed_at, completed_at_epoch, status)
        VALUES (?, NULL, ?, ?, NULL, ?, ?, ?, ?, 'completed')`)
        .run(prompt.contentSessionId, prompt.project, platformSource, at, prompt.createdAtEpoch, at, prompt.createdAtEpoch);
      sessionDbId = Number(inserted.lastInsertRowid);
    }
    const result = this.saveNativeUserPrompt(prompt.contentSessionId, sessionDbId, nativePromptId,
      prompt.promptText, prompt.promptText, { createdAtEpoch: prompt.createdAtEpoch, reopenSession: false });
    return { reason: result.duplicate ? 'already-imported' : 'new', promptRowId: result.id };
  }

  /** An explicit workspace import authorizes exactly the validated native turn for the connected account. */
  importWorkspaceSyncPrompt(prompt: Parameters<SessionStore['importTranscriptUserPrompt']>[0], account: string): number | null {
    if (!account.trim()) throw new Error('A connected Cloud Sync account is required');
    let inserted = false;
    const savedId = this.db.transaction(() => {
      const result = this.importTranscriptUserPrompt(prompt);
      inserted = result.reason === 'new';
      const id = result.promptRowId ?? result.hookRowId;
      if (id === undefined) return null;
      const row = this.db.prepare(`SELECT workspace_sync_account, origin_device_id FROM user_prompts
        WHERE id = ?`).get(id) as { workspace_sync_account: string | null; origin_device_id: string | null };
      if (row.origin_device_id !== null) return null;
      this.db.prepare(`INSERT OR IGNORE INTO workspace_prompt_sources
        (platform_source, content_session_id, transcript_id, prompt_row_id) VALUES (?, ?, ?, ?)`)
        .run(normalizePlatformSource(prompt.platformSource), prompt.contentSessionId, `transcript:${prompt.nativePromptId}`, id);
      if (row.workspace_sync_account === account) return id;
      if (row.workspace_sync_account !== null) throw new Error('This prompt was approved for a different Cloud Sync account');
      // Even a positive pre-launch stamp may describe a local-only baseline. Request the normal
      // idempotent push once, then preserve later acknowledgments on repeated setup runs.
      this.db.prepare(`UPDATE user_prompts SET workspace_sync_account = ?,
        synced_at = CASE WHEN synced_at < 0 THEN synced_at ELSE NULL END WHERE id = ?`).run(account, id);
      this.db.prepare("DELETE FROM sync_launch_exclusions WHERE kind = 'prompt' AND origin_local_id = ?").run(String(id));
      return id;
    }).immediate();
    if (inserted && savedId !== null) this.notifySearchDocumentSaved('prompt', savedId);
    return savedId;
  }

  /** Only the normal validated push acknowledgment stamps an approved, previously queued native row. */
  workspacePromptSyncCounts(ids: ReadonlySet<number>): { queued: number; confirmed: number; failed: number } {
    const counts = this.db.prepare(`SELECT count(*) FILTER (WHERE synced_at IS NULL) AS queued,
      count(*) FILTER (WHERE synced_at > 0) AS confirmed FROM user_prompts
      WHERE id IN (SELECT value FROM json_each(?)) AND origin_device_id IS NULL
        AND workspace_sync_account IS NOT NULL`).get(JSON.stringify([...ids])) as { queued: number; confirmed: number };
    return { ...counts, failed: ids.size - counts.queued - counts.confirmed };
  }

  /** Prompts claude-mem's hooks recorded since `sinceEpochMs` (everything the transcript import did not write). */
  listHookRecordedPrompts(sinceEpochMs: number): Array<{
    id: number; platformSource: string; contentSessionId: string; project: string; cwd: string | null; promptText: string; createdAtEpoch: number;
  }> {
    // user_prompts.created_at_epoch holds seconds on legacy rows and milliseconds
    // on current rows. Probe each unit range so the epoch index still serves the
    // window, then normalize the returned instant and ordering.
    return this.db.prepare(`SELECT up.id, COALESCE(NULLIF(s.platform_source, ''), ?) AS platformSource,
        s.content_session_id AS contentSessionId, s.project, s.cwd, up.prompt_text AS promptText,
        ${asMs('up.created_at_epoch')} AS createdAtEpoch
      FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id
      WHERE (up.created_at_epoch >= ${MILLIS_EPOCH_FLOOR} AND up.created_at_epoch >= ?
        OR up.created_at_epoch < ${MILLIS_EPOCH_FLOOR} AND up.created_at_epoch >= ?)
        AND s.project != ?
        AND (up.native_prompt_id IS NULL OR up.native_prompt_id NOT LIKE 'transcript:%')
      ORDER BY ${asMs('up.created_at_epoch')}, up.id`)
      .all(DEFAULT_PLATFORM_SOURCE, sinceEpochMs, sinceEpochMs / 1000, OBSERVER_SESSIONS_PROJECT) as Array<{
        id: number; platformSource: string; contentSessionId: string; project: string; cwd: string | null; promptText: string; createdAtEpoch: number;
      }>;
  }

  /** Every observation's token fields, streamed in id order (setup Token Savings feeds them to calculateTokenEconomics). */
  streamObservationTokenFields(): Iterable<{
    title: string | null; subtitle: string | null; narrative: string | null; facts: string | null; discovery_tokens: number | null;
  }> {
    return streamRows(this.db.prepare(`SELECT title, subtitle, narrative, facts, discovery_tokens FROM observations ORDER BY id`)) as Iterable<{
      title: string | null; subtitle: string | null; narrative: string | null; facts: string | null; discovery_tokens: number | null;
    }>;
  }

  /**
   * The prompt text saved for a turn, or null when the session has no row for
   * that number (the #2794 absent-row case — not a privacy signal).
   *
   * An anchored private turn (v77) returns '': there is no `user_prompts` row
   * by design, but the turn is genuinely private, so every reader must take
   * the entirely-private branch (PrivacyCheckValidator suppresses the turn's
   * tool output; the work-state gate stops reading a previous public prompt)
   * instead of the absent-row branch that ingests anyway.
   */
  getUserPrompt(contentSessionId: string, promptNumber: number, sessionDbId?: number): string | null {
    const resolvedSessionDbId = this.resolvePromptSessionDbId(contentSessionId, sessionDbId);
    if (resolvedSessionDbId !== null) {
      const result = this.db.prepare(`
        SELECT prompt_text
        FROM user_prompts
        WHERE session_db_id = ? AND prompt_number = ?
        LIMIT 1
      `).get(resolvedSessionDbId, promptNumber) as { prompt_text: string } | undefined;
      if (result) return result.prompt_text;
      const anchored = this.db.prepare('SELECT 1 FROM private_prompt_turns WHERE session_db_id = ? AND prompt_number = ?')
        .get(resolvedSessionDbId, promptNumber);
      return anchored ? '' : null;
    }

    const stmt = this.db.prepare(`
      SELECT prompt_text
      FROM user_prompts
      WHERE content_session_id = ? AND prompt_number = ?
      LIMIT 1
    `);

    const result = stmt.get(contentSessionId, promptNumber) as { prompt_text: string } | undefined;
    if (result) return result.prompt_text;
    // This resolver cannot name the session, and anchors live on one, so an
    // anchored number is out of reach here: the absent-row answer stands.
    return null;
  }

  // #3038 — resolve the dedup knobs from settings.json (env overrides apply);
  // off by default. SettingsDefaultsManager.get() would read env/defaults only.
  // Garbage/NaN values fall back to the safe defaults rather than disabling guards.
  private dedupConfig(): DedupRuntimeConfig & { enabled: boolean; minProjectDocs: number } {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const num = (key: keyof SettingsDefaults, fallback: number): number => {
      const v = Number(settings[key]);
      return Number.isFinite(v) ? v : fallback;
    };
    // Integer knobs are truncated — maxScan is bound as a SQL `LIMIT ?`, so a
    // fractional misconfig must not reach the binding as a float (review N1).
    const int = (key: keyof SettingsDefaults, fallback: number): number => Math.trunc(num(key, fallback));
    return {
      enabled: settings.CLAUDE_MEM_DEDUP_ENABLED === 'true',
      cosineThreshold: num('CLAUDE_MEM_DEDUP_COSINE_THRESHOLD', 0.8),
      idfVetoDf: int('CLAUDE_MEM_DEDUP_IDF_VETO_DF', 10),
      minSharedTokens: int('CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS', 2),
      maxScan: int('CLAUDE_MEM_DEDUP_MAX_SCAN', 2000),
      maxBackfillRows: int('CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS', 50000),
      minProjectDocs: int('CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS', 10),
    };
  }

  // #3038 — read-only listing of Tier-1 near-duplicate candidates (joined to both titles).
  listDedupCandidates(
    project?: string,
    limit = 100,
    status?: DedupCandidateStatus
  ): Array<{
    id: number; project: string; method: string; score: number; status: string; created_at_epoch: number;
    observation_id: number; observation_title: string | null;
    duplicate_of_id: number; duplicate_of_title: string | null;
  }> {
    type Row = {
      id: number; project: string; method: string; score: number; status: string; created_at_epoch: number;
      observation_id: number; observation_title: string | null;
      duplicate_of_id: number; duplicate_of_title: string | null;
    };
    // Two explicit prepared statements — no conditional SQL-fragment interpolation.
    // An absent status filter binds NULL.
    const select =
      'SELECT c.id, c.project, c.method, c.score, c.status, c.created_at_epoch, ' +
      'c.observation_id, o1.title AS observation_title, c.duplicate_of_id, o2.title AS duplicate_of_title ' +
      'FROM observation_dedup_candidates c ' +
      'JOIN observations o1 ON o1.id = c.observation_id ' +
      'JOIN observations o2 ON o2.id = c.duplicate_of_id ';
    const statusFilter = '(? IS NULL OR c.status = ?) ';
    const order = 'ORDER BY c.score DESC, c.id DESC LIMIT ?';
    const statusArg = status ?? null;
    // The count is bound as a SQL `LIMIT ?`, which takes neither a float
    // ("datatype mismatch") nor a negative number (SQLite reads a negative LIMIT
    // as "no limit"), so it is clamped here as well as rejected at the route:
    // any caller reaches the same bounded read.
    const boundLimit = Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : 100;
    return project
      ? this.db.prepare(`${select}WHERE c.project = ? AND ${statusFilter}${order}`).all(project, statusArg, statusArg, boundLimit) as Row[]
      : this.db.prepare(`${select}WHERE ${statusFilter}${order}`).all(statusArg, statusArg, boundLimit) as Row[];
  }

  // #3038 — record a reviewer's verdict on a candidate. `merged` is not accepted here:
  // merging rewrites observation rows and needs its own path. Returns false for an unknown id.
  resolveDedupCandidate(id: number, status: DedupCandidateVerdict): boolean {
    return this.db.prepare('UPDATE observation_dedup_candidates SET status = ? WHERE id = ?').run(status, id).changes > 0;
  }

  /** #3038 — whether CLAUDE_MEM_DEDUP_ENABLED is on (settings.json or env). */
  isDedupEnabled(): boolean {
    return this.dedupConfig().enabled;
  }

  // #3038 — opt-in dedup-scan: backfill the IDF model + sweep all projects for candidates.
  runDedupScan(): { project: string; docs: number; candidates: number }[] {
    return runDedupScanAll(this.db, this.dedupConfig());
  }

  // Forward IDF maintenance + Tier-1 candidate scan for a freshly-inserted observation.
  private maintainDedupOnInsert(
    project: string,
    obsId: number,
    title: string | null | undefined,
    dedup: DedupRuntimeConfig & { minProjectDocs: number }
  ): void {
    bumpTokenDf(this.db, project, title);
    if (isFuzzyReady(this.db, project, dedup.minProjectDocs)) {
      recordTier1Candidates(this.db, project, obsId, title, dedup);
    }
  }

  storeObservation(
    memorySessionId: string,
    project: string,
    observation: {
      type: string;
      title: string | null;
      subtitle: string | null;
      facts: string[];
      narrative: string | null;
      concepts: string[];
      files_read: string[];
      files_modified: string[];
      agent_type?: string | null;
      agent_id?: string | null;
      metadata?: string | null;
    },
    promptNumber?: number,
    discoveryTokens: number = 0,
    overrideTimestampEpoch?: number,
    generatedByModel?: string,
    options: {
      skipTitleDedup?: boolean;
      committedToolUses?: { platformSource: string; contentSessionId: string; toolUseIds: string[] };
    } = {}
  ): { id: number; createdAtEpoch: number; mergedIntoExisting: boolean; inserted: boolean } {
    // storeObservations skips empty-title rows, which would leave no id to return here.
    // This wrapper stores exactly one observation, so require a title up front rather than
    // returning an undefined id.
    if (!hasStorableTitle(observation.title)) {
      throw new Error('storeObservation requires a non-empty title');
    }

    const result = this.storeObservations(
      memorySessionId,
      project,
      [observation],
      null,
      promptNumber,
      discoveryTokens,
      overrideTimestampEpoch,
      generatedByModel,
      options
    );

    const id = result.observationIds[0];
    return {
      id,
      createdAtEpoch: result.createdAtEpoch,
      mergedIntoExisting: result.mergedIntoExisting[0] ?? false,
      inserted: result.insertedObservationIds.includes(id),
    };
  }

  storeSummary(
    memorySessionId: string,
    project: string,
    summary: {
      request: string;
      investigated: string;
      learned: string;
      completed: string;
      next_steps: string;
      notes: string | null;
      files_read?: string[];
      files_edited?: string[];
    },
    promptNumber?: number,
    discoveryTokens: number = 0,
    overrideTimestampEpoch?: number
  ): { id: number; createdAtEpoch: number } {
    const timestampEpoch = overrideTimestampEpoch ?? Date.now();
    const timestampIso = new Date(timestampEpoch).toISOString();

    const stmt = this.db.prepare(`
      INSERT INTO session_summaries
      (memory_session_id, project, request, investigated, learned, completed,
       next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      memorySessionId,
      project,
      summary.request,
      summary.investigated,
      summary.learned,
      summary.completed,
      summary.next_steps,
      JSON.stringify(summary.files_read ?? []),
      JSON.stringify(summary.files_edited ?? []),
      summary.notes,
      promptNumber || null,
      discoveryTokens,
      timestampIso,
      timestampEpoch
    );
    const id = Number(result.lastInsertRowid);
    this.notifySearchDocumentSaved('summary', id);
    emitContextInvalidation({ projects: [project] }, 'storeSummary');

    return {
      id,
      createdAtEpoch: timestampEpoch
    };
  }

  storeObservations(
    memorySessionId: string,
    project: string,
    observations: Array<{
      type: string;
      title: string | null;
      subtitle: string | null;
      facts: string[];
      narrative: string | null;
      concepts: string[];
      files_read: string[];
      files_modified: string[];
      agent_type?: string | null;
      agent_id?: string | null;
      metadata?: string | null;
      /** A historical turn can combine replies from multiple models in one atomic write. */
      generated_by_model?: string;
      /** Checkout branch at capture (null when detached); see utils/git-head.ts. */
      branch?: string | null;
      /** Checkout HEAD commit at capture; branch-scoped reads filter on it. */
      commit_sha?: string | null;
    }>,
    summary: {
      request: string;
      investigated: string;
      learned: string;
      completed: string;
      next_steps: string;
      notes: string | null;
      files_read?: string[];
      files_edited?: string[];
    } | null,
    promptNumber?: number,
    discoveryTokens: number = 0,
    overrideTimestampEpoch?: number,
    generatedByModel?: string,
    options: {
      skipTitleDedup?: boolean;
      /** The live worker invalidates restored rows after confirming the batch. */
      deferRestoreInvalidation?: boolean;
      /** Historical replay records distinct source turns even when the observer gives them identical text. */
      sourceEventKey?: string;
      committedToolUses?: { platformSource: string; contentSessionId: string; toolUseIds: string[] };
      /** The checkout the summary was requested on; observations carry their own. */
      summaryGitHead?: { branch: string | null; commitSha: string | null } | null;
      /** A Stop can arrive after the tool responses for its turn have already been committed. */
      includeTurnFiles?: boolean;
    } = {}
  ): {
    observationIds: number[];
    /** Parallel to observationIds: true where a Tier-0 merge reused an existing row (nothing new was stored). */
    mergedIntoExisting: boolean[];
    /**
     * The rows this call actually inserted: not exact duplicates or Tier-0
     * merges, which are earlier turns' rows. Only these may take a later
     * correction to this turn's discovery_tokens.
     */
    insertedObservationIds: number[];
    restoredObservationIds?: number[];
    summaryId: number | null;
    createdAtEpoch: number;
    summaryUpdated?: boolean;
  } {
    const timestampEpoch = overrideTimestampEpoch ?? Date.now();
    const timestampIso = new Date(timestampEpoch).toISOString();
    const reinforcementSeed = seedReinforcement(timestampEpoch);
    // Every re-confirmation of a stored row (an exact duplicate, or a Tier-0
    // merge while dedup is on) records this day in its ACT-R history; same-day
    // repeats and retries are no-ops.
    const reconfirmedOn = new Date(timestampEpoch);
    const dedup = this.dedupConfig();
    // Context is platform-scoped, so Tier-0 must be too: a Codex observation
    // merged into a Claude row would vanish from Codex context.
    const sessionPlatform = normalizePlatformSource(
      (this.cachedStatement('SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1')
        .get(memorySessionId) as { platform_source: string | null } | undefined)?.platform_source
    );

    const storeTx = this.db.transaction(() => {
      const observationIds: number[] = [];
      const mergedIntoExisting: boolean[] = [];
      const insertedObservationIds: number[] = [];
      const restoredObservationIds: number[] = [];

      const obsStmt = this.cachedStatement(`
        INSERT INTO observations
        (memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
         files_read, files_modified, prompt_number, discovery_tokens, agent_type, agent_id, content_hash, created_at, created_at_epoch,
         generated_by_model, metadata, title_norm_key, reinforcement_dates, last_reinforced, branch, commit_sha)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(memory_session_id, content_hash) DO NOTHING
        RETURNING id
      `);
      const lookupExistingStmt = this.cachedStatement(
        'SELECT id, project, type, subtitle, facts, concepts, agent_id, agent_type FROM observations WHERE memory_session_id = ? AND content_hash = ?'
      );
      const lookupVariantsStmt = this.cachedStatement(
        `SELECT id, project, agent_id, agent_type, content_hash FROM observations
          WHERE memory_session_id = ?1 AND content_hash = ?2
         UNION ALL
         SELECT id, project, agent_id, agent_type, content_hash FROM observations
          WHERE memory_session_id = ?1 AND content_hash BETWEEN ?3 AND ?4`
      );
      type StoredScope = { id: number; project: string; agent_id: string | null; agent_type: string | null };
      type ExistingObservation = ObservationDetails & StoredScope;
      const projectKey = foldSqliteProjectKey(project);

      // Branch-scoped memory: when the same memory is learned again on another
      // commit, widen the reused row to every branch rather than keep it hidden
      // behind the first branch's commit. A learning with no commit says
      // nothing about where it happened (a transcript replay of an edit the
      // live hook already stamped, an unreadable checkout), so it keeps the
      // row's stamp.
      const widenReusedStamp = (id: number, incomingSha: string | null | undefined): void => {
        if (!incomingSha) return;
        this.cachedStatement(
          'UPDATE observations SET branch = NULL, commit_sha = NULL WHERE id = ? AND commit_sha IS NOT NULL AND commit_sha <> ?'
        ).run(id, incomingSha);
      };

      const reconfirm = (id: number, commitSha: string | null | undefined, merged = false) => {
        if (this.clearSupersededIfSet(id)) restoredObservationIds.push(id);
        widenReusedStamp(id, commitSha);
        reinforceObservation(this.db, id, reconfirmedOn);
        observationIds.push(id);
        mergedIntoExisting.push(merged);
      };

      for (const observation of observations) {
        // Skip observations with an empty title (see hasStorableTitle). The worker
        // drops them before calling, so its stored ids stay paired by position.
        if (!hasStorableTitle(observation.title)) {
          logger.debug('DB', 'Skipping observation with empty title');
          continue;
        }

        // One memory session can move between checkouts. Exact retries must
        // respect both the captured project and SessionStart's agent filter.
        const subagent = isSubagentEvent(observation.agent_id, observation.agent_type);
        const sameScope = (row: StoredScope) => foldSqliteProjectKey(row.project) === projectKey
          && isSubagentEvent(row.agent_id, row.agent_type) === subagent;
        const legacyHash = options.sourceEventKey
          ? 'event-' + createHash('sha256').update(JSON.stringify([memorySessionId, options.sourceEventKey, observation.title, observation.narrative])).digest('hex')
          : computeObservationContentHash(memorySessionId, observation.title, observation.narrative);
        if (legacyHash.startsWith('tuple-')) {
          const previousHash = computeLegacyObservationContentHash(memorySessionId, observation.title, observation.narrative);
          const previousDetailsHash = computeObservationDetailsHash(previousHash, observation);
          // Both old hashes are ambiguous. Reuse only a complete content match,
          // never restore an old base hash that could select another variant.
          const previous = (this.cachedStatement(`SELECT id, project, type, subtitle, facts, concepts, agent_id, agent_type FROM observations
            WHERE memory_session_id = ? AND content_hash IN (?, ?)
              AND title IS ? AND COALESCE(narrative, '') = ?
            ORDER BY content_hash = ? DESC`)
            .all(memorySessionId, previousHash, previousDetailsHash,
              observation.title, observation.narrative ?? '', previousDetailsHash) as ExistingObservation[])
            .find(row => sameScope(row) && computeObservationDetailsHash(previousHash, row) === previousDetailsHash);
          if (previous) {
            reconfirm(previous.id, observation.commit_sha);
            continue;
          }
        }
        const detailsHash = computeObservationDetailsHash(legacyHash, observation);
        const matches = (row: ExistingObservation) =>
          sameScope(row) && computeObservationDetailsHash(legacyHash, row) === detailsHash;
        let contentHash = legacyHash;
        // Keep the old details and agent keys readable even after the base row
        // is deleted. The indexed range also covers numbered variants (:1, :2, ...).
        const scopedHash = `${subagent ? 'subagent' : 'main'}-${detailsHash}`;
        const variants = lookupVariantsStmt.all(
          memorySessionId, detailsHash, scopedHash, `${scopedHash}:~`
        ) as (StoredScope & { content_hash: string })[];
        const detailedRetry = variants.find(sameScope);
        if (detailedRetry) {
          reconfirm(detailedRetry.id, observation.commit_sha);
          continue;
        }
        // A project may be renamed. Match its stored name above and allocate
        // a free key under the writer lock, without baking the name into it.
        let variantHash = detailsHash;
        if (variants.length) {
          const taken = new Set(variants.map(row => row.content_hash));
          variantHash = scopedHash;
          for (let i = 1; i <= variants.length && taken.has(variantHash); i++) variantHash = `${scopedHash}:${i}`;
        }
        const titleNormKey = computeTitleNormKey(project, sessionPlatform, observation.title, subagent);

        // Tier-0 (#3038): cross-session normalized-title duplicate (incl. earlier items
        // in THIS batch — already inserted and visible in-transaction) → bump + reuse.
        if (dedup.enabled) {
          // Retry idempotency: identical (session, content_hash) redelivery returns
          // the existing row without bumping occurrence_count (same as ON CONFLICT).
          let retry = lookupExistingStmt.get(memorySessionId, contentHash) as ExistingObservation | null;
          if (retry && !matches(retry)) {
            contentHash = variantHash;
            retry = null;
          }
          if (retry) {
            reconfirm(retry.id, observation.commit_sha);
            continue;
          }

          // Two grants for the same action can differ only in their facts. The
          // conversation observer has a dedicated type, while tool observers
          // keep their mode's type and mark the title. Exact retries still match above.
          const approval = observation.type === 'approval' || /^Approval\b/i.test(observation.title);
          const canonical = options.skipTitleDedup || approval ? null : findTier0Canonical(this.db, project, titleNormKey, observation.title,
            computePreFoldCaseTitleNormKey(project, sessionPlatform, observation.title, subagent));
          if (canonical) {
            this.cachedStatement('UPDATE observations SET occurrence_count = occurrence_count + 1 WHERE id = ?').run(canonical.id);
            reconfirm(canonical.id, observation.commit_sha, true);
            continue;
          }
        }

        const insertObservation = () => (obsStmt.all(
          memorySessionId,
          project,
          observation.type,
          observation.title,
          observation.subtitle,
          JSON.stringify(observation.facts),
          observation.narrative,
          JSON.stringify(observation.concepts),
          JSON.stringify(observation.files_read),
          JSON.stringify(observation.files_modified),
          promptNumber || null,
          discoveryTokens,
          observation.agent_type ?? null,
          observation.agent_id ?? null,
          contentHash,
          timestampIso,
          timestampEpoch,
          (observation.generated_by_model ?? generatedByModel) || null,
          observation.metadata ?? null,
          titleNormKey,
          reinforcementSeed.dates,
          reinforcementSeed.lastReinforced,
          observation.branch ?? null,
          observation.commit_sha ?? null
        ) as { id: number }[])[0] ?? null;

        let inserted = insertObservation();
        let existing = inserted ? null : lookupExistingStmt.get(memorySessionId, contentHash) as ExistingObservation | null;
        // Equal title/narrative can still differ in structured content or scope.
        if (existing && contentHash === legacyHash && !matches(existing)) {
          contentHash = variantHash;
          inserted = insertObservation();
          existing = inserted ? null : lookupExistingStmt.get(memorySessionId, contentHash) as ExistingObservation | null;
        }

        if (inserted) {
          if (dedup.enabled) this.maintainDedupOnInsert(project, inserted.id, observation.title, dedup);
          this.indexObservationFiles(inserted.id, observation.files_read, observation.files_modified);
          observationIds.push(inserted.id);
          mergedIntoExisting.push(false);
          insertedObservationIds.push(inserted.id);
          continue;
        }

        if (!existing) {
          throw new Error(
            `storeObservations: ON CONFLICT without existing row for content_hash=${contentHash}`
          );
        }
        // An exact duplicate re-confirms the stored observation instead of being
        // dropped silently.
        reconfirm(existing.id, observation.commit_sha);
      }

      if (insertedObservationIds.length > 1) {
        const shareStmt = this.cachedStatement('UPDATE observations SET discovery_tokens = ? WHERE id = ?');
        const shares = splitTurnDiscoveryTokens(discoveryTokens, insertedObservationIds.length);
        insertedObservationIds.forEach((id, index) => shareStmt.run(shares[index], id));
      }

      let summaryId: number | null = null;
      let summaryUpdated = false;
      if (summary) {
        const rolledUp = rollupObservationFileLists(observations);
        const read = new Set(summary.files_read ?? rolledUp.files_read);
        const edited = new Set(summary.files_edited ?? rolledUp.files_edited);

        // A Stop claims its own message. Recover only files already saved for
        // this local turn, never a reused observation from an earlier prompt.
        if (options.includeTurnFiles && promptNumber !== undefined && promptNumber > 0) {
          // Without statistics SQLite can choose the project index and scan
          // the entire project's history on every Stop.
          const stmt = this.cachedStatement(`
            SELECT o.files_read, o.files_modified, o.metadata
            FROM observations o INDEXED BY idx_observations_sdk_session
            WHERE o.memory_session_id = ? AND o.prompt_number = ? AND o.project = ?
              AND o.origin_device_id IS NULL AND ${mainAgentRowSql('o')}
              AND (o.branch IS NULL OR ? IS NULL OR o.branch = ? OR o.commit_sha = ?)
            ORDER BY o.id`);
          const { branch = null, commitSha = null } = options.summaryGitHead ?? {};
          const rows = streamRows(stmt, memorySessionId, promptNumber, project, branch, branch, commitSha);
          for (const raw of rows) {
            const row = raw as { files_read: string | null; files_modified: string | null; metadata: string | null };
            if (projectToolErrorQualification(row.metadata).hasToolError) continue;
            for (const path of parseIndexedFilePaths(row.files_read)) read.add(path);
            for (const path of parseIndexedFilePaths(row.files_modified)) edited.add(path);
          }
        }
        const filesRead = [...read];
        const filesEdited = [...edited];

        const existingSummary = promptNumber
          ? (this.cachedStatement(
              `SELECT id, request, investigated, learned, completed, next_steps,
                      files_read, files_edited, notes, discovery_tokens, sync_rev
               FROM session_summaries
               WHERE memory_session_id = ? AND prompt_number = ? AND origin_device_id IS NULL
               ORDER BY id DESC LIMIT 1`
            ).get(memorySessionId, promptNumber) as {
              id: number;
              request: string | null;
              investigated: string | null;
              learned: string | null;
              completed: string | null;
              next_steps: string | null;
              files_read: string | null;
              files_edited: string | null;
              notes: string | null;
              discovery_tokens: number | null;
              sync_rev: string | null;
            } | undefined)
          : undefined;

        if (existingSummary) {
          const mergedRequest = (summary.request && summary.request.trim()) ? summary.request : (existingSummary.request ?? '');
          const mergedInvestigated = (summary.investigated && summary.investigated.trim()) ? summary.investigated : (existingSummary.investigated ?? '');
          const mergedLearned = (summary.learned && summary.learned.trim()) ? summary.learned : (existingSummary.learned ?? '');
          const mergedCompleted = (summary.completed && summary.completed.trim()) ? summary.completed : (existingSummary.completed ?? '');
          // next_steps describes what is left as of this stop, so the latest value wins even when empty.
          const mergedNextSteps = summary.next_steps ?? '';
          const mergedNotes = (summary.notes && summary.notes.trim()) ? summary.notes : existingSummary.notes;

          const mergedFilesRead = [...new Set([...parseFileList(existingSummary.files_read), ...filesRead])];
          const mergedFilesEdited = [...new Set([...parseFileList(existingSummary.files_edited), ...filesEdited])];

          const mergedTokens = Math.max(existingSummary.discovery_tokens ?? 0, discoveryTokens);
          const nextRev = incrementCanonicalDecimal(existingSummary.sync_rev || '0');

          this.cachedStatement(`
            UPDATE session_summaries SET
              request = ?, investigated = ?, learned = ?, completed = ?, next_steps = ?,
              files_read = ?, files_edited = ?, notes = ?, discovery_tokens = ?,
              created_at = ?, created_at_epoch = ?,
              sync_rev = ?, synced_at = NULL,
              branch = CASE WHEN ? IS NOT NULL THEN ? ELSE branch END,
              commit_sha = COALESCE(?, commit_sha)
            WHERE id = ?
          `).run(
            mergedRequest,
            mergedInvestigated,
            mergedLearned,
            mergedCompleted,
            mergedNextSteps,
            JSON.stringify(mergedFilesRead),
            JSON.stringify(mergedFilesEdited),
            mergedNotes,
            mergedTokens,
            timestampIso,
            timestampEpoch,
            nextRev,
            // A later stop on another commit moves the summary there; one with no commit keeps it.
            options.summaryGitHead?.commitSha ?? null,
            options.summaryGitHead?.commitSha ? options.summaryGitHead.branch : null,
            options.summaryGitHead?.commitSha ?? null,
            existingSummary.id
          );

          summary.request = mergedRequest;
          summary.investigated = mergedInvestigated;
          summary.learned = mergedLearned;
          summary.completed = mergedCompleted;
          summary.next_steps = mergedNextSteps;
          summary.notes = mergedNotes;
          summary.files_read = mergedFilesRead;
          summary.files_edited = mergedFilesEdited;

          summaryId = existingSummary.id;
          summaryUpdated = true;
        } else {
          const summaryStmt = this.cachedStatement(`
            INSERT INTO session_summaries
            (memory_session_id, project, request, investigated, learned, completed,
             next_steps, files_read, files_edited, notes, prompt_number, discovery_tokens, created_at, created_at_epoch,
             branch, commit_sha)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);

          const result = summaryStmt.run(
            memorySessionId,
            project,
            summary.request,
            summary.investigated,
            summary.learned,
            summary.completed,
            summary.next_steps,
            JSON.stringify(filesRead),
            JSON.stringify(filesEdited),
            summary.notes,
            promptNumber || null,
            discoveryTokens,
            timestampIso,
            timestampEpoch,
            options.summaryGitHead?.commitSha ? options.summaryGitHead.branch : null,
            options.summaryGitHead?.commitSha ?? null
          );
          summaryId = Number(result.lastInsertRowid);
        }
      }

      if (options.committedToolUses?.toolUseIds.length) {
        this.markCommittedToolUses(options.committedToolUses);
      }
      return { observationIds, mergedIntoExisting, insertedObservationIds, restoredObservationIds, summaryId, createdAtEpoch: timestampEpoch, summaryUpdated };
    });

    // Identity reads and their writes share the writer lock, avoiding a stale
    // read snapshot if another connection commits before our first insert.
    const stored = storeTx.immediate();
    this.notifySearchDocumentsSaved(stored.observationIds, stored.summaryId);
    // A later stop replaces the same prompt's summary, including clearing
    // completed next steps. Do not serve that previous text while rendering.
    const restored = stored.restoredObservationIds.length > 0;
    if (!restored || !options.deferRestoreInvalidation) {
      emitContextInvalidation({ projects: [project] }, 'storeObservations', stored.summaryUpdated || restored ? 'removal' : 'additive');
    }
    return stored;
  }

  /** A caller wrapping the store in a transaction calls this after its outer commit. */
  notifySearchDocumentsSaved(observationIds: readonly number[], summaryId: number | null = null): void {
    for (const id of observationIds) this.notifySearchDocumentSaved('observation', id);
    if (summaryId !== null) this.notifySearchDocumentSaved('summary', summaryId);
  }

  private notifySearchDocumentSaved(kind: DocKind, id: number): void {
    if (this.db.inTransaction) return;
    try {
      this.onSearchDocumentSaved?.(kind, id);
    } catch (error) {
      // The row is already committed. Let the caller acknowledge the save.
      logger.warn('SEARCH', 'Could not notify the search index of a committed document', { kind, id },
        error instanceof Error ? error : undefined);
    }
  }

  /**
   * Set discovery_tokens on rows a turn stored, after the fact. The Claude path
   * derives it from the turn's streamed assistant frames, which a gateway that
   * synthesizes streaming reports with zero input tokens (#3664); the turn's
   * result message carries the real usage. Callers pass only rows the turn
   * inserted, never ones it merged into from earlier turns. The first observation
   * carries the total and the others 0; the summary keeps the whole turn.
   */
  updateDiscoveryTokens(observationIds: number[], summaryId: number | null, discoveryTokens: number): void {
    if (observationIds.length === 0 && summaryId === null) return;
    const projects = new Set<string>();
    this.db.transaction(() => {
      // The assistant row may already have synced before the result corrects
      // its usage. Mark changed payloads for the existing CloudSync snapshotter,
      // which mints their next canonical revision against the acknowledged head.
      const observationStmt = this.cachedStatement(`UPDATE observations SET discovery_tokens = ?,
        synced_at = CASE WHEN discovery_tokens IS NOT ? THEN NULL ELSE synced_at END
        WHERE id = ? AND discovery_tokens IS NOT ? RETURNING project, merged_into_project`);
      const existsStmt = this.cachedStatement('SELECT 1 FROM observations WHERE id = ?');
      const turnRows = [...new Set(observationIds)].filter(id => existsStmt.get(id) != null);
      const shares = splitTurnDiscoveryTokens(discoveryTokens, turnRows.length);
      for (const [index, id] of turnRows.entries()) {
        const share = shares[index];
        const changed = observationStmt.all(share, share, id, share) as Array<{ project: string; merged_into_project: string | null }>;
        for (const row of changed) for (const project of importedRowProjects(row)) projects.add(project);
      }
      if (summaryId !== null) {
        this.cachedStatement(`UPDATE session_summaries SET discovery_tokens = MAX(COALESCE(discovery_tokens, 0), ?),
          synced_at = CASE WHEN COALESCE(discovery_tokens, 0) < ? THEN NULL ELSE synced_at END WHERE id = ?`)
          .run(discoveryTokens, discoveryTokens, summaryId);
      }
    })();
    // A completed result can correct usage after the first context render.
    // Refresh only blocks reading changed observations, after the write commits.
    if (projects.size > 0) emitContextInvalidation({ projects: [...projects] }, 'updateDiscoveryTokens');
  }

  getSessionSummariesByIds(
    ids: number[],
    options: SearchProjectScope & { orderBy?: 'date_desc' | 'date_asc' | 'relevance'; limit?: number; platformSource?: string; branchScope?: BranchScope | null } = {}
  ): SessionSummarySearchResult[] {
    if (ids.length === 0) return [];

    const { orderBy = 'date_desc', platformSource } = options;
    const limit = positiveIntegerRowLimit(options.limit);
    const preserveIdOrder = orderBy === 'relevance';
    const direction = orderBy === 'date_asc' ? 'ASC' : 'DESC';
    const orderClause = preserveIdOrder ? '' : `ORDER BY ${asMs('ss.created_at_epoch')} ${direction}, ss.id ${direction}`;
    const limitClause = limit && !preserveIdOrder ? 'LIMIT ?' : '';
    const params: any[] = [JSON.stringify(ids)];
    const additionalConditions: string[] = [];

    // Opening by id is never narrowed by the default exclusion (top of mind's records open by id).
    const scope = searchProjectScopeSql('ss', { ...options, defaultExclusion: options.viewerSearch === true }, { includeMerged: true });
    if (scope) {
      additionalConditions.push(scope.sql);
      params.push(...scope.params);
    }

    // A later stop can move the same summary id to a different commit
    // between vector candidate selection and this read.
    const branchFilter = branchScopeSql('ss.commit_sha', options.branchScope);
    if (branchFilter) {
      additionalConditions.push(branchFilter.sql);
      params.push(...branchFilter.params);
    }

    if (platformSource) {
      additionalConditions.push(`COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`);
      params.push(normalizePlatformSource(platformSource));
    }

    const additionalFilter = additionalConditions.length > 0
      ? `AND ${additionalConditions.join(' AND ')}`
      : '';
    if (limitClause) params.push(limit);

    const stmt = this.db.prepare(`
      SELECT ss.*
      FROM ${summarySearchSource(options.viewerSearch)}
      WHERE ss.id IN (SELECT value FROM json_each(?)) ${additionalFilter}
      ${orderClause}
      ${limitClause}
    `);

    const rows = stmt.all(...params) as SessionSummarySearchResult[];
    if (!preserveIdOrder) return rows;

    const rowMap = new Map(rows.map(r => [r.id, r]));
    const ordered = ids.map(id => rowMap.get(id)).filter((r): r is SessionSummarySearchResult => !!r);
    return limit ? ordered.slice(0, limit) : ordered;
  }

  getUserPromptsByIds(
    ids: number[],
    options: SearchProjectScope & { orderBy?: 'date_desc' | 'date_asc' | 'relevance'; limit?: number; platformSource?: string } = {}
  ): UserPromptRecord[] {
    if (ids.length === 0) return [];

    const { orderBy = 'date_desc', platformSource } = options;
    const limit = positiveIntegerRowLimit(options.limit);
    const preserveIdOrder = orderBy === 'relevance';
    const direction = orderBy === 'date_asc' ? 'ASC' : 'DESC';
    const orderClause = preserveIdOrder ? '' : `ORDER BY ${asMs('up.created_at_epoch')} ${direction}, up.id ${direction}`;
    const limitClause = limit && !preserveIdOrder ? 'LIMIT ?' : '';
    const params: any[] = [JSON.stringify(ids)];
    const additionalConditions: string[] = [];
    if (options.viewerSearch) additionalConditions.push(VISIBLE_USER_PROMPT_SQL);

    // Opening by id is never narrowed by the default exclusion (top of mind's records open by id).
    const scope = searchProjectScopeSql('s', { ...options, defaultExclusion: options.viewerSearch === true }, { includeMerged: false });
    if (scope) {
      additionalConditions.push(scope.sql);
      params.push(...scope.params);
    }

    if (platformSource) {
      additionalConditions.push(`COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`);
      params.push(normalizePlatformSource(platformSource));
    }

    const additionalFilter = additionalConditions.length > 0
      ? `AND ${additionalConditions.join(' AND ')}`
      : '';
    if (limitClause) params.push(limit);

    const stmt = this.db.prepare(`
      SELECT
        up.*,
        s.project,
        s.memory_session_id,
        COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') as platform_source
      FROM user_prompts up
      JOIN sdk_sessions s ON up.session_db_id = s.id
      WHERE up.id IN (SELECT value FROM json_each(?)) ${additionalFilter}
      ${orderClause}
      ${limitClause}
    `);

    const rows = stmt.all(...params) as UserPromptRecord[];
    if (!preserveIdOrder) return rows;

    const rowMap = new Map(rows.map(r => [r.id, r]));
    const ordered = ids.map(id => rowMap.get(id)).filter((r): r is UserPromptRecord => !!r);
    return limit ? ordered.slice(0, limit) : ordered;
  }

  getTimelineAroundTimestamp(
    anchorEpoch: number,
    depthBefore: number = 10,
    depthAfter: number = 10,
    project?: string,
    platformSource?: string,
    projects?: string[],
    branchScope?: BranchScope | null,
  ): {
    observations: any[];
    sessions: any[];
    prompts: any[];
  } {
    return this.getTimelineAroundObservation(null, anchorEpoch, depthBefore, depthAfter, project, platformSource, projects, branchScope);
  }

  getTimelineAroundObservation(
    anchorObservationId: number | null,
    anchorTime: number,
    depthBefore: number = 10,
    depthAfter: number = 10,
    project?: string,
    platformSource?: string,
    projects?: string[],
    branchScope?: BranchScope | null,
  ): {
    observations: any[];
    sessions: any[];
    prompts: any[];
  } {
    const normalizedPlatformSource = platformSource ? normalizePlatformSource(platformSource) : undefined;
    const readProjects = scopedProjects({ project, projects });
    const buildScope = (rowAlias: string, sessionAlias: string, includeMergedProject: boolean = false, stamped: boolean = false): { clause: string; params: any[] } => {
      const conditions: string[] = [];
      const params: any[] = [];

      // Branch-scoped memory: rows made on another branch's unmerged commits.
      // Prompts carry no commit and are never hidden.
      const branchFilter = stamped ? branchScopeSql(`${rowAlias}.commit_sha`, branchScope) : null;
      if (branchFilter) {
        conditions.push(branchFilter.sql);
        params.push(...branchFilter.params);
      }

      if (readProjects.length > 0) {
        const scope = includeMergedProject
          ? projectRowScopeSql(this.db, rowAlias === 'o' ? 'observations' : 'session_summaries', rowAlias, readProjects)
          : projectScopeSql(rowAlias, readProjects, { includeMerged: false });
        conditions.push(scope.sql);
        params.push(...scope.params);
      }

      if (normalizedPlatformSource) {
        conditions.push(`COALESCE(NULLIF(${sessionAlias}.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`);
        params.push(normalizedPlatformSource);
      }

      return {
        clause: conditions.length > 0 ? `AND ${conditions.join(' AND ')}` : '',
        params
      };
    };
    const observationScope = buildScope('o', 'src', true, true);
    const summaryScope = buildScope('ss', 'src', true, true);
    const promptScope = buildScope('s', 's');

    // Observation anchors carry a stored epoch. Timestamp anchors already
    // supply milliseconds. Use the existing *_created_ms expression indexes
    // before LIMIT, while keeping each returned row's stored value intact.
    const anchorEpoch = anchorObservationId === null ? anchorTime : epochMs(anchorTime);
    let observationBounds: { start: number; end: number } | undefined;

    if (anchorObservationId !== null) {
      const observationMs = asMs('o.created_at_epoch');
      const boundaryMs = (rows: { created_at_epoch: number }[]) =>
        rows.length ? epochMs(rows[rows.length - 1].created_at_epoch) : anchorEpoch;

      // Give SQLite a scalar range on the expression index. A tuple comparison
      // on (normalized time, id) scans that index. Only ties need the ID check.
      const beforeQuery = `
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE ${observationMs} <= ?1 AND (${observationMs} < ?1 OR o.id <= ?2)
          ${observationScope.clause}
        ORDER BY ${observationMs} DESC
        LIMIT ?
      `;
      const afterQuery = `
        SELECT o.id, o.created_at_epoch
        FROM observations o
        LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id
        WHERE ${observationMs} >= ?1 AND (${observationMs} > ?1 OR o.id >= ?2)
          ${observationScope.clause}
        ORDER BY ${observationMs} ASC
        LIMIT ?
      `;

      try {
        const beforeRecords = this.db.prepare(beforeQuery).all(anchorEpoch, anchorObservationId, ...observationScope.params, depthBefore + 1) as Array<{id: number; created_at_epoch: number}>;
        const afterRecords = this.db.prepare(afterQuery).all(anchorEpoch, anchorObservationId, ...observationScope.params, depthAfter + 1) as Array<{id: number; created_at_epoch: number}>;

        if (beforeRecords.length === 0 && afterRecords.length === 0) {
          return { observations: [], sessions: [], prompts: [] };
        }

        observationBounds = { start: boundaryMs(beforeRecords), end: boundaryMs(afterRecords) };
      } catch (err) {
        if (err instanceof Error) {
          logger.error('DB', 'Error getting boundary observations', { project }, err);
        } else {
          logger.error('DB', 'Error getting boundary observations with non-Error', {}, new Error(String(err)));
        }
        return { observations: [], sessions: [], prompts: [] };
      }
    }

    // Each side already selects the nearest rows of its kind. A separate
    // timestamp probe would scan the same range for the same limit. Keep
    // the entire anchor group outside both limits, even at zero depth.
    // Pick ids first and hydrate after: a project-scoped side can sort the
    // project's whole history, and that sort must not carry full bodies.
    const readCandidates = <T>(
      select: string,
      from: string,
      alias: string,
      scope: { clause: string; params: any[] },
      bounds?: { start: number; end: number },
    ): T[] => {
      const stamp = asMs(`${alias}.created_at_epoch`);
      return this.db.prepare(`
        SELECT ${select} FROM ${from}
        WHERE ${alias}.id IN (
          SELECT id FROM (
            SELECT ${alias}.id FROM ${from}
            WHERE ${stamp} < ? ${bounds ? `AND ${stamp} >= ?` : ''} ${scope.clause}
            ORDER BY ${stamp} DESC, ${alias}.id DESC LIMIT ?
          )
          UNION ALL
          SELECT ${alias}.id FROM ${from}
          WHERE ${stamp} = ? ${scope.clause}
          UNION ALL
          SELECT id FROM (
            SELECT ${alias}.id FROM ${from}
            WHERE ${stamp} > ? ${bounds ? `AND ${stamp} <= ?` : ''} ${scope.clause}
            ORDER BY ${stamp} ASC, ${alias}.id ASC LIMIT ?
          )
        )
        ORDER BY ${stamp} ASC, ${alias}.id ASC
      `).all(
        anchorEpoch, ...(bounds ? [bounds.start] : []), ...scope.params, depthBefore,
        anchorEpoch, ...scope.params,
        anchorEpoch, ...(bounds ? [bounds.end] : []), ...scope.params, depthAfter,
      ) as T[];
    };

    const sessions = readCandidates<SessionSummaryRecord>('ss.*',
      'session_summaries ss LEFT JOIN sdk_sessions src ON src.memory_session_id = ss.memory_session_id',
      'ss', summaryScope);
    const prompts = readCandidates<UserPromptRecord>(
      `up.*, s.project, s.memory_session_id, COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') as platform_source`,
      'user_prompts up JOIN sdk_sessions s ON up.session_db_id = s.id', 'up', promptScope);

    // Ties can consume an ID anchor's entire observation depth. Extend its
    // window to the other kinds' boundaries using their already sorted rows.
    if (observationBounds) {
      for (const rows of [sessions, prompts]) {
        if (!rows.length) continue;
        observationBounds.start = Math.min(observationBounds.start, epochMs(rows[0].created_at_epoch));
        observationBounds.end = Math.max(observationBounds.end, epochMs(rows[rows.length - 1].created_at_epoch));
      }
    }
    const observations = readCandidates<ObservationRecord>('o.*, src.platform_source',
      'observations o LEFT JOIN sdk_sessions src ON src.memory_session_id = o.memory_session_id',
      'o', observationScope, observationBounds).map(withObservationAttribution);

    return {
      observations,
      sessions: sessions.map(s => ({
        id: s.id,
        memory_session_id: s.memory_session_id,
        project: s.project,
        request: s.request,
        investigated: s.investigated,
        learned: s.learned,
        completed: s.completed,
        next_steps: s.next_steps,
        notes: s.notes,
        branch: s.branch ?? null,
        created_at: s.created_at,
        created_at_epoch: s.created_at_epoch
      })),
      prompts: prompts.map(p => ({
        id: p.id,
        content_session_id: p.content_session_id,
        prompt_number: p.prompt_number,
        prompt_text: p.prompt_text,
        project: p.project,
        platform_source: p.platform_source,
        created_at: p.created_at,
        created_at_epoch: p.created_at_epoch
      }))
    };
  }

  getOrCreateManualSession(project: string, platformSource = DEFAULT_PLATFORM_SOURCE): string {
    // Order session selection/creation with DELETE, including other connections.
    return this.db.transaction(() => {
      const normalizedPlatformSource = normalizePlatformSource(platformSource);
      const baseMemorySessionId = `manual-${project}-${normalizedPlatformSource}`;
      const contentSessionId = `manual-content-${project}-${normalizedPlatformSource}`;
      const existing = this.db.prepare(`
        SELECT memory_session_id FROM sdk_sessions WHERE platform_source = ? AND content_session_id = ?
      `).get(normalizedPlatformSource, contentSessionId) as { memory_session_id: string } | undefined;
      if (existing) return existing.memory_session_id;

      // Manual sessions written before the content-session lookup above can
      // carry another content_session_id shape (e.g. equal to the memory ID).
      // The base memory ID is unique, so reuse that row rather than INSERT a
      // duplicate, which failed every save in the project with a UNIQUE error.
      const existingByMemoryId = this.db.prepare(
        'SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?'
      ).get(baseMemorySessionId) as { memory_session_id: string; project: string; platform_source: string } | undefined;
      if (existingByMemoryId?.project === project
        && normalizePlatformSource(existingByMemoryId.platform_source) === normalizedPlatformSource) {
        return existingByMemoryId.memory_session_id;
      }

      // A deleted memory ID stays forbidden to delayed sync/backup rows. A new
      // manual save gets a fresh identity, then reuses it through the stable
      // content session lookup above, including after a worker restart.
      const wasDeleted = this.db.prepare(
        'SELECT 1 FROM deleted_memory_sessions WHERE memory_session_id = ?'
      ).get(baseMemorySessionId);
      // Hyphens in a project or custom source can give distinct pairs the
      // same base ID. Never reuse another pair's session or its attribution.
      const memorySessionId = wasDeleted || existingByMemoryId ? `${baseMemorySessionId}-${randomUUID()}` : baseMemorySessionId;
      const deletedAt = this.getSessionDeletedAtEpochMs(normalizedPlatformSource, contentSessionId);
      // This explicit save follows the deletion observed under the writer lock,
      // even when both operations share one wall-clock millisecond.
      const now = new Date(Math.max(Date.now(), (deletedAt ?? -1) + 1));
      this.db.prepare(`
        INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
        VALUES (?, ?, ?, ?, ?, ?, 'active')
      `).run(memorySessionId, contentSessionId, project, normalizedPlatformSource, now.toISOString(), now.getTime());

      logger.info('SESSION', 'Created manual session', { memorySessionId, project, platformSource: normalizedPlatformSource });
      return memorySessionId;
    }).immediate();
  }

  /**
   * Finalize the cached hot-path statements while leaving a shared connection
   * open. A manager that owns the database closes it itself and never calls
   * `close()`, so it has to finalize these first: bun keeps the connection,
   * its WAL index mapping and the database file alive until every statement is
   * finalized or collected. On Windows the file or its directory cannot be
   * renamed or removed before then.
   */
  finalizeCachedStatements(): void {
    for (const statement of this.statementCache.values()) statement.finalize();
    this.statementCache.clear();
  }

  close(): void {
    // bun keeps a prepared statement — and with it the connection, its WAL index mapping and the
    // database file — alive until the statement is finalized or collected, so a plain `db.close()`
    // releases nothing while this store still holds its cache. Finalize the cached statements first,
    // the way initializeOwnedDatabase does; then close strict, which Windows needs before the file
    // or its directory can be renamed or removed.
    this.finalizeCachedStatements();
    try {
      this.db.close(true);
    } catch (error) {
      // Bun before 1.4 refuses a strict close ("database is locked") while any statement is still
      // outstanding, and this store also prepares uncached statements (db.prepare / db.query).
      // package.json allows those Bun versions, so fall back to the lazy close main always did
      // and say so, instead of throwing out of every close().
      logger.warn('DB', 'Strict close refused (statements outstanding on this Bun); falling back to lazy close', {}, error as Error);
      this.db.close(false);
    }
  }

  /**
   * One prepared statement per SQL text, for this store's hot write paths.
   *
   * requeuePromptSync bumps and enqueues once per prompt of a session on every
   * registration. A fresh `prepare()` per call made a native statement that
   * lived until GC finalized it, and on long sessions they piled up until
   * prepare() itself ran out of memory (#3537). storeObservations and
   * updateDiscoveryTokens run once per observer turn, so their statements are
   * cached too. bun's own `db.query()` cache is
   * shared by every caller on the connection and bounded
   * (Database.MAX_QUERY_CACHE_SIZE, 20 by default), so whether a statement
   * stays cached there depends on what else ran.
   */
  private cachedStatement(sql: string): Statement {
    let statement = this.statementCache.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statementCache.set(sql, statement);
    }
    return statement;
  }

  importSdkSession(session: {
    content_session_id: string;
    memory_session_id: string;
    project: string;
    platform_source?: string;
    user_prompt: string;
    custom_title?: string | null;
    started_at: string;
    started_at_epoch: number;
    completed_at: string | null;
    completed_at_epoch: number | null;
    status: string;
  }): { imported: boolean; id: number } {
    const normalizedPlatformSource = normalizePlatformSource(session.platform_source);
    const existing = this.db.prepare(
      `SELECT id FROM sdk_sessions
       WHERE platform_source = ? AND content_session_id = ?`
    ).get(normalizedPlatformSource, session.content_session_id) as { id: number } | undefined;

    if (existing) {
      return { imported: false, id: existing.id };
    }

    const customTitle = session.custom_title ?? null;
    // Backup values are historical SQLite data, not a newly authored title.
    // Preserve legacy strings exactly; JSON objects/numbers are not title values.
    if (customTitle !== null && typeof customTitle !== 'string') {
      throw new TypeError('Imported custom_title must be a string or null');
    }

    const stmt = this.db.prepare(`
      INSERT INTO sdk_sessions (
        content_session_id, memory_session_id, project, platform_source, user_prompt, custom_title,
        started_at, started_at_epoch, completed_at, completed_at_epoch, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    return this.db.transaction(() => {
      const result = stmt.run(
  	      session.content_session_id,
  	      session.memory_session_id,
  	      session.project,
  	      normalizedPlatformSource,
        session.user_prompt,
        customTitle,
        session.started_at,
        session.started_at_epoch,
        session.completed_at,
        session.completed_at_epoch,
        session.status
      );

      // Backups contain no title mutation clock. Publishing this historical
      // value as a new set_title op could overwrite a newer replica title.
      return { imported: true, id: result.lastInsertRowid as number };
    })();
  }

  importSessionSummary(summary: {
    memory_session_id: string;
    project: string;
    request: string | null;
    investigated: string | null;
    learned: string | null;
    completed: string | null;
    next_steps: string | null;
    files_read: string | null;
    files_edited: string | null;
    notes: string | null;
    prompt_number: number | null;
    discovery_tokens: number;
    created_at: string;
    created_at_epoch: number;
    merged_into_project?: string | null;
    branch?: string | null;
    commit_sha?: string | null;
  }): { imported: boolean; id: number } {
    // Same exposure as importObservation below: an import row can arrive
    // without a usable session id, and session_summaries.memory_session_id is
    // NOT NULL. /api/import validates rows first; this guard covers any other
    // caller. Skip the row instead of letting the constraint abort the batch.
    if (typeof summary?.memory_session_id !== 'string' || summary.memory_session_id.trim() === '') {
      logger.warn('DB', 'Skipping imported session summary without memory_session_id', {
        project: typeof summary?.project === 'string' ? summary.project : null,
      });
      return { imported: false, id: 0 };
    }

    // project and discovery_tokens stay out of the replay match: both are
    // rewritten after a row is created (cwd remap / remap_project, and
    // updateDiscoveryTokens), so an earlier export of this row must still match.
    const existing = this.db.prepare(
      `SELECT id FROM session_summaries WHERE memory_session_id = ?
        AND request IS ? AND investigated IS ? AND learned IS ? AND completed IS ?
        AND next_steps IS ? AND files_read IS ? AND files_edited IS ? AND notes IS ?
        AND prompt_number IS ? AND created_at_epoch = ?`
    ).get(summary.memory_session_id, coerceBindValue(summary.request),
      coerceBindValue(summary.investigated), coerceBindValue(summary.learned),
      coerceBindValue(summary.completed), coerceBindValue(summary.next_steps),
      coerceBindValue(summary.files_read), coerceBindValue(summary.files_edited),
      coerceBindValue(summary.notes), summary.prompt_number ?? null,
      summary.created_at_epoch) as { id: number } | undefined;

    if (existing) {
      return { imported: false, id: existing.id };
    }

    const head = sanitizeGitHeadFields(summary.branch, summary.commit_sha);
    const stmt = this.db.prepare(`
      INSERT INTO session_summaries (
        memory_session_id, project, request, investigated, learned,
        completed, next_steps, files_read, files_edited, notes,
        prompt_number, discovery_tokens, created_at, created_at_epoch, merged_into_project,
        branch, commit_sha
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      summary.memory_session_id,
      summary.project,
      coerceBindValue(summary.request),
      coerceBindValue(summary.investigated),
      coerceBindValue(summary.learned),
      coerceBindValue(summary.completed),
      coerceBindValue(summary.next_steps),
      coerceBindValue(summary.files_read),
      coerceBindValue(summary.files_edited),
      coerceBindValue(summary.notes),
      summary.prompt_number,
      summary.discovery_tokens || 0,
      summary.created_at,
      summary.created_at_epoch,
      typeof summary.merged_into_project === 'string' ? summary.merged_into_project : null,
      head?.branch ?? null,
      head?.commitSha ?? null
    );
    const id = Number(result.lastInsertRowid);
    this.notifySearchDocumentSaved('summary', id);
    emitContextInvalidation({ projects: importedRowProjects(summary) }, 'importSessionSummary');

    return { imported: true, id };
  }

  importObservation(obs: {
    memory_session_id: string;
    project: string;
    text: string | null;
    type: string;
    title: string | null;
    subtitle: string | null;
    facts: string | null;
    narrative: string | null;
    concepts: string | null;
    files_read: string | null;
    files_modified: string | null;
    prompt_number: number | null;
    discovery_tokens: number;
    created_at: string;
    created_at_epoch: number;
    agent_type?: string | null;
    agent_id?: string | null;
    merged_into_project?: string | null;
    branch?: string | null;
    commit_sha?: string | null;
    metadata?: string | null;
    generated_by_model?: string | null;
    occurrence_count?: number;
    reinforcement_dates?: string | null;
    last_reinforced?: string | null;
  }): { imported: boolean; id: number } {
    // A row from a legacy or hand-edited export can arrive without a session
    // id, and observations.memory_session_id is NOT NULL. /api/import validates
    // rows first; this guard covers any other caller. Skip the malformed row
    // with a warning instead of letting the SQLite constraint ("NOT NULL
    // constraint failed: observations.memory_session_id") abort the batch.
    // Only a non-empty string is a session id: {}, true or 123 are not.
    if (typeof obs?.memory_session_id !== 'string' || obs.memory_session_id.trim() === '') {
      logger.warn('DB', 'Skipping imported observation without memory_session_id', {
        title: typeof obs?.title === 'string' ? obs.title : null,
        type: typeof obs?.type === 'string' ? obs.type : null,
      });
      return { imported: false, id: 0 };
    }

    // Same replay match as importSessionSummary: project and discovery_tokens
    // are rewritten after a row is created, so they are not part of it.
    const existing = this.db.prepare(`
      SELECT id FROM observations
      WHERE memory_session_id = ? AND text IS ? AND type = ?
        AND title IS ? AND subtitle IS ? AND facts IS ? AND narrative IS ?
        AND concepts IS ? AND files_read IS ? AND files_modified IS ?
        AND prompt_number IS ? AND agent_type IS ?
        AND agent_id IS ? AND created_at_epoch = ?
    `).get(obs.memory_session_id, coerceBindValue(obs.text), obs.type,
      coerceBindValue(obs.title), coerceBindValue(obs.subtitle), coerceBindValue(obs.facts),
      coerceBindValue(obs.narrative), coerceBindValue(obs.concepts), coerceBindValue(obs.files_read),
      coerceBindValue(obs.files_modified), obs.prompt_number ?? null,
      obs.agent_type ?? null, obs.agent_id ?? null, obs.created_at_epoch) as { id: number } | undefined;

    if (existing) {
      return { imported: false, id: existing.id };
    }

    // These are recorded memory attributes, not this installation's sync
    // identity. Keep them on a fresh import so note fingerprints still prevent
    // re-ingestion and reinforced memories retain their selection history.
    for (const field of ['metadata', 'generated_by_model', 'reinforcement_dates', 'last_reinforced'] as const) {
      if (obs[field] != null && typeof obs[field] !== 'string') {
        throw new TypeError(`Imported ${field} must be a string or null`);
      }
    }
    const occurrenceCount = obs.occurrence_count ?? 1;
    if (!Number.isSafeInteger(occurrenceCount) || occurrenceCount < 1) {
      throw new TypeError('Imported occurrence_count must be a positive safe integer');
    }

    const head = sanitizeGitHeadFields(obs.branch, obs.commit_sha);
    const stmt = this.db.prepare(`
      INSERT INTO observations (
        memory_session_id, project, text, type, title, subtitle,
        facts, narrative, concepts, files_read, files_modified,
        prompt_number, discovery_tokens, agent_type, agent_id,
        created_at, created_at_epoch, merged_into_project,
        metadata, generated_by_model, occurrence_count, reinforcement_dates, last_reinforced,
        branch, commit_sha
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // The row and its observation_files mappings commit together: an import
    // interrupted between the two writes leaves an observation permanently
    // unsearchable by file — the replay match skips the existing row and the
    // v68 migration is already stamped, so neither repairs the gap.
    const importedId = this.db.transaction(() => {
      const result = stmt.run(
        obs.memory_session_id,
        obs.project,
        coerceBindValue(obs.text),
        obs.type,
        coerceBindValue(obs.title),
        coerceBindValue(obs.subtitle),
        coerceBindValue(obs.facts),
        coerceBindValue(obs.narrative),
        coerceBindValue(obs.concepts),
        coerceBindValue(obs.files_read),
        coerceBindValue(obs.files_modified),
        obs.prompt_number,
        obs.discovery_tokens || 0,
        obs.agent_type ?? null,
        obs.agent_id ?? null,
        obs.created_at,
        obs.created_at_epoch,
        typeof obs.merged_into_project === 'string' ? obs.merged_into_project : null,
        obs.metadata ?? null,
        obs.generated_by_model ?? null,
        occurrenceCount,
        obs.reinforcement_dates ?? null,
        obs.last_reinforced ?? null,
        head?.branch ?? null,
        head?.commitSha ?? null
      );
      const id = result.lastInsertRowid as number;
      replaceObservationFileIndex(this.db, id, obs.files_read, obs.files_modified);
      // Restore derived lookup data too, without merging historical rows.
      // Read SQLite's saved title (legacy imports can have numeric/boolean
      // values) and the actual local parent, not an exported platform hint.
      const saved = this.db.prepare(`SELECT o.title, o.agent_id, o.agent_type, s.platform_source
        FROM observations o LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.id = ?`).get(id) as {
          title: string | null; agent_id: string | null; agent_type: string | null; platform_source: string | null;
        };
      this.db.prepare('UPDATE observations SET title_norm_key = ? WHERE id = ?').run(
        computeTitleNormKey(obs.project, saved.platform_source, saved.title,
          isSubagentEvent(saved.agent_id, saved.agent_type)), id,
      );
      const dedup = this.dedupConfig();
      if (dedup.enabled) this.maintainDedupOnInsert(obs.project, id, saved.title, dedup);
      return id;
    })();
    this.notifySearchDocumentSaved('observation', importedId);
    emitContextInvalidation({ projects: importedRowProjects(obs) }, 'importObservation');

    return { imported: true, id: importedId };
  }

  rebuildObservationsFTSIndex(): void {
    const hasFTS = (this.db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='observations_fts'"
    ).all() as { name: string }[]).length > 0;

    if (!hasFTS) {
      return;
    }

    this.db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')");
  }

  importUserPrompt(prompt: {
    session_db_id?: number | null;
    content_session_id: string;
    platform_source?: string | null;
    prompt_number: number;
    prompt_text: string;
    created_at: string;
    created_at_epoch: number;
    native_prompt_id?: string | null;
    native_prompt_hash?: string | null;
    submitted_by_agent_id?: string | null;
  }): { imported: boolean; id: number } {
    let sessionDbId: number | null = null;
    const normalizedPlatformSource = prompt.platform_source
      ? normalizePlatformSource(prompt.platform_source)
      : undefined;

    if (typeof prompt.session_db_id === 'number') {
      const explicitSession = this.db.prepare(`
        SELECT id, content_session_id, COALESCE(NULLIF(platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') as platform_source
        FROM sdk_sessions
        WHERE id = ?
        LIMIT 1
      `).get(prompt.session_db_id) as { id: number; content_session_id: string; platform_source: string } | undefined;

      if (
        explicitSession
        && explicitSession.content_session_id === prompt.content_session_id
        && (!normalizedPlatformSource || normalizePlatformSource(explicitSession.platform_source) === normalizedPlatformSource)
      ) {
        sessionDbId = explicitSession.id;
      }
    }

    sessionDbId ??= this.resolvePromptSessionDbId(prompt.content_session_id, undefined, normalizedPlatformSource);
    // Search joins prompts to their session. A content ID alone can also match a different platform.
    if (sessionDbId === null) {
      throw new Error('No matching session for this prompt. Import its parent session first.');
    }

    // A prompt number is local to the writer's history. Synced devices can
    // contribute distinct prompts with the same number to one session, so a
    // restore matches the retained row, not just its turn number.
    // A native receipt is the prompt's identity (UNIQUE per session), so an
    // incoming receipt matches on it alone. Without one, or with no receipt hit,
    // the row matches on its number, text and time; an export taken before
    // receipts still matches a destination row that has gained one since.
    const nativePromptId = prompt.native_prompt_id ?? null;
    const existingByReceipt = nativePromptId === null ? undefined : this.db.prepare(`
      SELECT id FROM user_prompts WHERE session_db_id = ? AND native_prompt_id = ?
    `).get(sessionDbId, nativePromptId) as { id: number } | undefined;
    const existing = existingByReceipt ?? this.db.prepare(`
      SELECT id FROM user_prompts
      WHERE session_db_id = ? AND prompt_number = ? AND prompt_text IS ? AND created_at_epoch = ?
        ${nativePromptId === null ? '' : 'AND native_prompt_id IS NULL'}
    `).get(sessionDbId, prompt.prompt_number, coerceBindValue(prompt.prompt_text),
      prompt.created_at_epoch) as { id: number } | undefined;

    if (existing) {
      return { imported: false, id: existing.id };
    }

    const stmt = this.db.prepare(`
      INSERT INTO user_prompts (
        session_db_id, content_session_id, prompt_number, prompt_text,
        created_at, created_at_epoch, native_prompt_id, native_prompt_hash, submitted_by_agent_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      sessionDbId,
      prompt.content_session_id,
      prompt.prompt_number,
      coerceBindValue(prompt.prompt_text),
      prompt.created_at,
      prompt.created_at_epoch,
      prompt.native_prompt_id ?? null,
      prompt.native_prompt_hash ?? null,
      prompt.submitted_by_agent_id ?? null
    );

    const id = Number(result.lastInsertRowid);
    this.promptCommitted('importUserPrompt', sessionDbId, id);
    return { imported: true, id };
  }
}
