import { afterEach, expect, test, setSystemTime } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { appendWrappedAnnouncement } from '../../src/cli/wrapped-announcement.ts';
import { codexAdapter } from '../../src/cli/adapters/codex.ts';
import { claudeCodeAdapter } from '../../src/cli/adapters/claude-code.ts';
import { fill } from './fixture.mjs';
import campaign from '../../plugin/skills/2026/scripts/announcement.cjs';

const base = join(import.meta.dir, '../../plugin/skills/2026');
const post = 'https://x.com/Claude_Memory/status/123456789';
const day = 86400000;
const now = Date.parse('2026-12-21T17:00:00Z');
const roots: string[] = [];
const saved = { ...process.env };
function profile() {
  const root = mkdtempSync(join(tmpdir(), 'wrapped-test-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
  setSystemTime();
});
test('only a canonical launch post enables invitations', () => {
  expect(campaign.destination(post)).toBe(post);
  for (const raw of ['', post + '?x=1', post + '/other', post + '\n', post.replace('Claude_Memory', 'other'),
    'javascript:alert(1)', 'https://x.com/Claude_Memory', null]) expect(campaign.destination(raw)).toBe('');
});
test('one profile shares the cooldown and skips missed slots', () => {
  const root = profile();
  const claim = (d: number, compact = false) => campaign.claim(root, compact, now + d * day);
  expect(campaign.claim(profile(), true, now)).toBe('welcome');
  expect(claim(0)).toBe('welcome');
  expect(claim(0.99, true)).toBe('');
  expect(claim(1, true)).toBe('compact');
  expect(claim(2)).toBe('discovery');
  expect(claim(3, true)).toBe('');
  expect(claim(6)).toBe('final');
  expect(claim(7)).toBe('');
  const other = profile();
  expect(campaign.claim(other, false, now)).toBe('welcome');
  expect(campaign.claim(other, true, now + 7 * day)).toBe('final');
  expect(campaign.claim(other, true, now + 8 * day)).toBe('');
  expect(campaign.claim(profile(), false, campaign.end)).toBe('');
});
test.skipIf(process.platform !== 'darwin')('legacy text invitations already issued retain their shared cooldown', () => {
  const root = profile();
  const scripts = join(root, 'skill', 'scripts');
  cpSync(base, join(root, 'skill'), { recursive: true });
  writeFileSync(join(scripts, 'launch.json'), JSON.stringify({ postUrl: post }));
  const stub = join(root, 'background-host.mjs');
  writeFileSync(stub, 'Date.now = () => ' + now);
  // Run the detached helper with an offscreen AppKit result, even in a foreground session.
  writeFileSync(join(scripts, 'desktop-panel.js'), "function run() { return 'skip'; }");
  for (const [i, kind] of ['welcome', 'compact', 'discovery', 'final'].entries()) {
    const at = now + [0, 1, 2, 6][i] * day;
    const compact = kind === 'compact';
    expect(campaign.claim(root, compact, at)).toBe(kind);
    const child = spawnSync(process.execPath, ['--no-env-file', '--preload', stub, join(scripts, 'announcement-panel.mjs'),
      'com.openai.codex', '$claude-mem:2026', 'Wrapped', '12 memories', compact ? 'compact' : '', kind, String(at)], {
      env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, CLAUDE_MEM_DATA_DIR: root }, encoding: 'utf8',
    });
    expect(child.status).toBe(0);
    expect(child.stderr.trim()).toBe('');
    expect(campaign.claim(root, compact, at + 1)).toBe('');
  }
  expect(campaign.claim(root, false, now + 7 * day)).toBe('');
});

test('reminders change with the campaign stage and keep real local counts', () => {
  const stats = { total: 1, active: 1 };
  for (const command of ['/2026', '$claude-mem:2026']) {
    const line = (kind: string) => campaign.message(kind, stats, command);
    expect(line('welcome')).toContain('Your 2026 CMEM Wrapped is ready.');
    expect(line('compact')).toContain('Remember day one? · 1 memory');
    expect(line('discovery')).toContain('You built more than you think.');
    expect(line('final')).toContain('One last trip down memory lane?');
    expect(line('final')).toContain('1 memory · 1 day of building');
    expect(line('final')).toContain(command);
  }
});

test('compact fallback fits an 80-column Codex hook line', () => {
  const line = campaign.message('compact', { total: 123456, active: 123 }, '$claude-mem:2026');
  expect(line).toBe('❄ Wrapped · Remember day one? · 123,456 memories → $claude-mem:2026');
  expect(('↳ Hook · ' + line).length).toBeLessThan(80);
});

