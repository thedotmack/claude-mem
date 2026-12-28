import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { hasWrappedCollision } from '../../src/cli/cloud-sync-panel.ts';
import { appendWrappedAnnouncement } from '../../src/cli/wrapped-announcement.ts';
import { isStarted, personalAiDir } from '../../src/services/personal-ai/folder.ts';
import { personalAiStarted } from '../../plugin/skills/2026/scripts/profile.cjs';
import { fill } from '../year-review-2026/fixture.mjs';
import { day, now, page, post, profile, putBack } from './fixture.ts';

afterEach(putBack);

type App = ReturnType<typeof profile>;
async function hook(app: App, platform = 'claude-code', event = 'context', extra = {}) {
  const result: any = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Only context' } };
  await appendWrappedAnnouncement({ sessionId: 'test', cwd: app.home, platform, sessionSource: 'startup', ...extra } as any, event, result, app.scripts);
  expect(result.hookSpecificOutput.additionalContext).toBe('Only context');
  return result.systemMessage ?? '';
}
const events = (app: any, root: string) => app.ledger(root, (db: any) => db.query('SELECT kind, at FROM events ORDER BY at').all());
const lease = (app: any, root: string) => app.ledger(root, (db: any) => {
  db.exec('CREATE TABLE IF NOT EXISTS pending(id INTEGER PRIMARY KEY, token TEXT, stamp INTEGER)');
  return db.query('SELECT token FROM pending WHERE id=1').get()?.token;
});
const shown = (_heading: string, _line: string, confirm: (choice: string) => boolean) => confirm('shown') ? 'visible' : 'rejected';
const counts = async () => ({ total: 42, active: 3 });

test('says what it is, how to open it and how to hide it, for each host', async () => {
  const line = async (platform: string) => hook(profile(), platform);
  expect(await line('claude-code')).toBe('✳ Your AI can know you now.\nYour stories, your people, what you like. Private, on your computer.\n' +
    'Open your Personal AI → /me · Watch → https://cmem.ai/me\nHide this for good → npx claude-mem@latest me hide');
  expect(await line('codex')).toContain('Open your Personal AI → $claude-mem:me · Watch');
  const { mine } = profile();
  for (const kind of ['welcome', 'compact', 'discovery', 'final']) for (const command of ['/me', '$claude-mem:me']) for (const fallback of [false, true]) {
    const text = mine.message(kind, undefined, command, fallback, page);
    expect(text).toContain(command);
    expect(text).toContain('npx claude-mem@latest me hide');
    expect(text.toLowerCase()).toContain('private');
    expect(text).not.toMatch(/—|Wrapped|2026|https:\S*[?&]/);
    for (const part of text.split('\n')) expect(('↳ Hook · ' + part).length).toBeLessThan(80);
    expect(Buffer.byteLength(JSON.stringify(text))).toBeLessThan(512);
  }
});

test('it has the spot while it is on, even after it was dismissed, and Wrapped keeps its recap', async () => {
  const app = profile();
  fill(app.root, 12);
  expect(await hook(app)).toContain('/me');
  setSystemTime(now + day);
  app.mine.stop(app.root);
  expect(await hook(app)).toBe('');
  expect(await app.app.deliver(app.root, false, shown, counts)).toBe('suppressed');
  expect(events(app.app, app.root)).toEqual([]);
  // The menu and the recap read the X post from here.
  expect(app.app.campaign()).toBe(post);
});

test('a blank launch file, or dates that are over, leave Wrapped as it was', async () => {
  for (const over of [false, true]) {
    const app = profile({ pageUrl: over ? page : '' });
    fill(app.root, 12);
    // The two campaigns overlap to the end of Wrapped's, so shorten this one.
    if (over) app.mine.spec.end = now;
    expect(app.mine.address()).toBe('');
    expect(await app.app.deliver(app.root, false, (_h: string, line: string) => line)).toBe('suppressed');
    delete process.env.CLAUDE_MEM_WRAPPED_PANEL;
    expect(await app.app.deliver(app.root, false, (_h: string, line: string) => line)).toBe('12 memories · 12 days');
    process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
    const text = await hook(app);
    expect(text).toContain('Your 2026 CMEM Wrapped is ready.');
    expect(text).not.toContain('/me ');
    expect(events(app.mine, app.root)).toEqual([]);
  }
  const { mine } = profile();
  setSystemTime(mine.end);
  expect(mine.inviting()).toBe('');
  setSystemTime(mine.end - 1);
  expect(mine.inviting()).toBe(page);
  expect((mine.end - mine.spec.start) / (7 * day)).toBeCloseTo(6, 0);
});

test('only the one campaign page is accepted', () => {
  for (const pageUrl of ['', page + '/', page + '?from=panel', page + '#x', page + '\n', ' ' + page, 'http://cmem.ai/me', 'https://cmem.ai/me2',
    'https://cmem.ai.example.com/me', 'https://user@cmem.ai/me', 'javascript:alert(1)', post, null, 1, [page]]) {
    const { app, mine } = profile({ pageUrl });
    expect(mine.address()).toBe('');
    expect(app.inviting()).toBe(post);
  }
});

