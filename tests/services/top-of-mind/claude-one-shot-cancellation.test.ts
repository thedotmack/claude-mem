// SPDX-License-Identifier: Apache-2.0
// A caller that goes away must stop a Claude question that is already running,
// not only one that has not started: the child would otherwise spend its whole budget.
import { afterAll, afterEach, beforeEach, expect, it, mock } from 'bun:test';

// No SDK process, OAuth refresh, or paid request may run here.
const actualSdk = { ...(await import('@anthropic-ai/claude-agent-sdk')) };
const actualFindClaude = { ...(await import('../../../src/shared/find-claude-executable.js')) };
const actualEnv = { ...(await import('../../../src/shared/EnvManager.js')) };

let childSignal: AbortSignal | undefined;
mock.module('@anthropic-ai/claude-agent-sdk', () => ({
  ...actualSdk,
  query: (input: { options: { abortController: AbortController } }) => {
    const { signal } = input.options.abortController;
    childSignal = signal;
    return (async function* () {
      await new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('child stopped')), { once: true });
      });
    })();
  },
}));
mock.module('../../../src/shared/find-claude-executable.js', () => ({ ...actualFindClaude, findClaudeExecutable: async () => '/mock/claude' }));
mock.module('../../../src/shared/EnvManager.js', () => ({ ...actualEnv, buildIsolatedEnvWithFreshOAuth: async () => ({}) }));

const { askTopOfMindModel } = await import('../../../src/services/top-of-mind/model.js');
const { resetQuotaFallbackStateForTesting } = await import('../../../src/services/worker/provider-dispatch.js');
const { resetQuotaCooldownsForTesting } = await import('../../../src/shared/quota-cooldown.js');

const SETTINGS: Record<string, string> = {
  CLAUDE_MEM_PROVIDER: 'claude',
  CLAUDE_MEM_PROVIDER_BY_SOURCE: '{}',
  CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER: 'off',
  CLAUDE_MEM_OBSERVER_ACCOUNT: '',
};
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const [key, value] of Object.entries(SETTINGS)) { saved[key] = process.env[key]; process.env[key] = value; }
  resetQuotaCooldownsForTesting();
  resetQuotaFallbackStateForTesting();
  childSignal = undefined;
});
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  resetQuotaCooldownsForTesting();
  resetQuotaFallbackStateForTesting();
});
afterAll(() => {
  mock.module('@anthropic-ai/claude-agent-sdk', () => actualSdk);
  mock.module('../../../src/shared/find-claude-executable.js', () => actualFindClaude);
  mock.module('../../../src/shared/EnvManager.js', () => actualEnv);
});

it('stops a running Claude question when the caller goes away', async () => {
  const caller = new AbortController();
  const pending = askTopOfMindModel('question', 60_000, { platformSource: 'claude' }, caller.signal);
  for (let i = 0; i < 100 && !childSignal; i++) await Bun.sleep(5);
  expect(childSignal?.aborted).toBe(false);

  caller.abort();
  // Checked before the call returns: its own cleanup aborts the child too, which would hide a missing link.
  expect(childSignal?.aborted).toBe(true);
  expect(await pending).toBeNull();
});
