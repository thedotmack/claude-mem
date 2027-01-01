import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as realRuntimeSelector from '../../../src/services/hooks/runtime-selector.js';
import * as realWorkerUtils from '../../../src/shared/worker-utils.js';

const realRuntimeSelectorSnapshot = { ...realRuntimeSelector };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };

const workerCallLog: Array<{ path: string; method: string; body: unknown; options: unknown }> = [];
const nudgeLog: string[] = [];
let useServerRuntime = false;

// SessionEnd spools and exits: any awaited worker call is a regression.
mock.module('../../../src/shared/worker-utils.js', () => ({
  ...realWorkerUtilsSnapshot,
  executeWithWorkerFallback: async (path: string, method: string, body: unknown, options: unknown) => {
    workerCallLog.push({ path, method, body, options });
    return { status: 'accepted' };
  },
  ensureWorkerRunning: async () => {
    workerCallLog.push({ path: 'ensureWorkerRunning', method: '', body: null, options: null });
    return true;
  },
  workerHttpRequest: (path: string) => {
    nudgeLog.push(path);
    return Promise.resolve(new Response('{"status":"draining"}', { status: 202 }));
  },
}));

mock.module('../../../src/services/hooks/runtime-selector.js', () => ({
  ...realRuntimeSelectorSnapshot,
  resolveRuntimeContext: () => useServerRuntime
    ? { runtime: 'server', projectId: 'server-project', serverBaseUrl: 'http://server.test', client: {} }
    : { runtime: 'worker' },
}));

import * as liveObserver from '../../../src/cli/live-observer-event.js';
import { claudeCodeAdapter } from '../../../src/cli/adapters/claude-code.js';
import { logger } from '../../../src/utils/logger.js';
import { OBSERVER_SESSIONS_DIR } from '../../../src/shared/paths.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../../helpers/temp-hook-spool.js';

let loggerSpies: ReturnType<typeof spyOn>[] = [];
let tempSpool: ReturnType<typeof useTempHookSpoolDataDir>;

