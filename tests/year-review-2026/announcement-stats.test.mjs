import { afterEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexAdapter } from '../../src/cli/adapters/codex.ts';
import { appendWrappedAnnouncement } from '../../src/cli/wrapped-announcement.ts';
import { SessionStore } from '../../src/services/sqlite/SessionStore.ts';
import { readYear } from '../../plugin/skills/2026/scripts/review.mjs';
import { pathOf, schema, writer } from './fixture.mjs';
import { pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { Database } from 'bun:sqlite';
import stats from '../../plugin/skills/2026/scripts/stats-failures.json' with { type: 'json' };

const now = Date.parse('2026-12-21T17:00:00Z');
const day = 86400000;
const env = { ...process.env };
const homes = [];

function profile() {
  const root = mkdtempSync(join(tmpdir(), 'wrapped-stats-'));
  homes.push(root);
  setSystemTime(now);
  // The runner defaults to UTC. Give the detached helper the same calendar.
  process.env.TZ = 'UTC';
  process.env.CLAUDE_MEM_DATA_DIR = process.env.HOME = process.env.USERPROFILE = root;
  for (const key of ['CI', 'SSH_TTY', 'SSH_CONNECTION', 'CLAUDE_MEM_ANNOUNCEMENTS', 'CLAUDE_MEM_WRAPPED_PANEL'])
    delete process.env[key];
  const scripts = join(root, 'scripts');
  cpSync(join(import.meta.dir, '../../plugin/skills/2026/scripts'), scripts, { recursive: true });
  writeFileSync(join(scripts, 'launch.json'), '{"postUrl":"https://x.com/Claude_Memory/status/123456789"}');
  const app = require(join(scripts, 'announcement.cjs'));
  const failures = [];
  const check = (compact = false) => app.deliver(root, compact, (_title, line) => line,
    undefined, undefined, category => failures.push(category));
  const rows = () => app.ledger(root, db => db.query('SELECT id,stamp,total,active FROM stats ORDER BY id').all());
  return { root, scripts, app, check, rows, failures };
}

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
  setSystemTime();
});

test('a real WAL store refreshes after first capture and privacy changes, without spending a reminder', async () => {
  const { root, app, check, rows } = profile();
  const path = pathOf(root);
  const store = new SessionStore(path, { syncOpsEnabled: false });
  try {
    expect(await check()).toBe('empty');
    const start = statSync(path, { bigint: true });
    const save = (host) => {
      const sid = store.createSDKSession(host, 'example', 'Synthetic prompt', undefined, host);
      store.updateMemorySessionId(sid, 'mem-' + host);
      store.setSessionCwd(sid, '/projects/example');
      store.saveUserPrompt(host, 1, 'Synthetic prompt', sid, undefined, undefined, now - 2000);
      store.storeObservation('mem-' + host, 'example', {
        type: 'feature', title: 'Synthetic ' + host, subtitle: null, facts: [], narrative: null,
        concepts: [], files_read: [], files_modified: [],
      }, 1, 0, now - 1000);
      return sid;
    };
    const id = save('codex');
    expect(statSync(path + '-wal').size).toBeGreaterThan(0);
    expect(statSync(path, { bigint: true }).ino).toBe(start.ino);
    expect(readYear(path, now).views.standard.total).toBe(1);
    expect(await check()).toContain('1 memory');
    store.savePrivatePromptTurn('codex', id, now - 500);
    expect(readYear(path, now).views.standard.total).toBe(0);
    expect(await check()).toBe('empty');
    save('claude-code');
    expect(readYear(path, now).views.standard.total).toBe(1);
    const show = (_title, line, confirm) => confirm('shown') ? line : 'lost';
    expect(await app.deliver(root, true, show)).toContain('1 memory');
    expect(rows()).toEqual([{ id: 1, stamp: now, total: 1, active: 1 }]);
    save('cursor');
    setSystemTime(now + day - 1);
    expect(await app.deliver(root, true, show)).toBe('suppressed');
    expect(rows()[0].stamp).toBe(now);
    setSystemTime(now + day);
    expect(await app.deliver(root, true, show)).toContain('2 memories');
    app.stop(root);
    setSystemTime(now + 7 * day);
    expect(await app.deliver(root, false, show)).toBe('suppressed');
  } finally { store.close(); }
});

