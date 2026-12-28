import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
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
const sandboxDirs: string[] = [];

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
  const dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-worker-outage-'));
  sandboxDirs.push(dataDir);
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
