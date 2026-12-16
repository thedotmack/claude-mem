import { afterEach, describe, expect, it } from 'bun:test';
import { sessionInitHandler, setSessionInitDependenciesForTesting } from '../../../src/cli/handlers/session-init.js';
import type { SettingsDefaults } from '../../../src/shared/SettingsDefaultsManager.js';

let sent: Record<string, unknown> = {};
async function submit(platform: string, teamAppAsks?: string[]) {
  setSessionInitDependenciesForTesting({
    loadFromFileOnce: () => ({ CLAUDE_MEM_SEMANTIC_INJECT: 'false' }) as unknown as SettingsDefaults,
    resolveRuntimeContext: () => ({ runtime: 'worker' }),
    shouldTrackProject: () => true,
    isWorkerFallback: () => false,
    executeWithWorkerFallback: async (_path, _method, body) => {
      sent = body as Record<string, unknown>;
      return { sessionDbId: 1, promptNumber: 1, teamAppAsks } as never;
    },
  });
  return sessionInitHandler.execute({ sessionId: 's', cwd: '/tmp/acme-web', platform, prompt: 'hello there' });
}

describe('asking about an app first used in a shared folder', () => {
  afterEach(() => setSessionInitDependenciesForTesting());

  it('names the app and folder to the person, says nothing is shared yet, and links the page', async () => {
    const result = await submit('claude-code', ['Granola']);
    expect(sent.canNotify).toBe(true);
    expect(result.systemMessage).toMatch(/you used Granola in acme-web, .*Nothing from it is saved or shared there until you choose: http:\/\/localhost:\d+\/\?view=teambrain$/);
    expect(result.hookSpecificOutput).toBeUndefined();
  });

  it('is silent when there is nothing to ask', async () => {
    expect((await submit('claude-code')).systemMessage).toBeUndefined();
  });

  it('leaves the question waiting on a host that would not show it', async () => {
    await submit('cursor');
    expect(sent.canNotify).toBeUndefined();
  });
});
