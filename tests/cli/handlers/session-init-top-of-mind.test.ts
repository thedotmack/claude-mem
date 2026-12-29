// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'bun:test';
import { sessionInitHandler, setSessionInitDependenciesForTesting } from '../../../src/cli/handlers/session-init.js';
import type { SettingsDefaults } from '../../../src/shared/SettingsDefaultsManager.js';

type Call = { path: string; body: Record<string, unknown> };

async function submit(options: {
  setting?: string;
  topOfMind: (body: Record<string, unknown>) => Promise<unknown>;
  prompt?: string;
  budgetMs?: number;
  initDelayMs?: number;
  platform?: string;
}): Promise<{ context: string; calls: Call[] }> {
  const calls: Call[] = [];
  setSessionInitDependenciesForTesting({
    loadFromFileOnce: () => ({ CLAUDE_MEM_SEMANTIC_INJECT: 'false', CLAUDE_MEM_TOP_OF_MIND: options.setting ?? 'true' }) as unknown as SettingsDefaults,
    resolveRuntimeContext: () => ({ runtime: 'worker' }) as never,
    shouldTrackProject: () => true,
    isWorkerFallback: () => false,
    getSessionInitRequestTimeoutMs: () => options.budgetMs ?? 10_000,
    executeWithWorkerFallback: (async (path: string, _method: string, body: Record<string, unknown>) => {
      calls.push({ path, body });
      if (path === '/api/sessions/init') {
        if (options.initDelayMs) await Bun.sleep(options.initDelayMs);
        return { sessionDbId: 7, promptNumber: 1 };
      }
      if (path === '/api/top-of-mind/ask') return options.topOfMind(body);
      return {};
    }) as never,
  });
  const result = await sessionInitHandler.execute({
    sessionId: 'session-1', cwd: '/tmp/top-of-mind-project', platform: options.platform ?? 'claude-code', prompt: options.prompt ?? 'make a video for the release',
  });
  return { context: result.hookSpecificOutput?.additionalContext ?? '', calls };
}

describe('session-init top of mind step', () => {
  afterEach(() => setSessionInitDependenciesForTesting());

  it('adds the lines the worker answers, and sends the prompt, session and time left', async () => {
    const lines = 'Top of mind for this prompt:\n- Tool (88% fit): Release videos Steps: make-a-video';
    const { context, calls } = await submit({ topOfMind: async () => ({ context: lines, asked: true, shown: [] }) });
    expect(context).toBe(lines);
    const ask = calls.find(call => call.path === '/api/top-of-mind/ask')!;
    expect(ask.body).toMatchObject({ prompt: 'make a video for the release', contentSessionId: 'session-1', platformSource: 'claude', promptNumber: 1 });
    expect(typeof ask.body.project).toBe('string');
    expect(ask.body.budgetMs as number).toBeGreaterThan(0);
    expect(ask.body.budgetMs as number).toBeLessThanOrEqual(10_000);
    // The note gets the room Claude Code's 10,000-character limit leaves, never a fixed cap of its own.
    expect(ask.body.noteMaxChars as number).toBeGreaterThan(0);
    expect(ask.body.noteMaxChars as number).toBeLessThanOrEqual(10_000);
  });

  it('gives a Codex prompt the time a model answer takes, not the 2 s request cap', async () => {
    const { calls } = await submit({ platform: 'codex', topOfMind: async () => ({ context: '' }) });
    expect(calls.find(call => call.path === '/api/top-of-mind/ask')!.body.budgetMs as number).toBeGreaterThan(5_000);
  });

  it('adds nothing when the call fails, times out or answers something else', async () => {
    expect((await submit({ topOfMind: async () => { throw new Error('The operation timed out.'); } })).context).toBe('');
    expect((await submit({ topOfMind: async () => ({ error: 'Not Found' }) })).context).toBe('');
    expect((await submit({ topOfMind: async () => ({ context: '', asked: true, shown: [] }) })).context).toBe('');
  });

  it('asks nothing when the setting is off, for a private prompt, or when the budget is spent', async () => {
    const never = async () => { throw new Error('must not be called'); };
    for (const run of [
      await submit({ setting: 'false', topOfMind: never }),
      await submit({ prompt: '<private>secret plan</private>', topOfMind: never }),
      await submit({ budgetMs: 700, initDelayMs: 300, topOfMind: never }),
    ]) {
      expect(run.calls.some(call => call.path === '/api/top-of-mind/ask')).toBe(false);
      expect(run.context).toBe('');
    }
  });
});
