import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { foldSqliteProjectKey } from '../sqlite/project-read-keys.js';
import { scopeWorkStateEntries, type WorkStateEntry, type WorkStateFields } from '../sqlite/work-state.js';

export function createWorkStateRecoverySchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS work_state_recovery_receipts (
      source_key TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      session_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      payload_digest TEXT NOT NULL,
      project TEXT NOT NULL,
      list_name TEXT NOT NULL,
      work_state_entry_id INTEGER,
      created_at_epoch INTEGER NOT NULL
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_work_state_recovery_receipts_session ON work_state_recovery_receipts(source, session_id)');
}

export function buildRecoverySourceKey(coord: {
  source: string;
  messageId: string;
  storageOrder: number;
  ordinal: number;
  callIndex: number;
  itemIndex: number;
}): string {
  return `${coord.source}:${coord.messageId}:${coord.storageOrder}:${coord.ordinal}:${coord.callIndex}:${coord.itemIndex}`;
}

export function canonicalFieldsJson(fields: WorkStateFields): string {
  const sorted: WorkStateFields = {};
  for (const key of Object.keys(fields).sort()) {
    sorted[key] = fields[key];
  }
  return JSON.stringify(sorted);
}

export function computePayloadDigest(project: string, listName: string, fields: WorkStateFields): string {
  return createHash('sha256')
    .update(JSON.stringify([project.toLowerCase(), listName, canonicalFieldsJson(fields)]))
    .digest('hex');
}

export type ExistingRecoveryCheck =
  | { kind: 'new' }
  | { kind: 'already_recovered'; entryId: number | null }
  | { kind: 'digest_mismatch' }
  | { kind: 'already_present'; entryId: number | null };

export interface CommitRecoveredEntryInput {
  sourceKey: string;
  source: string;
  sessionId: string;
  messageId: string;
  payloadDigest: string;
  project: string;
  projects: string[];
  listName: string;
  fields: WorkStateFields;
  createdAtEpoch: number;
}

function plannedKey(project: string, listName: string, canonicalFields: string): string {
  return JSON.stringify([foldSqliteProjectKey(project), listName, canonicalFields]);
}

export class WorkStateRecoveryStore {
  private schemaReady = false;
  private readonly planned = new Map<string, WorkStateEntry>();

  constructor(private readonly store: SessionStore) {}

  // Each preview has its own store. Its earlier selections must be visible to
  // both duplicate detection and the write guard without inserting a row.
  planEntry(project: string, listName: string, fields: WorkStateFields, createdAtEpoch: number): void {
    this.planned.set(plannedKey(project, listName, canonicalFieldsJson(fields)), {
      id: 0, project, list_name: listName, fields, created_at_epoch: createdAtEpoch,
    });
  }

  getGuardEntries(projects: string[], listName: string): WorkStateEntry[] {
    const saved = this.store.getWorkStateEntries(projects, listName);
    if (!this.planned.size) return saved;
    const keys = new Set(this.store.getProjectReadKeys(projects).map(foldSqliteProjectKey));
    const pending = [...this.planned.values()].filter(entry =>
      entry.list_name === listName && keys.has(foldSqliteProjectKey(entry.project)));
    return saved.concat(scopeWorkStateEntries(pending, projects))
      .sort((left, right) => left.created_at_epoch - right.created_at_epoch);
  }

  private hasReceiptsTable(): boolean {
    if (this.schemaReady) return true;
    const row = this.store.db.query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'work_state_recovery_receipts'",
    ).get();
    if (row) {
      this.schemaReady = true;
      return true;
    }
    return false;
  }

  private ensureSchema(): void {
    if (this.schemaReady) return;
    createWorkStateRecoverySchema(this.store.db);
    this.schemaReady = true;
  }

  isRecoveredEntry(id: number): boolean {
    return this.hasReceiptsTable() && !!this.store.db.query(
      'SELECT 1 FROM work_state_recovery_receipts WHERE work_state_entry_id = ? LIMIT 1',
    ).get(id);
  }

  checkReceipt(sourceKey: string, payloadDigest: string) {
    if (this.hasReceiptsTable()) {
      const receipt = this.store.db.query<
        { payload_digest: string; work_state_entry_id: number | null },
        [string]
      >(
        'SELECT payload_digest, work_state_entry_id FROM work_state_recovery_receipts WHERE source_key = ?',
      ).get(sourceKey);

      if (receipt) {
        if (receipt.payload_digest !== payloadDigest) {
          return { kind: 'digest_mismatch' } as const;
        }
        return { kind: 'already_recovered', entryId: receipt.work_state_entry_id } as const;
      }
    }
    return null;
  }

  checkExisting(
    sourceKey: string,
    payloadDigest: string,
    project: string,
    projects: string[],
    listName: string,
    fields: WorkStateFields,
  ): ExistingRecoveryCheck {
    return this.checkReceipt(sourceKey, payloadDigest) ?? this.checkFields(project, projects, listName, fields);
  }

  checkFields(project: string, projects: string[], listName: string, fields: WorkStateFields): ExistingRecoveryCheck {
    const targetCanonical = canonicalFieldsJson(fields);
    const scopeProjects = projects.length > 0 ? projects : [project];
    const existingEntries = this.store.getWorkStateEntries(scopeProjects, listName);
    const match = existingEntries.find(entry => canonicalFieldsJson(entry.fields) === targetCanonical);
    if (match) {
      return { kind: 'already_present', entryId: match.id };
    }
    if (this.planned.size && this.store.getProjectReadKeys(scopeProjects).some(key =>
      this.planned.has(plannedKey(key, listName, targetCanonical)))) {
      return { kind: 'already_present', entryId: null };
    }

    return { kind: 'new' };
  }

  commitRecoveredEntry(input: CommitRecoveredEntryInput): {
    status: 'applied' | 'already_recovered' | 'digest_mismatch' | 'already_present';
    entryId: number | null;
  } {
    this.ensureSchema();
    return this.store.db.transaction(() => {
      const existing = this.checkExisting(
        input.sourceKey,
        input.payloadDigest,
        input.project,
        input.projects,
        input.listName,
        input.fields,
      );

      if (existing.kind === 'already_recovered') {
        return { status: 'already_recovered' as const, entryId: existing.entryId };
      }
      if (existing.kind === 'digest_mismatch') {
        return { status: 'digest_mismatch' as const, entryId: null };
      }
      if (existing.kind === 'already_present') {
        return { status: 'already_present' as const, entryId: existing.entryId };
      }

      const entryId = this.store.appendWorkStateEntry({
        project: input.project,
        listName: input.listName,
        fields: input.fields,
        createdAtEpoch: input.createdAtEpoch,
      });

      this.store.db.query(`
        INSERT INTO work_state_recovery_receipts (
          source_key, source, session_id, message_id, payload_digest,
          project, list_name, work_state_entry_id, created_at_epoch
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        input.sourceKey,
        input.source,
        input.sessionId,
        input.messageId,
        input.payloadDigest,
        input.project,
        input.listName,
        entryId,
        input.createdAtEpoch,
      );

      return { status: 'applied' as const, entryId };
    }).immediate();
  }
}
