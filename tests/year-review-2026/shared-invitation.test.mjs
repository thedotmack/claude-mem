import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendWrappedAnnouncement } from '../../src/cli/wrapped-announcement.ts';
import { claudeCodeAdapter } from '../../src/cli/adapters/claude-code.ts';
import { codexAdapter } from '../../src/cli/adapters/codex.ts';
import { CONTEXT_OUTPUT_LIMIT } from '../../src/services/context/ContextBudget.ts';
import failure from '../../plugin/skills/2026/scripts/panel-failures.json' with { type: 'json' };
import { pathOf, schema, writer } from './fixture.mjs';

const now = Date.parse('2026-12-21T17:00:00Z');
const day = 86400000;
const env = { ...process.env };
const { platform, execPath } = process;
const homes = [];
function profile() {
  const root = mkdtempSync(join(tmpdir(), 'wrapped-lease-'));
  homes.push(root);
  setSystemTime(now);
  process.env.TZ = 'UTC';
  process.env.CLAUDE_MEM_DATA_DIR = process.env.HOME = process.env.USERPROFILE = root;
  process.env.DO_NOT_TRACK = '1';
  process.env.CLAUDE_CODE_ENTRYPOINT = 'claude-desktop';
  process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE = 'Codex Desktop';
  for (const key of ['CI', 'SSH_TTY', 'SSH_CONNECTION', 'CLAUDE_MEM_INTERNAL', 'CLAUDE_MEM_ANNOUNCEMENTS', 'CLAUDE_MEM_WRAPPED_PANEL'])
    delete process.env[key];
  const scripts = join(root, 'scripts');
  cpSync(join(import.meta.dir, '../../plugin/skills/2026/scripts'), scripts, { recursive: true });
  writeFileSync(join(scripts, 'launch.json'), '{"postUrl":"https://x.com/Claude_Memory/status/123456789"}');
  const app = require(join(scripts, 'announcement.cjs'));
  const db = schema(root);
  writer(db)();
  db.close();
  const rows = sql => app.ledger(root, l => l.query(sql).all());
  const events = () => rows('SELECT kind,at FROM events ORDER BY at');
  const queued = () => rows('SELECT token,stamp FROM pending WHERE id=2');
  return { root, scripts, app, events, queued, rows };
}
afterEach(() => {
  Object.assign(process, { platform, execPath });
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
  setSystemTime();
});

const fail = category => (_heading, _line, _confirm, _renew, failed) => {
  failed(category);
  return 'helper_failed';
};
const visible = (_heading, _line, confirm) => confirm('shown') ? 'visible' : 'superseded';
const read = async () => ({ total: 1, active: 1 });
const waitUntil = async predicate => {
  const until = performance.now() + 4500;
  while (!predicate() && performance.now() < until) await Bun.sleep(10);
  expect(predicate()).toBeTruthy();
};

