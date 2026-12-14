import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { externalWorkCommitSignalPath } from '../../src/services/work-view/external-commit-signal.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import {
  buildRecoverySourceKey,
  createWorkStateRecoverySchema,
  computePayloadDigest,
  WorkStateRecoveryStore,
} from '../../src/services/recovery/recovery-store.js';

const tempDirs: string[] = [];

function createTestStore(): SessionStore {
  const dir = mkdtempSync(join(tmpdir(), 'claude-mem-pr002-store-'));
  tempDirs.push(dir);
  return new SessionStore(join(dir, 'claude-mem.db'));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('WorkStateRecoveryStore', () => {
  test('commits_entry_with_source_timestamp_and_is_idempotent_on_retry', () => {
    const store = createTestStore();
    try {
      const recoveryStore = new WorkStateRecoveryStore(store);
      const sourceKey = buildRecoverySourceKey({
        source: 'opencode',
        messageId: 'msg_01',
        storageOrder: 0,
        ordinal: 1,
        callIndex: 0,
        itemIndex: 0,
      });
      const fields = { task: 'recover-me', status: 'todo' };
      const payloadDigest = computePayloadDigest('demo-proj', 'sprint', fields);
      const sourceEpoch = 1_700_000_002_500;

      const first = recoveryStore.commitRecoveredEntry({
        sourceKey,
        source: 'opencode',
        sessionId: 'ses_01',
        messageId: 'msg_01',
        payloadDigest,
        project: 'demo-proj',
        projects: ['demo-proj'],
        listName: 'sprint',
        fields,
        createdAtEpoch: sourceEpoch,
      });
      expect(first.status).toBe('applied');
      expect(first.entryId).toBeGreaterThan(0);

      const second = recoveryStore.commitRecoveredEntry({
        sourceKey,
        source: 'opencode',
        sessionId: 'ses_01',
        messageId: 'msg_01',
        payloadDigest,
        project: 'demo-proj',
        projects: ['demo-proj'],
        listName: 'sprint',
        fields,
        createdAtEpoch: sourceEpoch,
      });
      expect(second.status).toBe('already_recovered');
      expect(second.entryId).toBe(first.entryId);

      const count = store.db.query<{ c: number }, []>('SELECT COUNT(*) AS c FROM work_state_entries').get()!.c;
      expect(count).toBe(1);
      const row = store.db.query<{ created_at_epoch: number }, []>('SELECT created_at_epoch FROM work_state_entries').get()!;
      expect(row.created_at_epoch).toBe(sourceEpoch);
    } finally {
      store.close();
    }
  });

  test('signals only committed new recoveries, never a rejected or duplicate receipt', () => {
    const store = createTestStore();
    const signal = externalWorkCommitSignalPath(store.db.filename);
    const recovery = new WorkStateRecoveryStore(store);
    const fields = { task: 'recover-me', status: 'todo' };
    const input = { sourceKey: 'wake-1', source: 'opencode', sessionId: 'session',
      messageId: 'message', payloadDigest: computePayloadDigest('demo', 'sprint', fields),
      project: 'demo', projects: ['demo'], listName: 'sprint', fields, createdAtEpoch: 1700000000000 };
    try {
      createWorkStateRecoverySchema(store.db);
      store.db.run(`CREATE TRIGGER fail_recovery BEFORE INSERT ON work_state_recovery_receipts
        BEGIN SELECT RAISE(ABORT, 'rejected'); END`);
      expect(() => recovery.commitRecoveredEntry(input)).toThrow('rejected');
      expect(existsSync(signal)).toBe(false);
      store.db.run('DROP TRIGGER fail_recovery');
      expect(recovery.commitRecoveredEntry(input).status).toBe('applied');
      const first = readFileSync(signal, 'utf8');
      expect(first).toMatch(/^[0-9a-f-]{36}$/);
      expect(recovery.commitRecoveredEntry(input).status).toBe('already_recovered');
      expect(readFileSync(signal, 'utf8')).toBe(first);
    } finally { store.close(); }
  });

  test('refuses_digest_mismatch_without_overwriting', () => {
    const store = createTestStore();
    try {
      const recoveryStore = new WorkStateRecoveryStore(store);
      const sourceKey = buildRecoverySourceKey({
        source: 'opencode',
        messageId: 'msg_02',
        storageOrder: 0,
        ordinal: 0,
        callIndex: 0,
        itemIndex: 0,
      });
      const fieldsA = { task: 'original', status: 'todo' };
      const digestA = computePayloadDigest('demo-proj', 'sprint', fieldsA);
      const first = recoveryStore.commitRecoveredEntry({
        sourceKey,
        source: 'opencode',
        sessionId: 'ses_02',
        messageId: 'msg_02',
        payloadDigest: digestA,
        project: 'demo-proj',
        projects: ['demo-proj'],
        listName: 'sprint',
        fields: fieldsA,
        createdAtEpoch: 1_700_000_003_000,
      });
      expect(first.status).toBe('applied');

      const fieldsB = { task: 'tampered', status: 'done' };
      const digestB = computePayloadDigest('demo-proj', 'sprint', fieldsB);
      const second = recoveryStore.commitRecoveredEntry({
        sourceKey,
        source: 'opencode',
        sessionId: 'ses_02',
        messageId: 'msg_02',
        payloadDigest: digestB,
        project: 'demo-proj',
        projects: ['demo-proj'],
        listName: 'sprint',
        fields: fieldsB,
        createdAtEpoch: 1_700_000_003_000,
      });
      expect(second.status).toBe('digest_mismatch');

      const count = store.db.query<{ c: number }, []>('SELECT COUNT(*) AS c FROM work_state_entries').get()!.c;
      expect(count).toBe(1);
    } finally {
      store.close();
    }
  });

  test('detects_already_present_identical_entry_via_project_case_alias_before_first_receipt', () => {
    const store = createTestStore();
    try {
      const existingId = store.appendWorkStateEntry({
        project: 'Demo-Proj',
        listName: 'sprint',
        fields: { status: 'todo', task: 'already-there' },
        createdAtEpoch: 1_700_000_001_000,
      });
      const recoveryStore = new WorkStateRecoveryStore(store);
      const fields = { task: 'already-there', status: 'todo' };
      const check = recoveryStore.checkExisting(
        'opencode:msg_03:0:0:0:0',
        computePayloadDigest('demo-proj', 'sprint', fields),
        'demo-proj',
        ['demo-proj'],
        'sprint',
        fields,
      );
      expect(check).toEqual({ kind: 'already_present', entryId: existingId });
    } finally {
      store.close();
    }
  });

  test('creates_receipts_table_lazily_without_status_column_or_schema_version_bump', () => {
    const store = createTestStore();
    try {
      const maxVersionBefore = store.db.query<{ v: number }, []>('SELECT MAX(version) AS v FROM schema_versions').get()!.v;
      const beforeTable = store.db.query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='work_state_recovery_receipts'",
      ).get();
      expect(beforeTable).toBeNull();

      const recoveryStore = new WorkStateRecoveryStore(store);
      const fields = { task: 'lazy-task', status: 'todo' };
      // Read-only checkExisting must not create the table either
      expect(
        recoveryStore.checkExisting(
          'opencode:msg_lazy:0:0:0:0',
          computePayloadDigest('demo-proj', 'sprint', fields),
          'demo-proj',
          ['demo-proj'],
          'sprint',
          fields,
        ),
      ).toEqual({ kind: 'new' });
      const afterCheckTable = store.db.query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='work_state_recovery_receipts'",
      ).get();
      expect(afterCheckTable).toBeNull();

      recoveryStore.commitRecoveredEntry({
        sourceKey: 'opencode:msg_lazy:0:0:0:0',
        source: 'opencode',
        sessionId: 'ses_lazy',
        messageId: 'msg_lazy',
        payloadDigest: computePayloadDigest('demo-proj', 'sprint', fields),
        project: 'demo-proj',
        projects: ['demo-proj'],
        listName: 'sprint',
        fields,
        createdAtEpoch: 1_700_000_004_000,
      });

      const columns = store.db.query<{ name: string }, []>('PRAGMA table_info(work_state_recovery_receipts)').all();
      expect(columns.map(c => c.name)).not.toContain('status');
      const maxVersionAfter = store.db.query<{ v: number }, []>('SELECT MAX(version) AS v FROM schema_versions').get()!.v;
      expect(maxVersionAfter).toBe(maxVersionBefore);
    } finally {
      store.close();
    }
  });
});
