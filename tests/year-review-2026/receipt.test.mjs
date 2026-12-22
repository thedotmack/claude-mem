import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../../src/services/sqlite/SessionStore.ts';
import { MAIN_THREAD_AGENT_ID } from '../../src/services/sqlite/prompt-storage.ts';
import { CloudSync } from '../../src/services/sync/CloudSync.ts';
import { decodeChanges } from '../../src/services/sync/SyncClient.ts';
import { SyncApply } from '../../src/services/sync/SyncApply.ts';
import { ownMemorySynced } from '../../src/services/sync/own-memory-synced.ts';
import { cloudView, hasOwnReceipt } from '../../plugin/skills/2026/scripts/cloud.mjs';
import { readYear } from '../../plugin/skills/2026/scripts/review.mjs';

test('approving a hook-recorded prompt leaves its memory local, while an imported-only turn stays excluded', () => {
  const root = mkdtempSync(join(tmpdir(), 'cmem-review-approval-'));
  const path = join(root, 'local.db');
  const store = new SessionStore(path, { syncOpsEnabled: false });
  const when = +new Date(2026, 1, 26, 10);
  const snapshot = () => readYear(path, when + 60000);
  try {
    const content = 'sample-session',
      text = 'Pick a fictional color';
    const sid = store.createSDKSession(content, 'example', text, undefined, 'claude', when);
    store.updateMemorySessionId(sid, 'sample-memory');
    const hook = store.saveUserPrompt(content, 1, text, sid, undefined, undefined, when, MAIN_THREAD_AGENT_ID);
    const observe = (turn, at) =>
      store.db
        .prepare(
          `INSERT INTO observations
      (memory_session_id,project,type,title,facts,narrative,concepts,files_read,files_modified,prompt_number,discovery_tokens,created_at,created_at_epoch)
       VALUES ('sample-memory','example','decision','Synthetic color','[]','Example','[]','[]','[]',?,0,?,?)`,
        )
        .run(turn, new Date(at).toISOString(), at);
    observe(1, when + 1);
    const before = snapshot();
    expect(before.views.untagged.total).toBe(1);
    const prompt = {
      platformSource: 'claude',
      contentSessionId: content,
      project: 'example',
      nativePromptId: 'fixture-id',
      promptText: text,
      createdAtEpoch: when,
      hookMatchWindowMs: 2000,
      claimedHookRowIds: new Set(),
    };
    expect(store.importWorkspaceSyncPrompt(prompt, 'sample-account')).toBe(hook);
    expect(
      store.db.query('SELECT workspace_sync_account,native_prompt_id FROM user_prompts WHERE id=?').get(hook),
    ).toEqual({ workspace_sync_account: 'sample-account', native_prompt_id: null });
    expect(store.db.query('SELECT prompt_row_id FROM workspace_prompt_sources').get()).toEqual({ prompt_row_id: hook });
    expect(snapshot().views).toEqual(before.views);
    const imported = store.importWorkspaceSyncPrompt(
      { ...prompt, nativePromptId: 'other-source', promptText: 'A transcript-only turn', createdAtEpoch: when + 10000 },
      'sample-account',
    );
    expect(imported).not.toBeNull();
    const row = store.db.query('SELECT prompt_number,native_prompt_id FROM user_prompts WHERE id=?').get(imported);
    expect(row.native_prompt_id).toBe('transcript:other-source');
    observe(row.prompt_number, when + 10001);
    const after = snapshot();
    expect(after.views).toEqual(before.views);
    expect(after.scope.unlinked).toBe(1);
    expect(JSON.stringify(after)).not.toContain('sample-account');
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// Drive the real worker and two independent, migrated SQLite stores. Only
// transport is replaced. No network, localhost service or customer account.
test('a first sync unlocks the next computer and a received copy never inflates its recap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cmem-review-pair-'));
  const path = join(root, 'first.db'),
    other = join(root, 'second.db');
  const source = new SessionStore(path);
  const replica = new SessionStore(other);
  const settingsPath = join(root, 'settings.json');
  const settings = {
    CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://hub.invalid',
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'fixture',
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'fixture-transfer-only',
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: 'first',
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'fixture',
  };
  const created = new Date(2026, 5, 18, 13);
  const day = created.toISOString(),
    when = +created,
    end = when + 2000;
  const ops = [];
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(new URL(url).pathname);
    const acked = JSON.parse(init.body).ops.map((op) => {
      const { id, kind, origin_local_id, entity_rev } = JSON.parse(op.body);
      const seq = String(ops.push({ ...op, seq: String(ops.length + 1) }));
      return { id, kind, origin_local_id, entity_rev, operation_sha256: op.operation_sha256, seq };
    });
    return Response.json({ acked, head_seq: String(ops.length), projected_seq: String(ops.length) });
  };
  let sync;
  try {
    const db = source.db;
    const session = db
      .prepare(
        `INSERT INTO sdk_sessions
      (content_session_id, memory_session_id, project, started_at, started_at_epoch, status)
      VALUES ('fixture-session', 'fixture-memory', 'sample', ?, ?, 'active')`,
      )
      .run(day, when);
    db.prepare(
      `INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES (?, 'fixture-session', 1, 'Remember a fictional color', ?, ?)`,
    ).run(session.lastInsertRowid, day, when);
    db.prepare(
      `INSERT INTO observations
      (memory_session_id, project, type, title, facts, narrative, concepts, files_read, files_modified,
       prompt_number, discovery_tokens, created_at, created_at_epoch)
      VALUES ('fixture-memory', 'sample', 'decision', 'Use plum for the preview', '[]',
        'A sample decision', '[]', '[]', '[]', 1, 0, ?, ?)`,
    ).run(day, when + 1);

    writeFileSync(settingsPath, JSON.stringify(settings), { mode: 0o600 });
    const snapshot = () => readYear(path, end, { cloud: cloudView(root, end, {}) });
    const before = snapshot();
    expect(before.views.standard.total).toBe(1);
    expect(before.cloud).toBe('check');
    expect(ownMemorySynced(db)).toBe(false);

    sync = new CloudSync(db, settings, { settingsPath, fetchImpl });
    await sync.flush();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((path) => path === '/v1/sync/ops')).toBe(true);
    expect(ownMemorySynced(db)).toBe(true);
    expect(hasOwnReceipt(db)).toBe(true);
    const after = snapshot();
    expect(after.cloud).toBe('synced');
    expect(after.views).toEqual(before.views);

    const apply = new SyncApply(replica.db, { deviceId: 'second' });
    const changes = decodeChanges(ops);
    expect(apply.applyOps(changes, { epoch: '1' }).quarantined).toBe(0);
    expect(replica.db.prepare('SELECT title FROM observations').all()).toEqual([{ title: 'Use plum for the preview' }]);
    expect(ownMemorySynced(replica.db)).toBe(false);
    expect(hasOwnReceipt(replica.db)).toBe(false);
    const receivingReview = readYear(other, end, { cloud: 'check' });
    expect(receivingReview.views.all.total).toBe(0);
    expect(receivingReview.cloud).toBe('none');
  } finally {
    sync?.stop();
    replica.close();
    source.close();
    rmSync(root, { recursive: true, force: true });
  }
});