test('a full Claude user message still hands one lease to a detached helper and Codex can offer the retry', async () => {
  const { root, scripts, app, events, queued } = profile();
  // Exercise the actual detached handoff, profile scan and native spawn
  // error without opening a real window or relying on host script policy.
  process.platform = 'win32';
  renameSync(join(scripts, 'announcement-panel.mjs'), join(scripts, 'panel.mjs'));
  const result = join(root, 'result');
  writeFileSync(join(scripts, 'announcement-panel.mjs'), `
    import { showPanel } from './panel.mjs';
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    Date.now = () => ${now};
    process.platform = 'win32';
    process.env.SystemRoot = process.env.CLAUDE_MEM_DATA_DIR;
    let category;
    const status = await showPanel(process.argv.slice(2), () => false, code => { category = code; });
    writeFileSync(join(process.env.CLAUDE_MEM_DATA_DIR, 'result'), JSON.stringify({status, category}));
  `);
  expect(app.layoutFor(root, () => 1)).toBe('single');
  const request = { sessionId: 'test', platform: 'claude-code', sessionSource: 'startup', cwd: root };
  const large = { systemMessage: 'x'.repeat(CONTEXT_OUTPUT_LIMIT - 511), hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Original' } };
  const before = JSON.stringify(claudeCodeAdapter.formatOutput(large));
  expect(large.systemMessage.length).toBeGreaterThan(CONTEXT_OUTPUT_LIMIT - 512);
  expect(Buffer.byteLength(before)).toBeLessThan(CONTEXT_OUTPUT_LIMIT);
  await appendWrappedAnnouncement(request, 'context', large, scripts);
  expect(JSON.stringify(claudeCodeAdapter.formatOutput(large))).toBe(before);
  await waitUntil(() => existsSync(result));
  expect(JSON.parse(readFileSync(result))).toEqual({ status: 'helper_failed', category: failure.nativeSpawn });
  expect(queued()).toEqual([{ token: 'welcome', stamp: now }]);
  expect(events()).toEqual([]);
  await appendWrappedAnnouncement(request, 'context', large, scripts);
  expect(JSON.stringify(claudeCodeAdapter.formatOutput(large))).toBe(before);
  expect(events()).toEqual([]);
  const small = { systemMessage: 'Original', hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Only context' } };
  delete process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
  delete process.env.TMUX;
  delete process.env.STY;
  process.env.TERM_PROGRAM = 'Windows_Terminal';
  process.env.WT_SESSION = 'fixture';
  expect(app.panelHost(true, process.env)).toBe('WindowsTerminal');
  await appendWrappedAnnouncement({ ...request, platform: 'codex' }, 'context', small, scripts);
  expect(codexAdapter.formatOutput(small).systemMessage).toContain('View recap → $claude-mem:2026');
  expect(small.systemMessage).toContain('hide permanently');
  expect(small.systemMessage).toContain('1 memory');
  expect(small.hookSpecificOutput.additionalContext).toBe('Only context');
  expect(events()).toEqual([{ kind: 'welcome', at: now }]);
  expect(queued()).toEqual([]);
  expect(app.layoutFor(root, () => 0)).toBe('single');
  expect(await app.offer(root, true, false)).toBe('');
}, 8000);

test('Claude can offer a Windows fallback beside full model context without changing either history or dismissal', async () => {
  for (const sessionSource of ['startup', 'compact']) {
    const { root, scripts, app, events, queued } = profile();
    const input = { sessionId: 'test', cwd: root, platform: 'claude-code', sessionSource };
    expect(await app.deliver(root, false, fail(failure.wpfStart), read)).toBe('helper_failed');
    const context = { hookEventName: 'SessionStart', additionalContext: '界'.repeat(CONTEXT_OUTPUT_LIMIT) };
    const original = '🚀'.repeat((CONTEXT_OUTPUT_LIMIT - 512) / 2);
    const result = { systemMessage: original, hookSpecificOutput: { ...context } };
    await appendWrappedAnnouncement(input, 'context', result, scripts);
    const output = claudeCodeAdapter.formatOutput(result);
    expect(output.hookSpecificOutput).toEqual(context);
    expect(output.systemMessage.startsWith(original + '\n\n')).toBe(true);
    expect(output.systemMessage).toContain('/2026');
    expect(output.systemMessage).toContain('hide permanently');
    expect(output.systemMessage.length).toBeLessThanOrEqual(CONTEXT_OUTPUT_LIMIT);
    expect(queued()).toEqual([]);
    expect(events()).toEqual([{ kind: 'welcome', at: now }]);
    const repeated = { hookSpecificOutput: { ...context } };
    await appendWrappedAnnouncement(input, 'context', repeated, scripts);
    expect(repeated.systemMessage).toBeUndefined();
    app.stop(root);
    setSystemTime(now + 3 * day);
    await appendWrappedAnnouncement(input, 'context', repeated, scripts);
    expect(repeated).toEqual({ hookSpecificOutput: context });
  }
}, 8000);

test('a full Claude message defers the fallback until the next hook has room', async () => {
  const { root, scripts, app, events, queued } = profile();
  expect(await app.deliver(root, false, fail(failure.wpfStart), read)).toBe('helper_failed');
  const input = { sessionId: 'test', cwd: root, platform: 'claude-code', sessionSource: 'startup' };
  const before = 'x'.repeat(CONTEXT_OUTPUT_LIMIT - 511);
  const full = { systemMessage: before };
  await appendWrappedAnnouncement(input, 'context', full, scripts);
  expect(full).toEqual({ systemMessage: before });
  expect(queued()).toEqual([{ token: 'welcome', stamp: now }]);
  expect(events()).toEqual([]);
  const compact = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'x'.repeat(CONTEXT_OUTPUT_LIMIT) } };
  await appendWrappedAnnouncement({ ...input, sessionSource: 'compact' }, 'context', compact, scripts);
  expect(compact.systemMessage).toContain('/2026');
  expect(compact.hookSpecificOutput.additionalContext).toBe('x'.repeat(CONTEXT_OUTPUT_LIMIT));
  expect(events()).toEqual([{ kind: 'welcome', at: now }]);
  expect(queued()).toEqual([]);
});