test('text offered after a failed launch includes the host command and a way to hide it', () => {
  for (const command of ['/2026', '$claude-mem:2026']) {
    for (const kind of ['welcome', 'compact']) {
      const line = campaign.message(kind, { total: 123456, active: 123 }, command, true);
      expect(line).toContain(command);
      expect(line).toContain('npx claude-mem@latest 2026 --menu');
      expect(line.toLowerCase()).toContain('hide');
      if (kind === 'compact') expect(('↳ Hook · ' + line).length).toBeLessThan(80);
    }
  }
});

test('completion and dismissal are durable and idempotent', () => {
  const root = profile();
  expect(campaign.stop(root, now)).toBe(true);
  expect(campaign.stop(root, now)).toBe(false);
  expect(campaign.claim(root, false, now + day)).toBe('');
});
test('real local counts, user-only output, shared Claude/Codex suppression and compact', async () => {
  const root = profile();
  const scripts = join(root, 'skill/scripts');
  cpSync(base, join(root, 'skill'), { recursive: true });
  fill(root, 12);
  process.env.CLAUDE_MEM_DATA_DIR = root;
  process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
  // bun test defaults to UTC without exporting it to detached Bun processes.
  process.env.TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
  for (const key of ['CI','SSH_CONNECTION','SSH_TTY','CLAUDE_MEM_ANNOUNCEMENTS','CLAUDE_MEM_INTERNAL']) delete process.env[key];
  setSystemTime(now);
  const hook = async (platform: string, event = 'context', extra = {}) => {
    const result = { systemMessage: 'Original', hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Only context' } };
    await appendWrappedAnnouncement({ sessionId: 'test', cwd: root, platform, sessionSource: 'startup', ...extra }, event, result, scripts);
    expect(result.hookSpecificOutput.additionalContext).toBe('Only context');
    return result;
  };
  const config = join(scripts, 'launch.json');
  writeFileSync(config, '{"postUrl":""}');
  expect((await hook('codex')).systemMessage).toBe('Original');
  writeFileSync(config, JSON.stringify({ postUrl: post }));
  expect((await hook('claude-code','context',{ agentId:'child' })).systemMessage).toBe('Original');
  expect((await hook('codex','context',{ sessionSource:'resume' })).systemMessage).toBe('Original');
  process.env.SSH_TTY = '/dev/test';
  expect((await hook('codex')).systemMessage).toBe('Original');
  delete process.env.SSH_TTY;
  writeFileSync(join(root, 'settings.json'), JSON.stringify({ env: { CLAUDE_MEM_ANNOUNCEMENTS: 'off' } }));
  expect((await hook('codex')).systemMessage).toBe('Original');
  writeFileSync(join(root, 'settings.json'), '{}');
  // A cold text hook can legitimately invite on proof alone. Warm the real
  // counts with a presenter that never displays or consumes the invitation.
  delete process.env.CLAUDE_MEM_WRAPPED_PANEL;
  const app = require(join(scripts, 'announcement.cjs'));
  expect(await app.deliver(root, false, (_title: string, line: string) => line)).toBe('12 memories · 12 days');
  process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
  const first = await hook('claude-code');
  expect(claudeCodeAdapter.formatOutput(first)).toEqual({
    systemMessage: 'Original\n\n✳ Your 2026 CMEM Wrapped is ready.\n12 memories · 12 days of building\n' +
      'View recap → /2026 · Options → npx claude-mem@latest 2026 --menu',
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Only context' },
  });
  expect(first.systemMessage).not.toContain('SENTINEL');
  expect((await hook('codex')).systemMessage).toBe('Original');
  setSystemTime(now + day);
  expect(codexAdapter.formatOutput(await hook('codex','post-compact')).systemMessage).toContain('$claude-mem:2026');
});
test('renderer adds the CTA to one nonempty recap only and dismissal leaves review accessible', () => {
  const root = profile();
  const skill = join(root, 'skill');
  cpSync(base, skill, { recursive: true });
  fill(root, 12);
  writeFileSync(join(skill,'scripts/launch.json'), JSON.stringify({ postUrl: post }));
  const clock = join(root, 'clock.mjs');
  writeFileSync(clock, 'Date.now = () => ' + now);
  const run = (...args: string[]) => {
    const child = spawnSync(process.execPath, ['--no-env-file','--preload',clock,join(skill,'scripts/review.mjs'), ...args], {
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: root, SSH_TTY:'', SSH_CONNECTION:'', CI:'', CLAUDE_MEM_ANNOUNCEMENTS:'', CMEM_REVIEW_NO_OPEN:'' },
      encoding:'utf8',
    });
    expect(child.status).toBe(0);
    return JSON.parse(child.stdout);
  };
  function model(uri: string) {
    const html = readFileSync(new URL(uri), 'utf8');
    const encoded = html.match(/<script id="data" type="application\/octet-stream">([^<]+)</)?.[1];
    if (!encoded) throw new Error('Missing review model');
    return JSON.parse(Buffer.from(encoded, 'base64').toString());
  }
  const first = run('--from-panel');
  expect(model(first.uri).fromPanel).toBe(true);
  expect(first.empty).toBe(false);
  expect(first.post).toBe(post);
  const direct = run();
  expect(direct.post).toBe('');
  expect(model(direct.uri).fromPanel).toBeUndefined();
  expect(model(run('--from-panel').uri).fromPanel).toBeUndefined();
  expect(run('--dismiss').dismissed).toBe(true);
  expect(run().empty).toBe(false);
});