test('a privacy change while claiming a warm invitation cancels text and native delivery', async () => {
  const { root, app, check } = profile();
  const db = schema(root);
  try {
    db.exec('PRAGMA journal_mode=WAL');
    writer(db)();
    for (const native of [false, true]) {
      db.exec('DELETE FROM private_prompt_turns');
      delete process.env.CLAUDE_MEM_WRAPPED_PANEL;
      expect(await check()).toContain('1 memory');
      if (!native) process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
      // The gate and the cache lookup finish before the final ledger claim.
      const fs = require('node:fs');
      const original = fs.lstatSync;
      let opens = 0;
      const hook = spyOn(fs, 'lstatSync').mockImplementation((path, ...args) => {
        if (path === join(root, 'year-in-review') && ++opens === 3)
          db.exec('INSERT INTO private_prompt_turns VALUES(1,1)');
        return original(path, ...args);
      });
      try {
        if (native) expect(await check()).toBe('suppressed');
        else expect(await app.offer(root, false, false)).toBe('');
      } finally { hook.mockRestore(); }
      expect(readYear(pathOf(root), now).views.standard.total).toBe(0);
      expect(app.ledger(root, ledger => ledger.query('SELECT * FROM events').all())).toEqual([]);
    }
  } finally { db.close(); }
});

test('older cache rows and lease stamps cannot mask a valid first scan or delay a retry', async () => {
  const { root, check, app, rows, scripts } = profile();
  const db = schema(root);
  try {
    writer(db)();
    const { dev, ino } = statSync(pathOf(root));
    app.ledger(root, l => {
      l.exec('CREATE TABLE stats(id INTEGER PRIMARY KEY, stamp INTEGER, profile TEXT, total INTEGER, active INTEGER, style INTEGER)');
      l.run('INSERT INTO stats VALUES (1,?,?,0,0,0),(2,?,NULL,NULL,NULL,NULL)', now, dev + ':' + ino, now);
    });
    expect(await check()).toContain('1 memory');
    // An unchanged cache hit must work even if a new child cannot start.
    const worker = join(scripts, 'announcement-stats.mjs');
    renameSync(worker, worker + '.saved');
    expect(await check()).toContain('1 memory');
    db.exec('DELETE FROM observations');
    expect(await check()).toBe('stats_failed');
    expect(rows().some(r => r.id === 2)).toBe(false);
    renameSync(worker + '.saved', worker);
    expect(await check()).toBe('empty');
  } finally { db.close(); }
});

test('a locked or incomplete database fails closed and releases the scan for the next check', async () => {
  const { root, check, rows, failures } = profile();
  const db = schema(root);
  try {
    writer(db)();
    db.exec('DROP TABLE private_prompt_turns');
    expect(await check()).toBe('stats_failed');
    expect(rows()).toEqual([]);
    db.exec('CREATE TABLE private_prompt_turns(session_db_id INTEGER,prompt_number INTEGER); BEGIN EXCLUSIVE');
    expect(await check()).toBe('stats_failed');
    expect(rows()).toEqual([]);
    db.exec('ROLLBACK');
    expect(await check()).toContain('1 memory');
    expect(failures).toEqual(['schema_unready', 'database_busy']);
  } finally { db.close(); }
}, 8000);

