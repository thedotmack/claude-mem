import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import {
  OpenAICompatProvider,
  type OpenAICompatConfig,
} from '../../src/services/worker/OpenAICompatProvider.js';
import { resolveOpenAICompatPreset } from '../../src/shared/openai-compat-presets.js';
import type { ProviderQueryResult } from '../../src/services/worker/OpenAICompatibleProvider.js';
import {
  accumulateObserverUsage,
  extractPromptCacheUsage,
  observerUsageLogFields,
} from '../../src/services/worker/observer-usage.js';
import { resetStreamingEndpointMemoryForTests } from '../../src/services/worker/streamed-chat-completion.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { logger } from '../../src/utils/logger.js';
import type { ActiveSession } from '../../src/services/worker-types.js';

const BASE_CONFIG: OpenAICompatConfig = {
  apiKey: 'fixture-not-a-secret',
  apiKeys: ['fixture-not-a-secret'],
  model: 'deepseek-v4.1-flash',
  apiUrl: 'https://cache-telemetry.example.test/v1/chat/completions',
  preset: resolveOpenAICompatPreset('custom'),
  requiresApiKey: true,
};

function makeSession(): ActiveSession {
  return {
    sessionDbId: 1,
    contentSessionId: 'cache-test-session',
    memorySessionId: 'mem-cache-test-1',
    project: 'test-project',
    platformSource: 'opencode',
    userPrompt: 'test prompt',
    abortController: new AbortController(),
    generatorPromise: null,
    lastPromptNumber: 1,
    startTime: Date.now(),
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    earliestPendingTimestamp: null,
    claimedMessageIds: [],
    conversationHistory: [],
    currentProvider: null,
    consecutiveRestarts: 0,
    consecutiveInvalidOutputs: 0,
    lastGeneratorActivity: Date.now(),
  };
}

