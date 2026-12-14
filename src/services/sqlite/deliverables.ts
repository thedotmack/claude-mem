import { Database } from 'bun:sqlite';
import type { FeedAssetAvailability } from '../../shared/work-feed.js';
import { logger } from '../../utils/logger.js';

/**
 * deliverables: one row per file the Stop hook copied into the project's
 * deliverables bucket (src/shared/deliverables.ts), for one session. The row
 * is what My Work links: GET /api/deliverables/:id/:filename serves the
 * bucket copy named here, never a path a client supplies.
 *
 * A row is keyed by (platform, session, bucket copy), so a re-fired Stop or a
 * second turn that touched the same file again inserts nothing; the same file
 * attached by another session gets its own row, linked to that session's
 * request. Rows are local only: the copies they name live on this machine.
 */
export interface DeliverableRow {
  id: number;
  project: string;
  content_session_id: string;
  platform_source: string;
  agent_id: string | null;
  title: string;
  kind: string;
  source_path: string;
  bucket_path: string;
  bytes: number;
  sha256: string;
  /** 1 when an agent attached it through a work-state field, 0 when the hook inferred it from a write. */
  declared: number;
  list_name: string | null;
  field: string | null;
  tool_use_id: string | null;
  occurred_at_epoch: number;
  created_at: string;
  created_at_epoch: number;
}

export interface RecordDeliverableInput {
  project: string;
  contentSessionId: string;
  platformSource: string;
  agentId?: string | null;
  title: string;
  kind: string;
  sourcePath: string;
  bucketPath: string;
  bytes: number;
  sha256: string;
  declared: boolean;
  listName?: string | null;
  field?: string | null;
  toolUseId?: string | null;
  occurredAtEpoch: number;
  createdAtEpoch?: number;
}

const DELIVERABLE_TABLE = `
    CREATE TABLE IF NOT EXISTS deliverables (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      platform_source TEXT NOT NULL,
      agent_id TEXT,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      source_path TEXT,
      bucket_path TEXT,
      bytes INTEGER,
      sha256 TEXT,
      declared INTEGER NOT NULL DEFAULT 0,
      list_name TEXT,
      field TEXT,
      tool_use_id TEXT,
      occurred_at_epoch INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL,
      source_event_id TEXT, output_slot TEXT, asset_version TEXT, unavailable_reason TEXT
    )
  `;

const REVIEW_FILES = `CREATE TABLE IF NOT EXISTS deliverable_review_files (
    deliverable_id INTEGER PRIMARY KEY REFERENCES deliverables(id) ON DELETE CASCADE,
    card_key TEXT NOT NULL UNIQUE,
    preview_due INTEGER
  )`;

/** One transaction preserves legacy detail links, review FKs, and the high water
 * mark of AUTOINCREMENT (including erased IDs above the last surviving row).
 * Foreign key enforcement stays on while rebuilding the parent and its child. */
function migrateBucketRows(db: Database): void {
  const columns = db.query<{ name: string; notnull: number }, []>('PRAGMA table_info(deliverables)').all();
  if (!columns.some(column => column.name === 'bucket_path' && column.notnull)) return;
  const sequence = db.query<{ seq: number }, []>("SELECT seq FROM sqlite_sequence WHERE name='deliverables'").get();
  db.exec(REVIEW_FILES);
  db.exec(`
    CREATE TEMP TABLE migrate_deliverable_reviews AS SELECT * FROM deliverable_review_files;
    DROP TABLE deliverable_review_files;
    ALTER TABLE deliverables RENAME TO migrate_deliverables;
  `);
  db.exec(DELIVERABLE_TABLE);
  const fields = 'id, project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256, declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch';
  db.exec(`INSERT INTO deliverables (${fields}) SELECT ${fields} FROM migrate_deliverables`);
  db.exec('DROP TABLE migrate_deliverables');
  if (sequence) db.query("UPDATE sqlite_sequence SET seq=max(seq,?) WHERE name='deliverables'").run(sequence.seq);
  db.exec(REVIEW_FILES);
  db.exec('INSERT INTO deliverable_review_files SELECT * FROM temp.migrate_deliverable_reviews');
  db.exec('DROP TABLE temp.migrate_deliverable_reviews');
}

export function createDeliverablesSchema(db: Database): void {
  db.transaction(() => initializeDeliverables(db)).immediate();
}

