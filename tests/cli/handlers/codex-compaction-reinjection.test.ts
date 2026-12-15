import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { pendingTimeline } from '../../../src/shared/codex-compaction-gate.js';
import { HookStdoutError } from '../../../src/shared/hook-io.js';
import { contextCacheKeys, writeContextCache } from '../../../src/shared/context-cache.js';
import { getProjectContext } from '../../../src/utils/project-name.js';
import { getEventHandler } from '../../../src/cli/handlers/index.js';
import { observationHandler } from '../../../src/cli/handlers/observation.js';
import { contextHandler } from '../../../src/cli/handlers/context.js';
import { codexAdapter } from '../../../src/cli/adapters/codex.js';
import type { NormalizedHookInput } from '../../../src/cli/types.js';
import { hookCommand } from '../../../src/cli/hook-command.js';
import { resetHookSettingsCacheForTesting } from '../../../src/shared/hook-settings.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { installFakeStdin, restoreStdin } from '../../fake-stdin.js';

// Codex sends the root's session_id on every thread of an agent tree; a
// subagent thread is told apart by agent_id (its own thread id).
const ROOT_SESSION = '019a0000-0000-7000-8000-000000000001';
const SUBAGENT = '019a0000-0000-7000-8000-000000000002';

function codexCompaction(agentId?: string): NormalizedHookInput {
  return {
    sessionId: ROOT_SESSION,
    cwd: process.cwd(),
    platform: 'codex',
    ...(agentId ? { agentId, agentType: 'worker' } : {}),
  };
}

function codexToolCall(agentId?: string): NormalizedHookInput {
  return {
    ...codexCompaction(agentId),
    toolName: 'exec_command',
    toolInput: { cmd: 'ls' },
    toolResponse: 'README.md',
  };
}

function useIsolatedDataDir(): void {
  let dataDir: string;
  const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  beforeEach(() => {
    // hermetic gate markers: never touch the real ~/.claude-mem state dir
    dataDir = mkdtempSync(join(tmpdir(), 'codex-compaction-reinjection-'));
    process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  });
  afterEach(() => {
    if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });
}

describe('Codex PostCompact', () => {
  useIsolatedDataDir();

  it('answers with output Codex accepts: its PostCompact schema allows no additionalContext', async () => {
    const result = await getEventHandler('post-compact').execute(codexCompaction(SUBAGENT));
    expect(codexAdapter.formatOutput(result)).toEqual({ continue: true });
  });
});

