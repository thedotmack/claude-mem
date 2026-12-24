// #6503: Claude condense calls cannot use CLAUDE_CODE_MAX_OUTPUT_TOKENS (the
// CLI retries a cut reply up to four times with the full field). Instead, the
// condense call passes includePartialMessages: true and stops the child from
// our side while streaming whenever thinking tokens (system/thinking_tokens)
// or reply text (stream_event/content_block_delta/text_delta) pass their own
// separate budgets. The child is signaled directly (SIGTERM) before abort(),
// nothing further is read from the stream, and the caller sees truncated: true
// so optimizeField falls back to head/tail elision.
import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import type { ActiveSession } from '../../src/services/worker-types.js';
import { optimizeField } from '../../src/services/worker/field-optimizer.js';
import {
  resolveFieldCondenseMaxReplyChars,
  resolveFieldCondenseMaxThinkingTokens,
} from '../../src/services/worker/retry.js';
import { logger } from '../../src/utils/logger.js';

// No SDK process, OAuth refresh, or paid request may run in this harness.
const actualSdk = { ...(await import('@anthropic-ai/claude-agent-sdk')) };
const actualFindClaude = { ...(await import('../../src/shared/find-claude-executable.js')) };
const actualEnv = { ...(await import('../../src/shared/EnvManager.js')) };
const actualRegistry = { ...(await import('../../src/supervisor/process-registry.js')) };

let eventsOrder: string[] = [];
let childKilledWith: Array<string | number | undefined> = [];
let childKilled = false;

const fakeChild = {
  stdin: {} as never,
  stdout: {} as never,
  stderr: {} as never,
  get killed() { return childKilled; },
  exitCode: null as number | null,
  kill: mock((signal?: string | number) => {
    childKilled = true;
    childKilledWith.push(signal);
    eventsOrder.push(`kill:${signal}`);
    return true;
  }),
  on: mock(() => fakeChild),
  once: mock(() => fakeChild),
  off: mock(() => fakeChild),
};

const createStandaloneSdkSpawnFactoryMock = mock((_registrySessionId: number) => {
  return (_spawnOptions: unknown) => fakeChild;
});

let lastQueryOptions: Record<string, unknown> | undefined;
let isolatedEnv: NodeJS.ProcessEnv;
type StreamFactory = (options: Record<string, unknown>) => AsyncGenerator<unknown>;
const completedStream: StreamFactory = async function* () {
  yield { type: 'assistant', message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'ok' }], stop_reason: null } };
  yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', stop_reason: 'end_turn' };
};
let streamFactory: StreamFactory = completedStream;

const sdkQuery = mock((input: { prompt: unknown; options: Record<string, unknown> }) => {
  lastQueryOptions = input.options;
  const controller = input.options.abortController as AbortController | undefined;
  controller?.signal.addEventListener('abort', () => eventsOrder.push('abort'), { once: true });
  const spawn = input.options.spawnClaudeCodeProcess as ((opts: unknown) => unknown) | undefined;
  spawn?.({ command: '/mock/claude', args: [] });
  return streamFactory(input.options);
});

mock.module('@anthropic-ai/claude-agent-sdk', () => ({ ...actualSdk, query: sdkQuery }));
mock.module('../../src/shared/find-claude-executable.js', () => ({
  ...actualFindClaude, findClaudeExecutable: () => '/mock/claude',
}));
mock.module('../../src/shared/EnvManager.js', () => ({
  ...actualEnv,
  buildIsolatedEnvWithFreshOAuth: async () => isolatedEnv,
}));
mock.module('../../src/supervisor/process-registry.js', () => ({
  ...actualRegistry,
  createStandaloneSdkSpawnFactory: createStandaloneSdkSpawnFactoryMock,
}));

const { ClaudeProvider } = await import('../../src/services/worker/ClaudeProvider.js');

let settings: Record<string, string> = SettingsDefaultsManager.getAllDefaults();

function makeSession(): ActiveSession {
  return {
    sessionDbId: 11,
    contentSessionId: 'stream-cap-session',
    project: 'test-project',
    abortController: new AbortController(),
  } as ActiveSession;
}

