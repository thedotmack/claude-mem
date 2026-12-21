import { test, expect, afterEach } from 'bun:test';
import { mkdtempSync, writeFileSync, symlinkSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { cloudView, hasOwnReceipt, JOURNEYS } from '../../plugin/skills/2026/scripts/cloud.mjs';
import { readYear, render } from '../../plugin/skills/2026/scripts/review.mjs';
import { schema, writer, now, pathOf } from './fixture.mjs';
const temp = [];
afterEach(() => {
  while (temp.length) rmSync(temp.pop(), { recursive: true, force: true });
});
const day = 86400000;
const local = { branch: 'home', memoryBilling: 'existing', chosenAt: new Date(now - 3 * day).toISOString() };
const complete = { status: 'complete', choice: local, installer: { stage: 'home-ready' }, checkout: null };
const connected = {
  CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://synthetic-hub.invalid',
  CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'NEVER-EXPORT-AUTH',
  CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'NEVER-EXPORT-USER',
};
const put = (root, file, obj) => writeFileSync(join(root, file + '.json'), JSON.stringify(obj), { mode: 0o600 });
function dir(cfg = {}, state = complete) {
  const root = mkdtempSync(join(tmpdir(), 'Year in Review '));
  temp.push(root);
  put(root, 'settings', cfg);
  put(root, 'setup-state', state);
  return root;
}
test('a requested local recap can offer Cloud Sync immediately after a completed local choice', () => {
  const x = dir();
  expect(cloudView(x, now - 3 * day, {})).toBe('offer');
  expect(cloudView(x, now - 1, {})).toBe('offer');
  expect(cloudView(x, now, {})).toBe('offer');
  expect(cloudView(x, now, { CLAUDE_MEM_PRO_PLAN: 'trial' })).toBe('connect');
  expect(cloudView(x, now - 3 * day - 1, {})).toBe('options');
  for (const state of [
    { status: 'pending' },
    { status: 'complete' },
    { ...complete, choice: { ...local, chosenAt: 'bad' } },
    { ...complete, installer: { stage: 'failed' } },
    { ...complete, choice: { ...local, cloudSyncOffer: 'cloud_sync_annual' } },
  ]) {
    expect(cloudView(dir({}, state), now, {})).toBe('options');
  }
  // A checkout or On The Go choice doesn't prove enrollment, even if the installer is incomplete.
  expect(cloudView(dir({}, { ...complete, checkout: { state: 'waiting' } }), now, {})).toBe('connect');
  expect(cloudView(dir({}, { status: 'pending', choice: { branch: 'go' } }), now, {})).toBe('connect');
});
test('missing setup gets a neutral choice, unreadable configuration gets no offer', () => {
  const x = dir();
  for (const f of ['settings', 'setup-state']) {
    put(x, 'settings', {});
    put(x, 'setup-state', complete);
    const file = join(x, f + '.json');
    writeFileSync(file, '{bad');
    expect(cloudView(x, now, {})).toBe('none');
    unlinkSync(file);
    expect(cloudView(x, now, {})).toBe('options');
    if (process.platform !== 'win32') {
      symlinkSync(join(x, 'unrelated'), file);
      expect(cloudView(x, now, {})).toBe('none');
      unlinkSync(file);
    }
  }
  expect(cloudView(dir({ env: 'invalid' }), now, {})).toBe('none');
  expect(cloudView(x, now, connected)).toBe('check');
});
test('a local writer ID is not a cloud registration', () => {
  const id = { CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: 'LOCAL-ONLY' };
  const root = dir(id);
  expect(cloudView(root, now, {})).toBe('offer');
  expect(cloudView(dir({ env: id }), now, {})).toBe('offer');
  expect(cloudView(dir(), now, id)).toBe('offer');
  unlinkSync(join(root, 'setup-state.json'));
  expect(cloudView(root, now, {})).toBe('options');
});
test('existing accounts, partial configuration, TeamBrain and hosted plans get help, never a trial pitch', () => {
  for (const cfg of [
    { CLAUDE_MEM_PRO_PLAN: 'pro' },
    { CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'token' },
    { CLAUDE_MEM_TEAMBRAIN_TEAM_ID: 'team' },
    { CLAUDE_MEM_PRO_TRIAL_STATE: 'active' },
    { CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1' },
  ]) {
    expect(cloudView(dir(cfg), now, {})).toBe('connect');
    expect(cloudView(dir({ env: cfg }), now, {})).toBe('connect');
  }
  expect(cloudView(dir({}, { ...complete, choice: { ...local, branch: 'go' } }), now, {})).toBe('connect');
  expect(cloudView(dir(connected), now, {})).toBe('check');
  expect(cloudView(dir({ env: connected }), now, {})).toBe('check');
  expect(cloudView(dir(connected), now, { CLAUDE_MEM_CLOUD_SYNC_TOKEN: '' })).toBe('connect');
  expect(cloudView(dir({ env: { CLAUDE_MEM_PROVIDER: 'claude' }, ...connected }), now, {})).toBe('connect');
});
test('private recap actions use plain links for the requested task from either entry point', () => {
  const source = readFileSync(new URL('../../plugin/skills/2026/assets/cloud.js', import.meta.url), 'utf8');
  const journey = runInNewContext(source + '\ncloudJourney', { JOURNEYS });
  for (const panel of [false, true]) {
    const trial = panel ? 'https://cmem.ai/2026/sync/popup' : 'https://cmem.ai/2026/sync';
    const accounts = 'https://cmem.ai/account';
    for (const [view, href] of [
      ['offer', trial],
      ['options', trial],
      ['connect', 'https://cmem.ai/connect'],
      ['check', accounts],
      ['synced', accounts],
    ]) {
      const tools = [{ name: 'Codex' }, { name: 'Claude Code' }];
      const html = journey(view, false, tools, panel);
      expect([...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([href]);
      expect(html).toContain('rel="noopener noreferrer" referrerpolicy="no-referrer"');
      expect(journey(view, true, tools, panel)).not.toContain('href=');
    }
    expect(journey('none', false, [], panel)).toBe('');
  }
});
function tables(db) {
  db.exec(`ALTER TABLE observations ADD COLUMN synced_at INTEGER;
   ALTER TABLE observations ADD COLUMN sync_rev TEXT;
   CREATE TABLE sync_launch_exclusions(kind TEXT,origin_local_id TEXT,through_rev TEXT);
   CREATE TABLE session_summaries(id INTEGER,origin_device_id TEXT,synced_at INTEGER,sync_rev TEXT)`);
}
test('prompt upload, unknown schema, replicated memory, quarantine and pre-launch stamps are insufficient', () => {
  const x = dir(),
    db = schema(x);
  try {
    writer(db)();
    db.exec('ALTER TABLE user_prompts ADD COLUMN synced_at INTEGER; UPDATE user_prompts SET synced_at=99');
    expect(hasOwnReceipt(db)).toBe(false);
    tables(db);
    db.exec("UPDATE observations SET synced_at=-1,sync_rev='1'");
    expect(hasOwnReceipt(db)).toBe(false);
    db.exec("UPDATE observations SET origin_device_id='other', synced_at=80");
    expect(hasOwnReceipt(db)).toBe(false);
    db.exec(
      "UPDATE observations SET origin_device_id=NULL; INSERT INTO sync_launch_exclusions VALUES('observation','1','99')",
    );
    expect(hasOwnReceipt(db)).toBe(false);
    db.exec("UPDATE observations SET sync_rev='99'");
    expect(hasOwnReceipt(db)).toBe(false);
    db.exec("UPDATE observations SET sync_rev='100'");
    expect(hasOwnReceipt(db)).toBe(true);
    for (const bad of ['', '0', '-1', 'n/a', 'one million', '0002', '9x']) {
      db.query('UPDATE observations SET sync_rev=?').run(bad);
      expect(hasOwnReceipt(db)).toBe(false);
    }
    db.exec("UPDATE observations SET sync_rev='100',synced_at='unknown'");
    expect(hasOwnReceipt(db)).toBe(false);
    db.exec('UPDATE observations SET synced_at=83;DROP TABLE sync_launch_exclusions');
    expect(hasOwnReceipt(db)).toBe(false);
  } finally {
    db.close();
  }
});
test('a locally written summary acknowledged by the hub is sufficient evidence', () => {
  const x = dir(),
    db = schema(x);
  writer(db)();
  tables(db);
  db.exec("INSERT INTO session_summaries VALUES(44,NULL,777,'2')");
  db.close();
  expect(readYear(pathOf(x), now, { cloud: 'check' }).cloud).toBe('synced');
});
test('temporary folders alone cannot trigger a trial offer on the empty recap', () => {
  const x = dir(),
    db = schema(x);
  writer(db)({ cwd: '/tmp/only' });
  db.close();
  const recap = readYear(pathOf(x), now, { cloud: 'offer' });
  expect(recap.views.all.total).toBe(1);
  expect(recap.views.standard.total).toBe(0);
  expect(recap.cloud).toBe('none');
});
test('no qualifying records means no marketing or setup, no asserted receipt without evidence', () => {
  const x = dir(),
    db = schema(x);
  db.close();
  expect(readYear(pathOf(x), now, { cloud: 'offer' }).cloud).toBe('none');
  const y = dir(),
    d = schema(y);
  writer(d)();
  d.close();
  expect(readYear(pathOf(y), now, { cloud: 'synced' }).cloud).toBe('check');
  expect(readYear(pathOf(y), now, { cloud: 'bad input' }).cloud).toBe('none');
});
test('actual launcher goes from local to connected to verified using only a synthetic profile', () => {
  const x = dir(),
    db = schema(x);
  writer(db)({ time: +new Date(2026, 0, 5) });
  tables(db);
  const env = { PATH: process.env.PATH, HOME: x, CLAUDE_MEM_DATA_DIR: x, CMEM_REVIEW_NO_OPEN: '1' };
  const run = () => {
    const result = spawnSync('node', [join(process.cwd(), 'plugin/skills/2026/scripts/open.cjs')], {
      env,
      cwd: x,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    const report = readFileSync(join(x, 'year-in-review', 'Claude-Mem-2026.html'), 'utf8');
    const payload = Buffer.from(report.match(/octet-stream">([^<]+)</)[1], 'base64').toString();
    expect(payload + report + result.stdout + result.stderr).not.toMatch(
      /NEVER-EXPORT|synthetic-hub|DO-NOT-EXPORT|CLAUDE_MEM_CLOUD_SYNC_TOKEN/,
    );
    return JSON.parse(payload);
  };
  try {
    const first = run();
    expect(first.cloud).toBe('offer');
    put(x, 'settings', { CLAUDE_MEM_PRO_TRIAL_STATE: 'link_sent', CLAUDE_MEM_PRO_TRIAL_EMAIL: 'NEVER-EXPORT-EMAIL' });
    expect(run().cloud).toBe('connect');
    put(x, 'settings', { ...connected, CLAUDE_MEM_TEAMBRAIN_TEAM_ID: 'NEVER-EXPORT-TEAM' });
    expect(run().cloud).toBe('check');
    db.exec("UPDATE observations SET synced_at=42,sync_rev='3'");
    const last = run();
    expect(last.cloud).toBe('synced');
    expect(last.views).toEqual(first.views);
    put(x, 'settings', {});
    const disconnected = run();
    expect(disconnected.cloud).toBe('connect');
    expect(disconnected.views).toEqual(first.views);
  } finally {
    db.close();
  }
});