test('an unavailable runner leaves a bounded request without assuming history exists', async () => {
  const { root, app, queued, events } = profile();
  process.platform = 'darwin';
  process.execPath = join(root, 'missing-runner');
  try {
    expect(await app.offer(root, false, true)).toBe('');
    await waitUntil(() => queued().length === 1);
  } finally { process.execPath = execPath; }
  expect(events()).toEqual([]);
  setSystemTime(now + 6 * 3600000 - 1);
  expect(await app.deliver(root, false, visible, read)).toBe('suppressed');
  setSystemTime(now + 6 * 3600000);
  expect(await app.deliver(root, false, visible, read)).toBe('visible');
  expect(events()).toEqual([{ kind: 'welcome', at: now + 6 * 3600000 }]);
});

test('only a proven pre-display failure requests text, with retries for background and ambiguous exits', async () => {
  const safe = [failure.nativeSpawn, failure.wpfStart, failure.wpfLoad, failure.wpfLayout, failure.wpfWindow];
  for (const category of [...safe, failure.invalidReply, failure.emptyReply, failure.earlyExit, failure.startupTimeout, 'unknown']) {
    const { root, app, queued } = profile();
    expect(await app.deliver(root, false, fail(category), read)).toBe('helper_failed');
    expect(queued().length).toBe(safe.includes(category) ? 1 : 0);
    if (!safe.includes(category)) expect(await app.deliver(root, true, visible, read)).toBe('visible');
  }
  for (const outcome of ['not_visible', 'not_foreground', 'no_window', 'superseded']) {
    const { root, app, queued } = profile();
    expect(await app.deliver(root, false, () => outcome, read)).toBe(outcome);
    expect(queued()).toEqual([]);
    expect(await app.deliver(root, true, visible, read)).toBe('visible');
  }
});

test('a confirmed frame, expired owner, opt-out, stop or bad scan can never arm a fallback', async () => {
  for (const action of ['visible', 'stale', 'panel', 'off', 'stop', 'empty', 'error', 'pending']) {
    const { root, app, queued } = profile();
    await app.deliver(root, false, (_h, _s, confirm, renew, failed) => {
      if (action === 'visible') confirm('shown');
      if (action === 'stale') {
        setSystemTime(now + 76000);
        expect(renew()).toBe(false);
      }
      if (action === 'panel') process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
      if (action === 'off') process.env.CLAUDE_MEM_ANNOUNCEMENTS = 'off';
      if (action === 'stop') app.stop(root);
      failed(failure.wpfLayout);
      return 'helper_failed';
    }, async () => {
      if (action === 'empty') return { total: 0, active: 0 };
      if (action === 'pending') return;
      if (action === 'error') throw Error('unavailable');
      return read();
    });
    expect(queued()).toEqual([]);
  }
});