test('one layout per profile, independent of agent, visibility and the reminder budget', () => {
  for (const bucket of [0, 1]) {
    const root = profile();
    const layout = bucket ? 'single' : 'dual';
    expect(campaign.layoutFor(root, () => bucket)).toBe(layout);
    expect(campaign.layoutFor(root, () => 1 - bucket)).toBe(layout);
    expect(campaign.claim(root, false, now)).toBe('welcome');
    expect(campaign.layoutFor(root)).toBe(layout);
    expect(campaign.claim(root, true, now + 5)).toBe('');
  }
});

for (const mode of ['', 'compact']) {
  test.skipIf(process.platform !== 'darwin' || !!process.env.CI)(`AppKit ${mode || 'startup'} shows the X key hint only after focus in the single layout`, () => {
    const child = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', join(base, 'scripts/desktop-panel.js'),
      'test', '/2026', 'Test', 'Test', mode, 'layout', join(base,'assets/winter-mark.json'), 'single'], { encoding:'utf8',timeout:5000 });
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual(['Reveal my 2026',true,false,'thread','open','dismiss']);
  });
  test.skipIf(process.platform !== 'darwin' || !!process.env.CI)(`AppKit ${mode || 'startup'} supports focus on click, all three shortcuts and click actions`, () => {
    for (const [tag, action] of [['1', 'open'], ['2', 'dismiss'], ['3', 'thread'], ['events', 'received'],
      ['keys', '["thread","open","dismiss","","open"]'], ['focus', '[true,true,true,false,true]']]) {
      const child = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', join(base, 'scripts/desktop-panel.js'),
        'test', '$claude-mem:2026', 'Test', 'Test', mode, tag, join(base, 'assets/winter-mark.json')], { encoding: 'utf8', timeout: 5000 });
      expect(child.status).toBe(0);
      expect(child.stdout.trim()).toBe(action);
    }
  });
}

