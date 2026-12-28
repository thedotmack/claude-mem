import { describe, it, expect, beforeEach, afterEach, afterAll, mock, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { telemetryBuffer } from '../../src/services/telemetry/buffer.js';
import { ClassifiedProviderError } from '../../src/services/worker/provider-errors.js';
import { OBSERVER_WORKING_DIRECTORY_ERROR_PREFIX, OBSERVER_SESSIONS_DIR, ensureObserverSessionsDir } from '../../src/shared/paths.js';
import {
  OBSERVER_DIR_UNUSABLE_CODE,
  CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS,
  getDependencyStatus,
  resetDependencyStatusesForTesting,
} from '../../src/shared/dependency-health.js';
import { clearClaudeCliSelfHealAttempts } from '../../src/services/worker/stale-spawn-recovery.js';
import type { ActiveSession } from '../../src/services/worker-types.js';
// Capture real exports before mock.module mutates the live namespace, then
// re-register the snapshot in afterAll so this mock does not leak into later
// test files (bun's mock.module is process-global; mock.restore() does NOT
// undo it). Without the restore, whichever file runs after this one sees the
// stub — tests/shared/find-claude-executable.test.ts exercises the real
// implementation and fails when the readdir-dependent file order puts it
// after this file (the CI-only findClaudeExecutable failures).
import * as realFindClaudeExecutableModule from '../../src/shared/find-claude-executable.js';

const realFindClaudeExecutableSnapshot = { ...realFindClaudeExecutableModule };

// bun's mock.module is process-global and sticky — it is never auto-unregistered
// and leaks into every test file that runs afterwards in the same process. So
// this mock must be leak-proof in two ways:
//   1. Spread the REAL module through the factory, overriding only
//      findClaudeExecutable. Otherwise the module's other exports (_internals,
//      resetClaudeExecutableCache, CAPABILITY_PROBE_ARGS) vanish for later files
//      like find-claude-executable.test.ts, which drives all of them.
//   2. Default the override to the real implementation and restore it in
//      afterAll, so the per-test stubs below (one of which throws) don't leak
//      out and break unrelated suites (recall-mcp-server, server-boot) that
//      transitively resolve the CLI.
// The real module is snapshotted into a plain object before mocking so the
// captured references can't be live-swapped by the mock registration.
const actualFindClaude = { ...(await import('../../src/shared/find-claude-executable.js')) };
const realFindClaudeExecutable = actualFindClaude.findClaudeExecutable;

type FindClaudeExecutable = typeof realFindClaudeExecutable;
let findClaudeExecutableImpl: (...args: Parameters<FindClaudeExecutable>) => string | Promise<string> = realFindClaudeExecutable;

mock.module('../../src/shared/find-claude-executable.js', () => ({
  ...actualFindClaude,
  findClaudeExecutable: (...args: Parameters<FindClaudeExecutable>) => findClaudeExecutableImpl(...args),
}));

afterAll(() => {
  // Point the leaked mock back at the real implementation for subsequent files,
  // then re-register the untouched module snapshot.
  findClaudeExecutableImpl = realFindClaudeExecutable;
  mock.module('../../src/shared/find-claude-executable.js', () => realFindClaudeExecutableSnapshot);
});

const { SessionRoutes } = await import('../../src/services/worker/http/routes/SessionRoutes.js');
const { ClaudeProvider, classifyClaudeError } = await import('../../src/services/worker/ClaudeProvider.js');

function makeSession(): ActiveSession {
  return {
    sessionDbId: 42,
    contentSessionId: 'content-42',
    memorySessionId: null,
    project: 'project',
    platformSource: 'claude',
    userPrompt: 'prompt',
    abortController: new AbortController(),
    generatorPromise: null,
    lastPromptNumber: 1,
    startTime: Date.now(),
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    earliestPendingTimestamp: null,
    claimedMessageIds: [],
    conversationHistory: [],
    currentProvider: null,
    consecutiveRestarts: 0,
    consecutiveInvalidOutputs: 0,
    lastGeneratorActivity: Date.now(),
  };
}

describe('Claude setup-required generator gate', () => {
  const realDateNow = Date.now;

  beforeEach(() => {
    resetDependencyStatusesForTesting();
    findClaudeExecutableImpl = () => '/mock/claude';
    Date.now = realDateNow;
  });

  afterEach(() => {
    Date.now = realDateNow;
    // A status left behind gates every later Claude start in this process.
    resetDependencyStatusesForTesting();
  });

  it('keeps observer folder errors separate from CLI discovery even when a path contains CLAUDE_CODE_PATH', () => {
    const error = classifyClaudeError(new Error(
      OBSERVER_WORKING_DIRECTORY_ERROR_PREFIX + ': /tmp/CLAUDE_CODE_PATH/data (EACCES): permission denied',
    ));
    expect(error.code).toBe(OBSERVER_DIR_UNUSABLE_CODE);
  });

  it('skips immediate repeat starts, then rechecks and clears status after cooldown repair', async () => {
    const session = makeSession();
    let activeSession: ActiveSession | undefined = session;
    let starts = 0;
    let findAttempts = 0;
    let finalizerCalls = 0;
    let removeSessionImmediateCalls = 0;
    let clearTransportResumeCalls = 0;
    let repairedRunResolve: (() => void) | null = null;

    const sessionManager = {
      getSession: () => activeSession,
      clearTransportResume: () => { clearTransportResumeCalls += 1; },
      getMessageBuffer: () => ({
        getPendingCount: () => 1,
        peekTypes: () => [],
      }),
      removeSessionImmediate: () => {
        removeSessionImmediateCalls += 1;
        activeSession = undefined;
      },
    };

    const claudeProvider = {
      startSession: async () => {
        starts += 1;
        if (starts === 1) {
          throw new ClassifiedProviderError('Claude executable not found', {
            kind: 'setup_required',
            cause: new Error('Claude executable not found'),
          });
        }
        await new Promise<void>(resolve => {
          repairedRunResolve = resolve;
        });
      },
    };

    const routes = new SessionRoutes(
      sessionManager as any,
      {} as any,
      claudeProvider as any,
      { startSession: async () => {} } as any,
      { startSession: async () => {} } as any,
      {} as any,
      {} as any,
      {
        finalizeSession: async () => {
          finalizerCalls += 1;
        },
      } as any,
    );

    const record = spyOn(telemetryBuffer, 'record');
    try {
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;

      expect(starts).toBe(1);
      expect(getDependencyStatus('claude_cli')).toMatchObject({
        kind: 'setup_required',
        remediation: expect.stringContaining('Claude Code CLI'),
      });
      expect(activeSession).toBe(session);
      expect(session.generatorPromise).toBeNull();
      expect(clearTransportResumeCalls).toBe(1);
      expect(finalizerCalls).toBe(0);
      expect(removeSessionImmediateCalls).toBe(0);

      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');

      expect(starts).toBe(1);
      expect(findAttempts).toBe(0);
      expect(finalizerCalls).toBe(0);
      expect(removeSessionImmediateCalls).toBe(0);

      const attempts = record.mock.calls.filter(([name]) => name === 'session_compressed');
      expect(attempts).toEqual([['session_compressed', session.sessionDbId, {
        provider: 'claude', outcome: 'error', error_category: 'setup_required',
      }]]);
    } finally {
      record.mockRestore();
      telemetryBuffer.__resetForTests();
    }

    findClaudeExecutableImpl = () => {
      findAttempts += 1;
      return '/repaired/claude';
    };
    Date.now = () => realDateNow() + CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS + 1;

    await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');

    expect(findAttempts).toBe(1);
    expect(starts).toBe(2);
    expect(getDependencyStatus('claude_cli')).toBeNull();
    expect(session.generatorPromise).not.toBeNull();

    repairedRunResolve?.();
    await session.generatorPromise;

    expect(finalizerCalls).toBe(1);
    expect(removeSessionImmediateCalls).toBe(1);
  });

  it('books an unusable observer directory as its own dependency and rechecks the directory, not the CLI', async () => {
    // Booked as a Claude CLI problem, the CLI probe passed, the status cleared,
    // and every recheck spawned a generator only to fail on the directory again.
    const session = makeSession();
    let starts = 0;
    let findAttempts = 0;
    let repairedRunResolve: (() => void) | null = null;
    findClaudeExecutableImpl = () => {
      findAttempts += 1;
      return '/mock/claude';
    };
    const sessionManager = {
      getSession: () => session,
      clearTransportResume: () => {},
      getMessageBuffer: () => ({ getPendingCount: () => 1, peekTypes: () => [] }),
      removeSessionImmediate: () => {},
    };
    const claudeProvider = {
      startSession: async () => {
        starts += 1;
        try {
          ensureObserverSessionsDir(); // what building the SDK options does first
        } catch (error) {
          throw classifyClaudeError(error);
        }
        await new Promise<void>(resolve => {
          repairedRunResolve = resolve;
        });
      },
    };
    const routes = new SessionRoutes(
      sessionManager as any,
      {} as any,
      claudeProvider as any,
      { startSession: async () => {} } as any,
      { startSession: async () => {} } as any,
      {} as any,
      {} as any,
      { finalizeSession: async () => {} } as any,
    );

    // The data directory holds a file where the observer directory should be.
    rmSync(OBSERVER_SESSIONS_DIR, { recursive: true, force: true });
    writeFileSync(OBSERVER_SESSIONS_DIR, 'not a directory');
    try {
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;

      expect(starts).toBe(1);
      expect(session.pausedReason).toBe('setup_required');
      expect(getDependencyStatus('observer_dir')).toMatchObject({
        kind: 'setup_required',
        remediation: expect.stringContaining('data directory'),
      });
      expect(getDependencyStatus('claude_cli')).toBeNull();

      // Still unusable: the directory is rechecked and nothing is spawned.
      findAttempts = 0;
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      expect(starts).toBe(1);
      expect(findAttempts).toBe(0);
      expect(session.generatorPromise).toBeNull();

      // Repaired: the next start goes through and clears the status.
      rmSync(OBSERVER_SESSIONS_DIR, { force: true });
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      expect(starts).toBe(2);
      expect(getDependencyStatus('observer_dir')).toBeNull();
      expect(session.generatorPromise).not.toBeNull();

      repairedRunResolve?.();
      await session.generatorPromise;
    } finally {
      rmSync(OBSERVER_SESSIONS_DIR, { recursive: true, force: true });
      mkdirSync(OBSERVER_SESSIONS_DIR, { recursive: true });
    }
  });

  it('records Claude CLI remediation when provider startup cannot find the executable', async () => {
    findClaudeExecutableImpl = () => {
      throw new Error('Claude executable not found');
    };

    const provider = new ClaudeProvider({} as any, {} as any);

    await expect(provider.startSession(makeSession())).rejects.toThrow('Claude executable not found');
    expect(getDependencyStatus('claude_cli')).toMatchObject({
      kind: 'setup_required',
      remediation: expect.stringContaining('Claude Code CLI'),
    });
  });

  describe('an executable discovery finds but the SDK cannot launch (a .cmd shim, EINVAL)', () => {
    let dir: string;
    let shim: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'claude-mem-shim-'));
      shim = join(dir, 'claude.cmd');
      writeFileSync(shim, '@echo off\r\n');
      findClaudeExecutableImpl = () => shim;
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    function harness(spawnErrorCode = 'EINVAL', shutdownInProgress = false) {
      const session = makeSession();
      const state = { starts: 0, shutdowns: 0 };
      const sessionManager = {
        getSession: () => session,
        clearTransportResume: () => {},
        getMessageBuffer: () => ({ getPendingCount: () => 1, peekTypes: () => [] }),
        removeSessionImmediate: () => {},
      };
      const claudeProvider = {
        startSession: async () => {
          state.starts += 1;
          if (state.starts === 1) {
            throw new ClassifiedProviderError(`spawn ${shim} ${spawnErrorCode}`, {
              kind: 'setup_required',
              cause: spawnErrorCode === 'ENOENT'
                ? new actualFindClaude.ClaudeExecutableUnspawnableError([{ path: shim, detail: 'ENOENT' }])
                : Object.assign(new Error(`spawn ${shim} ${spawnErrorCode}`), { code: spawnErrorCode }),
              executablePath: shim,
            });
          }
          await new Promise<void>(() => {});
        },
      };
      const routes = new SessionRoutes(
        sessionManager as any, {} as any, claudeProvider as any,
        { startSession: async () => {} } as any, { startSession: async () => {} } as any,
        {} as any, { shutdownInProgress, shutdown: async () => { state.shutdowns += 1; } } as any,
        { finalizeSession: async () => {} } as any,
      );
      return { session, state, routes };
    }

    it('keeps skipping while discovery still resolves the same, unchanged file', async () => {
      const { session, state, routes } = harness();
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;
      expect(getDependencyStatus('claude_cli')).toMatchObject({ executablePath: shim });

      Date.now = () => realDateNow() + CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS + 1;
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');

      expect(state.starts).toBe(1);
      expect(getDependencyStatus('claude_cli')).toMatchObject({ executablePath: shim });
    });

    it('lets one start through once the file is repaired in place', async () => {
      const { session, state, routes } = harness();
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;

      writeFileSync(shim, '@echo off\r\nrem reinstalled over the same path\r\n');
      Date.now = () => realDateNow() + CLAUDE_CLI_SETUP_RECHECK_COOLDOWN_MS + 1;
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');

      expect(state.starts).toBe(2);
      expect(getDependencyStatus('claude_cli')).toBeNull();
    });

    it('does not restart the worker for it: that self-heal is for a CLI swapped out under a running worker', async () => {
      const { session, state, routes } = harness();
      await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
      await session.generatorPromise;
      expect(state.shutdowns).toBe(0);
    });

    for (const shutdownInProgress of [false, true]) {
      it(shutdownInProgress
        ? 'leaves the exit to a shutdown already in progress when the CLI was swapped out'
        : 'restarts, then ends this process, when the CLI was swapped out', async () => {
        clearClaudeCliSelfHealAttempts();
        const ended: number[] = [];
        // Windows ends by SIGKILL, every other platform by exit(0).
        const exit = spyOn(process, 'exit').mockImplementation((() => { ended.push(state.shutdowns); }) as never);
        const kill = spyOn(process, 'kill').mockImplementation((() => { ended.push(state.shutdowns); return true; }) as never);
        const { session, state, routes } = harness('ENOENT', shutdownInProgress);
        try {
          await routes.ensureGeneratorRunning(session.sessionDbId, 'observation');
          await session.generatorPromise;
          await new Promise(resolve => setTimeout(resolve, 0));
          // One end, recorded after the shutdown ran; none when another shutdown owns the exit.
          expect(ended).toEqual(shutdownInProgress ? [] : [1]);
          expect(state.shutdowns).toBe(shutdownInProgress ? 0 : 1);
        } finally {
          exit.mockRestore();
          kill.mockRestore();
          clearClaudeCliSelfHealAttempts();
        }
      });
    }
  });
});
