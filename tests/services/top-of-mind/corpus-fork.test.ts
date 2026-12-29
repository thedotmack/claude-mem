// SPDX-License-Identifier: Apache-2.0
// The Claude path forks each question from the primed corpus session: the exact
// options, the same config folder, cwd, system text, model, thinking and cache
// lifetime for prime and fork, the whole corpus as one one-shot before a head exists, and a
// stale head on a resume error. No SDK process, OAuth refresh or paid request runs.
import { afterAll, afterEach, beforeEach, expect, it, mock } from 'bun:test';

const actualSdk = { ...(await import('@anthropic-ai/claude-agent-sdk')) };
const actualFindClaude = { ...(await import('../../../src/shared/find-claude-executable.js')) };
const actualEnv = { ...(await import('../../../src/shared/EnvManager.js')) };

type Call = { prompt: string; options: Record<string, any> };
let calls: Call[] = [];
let reply: (call: Call) => Array<Record<string, unknown>> = () => [];
mock.module('@anthropic-ai/claude-agent-sdk', () => ({
  ...actualSdk,
  query: (input: { prompt: string; options: Record<string, any> }) => {
    const call = { prompt: input.prompt, options: input.options };
    calls.push(call);
    const messages = reply(call);
    return (async function* () { for (const message of messages) yield message; })();
  },
}));
mock.module('../../../src/shared/find-claude-executable.js', () => ({ ...actualFindClaude, findClaudeExecutable: async () => '/mock/claude' }));
mock.module('../../../src/shared/EnvManager.js', () => ({
  ...actualEnv, buildIsolatedEnvWithFreshOAuth: async () => ({ CLAUDE_CODE_PROMPT_CACHE_TTL: '5m', CLAUDE_CONFIG_DIR: '/cfg' }),
}));

