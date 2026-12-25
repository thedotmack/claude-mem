// A record left in supervisor.json by a reboot or a crash can name a PID the system has since given to another program.
// The shutdown cascade then killed that program (#8075).
import { afterEach, describe, expect, it } from 'bun:test';
import { spawn, type ChildProcess } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { captureProcessStartTimeMs, startTokenToEpochMs } from '../../src/shared/process-identity.js';
import { createProcessRegistry } from '../../src/supervisor/process-registry.js';
import { runShutdownCascade } from '../../src/supervisor/shutdown.js';

const tempDirs: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A live process this test owns, and a registry file that names its PID. */
async function leftoverRecord(startedAt: (spawnedAtMs: number) => string) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  children.push(child);
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  const dir = mkdtempSync(path.join(tmpdir(), 'claude-mem-reused-pid-'));
  tempDirs.push(dir);
  const registryPath = path.join(dir, 'supervisor.json');
  writeFileSync(registryPath, JSON.stringify({
    processes: { [`worker#superseded:${child.pid}`]: { pid: child.pid, type: 'worker', startedAt: startedAt(Date.now()) } },
  }));
  const stop = () => runShutdownCascade({
    registry: createProcessRegistry(registryPath), pidFilePath: path.join(dir, 'worker.pid'),
  });
  return { child, registryPath, stop };
}

const hasExited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

describe('a leftover registry record whose PID was reused', () => {
  it('leaves the program that now has the PID running, and drops the record', async () => {
    const { child, registryPath, stop } = await leftoverRecord(() => '2020-01-01T00:00:00.000Z');
    await stop();
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(hasExited(child)).toBe(false);
    expect(JSON.parse(readFileSync(registryPath, 'utf-8')).processes).toEqual({});
  }, 60_000);

  it('does not trust a record without a readable time', async () => {
    const { child, stop } = await leftoverRecord(() => 'not a date');
    await stop();
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(hasExited(child)).toBe(false);
  }, 60_000);

  it('still stops a child an earlier worker left running', async () => {
    const { child, stop } = await leftoverRecord(spawnedAtMs => new Date(spawnedAtMs).toISOString());
    const exited = new Promise(resolve => child.once('exit', resolve));
    await stop();
    await exited;
    expect(hasExited(child)).toBe(true);
  }, 60_000);
});

describe('the time a start token names', () => {
  it('reads this process as started before now and after its machine booted', () => {
    const startedAtMs = captureProcessStartTimeMs(process.pid);
    expect(startedAtMs).not.toBeNull();
    // Within 5 s of what this process says itself: ps prints whole seconds, and Linux rounds the boot time to one.
    expect(Math.abs(startedAtMs! - (Date.now() - process.uptime() * 1000))).toBeLessThan(5_000);
  }, 60_000);

  it('reads each platform\'s format', () => {
    expect(startTokenToEpochMs('utc:Thu Dec 24 16:12:05 2026', 'darwin')).toBe(Date.UTC(2026, 11, 24, 16, 12, 5));
    expect(startTokenToEpochMs('12345', 'linux', 1_000_000)).toBe(1_000_123_450);
    expect(startTokenToEpochMs('20261224161205.123456', 'win32')).toBe(new Date(2026, 11, 24, 16, 12, 5, 123).getTime());
  });

  it('answers null for what it cannot place in time', () => {
    expect(startTokenToEpochMs('Thu Dec 24 16:12:05 2026', 'darwin')).toBeNull();
    expect(startTokenToEpochMs('12345', 'linux', null)).toBeNull();
    expect(startTokenToEpochMs('', 'win32')).toBeNull();
  });
});
