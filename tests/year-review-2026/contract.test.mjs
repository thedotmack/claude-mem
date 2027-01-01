import { test, expect, afterEach } from 'bun:test';
import { readYear, render, savePrivate, ReviewError, dataDir } from '../../plugin/skills/2026/scripts/review.mjs';
import { nickname } from '../../plugin/skills/2026/scripts/summarize.mjs';
import { schema, writer, now, pathOf, fill } from './fixture.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const hash = (path) => createHash('sha256').update(fs.readFileSync(path)).digest('hex');
let tmp = [];
function home() {
  const path = fs.mkdtempSync(join(tmpdir(), 'Claude Mem year fixture '));
  tmp.push(path);
  return path;
}
afterEach(() => {
  for (const t of tmp) fs.rmSync(t, { recursive: true, force: true });
  tmp = [];
});
const build = (setup, stop = now, opts = {}) => {
  const dir = home(),
    db = schema(dir);
  try {
    db.transaction(() => setup(writer(db), db))();
  } finally {
    db.close();
  }
  const file = pathOf(dir),
    before = hash(file);
  const result = readYear(file, stop, opts);
  expect(hash(file)).toEqual(before);
  return result;
};
test('an open WAL includes recent commits and a cleanly closed WAL still opens without a worker', () => {
  const dir = join(home(), 'calendar #1 %'),
    db = schema(dir),
    file = pathOf(dir);
  try {
    db.exec('PRAGMA journal_mode=WAL');
    writer(db)({ platform: 'codex' });
    expect(fs.statSync(file + '-wal').size).toBeGreaterThan(0);
    expect(readYear(file, now).views.standard.total).toBe(1);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
  // SQLite may leave empty sidecars open until GC finalizes the test writer.
  const cold = join(dir, 'offline.db');
  fs.copyFileSync(file, cold);
  const before = hash(cold);
  expect(readYear(cold, now).views.standard.total).toBe(1);
  expect(hash(cold)).toBe(before);
});
test('empty history stays empty, with no nickname, no streak and no implied annual savings', () => {
  const x = build(() => {});
  expect(x.views.standard).toMatchObject({ total: 0, active: 0, style: null, peak: null, streak: null, moments: [] });
  expect(x.scope.local).toBe(0);
  expect(JSON.stringify(x)).not.toMatch(/tokens|savings|percentile|recalls|rank/i);
});
test('opening or replaying the review cannot create a first memory or a Cloud Sync offer', () => {
  const review = build(
    (add) => {
      add({ prompt: '/2026' });
      add({ prompt: '\t/claude-mem:2026\r\n' });
      add({ prompt: '/2026 --with-titles' });
      add({ prompt: ' /claude-mem:2026 --with-titles ' });
    },
    now,
    { cloud: 'offer' },
  );
  expect(review.scope).toMatchObject({ local: 4, recap: 4, included: 0 });
  for (const view of Object.values(review.views)) expect(view.total).toBe(0);
  expect(review.cloud).toBe('none');
});
test('only exact recap turns are excluded, even with several observations and later work in the same session', () => {
  const work = (add) => {
    add({ sid: 1, turn: 2, prompt: 'Document /2026', title: 'Guide' });
    add({ sid: 2, prompt: '/2026 roadmap', title: 'Plan' });
  };
  const run = (replay) =>
    build(
      (add) => {
        work(add);
        if (replay) {
          add({ sid: 1, prompt: '/2026', type: 'feature', title: 'RECAP-SENTINEL' });
          add({ sid: 1, skipPrompt: true, title: 'RECAP-SENTINEL' });
        }
      },
      now,
      { titles: true },
    );
  const replay = run(true);
  expect(replay.views).toEqual(run(false).views);
  expect(replay.scope).toMatchObject({ local: 4, recap: 2, included: 2 });
  expect(JSON.stringify(replay)).not.toMatch(/RECAP-SENTINEL|Document \/2026|\/2026 roadmap/);
});
test('three complete weeks end at local Monday even across DST and exclude the current partial week', () => {
  // Feb 23 to Mar 15 crosses the US spring transition. A record in the
  // next week would dominate if the comparison were a rolling 21 days.
  const seed = (add) => {
    for (let i = 0; i < 21; i++) {
      const count = i % 7 < 5 ? 4 : 10;
      for (let n = 0; n < count; n++) add({ time: +new Date(2026, 1, 23 + i, 12) });
    }
    for (let n = 0; n < 100; n++) add({ time: +new Date(2026, 2, 16, 0, 1) });
  };
  const monday = +new Date(2026, 2, 16);
  const before = build(seed, monday - 1);
  const at = build(seed, monday);
  const after = build(seed, +new Date(2026, 2, 22, 23, 59));
  expect(before.views.standard.story.weekend).toBeUndefined();
  expect(at.views.standard.story.weekend).toEqual({
    from: '2026-02-23',
    to: '2026-03-15',
    weekdays: 60,
    weekends: 60,
  });
  expect(after.views.standard.total).toBe(220);
  expect(after.views.standard.story).toEqual(at.views.standard.story);
  // Inactive dates cannot be bypassed by anchoring to the last known record.
  expect(build(seed, +new Date(2026, 2, 23)).views.standard.story.weekend).toBeUndefined();
});
test('the local year is half open, legacy seconds normalize and late events are excluded', () => {
  const begin = +new Date(2026, 0, 1),
    end = +new Date(2027, 0, 1);
  const x = build((add) => {
    for (const time of [begin - 1, begin, begin / 1000 + 1, end - 1, end, end + 1]) add({ time });
    add({ time: begin + 2000, promptAt: begin - 1 });
    add({ time: null });
    add({ time: 'no clock' });
  }, end + 86400000);
  expect(x.closed).toBe(true);
  expect(x.scope.local).toBe(4);
  expect(x.scope.unlinked).toBe(1);
  expect(x.views.standard.days).toEqual([
    { date: '2026-01-01', count: 2 },
    { date: '2026-12-31', count: 1 },
  ]);
  expect(x.views.standard.streak).toEqual({ length: 1, from: '2026-01-01', to: '2026-01-01' });
});
test('the exact snapshot end is excluded and the review has no future dates', () => {
  const x = build((add) => [now - 1, now, now + 1].forEach((time) => add({ time })));
  expect(x.views.all.total).toBe(1);
  expect(x.closed).toBe(false);
});
test('midnight and DST boundaries use local dates, with the earliest tied run', () => {
  const x = build((add) => {
    for (const [m, d, h] of [
      [2, 7, 23],
      [2, 8, 0],
      [2, 8, 23],
      [2, 9, 0],
      [9, 31, 23],
      [10, 1, 0],
      [10, 1, 23],
      [10, 2, 0],
    ])
      add({ time: +new Date(2026, m, d, h, 35) });
  }).views.standard;
  expect(x.active).toBe(6);
  expect(x.streak).toEqual({ length: 3, from: '2026-03-07', to: '2026-03-09' });
  expect(x.peak).toEqual({ date: '2026-03-08', count: 2 });
});
test('local origin, private session, two deletion markers and resumed sessions', () => {
  const x = build((add, db) => {
    add({ sid: 1, turn: 1 });
    add({ sid: 1, turn: 2 });
    add({ sid: 2, origin: 'another device' });
    add({ sid: 3 });
    add({ sid: 4, time: now - 1000 });
    add({ sid: 4, time: now - 999, turn: 2 });
    add({ sid: 5, platform: 'codex', content: 'session-4' });
    db.exec(
      "INSERT INTO private_prompt_turns VALUES(1,2); INSERT INTO deleted_memory_sessions VALUES('memory-3',1); INSERT INTO deleted_content_sessions VALUES('claude','session-4'," +
        (now - 1000) +
        ')',
    );
  });
  expect(x.scope.local).toBe(2);
  expect(x.views.standard.sessions).toBe(2);
});
test('manual, imported, unknown, sensitive, malformed and unmatched have distinct exclusions', () => {
  const x = build(
    (add) => {
      add({ content: 'manual-content-x' });
      add({ platform: 'mac-manual' });
      add({ content: 'history-' + 'f'.repeat(64) });
      add({ metadata: JSON.stringify({ importSource: { kind: 'historical_chat' } }) });
      add({ metadata: 'malformed' });
      add({ type: 'sensitive' });
      add({ type: 'security_alert' });
      add({ type: 'security_note' });
      add({ type: 'other' });
      add({ type: null });
      add({ skipSession: true });
      add({ content: '' });
      add({ project: 'llm-writes-benchmark-not-a-rule', type: 'feature', tokens: 0 });
    },
    now,
    { titles: true },
  );
  expect(x.scope).toMatchObject({ local: 13, included: 1, manual: 2, imported: 3, unmatched: 2, other: 5 });
  expect(x.views.standard.moments).toHaveLength(1);
  expect(x.views.standard.moments[0].title).toBe('Example note 13');
});
test('prompt links require an eligible local key, matching turn and order, never a join multiplier', () => {
  const x = build((add, db) => {
    add({ sid: 1 });
    add({ sid: 1 });
    add({ sid: 2, promptAt: now - 999 });
    add({ sid: 3, skipPrompt: true });
    add({ sid: 4, transcript: 'transcript:abc' });
    add({ sid: 5, workspace: 'account' });
    add({ sid: 6, foreign: 'remote' });
    add({ sid: 7 });
    db.exec('INSERT INTO workspace_prompt_sources VALUES(8)');
    add({ sid: 8, turn: 0 });
    add({ sid: 9, turn: null });
    add({ sid: 10, turn: 2 });
    add({ sid: 10, turn: 1, skipPrompt: true });
  });
  // The two original hook rows with optional workspace grants remain local.
  expect(x.scope).toMatchObject({ local: 12, ambiguous: 2, unlinked: 7, included: 3 });
  expect(x.views.standard.turns).toBe(3);
});
test('approval metadata is optional on older databases with complete origin and privacy evidence', () => {
  const x = build((add, db) => {
    add();
    db.exec('DROP TABLE workspace_prompt_sources; ALTER TABLE user_prompts DROP COLUMN workspace_sync_account');
  });
  expect(x.views.standard.total).toBe(1);
});

test('one session can produce many memories without changing which tool has the most sessions', () => {
  const { views } = build((add) => {
    for (let turn = 1; turn <= 8; turn++) add({ sid: 1, turn, platform: 'cursor' });
    add({ platform: ' CoDeX ' });
    add({ platform: 'codex-cli', agent: 'agent' });
    add({ platform: 'grok-build', cwd: '/tmp/old' });
    add({ platform: 'grok-bot', cwd: '/tmp/old', promptAgent: 'agent' });
    for (const platform of ['__proto__', 'private-codex-project', '<script>do-not-leak</script>', '', null]) add({ platform });
    add({ platform: 'qoder', origin: 'external' });
    add({ platform: 'devin', metadata: '{"importSource":{"kind":"history"}}' });
  });
  const codex = { name: 'Codex', sessions: 2, memories: 2 };
  const cursor = { name: 'Cursor', sessions: 1, memories: 8 };
  const grok = { name: 'Grok Build', sessions: 1, memories: 1 };
  expect(views.standard.sessions).toBe(8);
  expect(views.standard.tools).toEqual([codex, cursor]);
  expect(views.untagged.tools).toEqual([{ ...codex, sessions: 1, memories: 1 }, cursor]);
  expect(views.all.tools).toEqual([codex, cursor, { ...grok, name: 'Grok Bot' }, grok]);
  expect(views.untaggedAll.tools).toEqual([{ ...codex, sessions: 1, memories: 1 }, cursor, grok]);
  expect(JSON.stringify(views)).not.toMatch(/private-codex|do-not-leak|__proto__|Qoder|Devin/);
});

test('eligible activity from seven tools shares one recap with no platform gate', () => {
  const { views } = build((add) => {
    for (const platform of ['claude', 'codex', 'cursor', 'grok-build', 'devin', 'opencode', 'goose'])
      for (let i = 0; i < 40; i++) add({ platform });
  });
  expect(views.standard.total).toBe(280);
  expect(views.standard.tools.map(t => t.name)).toEqual(['Claude Code', 'Codex', 'Cursor', 'Devin', 'Goose', 'Grok Build', 'OpenCode']);
  expect(views.standard.tools.every(t => t.sessions === 40 && t.memories === 40)).toBe(true);
});

test('explicit skill mentions and terminal commands cannot add to the next recap', () => {
  const x = build((add) => {
    for (const prompt of ['$2026', '$claude-mem:2026', '$2026 --with-titles', '$claude-mem:2026 --with-titles',
      '/skill:2026', '/skill:2026 --with-titles',
      'npx claude-mem@latest 2026', 'npx claude-mem 2026', 'claude-mem 2026',
      'npx claude-mem@latest 2026 --no-open', 'claude-mem 2026 --with-titles --no-open',
      '[$2026](/private/tools/2026/SKILL.md)', '[$claude-mem:2026](/plugin/skills/2026/SKILL.md)'])
      add({ platform: 'codex', prompt });
    add({ platform: 'codex', prompt: 'Budget for $2026 items' });
    add({ platform: 'codex', prompt: 'Document npx claude-mem@latest 2026' });
  });
  expect(x.scope.recap).toBe(13);
  expect(x.views.standard.tools).toEqual([{ name: 'Codex', sessions: 2, memories: 2 }]);
});

test('the main-thread sentinel and empty tags do not hide actual local activity', () => {
  const x = build((add) => {
    add({ agent: '', promptAgent: '', agentType: '' });
    add({ agent: '   ', promptAgent: '   ', agentType: '  ' });
    add({ promptAgent: 'child' });
    add({ agentType: 'reviewer', promptAgent: '' });
    add({ agent: 'child', promptAgent: 'child' });
  });
  expect(x.views.standard).toMatchObject({ total: 5, tagged: 3, promptTags: 2, memoryTags: 2 });
  expect(x.views.untagged.total).toBe(2);
});

test('delayed observations cannot revive a deleted prompt or its title after a conversation resumes', () => {
  const cutoff = now - 1000;
  const review = build(
    (add, db) => {
      for (const [sid, platform] of [
        [1, 'claude'],
        [2, ''],
        [3, null],
      ]) {
        const turn = (num, promptAt, title) =>
          add({
            sid,
            platform,
            turn: num,
            title,
            promptAt,
            time: cutoff + num * 10,
          });
        turn(1, cutoff - 120, 'Removed before delete');
        turn(2, cutoff, 'Removed at delete');
        turn(3, cutoff + 10, 'Resumed after delete');
        db.prepare('INSERT INTO deleted_content_sessions VALUES(?,?,?)').run('claude', 'session-' + sid, cutoff);
      }
    },
    now,
    { titles: true },
  );
  expect(review.scope.local).toBe(3);
  expect(review.views.standard.total).toBe(3);
  expect(JSON.stringify(review)).not.toContain('Removed');
  expect(review.views.standard.moments[0].title).toBe('Resumed after delete');
});

test('count rows once per occurrence, deduplicate sessions, turns and overlapping tags', () => {
  const x = build((add) => {
    add({ sid: 1, type: 'bugfix', title: 'Repeat', agent: 'agent', promptAgent: 'agent' });
    add({ sid: 1, type: 'feature', title: 'Repeat', skipPrompt: true });
    add({ sid: 1, type: 'decision', turn: 2, agentType: 'worker' });
    add({ sid: 2, type: 'change' });
    add({ sid: 3, type: 'discovery', cwd: '/tmp/x', agent: 'tagged' });
    add({ sid: 4, cwd: '/private/tmp', type: 'refactor' });
  });
  expect(x.views.standard).toMatchObject({
    total: 4,
    turns: 3,
    tagged: 3,
    memoryTags: 2,
    promptTags: 2,
    sessions: 2,
    sessionLeads: { tie: 1, change: 1 },
  });
  expect(x.views.untagged.total).toBe(1);
  expect(x.views.all.total).toBe(6);
  expect(x.views.all.tagged).toBe(4);
  expect(x.views.untaggedAll.total).toBe(2);
});
test('recognized temp roots, descendants and platform spellings are optional, no name-based guess', () => {
  const temps = [
    '/tmp',
    '/tmp/demo',
    '/private/tmp',
    '/var/tmp/foo',
    '/private/var/tmp/abc',
    '/var/folders/uu/vv/T',
    '/private/var/folders/xa/b/T/dir',
    'C:\\Users\\me\\AppData\\Local\\Temp\\folder',
    'C:\\Windows\\Temp',
  ];
  const others = ['/tmpfiles', '/work/temp/test', '/my/tmp', '/tmp2', '/other/Temp', null];
  const x = build((add) => [...temps, ...others].forEach((cwd) => add({ cwd })));
  expect(x.views.standard.total).toEqual(others.length);
  expect(x.scope.temporary).toEqual(temps.length);
});
test('custom system temp location is matched literally and only by directory boundaries', () => {
  const envKeys = process.platform === 'win32' ? ['TEMP', 'TMP', 'TMPDIR'] : ['TMPDIR'];
  const previous = envKeys.map((key) => [key, process.env[key]]);
  const drive = process.platform === 'win32' ? 'C:' : '';
  const root = drive + '/storage/fixture[1]%/cache';
  const dir = home(),
    db = schema(dir);
  try {
    const add = writer(db);
    for (const cwd of [
      root,
      root + '/work',
      root + '-sibling',
      drive + '/storage/fixture1%/cache',
      drive + '/other/cache',
    ])
      add({ cwd });
    db.close();
    const read = () => readYear(pathOf(dir), now);
    for (const key of envKeys) process.env[key] = root + '/unused/../';
    const x = read();
    expect(x.scope.temporary).toBe(2);
    expect(x.views.standard.total).toBe(3);
    expect(JSON.stringify(x)).not.toContain('fixture[1]');
    for (const invalid of ['.', drive + '/']) {
      for (const key of envKeys) process.env[key] = invalid;
      expect(read().scope.temporary).toBe(0);
    }
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('the nickname is absent when two big sessions would distort the result', () => {
  const x = build((add) => {
    for (let i = 0; i < 30; i++) add({ sid: 1, turn: i + 1, time: now - 1 });
    for (let i = 0; i < 6; i++) add({ sid: 2 + i, type: 'bugfix', time: now - 86400000 * (i + 1) });
  }).views.standard;
  expect(x.style).toBeNull();
  expect(x.counts.discovery).toBe(30);
  expect(x.sessionLeads.bugfix).toBe(6);
});
test('a nickname requires distinct support and disappears for ties or small samples', () => {
  const d = build((add) => {
    for (let i = 1; i <= 12; i++) add({ time: now - i * 86400000 });
  }).views.standard;
  expect(d.style.label).toBe('The Explorer');
  for (const changes of [
    { sessions: 4 },
    { active: 2 },
    { total: 9 },
    { sessionLeads: { ...d.sessionLeads, tie: 12 } },
    { counts: { ...d.counts, change: 12 } },
  ])
    expect(nickname({ ...d, ...changes })).toBeNull();
});
test('content never enters the default data, even if the memory title resembles script', () => {
  const x = build((add) => {
    add({ title: '</script><img src="x" onerror="alert(1)">' });
    add({ title: 'unpublished text' });
  });
  expect(JSON.stringify(x)).not.toMatch(/unpublished|DO-NOT-EXPORT|script|title"|memory-1|session-1/);
  expect(render(x)).not.toContain('</script><img');
});
test('explicitly requested moments are chronological, with common sensitive titles suppressed', () => {
  const x = build(
    (add) => {
      add({ title: 'has a secret', type: 'discovery', time: now - 30 });
      add({ title: 'Some decision', type: 'decision', time: now - 20 });
      add({ title: 'Example contact person@example.com', time: now - 10 });
    },
    now,
    { titles: true },
  );
  expect(x.views.standard.moments.map((m) => m.title)).toEqual([null, 'Some decision', null]);
  expect(JSON.stringify(x)).not.toContain('DO-NOT-EXPORT');
});
test('missing, unsupported, or damaged databases produce a safe recovery message and no empty database', () => {
  const h = home(),
    file = pathOf(h);
  expect(() => readYear(file)).toThrow(ReviewError);
  expect(fs.existsSync(file)).toBe(false);
  fs.writeFileSync(file, 'NOT SQLITE');
  expect(() => readYear(file)).toThrow(ReviewError);
  fs.unlinkSync(file);
  const db = schema(h);
  db.exec('drop table private_prompt_turns');
  db.close();
  expect(() => readYear(file)).toThrow(/Update Claude-Mem/);
  expect(() => readYear(file, 0)).toThrow(/opens/);
});
test('settings respect overrides, BOM, nested env and fail closed on invalid paths', () => {
  const h = home(),
    dir = join(h, '.claude-mem'),
    f = join(dir, 'settings.json');
  fs.mkdirSync(dir);
  expect(dataDir(h, {})).toBe(dir);
  fs.writeFileSync(f, '\uFEFF' + JSON.stringify({ CLAUDE_MEM_DATA_DIR: '~/flat' }));
  expect(dataDir(h, {})).toBe(join(h, 'flat'));
  fs.writeFileSync(f, JSON.stringify({ env: { CLAUDE_MEM_DATA_DIR: '~/nested' } }));
  expect(dataDir(h, {})).toBe(join(h, 'nested'));
  expect(dataDir(h, { CLAUDE_MEM_DATA_DIR: h })).toBe(h);
  fs.writeFileSync(f, 'not json');
  expect(() => dataDir(h, {})).toThrow(ReviewError);
  expect(() => dataDir(h, { CLAUDE_MEM_DATA_DIR: 'relative' })).toThrow(ReviewError);
});
test('local report is atomically replaced and rejects a non-directory', () => {
  const h = home(),
    file = savePrivate('first', h);
  expect(savePrivate('replacement', h)).toBe(file);
  expect(fs.readFileSync(file, 'utf8')).toBe('replacement');
  const blocked = home();
  fs.writeFileSync(join(blocked, 'year-in-review'), 'existing file');
  expect(() => savePrivate('leak', blocked)).toThrow(ReviewError);
});
test.skipIf(process.platform === 'win32')(
  'local file uses owner-only POSIX modes and cannot follow a folder symlink',
  () => {
    const h = home(),
      file = savePrivate('first', h);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(join(h, 'year-in-review')).mode & 0o777).toBe(0o700);
    const other = home();
    fs.symlinkSync(h, join(other, 'year-in-review'));
    expect(() => savePrivate('leak', other)).toThrow(ReviewError);
    fs.chmodSync(join(h, 'year-in-review'), 0o755);
    expect(() => savePrivate('leak', h)).toThrow(ReviewError);
  },
);
test('the launcher gives the same profile guidance for absent and ineligible memories', () => {
  const root = home();
  const launcher = join(process.cwd(), 'plugin/skills/2026/scripts/open.cjs');
  const file = join(root, 'year-in-review', 'Claude-Mem-2026.html');
  const env = { PATH: process.env.PATH, HOME: root, CLAUDE_MEM_DATA_DIR: root, CMEM_REVIEW_NO_OPEN: '1' };
  const db = schema(root);
  const check = () => {
    const result = spawnSync('node', [launcher], { cwd: root, env, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout.trim().split(/\r?\n/)).toEqual([
      'No memories are available for your 2026 recap in this profile. Check whether Claude-Mem saved memories in the profile where you worked.',
      `[Claude-Mem 2026: Year in Review](<${pathToFileURL(file).href}>)`,
    ]);
  };
  try {
    check();
    writer(db)({ origin: 'other-device', time: +new Date(2026, 0, 1) });
    check();
  } finally {
    db.close();
  }
});

test('node to bun handoff works in an isolated profile with spaces and never prints statistics', () => {
  const h = home(),
    dir = join(h, 'My Data');
  fill(dir, 36);
  const env = { PATH: process.env.PATH, HOME: h, CLAUDE_MEM_DATA_DIR: dir, CMEM_REVIEW_NO_OPEN: '1' };
  const run = (args = []) =>
    spawnSync('node', [join(process.cwd(), 'plugin/skills/2026/scripts/open.cjs'), ...args], {
      env,
      cwd: h,
      encoding: 'utf8',
    });
  const check = run();
  expect(check.status).toBe(0);
  expect(check.stdout).toContain('file:///');
  expect(check.stdout).toContain('%20');
  expect(check.stdout).not.toMatch(/FICTIONAL|DO-NOT-EXPORT|agent tags|Discoveries/);
  const file = join(dir, 'year-in-review/Claude-Mem-2026.html');
  const model = () =>
    JSON.parse(Buffer.from(fs.readFileSync(file, 'utf8').match(/octet-stream">([^<]+)</)[1], 'base64'));
  expect(model().titles).toBe(false);
  expect(run(['--with-titles']).status).toBe(0);
  expect(model().titles).toBe(true);
  expect(run().status).toBe(0);
  expect(model().titles).toBe(false);
});

test('only the bundled script can execute, independently of profile content', () => {
  const html = render(build((add) => add({ title: '</script><script>alert(1)</script>' }), now, { titles: true }));
  expect(html).toContain("connect-src 'none'");
  expect(html).not.toContain('<script>alert(1)</script>');
  const script = html.match(/<script>([\s\S]+?)<\/script>/)[1];
  const hash = createHash('sha256').update(script).digest('base64');
  expect(html).toContain(`script-src 'sha256-${hash}'`);
});