test('a slow failure cannot displace a later lease or arm text for a later reminder', async () => {
  const { root, app, queued, events } = profile();
  let finish;
  const wait = new Promise(resolve => { finish = resolve; });
  let ready;
  const shown = new Promise(resolve => { ready = resolve; });
  const first = app.deliver(root, false, async (_h, _s, _confirm, _renew, failed) => {
    ready();
    await wait;
    failed(failure.nativeSpawn);
    return 'helper_failed';
  }, read);
  await shown;
  setSystemTime(now + 76000);
  const second = app.deliver(root, false, async (h, s, confirm) => {
    finish();
    expect(await first).toBe('helper_failed');
    expect(queued()).toEqual([]);
    expect(await app.offer(root, false, false)).toBe('');
    return visible(h, s, confirm);
  }, read);
  expect(await second).toBe('visible');
  expect(events()).toEqual([{ kind: 'welcome', at: now + 76000 }]);
});

test('two clients racing for one compact fallback use the current command and one slot', async () => {
  const { root, app, queued, events } = profile();
  expect(app.claim(root, false, now)).toBe('welcome');
  setSystemTime(now + day);
  expect(await app.deliver(root, true, fail(failure.wpfLayout))).toBe('helper_failed');
  expect(queued()).toEqual([{ token: 'compact', stamp: now + day }]);
  expect(await app.offer(root, false, true)).toBe('');
  const [first, second, native] = await Promise.all([
    app.offer(root, true, false), app.offer(root, true, true), app.deliver(root, true, visible, read),
  ]);
  expect(first).toContain('/2026');
  expect(first).toContain('Hide');
  expect(first).toContain('--menu');
  expect(second).toBe('');
  expect(native).toBe('in_flight');
  expect(events().map(row => row.kind)).toEqual(['welcome', 'compact']);
  expect(queued()).toEqual([]);
  setSystemTime(now + 2 * day - 1);
  expect(await app.deliver(root, true, visible, read)).toBe('suppressed');
  setSystemTime(now + 2 * day);
  expect(await app.deliver(root, false, visible, read)).toBe('visible');
});

test('an armed fallback checks changed history, preferences, expiry and owner again before claiming', async () => {
  for (const change of ['private', 'missing', 'stopped', 'optout', 'panel', 'expired', 'lost', 'end']) {
    const { root, app, events, queued } = profile();
    expect(await app.deliver(root, false, fail(failure.wpfWindow))).toBe('helper_failed');
    if (change === 'expired') setSystemTime(now + 6 * 3600000 - 1);
    const result = app.offer(root, false, true);
    if (change === 'private') {
      const db = new Database(pathOf(root));
      db.exec('INSERT INTO private_prompt_turns VALUES(1,1)');
      db.close();
    }
    if (change === 'missing') renameSync(pathOf(root), pathOf(root) + '.old');
    if (change === 'stopped') app.stop(root);
    if (change === 'optout') writeFileSync(join(root, 'settings.json'), '{"env":{"CLAUDE_MEM_ANNOUNCEMENTS":"off"}}');
    if (change === 'panel') process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
    if (change === 'expired') setSystemTime(now + 6 * 3600000);
    if (change === 'end') setSystemTime(app.end);
    if (change === 'lost') app.ledger(root, db => db.run("UPDATE pending SET token='new-owner' WHERE id=1"));
    expect(await result).toBe('');
    expect(events().map(row => row.kind)).toEqual(change === 'stopped' ? ['stop'] : []);
    if (change === 'lost') expect(app.claim(root, false, now)).toBe('');
    if (change === 'stopped') {
      expect(await app.offer(root, true, false)).toBe('');
      expect(queued()).toEqual([]);
    }
  }
}, 10000);