const { askTopOfMindModel } = await import('../../../src/services/top-of-mind/model.js');
const { TOP_OF_MIND_CORPUS_SYSTEM_PROMPT } = await import('../../../src/services/top-of-mind/corpus.js');
const { TopOfMindCorpusService } = await import('../../../src/services/top-of-mind/corpus-session.js');
const { SessionStore } = await import('../../../src/services/sqlite/SessionStore.js');
const { markTopOfMind } = await import('../../../src/services/top-of-mind/top-of-mind.js');
const { resetQuotaFallbackStateForTesting } = await import('../../../src/services/worker/provider-dispatch.js');
const { resetQuotaCooldownsForTesting } = await import('../../../src/shared/quota-cooldown.js');
const { mkdtempSync, rmSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');

const SETTINGS: Record<string, string> = {
  CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_PROVIDER_BY_SOURCE: '{}', CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER: 'off', CLAUDE_MEM_OBSERVER_ACCOUNT: '',
};
const saved: Record<string, string | undefined> = {};
let dir: string;
let store: InstanceType<typeof SessionStore>;
let service: InstanceType<typeof TopOfMindCorpusService>;

const answer = (text: string, sessionId: string, extra: Record<string, unknown> = {}) => [
  { type: 'assistant', message: { content: [{ type: 'text', text }] } },
  { type: 'result', subtype: 'success', is_error: false, session_id: sessionId,
    usage: { input_tokens: 40, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 }, ttft_ms: 700, ...extra },
];

beforeEach(() => {
  for (const [key, value] of Object.entries(SETTINGS)) { saved[key] = process.env[key]; process.env[key] = value; }
  resetQuotaCooldownsForTesting();
  resetQuotaFallbackStateForTesting();
  calls = [];
  dir = mkdtempSync(join(tmpdir(), 'tom-fork-'));
  store = new SessionStore(':memory:', { syncOpsEnabled: false });
  store.setLocalSyncDeviceId('device-a');
  markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan it' });
  service = new TopOfMindCorpusService({ db: () => store.db, localDeviceId: () => 'device-a', path: join(dir, 'corpus.json') });
});
afterEach(() => {
  service.stop();
  store.close();
  rmSync(dir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  resetQuotaCooldownsForTesting();
  resetQuotaFallbackStateForTesting();
});
afterAll(() => {
  mock.module('@anthropic-ai/claude-agent-sdk', () => actualSdk);
  mock.module('../../../src/shared/find-claude-executable.js', () => actualFindClaude);
  mock.module('../../../src/shared/EnvManager.js', () => actualEnv);
});

const corpusQuestion = () => {
  const snapshot = service.snapshot();
  return { prefix: snapshot.prefix, entryCount: snapshot.entryCount, prefixHash: 'hash', tail: 'TAIL', service };
};

it('asks the whole corpus before a head exists, primes off the prompt path, then forks with the same options', async () => {
  await service.runNow();
  reply = call => call.options.resume ? answer('{"matches":[],"miss":""}', 'fork-x') : answer(call.prompt.endsWith('Reply OK.') ? 'OK' : '{"matches":[]}', 'head-1');

  const first = await askTopOfMindModel('SHORT', 5_000, { platformSource: 'claude' }, undefined, corpusQuestion());
  expect(first).toMatchObject({ path: 'one_shot', reason: 'no_head', answer: '{"matches":[]}', provider: 'claude_plan' });
  // Never the short list: the corpus of full observations is the one-shot's system text, the tail its prompt.
  expect(calls.some(call => call.prompt === 'SHORT')).toBe(false);
  expect(calls.some(call => call.prompt === 'TAIL' && !call.options.resume && call.options.persistSession === false
    && call.options.systemPrompt === `${TOP_OF_MIND_CORPUS_SYSTEM_PROMPT}\n\n${service.snapshot().prefix}`)).toBe(true);
  for (let i = 0; i < 400 && Object.keys(service.current().heads).length === 0; i++) await Bun.sleep(5);
  const prime = calls.find(call => call.prompt.endsWith('Reply OK.'))!;
  expect(prime.options).toMatchObject({ maxTurns: 1, persistSession: true, systemPrompt: TOP_OF_MIND_CORPUS_SYSTEM_PROMPT });
  expect(prime.options.resume).toBeUndefined();

  const forked = await askTopOfMindModel('SHORT', 5_000, { platformSource: 'claude' }, undefined, corpusQuestion());
  expect(forked).toMatchObject({ path: 'fork', answer: '{"matches":[],"miss":""}', usage: { cacheReadTokens: 9000, ttftMs: 700 } });
  const fork = calls.at(-1)!;
  expect(fork.prompt).toBe('TAIL');
  expect(fork.options).toMatchObject({ resume: 'head-1', forkSession: true, persistSession: false, maxTurns: 1 });
  for (const key of ['cwd', 'model', 'systemPrompt', 'thinking', 'settings'] as const) expect(fork.options[key]).toEqual(prime.options[key]);
  expect(JSON.parse(fork.options.settings).promptCacheTtl).toBe('1h');
  // The env override would beat the settings: it is taken out, and the config folder is the same one.
  expect(fork.options.env.CLAUDE_CODE_PROMPT_CACHE_TTL).toBeUndefined();
  expect(fork.options.env.CLAUDE_CONFIG_DIR).toBe(prime.options.env.CLAUDE_CONFIG_DIR);
});

it('marks the head stale on a resume error, shows nothing, and primes again', async () => {
  await service.runNow();
  let fail = true;
  reply = call => {
    if (call.options.resume && fail) {
      fail = false;
      return [{ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 'x', errors: ['No conversation found with session ID: head-1'] }];
    }
    return answer(call.prompt.endsWith('Reply OK.') ? 'OK' : '{"matches":[]}', call.options.resume ? 'fork' : `head-${calls.length}`);
  };
  await askTopOfMindModel('SHORT', 5_000, { platformSource: 'claude' }, undefined, corpusQuestion());
  for (let i = 0; i < 200 && calls.length < 2; i++) await Bun.sleep(5);
  await service.runNow();
  const failed = await askTopOfMindModel('SHORT', 5_000, { platformSource: 'claude' }, undefined, corpusQuestion());
  expect(failed).toMatchObject({ answer: null, path: 'fork', reason: 'fork_failed' });
  await service.runNow();
  const primes = calls.filter(call => call.prompt.endsWith('Reply OK.') && !call.options.resume);
  expect(primes.length).toBe(2);
});