describe('Codex PostToolUse after a compaction', () => {
  useIsolatedDataDir();

  const observationResult = { continue: true, suppressOutput: true } as const;
  let observationSpy: ReturnType<typeof spyOn>;
  let contextSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    observationSpy = spyOn(observationHandler, 'execute').mockImplementation(async () => ({ ...observationResult }));
    contextSpy = spyOn(contextHandler, 'execute').mockImplementation(async () => ({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'memory timeline' },
    }));
  });

  afterEach(() => {
    observationSpy.mockRestore();
    contextSpy.mockRestore();
  });

  it('records the tool call and returns the timeline to the subagent thread that compacted, once', async () => {
    await getEventHandler('post-compact').execute(codexCompaction(SUBAGENT));
    const postToolUse = getEventHandler('observation');

    const first = await postToolUse.execute(codexToolCall(SUBAGENT));
    expect(observationSpy).toHaveBeenCalledTimes(1);
    expect(codexAdapter.formatOutput(first)).toEqual({
      continue: true,
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'memory timeline' },
    });

    const second = await postToolUse.execute(codexToolCall(SUBAGENT));
    expect(observationSpy).toHaveBeenCalledTimes(2);
    expect(second).toEqual(observationResult);
    expect(contextSpy).toHaveBeenCalledTimes(1);
  });

  describe('with observer capture off', () => {
    let settingsSpy: ReturnType<typeof spyOn>;
    const realStdoutWrite = process.stdout.write;

    beforeEach(() => {
      resetHookSettingsCacheForTesting();
      settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
        ...SettingsDefaultsManager.getAllDefaults(),
        CLAUDE_MEM_OBSERVER_ENABLED: 'false',
      }));
    });

    afterEach(() => {
      settingsSpy.mockRestore();
      resetHookSettingsCacheForTesting();
      restoreStdin();
      process.stdout.write = realStdoutWrite;
    });

    it('returns the timeline to the thread that compacted and records nothing', async () => {
      await getEventHandler('post-compact').execute(codexCompaction(SUBAGENT));

      const result = await getEventHandler('observation').execute(codexToolCall(SUBAGENT));

      expect(observationSpy).not.toHaveBeenCalled();
      expect(codexAdapter.formatOutput(result)).toEqual({
        continue: true,
        hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'memory timeline' },
      });
    });

    it('does nothing on a thread that has not compacted', async () => {
      const result = await getEventHandler('observation').execute(codexToolCall(SUBAGENT));

      expect(observationSpy).not.toHaveBeenCalled();
      expect(contextSpy).not.toHaveBeenCalled();
      expect(result.continue).toBe(true);
    });

    it.each(['codex', 'codex-cli'])('reaches the handler through hookCommand for %s with capture off', async platform => {
      await getEventHandler('post-compact').execute(codexCompaction());
      installFakeStdin(JSON.stringify({
        session_id: ROOT_SESSION,
        cwd: process.cwd(),
        hook_event_name: 'PostToolUse',
        tool_name: 'exec_command',
        tool_input: { cmd: 'ls' },
        tool_response: 'README.md',
      }));
      const output: string[] = [];
      process.stdout.write = ((chunk: string, callback: () => void): boolean => {
        output.push(String(chunk));
        callback();
        return true;
      }) as typeof process.stdout.write;

      const exitCode = await hookCommand(platform, 'observation', { skipExit: true });

      expect(exitCode).toBe(0);
      expect(observationSpy).not.toHaveBeenCalled();
      expect(output.join('')).toContain('memory timeline');
    });
  });

  it('does not record a review or spend its pending timeline', async () => {
    await getEventHandler('post-compact').execute(codexCompaction());
    const tool = getEventHandler('observation');
    await tool.execute({ ...codexToolCall(), reviewOnly: true });
    expect(observationSpy).not.toHaveBeenCalled();
    expect(contextSpy).not.toHaveBeenCalled();
    expect((await tool.execute(codexToolCall())).hookSpecificOutput?.additionalContext).toBe('memory timeline');
  });

  it('leaves tool calls alone on a thread that has not compacted', async () => {
    const result = await getEventHandler('observation').execute(codexToolCall(SUBAGENT));

    expect(result).toEqual(observationResult);
    expect(contextSpy).not.toHaveBeenCalled();
  });

  it('re-injects only into the thread that compacted, though the tree shares one session id', async () => {
    await getEventHandler('post-compact').execute(codexCompaction(SUBAGENT));
    const postToolUse = getEventHandler('observation');

    expect(await postToolUse.execute(codexToolCall())).toEqual(observationResult);
    expect(contextSpy).not.toHaveBeenCalled();

    const subagentResult = await postToolUse.execute(codexToolCall(SUBAGENT));
    expect(subagentResult.hookSpecificOutput?.additionalContext).toBe('memory timeline');
  });

  it('keeps the plain tool-call result when the timeline comes back empty', async () => {
    contextSpy.mockImplementation(async () => ({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '' },
    }));
    await getEventHandler('post-compact').execute(codexCompaction(SUBAGENT));

    const result = await getEventHandler('observation').execute(codexToolCall(SUBAGENT));

    expect(result).toEqual(observationResult);
  });

  it.each(['empty', 'notice', 'error'])('retains the marker after an %s response and never replays the observation', async failure => {
    contextSpy.mockImplementationOnce(async () => {
      if (failure === 'error') throw new Error('worker down');
      return {
        hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: failure === 'notice' ? 'worker unavailable' : '  ' },
        timelineUnavailable: failure === 'notice',
      };
    });
    await getEventHandler('post-compact').execute(codexCompaction());
    const tool = getEventHandler('observation');
    const run = (toolUseId: string) => tool.execute({ ...codexToolCall(), toolUseId });
    expect(await run('first')).toEqual(observationResult);
    expect((await run('second')).hookSpecificOutput?.additionalContext).toBe('memory timeline');
    expect(await run('third')).toEqual(observationResult);
    expect(contextSpy).toHaveBeenCalledTimes(2);
    expect(observationSpy.mock.calls.map(([input]) => input.toolUseId)).toEqual(['first', 'second', 'third']);
  });

  it('allows only one parallel tool result to deliver a pending timeline', async () => {
    await getEventHandler('post-compact').execute(codexCompaction());
    const tool = getEventHandler('observation');
    const results = await Promise.all([tool.execute(codexToolCall()), tool.execute(codexToolCall())]);
    expect(results.filter(result => result.hookSpecificOutput)).toHaveLength(1);
  });

  it('subtracts observation time and ignores a late read without losing the marker', async () => {
    await getEventHandler('post-compact').execute(codexCompaction());
    const tool = getEventHandler('observation');
    const now = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(now);
    observationSpy.mockImplementationOnce(async () => {
      clock.mockReturnValue(now + 3490);
      return observationResult;
    });
    let finish!: () => void;
    contextSpy.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'too late' } });
    }));
    try {
      expect(await tool.execute(codexToolCall())).toEqual(observationResult);
      expect(contextSpy.mock.calls[0][0].hookDeadlineAt).toBe(now + 3500);
      finish();
    } finally {
      clock.mockRestore();
    }
    expect((await tool.execute(codexToolCall())).hookSpecificOutput?.additionalContext).toBe('memory timeline');
  });

  it('passes the worker-outage notice along with the timeline', async () => {
    contextSpy.mockImplementation(async () => ({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'memory instructions' },
      systemMessage: 'claude-mem worker is unavailable',
    }));
    await getEventHandler('post-compact').execute(codexCompaction(SUBAGENT));

    const result = await getEventHandler('observation').execute(codexToolCall(SUBAGENT));

    expect(codexAdapter.formatOutput(result)).toEqual({
      continue: true,
      systemMessage: 'claude-mem worker is unavailable',
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'memory instructions' },
    });
  });

  it('still passes the worker-outage notice on when there is no timeline to return', async () => {
    // Memory instructions off and the worker down: the context hook has already
    // marked the session's one outage notice as shown, so dropping it loses it.
    contextSpy.mockImplementation(async () => ({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '' },
      systemMessage: 'claude-mem worker is unavailable',
    }));
    await getEventHandler('post-compact').execute(codexCompaction(SUBAGENT));

    const result = await getEventHandler('observation').execute(codexToolCall(SUBAGENT));

    expect(codexAdapter.formatOutput(result)).toEqual({
      continue: true,
      systemMessage: 'claude-mem worker is unavailable',
    });
  });

  it('only re-injects on Codex', async () => {
    await getEventHandler('post-compact').execute(codexCompaction());

    const otherPlatform = await getEventHandler('observation').execute({ ...codexToolCall(), platform: 'claude-code' });

    expect(otherPlatform).toEqual(observationResult);
    expect(contextSpy).not.toHaveBeenCalled();
  });
});