test('a missing or unavailable database, a failed spawn and an empty scan stay distinct', async () => {
  const { root, scripts, check, failures } = profile();
  // A native handoff can outlive the file checked by the hook.
  const { showPanel } = await import(pathToFileURL(join(scripts, 'announcement-panel.mjs')).href);
  expect(await showPanel(['Claude', '/2026', '', '', '', 'prepare'], () => false,
    category => failures.push(category))).toBe('stats_failed');
  await mkdir(pathOf(root));
  expect(await check()).toBe('stats_failed');
  rmSync(pathOf(root), { recursive: true });
  schema(root).close();
  const executable = process.execPath;
  try {
    process.execPath = join(root, 'missing-executable');
    expect(await check()).toBe('stats_failed');
  } finally { process.execPath = executable; }
  const worker = join(scripts, 'announcement-stats.mjs');
  renameSync(worker, worker + '.saved');
  writeFileSync(worker, `
    console.error('SQLITE_BUSY: PRIVATE /path');
    throw new Error('schema_unready PRIVATE');
  `);
  expect(await check()).toBe('stats_failed');
  renameSync(worker + '.saved', worker);
  expect(await check()).toBe('empty');
  expect(failures).toEqual(['history_missing', 'history_unavailable', 'stats_spawn', 'stats_unknown']);
});

test('the first local hour of the year changes eligibility when the time zone changes', async () => {
  const { root, check } = profile();
  const db = schema(root);
  try {
    writer(db)({ time: Date.parse('2026-01-01T00:30:00Z') });
    expect(await check()).toContain('1 memory');
    process.env.TZ = 'America/Los_Angeles';
    expect(readYear(pathOf(root), now).views.standard.total).toBe(0);
    expect(await check()).toBe('empty');
  } finally { db.close(); }
});

test('a memory at the exclusive cutoff becomes visible without a second write', async () => {
  const { root, check, rows } = profile();
  const db = schema(root);
  try {
    writer(db)({ time: now });
    expect(await check()).toBe('empty');
    setSystemTime(now + 1000);
    expect(await check()).toBe('empty');
    expect(rows()[0].stamp).toBe(now);
    setSystemTime(now + 5 * 60000);
    expect(await check()).toContain('1 memory');
  } finally { db.close(); }
});

test('a replaced database and a future lease after clock correction use the current profile', async () => {
  const { root, app, check, rows } = profile();
  const original = schema(root);
  writer(original)();
  original.close();
  expect(await check()).toContain('1 memory');
  renameSync(pathOf(root), pathOf(root) + '.previous');
  schema(root).close();
  app.ledger(root, db => db.run("INSERT INTO stats(id,stamp,profile) VALUES (2,?,'abandoned')", now + day));
  expect(await check()).toBe('empty');
  expect(rows()).toEqual([{ id: 1, stamp: now, total: 0, active: 0 }]);
});

// Pause a real detached helper *after* it has read its SQLite snapshot.
// Its parent can time out, a write can commit, or a new owner can take over.
function pauseScans(scripts, beforeRead = false) {
  renameSync(join(scripts, 'review.mjs'), join(scripts, 'reader.mjs'));
  writeFileSync(join(scripts, 'review.mjs'), `
    export * from './reader.mjs';
    import { readYear as read } from './reader.mjs';
    import { appendFileSync, existsSync } from 'node:fs';
    import { join } from 'node:path';
    export function readYear(...args) {
      const result = ${beforeRead} ? undefined : read(...args);
      const marker = join(import.meta.dir, process.argv[2]);
      appendFileSync(marker + '.started', 'x');
      const until = performance.now() + 5000;
      while (!existsSync(marker + '.release') && performance.now() < until) Bun.sleepSync(10);
      return result ?? read(...args);
    }
  `);
  appendFileSync(join(scripts, 'announcement-stats.mjs'), `
    import { writeFileSync } from 'node:fs';
    writeFileSync(join(import.meta.dir, process.argv[2] + '.done'), '');
  `);
  const file = (at, suffix) => join(scripts, at + '.' + suffix);
  const wait = async (at, suffix = 'started') => {
    const until = performance.now() + 4000;
    while (!existsSync(file(at, suffix)) && performance.now() < until) await Bun.sleep(10);
    expect(existsSync(file(at, suffix))).toBe(true);
  };
  return {
    wait,
    scans: at => readFileSync(file(at, 'started'), 'utf8').length,
    release: at => writeFileSync(file(at, 'release'), ''),
  };
}

