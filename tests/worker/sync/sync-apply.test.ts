// Phase 2 verification (plan 2026-07-17): migration v41 + the SyncApply
// apply path, using SessionStore over an in-memory database.

import { describe, it, expect, beforeEach, afterEach, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SyncApply, type SyncOp } from '../../../src/services/sync/SyncApply.js';
import { CloudSync } from '../../../src/services/sync/CloudSync.js';
import { decodeChanges } from '../../../src/services/sync/SyncClient.js';
import type { CanonicalHubChange, CanonicalWireOp } from '../../../src/services/sync/CanonicalContent.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { onContextInvalidation } from '../../../src/shared/context-invalidation.js';
import { _resetRedactionConfigCache } from '../../../src/utils/redaction.js';

const ISO = '2026-07-09T00:00:00.000Z';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const SELF = 'device-fixture';
const REMOTE = 'device-a';
const FIXED_NOW = 1752000000000;

const REMOTE_EPOCH = 1751328000000;
const REMOTE_ISO = new Date(REMOTE_EPOCH).toISOString();

function obsBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    memory_session_id: 'mem-remote-1',
    project: 'proj-remote',
    text: null,
    type: 'discovery',
    title: 'Remote observation',
    subtitle: 'Remote sub',
    facts: '["remote fact"]',
    narrative: 'remote narrative body',
    concepts: '["concept-r"]',
    files_read: '["/remote.ts"]',
    files_modified: '[]',
    prompt_number: 1,
    discovery_tokens: 7,
    content_hash: 'hash-r1',
    generated_by_model: null,
    agent_type: null,
    agent_id: null,
    metadata: null,
    merged_into_project: null,
    created_at: REMOTE_ISO,
    created_at_epoch: REMOTE_EPOCH,
    ...overrides,
  };
}

function sumBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    memory_session_id: 'mem-remote-1',
    project: 'proj-remote',
    request: 'Remote request',
    investigated: 'Remote investigated',
    learned: 'Remote learned',
    completed: 'Remote completed',
    next_steps: 'Remote next',
    files_read: null,
    files_edited: null,
    notes: null,
    prompt_number: 1,
    discovery_tokens: 0,
    merged_into_project: null,
    created_at: REMOTE_ISO,
    created_at_epoch: REMOTE_EPOCH + 1,
    ...overrides,
  };
}

function promptBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    content_session_id: 'sess-remote-1',
    prompt_number: 1,
    prompt_text: 'remote prompt text',
    created_at: REMOTE_ISO,
    created_at_epoch: REMOTE_EPOCH + 2,
    memory_session_id: 'mem-remote-1',
    project: 'proj-remote',
    platform_source: 'claude',
    ...overrides,
  };
}

function op(
  seq: number | string,
  kind: SyncOp['kind'],
  originId: string,
  body: Record<string, unknown> | string,
  opts: { device?: string; rev?: number | string } = {}
): SyncOp {
  return {
    seq: String(seq),
    kind,
    origin_device: opts.device ?? REMOTE,
    origin_id: originId,
    rev: String(opts.rev ?? 1),
    body: typeof body === 'string' ? body : JSON.stringify(body),
    server_ts: REMOTE_EPOCH + (typeof seq === 'number' ? seq : 0),
  };
}

