// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { OpenAICompatObservationProvider } from '../../../src/server/generation/providers/OpenAICompatObservationProvider.js';
import {
  SERVER_MAX_PAID_SENDS_PER_JOB,
  ServerClassifiedProviderError,
} from '../../../src/server/generation/providers/shared/error-classification.js';
import type { ServerGenerationContext } from '../../../src/server/generation/providers/shared/types.js';
import { resetReasoningFieldRejectionsForTesting } from '../../../src/services/worker/reasoning-budget.js';
import { resetUnusableBaseUrlWarningsForTesting } from '../../../src/shared/chat-completions-url.js';
import { logger } from '../../../src/utils/logger.js';

function makeContext(overrides: {
  attempts?: number;
  serverSessionId?: string | null;
  noEvents?: boolean;
  privateOnly?: boolean;
} = {}): ServerGenerationContext {
  const serverSessionId = overrides.serverSessionId === undefined ? null : overrides.serverSessionId;
  return {
    job: {
      id: 'job-compat-1',
      projectId: 'proj-1',
      teamId: 'team-1',
      agentEventId: 'evt-1',
      sourceType: 'agent_event',
      sourceId: 'evt-1',
      serverSessionId,
      jobType: 'observation_generate_for_event',
      status: 'processing',
      idempotencyKey: 'k-1',
      bullmqJobId: null,
      attempts: overrides.attempts ?? 1,
      maxAttempts: 3,
      nextAttemptAtEpoch: null,
      lockedAtEpoch: null,
      lockedBy: null,
      completedAtEpoch: null,
      failedAtEpoch: null,
      cancelledAtEpoch: null,
      lastError: null,
      payload: {},
      createdAtEpoch: 0,
      updatedAtEpoch: 0,
    },
    events: overrides.noEvents
      ? []
      : [
          {
            id: 'evt-1',
            projectId: 'proj-1',
            teamId: 'team-1',
            serverSessionId,
            sourceAdapter: 'api',
            sourceEventId: null,
            idempotencyKey: 'k-1',
            eventType: 'tool_use',
            payload: overrides.privateOnly
              ? '<private>secret</private>'
              : { tool: 'bash', input: 'ls -la' },
            metadata: {},
            occurredAtEpoch: 0,
            receivedAtEpoch: 0,
            createdAtEpoch: 0,
          },
        ],
    project: {
      projectId: 'proj-1',
      teamId: 'team-1',
      serverSessionId,
      projectName: 'demo',
    },
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function headerValue(headers: HeadersInit | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === target);
    return found?.[1];
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

describe('OpenAICompatObservationProvider', () => {
  const spies: Array<{ mockRestore(): void }> = [];

  beforeEach(() => {
    resetReasoningFieldRejectionsForTesting();
  });

  afterEach(() => {
    resetReasoningFieldRejectionsForTesting();
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  it('sends POST <baseUrl>/chat/completions with standard body fields and never sends OpenRouter headers or usage.include', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const provider = new OpenAICompatObservationProvider({
      apiKey: 'nvapi-test-key',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      maxOutputTokens: 2048,
      fetchImpl: (async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return jsonResponse(200, {
          choices: [{ message: { content: '<observation>done</observation>' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        });
      }) as typeof fetch,
    });

    const result = await provider.generate(makeContext());

    expect(capturedUrl).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    expect(capturedInit?.method).toBe('POST');
    expect(headerValue(capturedInit?.headers, 'Authorization')).toBe('Bearer nvapi-test-key');
    expect(headerValue(capturedInit?.headers, 'HTTP-Referer')).toBeUndefined();
    expect(headerValue(capturedInit?.headers, 'X-OpenRouter-Title')).toBeUndefined();
    expect(headerValue(capturedInit?.headers, 'X-OpenRouter-Categories')).toBeUndefined();
    expect(headerValue(capturedInit?.headers, 'X-Title')).toBeUndefined();

    const body = JSON.parse(String(capturedInit?.body)) as Record<string, unknown>;
    expect(body.model).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
    expect(Array.isArray(body.messages)).toBe(true);
    expect(body.temperature).toBe(0.3);
    expect(body.stream).toBe(false);
    expect(body.max_tokens).toBe(2048);
    expect(body.usage).toBeUndefined();

    expect(result.providerLabel).toBe('openai-compatible');
    expect(result.modelId).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
    expect(result.tokensUsed).toBe(15);
    expect(result.rawText).toBe('<observation>done</observation>');
  });

  it('omits Authorization header entirely when apiKey is empty or undefined', async () => {
    for (const apiKey of [undefined, '', '   ']) {
      let capturedHeaders: HeadersInit | undefined;
      const provider = new OpenAICompatObservationProvider({
        apiKey,
        baseUrl: 'http://localhost:11434/v1',
        model: 'qwen3:8b',
        fetchImpl: (async (_input, init) => {
          capturedHeaders = init?.headers;
          return jsonResponse(200, {
            choices: [{ message: { content: '<observation>local</observation>' }, finish_reason: 'stop' }],
          });
        }) as typeof fetch,
      });

      await provider.generate(makeContext());
      expect(headerValue(capturedHeaders, 'Authorization')).toBeUndefined();
    }
  });

  it('returns providerLabel openai-compatible and modelId on noEvents and skippedAll short-circuits', async () => {
    let fetchCalls = 0;
    const provider = new OpenAICompatObservationProvider({
      baseUrl: 'http://localhost:1234/v1',
      model: 'local-model',
      fetchImpl: (async () => {
        fetchCalls++;
        if (!(fetchCalls <= 1)) throw new Error(`unexpected fetch call #${fetchCalls}`);
        return jsonResponse(200, {});
      }) as typeof fetch,
    });

    const noEventsRes = await provider.generate(makeContext({ noEvents: true }));
    expect(noEventsRes.providerLabel).toBe('openai-compatible');
    expect(noEventsRes.modelId).toBe('local-model');
    expect(noEventsRes.rawText).toBe('<skip_summary reason="no_events_loaded" />');

    const skippedRes = await provider.generate(makeContext({ privateOnly: true }));
    expect(skippedRes.providerLabel).toBe('openai-compatible');
    expect(skippedRes.modelId).toBe('local-model');
    expect(skippedRes.rawText).toBe('<skip_summary reason="all_events_private" />');
    expect(fetchCalls).toBe(0);
  });

  it('sends sessionHeader from context.project.serverSessionId ?? context.job.id when configured', async () => {
    const captured: Array<string | undefined> = [];
    const provider = new OpenAICompatObservationProvider({
      apiKey: 'key',
      baseUrl: 'https://go.opencode.ai/v1',
      model: 'm',
      sessionHeader: 'x-opencode-session',
      fetchImpl: (async (_input, init) => {
        captured.push(headerValue(init?.headers, 'x-opencode-session'));
        return jsonResponse(200, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
      }) as typeof fetch,
    });

    await provider.generate(makeContext({ serverSessionId: 'srv-sess-42' }));
    await provider.generate(makeContext({ serverSessionId: null }));

    expect(captured).toEqual(['srv-sess-42', 'job-compat-1']);
  });

  it('applies reasoningMode (off default / effort-none / on) and explicit reasoningEffort', async () => {
    const sendWith = async (opts: Partial<ConstructorParameters<typeof OpenAICompatObservationProvider>[0]>) => {
      let body: Record<string, unknown> = {};
      const provider = new OpenAICompatObservationProvider({
        baseUrl: 'https://compat.example/v1',
        model: 'test-model',
        fetchImpl: (async (_input, init) => {
          body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return jsonResponse(200, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
        }) as typeof fetch,
        ...opts,
      });
      await provider.generate(makeContext());
      return body;
    };

    const defaultOff = await sendWith({});
    expect(defaultOff.reasoning).toEqual({ enabled: false });
    expect(defaultOff.reasoning_effort).toBeUndefined();

    const effortNone = await sendWith({ reasoningOff: 'effort-none' });
    expect(effortNone.reasoning_effort).toBe('none');
    expect(effortNone.reasoning).toBeUndefined();

    const modeOn = await sendWith({ reasoningMode: 'on' });
    expect(modeOn.reasoning).toBeUndefined();
    expect(modeOn.reasoning_effort).toBeUndefined();

    const explicitEffort = await sendWith({ reasoningMode: 'on', reasoningEffort: 'low' });
    expect(explicitEffort.reasoning_effort).toBe('low');
    expect(explicitEffort.reasoning).toBeUndefined();
  });

  it('retries 400 max_tokens -> max_completion_tokens (#4003)', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const provider = new OpenAICompatObservationProvider({
      apiKey: 'key',
      baseUrl: 'https://compat.example/v1',
      model: 'gpt-5',
      maxOutputTokens: 1024,
      fetchImpl: (async (_input, init) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (bodies.length === 1) {
          return jsonResponse(400, {
            error: {
              message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
            },
          });
        }
        return jsonResponse(200, {
          choices: [{ message: { content: '<observation>ok</observation>' }, finish_reason: 'stop' }],
          usage: { total_tokens: 22 },
        });
      }) as typeof fetch,
    });

    const result = await provider.generate(makeContext());
    expect(result.rawText).toBe('<observation>ok</observation>');
    expect(bodies).toHaveLength(2);
    expect(bodies[0].max_tokens).toBe(1024);
    expect(bodies[1].max_tokens).toBeUndefined();
    expect(bodies[1].max_completion_tokens).toBe(1024);
  });

  it('retries 400 unknown reasoning field (vLLM) and remembers it per (url, reasoning)', async () => {
    spies.push(spyOn(logger, 'warn').mockImplementation(() => {}));
    const bodies: Array<Record<string, unknown>> = [];
    const baseUrl = 'https://vllm.example/v1';

    const provider = new OpenAICompatObservationProvider({
      baseUrl,
      model: 'qwen3',
      fetchImpl: (async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        if ('reasoning' in body) {
          return jsonResponse(400, {
            error: { message: 'Extra inputs are not permitted: reasoning' },
          });
        }
        return jsonResponse(200, {
          choices: [{ message: { content: '<observation>vllm</observation>' }, finish_reason: 'stop' }],
        });
      }) as typeof fetch,
    });

    const first = await provider.generate(makeContext());
    expect(first.rawText).toBe('<observation>vllm</observation>');
    expect(bodies).toHaveLength(2);
    expect(bodies[0].reasoning).toEqual({ enabled: false });
    expect(bodies[1].reasoning).toBeUndefined();

    // Second request to the same URL remembers the rejection and omits reasoning on the first try.
    const second = await provider.generate(makeContext());
    expect(second.rawText).toBe('<observation>vllm</observation>');
    expect(bodies).toHaveLength(3);
    expect(bodies[2].reasoning).toBeUndefined();

    // A different reasoning field (reasoning_effort) is tracked independently per (url, reasoning).
    const effortBodies: Array<Record<string, unknown>> = [];
    const effortProvider = new OpenAICompatObservationProvider({
      baseUrl,
      model: 'qwen3',
      reasoningOff: 'effort-none',
      fetchImpl: (async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        effortBodies.push(body);
        return jsonResponse(200, {
          choices: [{ message: { content: '<observation>effort</observation>' }, finish_reason: 'stop' }],
        });
      }) as typeof fetch,
    });
    await effortProvider.generate(makeContext());
    expect(effortBodies[0].reasoning_effort).toBe('none');
  });

  it('retries 400 mandatory reasoning (#5265) without remembering per URL', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const provider = new OpenAICompatObservationProvider({
      apiKey: 'key',
      baseUrl: 'https://router.example/v1',
      model: 'reasoner-model',
      fetchImpl: (async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        if ('reasoning' in body) {
          return jsonResponse(400, {
            error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.' },
          });
        }
        return jsonResponse(200, {
          choices: [{ message: { content: '<observation>mandatory</observation>' }, finish_reason: 'stop' }],
        });
      }) as typeof fetch,
    });

    const first = await provider.generate(makeContext());
    expect(first.rawText).toBe('<observation>mandatory</observation>');
    expect(bodies).toHaveLength(2);
    expect(bodies[0].reasoning).toEqual({ enabled: false });
    expect(bodies[1].reasoning).toBeUndefined();

    // Second request still sends reasoning: { enabled: false } first because #5265 is not remembered per URL.
    await provider.generate(makeContext());
    expect(bodies).toHaveLength(4);
    expect(bodies[2].reasoning).toEqual({ enabled: false });
    expect(bodies[3].reasoning).toBeUndefined();
  });

  it('retries once on length-truncated empty reply respecting SERVER_MAX_PAID_SENDS_PER_JOB and combining billedTokensAcrossRetry', async () => {
    spies.push(spyOn(logger, 'error').mockImplementation(() => {}));
    const bodies: Array<Record<string, unknown>> = [];
    const provider = new OpenAICompatObservationProvider({
      apiKey: 'key',
      baseUrl: 'https://compat.example/v1',
      model: 'thinking-model',
      reasoningMode: 'on',
      fetchImpl: (async (_input, init) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (bodies.length === 1) {
          return jsonResponse(200, {
            choices: [{ message: { content: '' }, finish_reason: 'length' }],
            usage: { total_tokens: 40 },
          });
        }
        return jsonResponse(200, {
          choices: [{ message: { content: '<observation>retried</observation>' }, finish_reason: 'stop' }],
          usage: { total_tokens: 60 },
        });
      }) as typeof fetch,
    });

    const result = await provider.generate(makeContext({ attempts: 1 }));
    expect(bodies).toHaveLength(2);
    expect(bodies[0].reasoning).toBeUndefined();
    expect(bodies[1].reasoning).toEqual({ enabled: false });
    expect(result.rawText).toBe('<observation>retried</observation>');
    expect(result.tokensUsed).toBe(100);

    // On final paid-send attempt, do not buy an extra retry.
    const exhaustedBodies: Array<Record<string, unknown>> = [];
    const exhaustedProvider = new OpenAICompatObservationProvider({
      apiKey: 'key',
      baseUrl: 'https://compat.example/v1',
      model: 'thinking-model',
      reasoningMode: 'on',
      fetchImpl: (async (_input, init) => {
        exhaustedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return jsonResponse(200, {
          choices: [{ message: { content: '' }, finish_reason: 'length' }],
          usage: { total_tokens: 40 },
        });
      }) as typeof fetch,
    });

    const exhaustedResult = await exhaustedProvider.generate(makeContext({ attempts: SERVER_MAX_PAID_SENDS_PER_JOB }));
    expect(exhaustedBodies).toHaveLength(1);
    expect(exhaustedResult.rawText).toBe('');
    expect(exhaustedResult.tokensUsed).toBe(40);
  });

  it('strips leading <think>...</think> blocks from message.content', async () => {
    const provider = new OpenAICompatObservationProvider({
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen3',
      fetchImpl: (async () => jsonResponse(200, {
        choices: [{
          message: { content: '  <think>internal chain of thought</think>\n<observation>clean</observation>' },
          finish_reason: 'stop',
        }],
      })) as typeof fetch,
    });

    const result = await provider.generate(makeContext());
    expect(result.rawText).toBe('<observation>clean</observation>');
  });

  it('merges extraBody while protecting PROTECTED_EXTRA_BODY_KEYS, stripping reasoning/reasoning_effort when active/resend, and dropping on cmem.ai', async () => {
    // 1. Protects PROTECTED_EXTRA_BODY_KEYS and keeps custom fields
    let body1: Record<string, unknown> = {};
    const p1 = new OpenAICompatObservationProvider({
      apiKey: 'key',
      baseUrl: 'https://compat.example/v1',
      model: 'my-model',
      extraBody: {
        model: 'hijack',
        messages: [],
        stream: true,
        max_tokens: 999999,
        max_completion_tokens: 999999,
        top_p: 0.9,
      },
      fetchImpl: (async (_input, init) => {
        body1 = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse(200, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
      }) as typeof fetch,
    });
    await p1.generate(makeContext());
    expect(body1.model).toBe('my-model');
    expect(body1.stream).toBe(false);
    expect(body1.max_tokens).toBe(4096);
    expect(body1.max_completion_tokens).toBeUndefined();
    expect(body1.top_p).toBe(0.9);

    // 2. Strips reasoning / reasoning_effort from extraBody when reasoningEffort is active
    let body2: Record<string, unknown> = {};
    const p2 = new OpenAICompatObservationProvider({
      apiKey: 'key',
      baseUrl: 'https://compat.example/v1',
      model: 'my-model',
      reasoningEffort: 'low',
      extraBody: {
        reasoning: { enabled: true },
        reasoning_effort: 'high',
        top_p: 0.8,
      },
      fetchImpl: (async (_input, init) => {
        body2 = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse(200, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
      }) as typeof fetch,
    });
    await p2.generate(makeContext());
    expect(body2.reasoning).toBeUndefined();
    expect(body2.reasoning_effort).toBe('low');
    expect(body2.top_p).toBe(0.8);

    // 3. Strips reasoning / reasoning_effort from extraBody on forceReasoningOff retry
    spies.push(spyOn(logger, 'error').mockImplementation(() => {}));
    const bodies3: Array<Record<string, unknown>> = [];
    const p3 = new OpenAICompatObservationProvider({
      apiKey: 'key',
      baseUrl: 'https://compat.example/v1',
      model: 'my-model',
      reasoningMode: 'on',
      extraBody: {
        reasoning: { enabled: true },
        reasoning_effort: 'high',
        top_p: 0.7,
      },
      fetchImpl: (async (_input, init) => {
        bodies3.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (bodies3.length === 1) {
          return jsonResponse(200, { choices: [{ message: { content: '' }, finish_reason: 'length' }] });
        }
        return jsonResponse(200, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
      }) as typeof fetch,
    });
    await p3.generate(makeContext());
    expect(bodies3[1].reasoning).toEqual({ enabled: false });
    expect(bodies3[1].reasoning_effort).toBeUndefined();
    expect(bodies3[1].top_p).toBe(0.7);

    // 4. Strips reasoning / reasoning_effort from extraBody on resend omitReasoning (#5265)
    const bodies4: Array<Record<string, unknown>> = [];
    const p4 = new OpenAICompatObservationProvider({
      apiKey: 'key',
      baseUrl: 'https://router2.example/v1',
      model: 'my-model',
      extraBody: {
        reasoning: { enabled: false },
        reasoning_effort: 'low',
        top_p: 0.6,
      },
      fetchImpl: (async (_input, init) => {
        bodies4.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (bodies4.length === 1) {
          return jsonResponse(400, { error: { message: 'Reasoning is mandatory and cannot be disabled' } });
        }
        return jsonResponse(200, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
      }) as typeof fetch,
    });
    await p4.generate(makeContext());
    expect(bodies4[1].reasoning).toBeUndefined();
    expect(bodies4[1].reasoning_effort).toBeUndefined();
    expect(bodies4[1].top_p).toBe(0.6);

    // 5. Drops extraBody on cmem.ai URLs
    let body5: Record<string, unknown> = {};
    const p5 = new OpenAICompatObservationProvider({
      apiKey: 'key',
      baseUrl: 'https://cmem.ai/api/inference/v1',
      model: 'my-model',
      extraBody: { top_p: 0.5, custom_field: 'dropped' },
      fetchImpl: (async (_input, init) => {
        body5 = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse(200, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
      }) as typeof fetch,
    });
    await p5.generate(makeContext());
    expect(body5.top_p).toBeUndefined();
    expect(body5.custom_field).toBeUndefined();
  });

  it('names CLAUDE_MEM_OPENAI_COMPAT_BASE_URL, not the OpenRouter setting, when the base URL is not http(s)', () => {
    resetUnusableBaseUrlWarningsForTesting();
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    spies.push(warn);
    new OpenAICompatObservationProvider({ baseUrl: 'compat.example/v1', model: 'm' });
    const messages = warn.mock.calls.map(call => String(call[1]));
    expect(messages.some(message => message.includes('CLAUDE_MEM_OPENAI_COMPAT_BASE_URL'))).toBe(true);
    expect(messages.some(message => message.includes('CLAUDE_MEM_OPENROUTER_BASE_URL'))).toBe(false);
    resetUnusableBaseUrlWarningsForTesting();
  });

  it('classifies HTTP errors via ServerClassifiedProviderError', async () => {
    const provider = new OpenAICompatObservationProvider({
      apiKey: 'key',
      baseUrl: 'https://compat.example/v1',
      model: 'm',
      fetchImpl: (async () => jsonResponse(429, { error: { message: 'rate limit' } })) as typeof fetch,
    });
    await expect(provider.generate(makeContext())).rejects.toBeInstanceOf(ServerClassifiedProviderError);
  });
});
