import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { AUTO_UPDATE_STATE_FILENAME } from '../../src/services/auto-update/auto-update-state-file.js';

/**
 * plan-17 step 2: a worker outage never blocks the user. The fail-loud counter
 * only ever produces a message, and the user sees it once per session through
 * a synchronous hook's systemMessage.
 *
 * Every case runs in a fresh bun process with its own CLAUDE_MEM_DATA_DIR. An
 * in-process test would reuse the DATA_DIR that paths.ts resolved when an
 * earlier test file imported it, and would then read and delete the real
 * ~/.claude-mem failure state. Asserting the child's real exit code is also the
 * only way to prove nothing calls process.exit(2).
 */

const REPO_ROOT = join(import.meta.dir, '..', '..');
const WORKER_UTILS_URL = pathToFileURL(join(REPO_ROOT, 'src', 'shared', 'worker-utils.ts')).href;
const HOOK_COMMAND_URL = pathToFileURL(join(REPO_ROOT, 'src', 'cli', 'hook-command.ts')).href;
const KIMI_GATE_URL = pathToFileURL(join(REPO_ROOT, 'src', 'shared', 'kimi-context-gate.ts')).href;
const sandboxDirs: string[] = [];

function createDataDir(): string {
  const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-worker-outage-'));
  sandboxDirs.push(dataDir);
  return dataDir;
}

interface OutageScriptResult {
  exitCode: number | null;
  stderr: string;
  output: any;
}

/**
 * Run `body` in a fresh bun process with worker-utils imported as `w`. The body
 * stores what it wants to assert in `out`, which comes back parsed as JSON.
 */
function runOutageScript(
  body: string,
  threshold = 3,
  setupDataDir?: (dataDir: string) => void,
): OutageScriptResult & { dataDir: string } {
  const dataDir = createDataDir();
  setupDataDir?.(dataDir);
  const source = `
    const w = await import(${JSON.stringify(WORKER_UTILS_URL)});
    const out = {};
    ${body}
    process.stdout.write('OUT=' + JSON.stringify(out));
  `;
  const child = Bun.spawnSync([process.execPath, '-e', source], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      CLAUDE_MEM_DATA_DIR: dataDir,
      CLAUDE_CONFIG_DIR: dataDir,
      CLAUDE_MEM_WORKER_AUTOSTART: 'true',
      CLAUDE_MEM_WORKER_URL: '',
      CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD: String(threshold),
      // The threshold trip sends hook_failed telemetry; keep it off the network.
      CLAUDE_MEM_TELEMETRY: '0',
    },
  });
  const stdout = new TextDecoder().decode(child.stdout);
  const match = /OUT=(.*)$/s.exec(stdout);
  return {
    dataDir,
    exitCode: child.exitCode,
    stderr: new TextDecoder().decode(child.stderr),
    output: match ? JSON.parse(match[1]) : null,
  };
}

