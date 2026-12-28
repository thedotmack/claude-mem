import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitForPanel } from '../../plugin/skills/2026/scripts/announcement-panel.mjs';
import failure from '../../plugin/skills/2026/scripts/panel-failures.json';

function helper(timeout?: number, requireStart = false, alive = () => true) {
  let frames = 0, kills = 0;
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill() { kills++; child.emit('close', null); },
  });
  const result = waitForPanel(() => child, alive, () => { frames++; }, timeout, requireStart);
  return { child, result, frames: () => frames, kills: () => kills };
}

test('a revoked or unreadable lease between spawn and ready cannot authorize a Windows panel', async () => {
  for (const unreadable of [false, true]) {
    let active = true;
    const h = helper(50, true, () => {
      if (!active && unreadable) throw Error('locked');
      return active;
    });
    active = false;
    h.child.stdout.write('ready\r\n');
    expect(h.child.stdin.read()).toBeNull();
    expect(await h.result).toEqual({ choice: 'superseded' });
    expect(h.frames()).toBe(0);
    expect(h.kills()).toBe(1);
  }
});

test('only a silent Windows exit 1 before the start acknowledgement proves a failed start', async () => {
  for (const [input, code, expected] of [
    ['', 1, failure.wpfStart], ['', 0, failure.invalidReply], ['', null, failure.invalidReply],
    ['read', 1, failure.invalidReply], ['ready\nopen', 1, failure.invalidReply],
    ['failed layout', 1, failure.invalidReply], ['visible\n', 1, failure.invalidReply],
    ['ready\n', 1, failure.earlyExit], ['ready\n', 0, failure.emptyReply],
  ] as const) {
    const h = helper(undefined, true);
    if (input) h.child.stdout.write(input);
    h.child.emit('close', code);
    expect(await h.result).toEqual({ category: expected });
    expect(h.frames()).toBe(0);
    expect(h.child.stdin.read()?.toString()).toBe(input === 'ready\n' ? 'proceed\n' : undefined);
  }
});

test('the Windows startup handshake is split-safe, bounded and fails closed on either broken pipe', async () => {
  for (const pipe of ['stdin', 'stdout'] as const) {
    const h = helper(undefined, true);
    h.child[pipe].emit('error', Error('PRIVATE'));
    expect(await h.result).toEqual({ category: failure.invalidReply });
    expect(h.kills()).toBe(1);
  }
  for (const input of ['', 'ready\n']) {
    const h = helper(15, true);
    if (input) h.child.stdout.write(input);
    expect(await h.result).toEqual({ category: failure.startupTimeout });
    expect(h.kills()).toBe(1);
  }
  const partial = helper(undefined, true);
  partial.child.stdout.write('rea');
  partial.child.emit('error', Error('PRIVATE'));
  expect(await partial.result).toEqual({ category: failure.invalidReply });
  const overflow = helper(undefined, true);
  overflow.child.stdout.write('ready\n');
  overflow.child.stdout.write('x'.repeat(251));
  expect(overflow.kills()).toBe(1);
  expect(await overflow.result).toEqual({ category: failure.invalidReply });
  const h = helper(undefined, true);
  for (const byte of Buffer.from('\uFEFFready\r\n')) h.child.stdout.write(Buffer.from([byte]));
  expect(h.child.stdin.read().toString()).toBe('proceed\n');
  h.child.stdout.write('visible\r\n');
  h.child.stdin.emit('error', Error('PRIVATE'));
  expect(await h.result).toEqual({ choice: 'shown' });
  expect(h.frames()).toBe(1);
});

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
      cwd: process.env.CLAUDE_MEM_DATA_DIR, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    let frames = 0;
    const frame = () => { frames++; };
    // No Client can own this call, even if the runner happens to have a supported host open.
    expect(await waitForPanel(() => launch([join(scripts, 'windows-panel.ps1'), '-Layout', layout, '-ConfirmStart',
      '-ParentId', String(process.pid), '-Headline', 'Wrapped', '-Summary', '12 memories']), () => true, frame, 20000, true))
      .toEqual({ choice: 'not_foreground' });
    expect(frames).toBe(0);
    const denied = launch([join(scripts, 'windows-panel.ps1'), '-Layout', layout, '-ConfirmStart', '-CheckLayout']);
    const deniedResult = new Promise(resolve => denied.once('close', resolve));
    let deniedWire = '';
    denied.stdout!.on('data', chunk => { deniedWire += chunk; });
    denied.stdin!.end('other\n');
    expect(await deniedResult).toBe(1);
    expect(deniedWire.trim()).toBe('ready');
    const fixture = mkdtempSync(join(tmpdir(), 'wrapped-wpf-'));
    try {
      // Exercise the real packaged startup trap before owner detection.
      // Substitute only a missing WPF dependency in a disposable copy.
      const broken = join(fixture, 'unavailable.ps1');
      const script = readFileSync(join(scripts, 'windows-panel.ps1'), 'utf8');
      writeFileSync(broken, script.replace('PresentationFramework,', 'WrappedMissingTestAssembly,'));
      expect(await waitForPanel(() => launch([broken, '-Layout', layout, '-ConfirmStart']),
        () => true, frame, 20000, true)).toEqual({ category: failure.wpfLoad });
      expect(frames).toBe(0);
      const seen = join(fixture, 'seen');
      let wire = '', exit: number | null = null, running = false;
      const child = launch([join(import.meta.dir, 'wpf-live.ps1'), '-Client', 'Claude', '-Layout', layout, '-Handshake', '-FrameSeen', seen]);
      child.stdout.on('data', chunk => { wire += chunk; });
      child.once('close', code => { exit = code; });
      expect(await waitForPanel(() => child, () => true, () => {
        frame();
        running = child.exitCode === null;
        writeFileSync(seen, '');
      }, 20000, true)).toEqual({ choice: 'shown' });
      expect(frames).toBe(1);
      expect(running).toBe(true);
      expect(exit).toBe(0);
      expect(wire.replace(/\r\n/g, '\n')).toBe('ready\nvisible\nshown\n');
    } finally { rmSync(fixture, { recursive: true, force: true }); }
  }
}, 100000);