test('each invitation keeps its own record', async () => {
  const app = profile();
  fill(app.root, 12);
  app.app.stop(app.root, now - day);
  expect(await hook(app)).toContain('/me');
  const before = events(app.app, app.root);
  expect(before).toEqual([{ kind: 'stop', at: now - day }]);
  expect(app.mine.stop(app.root)).toBe(true);
  expect(app.mine.stop(app.root)).toBe(false);
  expect(events(app.app, app.root)).toEqual(before);
  // And the other way round.
  const other = profile();
  other.mine.stop(other.root);
  expect(events(other.app, other.root)).toEqual([]);
});

test('four at most, a day apart, across both hosts, and none after a dismissal', async () => {
  const app = profile();
  const at = async (days: number, platform = 'claude-code', compact = false) => {
    setSystemTime(now + days * day);
    return (await hook(app, platform, compact && platform === 'codex' ? 'post-compact' : 'context', compact ? { sessionSource: 'compact' } : {})).split('\n')[0];
  };
  expect(await at(0)).toBe('✳ Your AI can know you now.');
  expect(await at(0, 'codex')).toBe('');
  expect(await at(0.99, 'codex', true)).toBe('');
  expect(await at(1)).toBe('');
  expect(await at(1, 'codex', true)).toBe('A private memory of you, on your computer. Open → $claude-mem:me');
  expect(await at(2)).toBe('✳ Want your AI to know you?');
  expect(await at(3, 'claude-code', true)).toBe('');
  expect(await at(6)).toBe('✳ One last invitation.');
  for (const later of [7, 8, 20]) expect(await at(later, 'codex', true)).toBe('');
  expect(events(app.mine, app.root)).toHaveLength(4);
  const dismissed = profile();
  expect(await hook(dismissed)).not.toBe('');
  dismissed.mine.stop(dismissed.root);
  for (const later of [1, 2, 6]) { setSystemTime(now + later * day); expect(await hook(dismissed)).toBe(''); }
});

test('the same sessions and switches stay quiet', async () => {
  const app = profile();
  for (const key of ['CI', 'SSH_TTY', 'SSH_CONNECTION']) {
    process.env[key] = '1';
    expect(await hook(app)).toBe('');
    delete process.env[key];
  }
  process.env.CLAUDE_MEM_ANNOUNCEMENTS = 'off';
  expect(await hook(app)).toBe('');
  delete process.env.CLAUDE_MEM_ANNOUNCEMENTS;
  writeFileSync(join(app.root, 'settings.json'), JSON.stringify({ CLAUDE_MEM_ANNOUNCEMENTS: 'off' }));
  expect(await hook(app)).toBe('');
  writeFileSync(join(app.root, 'settings.json'), '{}');
  expect(await hook(app, 'claude-code', 'context', { agentId: 'child' })).toBe('');
  expect(await hook(app, 'codex', 'context', { sessionSource: 'resume' })).toBe('');
  expect(await hook(app, 'cursor')).toBe('');
  // The panel switch silences the panel and keeps the text.
  expect(await app.mine.deliver(app.root, false, shown)).toBe('suppressed');
  expect(events(app.mine, app.root)).toEqual([]);
  expect(await hook(app)).toContain('/me');
});

test('someone who has started theirs is not invited, wherever it is', async () => {
  for (const [setting, folder] of [['', 'personal-ai'], ['~/mine', 'mine'], ['deep/mine', 'deep/mine']]) for (const where of ['env', 'file']) {
    const app = profile();
    if (setting && where === 'env') process.env.CLAUDE_MEM_PERSONAL_AI_DIR = setting;
    if (setting && where === 'file') writeFileSync(join(app.root, 'settings.json'), JSON.stringify({ CLAUDE_MEM_PERSONAL_AI_DIR: setting }));
    const dir = join(app.home, folder);
    mkdirSync(dir, { recursive: true });
    // An empty folder is not a started one.
    expect(personalAiStarted(process.env, app.home)).toBe(false);
    writeFileSync(join(dir, 'me.md'), '# Me\n');
    expect(personalAiStarted(process.env, app.home)).toBe(true);
    // The same answer as the page and the command.
    expect(personalAiDir({ CLAUDE_MEM_PERSONAL_AI_DIR: setting }, app.home)).toBe(dir);
    expect(isStarted(dir)).toBe(true);
    // Bun keeps the home folder it started with, so name this one in full.
    process.env.CLAUDE_MEM_PERSONAL_AI_DIR = dir;
    expect(await hook(app)).toBe('');
    delete process.env.CLAUDE_MEM_WRAPPED_PANEL;
    expect(await app.mine.deliver(app.root, false, shown)).toBe('suppressed');
    // It still has the spot.
    expect(app.app.inviting()).toBe('');
  }
});

