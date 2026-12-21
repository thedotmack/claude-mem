import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { waitForPanel } from '../../plugin/skills/2026/scripts/announcement-panel.mjs';
import failure from '../../plugin/skills/2026/scripts/panel-failures.json';

function helper(timeout?: number) {
  let frames = 0, kills = 0;
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    kill() { kills++; child.emit('close', null); },
  });
  const result = waitForPanel(() => child, () => true, () => { frames++; }, timeout);
  return { child, result, frames: () => frames, kills: () => kills };
}

test('a split UTF-8 BOM and CRLF frame disarm the watchdog until a final reply', async () => {
  const h = helper(20);
  for (const byte of Buffer.from('\uFEFFvisible\r\n')) h.child.stdout.write(Buffer.from([byte]));
  expect(h.frames()).toBe(1);
  await Bun.sleep(35);
  expect(h.kills()).toBe(0);
  h.child.stdout.write('dismiss\r\n');
  h.child.emit('close', 0);
  expect(await h.result).toEqual({ choice: 'dismiss' });
});

test('exactly one native action or skip is accepted, including older helpers without a frame', async () => {
  for (const choice of ['open', 'thread', 'shown', 'dismiss', 'not_foreground', 'no_window', 'skip']) {
    const h = helper();
    h.child.stdout.write(choice + '\n');
    h.child.emit('close', 0);
    expect(await h.result).toEqual({ choice });
    expect(h.frames()).toBe(0);
  }
});

test('malformed or contradictory terminal output closes a confirmed frame without any action', async () => {
  for (const [output, code] of [
    ['visible\nopen\n', 0], ['thread\ndismiss', 0], ['open', 1], ['not_foreground', 0],
    ['skip', 0], ['failed layout', 1], ['PRIVATE', 0], ['', null], ['x'.repeat(5000), 0],
  ] as const) {
    const h = helper();
    h.child.stdout.write('visible\n' + output);
    h.child.emit('close', code);
    expect(await h.result).toEqual({ choice: 'shown' });
    expect(h.frames()).toBe(1);
  }
});

test('only exact nonzero startup markers identify a WPF stage, and no raw output escapes', async () => {
  for (const [output, code, category] of [
    ['failed load\r\n', 1, failure.wpfLoad], ['failed layout', 1, failure.wpfLayout],
    ['failed window', 1, failure.wpfWindow], ['failed load', 0, failure.invalidReply],
    ['failed window\nPRIVATE', 1, failure.earlyExit], ['', 1, failure.earlyExit],
    ['open', null, failure.earlyExit], ['', 0, failure.emptyReply], ['PRIVATE', 0, failure.invalidReply],
    ['open\nthread', 0, failure.invalidReply], ['\uFEFF\uFEFFopen', 0, failure.invalidReply],
  ] as const) {
    const h = helper();
    h.child.stdout.write(output);
    h.child.emit('close', code);
    expect(await h.result).toEqual({ category });
    expect(h.frames()).toBe(0);
  }
});

test('spawn errors, overflow, pipe errors and watchdog settle once and ignore late actions', async () => {
  expect(await waitForPanel(() => { throw Error('PRIVATE'); }, () => true, () => {}))
    .toEqual({ category: failure.nativeSpawn });
  for (const [mode, category] of [
    ['spawn', failure.nativeSpawn], ['overflow', failure.invalidReply],
    ['pipe', failure.invalidReply], ['timeout', failure.startupTimeout],
  ] as const) {
    const h = helper(15);
    if (mode === 'spawn') h.child.emit('error', Error('PRIVATE'));
    if (mode === 'pipe') h.child.stdout.emit('error', Error('PRIVATE'));
    if (mode === 'overflow') h.child.stdout.write('\uFEFF' + 'x'.repeat(4000));
    expect(await h.result).toEqual({ category });
    h.child.stdout.write('visible\nopen\n');
    h.child.emit('close', 0);
    expect(h.frames()).toBe(0);
    expect(h.kills()).toBe(mode === 'spawn' ? 0 : 1);
  }
});

test.skipIf(process.platform !== 'win32')('Windows PowerShell rejects a missing owner and flushes one WPF frame in the test window', async () => {
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const scripts = join(import.meta.dir, '../../plugin/skills/2026/scripts');
  for (const layout of ['startup', 'compact']) {
    const launch = (args: string[]) => spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', ...args], {
      cwd: process.env.CLAUDE_MEM_DATA_DIR, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    let frames = 0;
    const frame = () => { frames++; };
    // No Client can own this call, even if the runner happens to have a supported host open.
    expect(await waitForPanel(() => launch([join(scripts, 'windows-panel.ps1'), '-Layout', layout,
      '-ParentId', String(process.pid), '-Headline', 'Wrapped', '-Summary', '12 memories']), () => true, frame))
      .toEqual({ choice: 'not_foreground' });
    expect(frames).toBe(0);
    let wire = '', exit: number | null = null;
    expect(await waitForPanel(() => {
      const child = launch([join(import.meta.dir, 'wpf-live.ps1'), '-Client', 'Claude', '-Layout', layout, '-Handshake']);
      child.stdout.on('data', chunk => { wire += chunk; });
      child.once('close', code => { exit = code; });
      return child;
    }, () => true, frame)).toEqual({ choice: 'shown' });
    expect(frames).toBe(1);
    expect(exit).toBe(0);
    expect(wire.replace(/\r\n/g, '\n')).toBe('visible\nshown\n');
  }
}, 100000);
