import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  HOST_MODEL_NOT_SERVED_CODE,
  OpenAICompatProvider,
  SESSION_ENDPOINT_REFUSED_CODE,
  resetRefusedHostModelsForTesting,
  resetServedModelsForTesting,
  resetSessionEndpointRoutingForTesting,
} from '../../src/services/worker/OpenAICompatProvider.js';
import { keyCooldownRemainingMs, resetKeyPoolStateForTesting } from '../../src/shared/api-key-pool.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { paths } from '../../src/shared/paths.js';
import type { ActiveSession, PendingMessageWithId } from '../../src/services/worker-types.js';
import { logger } from '../../src/utils/logger.js';

/**
 * End-to-end guard for the per-session observer endpoint map
 * (CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS).
 *
 * CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS lets a session's observer provider
 * choose both the endpoint and a model translation. The resolution lives in
 * OpenAICompatProvider.configForSession, called by startSession for the first
 * turn and once per queued turn by runMessageLoop. These tests drive the real
 * provider and the real message loop against two loopback fake endpoints, so a
 * revert of the wiring (mapping ignored, mapping applied to every session,
 * account key sent to a third party, refusal not map-aware) fails here.
 *
 * Isolation: a private temp root, ephemeral loopback ports, a stubbed settings
 * load and (for the host case) isolated OPENCODE_* / XDG_CONFIG_HOME env vars.
 * No real settings.json, worker, .env credential, host config or external
 * network is ever touched.
 */
const GLOBAL_MODEL = 'global-model';
const ENDPOINT_MODEL_B = 'endpoint-model-b';
const ENDPOINT_FALLBACK_B = 'endpoint-fallback-b';
const FIXTURE_KEY = 'fixture-key';
const SECOND_FIXTURE_KEY = 'fixture-key-2';
const CMEM_KEY = 'cm_pro_fixture';
const HOST_SECRET = 'host-secret-key';

interface WireRequest {
  endpoint: 'a' | 'b';
  model: string;
  authorization: string;
  messages: Array<{ role: string; content: string }>;
}

const ENV_KEYS = [
  'OPENCODE_CONFIG',
  'OPENCODE_CONFIG_DIR',
  'XDG_CONFIG_HOME',
  // The .env credential fallbacks and the gateway origin: the harness pins its
  // own fixture keys, so a stray process env value must not leak in or out.
  'OPENAI_COMPAT_API_KEY',
  'OPENAI_COMPAT_API_KEYS',
  'CMEM_PRO_ORIGIN',
] as const;

const roots: string[] = [];
const servers: Array<ReturnType<typeof Bun.serve>> = [];
const stores: SessionStore[] = [];
const spies: Array<{ mockRestore: () => void }> = [];
const originalLoad = SettingsDefaultsManager.loadFromFile;
const savedEnv = new Map<string, string | undefined>();

for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);

