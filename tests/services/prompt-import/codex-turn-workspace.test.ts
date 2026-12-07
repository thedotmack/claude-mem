import { afterEach, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { CODEX_IMPORTED_TURN_PREFIX, createCodexReader, type TypedPrompt } from '../../../src/services/prompt-import/readers.js';
import { scanOwnerPrompts } from '../../../src/services/prompt-import/index.js';
import { importWorkspacePrompts } from '../../../src/services/prompt-import/workspace-sync.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import type { CloudSyncStatus } from '../../../src/services/sync/CloudSync.js';

const NOW = Date.parse('2026-11-02T12:00:00Z');
const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'cmem-codex-turn-workspace-'));
  folders.push(home);
  const first = join(home, 'first'), second = join(home, ' second ');
  mkdirSync(first);
  mkdirSync(second);
  const file = join(home, '.codex', 'sessions', '2026', '11', '02', 'rollout.jsonl');
  mkdirSync(dirname(file), { recursive: true });
  return { home, first, second, file };
}

const meta = (cwd: string, extra = {}) => ({ type: 'session_meta', payload: {
  id: 'moving-session', source: 'cli', originator: 'codex_cli_rs', cwd, ...extra,
} });
const context = (cwd: unknown) => ({ type: 'turn_context', payload: { cwd } });
const prompt = (id: string, text = id) => ({ type: 'response_item', timestamp: new Date(NOW - 1000).toISOString(),
  payload: { type: 'message', role: 'user', id, content: [{ type: 'input_text', text }] },
});

function write(file: string, rows: unknown[]) {
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const stats = statSync(file);
  return { path: file, bytes: stats.size, mtimeMs: stats.mtimeMs, holdsPrompts: true };
}

it('uses each turn context for following prompts while retaining the initial directory for legacy records', async () => {
  const { first, second, file } = fixture();
  const source = write(file, [meta(first), prompt('legacy'), context(second), prompt('moved'),
    // A copied header and a quoted context are not native changes to this turn.
    meta(first, { id: 'copied-session' }), prompt('quoted', JSON.stringify(context(first))),
    context(first), prompt('returned')]);
  const prompts: TypedPrompt[] = [];
  await createCodexReader().readPrompts(source, { prompt: value => prompts.push(value), session() {} }, 0);
  expect(prompts.map(({ nativePromptId, cwd, sessionId }) => [nativePromptId, cwd, sessionId])).toEqual([
    ['legacy', first, 'moving-session'], ['moved', second, 'moving-session'],
    ['quoted', second, 'moving-session'], ['returned', first, 'moving-session'],
  ]);
});

it('does not borrow a previous checkout when the current turn has no usable directory', async () => {
  const { first, second, file } = fixture();
  const source = write(file, [meta(first), context(second), prompt('valid'),
    context(null), prompt('null'), context(17), prompt('number'),
    { type: 'turn_context', payload: {} }, prompt('absent'), context(first), prompt('restored')]);
  const prompts: TypedPrompt[] = [];
  await createCodexReader().readPrompts(source, { prompt: value => prompts.push(value), session() {} }, 0);
  expect(prompts.map(({ nativePromptId, cwd }) => [nativePromptId, cwd])).toEqual([
    ['valid', second], ['null', null], ['number', null], ['absent', null], ['restored', first],
  ]);
});

it('ignores inherited turn contexts until the child fork starts its own history', async () => {
  const { first, second, file } = fixture();
  const source = write(file, [meta(second, { forked_from_id: 'parent-session', cli_version: '0.160.0' }),
    meta(first, { id: 'parent-session' }), context(first), prompt('inherited'),
    { type: 'event_msg', payload: { type: 'thread_settings_applied', thread_id: 'moving-session' } },
    prompt('child'), context(first), prompt('child-moved')]);
  const prompts: TypedPrompt[] = [];
  await createCodexReader().readPrompts(source, { prompt: value => prompts.push(value), session() {} }, 0);
  expect(prompts.map(({ nativePromptId, cwd }) => [nativePromptId, cwd])).toEqual([
    ['child', second], ['child-moved', first],
  ]);
});

for (const completed of [false, true]) {
  it(`keeps an imported turn's directory out of subsequent native prompts (${completed ? 'completed' : 'interrupted'})`, async () => {
    const { first, second, file } = fixture();
    const turnId = CODEX_IMPORTED_TURN_PREFIX + '1';
    const source = write(file, [meta(first),
      { type: 'event_msg', payload: { type: 'task_started', turn_id: turnId } }, context(second), prompt('imported'),
      ...(completed ? [{ type: 'event_msg', payload: { type: 'task_complete', turn_id: turnId } }] : []),
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'native-turn' } }, prompt('native'),
      context(second), prompt('moved')]);
    const prompts: TypedPrompt[] = [];
    await createCodexReader().readPrompts(source, { prompt: value => prompts.push(value), session() {} }, 0);
    expect(prompts.map(({ nativePromptId, cwd }) => [nativePromptId, cwd])).toEqual([
      ['native', first], ['moved', second],
    ]);
  });
}

it('applies configured project exclusions to the current turn directory', async () => {
  const { home, first, second, file } = fixture();
  write(file, [meta(first), prompt('first'), context(second), prompt('second'), context(first), prompt('returned')]);
  const result = await scanOwnerPrompts({ homeDirectory: home, agents: ['codex'], sinceEpochMs: 0,
    excludedProjects: '*second*', resolveProject: cwd => basename(cwd ?? '') });
  expect(result.ownerPrompts.map(({ nativePromptId }) => nativePromptId)).toEqual(['first', 'returned']);
});

for (const selected of ['first', 'second'] as const) {
  it(`authorizes and stores only the ${selected} workspace's native turns through the real import`, async () => {
    const paths = fixture();
    write(paths.file, [meta(paths.first), prompt('first-turn', 'Fix the first checkout'),
      context(paths.second), prompt('second-turn', 'Fix the second checkout'),
      context(paths.first), prompt('returned-turn', 'Test the first checkout')]);
    const store = new SessionStore(':memory:', { syncOpsEnabled: false });
    let flushes = 0;
    const sync = {
      workspaceSyncAccount: () => 'account-a',
      statusWithHubProbe: async () => ({ hub: { reachable: true }, authError: null } as CloudSyncStatus),
      flushUntilIdle: async () => { flushes++; return true; },
    };
    const expected = selected === 'first'
      ? ['Fix the first checkout', 'Test the first checkout'] : ['Fix the second checkout'];
    try {
      for (const pass of [0, 1]) {
        const report = await importWorkspacePrompts(paths[selected], 'account-a', store, sync,
          options => scanOwnerPrompts({ ...options, homeDirectory: paths.home, agents: ['codex'],
            excludedProjects: '', resolveProject: cwd => basename(cwd ?? '') }), NOW);
        expect(report).toMatchObject({ eligible: expected.length, queued: expected.length, confirmed: 0, failed: 0,
          syncWaitTimedOut: false, skippedSources: 0 });
        const rows = store.db.query(`SELECT up.prompt_text AS text, up.workspace_sync_account AS account,
          s.project FROM user_prompts up JOIN sdk_sessions s ON s.id = up.session_db_id ORDER BY up.id`).all();
        expect(rows).toEqual(expected.map(text => ({ text, account: 'account-a', project: basename(paths[selected]) })));
      }
      expect(flushes).toBe(2);
    } finally { store.close(); }
  });
}