type Compressor = {
  compressField(
    text: string, budgetChars: number, session: ActiveSession, modelId: string, claudePath: string, signal: AbortSignal,
  ): Promise<{ text: string; truncated: boolean } | null>;
};

function compress(store?: SessionStore): Promise<{ text: string; truncated: boolean } | null> {
  const provider = new ClaudeProvider({ getSessionStore: () => store } as never, {} as never) as unknown as Compressor;
  return provider.compressField('x'.repeat(20_000), 6_400, makeSession(), 'haiku', '/mock/claude', new AbortController().signal);
}

function wrapup(): Promise<string> {
  const provider = new ClaudeProvider({} as never, {} as never);
  return provider.formatTelegramWrapup({
    sessionDbId: 11,
    contentSessionId: 'stream-cap-session',
    project: 'test-project',
    platformSource: 'claude',
    summaryText: 'summary',
  }, 'haiku');
}

const savedEnv = {
  thinking: process.env.CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS,
  reply: process.env.CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS,
};

beforeEach(() => {
  delete process.env.CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS;
  delete process.env.CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS;
  sdkQuery.mockClear();
  streamFactory = completedStream;
  fakeChild.kill.mockClear();
  createStandaloneSdkSpawnFactoryMock.mockClear();
  lastQueryOptions = undefined;
  eventsOrder = [];
  childKilledWith = [];
  childKilled = false;
  isolatedEnv = { PATH: '/mock/bin' };
  settings = { ...SettingsDefaultsManager.getAllDefaults() };
  spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => settings);
});

afterEach(() => {
  mock.restore();
  if (savedEnv.thinking !== undefined) process.env.CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS = savedEnv.thinking;
  else delete process.env.CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS;
  if (savedEnv.reply !== undefined) process.env.CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS = savedEnv.reply;
  else delete process.env.CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS;
});

afterAll(() => {
  mock.module('@anthropic-ai/claude-agent-sdk', () => actualSdk);
  mock.module('../../src/shared/find-claude-executable.js', () => actualFindClaude);
  mock.module('../../src/shared/EnvManager.js', () => actualEnv);
  mock.module('../../src/supervisor/process-registry.js', () => actualRegistry);
});

describe('condense streaming budget resolvers (#6503)', () => {
  let settingsDir: string;
  let settingsPath: string;

  beforeEach(() => {
    mock.restore();
    settingsDir = mkdtempSync(join(tmpdir(), 'condense-budgets-'));
    settingsPath = join(settingsDir, 'settings.json');
    writeFileSync(settingsPath, '{}');
  });

  afterEach(() => {
    rmSync(settingsDir, { recursive: true, force: true });
  });

  const writeSettings = (values: Record<string, unknown>) =>
    writeFileSync(settingsPath, JSON.stringify(values));

  it('defaults both budgets to unset (no cap)', () => {
    const defaults = SettingsDefaultsManager.getAllDefaults();
    expect(defaults.CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS).toBe('');
    expect(defaults.CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS).toBe('');
    expect(resolveFieldCondenseMaxThinkingTokens({}, settingsPath)).toBeUndefined();
    expect(resolveFieldCondenseMaxReplyChars({}, settingsPath)).toBeUndefined();
  });

  it('reads positive integers from settings.json (string or number) and lets env override', () => {
    writeSettings({
      CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS: '1500',
      CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS: 9000,
    });
    expect(resolveFieldCondenseMaxThinkingTokens({}, settingsPath)).toBe(1500);
    expect(resolveFieldCondenseMaxReplyChars({}, settingsPath)).toBe(9000);
    expect(resolveFieldCondenseMaxThinkingTokens({ CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS: '2000' }, settingsPath)).toBe(2000);
    expect(resolveFieldCondenseMaxReplyChars({ CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS: '4000' }, settingsPath)).toBe(4000);
  });

  it('ignores zero, negative, and non-integer values', () => {
    for (const bad of ['0', '-5', '1500t', 'abc']) {
      expect(resolveFieldCondenseMaxThinkingTokens({ CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS: bad }, settingsPath)).toBeUndefined();
      expect(resolveFieldCondenseMaxReplyChars({ CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS: bad }, settingsPath)).toBeUndefined();
    }
  });
});