afterEach(() => {
  for (const dir of sandboxDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Exercise the real hook catch, adapter, outage file and exit code. A worker
// can answer both probes and still drop /api/sessions/init before headers.
function submitPrompt(
  dataDir: string,
  response: 'disconnect' | 'timeout' | 'success' | 'offline' | 'truncated',
  settings: Record<string, string> = {},
  platform = 'claude-code',
  session = 'prompt-session',
  injected = true,
) {
  const source = `
    const { hookCommand } = await import(${JSON.stringify(HOOK_COMMAND_URL)});
    const response = ${JSON.stringify(response)};
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      if (path === '/api/health') return Response.json({}, { status: response === 'offline' ? 503 : 200 });
      if (path === '/api/ready') return new Response('event: phase\\ndata: {"phase":"ready"}\\n\\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
      if (path === '/api/context/inject') return new Response(new ReadableStream({
        start(controller) { controller.error(new Error('test-only detail')); },
      }));
      if (path !== '/api/sessions/init' || init.method !== 'POST') throw new Error('unexpected request');
      if (response === 'success') return Response.json({ sessionDbId: 1, promptNumber: 1, skipped: true, reason: 'private' });
      if (response === 'timeout') throw new DOMException('test-only detail', 'TimeoutError');
      if (response === 'truncated') return new Response(new ReadableStream({
        start(controller) { controller.error(new Error('test-only detail')); },
      }));
      throw new Error('ECONNRESET test-only detail');
    };
    const platform = ${JSON.stringify(platform)};
    if (platform === 'kimi' && ${injected}) {
      const { markInjected } = await import(${JSON.stringify(KIMI_GATE_URL)});
      markInjected(${JSON.stringify(session)});
    }
    await hookCommand(platform, platform === 'kimi' ? 'session-init-context' : 'session-init');
  `;
  const child = Bun.spawnSync([process.execPath, '--no-env-file', '-e', source], {
    cwd: dataDir,
    stdin: Buffer.from(JSON.stringify({ session_id: session, cwd: dataDir, prompt: 'synthetic prompt' })),
    env: {
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      TEMP: dataDir, TMP: dataDir, TMPDIR: dataDir,
      HOME: dataDir, USERPROFILE: dataDir, CLAUDE_CONFIG_DIR: dataDir, CLAUDE_MEM_DATA_DIR: dataDir,
      CLAUDE_MEM_FORBID_REAL_AUTO_UPDATE: '1', CLAUDE_MEM_TELEMETRY: '0', DO_NOT_TRACK: '1',
      CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD: '3', ...settings,
    },
  });
  expect(child.exitCode).toBe(0);
  const stdout = child.stdout.toString();
  const stderr = child.stderr.toString();
  expect(stdout + stderr).not.toContain('test-only detail');
  expect(stdout + stderr).not.toContain('synthetic prompt');
  return { output: stdout && platform !== 'kimi' ? JSON.parse(stdout) : stdout || null, stderr };
}

describe('synchronous session-init transport failure', () => {
  it.each(['disconnect', 'timeout', 'truncated'] as const)('shows one user notice for %s after readiness and resets on recovery', (response) => {
    const dataDir = createDataDir();
    const submit = () => submitPrompt(dataDir, response);
    const first = submit();
    const second = submit();
    const third = submit();
    expect(third.output?.systemMessage).toContain('3 consecutive hooks');
    expect(third.output.systemMessage).toContain('npx claude-mem doctor');
    expect(third.output.systemMessage).not.toContain('restart');
    expect(third.output).toEqual({ systemMessage: third.output.systemMessage });
    expect(third.stderr).toContain('3 consecutive hooks');
    expect(third.stderr).not.toContain('restart');
    expect(first.output).toEqual({});
    expect(second.output).toEqual({});
    const repeat = submit();
    expect(repeat.output).toEqual({});
    expect(repeat.stderr).not.toContain('worker unreachable');
    expect(submitPrompt(dataDir, 'success').output).toEqual({});
    expect(submit().output).toEqual({});
    expect(submit().output).toEqual({});
    expect(submit().output).toEqual(third.output);
  });

  it.each(['disconnect', 'truncated'] as const)('does not turn a pending notice into a Codex restart after %s', response => {
    const dataDir = createDataDir();
    for (let i = 0; i < 3; i++) submitPrompt(dataDir, 'disconnect');
    const codex = () => submitPrompt(dataDir, response, {}, 'codex', 'another-session');
    const notice = codex().output;
    expect(notice).toEqual({ continue: true, systemMessage: expect.stringContaining('3 consecutive hooks') });
    expect(notice.systemMessage).not.toContain('restart');
    expect(codex().output).toEqual({ continue: true });
  });

  it('delivers a pending Codex diagnosis once when the previous hook died with the lock', () => {
    const dataDir = createDataDir();
    for (let i = 0; i < 3; i++) submitPrompt(dataDir, 'disconnect');
    const lock = join(dataDir, 'state', 'hook-failures.lock');
    const previous = Bun.spawnSync([process.execPath, '-e', 'process.stdout.write(String(process.pid))']);
    const old = new Date(Date.now() - 10_000);
    writeFileSync(lock, JSON.stringify({ pid: Number(previous.stdout.toString()), token: 'abandoned' }), { flag: 'wx' });
    utimesSync(lock, old, old);
    const submit = () => submitPrompt(dataDir, 'disconnect', {}, 'codex', 'new-session').output;
    expect(submit()).toEqual({ continue: true, systemMessage: expect.stringContaining('npx claude-mem doctor') });
    expect(existsSync(lock)).toBe(false);
    expect(submit()).toEqual({ continue: true });
  });

  it.each([
    ['live', JSON.stringify({ pid: process.pid, token: 'still-live' })],
    ['unknown', '{'],
  ] as const)('leaves an old lock with a %s owner alone during an interrupted prompt', (_, owner) => {
    const dataDir = createDataDir();
    for (let i = 0; i < 3; i++) submitPrompt(dataDir, 'disconnect');
    const lock = join(dataDir, 'state', 'hook-failures.lock');
    const old = new Date(Date.now() - 10_000);
    writeFileSync(lock, owner, { flag: 'wx' });
    utimesSync(lock, old, old);
    expect(submitPrompt(dataDir, 'truncated', {}, 'codex', 'new-session').output).toEqual({ continue: true });
    expect(readFileSync(lock, 'utf8')).toBe(owner);
  });

  it.each(['disconnect', 'truncated'] as const)('keeps Kimi model context and the pending notice clear after %s', response => {
    const dataDir = createDataDir();
    const kimi = (session: string, injected: boolean) => submitPrompt(dataDir, response, {}, 'kimi', session, injected);
    for (let i = 0; i < 2; i++) expect(kimi('first', true).output).toBeNull();
    const third = kimi('first', true);
    expect(third.stderr).toContain('3 consecutive hooks');
    expect(third.stderr).not.toContain('restart');
    expect(third.output).toBeNull();
    expect(kimi('second', true).output).toBeNull();
    const fresh = kimi('fresh', false);
    expect(fresh.output ?? '').not.toContain('restart');
    const state = JSON.parse(readFileSync(join(dataDir, 'state', 'hook-failures.json'), 'utf8'));
    expect(state.consecutiveFailures).toBe(5);
    expect(state.notifiedSessionIds ?? []).toEqual([]);
    expect(submitPrompt(dataDir, 'disconnect', {}, 'claude-code', 'first').output?.systemMessage).toContain('6 consecutive hooks');
  });

  it('discards stale guidance if the worker recovers under external management', () => {
    const { dataDir } = runOutageScript('for (let i = 0; i < 3; i++) await w.recordWorkerUnreachable();');
    expect(submitPrompt(dataDir, 'success', { CLAUDE_MEM_WORKER_AUTOSTART: 'false' }).output).toEqual({});
    expect(submitPrompt(dataDir, 'disconnect').output).toEqual({});
    const state = JSON.parse(readFileSync(join(dataDir, 'state', 'hook-failures.json'), 'utf8'));
    expect(state).toMatchObject({ thresholdTripped: false, consecutiveFailures: 1 });
  });

  it.each([
    ['disabled offline', 'offline', { CLAUDE_MEM_WORKER_AUTOSTART: 'false' }],
    ['external worker', 'truncated', { CLAUDE_MEM_WORKER_URL: 'http://127.0.0.1:38628' }],
    ['managed worker', 'disconnect', { CLAUDE_MEM_WORKER_AUTOSTART: 'false' }],
  ] as const)('preserves a pending notice during %s', (_, response, settings) => {
    const { dataDir } = runOutageScript('for (let i = 0; i < 3; i++) await w.recordWorkerUnreachable();');
    expect(submitPrompt(dataDir, response, settings).output).toEqual({});
    expect(submitPrompt(dataDir, 'disconnect').output?.systemMessage).toContain('4 consecutive hooks');
    expect(submitPrompt(dataDir, 'disconnect').output).toEqual({});
  });
});

describe('worker outage never blocks the hook', () => {
  // Adapted from the fail-open tests in #3225 (remten341) and #3269.
  it('keeps counting past the threshold, exits 0, and writes one diagnostic per outage', () => {
    const result = runOutageScript(`
      out.counts = [];
      for (let i = 0; i < 5; i++) out.counts.push(await w.recordWorkerUnreachable());
    `);

    // Before plan-17 the call that reached the threshold ran emitBlockingError,
    // and the process exited 2 here, which blocked the user's prompt.
    expect(result.exitCode).toBe(0);
    expect(result.output.counts).toEqual([1, 2, 3, 4, 5]);
    expect(result.stderr.match(/claude-mem worker unreachable/g)?.length).toBe(1);
    expect(result.stderr).toContain('claude-mem worker unreachable for 3 consecutive hooks');
    expect(result.stderr).toContain('your prompts are not blocked');

    const state = JSON.parse(readFileSync(join(result.dataDir, 'state', 'hook-failures.json'), 'utf-8'));
    expect(state).toMatchObject({ consecutiveFailures: 5, thresholdTripped: true });
  });

  it.each([429, 503])('clears a prior unreachable streak when the API answers %i', (status) => {
    const result = runOutageScript(`
      for (let i = 0; i < 3; i++) await w.recordWorkerUnreachable();
      out.priorNotice = await w.consumeWorkerOutageNotice('session-a');
      globalThis.fetch = async (url) => String(url).endsWith('/api/ready')
        ? new Response('event: phase\\ndata: {"phase":"ready"}\\n\\n', {
          headers: { 'content-type': 'text/event-stream' },
        })
        : new Response('temporarily unavailable', { status: ${status} });
      const response = await w.executeWithWorkerFallback('/api/test', 'POST', {}, {
        workerStartupTimeoutMs: 1000, timeoutMs: 1000,
      });
      out.fallback = w.isWorkerFallback(response);
      out.reason = response.reason;
      out.notice = await w.consumeWorkerOutageNotice('session-b');
      out.nextCount = await w.recordWorkerUnreachable();
    `);

    expect(result.exitCode).toBe(0);
    expect(result.output.priorNotice).toContain('3 consecutive hooks');
    expect(result.output.fallback).toBe(true);
    expect(result.output.reason).toBe(`worker_api_${status}`);
    expect(result.output.notice).toBeNull();
    expect(result.output.nextCount).toBe(1);
  });
});

describe('consumeWorkerOutageNotice', () => {
  it('does not wait on the counter lock again after a prompt timeout', () => {
    const result = runOutageScript(`
      const { writeFileSync, unlinkSync } = await import('node:fs');
      const { join } = await import('node:path');
      const lock = join(process.env.CLAUDE_MEM_DATA_DIR, 'state', 'hook-failures.lock');
      for (let i = 0; i < 3; i++) await w.recordWorkerUnreachable();
      writeFileSync(lock, 'busy', { flag: 'wx' });
      const started = performance.now();
      out.contended = await w.consumeWorkerOutageNotice('a', { diagnoseOnly: true });
      out.elapsed = performance.now() - started;
      unlinkSync(lock);
      out.later = await w.consumeWorkerOutageNotice('a', { diagnoseOnly: true });
    `);
    expect(result.exitCode).toBe(0);
    expect(result.output.contended).toBeNull();
    expect(result.output.elapsed).toBeLessThan(500);
    expect(result.output.later).toContain('npx claude-mem doctor');
  });

  it('stays silent until the fail-loud latch trips', () => {
    const result = runOutageScript(`
      await w.recordWorkerUnreachable();
      await w.recordWorkerUnreachable();
      out.notice = await w.consumeWorkerOutageNotice('session-a');
    `);

    expect(result.exitCode).toBe(0);
    expect(result.output.notice).toBeNull();
  });

  it('shows the notice once per session per outage', () => {
    const result = runOutageScript(`
      for (let i = 0; i < 3; i++) await w.recordWorkerUnreachable();
      out.first = await w.consumeWorkerOutageNotice('session-a');
      out.repeat = await w.consumeWorkerOutageNotice('session-a');
      out.otherSession = await w.consumeWorkerOutageNotice('session-b');
      out.otherSessionRepeat = await w.consumeWorkerOutageNotice('session-b');
      out.firstSessionAgain = await w.consumeWorkerOutageNotice('session-a');
      out.noSession = await w.consumeWorkerOutageNotice(undefined);
    `);

    expect(result.exitCode).toBe(0);
    expect(result.output.first).toContain('claude-mem worker unreachable for 3 consecutive hooks');
    expect(result.output.first).toContain('your prompts are not blocked');
    expect(result.output.first).toContain('npx claude-mem restart');
    // The agent reads this notice too, and is told to run the restart itself.
    expect(result.output.first).toContain('(Assistant: restart the worker yourself right now');
    expect(result.output.first).toContain('npx claude-mem status');
    expect(result.output.repeat).toBeNull();
    expect(result.output.otherSession).toContain('claude-mem worker unreachable');
    expect(result.output.otherSessionRepeat).toBeNull();
    // Two sessions taking turns must not re-show it to each other.
    expect(result.output.firstSessionAgain).toBeNull();
    expect(result.output.noSession).toBeNull();
  });

  it('notifies the same session again for the next outage after the worker recovers', () => {
    const result = runOutageScript(`
      for (let i = 0; i < 3; i++) await w.recordWorkerUnreachable();
      out.firstOutage = await w.consumeWorkerOutageNotice('session-a');
      await w.__resetWorkerFailureCounterForTesting();
      out.afterRecovery = await w.consumeWorkerOutageNotice('session-a');
      for (let i = 0; i < 3; i++) await w.recordWorkerUnreachable();
      out.secondOutage = await w.consumeWorkerOutageNotice('session-a');
    `);

    expect(result.exitCode).toBe(0);
    expect(result.output.firstOutage).toContain('claude-mem worker unreachable');
    expect(result.output.afterRecovery).toBeNull();
    expect(result.output.secondOutage).toContain('claude-mem worker unreachable');
  });
});

describe('in-flight auto-update suppresses planned-restart escalation (#6450)', () => {
  function writeAutoUpdateState(dataDir: string, inFlightAttempt: Record<string, unknown> | null): void {
    writeFileSync(
      join(dataDir, AUTO_UPDATE_STATE_FILENAME),
      JSON.stringify({ inFlightAttempt }),
      'utf-8',
    );
  }

  function deadPid(): number {
    // Spawn and immediately reap a short-lived process to get a guaranteed-dead PID.
    const exited = Bun.spawnSync([process.execPath, '-e', '']);
    return exited.pid;
  }

  it('rechecks an update claimed while a hook waits for the failure lock', () => {
    const result = runOutageScript(`
      const { writeFileSync, unlinkSync } = await import('node:fs');
      const { join } = await import('node:path');
      const dir = process.env.CLAUDE_MEM_DATA_DIR;
      const lock = join(dir, 'state', 'hook-failures.lock');
      await w.recordWorkerUnreachable();
      await w.recordWorkerUnreachable();
      writeFileSync(lock, 'busy', { flag: 'wx' });
      const waiting = w.recordWorkerUnreachable();
      const path = join(dir, ${JSON.stringify(AUTO_UPDATE_STATE_FILENAME)});
      writeFileSync(path, JSON.stringify({ inFlightAttempt: {
        targetVersion: '17.2.0', previousVersion: '17.1.0', startedAt: Date.now(),
        supervisorPid: process.pid, supervisorPhase: 'installing-target', supervisorDeadlineMs: 60000,
      }}));
      unlinkSync(lock);
      out.during = await waiting;
      unlinkSync(path);
      out.pending = await w.consumeWorkerOutageNotice('same');
      out.after = await w.recordWorkerUnreachable();
    `);
    expect(result.exitCode).toBe(0);
    expect(result.output).toEqual({ during: 2, pending: null, after: 3 });
  });

  it('defers a previously tripped notice until a claimed update finishes', () => {
    const { dataDir } = runOutageScript('for (let i = 0; i < 3; i++) await w.recordWorkerUnreachable();');
    writeAutoUpdateState(dataDir, {
      targetVersion: '17.2.0', previousVersion: '17.1.0', startedAt: Date.now(),
      supervisorPid: process.pid, supervisorPhase: 'installing-target', supervisorDeadlineMs: 60_000,
    });
    expect(submitPrompt(dataDir, 'truncated').output).toEqual({});
    expect(submitPrompt(dataDir, 'timeout').output).toEqual({});
    writeAutoUpdateState(dataDir, null);
    expect(submitPrompt(dataDir, 'timeout').output?.systemMessage).toContain('4 consecutive hooks');
    expect(submitPrompt(dataDir, 'timeout').output).toEqual({});
  });

  it('skips counting and escalation while a live auto-update supervisor is applying', () => {
    const result = runOutageScript(`
      out.counts = [];
      for (let i = 0; i < 6; i++) out.counts.push(await w.recordWorkerUnreachable());
      out.notice = await w.consumeWorkerOutageNotice('session-a');
    `, 3, (dataDir) => {
      writeAutoUpdateState(dataDir, {
        targetVersion: '17.2.0',
        previousVersion: '17.1.0',
        startedAt: Date.now() - 5_000,
        supervisorPid: process.pid,
        supervisorPhase: 'installing-target',
        supervisorDeadlineMs: 60_000,
      });
    });

    expect(result.exitCode).toBe(0);
    expect(result.output.counts).toEqual([0, 0, 0, 0, 0, 0]);
    expect(result.output.notice).toBeNull();
    expect(result.stderr).not.toContain('claude-mem worker unreachable');
    expect(existsSync(join(result.dataDir, 'state', 'hook-failures.json'))).toBe(false);
  });

  it('escalates for an unclaimed attempt within its recorded deadline: no supervisor has stopped the worker', () => {
    const result = runOutageScript(`
      out.counts = [];
      for (let i = 0; i < 3; i++) out.counts.push(await w.recordWorkerUnreachable());
      out.notice = await w.consumeWorkerOutageNotice('session-a');
    `, 3, (dataDir) => {
      writeAutoUpdateState(dataDir, {
        targetVersion: '17.2.0',
        previousVersion: '17.1.0',
        startedAt: Date.now() - 2_000,
        supervisorPid: null,
        supervisorDeadlineMs: 60_000,
      });
    });

    expect(result.exitCode).toBe(0);
    expect(result.output.counts).toEqual([1, 2, 3]);
    expect(result.output.notice).toContain('claude-mem worker unreachable for 3 consecutive hooks');
  });

  it('escalates when a live supervisor is past its recorded supervisorDeadlineMs', () => {
    const result = runOutageScript(`
      out.counts = [];
      for (let i = 0; i < 3; i++) out.counts.push(await w.recordWorkerUnreachable());
      out.notice = await w.consumeWorkerOutageNotice('session-a');
    `, 3, (dataDir) => {
      writeAutoUpdateState(dataDir, {
        targetVersion: '17.2.0',
        previousVersion: '17.1.0',
        startedAt: Date.now() - 120_000,
        supervisorPid: process.pid,
        supervisorPhase: 'installing-target',
        supervisorDeadlineMs: 60_000,
      });
    });

    expect(result.exitCode).toBe(0);
    expect(result.output.counts).toEqual([1, 2, 3]);
    expect(result.output.notice).toContain('claude-mem worker unreachable for 3 consecutive hooks');
  });

  it('resumes escalation once an unclaimed attempt passes its recorded deadline', () => {
    const result = runOutageScript(`
      out.counts = [];
      for (let i = 0; i < 3; i++) out.counts.push(await w.recordWorkerUnreachable());
      out.notice = await w.consumeWorkerOutageNotice('session-a');
    `, 3, (dataDir) => {
      writeAutoUpdateState(dataDir, {
        targetVersion: '17.2.0',
        previousVersion: '17.1.0',
        startedAt: Date.now() - 120_000,
        supervisorPid: null,
        supervisorDeadlineMs: 60_000,
      });
    });

    expect(result.exitCode).toBe(0);
    expect(result.output.counts).toEqual([1, 2, 3]);
    expect(result.output.notice).toContain('claude-mem worker unreachable for 3 consecutive hooks');
    expect(result.stderr).toContain('claude-mem worker unreachable for 3 consecutive hooks');
  });

  it('resumes escalation immediately when the recorded supervisor process is gone', () => {
    const gonePid = deadPid();
    const result = runOutageScript(`
      out.counts = [];
      for (let i = 0; i < 3; i++) out.counts.push(await w.recordWorkerUnreachable());
      out.notice = await w.consumeWorkerOutageNotice('session-a');
    `, 3, (dataDir) => {
      writeAutoUpdateState(dataDir, {
        targetVersion: '17.2.0',
        previousVersion: '17.1.0',
        startedAt: Date.now() - 5_000,
        supervisorPid: gonePid,
        supervisorPhase: 'installing-target',
        supervisorDeadlineMs: 60_000,
      });
    });

    expect(result.exitCode).toBe(0);
    expect(result.output.counts).toEqual([1, 2, 3]);
    expect(result.output.notice).toContain('claude-mem worker unreachable for 3 consecutive hooks');
    expect(result.stderr).toContain('claude-mem worker unreachable for 3 consecutive hooks');
  });

  it('does not let planned-restart hooks trip the latch on the first hook after update finishes, but still warns if worker stays down', () => {
    const result = runOutageScript(`
      const fs = await import('fs');
      const path = await import('path');
      const statePath = path.join(process.env.CLAUDE_MEM_DATA_DIR, ${JSON.stringify(AUTO_UPDATE_STATE_FILENAME)});

      out.duringUpdate = [];
      for (let i = 0; i < 5; i++) out.duringUpdate.push(await w.recordWorkerUnreachable());

      // Updater finishes and clears inFlightAttempt.
      fs.writeFileSync(statePath, JSON.stringify({ inFlightAttempt: null }), 'utf-8');

      // A single straggling hook after completion must not immediately trip the latch.
      out.firstAfter = await w.recordWorkerUnreachable();
      out.noticeAfterOne = await w.consumeWorkerOutageNotice('session-a');

      // If the worker is genuinely still down, reaching threshold escalates normally.
      out.secondAfter = await w.recordWorkerUnreachable();
      out.thirdAfter = await w.recordWorkerUnreachable();
      out.noticeAfterThree = await w.consumeWorkerOutageNotice('session-a');
    `, 3, (dataDir) => {
      writeAutoUpdateState(dataDir, {
        targetVersion: '17.2.0',
        previousVersion: '17.1.0',
        startedAt: Date.now() - 5_000,
        supervisorPid: process.pid,
        supervisorPhase: 'installing-target',
        supervisorDeadlineMs: 60_000,
      });
    });

    expect(result.exitCode).toBe(0);
    expect(result.output.duringUpdate).toEqual([0, 0, 0, 0, 0]);
    expect(result.output.firstAfter).toBe(1);
    expect(result.output.noticeAfterOne).toBeNull();
    expect(result.output.secondAfter).toBe(2);
    expect(result.output.thirdAfter).toBe(3);
    expect(result.output.noticeAfterThree).toContain('claude-mem worker unreachable for 3 consecutive hooks');
  });

  it('escalates normally without throwing when the auto-update state path is unreadable', () => {
    const result = runOutageScript(`
      out.counts = [];
      for (let i = 0; i < 3; i++) out.counts.push(await w.recordWorkerUnreachable());
      out.notice = await w.consumeWorkerOutageNotice('session-a');
    `, 3, (dataDir) => {
      // A directory where auto-update-state.json should be forces readFileSync to throw EISDIR.
      mkdirSync(join(dataDir, AUTO_UPDATE_STATE_FILENAME));
    });

    expect(result.exitCode).toBe(0);
    expect(result.output.counts).toEqual([1, 2, 3]);
    expect(result.output.notice).toContain('claude-mem worker unreachable for 3 consecutive hooks');
  });
});