beforeEach(() => {
  tempSpool = useTempHookSpoolDataDir();
  workerCallLog.length = 0;
  nudgeLog.length = 0;
  useServerRuntime = false;
  loggerSpies = [
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  loggerSpies.forEach(spy => spy.mockRestore());
  tempSpool.restore();
});

afterAll(() => {
  mock.module('../../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
  mock.module('../../../src/services/hooks/runtime-selector.js', () => realRuntimeSelectorSnapshot);
});

describe('sessionEndHandler', () => {
  it('spools the normalized SessionEnd and nudges the worker without awaiting it', async () => {
    const { sessionEndHandler } = await import('../../../src/cli/handlers/session-end.js');
    const input = claudeCodeAdapter.normalizeInput({
      session_id: 'session-end-123',
      cwd: '/tmp/session-end-project',
      reason: 'logout',
    });
    input.platform = 'claude-code';

    const result = await sessionEndHandler.execute(input);

    expect(result.continue).toBe(true);
    expect(result.suppressOutput).toBe(true);
    expect(workerCallLog).toHaveLength(0);
    expect(nudgeLog).toEqual(['/api/spool/nudge']);
    expect(await spooledEntries()).toEqual([{
      kind: 'session_end',
      payload: { contentSessionId: 'session-end-123', platformSource: 'claude' },
      enqueuedAtEpochMs: expect.any(Number),
    }]);
  });

  it('keeps one idempotent entry when SessionEnd is delivered twice', async () => {
    const { sessionEndHandler } = await import('../../../src/cli/handlers/session-end.js');
    const input = { sessionId: 'session-end-twice', cwd: '/tmp/p', platform: 'claude-code', reason: 'other' };

    await sessionEndHandler.execute(input);
    await sessionEndHandler.execute({ ...input, reason: 'logout' });

    expect(workerCallLog).toHaveLength(0);
    expect(await spooledEntries('session_end')).toHaveLength(1);
  });

  it('does not call the worker in server runtime', async () => {
    const { sessionEndHandler } = await import('../../../src/cli/handlers/session-end.js');
    useServerRuntime = true;

    const result = await sessionEndHandler.execute({
      sessionId: 'server-session-end',
      cwd: '/tmp/session-end-project',
      platform: 'claude-code',
      reason: 'other',
    });

    expect(result.continue).toBe(true);
    expect(result.suppressOutput).toBe(true);
    expect(workerCallLog).toHaveLength(0);
    expect(await spooledEntries()).toHaveLength(0);
  });

  it('does not spool a SessionEnd from an untracked session that was never registered', async () => {
    const { sessionEndHandler } = await import('../../../src/cli/handlers/session-end.js');

    const observerResult = await sessionEndHandler.execute({
      sessionId: 'observer-session-end',
      cwd: OBSERVER_SESSIONS_DIR,
      platform: 'claude-code',
      reason: 'other',
    });

    const originalInternalFlag = process.env.CLAUDE_MEM_INTERNAL;
    process.env.CLAUDE_MEM_INTERNAL = '1';
    try {
      // The observer subprocess runs with CLAUDE_MEM_INTERNAL=1; its hook payload may carry no cwd.
      await sessionEndHandler.execute({ sessionId: 'internal-session-end', cwd: '', platform: 'claude-code', reason: 'other' });
    } finally {
      if (originalInternalFlag === undefined) delete process.env.CLAUDE_MEM_INTERNAL;
      else process.env.CLAUDE_MEM_INTERNAL = originalInternalFlag;
    }

    expect(observerResult.continue).toBe(true);
    expect(observerResult.suppressOutput).toBe(true);
    expect(await spooledEntries('session_end')).toHaveLength(0);
    expect(nudgeLog).toHaveLength(0);
  });

  describe('the last turn of `claude -p`', () => {
    // Claude Code cancels the background Stop hook when `claude -p` exits.
    const saved = { entrypoint: process.env.CLAUDE_CODE_ENTRYPOINT, disabled: process.env.CLAUDE_MEM_DISABLE_SUMMARY };
    const restore = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
    let folder: string;

    beforeEach(() => {
      folder = mkdtempSync(join(tmpdir(), 'claude-mem-headless-end-'));
      process.env.CLAUDE_CODE_ENTRYPOINT = 'sdk-cli';
      delete process.env.CLAUDE_MEM_DISABLE_SUMMARY;
    });
    afterEach(() => {
      restore('CLAUDE_CODE_ENTRYPOINT', saved.entrypoint);
      restore('CLAUDE_MEM_DISABLE_SUMMARY', saved.disabled);
      rmSync(folder, { recursive: true, force: true });
    });

    const reply = { type: 'assistant', timestamp: new Date().toISOString(),
      message: { role: 'assistant', model: 'claude-sonnet-5-6', content: [{ type: 'text', text: 'Fixed the login.' }] } };
    const endAfter = async ({ last = reply as Record<string, unknown>, prompt = 'Fix the login' } = {}) => {
      const { sessionEndHandler } = await import('../../../src/cli/handlers/session-end.js');
      const transcriptPath = join(folder, 'session.jsonl');
      const asked = { type: 'user', promptId: 'prompt-1', message: { role: 'user', content: prompt } };
      writeFileSync(transcriptPath, [asked, last].map(line => JSON.stringify(line)).join('\n'));
      const input = claudeCodeAdapter.normalizeInput({
        session_id: 'headless', cwd: folder, reason: 'other', prompt_id: 'prompt-2', transcript_path: transcriptPath,
      });
      input.platform = 'claude-code';
      await sessionEndHandler.execute(input);
      const entries = await spooledEntries();
      return { kinds: entries.map(entry => entry.kind).sort(), summary: entries.find(entry => entry.kind === 'summarize')?.payload };
    };

    it('is summarized, and the session still ends', async () => {
      const { kinds, summary } = await endAfter();
      expect(kinds).toEqual(['session_end', 'summarize']);
      expect(summary).toMatchObject({ contentSessionId: 'headless', lastAssistantMessage: 'Fixed the login.', fromSessionEnd: true });
    });

    it('waits for the request: writing the output can end the process once Claude Code is gone', async () => {
      let delivered = () => {};
      const settle = spyOn(liveObserver, 'settleLiveObserverEvents').mockImplementation(() => new Promise(resolve => { delivered = resolve; }));
      try {
        let ended = false;
        const end = endAfter().then(() => { ended = true; });
        await Bun.sleep(50);
        expect(ended).toBe(false);
        delivered();
        await end;
      } finally {
        settle.mockRestore();
      }
    });

    for (const [what, last] of [
      ['a reply that Stop had time to report', { ...reply, timestamp: new Date(Date.now() - 20_000).toISOString() }],
      ['an API error', { ...reply, isApiErrorMessage: true }],
      ['a tool call with words beside it', { ...reply, message: { ...reply.message, content: [...reply.message.content, { type: 'tool_use', id: 't', name: 'Read', input: {} }] } }],
      ['a row without content', { ...reply, message: { ...reply.message, content: [] } }],
      ['a tool call at --max-turns', { ...reply, message: { ...reply.message, content: [{ type: 'tool_use', id: 't', name: 'Read', input: {} }] } }],
    ] as const) {
      it(`is not summarized again after ${what}`, async () => {
        expect((await endAfter({ last })).kinds).toEqual(['session_end']);
      });
    }

    it('sends nothing when the newest prompt was entirely private, also if the hook names another one', async () => {
      expect((await endAfter({ prompt: '<private>Fix the login</private>' })).kinds).toEqual(['session_end']);
    });

    it('is left to the Stop hook in a terminal session', async () => {
      process.env.CLAUDE_CODE_ENTRYPOINT = 'cli';
      expect((await endAfter()).kinds).toEqual(['session_end']);
    });

    it('honors CLAUDE_MEM_DISABLE_SUMMARY', async () => {
      process.env.CLAUDE_MEM_DISABLE_SUMMARY = '1';
      expect((await endAfter()).kinds).toEqual(['session_end']);
    });
  });
});
