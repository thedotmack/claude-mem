import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { spawn, spawnSync } from 'child_process';
import { once } from 'node:events';
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, writeFileSync, writeSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

/**
 * Tests for the `tail -n 50 ~/.claude-mem/logs/claude-mem-$(date -u +%F).log`
 * replacement. `tail`, `date +%F` and `~` are all bash-only, so this is what
 * makes `npm run worker:logs` work in native PowerShell.
 *
 * The heap-constrained case is the real gate. Worker logs grow without bound
 * and the first version of this script read, decoded and split the whole file
 * before keeping its last 50 lines, so a busy worker's log aborted the process
 * with no output at exactly the moment someone needed to read it. Running under
 * --max-old-space-size makes a regression to slurping fail loudly instead of
 * merely getting slow.
 */

const SCRIPT = join(import.meta.dir, '..', '..', 'scripts', 'worker-logs.cjs');

function logStamp(): string {
  // Bun's test process and the spawned Node process can resolve different
  // default time zones around UTC midnight. Pin the child to UTC and build the
  // fixture with that same calendar so the test verifies tailing, not host TZ.
  return new Date().toISOString().slice(0, 10);
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return predicate();
}

describe('worker-logs', () => {
  let home: string;
  let logPath: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'claude-mem-worker-logs-'));
    mkdirSync(join(home, '.claude-mem', 'logs'), { recursive: true });
    logPath = join(home, '.claude-mem', 'logs', `claude-mem-${logStamp()}.log`);
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  // Deliberately `node`, not process.execPath: under `bun test` execPath is
  // bun, which ignores --max-old-space-size, so the heap-constrained case below
  // would silently prove nothing. `npm run worker:logs` shells out to node too.
  function run(nodeArgs: string[] = [], overrides: Record<string, string> = {}) {
    return spawnSync('node', [...nodeArgs, SCRIPT], {
      encoding: 'utf-8',
      // os.homedir() reads HOME on POSIX and USERPROFILE on Windows.
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: '', HOME: home, USERPROFILE: home, TZ: 'UTC', ...overrides },
    });
  }

  function outputLines(stdout: string): string[] {
    const lines = stdout.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  it('prints the last 50 lines of a 60-line log', () => {
    writeFileSync(logPath, Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');

    const result = run();
    const lines = outputLines(result.stdout);

    expect(result.status).toBe(0);
    expect(lines.length).toBe(50);
    expect(lines[0]).toBe('line 11');
    expect(lines[49]).toBe('line 60');
  });

  it('prints the whole log when it has fewer than 50 lines', () => {
    writeFileSync(logPath, 'only\ntwo\n');

    const result = run();

    expect(result.status).toBe(0);
    expect(outputLines(result.stdout)).toEqual(['only', 'two']);
  });

  it('exits 1 with the path when there is no log for today', () => {
    const result = run();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(logPath);
  });

  it('tails a log far larger than the heap it is given', () => {
    // ~64 MiB, written in blocks so building the fixture does not itself need
    // the memory this test is proving we do not use.
    const fd = openSync(logPath, 'w');
    let line = 0;
    let written = 0;
    try {
      while (written < 64 * 1024 * 1024) {
        let block = '';
        for (let i = 0; i < 20000; i++) {
          line++;
          block += `line ${line}${' '.repeat(40)}payload\n`;
        }
        const buffer = Buffer.from(block);
        writeSync(fd, buffer);
        written += buffer.length;
      }
    } finally {
      closeSync(fd);
    }

    const result = run(['--max-old-space-size=16']);
    const lines = outputLines(result.stdout);

    expect(result.status).toBe(0);
    expect(lines.length).toBe(50);
    expect(lines[49].startsWith(`line ${line} `)).toBe(true);
    expect(lines[0].startsWith(`line ${line - 49} `)).toBe(true);
  }, 60000);

  function customLog(dataDir: string): void {
    mkdirSync(join(dataDir, 'logs'), { recursive: true });
    writeFileSync(join(dataDir, 'logs', `claude-mem-${logStamp()}.log`), 'custom worker log\n');
    writeFileSync(logPath, 'stale default log\n');
  }

  it('reads the effective environment data directory', () => {
    const custom = join(home, 'custom-data');
    customLog(custom);
    const result = run([], { CLAUDE_MEM_DATA_DIR: custom });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('custom worker log\n');
  });

  // Worker restarts rotate the log by rename-and-recreate. When the
  // replacement lands at exactly the followed offset's byte size, a
  // size-only follower skips it forever — file identity must be tracked too.
  it('follows across a rename-and-recreate rotation to a same-size replacement', async () => {
    writeFileSync(logPath, 'old line 1\n');

    const child = spawn('node', [SCRIPT, '--follow'], {
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: '', HOME: home, USERPROFILE: home, TZ: 'UTC' },
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });

    try {
      expect(await waitFor(() => output.includes('old line 1'), 5000)).toBe(true);

      // Same tick, so the directory event may arrive after both operations:
      // the follower's next read sees a new file of exactly the old offset's
      // size. 'new line A\n' is byte-for-byte as long as 'old line 1\n'.
      renameSync(logPath, `${logPath}.1`);
      writeFileSync(logPath, 'new line A\n');

      expect(await waitFor(() => output.includes('new line A'), 5000)).toBe(true);
    } finally {
      child.kill();
    }
  }, 15000);

  it('follows the next UTC log from its first byte and keeps reading it', async () => {
    const directory = join(home, '.claude-mem', 'logs');
    const previous = join(directory, 'claude-mem-2030-01-01.log');
    const next = join(directory, 'claude-mem-2030-01-02.log');
    const midnight = join(home, 'midnight');
    const clock = join(home, 'clock.cjs');
    writeFileSync(previous, 'initial\n');
    writeFileSync(clock, `
      const { existsSync } = require('node:fs');
      const NativeDate = Date;
      global.Date = class extends NativeDate {
        constructor(...args) {
          super(...(args.length ? args : [existsSync(${JSON.stringify(midnight)})
            ? '2030-01-02T00:00:01Z' : '2030-01-01T23:59:59Z']));
        }
      };
    `);
    const child = spawn('node', ['--require', clock, SCRIPT, '--follow'], {
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: '', HOME: home, USERPROFILE: home },
    });
    const closed = once(child, 'close');
    let output = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    try {
      expect(await waitFor(() => output === 'initial\n', 5000)).toBe(true);
      appendFileSync(previous, 'last from yesterday\n');
      writeFileSync(midnight, '');
      writeFileSync(next, 'first from today\n');
      expect(await waitFor(() => output.includes('first from today\n'), 5000)).toBe(true);
      appendFileSync(next, 'another from today\n');
      expect(await waitFor(() => output.includes('another from today\n'), 5000)).toBe(true);
      expect(output).toBe('initial\nlast from yesterday\nfirst from today\nanother from today\n');
    } finally {
      child.kill();
      await closed;
    }
  }, 20000);

  // Writing to stdout can wait on a slow reader (a pager, grep). Lines appended
  // to yesterday's log during that wait still belong before today's first line.
  it('keeps the previous day\'s last lines that arrive while stdout is blocked', async () => {
    const directory = join(home, '.claude-mem', 'logs');
    const previous = join(directory, 'claude-mem-2030-01-01.log');
    const next = join(directory, 'claude-mem-2030-01-02.log');
    const midnight = join(home, 'midnight');
    const clock = join(home, 'clock.cjs');
    writeFileSync(previous, 'initial\n');
    writeFileSync(clock, `
      const { existsSync } = require('node:fs');
      const NativeDate = Date;
      global.Date = class extends NativeDate {
        constructor(...args) {
          super(...(args.length ? args : [existsSync(${JSON.stringify(midnight)})
            ? '2030-01-02T00:00:01Z' : '2030-01-01T23:59:59Z']));
        }
      };
    `);
    const child = spawn('node', ['--require', clock, SCRIPT, '--follow'], {
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: '', HOME: home, USERPROFILE: home },
    });
    const closed = once(child, 'close');
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    let output = '';
    try {
      // Leave stdout unread so the pipe fills and the follower waits mid-write.
      await sleep(800);
      // About 2 MB, far beyond any pipe buffer.
      appendFileSync(previous, ('x'.repeat(99) + '\n').repeat(20000));
      await sleep(800);
      appendFileSync(previous, 'LAST-FROM-YESTERDAY\n');
      await sleep(300);
      writeFileSync(midnight, '');
      writeFileSync(next, 'first from today\n');
      await sleep(800);
      child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
      expect(await waitFor(() => output.includes('first from today\n'), 10000)).toBe(true);
      appendFileSync(next, 'another from today\n');
      expect(await waitFor(() => output.includes('another from today\n'), 5000)).toBe(true);
      const last = output.indexOf('LAST-FROM-YESTERDAY\n');
      expect(last).toBeGreaterThan(-1);
      expect(last).toBeLessThan(output.indexOf('first from today\n'));
    } finally {
      child.kill();
      await closed;
    }
  }, 30000);
});
