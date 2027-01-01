import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { foldWorkStateList } from '../../src/services/context/sections/WorkStateRenderer.js';
import { runWorkStateRecovery } from '../../src/services/recovery/engine.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { getWorkStateEntries } from '../../src/services/sqlite/work-state.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-mem-pr002-eng-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function seedDirectWorkStateCalls(
  dbPath: string,
  calls: Array<{ input: Record<string, unknown>; status?: string; error?: string; tool?: string; startedAt?: number }>,
  directory = '/workspace/demo-proj',
): void {
  const db = new Database(dbPath);
  try {
    db.run('CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, parent_id TEXT, fork_session_id TEXT, time_created INTEGER NOT NULL)');
    db.run('CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL)');
    db.run('CREATE TABLE session_part (message_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL)');

    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run('ses_eng', directory, null, null, 1_700_000_000_000);
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run('msg_eng', 'ses_eng', 'assistant', 1_700_000_001_000, '{}');
    calls.forEach((call, index) => {
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_eng',
        index + 1,
        'tool',
        JSON.stringify({
          type: 'tool',
          tool: call.tool ?? 'claude_mem_work_state_write',
          time: { ran: call.startedAt ?? 1_700_000_002_500 + index * 100 },
          state: {
            status: call.status ?? 'error',
            ...(call.error ? { error: call.error } : {}),
            input: call.input,
          },
        }),
      );
    });
  } finally {
    db.close();
  }
}