function initializeDeliverables(db: Database): void {
  migrateBucketRows(db);
  // Direct remote clients retain the file. Keep only the card's session ownership for erasure.
  db.run(`CREATE TABLE IF NOT EXISTS remote_deliverable_reviews (
    platform_source TEXT NOT NULL, content_session_id TEXT NOT NULL, card_key TEXT PRIMARY KEY
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_remote_deliverable_reviews_session ON remote_deliverable_reviews(platform_source, content_session_id)');
  db.exec(DELIVERABLE_TABLE);
  db.exec(`
    CREATE TABLE IF NOT EXISTS library_representations (
      sha256 TEXT PRIMARY KEY, content BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS library_inspection_requests (
      prompt_id INTEGER PRIMARY KEY REFERENCES user_prompts(id) ON DELETE CASCADE,
      binding TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS library_output_details (
      deliverable_id INTEGER PRIMARY KEY REFERENCES deliverables(id) ON DELETE CASCADE,
      prompt_id INTEGER NOT NULL, producer TEXT NOT NULL, signal TEXT, published_url TEXT,
      failure_code TEXT, manifest TEXT,
      stored_hash TEXT REFERENCES library_representations(sha256)
    );
    CREATE INDEX IF NOT EXISTS library_output_blob ON library_output_details(stored_hash);
    CREATE INDEX IF NOT EXISTS library_output_prompt ON library_output_details(prompt_id);
    CREATE TRIGGER IF NOT EXISTS library_remove_derivative AFTER DELETE ON library_output_details
    WHEN OLD.stored_hash IS NOT NULL BEGIN
      DELETE FROM library_representations WHERE sha256=OLD.stored_hash
        AND NOT EXISTS (SELECT 1 FROM library_output_details WHERE stored_hash=OLD.stored_hash);
    END;
    CREATE TABLE IF NOT EXISTS library_local_identity (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), device_id TEXT NOT NULL
    );
    INSERT OR IGNORE INTO library_local_identity VALUES (1, 'local-' || lower(hex(randomblob(16))));
    CREATE TABLE IF NOT EXISTS library_prompt_grant_checks (device_id TEXT PRIMARY KEY);
  `);
  // Earlier workers stored completed Library grant checks beside the Cloud Sync
  // cursor. Move only those keys, including checks made after a rollback.
  if (db.query("SELECT 1 FROM sqlite_master WHERE name='sync_state' AND type='table'").get()) {
    const prefix = 'library_prompt_grants_checked:';
    db.query(`INSERT OR IGNORE INTO library_prompt_grant_checks(device_id)
      SELECT substr(k, ?) FROM sync_state WHERE k GLOB ? AND v='1'`)
      .run(prefix.length + 1, prefix + '*');
    db.query("DELETE FROM sync_state WHERE k GLOB ? AND v='1'").run(prefix + '*');
  }
  const columns = db.query<{name:string},[]>('PRAGMA table_info(library_output_details)').all();
  if (!columns.some(c=>c.name==='focus_grant')) db.exec('ALTER TABLE library_output_details ADD COLUMN focus_grant TEXT');
  if (!columns.some(c=>c.name==='request_revision')) {
    db.exec('ALTER TABLE library_output_details ADD COLUMN request_revision TEXT');
    db.exec('ALTER TABLE library_output_details ADD COLUMN request_hash TEXT');
  }
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS ux_deliverables_occurrence ON deliverables(platform_source, content_session_id, source_event_id, output_slot, asset_version) WHERE source_event_id IS NOT NULL');
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS ux_deliverables_session_copy ON deliverables(platform_source, content_session_id, bucket_path)');
  db.run('CREATE INDEX IF NOT EXISTS idx_deliverables_project ON deliverables(project COLLATE NOCASE, created_at_epoch)');
  db.run('CREATE INDEX IF NOT EXISTS idx_deliverables_created ON deliverables(created_at_epoch DESC)');
  // Local lookup only. The synced card contains the opaque key, never this row ID or a disk path.
  db.exec(REVIEW_FILES);
  db.run('CREATE INDEX IF NOT EXISTS idx_deliverable_review_previews ON deliverable_review_files(preview_due) WHERE preview_due IS NOT NULL');
  db.run('CREATE TABLE IF NOT EXISTS deliverable_review_backfill (singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_id INTEGER NOT NULL)');
}

/** Inserts the row, or finds the same copy and promotes inferred metadata to an explicit attachment. */
export function recordDeliverable(db: Database, input: RecordDeliverableInput): { id: number; inserted: boolean } {
  const createdAtEpoch = input.createdAtEpoch ?? Date.now();
  const result = db.prepare(`
    INSERT OR IGNORE INTO deliverables (
      project, content_session_id, platform_source, agent_id, title, kind, source_path, bucket_path, bytes, sha256,
      declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.project, input.contentSessionId, input.platformSource, input.agentId ?? null, input.title, input.kind,
    input.sourcePath, input.bucketPath, input.bytes, input.sha256, input.declared ? 1 : 0, input.listName ?? null,
    input.field ?? null, input.toolUseId ?? null, input.occurredAtEpoch, new Date(createdAtEpoch).toISOString(), createdAtEpoch,
  );
  if (result.changes > 0) {
    const id = Number(result.lastInsertRowid);
    logger.debug('DB', 'Deliverable recorded', { id, project: input.project, bucketPath: input.bucketPath });
    return { id, inserted: true };
  }
  if (input.declared) {
    // A later turn can explicitly attach bytes an earlier Stop inferred.
    // Keep the stored copy and its URL, but retain the agent's title and
    // attachment provenance. Replayed inferred rows cannot undo this, and
    // repeated explicit declarations remain idempotent.
    db.prepare(`
      UPDATE deliverables SET declared = 1, title = ?, kind = ?, agent_id = ?,
        source_path = ?, list_name = ?, field = ?, tool_use_id = ?, occurred_at_epoch = ?
      WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ? AND declared = 0
    `).run(
      input.title, input.kind, input.agentId ?? null, input.sourcePath, input.listName ?? null,
      input.field ?? null, input.toolUseId ?? null, input.occurredAtEpoch,
      input.platformSource, input.contentSessionId, input.bucketPath,
    );
  }
  const existing = db.prepare('SELECT id FROM deliverables WHERE platform_source = ? AND content_session_id = ? AND bucket_path = ?')
    .get(input.platformSource, input.contentSessionId, input.bucketPath) as { id: number } | undefined;
  return { id: existing?.id ?? 0, inserted: false };
}

export function getDeliverable(db: Database, id: number): DeliverableRow | null {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  return (db.prepare('SELECT * FROM deliverables WHERE id = ? AND bucket_path IS NOT NULL AND source_path IS NOT NULL AND bytes IS NOT NULL AND sha256 IS NOT NULL').get(id) as DeliverableRow | undefined) ?? null;
}

/** Newest first, since `sinceEpoch`. The caller states its limit. */
export function getDeliverablesSince(db: Database, sinceEpoch: number, limit: number): DeliverableRow[] {
  return db.prepare('SELECT * FROM deliverables WHERE bucket_path IS NOT NULL AND source_path IS NOT NULL AND bytes IS NOT NULL AND sha256 IS NOT NULL AND created_at_epoch >= ? ORDER BY id DESC LIMIT ?').all(sinceEpoch, limit) as DeliverableRow[];
}

/** Persist an origin's metadata-only occurrence. The caller has established
 * the turn's privacy and session ownership before registering this version. */
export function recordUnavailableDeliverable(db: Database, input: Omit<RecordDeliverableInput,
  'bucketPath' | 'bytes' | 'sha256' | 'sourcePath'> & {
    sourceEventId: string; outputSlot: string; version: string;
    reason: Extract<FeedAssetAvailability, 'missing' | 'denied' | 'failed' | 'unsupported'>;
  }): { id: number; inserted: boolean } {
  const at = input.createdAtEpoch ?? Date.now();
  const identity = [input.platformSource, input.contentSessionId, input.sourceEventId, input.outputSlot, input.version] as const;
  const row = db.query(`INSERT INTO deliverables (
      platform_source, content_session_id, source_event_id, output_slot, asset_version, project, agent_id, title,
      kind, unavailable_reason, declared, list_name, field, tool_use_id, occurred_at_epoch, created_at, created_at_epoch
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(platform_source, content_session_id, source_event_id, output_slot, asset_version)
    WHERE source_event_id IS NOT NULL DO NOTHING`)
    .run(...identity, input.project, input.agentId ?? null, input.title, input.kind, input.reason,
      Number(input.declared), input.listName ?? null, input.field ?? null, input.toolUseId ?? null,
      input.occurredAtEpoch, new Date(at).toISOString(), at);
  if (row.changes) return { id: Number(row.lastInsertRowid), inserted: true };
  const existing = db.query<{ id: number }, [string,string,string,string,string]>(`
    SELECT id FROM deliverables WHERE platform_source=? AND content_session_id=? AND source_event_id=?
      AND output_slot=? AND asset_version=?`).get(...identity)!;
  return { id: existing.id, inserted: false };
}