describe('Codex SessionStart after a compaction', () => {
  useIsolatedDataDir();

  const originalInternalFlag = process.env.CLAUDE_MEM_INTERNAL;
  afterEach(() => {
    if (originalInternalFlag === undefined) delete process.env.CLAUDE_MEM_INTERNAL;
    else process.env.CLAUDE_MEM_INTERNAL = originalInternalFlag;
  });

  it('keeps the root marker after an empty SessionStart', async () => {
    // Untracked cwd: the real context handler returns before any worker call.
    process.env.CLAUDE_MEM_INTERNAL = '1';
    const observationSpy = spyOn(observationHandler, 'execute').mockImplementation(async () => ({ continue: true }));

    try {
      await getEventHandler('post-compact').execute(codexCompaction());
      await getEventHandler('context').execute(codexCompaction());
      const contextSpy = spyOn(contextHandler, 'execute');

      try {
        await getEventHandler('observation').execute(codexToolCall());
        expect(contextSpy).toHaveBeenCalledTimes(1);
      } finally {
        contextSpy.mockRestore();
      }
    } finally {
      observationSpy.mockRestore();
    }
  });
});

describe('Codex compaction with the real worker client', () => {
  useIsolatedDataDir();
  for (const event of ['context', 'observation'] as const) {
    const cases = [401, 403, 404, 503, 200].flatMap(status => [false, true].map(cached => ({ status, cached })));
    it.each(cases)(`${event} only acknowledges HTTP success (status $status, cached $cached)`, async ({ status, cached }) => {
      const observation = spyOn(observationHandler, 'execute').mockResolvedValue({ continue: true });
      resetHookSettingsCacheForTesting();
      const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
        ...SettingsDefaultsManager.getAllDefaults(), CLAUDE_MEM_COMPACTION_NOTE_ENABLED: 'true',
        CLAUDE_MEM_BRANCH_SCOPED_MEMORY: 'false', CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: 'false',
        CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT: 'false',
      }));
      const cwd = process.env.CLAUDE_MEM_DATA_DIR!;
      if (cached) writeContextCache(contextCacheKeys(getProjectContext(cwd).allProjects, 'codex', false, cwd), 'cached timeline', Date.now());
      let requests = 0;
      const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async input => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === '/api/ready') return new Response('event: phase\ndata: {"phase":"ready"}\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        });
        if (url.pathname === '/api/context/inject') {
          requests++;
          return new Response(status === 200 ? 'usable timeline' : 'Forbidden', { status });
        }
        return Response.json({ status: 'ok' });
      });
      try {
        await getEventHandler('post-compact').execute(codexCompaction());
        const result = await getEventHandler(event).execute({ ...codexToolCall(), cwd, sessionSource: 'compact' });
        expect(requests).toBe(1);
        if (cached && status !== 200 && event === 'context') expect(result.hookSpecificOutput?.additionalContext).toContain('cached timeline');
        if (event === 'observation') expect(JSON.stringify(result)).not.toContain('cached timeline');
        expect(JSON.stringify(result)).not.toContain('Forbidden');
        expect(Boolean(result.hookSpecificOutput?.additionalContext?.includes('usable timeline'))).toBe(status === 200);
        expect(Boolean(pendingTimeline(ROOT_SESSION, undefined))).toBe(status !== 200);
      } finally {
        fetchSpy.mockRestore();
        settings.mockRestore();
        resetHookSettingsCacheForTesting();
        observation.mockRestore();
      }
    });
  }

  it.each(['success', 'EPIPE', 'timeout'])('settles the same generation after stdout %s without a second send', async outcome => {
    const worker = await import('../../../src/shared/worker-utils.js');
    const transport = spyOn(worker, 'workerHttpRequest').mockResolvedValue(new Response('{}'));
    const context = spyOn(contextHandler, 'execute').mockImplementation(async () => {
      if (outcome === 'timeout') await Bun.sleep(3_150);
      return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'pending timeline' } };
    });
    const write = process.stdout.write;
    const output: string[] = [];
    let lateCallback: (() => void) | undefined;
    let competingDelivery: boolean | undefined;
    try {
      await getEventHandler('post-compact').execute(codexCompaction());
      const original = pendingTimeline(ROOT_SESSION, undefined)!;
      installFakeStdin(JSON.stringify({ session_id: ROOT_SESSION, cwd: process.cwd(), hook_event_name: 'PostToolUse',
        tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: 'README.md' }));
      process.stdout.write = ((chunk: string, callback: (error?: Error) => void) => {
        output.push(String(chunk));
        competingDelivery = original();
        if (outcome === 'timeout') lateCallback = callback;
        else if (outcome === 'EPIPE') callback(Object.assign(new Error('pipe closed'), { code: 'EPIPE' }));
        else callback();
        return false;
      }) as typeof process.stdout.write;
      const started = performance.now();
      const command = hookCommand('codex-cli', 'observation', { skipExit: true });
      if (outcome === 'EPIPE') await expect(command).rejects.toBeInstanceOf(HookStdoutError);
      else expect(await command).toBe(0);
      expect(performance.now() - started).toBeLessThan(5_000);
      expect(output).toHaveLength(1);
      expect(output[0]).toContain('pending timeline');
      expect(transport).toHaveBeenCalledTimes(1);
      expect(competingDelivery).toBe(false);
      lateCallback?.();
      expect(original()).toBe(outcome !== 'success');
      expect(pendingTimeline(ROOT_SESSION, undefined)).toBeUndefined();
    } finally {
      process.stdout.write = write;
      restoreStdin();
      context.mockRestore();
      transport.mockRestore();
    }
  }, 8_000);

  it('bounds codex-cli settlement even when the live transport ignores the configured timeout', async () => {
    const worker = await import('../../../src/shared/worker-utils.js');
    const { HookSpool } = await import('../../../src/shared/hook-spool.js');
    const { settleHookSpoolNudges } = await import('../../../src/cli/spool-hook-event.js');
    const oldTimeout = process.env.CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS;
    process.env.CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS = '7000';
    const write = process.stdout.write;
    const output: string[] = [];
    let finish!: () => void;
    const transport = spyOn(worker, 'workerHttpRequest').mockImplementation(() => new Promise(resolve => {
      finish = () => resolve(new Response('late'));
    }));
    const context = spyOn(contextHandler, 'execute').mockImplementation(async () => {
      await Bun.sleep(150);
      return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'usable timeline' } };
    });
    try {
      await getEventHandler('post-compact').execute(codexCompaction());
      installFakeStdin(JSON.stringify({ session_id: ROOT_SESSION, cwd: process.cwd(), hook_event_name: 'PostToolUse',
        tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: 'README.md' }));
      process.stdout.write = ((chunk: string, callback: () => void) => {
        output.push(String(chunk)); callback(); return true;
      }) as typeof process.stdout.write;
      const started = performance.now();
      expect(await hookCommand('codex-cli', 'observation', { skipExit: true })).toBe(0);
      expect(performance.now() - started).toBeLessThan(5_000);
      expect(output.join('')).toContain('usable timeline');
      expect(transport).toHaveBeenCalledTimes(1);
      const options = transport.mock.calls[0][1]!;
      expect(options.timeoutMs).toBeGreaterThan(0);
      expect(options.timeoutMs).toBeLessThanOrEqual(3_500);
      expect(options.idleTimeoutMs).toBe(options.timeoutMs);
      expect(new HookSpool().hasEntries()).toBe(false);
    } finally {
      process.stdout.write = write;
      restoreStdin();
      finish?.();
      await settleHookSpoolNudges();
      context.mockRestore();
      transport.mockRestore();
      if (oldTimeout === undefined) delete process.env.CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS;
      else process.env.CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS = oldTimeout;
    }
  }, 8_000);
});