test('Windows panel routes only known desktop and terminal entry points', () => {
  const win = (codex: boolean, env: Record<string, string>) => campaign.panelHost(codex, env, 'win32');
  expect(win(false, { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' })).toBe('Claude');
  expect(win(true, { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop' })).toBe('Codex');
  for (const codex of [false, true]) {
    expect(win(codex, { WT_SESSION: 'test' })).toBe('WindowsTerminal');
    expect(win(codex, { TERM_PROGRAM: 'WezTerm' })).toBe('wezterm-gui');
    expect(win(codex, { WT_SESSION: 'test', TERM_PROGRAM: 'vscode' })).toBe('');
    expect(win(codex, { WT_SESSION: 'test', TMUX: '1' })).toBe('');
    expect(win(codex, {})).toBe('');
  }
});

test.skipIf(process.platform !== 'win32')('Windows panel routes the renamed Codex app only with its package family', () => {
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA',
    '-File', join(import.meta.dir, 'windows-owner.ps1')], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe('owner checks passed');
}, 25000);

test.skipIf(process.platform !== 'win32')('Windows builds both WPF layouts and routes clicks and keys', () => {
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  for (const [layout, height, client, action, single] of [
    ['startup', 96, 'Codex', 'open', true], ['compact', 52, 'Claude', 'thread', true],
    ['startup', 96, 'Claude', 'thread'], ['startup', 96, 'Codex', 'open'], ['startup', 96, 'WindowsTerminal', 'dismiss'],
    ['compact', 52, 'Codex', 'thread'], ['compact', 52, 'WindowsTerminal', 'open'], ['compact', 52, 'Claude', 'dismiss'],
  ] as const) {
    const child = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-STA', '-File', join(import.meta.dir, 'wpf-live.ps1'),
      '-Client', client, '-Layout', layout, '-Action', action, ...(single ? ['-FocusRecap'] : [])], { encoding: 'utf8', timeout: 60000 });
    if (child.status !== 0) throw Error(`${client} ${layout} ${action}: ${child.error || child.status}\n${child.stdout}\n${child.stderr}`);
    expect(child.stderr.trim()).toBe('');
    expect(child.status).toBe(0);
    expect(child.stdout.trim().split(/\r?\n/).pop()).toBe(`ready ${height} ${action}`);
  }
}, 150000);

test('recognizes both desktop clients and local terminals without guessing unknown hosts', () => {
  const mac = (codex: boolean, env: Record<string, string>) => campaign.panelHost(codex, env, 'darwin');
  expect(mac(false, { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' })).toBe('com.anthropic.claudefordesktop');
  expect(mac(true, { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop' })).toBe('com.openai.codex');
  for (const codex of [false, true]) {
    expect(mac(codex, { TERM_PROGRAM: 'Apple_Terminal' })).toBe('com.apple.Terminal');
    expect(mac(codex, { TERM_PROGRAM: 'iTerm.app' })).toBe('com.googlecode.iterm2');
    expect(mac(codex, { TERM_PROGRAM: 'iTerm.app', TMUX: 'yes' })).toBe('');
    expect(mac(codex, { TERM_PROGRAM: 'unknown' })).toBe('');
  }
});

test('terminal menu keeps a single label per action and respects plain output', () => {
  const { prompt } = require('../../plugin/skills/2026/scripts/menu.cjs');
  const env = { COLORTERM: 'truecolor' };
  const color = prompt({ columns: 55 }, env);
  expect(color).toContain('\x1b[38;2;');
  const plain = prompt({ columns: 55 }, { ...env, NO_COLOR: '1' });
  expect(plain).not.toContain('\x1b');
  expect(prompt({ columns: 40 }, env)).toBe(plain);
  expect(prompt({ columns: 55 }, { ...env, TERM: 'dumb' })).toBe(plain);
  for (const s of [plain, color.replace(/\x1b\[[\d;]+m/g, '')]) {
    expect(s.match(/View recap/g)).toHaveLength(1);
    expect(s.match(/Open thread on X/g)).toHaveLength(1);
    expect(s.match(/Hide permanently/g)).toHaveLength(1);
    expect(s.split('\n').every(line => line.length < 55)).toBe(true);
  }
});

test('standalone terminal menu owns only its TTY, ignores paste and restores input', async () => {
  const { menu } = require('../../plugin/skills/2026/scripts/menu.cjs');
  const { PassThrough } = require('node:stream');
  expect(() => menu(new PassThrough(), new PassThrough())).toThrow('interactive terminal');
  for (const [keys, action] of [['\r', 'thread'], ['/2026\r', 'open'], ['\x1b', 'dismiss'],
    ['/202\r\x03', 'cancel'], ['\x1b[200~\r\x1b[201~\x03', 'cancel'], ['\x1b[A\x03', 'cancel']]) {
    const input = new PassThrough();
    input.isTTY = true;
    input.setRawMode = (raw: boolean) => { input.isRaw = raw; };
    const output = new PassThrough();
    output.isTTY = true;
    const result = menu(input, output);
    expect(input.isRaw).toBe(true);
    input.write(keys);
    expect(await result).toBe(action);
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount('keypress')).toBe(0);
  }
});

test('file and environment opt-outs work with flat, nested and redirected settings', () => {
  const { preferences } = require('../../plugin/skills/2026/scripts/profile.cjs');
  const home = profile(), data = profile();
  const dir = join(home, '.claude-mem');
  mkdirSync(dir);
  const file = join(dir, 'settings.json');
  writeFileSync(file, JSON.stringify({ CLAUDE_MEM_ANNOUNCEMENTS: 'off' }));
  expect(preferences({}, home).announcements).toBe(false);
  writeFileSync(file, '\uFEFF' + JSON.stringify({
    CLAUDE_MEM_ANNOUNCEMENTS: 'off', // stale root copy
    env: { CLAUDE_MEM_DATA_DIR: data, CLAUDE_MEM_WRAPPED_PANEL: 'off' },
  }));
  expect(preferences({}, home)).toEqual({ announcements: true, panel: false });
  expect(preferences({ CLAUDE_MEM_ANNOUNCEMENTS: 'off' }, home).announcements).toBe(false);
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ CLAUDE_MEM_ANNOUNCEMENTS: false }));
  expect(preferences({ CLAUDE_MEM_WRAPPED_PANEL: 'on' }, home)).toEqual({ announcements: false, panel: false });
  writeFileSync(file, '{}');
  expect(preferences({ CLAUDE_MEM_WRAPPED_PANEL: 'off' }, home)).toEqual({ announcements: true, panel: false });
  writeFileSync(file, '{');
  expect(preferences({}, home).announcements).toBe(false);
});

test('only successful interactive recaps end reminders even with no thread or disabled announcements', () => {
  for (const disabled of [true, false]) {
    const root = profile();
    const skill = join(root, 'skill');
    cpSync(base, skill, { recursive: true });
    fill(root, 12);
    writeFileSync(join(skill, 'scripts/launch.json'), JSON.stringify({ postUrl: disabled ? post : '' }));
    const run = (noOpen: boolean) => {
      const child = spawnSync(process.execPath, ['--no-env-file', join(skill, 'scripts/review.mjs')], {
        env: { ...process.env, CLAUDE_MEM_DATA_DIR: root, CMEM_REVIEW_NO_OPEN: noOpen ? '1' : '',
          CLAUDE_MEM_ANNOUNCEMENTS: disabled ? 'off' : '', CI: '', SSH_CONNECTION: '', SSH_TTY: '' },
        encoding: 'utf8',
      });
      expect(child.status).toBe(0);
      expect(JSON.parse(child.stdout)).toMatchObject({ empty: false, post: '' });
    };
    run(true);
    expect(campaign.claim(root, false, now)).toBe('welcome');
    run(false);
    expect(campaign.claim(root, true, now + day)).toBe('');
  }
});

test('Windows menu hands the HTTPS thread to FileProtocolHandler as one argument', () => {
  const root = profile();
  const skill = join(root, 'skill');
  cpSync(base, skill, { recursive: true });
  const exe = join(root, 'System32', 'rundll32.exe');
  mkdirSync(join(root, 'System32'));
  writeFileSync(exe, '', { mode: 0o700 });
  const scripts = join(skill, 'scripts');
  writeFileSync(join(scripts, 'launch.json'), JSON.stringify({ postUrl: post }));
  // Exercise the real menu path without starting a browser or requiring Windows.
  const mock = join(scripts, 'windows-test.cjs');
  writeFileSync(mock, `
    Object.defineProperty(process, 'platform', { value: 'win32' });
    Date.now = () => ${now};
    require('./menu.cjs').menu = async () => 'thread';
    const { spawnSync } = require('node:child_process');
    require('node:child_process').spawnSync = (cmd, args, opts) => {
      if (cmd === process.env.BUN && args[2] === '--dismiss') return spawnSync(cmd, args, opts);
      console.log(JSON.stringify([cmd, ...args]));
      return { status: 0 };
    };
    require('./open.cjs');
  `);
  const result = spawnSync('node', [mock, '--menu'], {
    env: { ...process.env, HOME: root, USERPROFILE: root, SystemRoot: root, CLAUDE_MEM_DATA_DIR: root, BUN: process.execPath,
      CLAUDE_MEM_ANNOUNCEMENTS: '', CMEM_REVIEW_NO_OPEN: '', CI: '', SSH_CONNECTION: '', SSH_TTY: '' },
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([exe, 'url.dll,FileProtocolHandler', post]);
  expect(campaign.claim(root, true, now + day)).toBe('');
});

function nativeProfile() {
  const root = profile();
  setSystemTime(now);
  process.env.CLAUDE_MEM_DATA_DIR = root;
  process.env.HOME = process.env.USERPROFILE = root;
  for (const key of ['CI','SSH_CONNECTION','SSH_TTY','CLAUDE_MEM_ANNOUNCEMENTS','CLAUDE_MEM_WRAPPED_PANEL'])
    delete process.env[key];
  return root;
}
const counts = async () => ({total: 42, active: 3});
const visible = (_heading: string, _summary: string, confirm: (choice: string) => boolean) =>
  confirm('shown') ? 'visible' : 'rejected';

test('a background window, unknown helper result or error cannot spend the welcome', async () => {
  const root = nativeProfile();
  expect(await campaign.deliver(root, false, () => 'not_visible', counts)).toBe('not_visible');
  expect(await campaign.deliver(root, false, (_h: string, _s: string, confirm: (s: string) => boolean) =>
    confirm('skip'), counts)).toBe(false);
  expect(await campaign.deliver(root, false, visible, async () => undefined)).toBe('stats_pending');
  expect(await campaign.deliver(root, false, visible, async () => ({total:0, active:0}))).toBe('empty');
  expect(await campaign.deliver(root, true, visible, counts)).toBe('visible');
  expect(await campaign.deliver(root, false, visible, counts)).toBe('suppressed');
  setSystemTime(now + day);
  expect(await campaign.deliver(root, true, visible, counts)).toBe('visible');
});

test('a slow scan finishes outside the hook and two hosts cannot both display', async () => {
  const root = nativeProfile();
  const cold = campaign.deliver(root, false, visible, async () => { await Bun.sleep(300); return counts(); });
  expect(await campaign.deliver(root, true, visible, counts)).toBe('in_flight');
  expect(await cold).toBe('visible');
  expect(await campaign.deliver(root, true, visible, counts)).toBe('suppressed');
});

test('a new lease can recover a crashed helper but an expired owner cannot commit', async () => {
  const root = nativeProfile();
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const old = campaign.deliver(root, false, visible, async () => { await wait; return counts(); });
  setSystemTime(now + 76000);
  expect(await campaign.deliver(root, true, visible, counts)).toBe('visible');
  resume();
  expect(await old).toBe('suppressed');
});

test('dismissal, completion and opt-out during a scan win over a pending popup', async () => {
  for (const action of ['stop','panel','announcements']) {
    const root = nativeProfile();
    expect(await campaign.deliver(root, false, visible, async () => {
      if (action === 'stop') campaign.stop(root);
      else process.env[action === 'panel' ? 'CLAUDE_MEM_WRAPPED_PANEL' : 'CLAUDE_MEM_ANNOUNCEMENTS'] = 'off';
      return counts();
    })).toBe('suppressed');
  }
});

test.skipIf(process.platform !== 'darwin')('real detached helper retries an unseen startup at compaction, once', async () => {
  const root = nativeProfile();
  const scripts = join(root, 'skill', 'scripts');
  cpSync(base, join(root, 'skill'), {recursive:true});
  fill(root, 12);
  const appkit = join(scripts, 'desktop-panel.js');
  const run = (choice: string, compact: boolean) => {
    writeFileSync(appkit, 'function run() { return ' + JSON.stringify(choice) + '; }');
    const child = spawnSync(process.execPath, ['--no-env-file', '-e',
      'Date.now=()=>'+now+'; const {showPanel}=await import('+JSON.stringify(join(scripts,'announcement-panel.mjs'))+'); console.log(await showPanel(["com.openai.codex","$claude-mem:2026","","",'+JSON.stringify(compact?'compact':'')+',"prepare"]));'],
      {env: { PATH:process.env.PATH,HOME:root,USERPROFILE:root,CLAUDE_MEM_DATA_DIR:root }, encoding:'utf8'});
    expect(child.stderr).toBe('');
    expect(child.status).toBe(0);
    return child.stdout.trim();
  };
  expect(run('skip', false)).toBe('not_visible');
  expect(run('shown', true)).toBe('visible');
  expect(run('shown', true)).toBe('suppressed');
});

test('an open panel retains its slot across app switches and reminder boundaries', async () => {
  const root = nativeProfile();
  expect(campaign.claim(root, false, now - 2 * day + 1000)).toBe('welcome');
  const outcome = await campaign.deliver(root, true, (_h:string, _s:string, confirm: (s:string)=>boolean, renew:()=>boolean) => {
    expect(confirm('shown')).toBe(true);
    setSystemTime(now + 90000);
    expect(renew()).toBe(true);
    expect(campaign.claim(root, false, now + 91000)).toBe('');
    return confirm('open');
  }, counts);
  expect(outcome).toBe(true);
  expect(campaign.claim(root, true, now + 93000)).toBe('');
});

test('choosing X ends both native and text reminders across clients, even after the cooldown', async () => {
  for (const compact of [false, true]) {
    const root = nativeProfile();
    const choice = await campaign.deliver(root, compact, (_h:string, _s:string, confirm:(s:string)=>boolean) => {
      expect(confirm('shown')).toBe(true);
      return confirm('thread');
    }, counts);
    expect(choice).toBe(true);
    setSystemTime(now + day);
    expect(await campaign.deliver(root, true, visible, counts)).toBe('suppressed');
    expect(campaign.claim(root, false, now + 2 * day)).toBe('');
    expect(campaign.claim(root, true, now + 6 * day)).toBe('');
  }
});

test.skipIf(process.platform !== 'darwin')('a legacy panel reports the X choice once and ends reminders', () => {
  const root = nativeProfile();
  const scripts = join(root, 'skill', 'scripts');
  cpSync(base, join(root, 'skill'), { recursive: true });
  writeFileSync(join(scripts, 'desktop-panel.js'), "function run() { return 'thread'; }");
  expect(campaign.claim(root, false, now)).toBe('welcome');
  const child = spawnSync(process.execPath, ['--no-env-file', '-e', `
    Date.now = () => ${now};
    const {showPanel} = await import(${JSON.stringify(join(scripts, 'announcement-panel.mjs'))});
    const seen = [];
    const result = await showPanel(['com.openai.codex','$claude-mem:2026','Title','Summary',''], c => seen.push(c));
    console.log(JSON.stringify([result,seen]));
  `], {
    env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, CLAUDE_MEM_DATA_DIR: root, CMEM_REVIEW_NO_OPEN: '1' },
    encoding:'utf8', timeout: 6000,
  });
  expect(child.status).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual(['visible', ['thread']]);
  expect(campaign.claim(root, true, now + day)).toBe('');
}, 8000);

test('a completed recap in another client retires the open invitation', async () => {
  const root = nativeProfile();
  await campaign.deliver(root, false, (_h:string, _s:string, confirm:(s:string)=>boolean, renew:()=>boolean) => {
    campaign.stop(root);
    expect(renew()).toBe(false);
    expect(confirm('thread')).toBe(false);
  }, counts);
  expect(campaign.claim(root, true, now + 7 * day)).toBe('');
});

test.skipIf(process.platform !== 'darwin')('a visible panel retired by another client has one closed outcome', async () => {
  const root = nativeProfile();
  const scripts = join(root, 'skill', 'scripts');
  cpSync(base, join(root, 'skill'), { recursive: true });
  fill(root, 12);
  writeFileSync(join(scripts, 'desktop-panel.js'), `ObjC.import('Foundation');
    function run() {
      $.NSFileHandle.fileHandleWithStandardOutput.writeData($('visible\\n').dataUsingEncoding($.NSUTF8StringEncoding));
      $.NSThread.sleepForTimeInterval(0.4);
      return 'thread';
    }`);
  const child = spawnSync(process.execPath, ['--no-env-file', '-e', `
    Date.now = () => ${now};
    const {showPanel} = await import(${JSON.stringify(join(scripts, 'announcement-panel.mjs'))});
    const campaign = require(${JSON.stringify(join(scripts, 'announcement.cjs'))});
    const seen = [];
    const result = await showPanel(['com.openai.codex','$claude-mem:2026','','','','prepare'], choice => {
      seen.push(choice);
      if (choice === 'visible') campaign.stop(process.env.CLAUDE_MEM_DATA_DIR);
      return false;
    });
    console.log(JSON.stringify([result,seen]));
  `], {
    env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, CLAUDE_MEM_DATA_DIR: root, CMEM_REVIEW_NO_OPEN: '1' },
    encoding:'utf8', timeout: 6000,
  });
  expect(child.status).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual(['visible', ['visible', 'shown']]);
}, 8000);
test.skipIf(process.platform !== 'darwin')('a panel cut off by a restart still uses its reminder', () => {
  const root = nativeProfile();
  const scripts = join(root, 'skill', 'scripts');
  cpSync(base, join(root, 'skill'), { recursive: true });
  fill(root, 12);
  writeFileSync(join(scripts, 'desktop-panel.js'), `ObjC.import('Foundation');
    function run() {
      $.NSFileHandle.fileHandleWithStandardOutput.writeData($('visible\\n').dataUsingEncoding($.NSUTF8StringEncoding));
      $.NSThread.sleepForTimeInterval(0.4);
      return 'shown';
    }`);
  const child = spawnSync(process.execPath, ['--no-env-file', '-e', `
    Date.now = () => ${now};
    const {showPanel} = await import(${JSON.stringify(join(scripts, 'announcement-panel.mjs'))});
    await showPanel(['com.openai.codex','$claude-mem:2026','','','','prepare'], () => process.exit(7));
  `], {
    env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, CLAUDE_MEM_DATA_DIR: root, CMEM_REVIEW_NO_OPEN: '1' },
    encoding:'utf8', timeout: 6000,
  });
  expect(child.status).toBe(7);
  // Past the abandoned lease, the welcome the user already saw must not return.
  expect(campaign.claim(root, false, now + 80000)).toBe('');
  expect(campaign.claim(root, false, now + 2 * day)).toBe('discovery');
}, 8000);

test.skipIf(process.platform !== 'darwin')('an open panel never works from the plugin folder an update has to delete', async () => {
  const root = nativeProfile();
  const scripts = join(root, 'skill', 'scripts');
  cpSync(base, join(root, 'skill'), { recursive: true });
  writeFileSync(join(scripts, 'launch.json'), JSON.stringify({ postUrl: post }));
  fill(root, 12);
  writeFileSync(join(scripts, 'desktop-panel.js'), `ObjC.import('Foundation');
    function run() {
      $.NSFileManager.defaultManager.currentDirectoryPath
        .writeToFileAtomicallyEncodingError(${JSON.stringify(join(root, 'native-folder'))}, true, $.NSUTF8StringEncoding, null);
      return 'skip';
    }`);
  const runner = join(root, 'runner.mjs');
  writeFileSync(runner, `import {writeFileSync} from 'node:fs';
    const folder = process.cwd();
    Date.now = () => ${now};
    const {showPanel} = await import(${JSON.stringify(join(scripts, 'announcement-panel.mjs'))});
    await showPanel(process.argv.slice(3));
    writeFileSync(${JSON.stringify(join(root, 'helper-folder'))}, folder);`);
  process.env.CLAUDE_CODE_ENTRYPOINT = 'claude-desktop';
  await require(join(scripts, 'announcement.cjs')).offer(root, false, false, runner, () => false);
  for (let i = 0; i < 100 && !existsSync(join(root, 'helper-folder')); i++) await Bun.sleep(50);
  const folder = realpathSync(root);
  expect(realpathSync(readFileSync(join(root, 'helper-folder'), 'utf8'))).toBe(folder);
  expect(realpathSync(readFileSync(join(root, 'native-folder'), 'utf8'))).toBe(folder);
}, 8000);

test('a warm native launch never spends a separate hook line, even after an unreported exit', async () => {
  const root = nativeProfile();
  // A throwaway skill whose panel helper never reports a display.
  cpSync(base, join(root, 'skill'), { recursive: true });
  const scripts = join(root, 'skill', 'scripts');
  writeFileSync(join(scripts, 'launch.json'), JSON.stringify({ postUrl: post }));
  writeFileSync(join(scripts, 'announcement-panel.mjs'), '');
  const { offer, ledger, statsKey } = require(join(scripts, 'announcement.cjs'));
  fill(root, 42);
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  process.env.TERM_PROGRAM = 'ghostty';
  delete process.env.TMUX;
  delete process.env.STY;
  try {
    const lines: string[] = [];
    for (const hour of [0, 1, 48, 144]) {
      setSystemTime(now + hour * 3600000);
      ledger(root, (db: any) => {
        db.exec('CREATE TABLE IF NOT EXISTS stats(id INTEGER PRIMARY KEY, stamp INTEGER, profile TEXT, total INTEGER, active INTEGER, style INTEGER)');
        db.run('INSERT OR REPLACE INTO stats VALUES (1,?,?,42,3,0)', Date.now(), statsKey(root));
      });
      const line = await offer(root, false, false);
      if (line) lines.push(hour + 'h ' + line);
    }
    expect(lines).toEqual([]);
    expect(ledger(root, (db: any) => db.query('SELECT * FROM events').all())).toEqual([]);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});

test('a click still counts when a reminder boundary passes while the panel is open', async () => {
  const root = nativeProfile();
  expect(campaign.claim(root, false, now - 2 * day + 1000)).toBe('welcome');
  // Compact is due now. Two seconds later the welcome is two days old.
  expect(await campaign.deliver(root, true, (_h: string, _s: string, confirm: (choice: string) => boolean) => {
    setSystemTime(now + 2000);
    return confirm('open');
  }, counts)).toBe(true);
});

test('a text invitation is counted as text in a desktop host, and a failed count is reported', async () => {
  for (const [broken, reason] of [[false, 'text_only'], [true, 'stats_failed']] as const) {
    const root = nativeProfile();
    cpSync(base, join(root, 'skill'), { recursive: true });
    const scripts = join(root, 'skill', 'scripts');
    writeFileSync(join(scripts, 'launch.json'), JSON.stringify({ postUrl: post }));
    const runner = join(root, 'runner.cjs');
    writeFileSync(runner, '');
    const { offer, ledger, statsKey } = require(join(scripts, 'announcement.cjs'));
    fill(root, 42);
    if (broken) writeFileSync(join(scripts, 'announcement-stats.mjs'), 'process.exit(1)');
    else {
      ledger(root, (db: any) => {
        db.exec('CREATE TABLE stats(id INTEGER PRIMARY KEY, stamp INTEGER, profile TEXT, total INTEGER, active INTEGER, style INTEGER)');
        db.run('INSERT INTO stats VALUES (1,?,?,42,3,0)', now, statsKey(root));
      });
    }
    process.env.CLAUDE_MEM_WRAPPED_PANEL = 'off';
    process.env.CLAUDE_CODE_ENTRYPOINT = 'claude-desktop';
    // The hook waits 180 ms for counts. A slower process start reads as pending, so try again.
    let buckets: string[] = [];
    for (let i = 0; i < 20 && !buckets.some(bucket => bucket.endsWith(reason)); i++) {
      setSystemTime(now + i * 61000);
      await offer(root, false, false, runner, () => true);
      buckets = ledger(root, (db: any) => db.query('SELECT bucket FROM diagnostics').all()).map((row: any) => row.bucket);
    }
    expect(buckets).toContain('/2026|startup||' + reason);
    expect(buckets.every(bucket => bucket.startsWith('/2026|startup||'))).toBe(true);
  }
});