afterEach(() => {
  SettingsDefaultsManager.loadFromFile = originalLoad;
  resetRefusedHostModelsForTesting();
  resetServedModelsForTesting();
  resetSessionEndpointRoutingForTesting();
  resetKeyPoolStateForTesting();
  for (const spy of spies.splice(0)) spy.mockRestore();
  for (const key of ENV_KEYS) {
    const previous = savedEnv.get(key);
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  for (const server of servers.splice(0)) server.stop(true);
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface HarnessOptions {
  /** Send the init prompt as its own request; off means queued turns only. */
  observeBarePrompts?: boolean;
  /** Ids server B refuses with a 410 deprecated-model envelope. */
  refuse410Models?: string[];
  /** Put the account-owned cm_pro_ key first in the configured pool. */
  cmemKeyFirst?: boolean;
  /** Write this value as provider['provider-b'].options.apiKey in the host config. */
  hostSecret?: string;
  /** The provider-b entry's keyIndexes; null leaves the field out. Default: every pool position. */
  keyIndexes?: number[] | null;
  /** Keys server B answers 401 "Invalid API key" for. */
  refuseKeysOnB?: string[];
}

/** Unique per harness so the global warn-once sets never suppress a needed line. */
let harnessRun = 0;

function harness(opts: HarnessOptions = {}) {
  const observeBarePrompts = opts.observeBarePrompts ?? true;
  const root = mkdtempSync(path.join(tmpdir(), 'cmem-observer-endpoint-live-'));
  roots.push(root);

  const requests: WireRequest[] = [];

  const serverA = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { model: string; messages: WireRequest['messages'] };
      requests.push({
        endpoint: 'a',
        model: body.model,
        authorization: request.headers.get('authorization') ?? '',
        messages: body.messages,
      });
      return Response.json({
        model: body.model,
        choices: [{ message: { role: 'assistant', content: '<skip_summary reason="noise" />' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      });
    },
  });
  servers.push(serverA);

  const serverB = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { model: string; messages: WireRequest['messages'] };
      requests.push({
        endpoint: 'b',
        model: body.model,
        authorization: request.headers.get('authorization') ?? '',
        messages: body.messages,
      });
      const authorization = request.headers.get('authorization') ?? '';
      if (opts.refuseKeysOnB?.some(key => authorization === `Bearer ${key}`)) {
        return Response.json(
          { error: { message: 'Invalid API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } },
          { status: 401 },
        );
      }
      if (opts.refuse410Models?.includes(body.model)) {
        // The retirement shape: a 410 that names the model, not a bare "Gone".
        return Response.json(
          { error: { message: `The model \`${body.model}\` has been retired`, type: 'invalid_request_error' } },
          { status: 410 },
        );
      }
      return Response.json({
        model: body.model,
        choices: [{ message: { role: 'assistant', content: '<skip_summary reason="noise" />' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      });
    },
  });
  servers.push(serverB);

  if (opts.hostSecret !== undefined) {
    // The explicit config always wins in readOpenCodeHostConfig; XDG keeps this
    // machine's real ~/.config/opencode out of the fixture as a second safeguard.
    // The id is unique per run: the host diagnosis warn-once Set is module-level,
    // so a fixed id would silently drop the line on a second run in watch mode.
    const hostModelId = `host-model-b-${Date.now()}-${++harnessRun}`;
    const hostConfigPath = path.join(root, 'opencode.json');
    writeFileSync(hostConfigPath, JSON.stringify({
      model: `provider-b/${hostModelId}`,
      provider: {
        'provider-b': {
          options: { apiKey: opts.hostSecret },
          models: { [hostModelId]: { modelID: ENDPOINT_MODEL_B } },
        },
      },
    }));
    process.env.OPENCODE_CONFIG = hostConfigPath;
    process.env.OPENCODE_CONFIG_DIR = path.join(root, 'opencode');
    process.env.XDG_CONFIG_HOME = root;
  }

  const settings = {
    ...SettingsDefaultsManager.getAllDefaults(),
    CLAUDE_MEM_PROVIDER: 'openai-compatible',
    CLAUDE_MEM_OPENAI_COMPAT_PRESET: 'custom',
    CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: `http://127.0.0.1:${serverA.port}/v1`,
    CLAUDE_MEM_OPENAI_COMPAT_MODEL: GLOBAL_MODEL,
    // The account key is first in one variant: an unfiltered pool would then
    // put cm_pro_ on the wire to B, which the mapped-endpoint test forbids.
    CLAUDE_MEM_OPENAI_COMPAT_API_KEY: opts.cmemKeyFirst ? CMEM_KEY : FIXTURE_KEY,
    CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: opts.cmemKeyFirst
      ? `${FIXTURE_KEY},${SECOND_FIXTURE_KEY}`
      : `${CMEM_KEY},${SECOND_FIXTURE_KEY}`,
    CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION: 'true',
    CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST: opts.hostSecret !== undefined ? 'true' : 'false',
    CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS: JSON.stringify({
      'provider-b': {
        baseUrl: `http://127.0.0.1:${serverB.port}/v1`,
        // The endpoint also names the configured fallback: a global id from
        // another vendor is not what B serves, so the fallback must be
        // translated exactly like the session id.
        modelMap: {
          'host-model-b': ENDPOINT_MODEL_B,
          [GLOBAL_MODEL]: ENDPOINT_FALLBACK_B,
        },
        // The pool holds three keys, so the entry must say which ones B may
        // receive; keysForEndpoint still keeps cm_pro_ off the wire.
        ...(opts.keyIndexes === null ? {} : { keyIndexes: opts.keyIndexes ?? [0, 1, 2] }),
      },
    }),
    CLAUDE_MEM_OBSERVE_BARE_PROMPTS: observeBarePrompts ? 'true' : 'false',
    CLAUDE_MEM_OBSERVER_ENABLED: 'true',
    CLAUDE_MEM_TIER_ROUTING_ENABLED: 'false',
    CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
    CLAUDE_MEM_AUTO_UPDATE: 'false',
  };
  // A real file gives the host-key test something concrete to inspect, even
  // though the provider itself never writes settings. Point the production
  // accessor at it too: a regression that wrote to paths.settings() would land
  // in this file instead of the real one and be caught by the test.
  const settingsPath = path.join(root, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  spies.push(spyOn(paths, 'settings').mockImplementation(() => settingsPath));
  SettingsDefaultsManager.loadFromFile = (() => settings) as typeof originalLoad;
  ModeManager.getInstance().loadMode('code');

  const store = new SessionStore(':memory:');
  stores.push(store);
  const db = {
    getSessionById: (sessionDbId: number) => store.getSessionById(sessionDbId),
    getSessionStore: () => store,
    getCloudSync: () => null,
  } as never;
  const iterators = new Map<number, () => AsyncGenerator<PendingMessageWithId>>();
  const manager = {
    getMessageIterator: (sessionDbId: number) =>
      (iterators.get(sessionDbId) ?? async function* () {})(),
    clearPendingForSession: async () => 0,
    discardBufferedWork: () => 0,
    resetProcessingToPending: async () => 0,
    // The OpenAI-compatible batching prompt and the answered-batch confirmation
    // touch these; a no-claim fixture keeps the test focused on the wire model.
    claimNextObservation: () => null,
    getClaimedMessages: () => [],
    confirmClaimedMessages: async () => {},
  } as never;
  const provider = new OpenAICompatProvider(db, manager);

  const makeSession = (
    sessionDbId: number,
    contentSessionId: string,
    overrides: Partial<ActiveSession> = {},
  ): ActiveSession => ({
    sessionDbId,
    contentSessionId,
    // Null on purpose: a concurrent pair must each mint its own durable id.
    memorySessionId: null,
    project: 'acme/api',
    platformSource: 'opencode',
    userPrompt: 'a live user prompt',
    abortController: new AbortController(),
    generatorPromise: null,
    lastPromptNumber: 1,
    startTime: Date.now(),
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    earliestPendingTimestamp: null,
    claimedMessageIds: [],
    conversationHistory: [],
    currentProvider: 'openai-compatible',
    consecutiveRestarts: 0,
    consecutiveInvalidOutputs: 0,
    consecutiveContextOverflows: 0,
    lastGeneratorActivity: Date.now(),
    ...overrides,
  });

  const createSession = (
    contentSessionId: string,
    overrides: Partial<ActiveSession> = {},
  ): ActiveSession => makeSession(
    store.createSDKSession(contentSessionId, 'acme/api', 'persisted anchor turn'),
    contentSessionId,
    overrides,
  );

  return {
    requests,
    provider,
    store,
    settingsPath,
    createSession,
    makeSession,
    setIterator: (sessionDbId: number, next: () => AsyncGenerator<PendingMessageWithId>) => {
      iterators.set(sessionDbId, next);
    },
  };
}

function observation(id: number, name: string): PendingMessageWithId {
  return {
    type: 'observation',
    _persistentId: id,
    _originalTimestamp: Date.now(),
    tool_name: 'Read',
    tool_input: { path: name },
    tool_response: { text: name },
    prompt_number: id + 1,
  };
}

/**
 * Serialize captured logger calls with Error fields included.
 *
 * JSON.stringify on an Error alone emits `{}` because message/stack/cause are
 * non-enumerable, which would let a leak carried in an Error payload pass the
 * scan. The replacer turns each Error into its text-bearing fields.
 */
function serializeLogCalls(calls: readonly unknown[][]): string {
  return JSON.stringify(calls, (_key, value: unknown) => {
    if (value instanceof Error) {
      return {
        name: value.name,
        message: value.message,
        stack: value.stack,
        cause: value.cause instanceof Error
          ? { name: value.cause.name, message: value.cause.message, stack: value.cause.stack }
          : value.cause,
      };
    }
    if (typeof value === 'bigint') return value.toString();
    return value;
  });
}

describe('per-session observer endpoints reach the mapped provider', () => {
  it('two sessions on different providers hit their own endpoints and models at the same time', async () => {
    const h = harness();
    const sessionA = h.createSession('endpoint-live-a', {
      observerProvider: 'provider-a',
      observerModel: 'model-a',
    });
    const sessionB = h.createSession('endpoint-live-b', {
      observerProvider: 'provider-b',
      observerModel: 'host-model-b',
    });

    await Promise.all([h.provider.startSession(sessionA), h.provider.startSession(sessionB)]);

    // Each generation sends exactly one real init request, on its own endpoint,
    // with its own model: a shared config would send both to A or both as the
    // global model.
    expect(h.requests.filter(request => request.endpoint === 'a').map(request => request.model)).toEqual(['model-a']);
    expect(h.requests.filter(request => request.endpoint === 'b').map(request => request.model)).toEqual([ENDPOINT_MODEL_B]);
    expect(h.requests).toHaveLength(2);
    // The two generations must not share durable identity, even started together.
    expect(sessionA.memorySessionId).toBeTruthy();
    expect(sessionB.memorySessionId).toBeTruthy();
    expect(sessionA.memorySessionId).not.toBe(sessionB.memorySessionId);
  });

  it('a provider switch between two queued turns moves the second turn to the mapped endpoint', async () => {
    const h = harness({ observeBarePrompts: false });
    const session = h.createSession('endpoint-live-switch', {
      observerProvider: 'provider-a',
      observerModel: 'model-a',
    });
    // The host selection changes between two queued turns; runMessageLoop
    // resolves configForSession again for each one, so the second request must
    // follow the new provider and its model translation.
    h.setIterator(session.sessionDbId, async function* () {
      yield observation(1, 'a');
      session.observerProvider = 'provider-b';
      session.observerModel = 'host-model-b';
      yield observation(2, 'b');
    });

    await h.provider.startSession(session);

    expect(h.requests.map(request => ({ endpoint: request.endpoint, model: request.model }))).toEqual([
      { endpoint: 'a', model: 'model-a' },
      { endpoint: 'b', model: ENDPOINT_MODEL_B },
    ]);
  });

  it('the mapped endpoint never receives a cm_pro_ key', async () => {
    // The account key is configured first, so only keysForEndpoint can keep it
    // off the wire: an unfiltered pool would send cm_pro_fixture to server B.
    const h = harness({ cmemKeyFirst: true });
    const session = h.createSession('endpoint-live-keys', {
      observerProvider: 'provider-b',
      observerModel: 'host-model-b',
    });

    await h.provider.startSession(session);

    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].endpoint).toBe('b');
    expect(h.requests[0].model).toBe(ENDPOINT_MODEL_B);
    expect([`Bearer ${FIXTURE_KEY}`, `Bearer ${SECOND_FIXTURE_KEY}`]).toContain(h.requests[0].authorization);
    expect(h.requests[0].authorization).not.toContain(CMEM_KEY);
  });
});

describe('a refused model on a mapped endpoint', () => {
  it('a 410 deprecated id on the mapped endpoint is set aside and the next turn falls back there', async () => {
    const h = harness({ refuse410Models: [ENDPOINT_MODEL_B] });
    const session = h.createSession('endpoint-live-410', {
      observerProvider: 'provider-b',
      observerModel: 'host-model-b',
    });

    const failure = await h.provider.startSession(session).catch((error: unknown) => error);

    expect(failure).toMatchObject({ kind: 'unrecoverable', code: HOST_MODEL_NOT_SERVED_CODE });
    const action = (failure as { action: string }).action;
    // The remedy names the map entry that chose this endpoint, not the pinned
    // base URL.
    expect(action).toContain('CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS');
    expect(action).toContain('provider-b');
    expect(h.requests.map(request => ({ endpoint: request.endpoint, model: request.model }))).toEqual([
      { endpoint: 'b', model: ENDPOINT_MODEL_B },
    ]);

    // The same live session again: the refused id is not sent a second time,
    // and the configured fallback serves on the mapped endpoint it came from —
    // translated by the same map, because B does not serve the global id.
    // Direct provider calls bypass GeneratorRunner, which renews the signal after a refusal.
    expect(session.abortController.signal.aborted).toBe(true);
    session.abortController = new AbortController();
    await h.provider.startSession(session);
    expect(h.requests.map(request => ({ endpoint: request.endpoint, model: request.model }))).toEqual([
      { endpoint: 'b', model: ENDPOINT_MODEL_B },
      { endpoint: 'b', model: ENDPOINT_FALLBACK_B },
    ]);
    expect(h.requests.filter(request => request.model === ENDPOINT_MODEL_B)).toHaveLength(1);
    expect(h.requests.filter(request => request.model === GLOBAL_MODEL)).toHaveLength(0);

    // The refusal is remembered per endpoint + model, not per model alone. A
    // session on the default endpoint sends the same id B refused and must
    // still reach A with that id; a model-only key would silently replace it
    // with the global model here, and the earlier every('b') would not notice.
    const defaultSession = h.createSession('endpoint-live-410-default', {
      observerProvider: 'provider-a',
      observerModel: ENDPOINT_MODEL_B,
    });
    await h.provider.startSession(defaultSession);
    expect(h.requests.map(request => ({ endpoint: request.endpoint, model: request.model }))).toEqual([
      { endpoint: 'b', model: ENDPOINT_MODEL_B },
      { endpoint: 'b', model: ENDPOINT_FALLBACK_B },
      { endpoint: 'a', model: ENDPOINT_MODEL_B },
    ]);
    expect(h.requests.filter(request => request.endpoint === 'a')).toHaveLength(1);
  });
});

describe('a host key on a mapped provider', () => {
  it('no host key is written to the DB, the session, settings or the log', async () => {
    const h = harness({ observeBarePrompts: false, hostSecret: HOST_SECRET });
    // A queued turn makes runMessageLoop resolve the host config with cwd, so
    // the host reader really sees provider['provider-b'].options.apiKey.
    const session = h.createSession('endpoint-live-host-key', {
      observerProvider: 'provider-b',
      observerModel: 'host-model-b',
    });
    h.setIterator(session.sessionDbId, async function* () {
      yield observation(1, 'host');
    });

    const calls: unknown[][] = [];
    const logSpies = [
      spyOn(logger, 'debug').mockImplementation((...args: unknown[]) => { calls.push(args); }),
      spyOn(logger, 'info').mockImplementation((...args: unknown[]) => { calls.push(args); }),
      spyOn(logger, 'warn').mockImplementation((...args: unknown[]) => { calls.push(args); }),
      spyOn(logger, 'error').mockImplementation((...args: unknown[]) => { calls.push(args); }),
      // success/failure delegate to info/error in production; spying on them
      // too means a leak through either level is captured, not hidden by the
      // delegated call being the only one observed.
      spyOn(logger, 'success').mockImplementation((...args: unknown[]) => { calls.push(args); }),
    ];
    try {
      await h.provider.startSession(session);
    } finally {
      for (const spy of logSpies) spy.mockRestore();
    }

    // The host config was read: the mapped endpoint served the translated id.
    expect(h.requests.map(request => ({ endpoint: request.endpoint, model: request.model }))).toEqual([
      { endpoint: 'b', model: ENDPOINT_MODEL_B },
    ]);
    // The observer kept its own credential; the host's never left the config file.
    expect(h.requests[0].authorization).toBe(`Bearer ${FIXTURE_KEY}`);

    // The production settings accessor really points at the fixture, so the
    // file read below is the surface a stray write would have touched.
    expect(paths.settings()).toBe(h.settingsPath);
    const sessionRows = h.store.db.query('SELECT * FROM sdk_sessions').all();
    const settingsFile = readFileSync(paths.settings(), 'utf8');
    const logText = serializeLogCalls(calls);
    for (const surface of [
      JSON.stringify(session),
      JSON.stringify(sessionRows),
      settingsFile,
      logText,
    ]) {
      expect(surface).not.toContain(HOST_SECRET);
    }
    // Prove the surfaces were actually populated, so the negative assertion is
    // not vacuous.
    expect(sessionRows.length).toBe(1);
    expect(settingsFile).toContain('provider-b');
    // The success level is captured (the generation completes normally), and
    // the host reader ran: the pinned global model masks the unique host id,
    // which is diagnosed from the OPENCODE_CONFIG fixture carrying the secret.
    expect(calls.some(args => args[1] === 'OpenAI-compatible agent completed')).toBe(true);
    expect(logText).toContain('host model: masked');
  });
});

describe('keys and refusals on a mapped endpoint', () => {
  it('a key the entry does not list never reaches the mapped endpoint', async () => {
    // Pool: [fixture-key, cm_pro_fixture, fixture-key-2]. Only position 2 is B's.
    const h = harness({ keyIndexes: [2] });
    for (const id of ['endpoint-live-index-1', 'endpoint-live-index-2']) {
      await h.provider.startSession(h.createSession(id, {
        observerProvider: 'provider-b',
        observerModel: 'host-model-b',
      }));
    }

    const toB = h.requests.filter(request => request.endpoint === 'b');
    expect(toB).toHaveLength(2);
    expect(toB.map(request => request.authorization)).toEqual([
      `Bearer ${SECOND_FIXTURE_KEY}`,
      `Bearer ${SECOND_FIXTURE_KEY}`,
    ]);
  });

  it('an entry without keyIndexes is ignored while the pool holds several keys', async () => {
    const h = harness({ keyIndexes: null });
    await h.provider.startSession(h.createSession('endpoint-live-no-index', {
      observerProvider: 'provider-b',
      observerModel: 'host-model-b',
    }));

    // Rotation would otherwise send every vendor's key to B; the session stays
    // on the configured endpoint with its own model sent as-is.
    expect(h.requests.map(request => ({ endpoint: request.endpoint, model: request.model }))).toEqual([
      { endpoint: 'a', model: 'host-model-b' },
    ]);
  });

  it("a key the mapped endpoint refuses still works on the default endpoint", async () => {
    // B refuses fixture-key and accepts fixture-key-2: the pool rotates within
    // B's own pool, and the refusal never cools fixture-key for endpoint A.
    const h = harness({ keyIndexes: [0, 2], refuseKeysOnB: [FIXTURE_KEY] });
    await h.provider.startSession(h.createSession('endpoint-live-rotate', {
      observerProvider: 'provider-b',
      observerModel: 'host-model-b',
    }));
    expect(keyCooldownRemainingMs('openai-compatible', FIXTURE_KEY)).toBe(0);

    await h.provider.startSession(h.createSession('endpoint-live-rotate-default', {
      observerProvider: 'provider-a',
      observerModel: 'model-a',
    }));
    // B's own pool did cool the refused key: a second B session goes straight
    // to the key B accepts.
    await h.provider.startSession(h.createSession('endpoint-live-rotate-again', {
      observerProvider: 'provider-b',
      observerModel: 'host-model-b',
    }));

    expect(h.requests.map(request => ({ endpoint: request.endpoint, authorization: request.authorization }))).toEqual([
      { endpoint: 'b', authorization: `Bearer ${FIXTURE_KEY}` },
      { endpoint: 'b', authorization: `Bearer ${SECOND_FIXTURE_KEY}` },
      { endpoint: 'a', authorization: `Bearer ${FIXTURE_KEY}` },
      { endpoint: 'b', authorization: `Bearer ${SECOND_FIXTURE_KEY}` },
    ]);
  });

  it('a mapped endpoint that refuses every key sets the mapping aside without stopping the default endpoint', async () => {
    const h = harness({ refuseKeysOnB: [FIXTURE_KEY, SECOND_FIXTURE_KEY] });
    const session = h.createSession('endpoint-live-refused', {
      observerProvider: 'provider-b',
      observerModel: 'host-model-b',
    });

    const failure = await h.provider.startSession(session).catch((error: unknown) => error);

    // Not auth_invalid: GeneratorRunner books that as the provider-wide auth
    // cooldown, which would stop sessions on endpoint A too. This code shares
    // the discard-only abort reason instead.
    expect(failure).toMatchObject({ kind: 'unrecoverable', code: SESSION_ENDPOINT_REFUSED_CODE });
    expect((failure as { action: string }).action).toContain('provider-b');
    const abortReason = (h.provider as unknown as {
      preservingAbortReason(error: unknown): string | null;
    }).preservingAbortReason(failure);
    expect(abortReason).toBe('auth:host_model_not_served');
    const toBAtRefusal = h.requests.filter(request => request.endpoint === 'b').length;
    expect(toBAtRefusal).toBe(2);
    expect(keyCooldownRemainingMs('openai-compatible', FIXTURE_KEY)).toBe(0);
    expect(keyCooldownRemainingMs('openai-compatible', SECOND_FIXTURE_KEY)).toBe(0);

    // A session on the default endpoint still sends.
    await h.provider.startSession(h.createSession('endpoint-live-refused-default', {
      observerProvider: 'provider-a',
      observerModel: 'model-a',
    }));
    // The refused provider's next turn goes to the configured endpoint, and
    // nothing from the discarded batch is sent to B again.
    // Direct provider calls bypass GeneratorRunner, which renews the signal after a refusal.
    expect(session.abortController.signal.aborted).toBe(true);
    session.abortController = new AbortController();
    await h.provider.startSession(session);

    expect(h.requests.filter(request => request.endpoint === 'b')).toHaveLength(toBAtRefusal);
    expect(h.requests.slice(toBAtRefusal).map(request => ({ endpoint: request.endpoint, model: request.model }))).toEqual([
      { endpoint: 'a', model: 'model-a' },
      { endpoint: 'a', model: 'host-model-b' },
    ]);
  });
});
