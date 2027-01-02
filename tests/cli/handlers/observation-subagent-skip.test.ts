import { describe, it, expect, beforeEach, afterEach, afterAll, spyOn, mock } from 'bun:test';

// Capture real exports before mock.module mutates the live namespace, then
// re-register the snapshots in afterAll so these mocks do not leak into later
// test files (bun's mock.module is process-global; mock.restore() does NOT undo it).
import * as gitHead from '../../../src/utils/git-head.js';
import * as realHookSettings from '../../../src/shared/hook-settings.js';
import * as realWorkerUtils from '../../../src/shared/worker-utils.js';
import * as realRuntimeSelector from '../../../src/services/hooks/runtime-selector.js';
const realHookSettingsSnapshot = { ...realHookSettings };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };
const realRuntimeSelectorSnapshot = { ...realRuntimeSelector };

// Mutable settings the handler sees via loadFromFileOnce() (used by both
// shouldTrackProject and shouldSkipAgentObservation). Tests reset it per case.
let mockSettings: Record<string, string> = {
  CLAUDE_MEM_EXCLUDED_PROJECTS: '',
  CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS: 'false',
  CLAUDE_MEM_SKIP_AGENT_TYPES: '',
};

mock.module('../../../src/shared/hook-settings.js', () => ({
  loadFromFileOnce: () => mockSettings,
}));

// PostToolUse spools and exits: any awaited worker call is a regression.
const awaitedWorkerCallLog: Array<{ path: string; method: string; body: unknown }> = [];
mock.module('../../../src/shared/worker-utils.js', () => ({
  ...realWorkerUtilsSnapshot,
  executeWithWorkerFallback: (path: string, method: string, body: unknown) => {
    awaitedWorkerCallLog.push({ path, method, body });
    return Promise.resolve({ status: 'queued' });
  },
  ensureWorkerRunning: () => {
    awaitedWorkerCallLog.push({ path: 'ensureWorkerRunning', method: '', body: null });
    return Promise.resolve(true);
  },
  workerHttpRequest: () => Promise.resolve(new Response('{"status":"draining"}', { status: 202 })),
}));

// Mutable runtime context so individual cases can flip between the `worker` and
// `server` runtimes. The skip check must run BEFORE this branch, so a
// skipped subagent observation must reach neither dispatchToWorker nor recordEvent.
interface RecordEventCall {
  event: unknown;
  options?: { timeoutMs?: number };
}

const recordEventLog: RecordEventCall[] = [];
let recordEventError: Error | null = null;
let mockRuntime: Record<string, unknown> = { runtime: 'worker' };
const serverRuntime = () => ({
  runtime: 'server',
  projectId: 'proj-test',
  serverBaseUrl: 'http://127.0.0.1:0',
  client: {
    recordEvent: (event: unknown, options?: { timeoutMs?: number }) => {
      recordEventLog.push({ event, options });
      if (recordEventError) return Promise.reject(recordEventError);
      return Promise.resolve();
    },
  },
});
mock.module('../../../src/services/hooks/runtime-selector.js', () => ({
  resolveRuntimeContext: () => mockRuntime,
  logServerFallback: () => {},
}));

import { logger } from '../../../src/utils/logger.js';
import { codexAdapter } from '../../../src/cli/adapters/codex.js';
import { ServerClientError } from '../../../src/services/hooks/server-client.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../../helpers/temp-hook-spool.js';

/** Observations handed to the worker (via the hook spool). */
async function spooled() {
  expect(awaitedWorkerCallLog).toHaveLength(0);
  return (await spooledEntries('observation'));
}

let loggerSpies: ReturnType<typeof spyOn>[] = [];
let loggedDataIn: string[] = [];
let tempSpool: ReturnType<typeof useTempHookSpoolDataDir>;

beforeEach(() => {
  tempSpool = useTempHookSpoolDataDir();
  awaitedWorkerCallLog.length = 0;
  recordEventLog.length = 0;
  recordEventError = null;
  mockRuntime = { runtime: 'worker' };
  mockSettings = {
    CLAUDE_MEM_EXCLUDED_PROJECTS: '',
    CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS: 'false',
    CLAUDE_MEM_SKIP_AGENT_TYPES: '',
  };
  loggedDataIn = [];
  loggerSpies = [
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
    spyOn(logger, 'dataIn').mockImplementation((...args: unknown[]) => {
      loggedDataIn.push(String(args[1]));
    }),
  ];
});

afterEach(() => {
  loggerSpies.forEach(spy => spy.mockRestore());
  tempSpool.restore();
});