// Only the oldest record qualifies. The first of the two duplicate prompts
// is also outside the latest 16 and still has to disqualify its twin.
function olderEligible(db) {
  const add = writer(db);
  add();
  add({ sid: 2 });
  add({ sid: 2 });
  for (const item of [
    { sid: 4 }, { sid: 5 }, { cwd: '/tmp/work' }, { type: 'sensitive' },
    { origin: 'elsewhere' }, { platform: 'manual' }, { skipPrompt: true },
    { prompt: '/2026' }, { metadata: 'malformed' }, { skipSession: true },
    { transcript: 'transcript:example' }, { time: +new Date(2025, 3, 5) },
    { foreign: 'elsewhere' }, { metadata: '{"importSource":{"kind":"history"}}' }, { turn: 0 },
  ]) add(item);
  db.exec("INSERT INTO private_prompt_turns VALUES (4,1); INSERT INTO deleted_memory_sessions VALUES ('memory-5',1)");
}

// A shared CI runner may take longer than a hook budget just to launch Bun.
// Check the real timeout requested and give the paused helper time to signal.
function slowText(start) {
  const schedule = globalThis.setTimeout;
  const timer = spyOn(globalThis, 'setTimeout').mockImplementation(fn => schedule(fn, 1200));
  try {
    const result = start();
    expect(timer.mock.calls[0][1]).toBeLessThanOrEqual(155);
    return result;
  } finally { timer.mockRestore(); }
}

test('text diagnostics respect consent and pass only the fixed category to the reporter', async () => {
  const { root, scripts, app } = profile();
  process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
  const runner = join(scripts, 'runner.cjs');
  writeFileSync(runner, `
    const fs = require('node:fs');
    fs.writeFileSync('args.tmp', JSON.stringify(process.argv.slice(2)));
    fs.renameSync('args.tmp', 'args.json');
  `);
  schema(root).close();
  const fs = require('node:fs');
  const original = fs.realpathSync;
  const hook = spyOn(fs, 'realpathSync').mockImplementation((path, ...args) => {
    if (path === pathOf(root)) throw Object.assign(new Error('PRIVATE /path SQLITE_BUSY'), { code: 'EACCES' });
    return original(path, ...args);
  });
  try {
    expect(await app.offer(root, false, true, runner, () => false)).toBe('');
    expect(app.ledger(root, db => db.query("SELECT 1 FROM sqlite_master WHERE name='diagnostics'").get())).toBeNull();
    expect(await app.offer(root, false, true, runner, () => true)).toBe('');
  } finally { hook.mockRestore(); }
  const file = join(root, 'args.json');
  const until = performance.now() + 3000;
  while (!existsSync(file) && performance.now() < until) await Bun.sleep(10);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([
    '--wrapped-check', '', '$claude-mem:2026', '', '', '', 'stats_failed', 'history_unavailable',
  ]);
});