describe('runWorkStateRecovery', () => {
  test('dry_run_previews_five_tasks_without_writing_to_db_or_creating_receipts_table', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    seedDirectWorkStateCalls(hostDb, [
      {
        input: {
          list: 'sprint',
          items: [
            { task: 't1', status: 'todo' },
            { task: 't2', status: 'todo' },
            { task: 't3', status: 'doing' },
            { task: 't4', status: 'dropped' },
            { task: 't5', status: 'done' },
          ],
        },
      },
    ]);

    const store = new SessionStore(localDb);
    try {
      const report = await runWorkStateRecovery({
        source: 'opencode',
        dbPath: hostDb,
        apply: false,
        store,
        projectOverride: 'demo-proj',
      });
      expect(report.mode).toBe('dry-run');
      expect(report.spendScope).toEqual({ inferenceCalls: 0, httpRequests: 0 });
      expect(report.totals).toEqual({ candidates: 5, planned: 5, applied: 0, skipped: 0 });
      const count = store.db.query<{ c: number }, []>('SELECT COUNT(*) AS c FROM work_state_entries').get()!.c;
      expect(count).toBe(0);
      const receiptsTable = store.db.query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='work_state_recovery_receipts'",
      ).get();
      expect(receiptsTable).toBeNull();
    } finally {
      store.close();
    }
  });

  test('a_recovered_entry_is_redacted_like_a_live_write_and_is_not_recovered_twice', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const token = ['ghp', 'FAKEfakeFAKEfakeFAKEfakeFAKEfake0000'].join('_');
    seedDirectWorkStateCalls(hostDb, [{ input: { list: 'sprint', fields: { task: `Rotate ${token}`, status: 'todo' } } }]);
    const store = new SessionStore(join(dir, 'claude-mem.db'));
    const run = (apply: boolean) => runWorkStateRecovery({ source: 'opencode', dbPath: hostDb, apply, store, projectOverride: 'demo-proj' });
    try {
      expect(JSON.stringify(await run(false))).not.toContain(token);
      expect((await run(true)).totals.applied).toBe(1);
      expect(getWorkStateEntries(store.db, ['demo-proj'], 'sprint').map(entry => entry.fields.task))
        .toEqual(["Rotate <redacted type='github_pat'/>"]);
      expect((await run(true)).skipsByReason).toEqual({ already_recovered: 1 });
    } finally {
      store.close();
    }
  });

  test('apply_restores_five_tasks_and_second_apply_is_idempotent', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    seedDirectWorkStateCalls(hostDb, [
      {
        input: {
          list: 'sprint',
          items: [
            { task: 't1', status: 'todo' },
            { task: 't2', status: 'todo' },
            { task: 't3', status: 'doing' },
            { task: 't4', status: 'dropped' },
            { task: 't5', status: 'done' },
          ],
        },
      },
    ]);

    const store = new SessionStore(localDb);
    try {
      const first = await runWorkStateRecovery({
        source: 'opencode',
        dbPath: hostDb,
        apply: true,
        store,
        projectOverride: 'demo-proj',
      });
      expect(first.mode).toBe('apply');
      expect(first.totals).toEqual({ candidates: 5, planned: 0, applied: 5, skipped: 0 });

      const second = await runWorkStateRecovery({
        source: 'opencode',
        dbPath: hostDb,
        apply: true,
        store,
        projectOverride: 'demo-proj',
      });
      expect(second.totals).toEqual({ candidates: 5, planned: 0, applied: 0, skipped: 5 });
      expect(second.skipsByReason.already_recovered).toBe(5);
    } finally {
      store.close();
    }
  });

  test('recovers a close by id as a task entry and deduplicates the resolved fields', async () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'opencode.db');
    const store = new SessionStore(join(dir, 'claude-mem.db'));
    try {
      const task = { project: 'demo-proj', listName: 'sprint', createdAtEpoch: 100 };
      const id = store.appendWorkStateEntry({ ...task, fields: { task: 'draft', status: 'todo' } });
      const other = store.appendWorkStateEntry({ ...task, fields: { task: 'ship', status: 'doing' } });
      seedDirectWorkStateCalls(dbPath, [
        { input: { list: 'sprint', items: [{ close_task_id: other, status: 'doing' }, { close_task_id: id }] } },
      ]);
      const options = { source: 'opencode', dbPath, store, limit: 1 };
      for (const apply of [false, true]) {
        const report = await runWorkStateRecovery({ ...options, apply });
        expect(report.skipsByReason).toEqual({ already_present: 1 });
        expect(report.outcomes[1]).toMatchObject({
          kind: apply ? 'applied' : 'planned', fields: { task: 'draft', status: 'done' },
        });
        expect(store.getWorkStateEntries(['demo-proj'])).toHaveLength(apply ? 3 : 2);
      }
      const folded = foldWorkStateList(store.getWorkStateEntries(['demo-proj']));
      expect(folded.state).toEqual({});
      expect(folded.tasks.get('draft')?.fields).toEqual({ task: 'draft', status: 'done' });
      expect(folded.tasks.get('ship')?.fields.status).toBe('doing');
      const again = await runWorkStateRecovery({ ...options, apply: true });
      expect(again.skipsByReason).toEqual({ already_present: 1, already_recovered: 1 });
    } finally {
      store.close();
    }
  });

  test('rejects invalid close targets and checks the resolved task with the write guard', async () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'opencode.db');
    const writeGuardPath = join(dir, 'guard.json');
    writeFileSync(writeGuardPath, JSON.stringify({
      version: 1, scopes: [{ project: 'demo-proj', list: 'sprint' }],
      command: [process.execPath, '-e', `
        const { current, closing } = JSON.parse(await Bun.stdin.text());
        console.log(JSON.stringify({ allowed: !(closing && current.task === 'draft'), reason: 'needs proof' }));
      `],
    }));
    const store = new SessionStore(join(dir, 'claude-mem.db'));
    try {
      const id = store.appendWorkStateEntry({
        project: 'demo-proj', listName: 'sprint', fields: { task: 'draft' }, createdAtEpoch: 100,
      });
      seedDirectWorkStateCalls(dbPath, [
        { input: { list: 'sprint', items: [
          { close_task_id: id, task: 'ship' }, { close_task_id: id + 1 }, { close_task_id: id },
        ] } },
      ]);
      for (const apply of [false, true]) {
        const report = await runWorkStateRecovery({ source: 'opencode', dbPath, store, apply, writeGuardPath });
        expect(report.skipsByReason).toEqual({ invalid_args: 2, write_guard_refused: 1 });
      }
      expect(store.getWorkStateEntries(['demo-proj'])).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test('a row id assigned during recovery cannot become a historical close target on apply or retry', async () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'opencode.db');
    seedDirectWorkStateCalls(dbPath, [
      { input: { list: 'sprint', fields: { task: 'new task' } } },
      { input: { list: 'sprint', items: [{ close_task_id: 1 }, { close_task_id: 1, task: 'new task' }] } },
    ]);
    const store = new SessionStore(join(dir, 'claude-mem.db'));
    try {
      for (const apply of [false, true, true]) {
        const report = await runWorkStateRecovery({ source: 'opencode', dbPath, store, apply });
        expect(report.skipsByReason.invalid_args).toBe(2);
      }
      expect(store.getWorkStateEntries(['demo-proj']).map(entry => entry.fields)).toEqual([{ task: 'new task' }]);
    } finally {
      store.close();
    }
  });

  test('preserves_causal_order_and_never_clobbers_newer_manual_closure', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    const t1 = 1_700_000_002_500;
    const t2 = 1_700_000_050_000;
    seedDirectWorkStateCalls(hostDb, [
      { input: { list: 'sprint', fields: { task: 't1', status: 'todo' } }, startedAt: t1 },
    ]);

    const store = new SessionStore(localDb);
    try {
      store.appendWorkStateEntry({
        project: 'demo-proj',
        listName: 'sprint',
        fields: { task: 't1', status: 'done' },
        createdAtEpoch: t2,
      });

      const report = await runWorkStateRecovery({
        source: 'opencode',
        dbPath: hostDb,
        apply: true,
        store,
        projectOverride: 'demo-proj',
      });
      expect(report.totals.applied).toBe(1);

      const entries = getWorkStateEntries(store.db, ['demo-proj'], 'sprint');
      const folded = foldWorkStateList(entries);
      expect(folded.tasks.get('t1')?.fields.status).toBe('done');
    } finally {
      store.close();
    }
  });

  test('enforces_reserved_lists_excluded_projects_and_write_guard_using_project_alias_history', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    const guardScript = join(dir, 'guard.sh');
    const guardConfig = join(dir, 'work-state-write-guard.json');

    // Guard script blocks only when it sees the existing case-alias entry in context.entries
    writeFileSync(
      guardScript,
      `#!/bin/sh
cat | grep -q '"alias-seed"' && echo '{"allowed":false,"reason":"blocked via alias history"}' || echo '{"allowed":true}'
`,
    );
    chmodSync(guardScript, 0o755);
    writeFileSync(
      guardConfig,
      JSON.stringify({
        version: 1,
        scopes: [{ project: 'demo-proj', list: 'guarded-list' }],
        command: [guardScript],
      }),
    );

    seedDirectWorkStateCalls(hostDb, [
      { input: { list: '__my_work_v1:secret', fields: { task: 'a', status: 'todo' } } },
      { input: { list: 'my-rules', fields: { task: 'b', status: 'todo' } } },
      { input: { list: 'my-focus', fields: { task: 'c', status: 'todo' } } },
      { input: { list: 'owner-goals', fields: { task: 'g1', goal_kind: 'invalid_kind' } } },
      { input: { list: 'guarded-list', fields: { task: 'd', status: 'todo' } } },
    ]);

    const store = new SessionStore(localDb);
    try {
      // Seed under case-variant project name so only store.getWorkStateEntries() sees it
      store.appendWorkStateEntry({
        project: 'Demo-Proj',
        listName: 'guarded-list',
        fields: { task: 'd', status: 'doing', note: 'alias-seed' },
        createdAtEpoch: 1_700_000_000_100,
      });

      const report = await runWorkStateRecovery({
        source: 'opencode',
        dbPath: hostDb,
        apply: true,
        store,
        projectOverride: 'demo-proj',
        writeGuardPath: guardConfig,
      });
      expect(report.totals.applied).toBe(0);
      expect(report.skipsByReason.reserved_list).toBe(3);
      expect(report.skipsByReason.invalid_args).toBe(1);
      expect(report.skipsByReason.write_guard_refused).toBe(1);

      const excludedReport = await runWorkStateRecovery({
        source: 'opencode',
        dbPath: hostDb,
        apply: true,
        store,
        projectOverride: 'demo-proj',
        excludedProjects: '/workspace/demo-proj',
      });
      expect(excludedReport.totals.applied).toBe(0);
      expect(excludedReport.skipsByReason.excluded_project).toBe(5);
    } finally {
      store.close();
    }
  });

  test('skips_missing_directory_instead_of_falling_back_to_process_cwd', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    seedDirectWorkStateCalls(
      hostDb,
      [{ input: { list: 'sprint', fields: { task: 'orphan', status: 'todo' } } }],
      '',
    );

    const store = new SessionStore(localDb);
    try {
      const report = await runWorkStateRecovery({
        source: 'opencode',
        dbPath: hostDb,
        apply: true,
        store,
      });
      expect(report.totals.applied).toBe(0);
      expect(report.skipsByReason.missing_directory).toBe(1);
      const count = store.db.query<{ c: number }, []>('SELECT COUNT(*) AS c FROM work_state_entries').get()!.c;
      expect(count).toBe(0);
    } finally {
      store.close();
    }
  });

  test('keeps_report_bounded_when_session_has_many_unrelated_or_filtered_parts', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    const calls: Array<{ input: Record<string, unknown>; status?: string; tool?: string }> = [];
    for (let i = 0; i < 60; i++) {
      calls.push({ tool: 'bash', status: 'completed', input: { command: `echo ${i}` } });
    }
    for (let i = 0; i < 20; i++) {
      calls.push({ status: 'completed', input: { list: 'sprint', fields: { task: `ok-${i}`, status: 'done' } } });
    }
    calls.push({ status: 'error', input: { list: 'sprint', fields: { task: 'lost-1', status: 'todo' } } });
    seedDirectWorkStateCalls(hostDb, calls);

    const store = new SessionStore(localDb);
    try {
      const report = await runWorkStateRecovery({
        source: 'opencode',
        dbPath: hostDb,
        apply: false,
        store,
        projectOverride: 'demo-proj',
      });
      expect(report.totals.planned).toBe(1);
      expect(report.totals.skipped).toBe(80);
      expect(report.skipsByReason.non_work_state_tool).toBe(60);
      expect(report.skipsByReason.status_filtered).toBe(20);
      expect(report.outcomes).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test('keeps_report_bounded_for_code_mode_and_forked_sessions', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    const executeParts = 2_000;
    const inheritedUnrelatedParts = 300;
    const db = new Database(hostDb);
    try {
      db.run('CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, parent_id TEXT, fork_session_id TEXT, time_created INTEGER NOT NULL)');
      db.run('CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL)');
      db.run('CREATE TABLE session_part (message_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL)');
      // A forked session: messages older than the fork's creation are inherited history.
      db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run('ses_fork', '/workspace/demo-proj', 'ses_parent', 'ses_parent', 1_700_000_050_000);
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run('msg_inherited', 'ses_fork', 'assistant', 1_700_000_010_000, '{}');
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run('msg_new', 'ses_fork', 'assistant', 1_700_000_060_000, '{}');
      const insertPart = db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)');
      const toolPart = (tool: string, status: string, input: Record<string, unknown>) =>
        JSON.stringify({ type: 'tool', tool, state: { status, input } });
      let ordinal = 0;
      for (let i = 0; i < inheritedUnrelatedParts; i++) {
        insertPart.run('msg_inherited', ordinal++, 'tool', toolPart('bash', 'error', { command: `echo ${i}` }));
      }
      // An inherited direct write is still reported on its own.
      insertPart.run('msg_inherited', ordinal++, 'tool', toolPart('claude_mem_work_state_write', 'error', { list: 'sprint', fields: { task: 'old', status: 'todo' } }));
      for (let i = 0; i < executeParts; i++) {
        insertPart.run('msg_new', ordinal++, 'tool', toolPart('execute', 'error', { code: `await run(${i})` }));
      }
      // Valid JSON that is not a tool object (no tool name can be read from it).
      insertPart.run('msg_new', ordinal++, 'tool', '[1, 2]');
      insertPart.run('msg_new', ordinal++, 'tool', toolPart('claude_mem_work_state_write', 'error', { list: 'sprint', fields: { task: 'lost', status: 'todo' } }));
    } finally {
      db.close();
    }

    const store = new SessionStore(localDb);
    try {
      const report = await runWorkStateRecovery({ source: 'opencode', dbPath: hostDb, apply: false, store });
      expect(report.totals.planned).toBe(1);
      expect(report.skipsByReason.codemode_execute_unsupported).toBe(executeParts);
      expect(report.skipsByReason.non_work_state_tool).toBe(inheritedUnrelatedParts);
      expect(report.skipsByReason.empty_input).toBe(1);
      expect(report.skipsByReason.fork_inherited).toBe(1);
      const skippedOutcomes = report.outcomes.filter(outcome => outcome.kind === 'skipped');
      expect(skippedOutcomes.map(outcome => outcome.kind === 'skipped' && outcome.skip.reason)).toEqual(['fork_inherited']);
      expect(report.outcomes).toHaveLength(2);
    } finally {
      store.close();
    }
  }, 30000);

  test('a duplicate does not displace a later task from a limited preview', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const first = { task: 'a', status: 'todo' };
    seedDirectWorkStateCalls(hostDb, [
      { input: { list: 'sprint', fields: first } },
      { input: { list: 'sprint', items: [{ status: 'todo', task: 'a' }, { task: 'b' }] } },
      { input: { list: 'other', fields: first } },
      { input: { list: 'sprint', fields: { task: 'c' } } },
    ]);
    const store = new SessionStore(join(dir, 'claude-mem.db'));
    try {
      const options = { source: 'opencode', dbPath: hostDb, store, limit: 3, projectOverride: 'demo' };
      const preview = await runWorkStateRecovery({ ...options, apply: false });
      expect(store.getWorkStateEntries(['demo'])).toHaveLength(0);
      const applied = await runWorkStateRecovery({ ...options, apply: true });
      const planned = preview.outcomes.filter(item => item.kind === 'planned');
      expect(planned.map(item => [item.listName, item.fields.task])).toEqual([
        ['sprint', 'a'], ['sprint', 'b'], ['other', 'a'],
      ]);
      expect(planned.map(item => item.sourceKey)).toEqual(
        applied.outcomes.filter(item => item.kind === 'applied').map(item => item.sourceKey),
      );
      expect(preview.skipsByReason).toEqual({ already_present: 1, limit_reached: 1 });
    } finally {
      store.close();
    }
  });

  test('the write guard sees earlier planned items before spending the preview limit', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const writeGuardPath = join(dir, 'guard.json');
    writeFileSync(writeGuardPath, JSON.stringify({
      version: 1, scopes: [{ project: 'demo', list: 'sprint' }],
      command: [process.execPath, '-e', `
        const { current } = JSON.parse(await Bun.stdin.text());
        console.log(JSON.stringify({ allowed: current.status !== 'todo', reason: 'already queued' }));
      `],
    }));
    seedDirectWorkStateCalls(hostDb, [
      { input: { list: 'sprint', items: [{ task: 'a', status: 'todo' }, { task: 'a', status: 'doing' }, { task: 'b' }] } },
    ]);
    const store = new SessionStore(join(dir, 'claude-mem.db'));
    try {
      const options = { source: 'opencode', dbPath: hostDb, store, writeGuardPath, limit: 2, projectOverride: 'demo' };
      for (const apply of [false, true]) {
        const report = await runWorkStateRecovery({ ...options, apply });
        expect(report.skipsByReason).toEqual({ write_guard_refused: 1 });
        expect(report.outcomes.map(item => item.kind === 'skipped' ? item.skip.reason : item.fields.task))
          .toEqual(['a', 'write_guard_refused', 'b']);
      }
    } finally {
      store.close();
    }
  });

  test('overlapping sessions replay writes in tool time order before checking the guard', async () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'opencode.db');
    const writeGuardPath = join(dir, 'guard.json');
    writeFileSync(writeGuardPath, JSON.stringify({
      version: 1, scopes: [{ project: 'demo-proj', list: 'sprint' }],
      command: [process.execPath, '-e', `
        const { fields, current } = JSON.parse(await Bun.stdin.text());
        console.log(JSON.stringify({ allowed: fields.status !== 'done' || current.status === 'doing', reason: 'start first' }));
      `],
    }));

    // OpenCode 2 stores the same tool shape inline and in session_part.
    const write = (status: string, ran: number, message = 'worker offline') => ({
      type: 'tool', name: 'claude_mem_work_state_write', time: { ran },
      state: {
        status: 'error', input: { list: 'sprint', fields: { task: 'ship', status } },
        error: { type: 'tool.execution', message },
      },
    });
    seedDirectWorkStateCalls(dbPath, []);
    const host = new Database(dbPath);
    try {
      // The first message starts earlier but calls the tool last.
      const finish = write('done', 1_700_000_005_000);
      host.prepare('UPDATE session_message SET data = ?').run(JSON.stringify({ content: [finish] }));
      host.run("INSERT INTO session_v2 VALUES ('other', '/workspace/demo-proj', NULL, NULL, 1700000001500)");
      host.run("INSERT INTO session_message VALUES ('start', 'other', 'assistant', 1700000002000, '{}')");
      const part = host.prepare("INSERT INTO session_part VALUES ('start', ?, 'tool', ?)");
      part.run(0, JSON.stringify(write('todo', 1_700_000_002_500, 'Not saved: blocked by write guard')));
      part.run(1, JSON.stringify(write('doing', 1_700_000_003_000)));
    } finally {
      host.close();
    }

    const store = new SessionStore(join(dir, 'claude-mem.db'));
    try {
      for (const apply of [false, true]) {
        const report = await runWorkStateRecovery({ source: 'opencode', dbPath, store, writeGuardPath, apply });
        expect(report.skipsByReason).toEqual({ refused_at_write: 1 });
        const writes = report.outcomes.flatMap(item => item.kind === 'skipped' ? [] : [item.fields.status]);
        expect(writes).toEqual(['doing', 'done']);
      }
      const folded = foldWorkStateList(store.getWorkStateEntries(['demo-proj']));
      expect(folded.tasks.get('ship')?.fields.status).toBe('done');
    } finally {
      store.close();
    }
  });

  test('respects_limit_and_project_override', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    seedDirectWorkStateCalls(hostDb, [
      {
        input: {
          list: 'sprint',
          items: [
            { task: 't1', status: 'todo' },
            { task: 't2', status: 'todo' },
            { task: 't3', status: 'doing' },
            { task: 't4', status: 'done' },
            { task: 't5', status: 'dropped' },
          ],
        },
      },
    ]);

    const store = new SessionStore(localDb);
    try {
      const report = await runWorkStateRecovery({
        source: 'opencode',
        dbPath: hostDb,
        apply: true,
        store,
        projectOverride: 'custom-proj',
        limit: 2,
      });
      expect(report.totals).toEqual({ candidates: 5, planned: 0, applied: 2, skipped: 3 });
      expect(report.skipsByReason.limit_reached).toBe(3);
      const entries = getWorkStateEntries(store.db, ['custom-proj'], 'sprint');
      expect(entries).toHaveLength(2);
    } finally {
      store.close();
    }
  });
});