afterAll(() => {
  mock.module('../../../src/shared/hook-settings.js', () => realHookSettingsSnapshot);
  mock.module('../../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
  mock.module('../../../src/services/hooks/runtime-selector.js', () => realRuntimeSelectorSnapshot);
});

const baseInput = (over: Record<string, unknown> = {}) => ({
  sessionId: 'session-abc',
  cwd: '/tmp',
  platform: 'claude-code',
  toolName: 'Bash',
  toolInput: { command: 'ls' },
  toolResponse: { stdout: '' },
  ...over,
});

describe('observationHandler — subagent observation filtering (#2736)', () => {
  const codexInput = () => ({
    ...codexAdapter.normalizeInput({
      session_id: 'codex-session',
      cwd: '/tmp',
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'pwd' },
      tool_response: { stdout: '/tmp' },
      tool_use_id: 'call-codex-1',
      agent_id: 'codex-agent-1',
      agent_type: 'explorer',
    }),
    platform: 'codex',
  });

  it('spools native Codex tool IDs and agent attribution for worker ingestion', async () => {
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    await observationHandler.execute(codexInput());

    expect(await spooled()).toHaveLength(1);
    expect((await spooled())[0].payload).toMatchObject({
      contentSessionId: 'codex-session',
      platformSource: 'codex',
      toolUseId: 'call-codex-1',
      agentId: 'codex-agent-1',
      agentType: 'explorer',
    });
  });

  it('keeps a remote Codex observation without probing the local checkout', async () => {
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    const probe = spyOn(gitHead, 'gitHeadFields');
    try {
      await observationHandler.execute({ ...codexInput(), toolTargetIsRemote: true });
      expect(probe).not.toHaveBeenCalled();
      expect(await spooled()).toHaveLength(1);
    } finally {
      probe.mockRestore();
    }
  });

  it('honors subagent filtering for native Codex hook payloads', async () => {
    mockSettings.CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS = 'true';
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    await observationHandler.execute(codexInput());

    expect(await spooled()).toHaveLength(0);
    expect(recordEventLog).toHaveLength(0);
  });

  it('spools a main-session observation for the worker (defaults)', async () => {
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    const result = await observationHandler.execute(baseInput());
    expect(result.continue).toBe(true);
    expect((await spooled()).length).toBe(1);
    expect((await spooled())[0].kind).toBe('observation');
  });

  it('dispatches subagent observations by default (no silent behavior change)', async () => {
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    const result = await observationHandler.execute(
      baseInput({ agentId: 'agent-1', agentType: 'workflow-subagent' })
    );
    expect(result.continue).toBe(true);
    expect((await spooled()).length).toBe(1);
  });

  it('skips ALL subagent observations when CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS=true', async () => {
    mockSettings.CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS = 'true';
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    const result = await observationHandler.execute(
      baseInput({ agentId: 'agent-1', agentType: 'workflow-subagent' })
    );
    expect(result.continue).toBe(true);
    expect(result.exitCode).toBe(0);
    expect((await spooled()).length).toBe(0); // no HTTP round-trip, no provider call
  });

  it('does NOT skip the main session when the global toggle is on', async () => {
    mockSettings.CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS = 'true';
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    const result = await observationHandler.execute(baseInput()); // no agentId
    expect(result.continue).toBe(true);
    expect((await spooled()).length).toBe(1);
  });

  it('does NOT skip an agent-id-only event (transcript-watch / Grok Bot seat) when the global toggle is on', async () => {
    mockSettings.CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS = 'true';
    mockSettings.CLAUDE_MEM_SKIP_AGENT_TYPES = 'workflow-subagent';
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    const result = await observationHandler.execute(baseInput({ agentId: 'grok-seat-7' }));
    expect(result.continue).toBe(true);
    expect((await spooled()).length).toBe(1);
  });

  it('skips only the listed agent_type values', async () => {
    mockSettings.CLAUDE_MEM_SKIP_AGENT_TYPES = 'workflow-subagent,Explore';
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');

    const skipped = await observationHandler.execute(
      baseInput({ agentId: 'a', agentType: 'workflow-subagent' })
    );
    expect(skipped.continue).toBe(true);
    expect((await spooled()).length).toBe(0);

    const kept = await observationHandler.execute(
      baseInput({ agentId: 'b', agentType: 'Plan' })
    );
    expect(kept.continue).toBe(true);
    expect((await spooled()).length).toBe(1);
  });

  // The skip check sits AHEAD of the runtime branch, so it must protect the
  // server runtime too — not just the worker dispatch. These cases would
  // fail if the check were ever moved down into the worker-only branch.
  it('skips before the server runtime branch — recordEvent is never called', async () => {
    mockRuntime = serverRuntime();
    mockSettings.CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS = 'true';
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    const result = await observationHandler.execute(
      baseInput({ agentId: 'agent-1', agentType: 'workflow-subagent' })
    );
    expect(result.continue).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(recordEventLog.length).toBe(0); // never reached the provider via the server runtime
    expect((await spooled()).length).toBe(0);
  });

  it('still records main-session observations on the server runtime', async () => {
    mockRuntime = serverRuntime();
    mockSettings.CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS = 'true';
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    const result = await observationHandler.execute(baseInput()); // no agentId
    expect(result.continue).toBe(true);
    expect(recordEventLog.length).toBe(1);
    expect(recordEventLog[0]?.options).toBeUndefined();
    expect((await spooled()).length).toBe(0);
  });

  it('bounds Codex server observations while preserving the success path', async () => {
    mockRuntime = serverRuntime();
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');

    const result = await observationHandler.execute(baseInput({ platform: 'codex' }));

    expect(result.continue).toBe(true);
    expect(recordEventLog).toHaveLength(1);
    expect(recordEventLog[0]?.options).toEqual({ timeoutMs: 2_000 });
    expect(await spooled()).toHaveLength(0);
  });

  it('falls back to exactly one worker spool entry within the bounded server deadline', async () => {
    mockRuntime = serverRuntime();
    recordEventError = new ServerClientError('timeout', 'server request timed out');
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');

    const result = await observationHandler.execute(baseInput({ platform: 'codex' }));

    expect(result.continue).toBe(true);
    expect(recordEventLog).toHaveLength(1);
    expect(recordEventLog[0]?.options).toEqual({ timeoutMs: 2_000 });
    expect(await spooled()).toHaveLength(1);
  });

  it('keeps <private> tool input out of the INFO log', async () => {
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    await observationHandler.execute(baseInput({ toolInput: { command: 'echo <private>canary</private>' } }));

    expect(loggedDataIn.join('\n')).not.toContain('canary');
  });

  it('honors CLAUDE_MEM_SKIP_TOOLS on the server runtime (worker ingest never sees server events)', async () => {
    mockRuntime = serverRuntime();
    mockSettings.CLAUDE_MEM_SKIP_TOOLS = 'TodoWrite, bash';
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    const result = await observationHandler.execute(baseInput()); // toolName 'Bash'
    expect(result.continue).toBe(true);
    expect(recordEventLog.length).toBe(0);
    expect((await spooled()).length).toBe(0);
  });

  it('leaves out session-memory notes and Kimi bookkeeping on the server runtime, as worker ingest does', async () => {
    mockRuntime = serverRuntime();
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');
    const edit = (file_path: string) => baseInput({ toolName: 'Edit', toolInput: { file_path, old_string: 'a', new_string: 'b' } });

    await observationHandler.execute(edit('/home/me/.claude/projects/p/s/session-memory/summary.md'));
    await observationHandler.execute(baseInput({ platform: 'kimi', toolName: 'TodoList', toolInput: { todos: [] } }));
    expect(recordEventLog).toHaveLength(0);

    await observationHandler.execute(edit('/repo/src/session-memory.ts'));
    await observationHandler.execute(baseInput({ toolName: 'TaskList', toolInput: {} })); // Claude Code's own tool
    expect(recordEventLog).toHaveLength(2);
    expect(await spooled()).toHaveLength(0);
  });

  it('honors CLAUDE_MEM_SKIP_BASH_PATTERNS on the server runtime', async () => {
    mockRuntime = serverRuntime();
    mockSettings.CLAUDE_MEM_SKIP_BASH_PATTERNS = '^(ls|cat)\\b';
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');

    const skipped = await observationHandler.execute(baseInput()); // command 'ls'
    expect(skipped.continue).toBe(true);
    expect(recordEventLog).toHaveLength(0);

    await observationHandler.execute(baseInput({ toolInput: { command: 'git status' } }));
    expect(recordEventLog).toHaveLength(1);
    expect((await spooled()).length).toBe(0);
  });

  it('applies CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT on the server runtime', async () => {
    mockRuntime = serverRuntime();
    mockSettings.CLAUDE_MEM_SKIP_BASH_PATTERNS = '^(ls|cat)\\b';
    mockSettings.CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT = 'true';
    const { observationHandler } = await import('../../../src/cli/handlers/observation.js');

    await observationHandler.execute(baseInput({ toolInput: { command: 'ls && cat a' } }));
    expect(recordEventLog).toHaveLength(0);

    await observationHandler.execute(baseInput({ toolInput: { command: 'cat a && rm -rf b' } }));
    expect(recordEventLog).toHaveLength(1);
  });
});
