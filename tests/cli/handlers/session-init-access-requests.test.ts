import { afterEach, describe, expect, it } from 'bun:test';
import { recordSessionPrompt, sessionInitHandler, setSessionInitDependenciesForTesting } from '../../../src/cli/handlers/session-init.js';
import type { SettingsDefaults } from '../../../src/shared/SettingsDefaultsManager.js';

const REQUEST = '# TeamBrain access requests waiting on the person you work for\n- AJ asked for the claude mem pro repo, for shawn';
let sent: Record<string, unknown> = {};

function answer(accessRequests: unknown, semantic = '') {
  setSessionInitDependenciesForTesting({
    loadFromFileOnce: () => ({ CLAUDE_MEM_SEMANTIC_INJECT: semantic ? 'true' : 'false' }) as unknown as SettingsDefaults,
    resolveRuntimeContext: () => ({ runtime: 'worker' }),
    shouldTrackProject: () => true,
    isWorkerFallback: () => false,
    refreshWindsurfContext: (async () => {}) as never,
    executeWithWorkerFallback: async (path, _method, body) => {
      if (path === '/api/context/semantic') return { context: semantic, count: 1 } as never;
      if (path === '/api/sessions/init') sent = body as Record<string, unknown>;
      return { sessionDbId: 1, promptNumber: 2, accessRequests } as never;
    },
  });
}
const prompt = (platform: string) => ({ sessionId: 's', cwd: '/tmp/acme-web', platform, prompt: 'please carry on with the page we started' });

describe('a TeamBrain access request in the agent\'s context', () => {
  afterEach(() => setSessionInitDependenciesForTesting());

  it('is given to the agent, ahead of recalled memory, and not shown as a message', async () => {
    answer(REQUEST);
    const result = await sessionInitHandler.execute(prompt('claude-code'));
    expect(sent.canAddContext).toBe(true);
    expect(result.hookSpecificOutput).toEqual({ hookEventName: 'UserPromptSubmit', additionalContext: REQUEST });
    expect(result.systemMessage).toBeUndefined();
    answer(REQUEST, 'RECALLED');
    expect((await sessionInitHandler.execute(prompt('claude-code'))).hookSpecificOutput?.additionalContext).toBe(`${REQUEST}\n\nRECALLED`);
  });

  it('adds nothing when there is none, or when the worker sends something else', async () => {
    for (const none of [undefined, '', 7, ['x']]) {
      answer(none);
      expect((await sessionInitHandler.execute(prompt('claude-code'))).hookSpecificOutput).toBeUndefined();
    }
  });

  it('is not asked for where the agent would not read it, so it waits for one that does', async () => {
    answer(undefined);
    await sessionInitHandler.execute(prompt('windsurf'));
    expect(sent.canAddContext).toBeUndefined();
    await recordSessionPrompt(prompt('claude-code'));
    expect(sent.canAddContext).toBeUndefined();
  });
});