test('two sessions cannot both show it', async () => {
  const app = profile({ panel: '' });
  let end!: () => void;
  const open = new Promise<void>(resolve => { end = resolve; });
  const first = app.mine.deliver(app.root, false, async (_h: string, _l: string, confirm: (choice: string) => boolean) => {
    await open;
    return confirm('shown') ? 'visible' : 'rejected';
  });
  expect(await app.mine.deliver(app.root, true, shown)).toBe('in_flight');
  end();
  expect(await first).toBe('visible');
  expect(await app.mine.deliver(app.root, true, shown)).toBe('suppressed');
  const text = profile();
  const both = await Promise.all([hook(text), hook(text, 'codex')]);
  expect(both.filter(Boolean)).toHaveLength(1);
});

test('an older Wrapped panel that is still open closes first, and no new one can start', async () => {
  // Blank, the packaged Wrapped code is the older version: it knows only its own ledger.
  const old = profile({ pageUrl: '', panel: '' });
  cpSync(join(old.home, 'skills'), join(old.home, 'next'), { recursive: true });
  writeFileSync(join(old.home, 'next/me/launch.json'), JSON.stringify({ pageUrl: page }));
  const app = { mine: require(join(old.home, 'next/2026/scripts/announcement.cjs')).personalAi };
  const onScreen = new Set<string>();
  let most = 0;
  const panel = (name: string) => async (_h: string, _l: string, confirm: (choice: string) => boolean, renew: () => boolean) => {
    onScreen.add(name);
    most = Math.max(most, onScreen.size);
    expect(confirm('shown')).toBe(true);
    // The helper looks every two seconds.
    for (const until = performance.now() + 9000; performance.now() < until;) {
      await Bun.sleep(name === 'old' ? 2000 : 100);
      if (!renew()) break;
      if (name === 'new' && stop) break;
    }
    onScreen.delete(name);
    return 'visible';
  };
  let stop = false;
  setSystemTime();
  old.app.spec.start = app.mine.spec.start = 0;
  old.app.spec.end = app.mine.spec.end = Infinity;
  const first = old.app.deliver(old.root, false, panel('old'), counts);
  await Bun.sleep(100);
  const wrapped = events(old.app, old.root);
  expect(wrapped).toHaveLength(1);
  const second = app.mine.deliver(old.root, false, panel('new'));
  expect(await first).toBe('visible');
  await Bun.sleep(900);
  expect([...onScreen]).toEqual(['new']);
  // An older session finds the spot taken, and so does the Cloud Sync panel.
  expect(await old.app.deliver(old.root, true, shown, counts)).not.toBe('visible');
  expect(lease(old.app, old.root)).toBe(lease(app.mine, old.root));
  expect(hasWrappedCollision(old.root)).toBe(true);
  // One that got in while the computer slept loses it again.
  old.app.ledger(old.root, (db: any) => db.run("UPDATE pending SET token='older' WHERE id=1"));
  await Bun.sleep(300);
  expect(lease(old.app, old.root)).toBe(lease(app.mine, old.root));
  stop = true;
  expect(await second).toBe('visible');
  expect(most).toBe(1);
  expect(lease(old.app, old.root)).toBeUndefined();
  expect(events(old.app, old.root)).toEqual(wrapped);
}, 15000);

test('the text line also takes the spot from an older panel, and leaves its record alone', async () => {
  const app = profile();
  app.app.ledger(app.root, (db: any) => {
    db.exec('CREATE TABLE pending(id INTEGER PRIMARY KEY, token TEXT, stamp INTEGER)');
    db.run("INSERT INTO pending VALUES (1,'older',?)", now);
    db.run("INSERT INTO events VALUES ('welcome',?)", now - 1000);
  });
  expect(await hook(app)).toContain('/me');
  expect(lease(app.app, app.root)).toBeUndefined();
  expect(events(app.app, app.root)).toEqual([{ kind: 'welcome', at: now - 1000 }]);
  // The Cloud Sync panel leaves a day after either invitation.
  const fresh = profile();
  expect(hasWrappedCollision(fresh.root, now)).toBe(false);
  await hook(fresh);
  expect(hasWrappedCollision(fresh.root, now)).toBe(true);
  expect(hasWrappedCollision(fresh.root, now + day)).toBe(false);
});

test('it reads no history, and says nothing before Claude-Mem has a folder', async () => {
  const app = profile();
  expect(await hook(app)).toContain('/me');
  const none = profile();
  process.env.CLAUDE_MEM_DATA_DIR = join(none.home, 'missing');
  expect(await hook(none)).toBe('');
});

test('the packaged command hides it for good, and only it', () => {
  const app = profile();
  const child = spawnSync(process.execPath, ['--no-env-file', join(app.scripts, 'hide-personal-ai.mjs')], { env: process.env });
  expect(child.status).toBe(0);
  expect(events(app.mine, app.root).map((e: any) => e.kind)).toEqual(['stop']);
  expect(events(app.app, app.root)).toEqual([]);
});