test('a full text response is unchanged, diagnostics are consent gated and the next eligible host can claim', async () => {
  const { root, scripts, app, events, rows } = profile();
  process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
  const input = { sessionId: 'test', platform: 'codex', sessionSource: 'startup', cwd: root };
  const result = { systemMessage: '', hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'unchanged' } };
  result.systemMessage = 'x'.repeat(CONTEXT_OUTPUT_LIMIT - 511 - Buffer.byteLength(JSON.stringify(result)));
  const before = JSON.stringify(codexAdapter.formatOutput(result));
  // An older sibling skill ignores the extra argument and would use a
  // reminder even if the newer hook then discarded its text.
  const older = join(root, 'older');
  mkdirSync(older);
  writeFileSync(join(older, 'announcement.cjs'), `
    exports.offer = () => {
      require('node:fs').writeFileSync(require('node:path').join(__dirname, 'claimed'), '');
      return 'legacy text';
    };
  `);
  await appendWrappedAnnouncement(input, 'context', result, older);
  expect(existsSync(join(older, 'claimed'))).toBe(false);
  expect(JSON.stringify(codexAdapter.formatOutput(result))).toBe(before);
  await appendWrappedAnnouncement(input, 'context', result, scripts);
  expect(JSON.stringify(codexAdapter.formatOutput(result))).toBe(before);
  expect(events()).toEqual([]);
  expect(rows("SELECT name FROM sqlite_master WHERE name IN ('stats','diagnostics')")).toEqual([]);
  const runner = join(root, 'runner.cjs');
  const receipt = join(root, 'received');
  writeFileSync(runner, "require('node:fs').appendFileSync(require('node:path').join(__dirname,'received'),process.argv[8]+'\\n')");
  for (const consent of [false, true, true]) {
    expect(await app.offer(root, false, true, runner, () => consent, false)).toBe('');
    if (!consent) expect(rows("SELECT name FROM sqlite_master WHERE name='diagnostics'")).toEqual([]);
  }
  await waitUntil(() => existsSync(receipt));
  expect(readFileSync(receipt, 'utf8')).toBe('context_full\n');
  expect(rows('SELECT bucket FROM diagnostics')).toEqual([{ bucket: '$claude-mem:2026|startup||context_full' }]);
  delete process.env.CLAUDE_MEM_WRAPPED_PANEL;
  expect(await app.deliver(root, false, fail(failure.wpfLoad))).toBe('helper_failed');
  result.systemMessage = result.systemMessage.slice(1);
  await appendWrappedAnnouncement(input, 'context', result, scripts);
  expect(result.systemMessage).toContain('$claude-mem:2026');
  expect(Buffer.byteLength(JSON.stringify(codexAdapter.formatOutput(result)))).toBeLessThanOrEqual(CONTEXT_OUTPUT_LIMIT);
  expect(result.hookSpecificOutput.additionalContext).toBe('unchanged');
  expect(events()).toEqual([{ kind: 'welcome', at: now }]);
});

test('legacy menu and panel records spend a shared slot, retaining the latest cooldown and stop', () => {
  const { root, app } = profile();
  app.ledger(root, db => {
    db.exec('CREATE TABLE lines(kind TEXT PRIMARY KEY, at INTEGER NOT NULL)');
    db.run("INSERT INTO lines VALUES ('welcome', ?)", now);
    db.run("INSERT INTO events VALUES ('welcome', ?)", now - day);
  });
  expect(app.claim(root, true, now + day - 1)).toBe('');
  expect(app.claim(root, true, now + day)).toBe('compact');
  expect(app.claim(root, true, now + 2 * day)).toBe('discovery');
  app.stop(root);
  expect(app.claim(root, false, now + 6 * day)).toBe('');
  const other = profile();
  other.app.ledger(other.root, db => {
    db.exec('CREATE TABLE lines(kind TEXT PRIMARY KEY, at INTEGER NOT NULL)');
    db.run("INSERT INTO lines VALUES ('welcome', ?)", now);
  });
  expect(other.app.claim(other.root, true, now)).toBe('');
  expect(other.app.claim(other.root, true, now + 2 * day)).toBe('discovery');
});