describe('Claude condense streaming hard cap (#6503)', () => {
  it('leaves a synthetic-only successful compression out of the usage ledger', async () => {
    const store = new SessionStore(':memory:');
    streamFactory = async function* () {
      yield { type: 'assistant', error: 'unknown', message: { model: '<synthetic>', content: 'SDK notice' } };
      yield { type: 'result', subtype: 'success', is_error: false };
    };
    try {
      await expect(compress(store)).resolves.toBeNull();
      expect(store.db.query('SELECT call_id FROM observer_model_calls').all()).toEqual([]);
    } finally {
      store.close();
    }
  });

  it.each(['thinking', 'reply'])('records reported input when the %s cap stops compression', async cap => {
    const store = new SessionStore(':memory:');
    settings.CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS = '10';
    settings.CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS = '1500';
    streamFactory = async function* () {
      yield { type: 'stream_event', event: { type: 'message_start', message: {
        id: 'fixture-message', model: 'claude-haiku-5-5', usage: {
          input_tokens: 120, cache_creation_input_tokens: 40, cache_read_input_tokens: 20, output_tokens: 1,
        },
      } } };
      if (cap === 'thinking') {
        yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 1501 };
      } else {
        yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'over budget' } } };
      }
    };
    try {
      await expect(compress(store)).resolves.toEqual({ text: '', truncated: true });
      expect(sdkQuery).toHaveBeenCalledTimes(1);
      expect(store.db.query(`SELECT model, input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens, has_reported_usage
        FROM observer_model_calls`).all()).toEqual([{
        model: 'claude-haiku-5-5', input_tokens: 120, cache_creation_tokens: 40, cache_read_tokens: 20,
        output_tokens: 0, has_reported_usage: 0,
      }]);
    } finally {
      store.close();
    }
  });

  it('formats a Telegram wrap-up on a gateway without forcing thinking into its request', async () => {
    isolatedEnv.ANTHROPIC_BASE_URL = 'https://gateway.example.test';
    settings.CLAUDE_MEM_OBSERVER_THINKING = 'disabled';
    await wrapup();
    expect(lastQueryOptions?.thinking).toEqual({ type: 'disabled' });
    expect(JSON.parse(lastQueryOptions?.settings as string).env).toBeUndefined();
  });

  it.each(['disabled', 'omit'])('builds one-turn options for condense and Telegram with thinking %s', async thinking => {
    settings.CLAUDE_MEM_OBSERVER_THINKING = thinking;
    for (const run of [compress, wrapup]) {
      await run();
      expect(lastQueryOptions).toMatchObject({
        maxTurns: 1,
        env: { PATH: '/mock/bin', DISABLE_PROMPT_CACHING: '1' },
      });
      if (thinking === 'disabled') {
        expect(lastQueryOptions?.thinking).toEqual({ type: 'disabled' });
        expect(JSON.parse(lastQueryOptions?.settings as string).env).toEqual({
          CLAUDE_CODE_DISABLE_THINKING: '1',
          CLAUDE_CODE_EXTRA_BODY: '{"thinking":{"type":"disabled"}}',
        });
      } else {
        expect(lastQueryOptions).not.toHaveProperty('thinking');
        expect(JSON.parse(lastQueryOptions?.settings as string).env).toBeUndefined();
      }
    }
  });

  it('sends CLAUDE_MEM_OBSERVER_EFFORT on condense and Telegram calls, and nothing by default (#8040)', async () => {
    for (const run of [compress, wrapup]) {
      settings.CLAUDE_MEM_OBSERVER_EFFORT = SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_OBSERVER_EFFORT;
      await run();
      expect(lastQueryOptions).toBeDefined();
      expect(lastQueryOptions).not.toHaveProperty('effort');
      settings.CLAUDE_MEM_OBSERVER_EFFORT = 'low';
      await run();
      expect(lastQueryOptions?.effort).toBe('low');
    }
  });

  it('sets includePartialMessages on the condense call and omits it on the Telegram wrap-up', async () => {
    streamFactory = async function* () {
      yield { type: 'assistant', message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'reply' }], stop_reason: null } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'reply', stop_reason: 'end_turn' };
    };

    await expect(compress()).resolves.toEqual({ text: 'reply', truncated: false });
    expect(lastQueryOptions?.includePartialMessages).toBe(true);

    await expect(wrapup()).resolves.toBe('reply');
    expect('includePartialMessages' in (lastQueryOptions ?? {})).toBe(false);
  });

  it('stops the child directly on thinking_tokens over budget and reads 0 further frames', async () => {
    settings.CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS = '1500';
    let readAfterStop = 0;

    streamFactory = async function* () {
      yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 900, estimated_tokens_delta: 900 };
      yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 1500, estimated_tokens_delta: 600 };
      yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 1501, estimated_tokens_delta: 1 };
      readAfterStop++;
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'late' } } };
      readAfterStop++;
      yield { type: 'result', subtype: 'success', is_error: false, result: 'late', stop_reason: 'end_turn' };
    };

    await expect(compress()).resolves.toEqual({ text: '', truncated: true });
    expect(readAfterStop).toBe(0);
    expect(childKilledWith).toEqual(['SIGTERM']);
    expect(eventsOrder).toEqual(['kill:SIGTERM', 'abort']);
  });

  it('stops the child directly on text_delta chars over budget and reads 0 further frames', async () => {
    settings.CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS = '10';
    let readAfterStop = 0;

    streamFactory = async function* () {
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '123456' } } };
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '7890' } } };
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '!' } } };
      readAfterStop++;
      yield { type: 'assistant', message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: '1234567890!' }], stop_reason: null } };
      readAfterStop++;
      yield { type: 'result', subtype: 'success', is_error: false, result: '1234567890!', stop_reason: 'end_turn' };
    };

    await expect(compress()).resolves.toEqual({ text: '', truncated: true });
    expect(readAfterStop).toBe(0);
    expect(childKilledWith).toEqual(['SIGTERM']);
    expect(eventsOrder).toEqual(['kill:SIGTERM', 'abort']);
  });

  it('tracks thinking and reply budgets independently and succeeds when both fit', async () => {
    settings.CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS = '1500';
    settings.CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS = '20';

    streamFactory = async function* () {
      yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 1500, estimated_tokens_delta: 1500 };
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'condensed ' } } };
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'reply text' } } };
      yield { type: 'assistant', message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'condensed reply text' }], stop_reason: null } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'condensed reply text', stop_reason: 'end_turn' };
    };

    await expect(compress()).resolves.toEqual({ text: 'condensed reply text', truncated: false });
    expect(childKilledWith).toEqual([]);
  });

  it('leaves both uncapped when neither setting is configured', async () => {
    streamFactory = async function* () {
      yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50_000, estimated_tokens_delta: 50_000 };
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'a'.repeat(20_000) } } };
      yield { type: 'assistant', message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'full condensed text' }], stop_reason: null } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'full condensed text', stop_reason: 'end_turn' };
    };

    await expect(compress()).resolves.toEqual({ text: 'full condensed text', truncated: false });
    expect(childKilledWith).toEqual([]);
  });

  it('falls back to head/tail truncation with cut-at-max-tokens reason via optimizeField', async () => {
    settings.CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS = '500';
    streamFactory = async function* () {
      yield { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 600, estimated_tokens_delta: 600 };
    };

    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    const oversized = { body: 'x'.repeat(20_000) };
    const provider = new ClaudeProvider({} as never, {} as never) as unknown as Compressor;
    const out = await optimizeField(
      oversized,
      (text, budgetChars, signal) => provider.compressField(text, budgetChars, makeSession(), 'haiku', '/mock/claude', signal),
      { sessionDbId: 11, field: 'outcome', toolName: 'Read' },
      200,
      10_000,
    );

    expect(out).toBe(oversized);
    const fallbackWarn = warn.mock.calls.find(call => String(call[1]).includes('unusable'));
    expect((fallbackWarn?.[2] as Record<string, unknown> | undefined)?.reason).toBe('cut-at-max-tokens');
  });

  it('returns truncated: true even if stream teardown throws after stopping the child', async () => {
    settings.CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS = '5';
    streamFactory = async function* () {
      try {
        yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '123456' } } };
      } finally {
        throw new Error('AbortError: subprocess terminated');
      }
    };

    await expect(compress()).resolves.toEqual({ text: '', truncated: true });
    expect(childKilledWith).toEqual(['SIGTERM']);
  });
});