describe('SyncApply', () => {
  let db: Database;

  function makeApply(options: { deviceId?: string } = {}): SyncApply {
    return new SyncApply(db, {
      deviceId: options.deviceId ?? SELF,
      now: () => FIXED_NOW,
    });
  }

  /** Batch of one observation + one summary + one prompt from REMOTE. */
  function remoteBatch(): SyncOp[] {
    return [
      op(1, 'observation', '11', obsBody()),
      op(2, 'summary', '21', sumBody()),
      op(3, 'prompt', '31', promptBody()),
    ];
  }

  function count(table: string): number {
    return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  }

  function snapshot(table: string): unknown[] {
    return db.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
  }

  function isFts5Available(): boolean {
    try {
      db.run('CREATE VIRTUAL TABLE _fts5_probe USING fts5(test_column)');
      db.run('DROP TABLE _fts5_probe');
      return true;
    } catch {
      return false;
    }
  }

  beforeEach(() => {
    db = new Database(':memory:');
    new SessionStore(db);
    db.prepare(`
      INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, started_at, started_at_epoch, status)
      VALUES ('sess-abc', 'mem-1', 'proj-x', ?, 1751234567000, 'active')
    `).run(ISO);
  });

  afterEach(() => {
    db.close();
  });

  it('uses an observation’s explicit source for a new replica session without relabelling native sessions', () => {
    const metadata = JSON.stringify({ platformSource: 'Skydive', cmem_provenance_v1: { producer: 'Skydive', transport: 'Shortcuts' } });
    const body = obsBody({ metadata, generated_by_model: 'fixture-model' });
    const apply = makeApply();
    expect(apply.applyOps([
      op(1, 'observation', '11', body),
      op(2, 'observation', '12', { ...body, memory_session_id: 'mem-1' }),
    ]).applied).toBe(2);
    const session = db.prepare('SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ?');
    expect(session.get('mem-remote-1')).toEqual({ platform_source: 'skydive' });
    expect(session.get('mem-1')).toEqual({ platform_source: 'claude' });
    const search = new SessionSearch(db);
    const [row] = search.searchObservations('remote', { platformSource: 'skydive' });
    expect(row.provenance).toEqual({ platformSource: 'skydive', producer: 'Skydive', transport: 'Shortcuts', model: 'fixture-model' });
    expect(row).not.toHaveProperty('metadata');
  });

  it('announces committed search document changes without scanning on work-state or session-title changes', () => {
    const notify = mock(() => expect(db.inTransaction).toBe(false));
    const apply = new SyncApply(db, { deviceId: SELF, onSearchDocumentsChanged: notify });
    expect(apply.applyOps([
      op(1, 'work_state', '1', { project: 'proj-x', list_name: 'tasks',
        fields: '{"title":"Remote task"}', created_at_epoch: REMOTE_EPOCH }),
      op(2, 'mutation', 'title', { op: 'set_title', target: { memory_session_id: 'mem-1' },
        fields: { custom_title: 'New session title' } }),
    ]).applied).toBe(2);
    expect(notify).not.toHaveBeenCalled();
    expect(apply.applyOps([op(3, 'observation', '11', obsBody())]).applied).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('acknowledges a committed batch even when the local search notification throws', () => {
    const notify = mock(() => { throw new Error('fixture search notification failed'); });
    const apply = new SyncApply(db, { deviceId: SELF, onSearchDocumentsChanged: notify });
    const batch = [op(1, 'observation', '11', obsBody())];
    expect(apply.applyOps(batch)).toMatchObject({ applied: 1, cursor: '1' });
    expect(db.query('SELECT synced_at FROM observations').get()).toMatchObject({ synced_at: expect.anything() });
    expect(apply.applyOps(batch)).toMatchObject({ applied: 0, skippedCursor: 1, cursor: '1' });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('notifies the local search index after the commit even when a context listener throws', () => {
    const notify = mock(() => {
      expect(db.inTransaction).toBe(false);
      expect(count('observations')).toBe(1);
    });
    const apply = new SyncApply(db, { deviceId: SELF, onSearchDocumentsChanged: notify });
    const unsubscribe = onContextInvalidation(() => { throw new Error('fixture context listener failed'); });
    try {
      expect(() => apply.applyOps([op(1, 'observation', '11', obsBody())])).toThrow('fixture context listener failed');
      expect(notify).toHaveBeenCalledTimes(1);
      expect(apply.getCursor()).toBe('1');
    } finally {
      unsubscribe();
    }
  });

  it('indexes a recovered observation but skips recovery of a work-state row', () => {
    const notify = mock(() => {});
    const apply = new SyncApply(db, { deviceId: SELF, onSearchDocumentsChanged: notify });
    // Force a retryable constraint while leaving the production retry path in charge.
    db.run(`
      CREATE TRIGGER fixture_block_task BEFORE INSERT ON work_state_entries
      BEGIN SELECT RAISE(ABORT, 'fixture blocked task'); END;
      CREATE TRIGGER fixture_block_observation BEFORE INSERT ON observations
      BEGIN SELECT RAISE(ABORT, 'fixture blocked observation'); END;
    `);
    const canonical = (seq: number, kind: SyncOp['kind'], body: Record<string, unknown>): SyncOp => ({
      ...op(seq, kind, String(seq), body),
      entity_id: `${kind}:${seq}`, entity_rev: '1', operation_sha256: `sha-${seq}`,
    });
    const task = { project: 'proj-x', list_name: 'tasks', fields: '{"title":"Task"}', created_at_epoch: REMOTE_EPOCH };
    expect(apply.applyOps([canonical(1, 'work_state', task), canonical(2, 'observation', obsBody())]).quarantined).toBe(2);
    const page = (seq: number) => op(seq, 'work_state', 'echo', task, { device: SELF });
    db.run('DROP TRIGGER fixture_block_task');
    apply.applyOps([page(3)]);
    expect(count('work_state_entries')).toBe(1);
    expect(notify).not.toHaveBeenCalled();
    db.run('DROP TRIGGER fixture_block_observation');
    apply.applyOps([page(4)]);
    expect(count('observations')).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  // ---------------------------------------------------------------------------
  // Migration v41
  // ---------------------------------------------------------------------------

  describe('migration v41', () => {
    it('adds origin columns, sync_rev, the partial unique index, and sync_state', () => {
      for (const table of ['observations', 'session_summaries', 'user_prompts']) {
        const cols = db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>;
        const names = new Set(cols.map(c => c.name));
        expect(names.has('origin_device_id')).toBe(true);
        expect(names.has('origin_local_id')).toBe(true);
        const syncRev = cols.find(c => c.name === 'sync_rev')!;
        expect(syncRev.type).toBe('TEXT');
        expect(syncRev.notnull).toBe(1);
        expect(syncRev.dflt_value).toBe("'1'");

        const indexes = db.query(`PRAGMA index_list(${table})`).all() as Array<{ name: string; unique: number; partial: number }>;
        const originIndex = indexes.find(i => i.name === `ux_${table}_origin`)!;
        expect(originIndex.unique).toBe(1);
        expect(originIndex.partial).toBe(1);
      }

      const syncState = db.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='sync_state'`).all();
      expect(syncState.length).toBe(1);
      const version = db.prepare('SELECT version FROM schema_versions WHERE version = 41').get();
      expect(version).not.toBeNull();
    });

    it('is idempotent — re-running the constructor changes nothing', () => {
      new SessionStore(db);
      const cols = db.query('PRAGMA table_info(observations)').all() as Array<{ name: string }>;
      expect(cols.filter(c => c.name === 'origin_device_id').length).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // Row application
  // ---------------------------------------------------------------------------

  it('applies remote row ops: origin identity, preserved timestamps, pre-stamped synced_at, stub session', () => {
    const apply = makeApply();
    const result = apply.applyOps(remoteBatch(), { epoch: 'epoch-1' });

    expect(result).toEqual({
      applied: 3,
      skippedOwn: 0,
      skippedStale: 0,
      skippedCursor: 0,
      quarantined: 0,
      cursor: '3',
      epochReset: false,
    });
    expect(apply.getCursor()).toBe('3');
    expect(apply.getEpoch()).toBe('epoch-1');

    const obs = db.prepare(`SELECT * FROM observations WHERE origin_device_id = ? AND origin_local_id = '11'`).get(REMOTE) as any;
    expect(obs.title).toBe('Remote observation');
    expect(obs.created_at_epoch).toBe(REMOTE_EPOCH);   // remote timestamp preserved
    expect(obs.created_at).toBe(REMOTE_ISO);
    expect(obs.synced_at).toBe(FIXED_NOW);             // NEVER NULL on an applied row
    expect(obs.sync_rev).toBe('1');

    const sum = db.prepare(`SELECT * FROM session_summaries WHERE origin_device_id = ? AND origin_local_id = '21'`).get(REMOTE) as any;
    expect(sum.request).toBe('Remote request');
    expect(sum.synced_at).toBe(FIXED_NOW);

    // FK is enforced, sessions do not sync → a stub session must exist and
    // the prompt must link to it.
    const stub = db.prepare(`SELECT * FROM sdk_sessions WHERE memory_session_id = 'mem-remote-1'`).get() as any;
    expect(stub).not.toBeNull();
    expect(stub.project).toBe('proj-remote');
    const prompt = db.prepare(`SELECT * FROM user_prompts WHERE origin_device_id = ? AND origin_local_id = '31'`).get(REMOTE) as any;
    expect(prompt.prompt_text).toBe('remote prompt text');
    expect(prompt.session_db_id).toBe(stub.id);
    expect(prompt.synced_at).toBe(FIXED_NOW);
  });

  for (const [unit, epoch] of [['seconds', REMOTE_EPOCH / 1000], ['milliseconds', REMOTE_EPOCH]] as const) {
    it(`derives ISO dates from ${unit} without rewriting the remote epoch`, () => {
      const time = { created_at: undefined, created_at_epoch: epoch };
      const result = makeApply().applyOps([
        op(1, 'observation', '11', obsBody(time)),
        op(2, 'summary', '21', sumBody(time)),
        op(3, 'prompt', '31', promptBody(time)),
        op(4, 'work_state', '41', { project: 'proj-remote', list_name: 'tasks', fields: '{"title":"Task"}', ...time }),
      ]);

      expect(result.applied).toBe(4);
      for (const table of ['observations', 'session_summaries', 'user_prompts', 'work_state_entries']) {
        expect(db.prepare(`SELECT created_at, created_at_epoch FROM ${table}`).get())
          .toEqual({ created_at: REMOTE_ISO, created_at_epoch: epoch });
      }
      expect(db.prepare("SELECT started_at, started_at_epoch FROM sdk_sessions WHERE memory_session_id = 'mem-remote-1'").get())
        .toEqual({ started_at: REMOTE_ISO, started_at_epoch: epoch });
    });
  }

  it('keeps a supplied row timestamp and derives the session start from its seconds epoch', () => {
    const createdAt = '2025-07-01T00:00:00Z';
    const observation = obsBody({ created_at: createdAt, created_at_epoch: REMOTE_EPOCH / 1000 });
    expect(makeApply().applyOps([op(1, 'observation', '11', observation)]).applied).toBe(1);

    expect(db.prepare('SELECT created_at FROM observations').get()).toEqual({ created_at: createdAt });
    expect(db.prepare("SELECT started_at FROM sdk_sessions WHERE memory_session_id = 'mem-remote-1'").get())
      .toEqual({ started_at: REMOTE_ISO });
  });

  it('uses the memory_session_id as stub content id when only observations arrive, and later prompts adopt the stub', () => {
    const apply = makeApply();
    apply.applyOps([op(1, 'observation', '11', obsBody())]);
    const stub = db.prepare(`SELECT * FROM sdk_sessions WHERE memory_session_id = 'mem-remote-1'`).get() as any;
    expect(stub.content_session_id).toBe('mem-remote-1'); // fallback — obs bodies carry no content id
    expect(stub.status).toBe('completed');

    apply.applyOps([op(2, 'prompt', '31', promptBody())]);
    const prompt = db.prepare(`SELECT session_db_id FROM user_prompts WHERE origin_local_id = '31'`).get() as any;
    expect(prompt.session_db_id).toBe(stub.id); // linked via memory_session_id, no second stub
    expect(count('sdk_sessions')).toBe(2); // native seed + one stub
  });

  it('does not reimport a deleted session through its memory id or retain its stale prompt body', () => {
    const store = new SessionStore(db);
    store.markSessionDeleted('claude', 'sess-abc', 'mem-1');
    db.prepare("DELETE FROM sdk_sessions WHERE content_session_id = 'sess-abc'").run();
    const apply = makeApply();
    const result = apply.applyOps([
      op(1, 'observation', '11', obsBody({ memory_session_id: 'mem-1' })),
      op(2, 'summary', '21', sumBody({ memory_session_id: 'mem-1' })),
      op(3, 'prompt', '31', promptBody({ content_session_id: 'sess-abc', memory_session_id: 'mem-1' })),
    ]);
    expect(result.skippedStale).toBe(3);
    expect(result.quarantined).toBe(0);
    expect(count('sdk_sessions')).toBe(0);
    expect(count('observations')).toBe(0);
    expect(count('session_summaries')).toBe(0);
    expect(count('user_prompts')).toBe(0);
    expect(count('sync_pull_quarantine')).toBe(0);
  });

  for (const memorySessionId of [null, 'memory-after-deletion']) {
    it(`applies a post-deletion prompt with ${memorySessionId ?? 'no memory id yet'} before advancing the cursor`, () => {
      const store = new SessionStore(db);
      store.markSessionDeleted('claude', 'sess-abc', 'mem-1');
      const cutoff = store.getSessionDeletedAtEpochMs('claude', 'sess-abc')!;
      db.prepare("DELETE FROM sdk_sessions WHERE content_session_id = 'sess-abc'").run();
      const apply = makeApply();
      const result = apply.applyOps([{
        ...op(1, 'prompt', 'new-prompt', promptBody({
          content_session_id: 'sess-abc', memory_session_id: memorySessionId,
          created_at_epoch: cutoff + 1, created_at: new Date(cutoff + 1).toISOString(),
        })),
        entity_id: 'prompt:new-prompt', entity_rev: '1', operation_sha256: 'post-deletion-prompt',
      }]);
      expect(result.applied).toBe(1);
      expect(result.skippedStale).toBe(0);
      expect(result.quarantined).toBe(0);
      expect(apply.getCursor()).toBe('1');
      const prompt = db.prepare('SELECT prompt_text, session_db_id, synced_at FROM user_prompts').get() as any;
      expect(prompt).toMatchObject({ prompt_text: 'remote prompt text', synced_at: FIXED_NOW });
      expect(db.prepare('SELECT content_session_id, memory_session_id, started_at_epoch FROM sdk_sessions WHERE id = ?').get(prompt.session_db_id))
        .toEqual({ content_session_id: 'sess-abc', memory_session_id: memorySessionId, started_at_epoch: cutoff + 1 });
      expect(db.prepare('SELECT entity_rev, deleted FROM sync_entity_heads').get())
        .toEqual({ entity_rev: '1', deleted: 0 });
    });
  }

  it('keeps old, untimed, and deleted-memory rows out despite later hub delivery', () => {
    const store = new SessionStore(db);
    store.markSessionDeleted('claude', 'sess-abc', 'mem-1');
    const cutoff = store.getSessionDeletedAtEpochMs('claude', 'sess-abc')!;
    db.prepare("DELETE FROM sdk_sessions WHERE content_session_id = 'sess-abc'").run();
    const apply = makeApply();
    const result = apply.applyOps([
      ...[cutoff - 1, cutoff, null].map((createdAtEpoch, index) => ({
        ...op(index + 1, 'prompt', `old-prompt-${index}`, promptBody({
          content_session_id: 'sess-abc', memory_session_id: null, created_at_epoch: createdAtEpoch,
        })),
        server_ts: cutoff + 1000,
      })),
      op(4, 'observation', 'old-observation', obsBody({ memory_session_id: 'mem-1', created_at_epoch: cutoff + 1 })),
      op(5, 'summary', 'old-summary', sumBody({ memory_session_id: 'mem-1', created_at_epoch: cutoff + 1 })),
      op(6, 'prompt', 'old-memory-prompt', promptBody({
        content_session_id: 'sess-abc', memory_session_id: 'mem-1', created_at_epoch: cutoff + 1,
      })),
    ]);
    expect(result.skippedStale).toBe(6);
    expect(result.quarantined).toBe(0);
    expect(apply.getCursor()).toBe('6');
    for (const table of ['sdk_sessions', 'observations', 'session_summaries', 'user_prompts']) expect(count(table)).toBe(0);
  });

  for (const includeMemories of [false, true]) {
    it(`receives post-deletion work through the real push mapping (${includeMemories ? 'observations first' : 'prompt only'})`, async () => {
      const store = new SessionStore(db);
      store.markSessionDeleted('claude', 'sess-abc', 'mem-1');
      const cutoff = store.getSessionDeletedAtEpochMs('claude', 'sess-abc')!;
      db.prepare("DELETE FROM sdk_sessions WHERE content_session_id = 'sess-abc'").run();
      const origin = new Database(':memory:');
      new SessionStore(origin, { syncOpsEnabled: false });
      const dir = mkdtempSync(join(tmpdir(), 'cmem-sync-cutoff-'));
      const changes: CanonicalHubChange[] = [];
      const sync = new CloudSync(origin, {
        CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'test-token', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'test-user',
        CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://hub.test',
        CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: REMOTE, CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'test',
      }, {
        settingsPath: join(dir, 'settings.json'),
        fetchImpl: (async (_input, init) => {
          const { ops } = JSON.parse(String(init?.body)) as { ops: CanonicalWireOp[] };
          const acked = ops.map(wire => {
            const envelope = JSON.parse(wire.body);
            const seq = String(changes.length + 1);
            changes.push({ ...wire, seq, server_ts: String(cutoff + 5000) });
            return { id: envelope.id, kind: envelope.kind, origin_local_id: envelope.origin_local_id,
              entity_rev: envelope.entity_rev, operation_sha256: wire.operation_sha256, seq };
          });
          return Response.json({ acked, head_seq: String(changes.length), projected_seq: String(changes.length) });
        }) as typeof fetch,
      });
      try {
        const createdAt = new Date(cutoff + 1).toISOString();
        origin.prepare(`INSERT INTO sdk_sessions
          (content_session_id, memory_session_id, project, started_at, started_at_epoch, status)
          VALUES ('sess-abc', 'memory-after-deletion', 'proj-remote', ?, ?, 'completed')`).run(createdAt, cutoff + 1);
        if (includeMemories) {
          origin.prepare(`INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
            VALUES ('memory-after-deletion', 'proj-remote', 'discovery', 'new observation', ?, ?)`).run(createdAt, cutoff + 1);
          origin.prepare(`INSERT INTO session_summaries (memory_session_id, project, request, created_at, created_at_epoch)
            VALUES ('memory-after-deletion', 'proj-remote', 'new summary', ?, ?)`).run(createdAt, cutoff + 1);
        }
        origin.prepare(`INSERT INTO user_prompts
          (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
          VALUES (1, 'sess-abc', 1, 'resumed prompt', ?, ?)`).run(createdAt, cutoff + 1);
        await sync.flush();
        // Exercise CloudSync's actual kind order and canonical decoder, not a
        // hand-built SyncOp whose field types/order could differ from the wire.
        expect(changes.map(change => JSON.parse(change.body).kind))
          .toEqual(includeMemories ? ['observation', 'summary', 'prompt'] : ['prompt']);
        const apply = makeApply();
        const result = apply.applyOps(decodeChanges(changes), { requireContiguous: true });
        expect(result.applied).toBe(changes.length);
        expect(result.quarantined).toBe(0);
        expect(apply.getCursor()).toBe(String(changes.length));
        expect(db.prepare(`SELECT up.prompt_text, s.memory_session_id FROM user_prompts up
          JOIN sdk_sessions s ON s.id = up.session_db_id`).get())
          .toEqual({ prompt_text: 'resumed prompt', memory_session_id: 'memory-after-deletion' });
        expect(count('observations')).toBe(includeMemories ? 1 : 0);
        expect(count('session_summaries')).toBe(includeMemories ? 1 : 0);
      } finally {
        sync.stop();
        origin.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it('does not park title or prompt-link mutations for a deleted session', () => {
    const store = new SessionStore(db);
    store.markSessionDeleted('claude', 'sess-abc', 'mem-1');
    db.prepare("DELETE FROM sdk_sessions WHERE content_session_id = 'sess-abc'").run();
    const apply = makeApply();
    const result = apply.applyOps([
      op(1, 'mutation', 'title-content', {
        op: 'set_title', target: { content_session_id: 'sess-abc', platform_source: 'claude' },
        fields: { custom_title: 'old title' },
      }),
      op(2, 'mutation', 'title-memory', {
        op: 'set_title', target: { memory_session_id: 'mem-1' },
        fields: { custom_title: 'old title' },
      }),
      op(3, 'mutation', 'link-memory', {
        op: 'set_prompt_session', target: { origin_device_id: REMOTE, origin_local_id: 'old-prompt' },
        fields: { memory_session_id: 'mem-1', content_session_id: 'sess-abc', platform_source: 'claude' },
      }),
    ]);
    expect(result.skippedStale).toBe(3);
    expect(result.quarantined).toBe(0);
    expect(count('sdk_sessions')).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM sync_state WHERE k LIKE 'parked_title:%'").get()).toEqual({ n: 0 });
  });

  // ---------------------------------------------------------------------------
  // Idempotency
  // ---------------------------------------------------------------------------

  it('is idempotent: same batch twice → identical DB state (cursor layer + upsert layer)', () => {
    const apply = makeApply();
    const batch = remoteBatch();

    apply.applyOps(batch, { epoch: 'epoch-1' });
    const tables = ['observations', 'session_summaries', 'user_prompts', 'sdk_sessions'];
    const first = tables.map(snapshot);

    // Layer 1: cursor skip.
    const again = apply.applyOps(batch, { epoch: 'epoch-1' });
    expect(again.skippedCursor).toBe(3);
    expect(again.applied).toBe(0);
    expect(tables.map(snapshot)).toEqual(first);

    // Layer 2: true upsert idempotency — epoch reset forces a full re-pull
    // from seq 0 over rows that already exist.
    const reset = apply.applyOps(batch, { epoch: 'epoch-2' });
    expect(reset.epochReset).toBe(true);
    expect(apply.getCursor()).toBe('0');

    const replay = apply.applyOps(batch, { epoch: 'epoch-2' });
    expect(replay.epochReset).toBe(false);
    expect(replay.applied).toBe(0);
    expect(replay.skippedStale).toBe(3); // same rev = same content = skip
    expect(replay.cursor).toBe('3');
    expect(tables.map(snapshot)).toEqual(first);
    expect(apply.getCursor()).toBe('3');
    expect(apply.getEpoch()).toBe('epoch-2');
  });

  // ---------------------------------------------------------------------------
  // Atomicity: cursor moves with the rows or not at all
  // ---------------------------------------------------------------------------

  function quarantined(): Array<{ seq: string; kind: string | null; origin_local_id: string | null; reason: string; raw_body: string }> {
    return db.prepare(`
      SELECT seq, kind, origin_local_id, reason, raw_body FROM sync_pull_quarantine ORDER BY id
    `).all() as Array<{ seq: string; kind: string | null; origin_local_id: string | null; reason: string; raw_body: string }>;
  }

  it('sets aside an op whose timestamp is outside the JS Date range instead of wedging the pull', () => {
    const apply = makeApply();
    // 8.64e15 is the largest epoch a JS Date can hold; this value is a safe
    // integer, so validation lets it through, then new Date(x).toISOString()
    // throws a RangeError (not an "unapplicable op" error) and the batch —
    // cursor included — rolled back forever.
    const outOfRange = 8_640_000_000_000_001;

    const result = apply.applyOps([
      op(1, 'observation', '11', obsBody({ created_at_epoch: outOfRange })),
      op(2, 'summary', '21', sumBody({ created_at_epoch: outOfRange })),
      op(3, 'prompt', '31', promptBody({ created_at_epoch: outOfRange })),
      op(4, 'observation', '12', obsBody({ memory_session_id: 'mem-remote-2', created_at_epoch: REMOTE_EPOCH })),
    ]);

    expect(result.quarantined).toBe(3);
    expect(result.applied).toBe(1);
    expect(apply.getCursor()).toBe('4');
    expect(quarantined().map(row => row.seq)).toEqual(['1', '2', '3']);
  });

  it('sets aside an op that can never apply and moves the cursor past it, keeping the rest of the batch', () => {
    const apply = makeApply();
    const poisoned = [
      op(1, 'observation', '11', obsBody()),
      op(2, 'prompt', '31', 'not json{'),
      op(3, 'summary', '21', sumBody()),
    ];

    const result = apply.applyOps(poisoned);

    expect(result.applied).toBe(2);
    expect(result.quarantined).toBe(1);
    expect(apply.getCursor()).toBe('3');
    expect(count('observations')).toBe(1);
    expect(count('session_summaries')).toBe(1);
    expect(count('user_prompts')).toBe(0);
    expect(quarantined()).toEqual([{
      seq: '2',
      kind: 'prompt',
      origin_local_id: '31',
      reason: expect.stringMatching(/not parseable JSON/),
      raw_body: 'not json{',
    }]);
  });

  it('rolls back only the failing op: its partial writes (stub session) do not survive the set-aside', () => {
    const apply = makeApply();
    // Valid enough to create a stub session, then fails on a typed field.
    const result = apply.applyOps([
      op(1, 'summary', '21', sumBody({ memory_session_id: 'mem-only-from-bad-op', prompt_number: 'three' })),
    ]);
    expect(result.quarantined).toBe(1);
    expect(apply.getCursor()).toBe('1');
    expect(db.prepare("SELECT COUNT(*) AS n FROM sdk_sessions WHERE memory_session_id = 'mem-only-from-bad-op'").get())
      .toEqual({ n: 0 });
  });

  it('still rolls back the whole batch (rows AND cursor) on a transient error, so the page is retried', () => {
    const apply = makeApply();
    // A missing table is a database fault, not a property of the op — it
    // must never be set aside (that would drop good ops on a broken disk).
    db.run('ALTER TABLE session_summaries RENAME TO session_summaries_away');

    expect(() => apply.applyOps(remoteBatch())).toThrow(/no such table/);

    expect(count('observations')).toBe(0);
    expect(count('sdk_sessions')).toBe(1); // stub session rolled back too
    expect(count('sync_pull_quarantine')).toBe(0);
    expect(apply.getCursor()).toBe('0');

    db.run('ALTER TABLE session_summaries_away RENAME TO session_summaries');
    const retried = apply.applyOps(remoteBatch());
    expect(retried.applied).toBe(3);
    expect(apply.getCursor()).toBe('3');
  });

  it('sets aside an op that violates a constraint instead of wedging on it', () => {
    const apply = makeApply();
    db.run('CREATE UNIQUE INDEX test_one_request ON session_summaries(request)');
    const result = apply.applyOps([
      op(1, 'summary', '21', sumBody({ request: 'same request' })),
      op(2, 'summary', '22', sumBody({ request: 'same request' })),
      op(3, 'observation', '11', obsBody()),
    ]);
    expect(result.applied).toBe(2);
    expect(result.quarantined).toBe(1);
    expect(apply.getCursor()).toBe('3');
    expect(quarantined().map(row => [row.seq, row.reason])).toEqual([
      ['2', expect.stringMatching(/UNIQUE constraint failed/)],
    ]);
  });

  it('retries a constraint-blocked update once the blocking row is gone (no permanently stale row)', () => {
    const apply = makeApply();
    const canonical = (seq: number, originId: string, rev: string, body: Record<string, unknown> | string, extra: Partial<SyncOp> = {}): SyncOp => ({
      ...op(seq, 'observation', originId, body, { rev }),
      entity_id: `observation:${originId}`, entity_rev: rev, operation_sha256: `sha-${originId}-${rev}`, ...extra,
    });

    // A rev 2 carries the content hash B already holds in the same session.
    const first = apply.applyOps([
      canonical(1, 'A', '1', obsBody({ title: 'A one', content_hash: 'h-a1' })),
      canonical(2, 'B', '1', obsBody({ title: 'B one', content_hash: 'h-shared' })),
      canonical(3, 'A', '2', obsBody({ title: 'A two', content_hash: 'h-shared' })),
    ]);
    expect(first.quarantined).toBe(1);
    expect(apply.getCursor()).toBe('3');
    expect(db.prepare("SELECT seq, retryable FROM sync_pull_quarantine").all()).toEqual([{ seq: '3', retryable: 1 }]);
    expect(db.prepare("SELECT title, sync_rev FROM observations WHERE origin_local_id = 'A'").get())
      .toEqual({ title: 'A one', sync_rev: '1' });

    // An unrelated batch: B still holds the hash, so A rev 2 stays set aside.
    apply.applyOps([canonical(4, 'C', '1', obsBody({ title: 'C one', content_hash: 'h-c1' }))]);
    expect(count('sync_pull_quarantine')).toBe(1);

    // B is deleted: the end-of-batch retry applies A rev 2 and clears the record.
    apply.applyOps([canonical(5, 'B', '2', '{}', { deleted: true })]);
    expect(db.prepare("SELECT title, sync_rev FROM observations WHERE origin_local_id = 'A'").get())
      .toEqual({ title: 'A two', sync_rev: '2' });
    expect(db.prepare("SELECT entity_rev FROM sync_entity_heads WHERE entity_id = 'observation:A'").get())
      .toEqual({ entity_rev: '2' });
    expect(count('sync_pull_quarantine')).toBe(0);
  });

  for (const kind of ['summary', 'work_state', 'prompt'] as const) {
    it(`a ${kind} tombstone deletes only its own table's row`, () => {
      const apply = makeApply();
      const rows = [
        ['observation', 'observations', obsBody()],
        ['summary', 'session_summaries', sumBody()],
        ['prompt', 'user_prompts', promptBody()],
        ['work_state', 'work_state_entries', {
          project: 'proj-remote', list_name: 'tasks', fields: '{"title":"Remote task"}',
          created_at_epoch: REMOTE_EPOCH,
        }],
      ] as const;
      const canonical = (seq: number, rowKind: SyncOp['kind'], body: Record<string, unknown> | string, deleted = false): SyncOp => ({
        ...op(seq, rowKind, 'shared-id', body, { rev: deleted ? 2 : 1 }),
        entity_id: `${rowKind}:shared-id`, entity_rev: deleted ? '2' : '1',
        operation_sha256: `${rowKind}-${deleted ? 'deleted' : 'live'}`, deleted,
      });
      const seeded = apply.applyOps(rows.map(([rowKind, , body], index) => canonical(index + 1, rowKind, body)));
      expect(seeded.applied).toBe(4);
      const before = rows.map(([, table]) => snapshot(table));
      for (const saved of before) expect(saved).toHaveLength(1);

      const result = apply.applyOps([canonical(5, kind, '{}', true)]);
      expect(result.applied).toBe(1);
      rows.forEach(([rowKind, table], index) => {
        expect(snapshot(table)).toEqual(rowKind === kind ? [] : before[index]);
      });
    });
  }

  it('resolves a set-aside retry as stale once a newer revision of the entity applied', () => {
    const apply = makeApply();
    const canonical = (seq: number, originId: string, rev: string, body: Record<string, unknown>): SyncOp => ({
      ...op(seq, 'observation', originId, body, { rev }),
      entity_id: `observation:${originId}`, entity_rev: rev, operation_sha256: `sha-${originId}-${rev}`,
    });
    apply.applyOps([
      canonical(1, 'A', '1', obsBody({ title: 'A one', content_hash: 'h-a1' })),
      canonical(2, 'B', '1', obsBody({ title: 'B one', content_hash: 'h-shared' })),
      canonical(3, 'A', '2', obsBody({ title: 'A two', content_hash: 'h-shared' })), // set aside
      canonical(4, 'A', '3', obsBody({ title: 'A three', content_hash: 'h-a3' })),
    ]);
    // Rev 3 applied after rev 2 was set aside; the retry must not roll A back.
    expect(db.prepare("SELECT title, sync_rev FROM observations WHERE origin_local_id = 'A'").get())
      .toEqual({ title: 'A three', sync_rev: '3' });
    expect(count('sync_pull_quarantine')).toBe(0);
  });

  it('sets aside an undecodable change by seq and keeps applying the page', () => {
    const apply = makeApply();
    const result = apply.applyOps([
      op(1, 'observation', '11', obsBody()),
      { seq: '2', undecodable: 'operation_sha256 does not match body', raw: '{"seq":"2"}' },
      op(3, 'summary', '21', sumBody()),
    ], { requireContiguous: true });
    expect(result.applied).toBe(2);
    expect(result.quarantined).toBe(1);
    expect(apply.getCursor()).toBe('3');
    expect(quarantined()).toEqual([{
      seq: '2',
      kind: null,
      origin_local_id: null,
      reason: 'operation_sha256 does not match body',
      raw_body: '{"seq":"2"}',
    }]);
  });

  it('keeps the local copy when the hub sends a different body for an entity revision it already holds', () => {
    // The Oct 2026 wedge: device fe1d376d reused local id 11749 after a
    // restore, so the rebuilt hub served a different observation at the same
    // entity/rev than this device applied before the cutover.
    const apply = makeApply();
    const first = {
      ...op(1, 'observation', '11749', obsBody({ title: 'first copy', content_hash: 'hash-first' })),
      entity_id: 'observation:collided', entity_rev: '1', operation_sha256: 'sha-first',
    };
    apply.applyOps([first], { epoch: 'epoch-old' });

    const collided = {
      ...op(1, 'observation', '11749', obsBody({ title: 'second copy', content_hash: 'hash-second' })),
      entity_id: 'observation:collided', entity_rev: '1', operation_sha256: 'sha-second',
    };
    const next = { ...op(2, 'observation', '11750', obsBody({ content_hash: 'hash-next' })), entity_id: 'observation:next', entity_rev: '1', operation_sha256: 'sha-next' };
    const result = apply.applyOps([collided, next], { epoch: 'epoch-new' });
    expect(result.epochReset).toBe(true); // page discarded, cursor back to 0

    const replay = apply.applyOps([collided, next], { epoch: 'epoch-new', requireContiguous: true });
    expect(replay.quarantined).toBe(1);
    expect(replay.applied).toBe(1);
    expect(apply.getCursor()).toBe('2');
    expect(db.prepare("SELECT title FROM observations WHERE origin_local_id = '11749'").get())
      .toEqual({ title: 'first copy' });
    expect(db.prepare("SELECT operation_sha256 FROM sync_entity_heads WHERE entity_id = 'observation:collided'").get())
      .toEqual({ operation_sha256: 'sha-first' });
    expect(quarantined().map(row => row.reason)).toEqual([
      expect.stringMatching(/different canonical operation hash \(kept local sha-first, hub sent sha-second\)/),
    ]);
  });

  it('rolls back rows and cursor when an HTTP page has a first-seq or internal gap', () => {
    const apply = makeApply();
    expect(() => apply.applyOps([
      op(1, 'observation', 'gap-1', obsBody()),
      op(3, 'observation', 'gap-3', obsBody({ title: 'must roll back' })),
    ], { requireContiguous: true })).toThrow(/sequence gap.*expected 2, got 3/);
    expect(apply.getCursor()).toBe('0');
    expect(db.prepare("SELECT COUNT(*) AS n FROM observations WHERE origin_local_id IN ('gap-1','gap-3')").get())
      .toEqual({ n: 0 });

    expect(() => apply.applyOps([
      op(2, 'observation', 'first-gap', obsBody()),
    ], { requireContiguous: true })).toThrow(/sequence gap.*expected 1, got 2/);
    expect(apply.getCursor()).toBe('0');
  });

  it('rejects stale-prefixed HTTP pages before cursor skipping and preserves the transaction', () => {
    const apply = makeApply();
    apply.applyOps([
      op(1, 'observation', 'seed-1', obsBody({ content_hash: 'seed-1' })),
      op(2, 'observation', 'seed-2', obsBody({ content_hash: 'seed-2' })),
    ]);
    expect(apply.getCursor()).toBe('2');

    // Exact [cursor, cursor+1] regression: strict pages must begin at 3,
    // rather than skipping 2 and accepting the fresh suffix.
    expect(() => apply.applyOps([
      op(2, 'observation', 'cursor-prefix', obsBody({ content_hash: 'cursor-prefix' })),
      op(3, 'observation', 'fresh-after-cursor', obsBody({ content_hash: 'fresh-after-cursor' })),
    ], { requireContiguous: true })).toThrow(/sequence gap.*expected 3, got 2/);
    expect(apply.getCursor()).toBe('2');
    expect(db.prepare(`
      SELECT COUNT(*) AS n FROM observations
      WHERE origin_local_id IN ('cursor-prefix', 'fresh-after-cursor')
    `).get()).toEqual({ n: 0 });

    // An out-of-order stale prefix was also previously skipped wholesale,
    // allowing seq 3 to commit. The raw supplied order is now rejected.
    expect(() => apply.applyOps([
      op(2, 'observation', 'stale-prefix-2', obsBody({ content_hash: 'stale-prefix-2' })),
      op(1, 'observation', 'stale-prefix-1', obsBody({ content_hash: 'stale-prefix-1' })),
      op(3, 'observation', 'fresh-after-disorder', obsBody({ content_hash: 'fresh-after-disorder' })),
    ], { requireContiguous: true })).toThrow(/sequence gap.*expected 3, got 2/);
    expect(apply.getCursor()).toBe('2');
    expect(db.prepare(`
      SELECT COUNT(*) AS n FROM observations
      WHERE origin_local_id IN ('stale-prefix-2', 'stale-prefix-1', 'fresh-after-disorder')
    `).get()).toEqual({ n: 0 });
    expect(count('observations')).toBe(2);
  });

  it('keeps uint64 cursors and entity revisions as exact decimal TEXT beyond Number.MAX_SAFE_INTEGER', () => {
    const apply = makeApply();
    db.prepare("INSERT INTO sync_state (k, v) VALUES ('cursor', '9007199254740992')").run();
    apply.applyOps([
      op('9007199254740993', 'observation', '18446744073709551615', obsBody(), {
        rev: '9007199254740993',
      }),
    ], { requireContiguous: true });

    expect(apply.getCursor()).toBe('9007199254740993');
    const row = db.prepare(`
      SELECT origin_local_id, CAST(sync_rev AS TEXT) AS sync_rev
      FROM observations WHERE origin_local_id = '18446744073709551615'
    `).get();
    expect(row).toEqual({
      origin_local_id: '18446744073709551615',
      sync_rev: '9007199254740993',
    });
  });

  it('round-trips uint64-max entity revisions as TEXT and rejects a later stale revision exactly', () => {
    const apply = makeApply();
    const uint64Max = '18446744073709551615';
    const oneBelow = '18446744073709551614';

    apply.applyOps([
      op(1, 'observation', '41', obsBody({
        title: 'uint64 max',
        content_hash: 'hash-uint64-max',
      }), { rev: uint64Max }),
    ]);
    expect(db.prepare(`
      SELECT sync_rev, typeof(sync_rev) AS storage_type, title
      FROM observations WHERE origin_local_id = '41'
    `).get()).toEqual({
      sync_rev: uint64Max,
      storage_type: 'text',
      title: 'uint64 max',
    });

    const stale = apply.applyOps([
      op(2, 'observation', '41', obsBody({
        title: 'must remain stale',
        content_hash: 'hash-uint64-max-stale',
      }), { rev: oneBelow }),
    ]);
    expect(stale.skippedStale).toBe(1);
    expect(db.prepare(`
      SELECT sync_rev, typeof(sync_rev) AS storage_type, title
      FROM observations WHERE origin_local_id = '41'
    `).get()).toEqual({
      sync_rev: uint64Max,
      storage_type: 'text',
      title: 'uint64 max',
    });
  });

  it('sets aside (loud, not lossy) an op whose present field has the wrong type; missing optional fields stay tolerated', () => {
    const apply = makeApply();

    // Wrong type for a PRESENT field = malformed body = never written as
    // NULL; the op is set aside with its reason and raw body.
    const malformed = apply.applyOps([
      op(1, 'observation', '11', obsBody({ title: 42 })),
      op(2, 'observation', '12', obsBody({ prompt_number: 'three' })),
    ]);
    expect(malformed.quarantined).toBe(2);
    expect(count('observations')).toBe(0);
    expect(apply.getCursor()).toBe('2');
    expect(quarantined().map(row => row.reason)).toEqual([
      expect.stringMatching(/field title must be a string/),
      expect.stringMatching(/field prompt_number must be a finite number/),
    ]);

    // MISSING (or null) optional fields are fine — null lands in the column.
    const body = obsBody();
    delete body.title;
    delete body.subtitle;
    body.narrative = null;
    const result = apply.applyOps([op(3, 'observation', '11', body)]);
    expect(result.applied).toBe(1);
    const row = db.prepare(`SELECT title, subtitle, narrative FROM observations WHERE origin_local_id = '11'`).get() as any;
    expect(row.title).toBeNull();
    expect(row.subtitle).toBeNull();
    expect(row.narrative).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // Echo guard
  // ---------------------------------------------------------------------------

  it('skips ops originated by this device (echo of our own pushes) while advancing the cursor', () => {
    const apply = makeApply();
    const result = apply.applyOps([
      op(1, 'observation', '11', obsBody(), { device: SELF }),
      op(2, 'observation', '12', obsBody({ content_hash: 'hash-r2', title: 'Other device' }), { device: REMOTE }),
    ]);

    expect(result.skippedOwn).toBe(1);
    expect(result.applied).toBe(1);
    expect(result.cursor).toBe('2');
    expect(count('observations')).toBe(1);
    const row = db.prepare('SELECT origin_device_id FROM observations').get() as any;
    expect(row.origin_device_id).toBe(REMOTE);
  });

  // ---------------------------------------------------------------------------
  // Rev guard
  // ---------------------------------------------------------------------------

  it('row ops: higher rev updates in place, stale rev is ignored', () => {
    const apply = makeApply();
    apply.applyOps([op(1, 'observation', '11', obsBody())]);

    // rev 2 supersedes.
    apply.applyOps([op(2, 'observation', '11', obsBody({ title: 'Rev two', content_hash: 'hash-r1v2' }), { rev: 2 })]);
    let row = db.prepare(`SELECT title, sync_rev FROM observations WHERE origin_local_id = '11'`).get() as any;
    expect(row.title).toBe('Rev two');
    expect(row.sync_rev).toBe('2');
    expect(count('observations')).toBe(1); // updated, not duplicated

    // A stale rev-1 body arriving later is silently ignored.
    const stale = apply.applyOps([op(3, 'observation', '11', obsBody({ title: 'Stale rev one' }))]);
    expect(stale.skippedStale).toBe(1);
    row = db.prepare(`SELECT title, sync_rev FROM observations WHERE origin_local_id = '11'`).get() as any;
    expect(row.title).toBe('Rev two');
    expect(row.sync_rev).toBe('2');
  });

  it('mutations: rev >= sync_rev applies, stale mutation is silently skipped', () => {
    const apply = makeApply();
    // Orphan remote prompt (origin session not registered yet).
    apply.applyOps([op(1, 'prompt', '31', promptBody({ memory_session_id: null, project: null }))]);
    let prompt = db.prepare(`SELECT id, session_db_id, sync_rev FROM user_prompts WHERE origin_local_id = '31'`).get() as any;
    expect(prompt.session_db_id).toBeNull();

    // The origin registers its memory session and emits the repair op (rev 2).
    apply.applyOps([op(2, 'mutation', 'uuid-repair-1', {
      op: 'set_prompt_session',
      target: { origin_device_id: REMOTE, origin_local_id: '31' },
      fields: { memory_session_id: 'mem-remote-1', project: 'proj-remote', content_session_id: 'sess-remote-1' },
    }, { rev: 2 })]);
    prompt = db.prepare(`SELECT session_db_id, sync_rev FROM user_prompts WHERE origin_local_id = '31'`).get() as any;
    const stub = db.prepare(`SELECT id FROM sdk_sessions WHERE memory_session_id = 'mem-remote-1'`).get() as any;
    expect(prompt.session_db_id).toBe(stub.id);
    expect(prompt.sync_rev).toBe('2');

    // A stale rev-1 mutation pointing somewhere else is ignored.
    const stale = apply.applyOps([op(3, 'mutation', 'uuid-repair-0', {
      op: 'set_prompt_session',
      target: { origin_device_id: REMOTE, origin_local_id: '31' },
      fields: { memory_session_id: 'mem-1' },
    }, { rev: 1 })]);
    expect(stale.skippedStale).toBe(1);
    prompt = db.prepare(`SELECT session_db_id, sync_rev FROM user_prompts WHERE origin_local_id = '31'`).get() as any;
    expect(prompt.session_db_id).toBe(stub.id); // unchanged
    expect(prompt.sync_rev).toBe('2');
  });

  it('links a prompt whose origin session has no memory id to a content-keyed session, which a later memory id adopts', () => {
    const apply = makeApply();
    // The origin's session has a project but no memory id (its memory agent
    // never started), so no set_prompt_session repair may ever come.
    apply.applyOps([op(1, 'prompt', '31', promptBody({ memory_session_id: null }))]);
    const session = db.prepare(`SELECT * FROM sdk_sessions WHERE content_session_id = 'sess-remote-1'`).get() as any;
    expect(session.project).toBe('proj-remote');
    expect(session.memory_session_id).toBeNull();
    // Linked, so the search index finds the prompt's project through its session.
    let prompt = db.prepare(`SELECT session_db_id FROM user_prompts WHERE origin_local_id = '31'`).get() as any;
    expect(prompt.session_db_id).toBe(session.id);

    // The origin sends project 'unknown' when it has no session at all: still an orphan.
    apply.applyOps([op(3, 'prompt', '33', promptBody({
      memory_session_id: null, project: 'unknown', content_session_id: 'sess-remote-9',
    }))]);
    const unknownPrompt = db.prepare(`SELECT session_db_id FROM user_prompts WHERE origin_local_id = '33'`).get() as any;
    expect(unknownPrompt.session_db_id).toBeNull();

    // If the origin does register later, its repair op adopts the same session.
    apply.applyOps([op(4, 'mutation', 'uuid-repair-1', {
      op: 'set_prompt_session',
      target: { origin_device_id: REMOTE, origin_local_id: '31' },
      fields: { memory_session_id: 'mem-remote-1', project: 'proj-remote', content_session_id: 'sess-remote-1' },
    }, { rev: 2 })]);
    const adopted = db.prepare(`SELECT id FROM sdk_sessions WHERE memory_session_id = 'mem-remote-1'`).get() as any;
    expect(adopted.id).toBe(session.id);
    expect(count('sdk_sessions')).toBe(2); // native seed + the one content-keyed session
    prompt = db.prepare(`SELECT session_db_id FROM user_prompts WHERE origin_local_id = '31'`).get() as any;
    expect(prompt.session_db_id).toBe(session.id);
  });

  it('adopting a session by content id keeps the memory id it already has', () => {
    const apply = makeApply();
    apply.applyOps([op(1, 'prompt', '31', promptBody())]); // session sess-remote-1 ↔ mem-remote-1
    // Another memory id claims the same content id: adopt, but do not overwrite.
    apply.applyOps([op(2, 'prompt', '32', promptBody({ memory_session_id: 'mem-remote-2', prompt_number: 2 }))]);
    const sessions = db.prepare(`SELECT memory_session_id FROM sdk_sessions WHERE content_session_id = 'sess-remote-1'`).all() as any[];
    expect(sessions.map((s) => s.memory_session_id)).toEqual(['mem-remote-1']);
  });

  it('merges the content-keyed session into the memory session when an observation arrives before the repair', () => {
    const apply = makeApply();
    // The prompt arrives before its memory id, then the title (content target).
    apply.applyOps([
      op(1, 'prompt', '31', promptBody({ memory_session_id: null })),
      op(2, 'mutation', 'uuid-title-1', {
        op: 'set_title',
        target: { content_session_id: 'sess-remote-1', platform_source: 'claude' },
        fields: { custom_title: 'Early title' },
      }),
    ]);
    // The origin registers; an observation overtakes the repair op.
    apply.applyOps([op(3, 'observation', '11', obsBody())]);
    apply.applyOps([op(4, 'mutation', 'uuid-repair-1', {
      op: 'set_prompt_session',
      target: { origin_device_id: REMOTE, origin_local_id: '31' },
      fields: { memory_session_id: 'mem-remote-1', project: 'proj-remote', content_session_id: 'sess-remote-1' },
    }, { rev: 2 })]);

    const sessions = db.prepare(`
      SELECT id, content_session_id, memory_session_id, custom_title FROM sdk_sessions
      WHERE memory_session_id = 'mem-remote-1' OR content_session_id = 'sess-remote-1'
    `).all() as any[];
    expect(sessions).toHaveLength(1); // one logical session, one row
    expect(sessions[0].content_session_id).toBe('sess-remote-1');
    expect(sessions[0].custom_title).toBe('Early title');
    const prompt = db.prepare(`SELECT session_db_id FROM user_prompts WHERE origin_local_id = '31'`).get() as any;
    expect(prompt.session_db_id).toBe(sessions[0].id);
  });

  it('the merge moves tool_uses rows, which reference the session without a foreign key', () => {
    const apply = makeApply();
    apply.applyOps([op(1, 'prompt', '31', promptBody({ memory_session_id: null }))]);
    const contentKeyed = db.prepare(`SELECT id FROM sdk_sessions WHERE content_session_id = 'sess-remote-1'`).get() as any;
    db.prepare(`
      INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, tool_name, created_at, created_at_epoch)
      VALUES ('tu-1', 'sess-remote-1', ?, 'proj-remote', 'Bash', ?, 1751234567892)
    `).run(contentKeyed.id, ISO);

    apply.applyOps([op(2, 'observation', '11', obsBody())]);
    apply.applyOps([op(3, 'mutation', 'uuid-repair-1', {
      op: 'set_prompt_session',
      target: { origin_device_id: REMOTE, origin_local_id: '31' },
      fields: { memory_session_id: 'mem-remote-1', project: 'proj-remote', content_session_id: 'sess-remote-1' },
    }, { rev: 2 })]);

    const merged = db.prepare(`SELECT id FROM sdk_sessions WHERE memory_session_id = 'mem-remote-1'`).get() as any;
    const tool = db.prepare(`SELECT session_db_id FROM tool_uses WHERE tool_use_id = 'tu-1'`).get() as any;
    expect(tool.session_db_id).toBe(merged.id);
  });

  it('the merge keeps the platform of the content-keyed session, so later prompts find it', () => {
    const apply = makeApply();
    const codex = { platform_source: 'codex', memory_session_id: null };
    apply.applyOps([op(1, 'prompt', '31', promptBody(codex))]);
    apply.applyOps([op(2, 'observation', '11', obsBody())]); // memory-keyed stub, default platform
    apply.applyOps([op(3, 'mutation', 'uuid-repair-1', {
      op: 'set_prompt_session',
      target: { origin_device_id: REMOTE, origin_local_id: '31' },
      fields: { memory_session_id: 'mem-remote-1', project: 'proj-remote', content_session_id: 'sess-remote-1', platform_source: 'codex' },
    }, { rev: 2 })]);
    // A later prompt of the same session, again without a memory id.
    apply.applyOps([op(4, 'prompt', '32', promptBody({ ...codex, prompt_number: 2 }))]);

    const sessions = db.prepare(`
      SELECT id, platform_source FROM sdk_sessions
      WHERE memory_session_id = 'mem-remote-1' OR content_session_id = 'sess-remote-1'
    `).all() as any[];
    expect(sessions).toHaveLength(1);
    expect(sessions[0].platform_source).toBe('codex');
    const prompts = db.prepare(`SELECT DISTINCT session_db_id FROM user_prompts WHERE origin_local_id IN ('31','32')`).all() as any[];
    expect(prompts.map((p) => p.session_db_id)).toEqual([sessions[0].id]);
  });

  it('never folds a native session that shares the content id into a remote memory stub', () => {
    // The same content session also runs on this device (resumed here) and its
    // memory agent has not registered: a native row with a native prompt.
    const store = new SessionStore(db);
    const nativeId = store.createSDKSession('sess-remote-1', 'proj-remote', 'hello');
    db.prepare(`
      INSERT INTO user_prompts (content_session_id, session_db_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES ('sess-remote-1', ?, 1, 'native prompt', ?, 1751234567000)
    `).run(nativeId, ISO);

    const apply = makeApply();
    apply.applyOps([op(1, 'observation', '11', obsBody())]); // memory-keyed stub for mem-remote-1
    apply.applyOps([op(2, 'prompt', '31', promptBody({ prompt_number: 2 }))]); // links content ↔ memory

    const native = db.prepare('SELECT id, memory_session_id FROM sdk_sessions WHERE id = ?').get(nativeId) as any;
    expect(native).toBeTruthy();
    expect(native.memory_session_id).toBeNull();
    const nativePrompt = db.prepare(`SELECT session_db_id FROM user_prompts WHERE prompt_text = 'native prompt'`).get() as any;
    expect(nativePrompt.session_db_id).toBe(nativeId);
  });

  it('never hands a remote memory id to a native session that shares the content id', () => {
    const store = new SessionStore(db);
    const nativeId = store.createSDKSession('sess-remote-1', 'proj-remote', 'hello');

    makeApply().applyOps([op(1, 'prompt', '31', promptBody())]); // carries mem-remote-1

    const native = db.prepare('SELECT memory_session_id FROM sdk_sessions WHERE id = ?').get(nativeId) as any;
    expect(native.memory_session_id).toBeNull();
  });

  it('mutations from another device apply to NATIVE rows via the self-origin identity', () => {
    // A native prompt (origin columns NULL — NULL = this device).
    db.prepare(`
      INSERT INTO user_prompts (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES (NULL, 'sess-abc', 1, 'native prompt', ?, 1751234567892)
    `).run(ISO);
    const nativeId = (db.prepare('SELECT id FROM user_prompts').get() as any).id as number;

    const apply = makeApply();
    apply.applyOps([op(1, 'mutation', 'uuid-x1', {
      op: 'set_prompt_session',
      target: { origin_device_id: SELF, origin_local_id: String(nativeId) },
      fields: { memory_session_id: 'mem-1' },
    }, { rev: 2 })]);

    const row = db.prepare('SELECT session_db_id, sync_rev, synced_at FROM user_prompts WHERE id = ?').get(nativeId) as any;
    expect(row.session_db_id).toBe(1); // linked to the native session mem-1
    expect(row.sync_rev).toBe('2');
    expect(row.synced_at).toBeNull(); // apply never flips push state on native rows
  });

  it('set_title in genuine hub-log order (title BEFORE the row ops) parks, then lands on claim', () => {
    const apply = makeApply();
    // Emit-time reality: custom_title is written at session creation, before
    // memory_session_id registers — the op targets the content identity and
    // precedes every row op for that session in the log.
    apply.applyOps([
      op(1, 'mutation', 'uuid-title-1', {
        op: 'set_title',
        target: { content_session_id: 'sess-remote-1', platform_source: 'claude' },
        fields: { custom_title: 'Hub-order title' },
      }),
      op(2, 'observation', '11', obsBody()),
      op(3, 'prompt', '31', promptBody()),
    ], { epoch: 'epoch-1' });

    const session = db.prepare(`SELECT custom_title FROM sdk_sessions WHERE memory_session_id = 'mem-remote-1'`).get() as any;
    expect(session.custom_title).toBe('Hub-order title');
    // The parking entry was consumed.
    const parked = db.prepare(`SELECT COUNT(*) AS n FROM sync_state WHERE k LIKE 'parked_title:%'`).get() as any;
    expect(parked.n).toBe(0);

    // Epoch-reset replay converges to the same state.
    const before = snapshot('sdk_sessions');
    apply.applyOps([], { epoch: 'epoch-2' }); // reset
    apply.applyOps([
      op(1, 'mutation', 'uuid-title-1', {
        op: 'set_title',
        target: { content_session_id: 'sess-remote-1', platform_source: 'claude' },
        fields: { custom_title: 'Hub-order title' },
      }),
      op(2, 'observation', '11', obsBody()),
      op(3, 'prompt', '31', promptBody()),
    ], { epoch: 'epoch-2' });
    expect(snapshot('sdk_sessions')).toEqual(before);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM sync_state WHERE k LIKE 'parked_title:%'`).get() as any).toEqual({ n: 0 });
  });

  it('set_title in reverse order (row ops first) lands on the adopted content identity', () => {
    const apply = makeApply();
    apply.applyOps([
      op(1, 'observation', '11', obsBody()),
      op(2, 'prompt', '31', promptBody()),
      op(3, 'mutation', 'uuid-title-2', {
        op: 'set_title',
        target: { content_session_id: 'sess-remote-1', platform_source: 'claude' },
        fields: { custom_title: 'Late title' },
      }),
    ]);

    // The prompt supplied the real content identity to the observation-created
    // stub, so the later title addresses that same session directly.
    const session = db.prepare(`SELECT custom_title, content_session_id FROM sdk_sessions WHERE memory_session_id = 'mem-remote-1'`).get() as any;
    expect(session.content_session_id).toBe('sess-remote-1');
    expect(session.custom_title).toBe('Late title');
    expect(db.prepare(`SELECT COUNT(*) AS n FROM sync_state WHERE k LIKE 'parked_title:%'`).get() as any).toEqual({ n: 0 });
  });

  it('a mem-targeted set_title for a not-yet-known session parks and lands when the session materializes', () => {
    const apply = makeApply();
    apply.applyOps([
      op(1, 'mutation', 'uuid-title-3', {
        op: 'set_title',
        target: { memory_session_id: 'mem-remote-1' },
        fields: { custom_title: 'Parked by mem' },
      }),
    ]);
    expect((db.prepare(`SELECT v FROM sync_state WHERE k = 'parked_title:mem:mem-remote-1'`).get() as any).v).toBe('Parked by mem');

    apply.applyOps([op(2, 'observation', '11', obsBody())]);
    const session = db.prepare(`SELECT custom_title FROM sdk_sessions WHERE memory_session_id = 'mem-remote-1'`).get() as any;
    expect(session.custom_title).toBe('Parked by mem');
    expect(db.prepare(`SELECT COUNT(*) AS n FROM sync_state WHERE k LIKE 'parked_title:%'`).get() as any).toEqual({ n: 0 });
  });

  it('set_title applies to sdk_sessions in log order', () => {
    const apply = makeApply();
    apply.applyOps([
      op(1, 'mutation', 'uuid-t1', {
        op: 'set_title',
        target: { memory_session_id: 'mem-1' },
        fields: { custom_title: 'First title' },
      }),
      op(2, 'mutation', 'uuid-t2', {
        op: 'set_title',
        target: { content_session_id: 'sess-abc', platform_source: 'claude' },
        fields: { custom_title: 'Last title wins' },
      }),
    ]);
    const session = db.prepare(`SELECT custom_title FROM sdk_sessions WHERE memory_session_id = 'mem-1'`).get() as any;
    expect(session.custom_title).toBe('Last title wins');
  });

  it('remap_project: worktree shape (merged_into_project) and cwd shape (project + session)', () => {
    const apply = makeApply();
    apply.applyOps([
      op(1, 'observation', '11', obsBody()),
      op(2, 'observation', '12', obsBody({ content_hash: 'hash-r2', title: 'Second' })),
      op(3, 'summary', '21', sumBody()),
    ], { epoch: 'epoch-1' });

    // WorktreeAdoption.ts:210-215 shape.
    apply.applyOps([op(4, 'mutation', 'uuid-m1', {
      op: 'remap_project',
      where: { project: 'proj-remote', merged_into_project_is_null: true },
      fields: { merged_into_project: 'proj-parent' },
    })]);
    const merged = db.prepare(`SELECT COUNT(*) AS n FROM observations WHERE merged_into_project = 'proj-parent'`).get() as any;
    expect(merged.n).toBe(2);
    const mergedSum = db.prepare(`SELECT merged_into_project FROM session_summaries WHERE origin_local_id = '21'`).get() as any;
    expect(mergedSum.merged_into_project).toBe('proj-parent');

    // A genuine epoch-reset replay of the same remap is a no-op: the
    // merged_into_project IS NULL predicate no longer matches anything.
    apply.handleEpoch('epoch-replay');
    expect(apply.getCursor()).toBe('0');
    const beforeReplay = snapshot('observations');
    const replay = apply.applyOps([op(4, 'mutation', 'uuid-m1', {
      op: 'remap_project',
      where: { project: 'proj-remote', merged_into_project_is_null: true },
      fields: { merged_into_project: 'proj-parent' },
    })]);
    expect(replay.skippedStale).toBe(1);
    expect(snapshot('observations')).toEqual(beforeReplay);

    // ProcessManager.ts:312-314 shape — also retargets the session row.
    apply.applyOps([op(5, 'mutation', 'uuid-m2', {
      op: 'remap_project',
      where: { memory_session_id: 'mem-remote-1' },
      fields: { project: 'proj-new' },
    })]);
    const remappedObs = db.prepare(`SELECT COUNT(*) AS n FROM observations WHERE project = 'proj-new'`).get() as any;
    expect(remappedObs.n).toBe(2);
    const remappedSession = db.prepare(`SELECT project FROM sdk_sessions WHERE memory_session_id = 'mem-remote-1'`).get() as any;
    expect(remappedSession.project).toBe('proj-new');
  });

  // ---------------------------------------------------------------------------
  // FTS
  // ---------------------------------------------------------------------------

  it('applied rows land in FTS via the existing triggers (when FTS5 is available)', () => {
    if (!isFts5Available()) return;

    // observations/summaries FTS + triggers live in SessionSearch — create
    // them BEFORE applying, exactly like a running worker does.
    const search = new SessionSearch(db);

    makeApply().applyOps(remoteBatch());

    const obsHits = db.prepare(
      `SELECT rowid FROM observations_fts WHERE observations_fts MATCH 'narrative'`
    ).all();
    expect(obsHits.length).toBe(1);

    const summaryHits = db.prepare(
      `SELECT rowid FROM session_summaries_fts WHERE session_summaries_fts MATCH 'investigated'`
    ).all();
    expect(summaryHits.length).toBe(1);

    // Prompts have no FTS index (it was write-only, schema v54); they are searched by substring.
    expect(search.searchUserPrompts('remote', {})).toHaveLength(1);
  });

  // ---------------------------------------------------------------------------
  describe('epoch rebuild requeue', () => {
    function seedNativeAndReplica(apply: SyncApply): void {
      // Replica rows arrive via apply (pre-stamped synced_at) under epoch-1.
      apply.applyOps(remoteBatch(), { epoch: 'epoch-1' });
      // A native row already pushed and stamped.
      db.prepare(`
        INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch, synced_at)
        VALUES ('mem-remote-1', 'proj-remote', 'discovery', 'native-row', ?, 1751234567890, 111)
      `).run(REMOTE_ISO);
    }

    it('epoch MISMATCH re-nulls native rows (re-push) and leaves replicas stamped', () => {
      const apply = makeApply();
      seedNativeAndReplica(apply);

      const result = apply.applyOps([], { epoch: 'epoch-2' });
      expect(result.epochReset).toBe(true);
      expect(apply.getCursor()).toBe('0');

      const native = db.prepare(`SELECT synced_at FROM observations WHERE title = 'native-row'`).get() as any;
      expect(native.synced_at).toBeNull(); // corpus re-enters the rebuilt log
      const replicas = db.prepare(`
        SELECT COUNT(*) AS n FROM observations WHERE origin_device_id IS NOT NULL AND synced_at IS NULL
      `).get() as any;
      expect(replicas.n).toBe(0); // replicas must never re-push under our identity
      const replicaPrompt = db.prepare(`
        SELECT synced_at FROM user_prompts WHERE origin_device_id IS NOT NULL
      `).get() as any;
      expect(replicaPrompt.synced_at).not.toBeNull();
    });

    it('first-epoch ADOPTION does not requeue anything', () => {
      const apply = makeApply();
      db.prepare(`
        INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, started_at, started_at_epoch, status)
        VALUES ('sess-n', 'mem-n', 'proj-n', ?, 1751234567000, 'active')
      `).run(ISO);
      db.prepare(`
        INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch, synced_at)
        VALUES ('mem-n', 'proj-n', 'discovery', 'native-row', ?, 1751234567890, 111)
      `).run(REMOTE_ISO);

      const result = apply.applyOps([], { epoch: 'epoch-1' }); // first epoch ever
      expect(result.epochReset).toBe(false);

      const native = db.prepare(`SELECT synced_at FROM observations WHERE title = 'native-row'`).get() as any;
      expect(native.synced_at).toBe(111); // adoption is not a rebuild
    });

    });

  // ---------------------------------------------------------------------------
  // Inbound redaction
  // ---------------------------------------------------------------------------

  describe('inbound redaction', () => {
    const AWS_KEY = 'AKIA' + 'ABCDEFGHIJKLMNOP';
    const MARKER = "<redacted type='aws_access_key'/>";
    let loadSpy: ReturnType<typeof spyOn> | undefined;

    function useRedaction(enabled: boolean): void {
      loadSpy?.mockRestore();
      loadSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
        ...SettingsDefaultsManager.getAllDefaults(),
        CLAUDE_MEM_REDACT_ENABLED: enabled ? 'true' : 'false',
      }));
      _resetRedactionConfigCache();
    }

    afterEach(() => {
      loadSpy?.mockRestore();
      loadSpy = undefined;
      _resetRedactionConfigCache();
    });

    it('stores the peer body unchanged when this device has redaction off', () => {
      useRedaction(false);
      const body = obsBody({
        title: `leaked ${AWS_KEY}`,
        narrative: `used ${AWS_KEY}`,
        facts: JSON.stringify([`key ${AWS_KEY}`]),
      });
      makeApply().applyOps([op(1, 'observation', '11', body)]);

      const obs = db.prepare(`SELECT * FROM observations WHERE origin_local_id = '11'`).get() as any;
      expect(obs.title).toBe(`leaked ${AWS_KEY}`);
      expect(obs.narrative).toBe(`used ${AWS_KEY}`);
      expect(obs.facts).toBe(JSON.stringify([`key ${AWS_KEY}`]));
      expect(obs.content_hash).toBe('hash-r1');
    });

    it('keeps every JSON member when a multi-quote pattern spans elements', () => {
      useRedaction(true);
      const facts = ['-----BEGIN RSA PRIVATE KEY-----', 'x', '-----END RSA PRIVATE KEY-----'];
      makeApply().applyOps([op(1, 'observation', '11', obsBody({ facts: JSON.stringify(facts) }))]);
      const obs = db.prepare(`SELECT facts FROM observations WHERE origin_local_id = '11'`).get() as any;
      expect(JSON.parse(obs.facts)).toEqual(facts);
    });

    it('redacts a PEM inside one JSON member without dropping its siblings', () => {
      useRedaction(true);
      const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----';
      makeApply().applyOps([op(1, 'observation', '11', obsBody({ facts: JSON.stringify([pem, 'keep']) }))]);
      const obs = db.prepare(`SELECT facts FROM observations WHERE origin_local_id = '11'`).get() as any;
      const parsed = JSON.parse(obs.facts);
      expect(parsed).toHaveLength(2);
      expect(parsed[1]).toBe('keep');
      expect(parsed[0]).toContain('private_key_pem');
    });

    it('redacts the body a quarantined op keeps for diagnosis', () => {
      useRedaction(true);
      makeApply().applyOps([op(1, 'observation', '11', obsBody({
        title: 42 as unknown as string,
        narrative: `leak ${AWS_KEY}`,
      }))]);
      const rows = db.prepare(`SELECT raw_body FROM sync_pull_quarantine`).all() as Array<{ raw_body: string }>;
      expect(rows).toHaveLength(1);
      expect(rows[0].raw_body).not.toContain(AWS_KEY);
      expect(rows[0].raw_body).toContain(MARKER);
    });


    it('redacts a higher-revision update', () => {
      useRedaction(true);
      const apply = makeApply();
      apply.applyOps([op(1, 'observation', '11', obsBody({ narrative: 'clean' }))]);
      apply.applyOps([op(2, 'observation', '11', obsBody({ narrative: `leak ${AWS_KEY}` }), { rev: 2 })]);
      const obs = db.prepare(`SELECT narrative, sync_rev FROM observations WHERE origin_local_id = '11'`).get() as any;
      expect(obs.narrative).toBe(`leak ${MARKER}`);
      expect(obs.sync_rev).toBe('2');
    });

    it('covers every observation, summary, prompt and work-state field that carries text', () => {
      useRedaction(true);
      const secret = `x ${AWS_KEY}`;
      makeApply().applyOps([
        op(1, 'observation', '11', obsBody({
          text: secret, title: secret, subtitle: secret, narrative: secret,
          facts: JSON.stringify([secret]), concepts: JSON.stringify([secret]),
          metadata: JSON.stringify({ note: secret }),
        })),
        op(2, 'summary', '21', sumBody({
          request: secret, investigated: secret, learned: secret,
          completed: secret, next_steps: secret, notes: secret,
        })),
        op(3, 'prompt', '31', promptBody({ prompt_text: secret, content_session_id: 'sess-cover' })),
        op(4, 'work_state', '41', {
          project: 'proj-remote', list_name: 'l',
          fields: JSON.stringify({ note: secret }), created_at_epoch: REMOTE_EPOCH + 4,
        }),
      ]);

      const obs = db.prepare(`SELECT * FROM observations WHERE origin_local_id = '11'`).get() as any;
      expect(obs.content_hash).toBe('hash-r1');
      for (const field of ['text', 'title', 'subtitle', 'narrative']) expect(obs[field]).toBe(`x ${MARKER}`);
      for (const field of ['facts', 'concepts']) expect(JSON.parse(obs[field])[0]).toBe(`x ${MARKER}`);
      expect(JSON.parse(obs.metadata).note).toBe(`x ${MARKER}`);

      const sum = db.prepare(`SELECT * FROM session_summaries WHERE origin_local_id = '21'`).get() as any;
      for (const field of ['request', 'investigated', 'learned', 'completed', 'next_steps', 'notes']) {
        expect(sum[field]).toBe(`x ${MARKER}`);
      }

      const prompt = db.prepare(`SELECT prompt_text FROM user_prompts WHERE origin_local_id = '31'`).get() as any;
      expect(prompt.prompt_text).toBe(`x ${MARKER}`);

      const ws = db.prepare(`SELECT fields FROM work_state_entries WHERE origin_local_id = '41'`).get() as any;
      expect(JSON.parse(ws.fields).note).toBe(`x ${MARKER}`);
    });
  });
});