test('a slow verified text invitation omits counts and shares the reminder schedule', async () => {
  const { root, scripts, app, rows } = profile();
  const db = schema(root);
  const scan = pauseScans(scripts);
  try {
    writer(db)();
    process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
    delete process.env.CLAUDE_MEM_INTERNAL;
    const result = { systemMessage: 'Original', hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Only context' } };
    const input = { sessionId: 'test', cwd: root, platform: 'codex', sessionSource: 'startup' };
    await slowText(() => appendWrappedAnnouncement(input, 'context', result, scripts));
    expect(codexAdapter.formatOutput(result)).toEqual({
      systemMessage: 'Original\n\n🎁 Your 2026 Claude-Mem Wrapped is ready. · View recap → $claude-mem:2026\n' +
        'Options or hide permanently → npx claude-mem@latest 2026 --menu',
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Only context' },
    });
    expect(result.systemMessage).not.toMatch(/\d+ (memory|memories|days?)|DO-NOT-EXPORT/);
    const compact = app.message('compact', { eligible: true }, '$claude-mem:2026');
    expect(compact).toContain('$claude-mem:2026');
    expect(compact).not.toContain('\n');
    expect(compact.length).toBeLessThan(80);
    expect(rows().map(r => r.id)).toEqual([2]);
    expect(await app.offer(root, false, false)).toBe('');
    scan.release(now);
    await scan.wait(now, 'done');
    expect(rows()[0].total).toBe(1);
  } finally { scan.release(now); db.close(); }
}, 8000);

test('a private marker after an early positive signal prevents text delivery', async () => {
  const { root, scripts, app, rows } = profile();
  const db = schema(root);
  const scan = pauseScans(scripts);
  try {
    writer(db)();
    process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
    const text = slowText(() => app.offer(root, false, false));
    await scan.wait(now);
    db.exec('INSERT INTO private_prompt_turns VALUES (1,1)');
    expect(await text).toBe('');
    scan.release(now);
    await scan.wait(now, 'done');
    expect(rows()).toEqual([]);
    expect(app.claim(root, false, now)).toBe('welcome');
  } finally { scan.release(now); db.close(); }
}, 8000);

test('a closed text pipe does not block warming the full counts', async () => {
  const { root, scripts, app, rows } = profile();
  const db = schema(root);
  const scan = pauseScans(scripts, true);
  try {
    writer(db)();
    process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
    expect(await app.offer(root, false, false)).toBe('');
    scan.release(now);
    await scan.wait(now, 'done');
    expect(rows()[0].total).toBe(1);
    expect(await app.offer(root, false, false)).toContain('1 memory');
  } finally { scan.release(now); db.close(); }
}, 8000);

test('a native waiter shares a scan after the text timeout instead of starting a second one', async () => {
  const { root, scripts, app, check, rows } = profile();
  const db = schema(root);
  const scan = pauseScans(scripts);
  try {
    olderEligible(db);
    let eligible = false;
    const result = readYear(pathOf(root), now, { onEligible() { eligible = true; } });
    expect(result.views.standard.total).toBe(1);
    expect(eligible).toBe(false);
    process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
    expect(await app.offer(root, false, false)).toBe('');
    delete process.env.CLAUDE_MEM_WRAPPED_PANEL;
    await scan.wait(now);
    expect(rows().map(r => r.id)).toEqual([2]);
    const waiter = check();
    scan.release(now);
    expect(await waiter).toContain('1 memory');
    expect(scan.scans(now)).toBe(1);
    expect(rows().map(r => r.id)).toEqual([1]);
  } finally { scan.release(now); db.close(); }
}, 8000);

test('an expired owner cannot publish or clear the replacement lease', async () => {
  const { root, scripts, app, check, rows } = profile();
  const db = schema(root);
  const scan = pauseScans(scripts);
  const later = now + 61000;
  try {
    olderEligible(db);
    process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
    expect(await app.offer(root, false, false)).toBe('');
    delete process.env.CLAUDE_MEM_WRAPPED_PANEL;
    await scan.wait(now);
    setSystemTime(later);
    const replacement = check();
    await scan.wait(later);
    scan.release(now);
    await scan.wait(now, 'done');
    expect(rows()).toEqual([{ id: 2, stamp: later, total: null, active: null }]);
    scan.release(later);
    expect(await replacement).toContain('1 memory');
    expect(rows()).toEqual([{ id: 1, stamp: later, total: 1, active: 1 }]);
  } finally { scan.release(now); scan.release(later); db.close(); }
}, 12000);

// Force only the first open to fail. The immutable read and all file checks are real.
function failFirstOpen() {
  return spyOn(Database.prototype, 'query').mockImplementationOnce(() => {
    throw Object.assign(new Error('synthetic first open'), { code: 'SQLITE_CANTOPEN' });
  });
}

test('a closed profile with URL punctuation reads the same through the immutable fallback', () => {
  const { root } = profile();
  const dir = join(root, process.platform === 'win32' ? 'Mémoire #1 %3F' : 'Mémoire #1 %3F ?mode=rw');
  const db = schema(dir);
  const add = writer(db);
  add();
  add({ origin: 'other' });
  db.close();
  const file = pathOf(dir);
  const expected = readYear(file, now, { titles: true });
  expect(expected.views.standard.total).toBe(1);
  const first = failFirstOpen();
  try {
    expect(readYear(file, now, { titles: true })).toEqual(expected);
  } finally { first.mockRestore(); }
});

for (const mode of ['WAL', 'DELETE']) {
  test(`a live ${mode} journal prevents the immutable retry`, () => {
    const { root } = profile();
    const db = schema(root);
    try {
      db.exec('PRAGMA journal_mode=' + mode + '; BEGIN IMMEDIATE');
      writer(db)();
      const file = pathOf(root);
      expect(existsSync(file + (mode === 'WAL' ? '-wal' : '-journal'))).toBe(true);
      const first = failFirstOpen();
      try {
        expect(() => readYear(file, now)).toThrow('could not verify a consistent local snapshot');
        expect(first).toHaveBeenCalledTimes(1);
      } finally { first.mockRestore(); }
    } finally { db.close(); }
  });
}

test('the final immutable snapshot check identifies a vanished history file', () => {
  const { root } = profile();
  const fs = require('node:fs');
  const data = join(root, 'data'), profileDir = join(root, 'current');
  const db = schema(data);
  writer(db)();
  db.close();
  // Move a profile alias so the test works when an open SQLite file cannot be renamed.
  fs.symlinkSync(data, profileDir, 'junction');
  const file = pathOf(profileDir);
  const failures = [];
  const first = failFirstOpen();
  const resolve = fs.realpathSync;
  let checks = 0;
  const race = spyOn(fs, 'realpathSync').mockImplementation((path, ...args) => {
    if (path === file && ++checks === 2) renameSync(profileDir, profileDir + '.moved');
    return resolve(path, ...args);
  });
  try {
    expect(() => readYear(file, now, { onFailure: code => failures.push(code) }))
      .toThrow('Claude-Mem could not verify a consistent local snapshot');
  } finally { race.mockRestore(); first.mockRestore(); }
  expect(checks).toBe(2);
  expect(existsSync(file)).toBe(false);
  expect(failures).toEqual([stats.history_missing]);
});

test('a missing query asset is not a missing history file', async () => {
  const { root, scripts, check, rows, failures } = profile();
  schema(root).close();
  renameSync(join(scripts, 'records.sql'), join(scripts, 'records.saved'));
  expect(await check()).toBe('stats_failed');
  expect(failures).toEqual(['stats_unknown']);
  expect(rows()).toEqual([]);
});

test('a file removed after reading the snapshot is missing and cannot publish counts', async () => {
  const { root, scripts, check, rows, failures } = profile();
  const db = schema(root);
  writer(db)();
  db.close();
  const scan = pauseScans(scripts);
  const running = check();
  try {
    await scan.wait(now);
    renameSync(pathOf(root), pathOf(root) + '.previous');
  } finally { scan.release(now); }
  expect(await running).toBe('stats_failed');
  expect(failures).toEqual(['history_missing']);
  expect(rows()).toEqual([]);
}, 8000);

test('a write during a scan cannot cache or display the previous snapshot', async () => {
  const { root, scripts, check, rows } = profile();
  const db = schema(root);
  const scan = pauseScans(scripts);
  try {
    writer(db)();
    const running = check();
    await scan.wait(now);
    db.exec('INSERT INTO private_prompt_turns VALUES(1,1)');
    scan.release(now);
    expect(await running).toBe('stats_pending');
    expect(rows()).toEqual([]);
    expect(await check()).toBe('empty');
  } finally { scan.release(now); db.close(); }
}, 8000);