function jsonCompletionResponse(usage: Record<string, unknown>, model = 'deepseek-v4.1-flash'): Response {
  return new Response(
    JSON.stringify({
      model,
      choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function sseCompletionResponse(usage: Record<string, unknown>, model = 'deepseek-v4.1-flash'): Response {
  const chunks = [
    `data: ${JSON.stringify({ model, choices: [{ delta: { content: 'ok' }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ model, choices: [{ delta: {}, finish_reason: 'stop' }], usage })}\n\n`,
    'data: [DONE]\n\n',
  ].join('');
  return new Response(chunks, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function runCompatQuery(
  responseFactory: () => Response,
): Promise<{ result: ProviderQueryResult; usageLog: Record<string, unknown> | undefined; allInfoCalls: unknown[][] }> {
  const infoSpy = spyOn(logger, 'info').mockImplementation(() => {});
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => responseFactory());
  try {
    const provider = new OpenAICompatProvider({} as never, {} as never) as unknown as {
      query(history: Array<{ role: string; content: string }>, config: OpenAICompatConfig): Promise<ProviderQueryResult>;
    };
    const result = await provider.query([{ role: 'user', content: 'hi' }], BASE_CONFIG);
    const usageCall = infoSpy.mock.calls.find(call => String(call[1]).includes('API usage'));
    return {
      result,
      usageLog: usageCall?.[2] as Record<string, unknown> | undefined,
      allInfoCalls: infoSpy.mock.calls,
    };
  } finally {
    fetchSpy.mockRestore();
    infoSpy.mockRestore();
  }
}

describe('extractPromptCacheUsage', () => {
  it('ignores negative or non-finite cache values and clamps uncachedInputTokens at 0', () => {
    expect(
      extractPromptCacheUsage({
        prompt_tokens: 100,
        prompt_tokens_details: { cached_tokens: -5 },
        cache_creation_input_tokens: Number.NaN,
      }),
    ).toEqual({});

    expect(
      extractPromptCacheUsage({
        prompt_tokens: 100,
        cache_read_input_tokens: 250,
      }),
    ).toEqual({
      cachedInputTokens: 250,
      uncachedInputTokens: 0,
    });
  });

  it('does not double-count when both standard OpenAI and vendor fields are populated', () => {
    expect(
      extractPromptCacheUsage({
        prompt_tokens: 9717,
        prompt_tokens_details: { cached_tokens: 9600 },
        opencode: { tokens: { cache_read: 9600, cache_write_5m: 100, cache_write_1h: 17 } },
      }),
    ).toEqual({
      cachedInputTokens: 9600,
      cacheWriteInputTokens: 117,
      uncachedInputTokens: 117,
    });
  });

  it('prefers a positive vendor count when a generic wrapper reports 0', () => {
    expect(
      extractPromptCacheUsage({
        prompt_tokens: 9717,
        prompt_tokens_details: { cached_tokens: 0 },
        opencode: { tokens: { cache_read: 9600 } },
      }),
    ).toEqual({
      cachedInputTokens: 9600,
      uncachedInputTokens: 117,
    });
  });
});

describe('OpenAICompatProvider prompt-cache telemetry', () => {
  let settingsSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    resetStreamingEndpointMemoryForTests();
    settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
    }));
  });

  afterEach(() => {
    settingsSpy.mockRestore();
    resetStreamingEndpointMemoryForTests();
  });

  it('normalizes OpenAI prompt_tokens_details.cached_tokens and keeps inputTokens gross', async () => {
    const { result, usageLog } = await runCompatQuery(() =>
      jsonCompletionResponse({
        prompt_tokens: 9717,
        completion_tokens: 3,
        total_tokens: 9720,
        prompt_tokens_details: { cached_tokens: 9600 },
      }),
    );

    expect(result.inputTokens).toBe(9717);
    expect(result.cachedInputTokens).toBe(9600);
    expect(result.cacheWriteInputTokens).toBeUndefined();
    expect(usageLog).toMatchObject({
      inputTokens: 9717,
      cachedInputTokens: 9600,
      uncachedInputTokens: 117,
      outputTokens: 3,
      totalTokens: 9720,
    });
    expect('cacheWriteInputTokens' in (usageLog ?? {})).toBe(false);

    const session = makeSession();
    accumulateObserverUsage(session, result);
    expect(session.cumulativeInputTokens).toBe(9717);
    expect(session.cumulativeCacheReadTokens).toBe(9600);
    expect(observerUsageLogFields(session)).toEqual({
      cumulativeInputTokens: 9717,
      cumulativeOutputTokens: 3,
      cumulativeCacheReadTokens: 9600,
    });
  });

  it('normalizes OpenCode Go opencode.tokens.cache_read and cache_write_* buckets', async () => {
    const { result, usageLog } = await runCompatQuery(() =>
      jsonCompletionResponse({
        prompt_tokens: 9717,
        completion_tokens: 3,
        total_tokens: 9720,
        opencode: {
          tokens: {
            cache_read: 9600,
            cache_write_5m: 80,
            cache_write_1h: 37,
          },
        },
      }),
    );

    expect(result.inputTokens).toBe(9717);
    expect(result.cachedInputTokens).toBe(9600);
    expect(result.cacheWriteInputTokens).toBe(117);
    expect(usageLog).toMatchObject({
      inputTokens: 9717,
      cachedInputTokens: 9600,
      cacheWriteInputTokens: 117,
      uncachedInputTokens: 117,
      outputTokens: 3,
      totalTokens: 9720,
    });
  });

  it('normalizes DeepSeek prompt_cache_hit_tokens', async () => {
    const { result, usageLog } = await runCompatQuery(() =>
      jsonCompletionResponse({
        prompt_tokens: 9717,
        completion_tokens: 3,
        total_tokens: 9720,
        prompt_cache_hit_tokens: 9600,
        prompt_cache_miss_tokens: 117,
      }),
    );

    expect(result.inputTokens).toBe(9717);
    expect(result.cachedInputTokens).toBe(9600);
    expect(result.cacheWriteInputTokens).toBeUndefined();
    expect(usageLog).toMatchObject({
      inputTokens: 9717,
      cachedInputTokens: 9600,
      uncachedInputTokens: 117,
      outputTokens: 3,
      totalTokens: 9720,
    });
    expect('cacheWriteInputTokens' in (usageLog ?? {})).toBe(false);
  });

  it('normalizes Anthropic-compatible cache_read_input_tokens and cache_creation_input_tokens', async () => {
    const { result, usageLog } = await runCompatQuery(() =>
      jsonCompletionResponse({
        prompt_tokens: 9717,
        completion_tokens: 3,
        total_tokens: 9720,
        cache_read_input_tokens: 9000,
        cache_creation_input_tokens: 600,
      }),
    );

    expect(result.inputTokens).toBe(9717);
    expect(result.cachedInputTokens).toBe(9000);
    expect(result.cacheWriteInputTokens).toBe(600);
    expect(usageLog).toMatchObject({
      inputTokens: 9717,
      cachedInputTokens: 9000,
      cacheWriteInputTokens: 600,
      uncachedInputTokens: 717,
      outputTokens: 3,
      totalTokens: 9720,
    });
  });

  it('omits cache fields cleanly when the endpoint reports none', async () => {
    const { result, usageLog, allInfoCalls } = await runCompatQuery(() =>
      jsonCompletionResponse({
        prompt_tokens: 9717,
        completion_tokens: 3,
        total_tokens: 9720,
      }),
    );

    expect(result.inputTokens).toBe(9717);
    expect(result.cachedInputTokens).toBeUndefined();
    expect(result.cacheWriteInputTokens).toBeUndefined();
    expect(usageLog).toMatchObject({
      inputTokens: 9717,
      outputTokens: 3,
      totalTokens: 9720,
    });
    expect('cachedInputTokens' in (usageLog ?? {})).toBe(false);
    expect('cacheWriteInputTokens' in (usageLog ?? {})).toBe(false);
    expect('uncachedInputTokens' in (usageLog ?? {})).toBe(false);
    expect(allInfoCalls.filter(call => String(call[1]).includes('API usage'))).toHaveLength(1);
  });

  it('logs an explicit zero cache hit without populating cumulativeCacheReadTokens', async () => {
    const { result, usageLog } = await runCompatQuery(() =>
      jsonCompletionResponse({
        prompt_tokens: 9717,
        completion_tokens: 3,
        total_tokens: 9720,
        prompt_tokens_details: { cached_tokens: 0 },
      }),
    );

    expect(result.cachedInputTokens).toBe(0);
    expect(usageLog).toMatchObject({
      inputTokens: 9717,
      cachedInputTokens: 0,
      uncachedInputTokens: 9717,
      outputTokens: 3,
      totalTokens: 9720,
    });

    const session = makeSession();
    accumulateObserverUsage(session, result);
    expect(session.cumulativeCacheReadTokens).toBeUndefined();
    expect(observerUsageLogFields(session)).toEqual({
      cumulativeInputTokens: 9717,
      cumulativeOutputTokens: 3,
    });
  });

  it('preserves cache counters from the final streamed SSE usage chunk', async () => {
    const { result, usageLog } = await runCompatQuery(() =>
      sseCompletionResponse({
        prompt_tokens: 9717,
        completion_tokens: 3,
        total_tokens: 9720,
        prompt_tokens_details: { cached_tokens: 9600 },
      }),
    );

    expect(result.cachedInputTokens).toBe(9600);
    expect(usageLog).toMatchObject({
      inputTokens: 9717,
      cachedInputTokens: 9600,
      uncachedInputTokens: 117,
      outputTokens: 3,
      totalTokens: 9720,
    });
  });
});
