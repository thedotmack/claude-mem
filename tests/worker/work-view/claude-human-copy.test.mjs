import { afterAll, afterEach, beforeEach, mock, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Replace the external SDK and credential lookup only. Never start a real CLI or read an account in tests.
const sdk = { ...await import('@anthropic-ai/claude-agent-sdk') };
const executable = { ...await import('../../../src/shared/find-claude-executable.js') };
const environment = { ...await import('../../../src/shared/EnvManager.js') };
const quota = { ...await import('../../../src/shared/quota-cooldown.js') };
const input = { original: { text: 'Prepare a garden plan' }, workstreams: [] };
const copy = { title: 'Plan a garden', summary: 'The sketch is ready.', next: '', workstreams: [] };
const usage = { input_tokens: 64, output_tokens: 25 };
const calls = [];
let env, reply, sdkError, onHold, storedExpiresAt, lookups;
mock.module('@anthropic-ai/claude-agent-sdk', () => ({
  ...sdk,
  query: async function* (call) {
    calls.push(call);
    yield { type: 'assistant', error: sdkError, message: { model: 'served-model', content: [{ type: 'text', text: JSON.stringify(copy) }] } };
    yield reply;
  },
}));
mock.module('../../../src/shared/find-claude-executable.js', () => ({ ...executable, findClaudeExecutable: async () => '/mock/claude' }));
mock.module('../../../src/shared/quota-cooldown.js', () => ({
  ...quota, isQuotaCooldownHolding: provider => onHold && provider === 'claude',
}));
mock.module('../../../src/shared/EnvManager.js', () => ({
  ...environment,
  buildIsolatedEnvWithFreshOAuth: async (includeCredentials, options) => {
    assert.equal(includeCredentials, true);
    assert.equal(options.standIn, 'subscription');
    lookups++;
    if (!env) options.onUnusableLogin('private diagnostic');
    else if (!env.CLAUDE_CODE_OAUTH_TOKEN) options.onCliRefresh?.(storedExpiresAt);
    return env ?? {};
  },
}));
afterAll(() => {
  mock.module('@anthropic-ai/claude-agent-sdk', () => sdk);
  mock.module('../../../src/shared/find-claude-executable.js', () => executable);
  mock.module('../../../src/shared/EnvManager.js', () => environment);
  mock.module('../../../src/shared/quota-cooldown.js', () => quota);
});

const { configuredHumanCopyProvider } = await import('../../../src/services/worker/http/routes/WorkViewRoutes.js');
const { validateSettings } = await import('../../../src/services/worker/http/routes/settings-validation.js');
const { HumanCopyWorker } = await import('../../../src/services/work-view/human-copy-worker.mjs');
const { logger } = await import('../../../src/utils/logger.js');
const directory = mkdtempSync(join(tmpdir(), 'card-provider-'));
const settingsPath = join(directory, 'settings.json');
const settings = {
  CLAUDE_CODE_PATH: process.execPath,
  CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_MODEL: 'observer-model',
  CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER: 'claude', CLAUDE_MEM_WORK_VIEW_COPY_MODEL: '',
  CLAUDE_MEM_OBSERVER_THINKING: 'adaptive', CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT: '',
};
const save = changes => writeFileSync(settingsPath, JSON.stringify({ ...settings, ...changes }));
const previous = new Map();
beforeEach(() => {
  for (const key of Object.keys(settings)) { previous.set(key, process.env[key]); delete process.env[key]; }
  previous.set('CLAUDE_CODE_OAUTH_TOKEN', process.env.CLAUDE_CODE_OAUTH_TOKEN);
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'fixture-login';
  calls.length = 0;
  sdkError = undefined;
  onHold = false;
  storedExpiresAt = 1000;
  lookups = 0;
  env = { CLAUDE_MEM_INTERNAL: '1' };
  reply = { type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(copy), usage };
  save({});
});
afterEach(() => {
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

test('Claude card summaries require explicit selection, including with a Claude observer', () => {
  assert.equal(validateSettings({ CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER: 'claude' }).valid, true);
  const invalid = validateSettings({ CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER: 'unknown' });
  assert.match(invalid.error, /empty.*claude.*openrouter.*openai-compatible.*off/);
  const provider = configuredHumanCopyProvider(settingsPath);
  for (const choice of ['', 'off']) {
    save({ CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER: choice });
    assert.equal(provider.isAvailable(), false);
  }
  save({});
  assert.equal(provider.isAvailable(), true);
  assert.equal(calls.length, 0);
});

test('the selected Claude model gets one isolated turn without thinking and returns validated card copy', async () => {
  const provider = configuredHumanCopyProvider(settingsPath);
  const key = provider.getConfigKey();
  const result = await provider(input);
  assert.deepEqual(result.output, copy);
  assert.equal(result.model, 'served-model');
  assert.deepEqual(result.usage, usage);
  assert.equal(calls.length, 1);
  const { prompt, options } = calls[0];
  assert.deepEqual(JSON.parse(prompt), input);
  assert.match(options.systemPrompt, /untrusted source data/);
  assert.equal(options.model, 'observer-model');
  assert.deepEqual(options.thinking, { type: 'disabled' });
  assert.equal(options.effort, undefined);
  assert.equal(options.persistSession, false);
  assert.equal(options.maxTurns, 1);
  assert.equal(options.permissionMode, 'dontAsk');
  assert.deepEqual(options.tools, []);
  assert.deepEqual(options.settingSources, []);
  assert.equal(options.strictMcpConfig, true);
  assert.equal(options.abortController.signal.aborted, true);

  save({ CLAUDE_MEM_WORK_VIEW_COPY_MODEL: 'card-model', CLAUDE_MEM_PROVIDER: 'codex' });
  assert.notEqual(provider.getConfigKey(), key);
  const worker = new HumanCopyWorker({ provider, quietMs: 0 });
  try {
    const view = { humanRequests: [{ id: 'garden', ...input }] };
    worker.observe(view);
    for (let n = 0; worker.status().generating && n < 100; n++) await Bun.sleep(2);
    assert.equal(calls[1].options.model, 'card-model');
    assert.equal(worker.observe(view).humanRequests[0].humanCopy.title, copy.title);
  } finally { worker.close(); }
});

test('adaptive-only Opus and Sonnet releases get low effort without enabling effort for older models', async () => {
  const provider = configuredHumanCopyProvider(settingsPath);
  for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5[1m]', 'claude-sonnet-5-5']) {
    save({ CLAUDE_MEM_WORK_VIEW_COPY_MODEL: model });
    await provider(input);
    const { options } = calls.at(-1);
    assert.equal(options.model, model);
    assert.deepEqual(options.thinking, { type: 'adaptive' });
    assert.equal(options.effort, 'low');
  }
  save({ CLAUDE_MEM_WORK_VIEW_COPY_MODEL: 'claude-haiku-4-5' });
  await provider(input);
  assert.equal(calls.at(-1).options.effort, undefined);
  assert.deepEqual(calls.at(-1).options.thinking, { type: 'disabled' });
});

test('CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT wins for every summary model and applies without a restart', async () => {
  const provider = configuredHumanCopyProvider(settingsPath);
  const ask = async changes => {
    save(changes);
    await provider(input);
    return calls.at(-1).options;
  };
  const opus = { CLAUDE_MEM_WORK_VIEW_COPY_MODEL: 'claude-opus-5-6' };
  assert.equal((await ask(opus)).effort, 'low');
  const unset = provider.getConfigKey();

  const chosen = await ask({ ...opus, CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT: 'medium' });
  assert.equal(chosen.effort, 'medium');
  assert.deepEqual(chosen.thinking, { type: 'adaptive' });
  assert.notEqual(provider.getConfigKey(), unset);

  const haiku = await ask({ CLAUDE_MEM_WORK_VIEW_COPY_MODEL: 'claude-haiku-5-5', CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT: 'medium' });
  assert.equal(haiku.effort, 'medium');
  assert.deepEqual(haiku.thinking, { type: 'disabled' });

  // An unrecognized stored value behaves as empty, and the frequent config key check stays silent.
  const warn = spyOn(logger, 'warn').mockImplementation(() => {});
  try {
    assert.equal((await ask({ ...opus, CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT: 'ultra' })).effort, 'low');
    assert.equal(provider.getConfigKey(), unset);
    assert.equal('effort' in await ask({ CLAUDE_MEM_WORK_VIEW_COPY_MODEL: 'claude-haiku-5-5', CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT: 'ultra' }), false);
    assert.equal(warn.mock.calls.filter(call => String(call[1]).includes('CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT')).length, 0);
  } finally { warn.mockRestore(); }
});

test('a failed Claude turn cannot publish partial assistant text or use another provider', async () => {
  reply = { type: 'result', subtype: 'success', is_error: true, result: 'private diagnostic' };
  await assert.rejects(configuredHumanCopyProvider(settingsPath)(input), error => !error.message.includes('private diagnostic'));
  assert.equal(calls.length, 1);
});

test('a missing login, key, gateway or cloud backend cannot trigger a paid fallback', async () => {
  const provider = configuredHumanCopyProvider(settingsPath);
  for (env of [null, { ANTHROPIC_API_KEY: 'fixture' }, { ANTHROPIC_AUTH_TOKEN: 'fixture' },
    { ANTHROPIC_BASE_URL: 'https://gateway.invalid' }, { CLAUDE_CODE_USE_VERTEX: '1' }]) {
    await assert.rejects(provider(input), { status: 401, message: 'My Work requires a Claude Code login.' });
  }
  assert.equal(calls.length, 0);
  env = { CLAUDE_CODE_USE_VERTEX: '0' };
  assert.deepEqual((await provider(input)).output, copy);
});

test('Claude authentication and rate limits use the existing card retry policy', async () => {
  const provider = configuredHumanCopyProvider(settingsPath);
  onHold = true;
  await assert.rejects(provider(input), { status: 429 });
  assert.equal(calls.length, 0);
  onHold = false;
  reply = { type: 'result', subtype: 'success', is_error: true, result: 'private diagnostic' };
  for (const [code, status] of [['authentication_failed', 401], ['rate_limit', 429], ['model_not_found', 404]]) {
    sdkError = code;
    await assert.rejects(provider(input), { status });
  }
});

/** One unchanged card whose login is checked at most every 100 ms of fake time. */
async function withCard(run) {
  let now = 100;
  const worker = new HumanCopyWorker({ provider: configuredHumanCopyProvider(settingsPath),
    quietMs: 0, minIntervalMs: 0, retryMs: 100, now: () => now, warn: () => {} });
  const view = { humanRequests: [{ id: 'garden', ...input }] };
  async function refresh(elapsed = 0) {
    now += elapsed;
    worker.observe(view);
    for (let n = 0; worker.status().generating && n < 100; n++) await Bun.sleep(2);
    assert.equal(worker.status().generating, 0);
  }
  try { await run({ worker, view, refresh }); } finally { worker.close(); }
}

function rejectLogin(rejected) {
  sdkError = rejected ? 'authentication_failed' : undefined;
  reply.is_error = rejected;
}

test('a repaired login releases an unchanged card without submitting again on a rejected login', () => withCard(async ({ worker, view, refresh }) => {
  env = { CLAUDE_CODE_OAUTH_TOKEN: 'rejected-fixture' };
  rejectLogin(true);
  await refresh();
  assert.equal(calls.length, 1);
  assert.equal(worker.status().cached, 0);
  const rejectedAt = worker.status().failures[0].at;
  await refresh(101);
  assert.equal(calls.length, 1);
  assert.equal(worker.status().failures[0].at, rejectedAt);
  assert.ok(!JSON.stringify(worker.status()).includes('rejected-fixture'));
  env = { CLAUDE_CODE_OAUTH_TOKEN: 'repaired-fixture' };
  rejectLogin(false);
  await refresh(101);
  assert.equal(calls.length, 2);
  assert.equal(worker.status().failures.length, 0);
  assert.equal(worker.observe(view).humanRequests[0].humanCopy.title, copy.title);
}));

test('a login that Claude Code refreshes itself releases a held card once it is replaced', () => withCard(async ({ worker, view, refresh }) => {
  rejectLogin(true);
  await refresh();
  assert.equal(calls.length, 1);
  const rejectedAt = worker.status().failures[0].at;
  await refresh(101);
  assert.equal(calls.length, 1);
  assert.equal(worker.status().failures[0].at, rejectedAt);
  // The new login is close to expiry too, so there is still no injected token.
  storedExpiresAt = 2000;
  rejectLogin(false);
  await refresh(101);
  assert.equal(calls.length, 2);
  assert.equal(worker.status().failures.length, 0);
  assert.equal(worker.observe(view).humanRequests[0].humanCopy.title, copy.title);
}));

test('a replaced login that is rejected again is tried once, then held', () => withCard(async ({ worker, refresh }) => {
  rejectLogin(true);
  await refresh();
  storedExpiresAt = 2000;
  await refresh(101);
  assert.equal(calls.length, 2);
  for (let n = 0; n < 3; n++) await refresh(101);
  assert.equal(calls.length, 2);
  assert.equal(worker.status().failures.length, 1);
}));

test('checking a held login stays within the retry interval', () => withCard(async ({ worker, refresh }) => {
  rejectLogin(true);
  await refresh();
  lookups = 0;
  for (let n = 0; n < 4; n++) { worker.pump(); await refresh(20); }
  assert.equal(lookups, 0);
  await refresh(20);
  assert.equal(lookups, 1);
  for (let n = 0; n < 4; n++) { worker.pump(); await refresh(20); }
  assert.equal(lookups, 1);
  assert.equal(calls.length, 1);
}));

test('a full-length sign-in releases a card held on a login that Claude Code refreshes itself', () => withCard(async ({ worker, refresh }) => {
  rejectLogin(true);
  await refresh();
  env = { CLAUDE_CODE_OAUTH_TOKEN: 'repaired-fixture' };
  rejectLogin(false);
  await refresh(101);
  assert.equal(calls.length, 2);
  assert.equal(worker.status().failures.length, 0);
}));

test('a login that ended keeps the card held until the next sign-in', () => withCard(async ({ worker, refresh }) => {
  const signedIn = env;
  rejectLogin(true);
  await refresh();
  env = null;
  for (let n = 0; n < 3; n++) await refresh(101);
  assert.equal(calls.length, 1);
  assert.equal(worker.status().failures.length, 1);
  env = signedIn;
  storedExpiresAt = 2000;
  rejectLogin(false);
  await refresh(101);
  assert.equal(calls.length, 2);
  assert.equal(worker.status().failures.length, 0);
}));

test('a rejected injected login gets one more try once Claude Code refreshes it itself, then is held', () => withCard(async ({ refresh }) => {
  const signedIn = env;
  env = { CLAUDE_CODE_OAUTH_TOKEN: 'rejected-fixture' };
  rejectLogin(true);
  await refresh();
  env = signedIn;
  await refresh(101);
  assert.equal(calls.length, 2);
  for (let n = 0; n < 3; n++) await refresh(101);
  assert.equal(calls.length, 2);
}));

test('a single fenced JSON answer is usable and malformed answers still record usage', async () => {
  const provider = configuredHumanCopyProvider(settingsPath);
  reply.result = '```json\n' + JSON.stringify(copy) + '\n```';
  assert.deepEqual((await provider(input)).output, copy);
  reply.result = 'some prose before ' + reply.result;
  const malformed = await provider(input);
  assert.equal(malformed.output, null);
  assert.equal(malformed.error, 'Invalid summary JSON.');
  assert.deepEqual(malformed.usage, usage);
});
