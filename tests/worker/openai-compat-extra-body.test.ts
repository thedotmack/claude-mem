// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OpenAICompatProvider,
  buildOpenAICompatRequestBody,
  resetOpenAICompatExtraBodyWarningsForTesting,
  resolveOpenAICompatConfig,
} from '../../src/services/worker/OpenAICompatProvider.js';
import { PaidSendBudget } from '../../src/services/worker/paid-send-budget.js';
import {
  endpointRejectsReasoningField,
  requestDisablesReasoning,
  resetReasoningFieldRejectionsForTesting,
} from '../../src/services/worker/reasoning-budget.js';
import { STREAMED_REQUEST_FIELDS } from '../../src/services/worker/streamed-chat-completion.js';
import { logger } from '../../src/utils/logger.js';
import type { ConversationMessage } from '../../src/services/worker-types.js';

const ENV_KEYS = [
  'CLAUDE_MEM_PROVIDER',
  'CLAUDE_MEM_OPENAI_COMPAT_PRESET',
  'CLAUDE_MEM_OPENAI_COMPAT_API_KEY',
  'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL',
  'CLAUDE_MEM_OPENAI_COMPAT_MODEL',
  'CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY',
  'CLAUDE_MEM_OPENAI_COMPAT_REASONING',
  'CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT',
] as const;

const CUSTOM_URL = 'https://compat.example/v1/chat/completions';
const CMEM_URL = 'https://cmem.ai/api/inference/v1/chat/completions';
const HISTORY: ConversationMessage[] = [{ role: 'user', content: 'Summarize session' }];
const MESSAGES = [{ role: 'user' as const, content: 'Summarize session' }];

function sseBody(content: string, finishReason: string = 'stop'): string {
  return [
    `data: ${JSON.stringify({
      id: 'chatcmpl-1',
      model: 'test-model',
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    })}`,
    `data: ${JSON.stringify({
      id: 'chatcmpl-1',
      model: 'test-model',
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    })}`,
    'data: [DONE]',
  ].join('\n\n') + '\n\n';
}

describe('openai-compat extra body & #5265 parity', () => {
  let tempDir: string;
  let settingsPath: string;
  let savedEnv: Record<string, string | undefined>;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'cmem-compat-extra-'));
    settingsPath = join(tempDir, 'settings.json');
    savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
    for (const key of ENV_KEYS) delete process.env[key];
    originalFetch = globalThis.fetch;
    resetOpenAICompatExtraBodyWarningsForTesting();
    resetReasoningFieldRejectionsForTesting();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('produces identical baseline request body when extra body is unset or empty', () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'test-model',
    }));
    const unsetConfig = resolveOpenAICompatConfig(settingsPath);
    expect(unsetConfig.extraBody).toBeUndefined();

    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'test-model',
      CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY: '   ',
    }));
    const emptyConfig = resolveOpenAICompatConfig(settingsPath);
    expect(emptyConfig.extraBody).toBeUndefined();

    const baseline = buildOpenAICompatRequestBody({
      model: 'test-model',
      messages: MESSAGES,
      apiUrl: CUSTOM_URL,
      liveness: { idleTimeoutMs: 1000, capMs: 5000 },
      reasoning: { reasoning: { enabled: false } },
    });
    const withUnset = buildOpenAICompatRequestBody({
      model: 'test-model',
      messages: MESSAGES,
      apiUrl: CUSTOM_URL,
      liveness: { idleTimeoutMs: 1000, capMs: 5000 },
      reasoning: { reasoning: { enabled: false } },
      extraBody: emptyConfig.extraBody,
    });
    expect(withUnset).toEqual(baseline);
  });

  it('merges CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY from env JSON string and settings.json object', async () => {
    process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = 'https://compat.example/v1';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY = 'test-key';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'qwen-32b';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY = '{"chat_template_kwargs":{"enable_thinking":false}}';
    writeFileSync(settingsPath, '{}');

    const envConfig = resolveOpenAICompatConfig(settingsPath);
    expect(envConfig.extraBody).toEqual({ chat_template_kwargs: { enable_thinking: false } });

    delete process.env.CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY;
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'qwen-32b',
      CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY: { chat_template_kwargs: { enable_thinking: false } },
    }));

    const fileConfig = resolveOpenAICompatConfig(settingsPath);
    expect(fileConfig.extraBody).toEqual({ chat_template_kwargs: { enable_thinking: false } });

    let capturedBody: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(sseBody('<observation>ok</observation>'), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof globalThis.fetch;

    const provider = new OpenAICompatProvider();
    await (provider as any).query(HISTORY, fileConfig);

    expect(capturedBody?.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(capturedBody?.model).toBe('qwen-32b');
  });

  it('warns once per invalid extraBody value (malformed JSON, array, primitive) and ignores it', () => {
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const base = {
        CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
        CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
        CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'test-model',
      };

      for (const badValue of ['{not-json', [1, 2], 42, true]) {
        writeFileSync(settingsPath, JSON.stringify({ ...base, CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY: badValue }));
        expect(resolveOpenAICompatConfig(settingsPath).extraBody).toBeUndefined();
        expect(resolveOpenAICompatConfig(settingsPath).extraBody).toBeUndefined();
      }

      expect(warnSpy).toHaveBeenCalledTimes(4);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('strips protected keys with a one-time warning and preserves vendor keys', () => {
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      writeFileSync(settingsPath, JSON.stringify({
        CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
        CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
        CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'test-model',
        CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY: {
          messages: [{ role: 'system', content: 'hijack' }],
          model: 'other-model',
          models: ['a', 'b'],
          stream: false,
          stream_options: { include_usage: false },
          max_tokens: 999999,
          max_completion_tokens: 999999,
          top_p: 0.85,
        },
      }));

      const first = resolveOpenAICompatConfig(settingsPath);
      const second = resolveOpenAICompatConfig(settingsPath);
      expect(first.extraBody).toEqual({ top_p: 0.85 });
      expect(second.extraBody).toEqual({ top_p: 0.85 });
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('strips reasoning and reasoning_effort from extraBody with one-time overlap warning when REASONING_EFFORT is set', () => {
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      writeFileSync(settingsPath, JSON.stringify({
        CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
        CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
        CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'test-model',
        CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT: 'medium',
        CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY: {
          reasoning: { enabled: false },
          reasoning_effort: 'high',
          top_p: 0.9,
        },
      }));

      const config1 = resolveOpenAICompatConfig(settingsPath);
      const config2 = resolveOpenAICompatConfig(settingsPath);
      expect(config1.reasoningEffort).toBe('medium');
      expect(config1.extraBody).toEqual({ top_p: 0.9 });
      expect(config2.extraBody).toEqual({ top_p: 0.9 });
      expect(warnSpy).toHaveBeenCalledTimes(1);

      const body = buildOpenAICompatRequestBody({
        model: 'test-model',
        messages: MESSAGES,
        apiUrl: CUSTOM_URL,
        reasoning: { reasoning_effort: 'medium' },
        reasoningEffort: config1.reasoningEffort,
        extraBody: {
          reasoning: { enabled: false },
          reasoning_effort: 'high',
          top_p: 0.9,
        },
      });
      expect(body.reasoning_effort).toBe('medium');
      expect(body.reasoning).toBeUndefined();
      expect(body.top_p).toBe(0.9);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('strips reasoning fields (and response_format on plainText) on plainText, forceReasoningOff, and omitReasoning', () => {
    const extraBody = {
      reasoning: { enabled: false },
      reasoning_effort: 'high',
      response_format: { type: 'json_object' },
      top_p: 0.8,
    };

    const plain = buildOpenAICompatRequestBody({
      model: 'test-model',
      messages: MESSAGES,
      apiUrl: CUSTOM_URL,
      extraBody,
      plainText: true,
    });
    expect(plain.reasoning).toBeUndefined();
    expect(plain.reasoning_effort).toBeUndefined();
    expect(plain.response_format).toBeUndefined();
    expect(plain.top_p).toBe(0.8);

    const forced = buildOpenAICompatRequestBody({
      model: 'test-model',
      messages: MESSAGES,
      apiUrl: CUSTOM_URL,
      reasoning: { reasoning: { enabled: false } },
      extraBody,
      forceReasoningOff: true,
    });
    expect(forced.reasoning).toEqual({ enabled: false });
    expect(forced.reasoning_effort).toBeUndefined();
    expect(forced.response_format).toBeUndefined();
    expect(forced.top_p).toBe(0.8);

    const omitted = buildOpenAICompatRequestBody({
      model: 'test-model',
      messages: MESSAGES,
      apiUrl: CUSTOM_URL,
      reasoning: undefined,
      extraBody,
      omitReasoning: true,
    });
    expect(omitted.reasoning).toBeUndefined();
    expect(omitted.reasoning_effort).toBeUndefined();
    expect(omitted.response_format).toEqual({ type: 'json_object' });
    expect(omitted.top_p).toBe(0.8);
  });

  it('does not waste a second paid send on length-truncated empty reply when extraBody already disables reasoning', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'test-model',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'on',
      CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY: { reasoning: { enabled: false } },
    }));
    const config = resolveOpenAICompatConfig(settingsPath);
    const firstBody = buildOpenAICompatRequestBody({
      model: config.model,
      messages: MESSAGES,
      apiUrl: config.apiUrl,
      extraBody: config.extraBody,
    });
    expect(requestDisablesReasoning(firstBody)).toBe(true);

    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (!(calls <= 2)) throw new Error(`unexpected fetch call #${calls}`);
      return new Response(sseBody('', 'length'), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof globalThis.fetch;

    const budget = new PaidSendBudget(4);
    const provider = new OpenAICompatProvider();
    const result = await (provider as any).query(HISTORY, config, undefined, undefined, budget);

    expect(calls).toBe(1);
    expect(budget.spentPaidSends).toBe(1);
    expect(result.content).toBe('');
  });

  it('#5265 parity: resends once without reasoning/reasoning_effort on mandatory-reasoning 400 without remembering the URL', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://router.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'mandatory-model',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'off',
      CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY: {
        reasoning: { enabled: false },
        reasoning_effort: 'low',
        top_p: 0.9,
      },
    }));
    const config = resolveOpenAICompatConfig(settingsPath);

    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      if (bodies.length === 1) {
        return new Response(JSON.stringify({
          error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.', code: 400 },
        }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      return new Response(sseBody('<observation>ok</observation>'), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof globalThis.fetch;

    const provider = new OpenAICompatProvider();
    const result = await (provider as any).query(HISTORY, config);
    expect(result.content).toBe('<observation>ok</observation>');
    expect(bodies).toHaveLength(2);
    expect(bodies[0].reasoning).toEqual({ enabled: false });
    expect(bodies[1].reasoning).toBeUndefined();
    expect(bodies[1].reasoning_effort).toBeUndefined();
    expect(bodies[1].top_p).toBe(0.9);
    expect(endpointRejectsReasoningField(config.apiUrl, { reasoning: { enabled: false } })).toBe(false);

    // Subsequent request to the same router URL still sends the reasoning field.
    bodies.length = 0;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(sseBody('<observation>second</observation>'), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof globalThis.fetch;

    await (provider as any).query(HISTORY, config);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].reasoning).toEqual({ enabled: false });
  });

  it('#5265 parity: never resends when mandatory-reasoning arrives as an output_failure or on forceReasoningOff', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://router.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'mandatory-model',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'off',
    }));
    const config = resolveOpenAICompatConfig(settingsPath);

    // Case 1: output_failure (200 SSE stream with error event after output started)
    let outputFailureCalls = 0;
    globalThis.fetch = (async () => {
      outputFailureCalls += 1;
      if (!(outputFailureCalls <= 2)) throw new Error(`unexpected fetch call #${outputFailureCalls}`);
      const body = [
        `data: ${JSON.stringify({ id: 'chatcmpl-1', model: 'mandatory-model', choices: [{ index: 0, delta: { role: 'assistant', content: 'partial' }, finish_reason: null }] })}`,
        `data: ${JSON.stringify({ error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.', code: 400 } })}`,
      ].join('\n\n') + '\n\n';
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof globalThis.fetch;

    const provider = new OpenAICompatProvider();
    await expect((provider as any).query(HISTORY, config)).rejects.toThrow();
    expect(outputFailureCalls).toBe(1);

    // Case 2: forceReasoningOff (length-truncated empty retry)
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://router.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'mandatory-model',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'on',
    }));
    const onConfig = resolveOpenAICompatConfig(settingsPath);

    let forceCalls = 0;
    globalThis.fetch = (async () => {
      forceCalls += 1;
      if (forceCalls === 1) {
        return new Response(sseBody('', 'length'), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return new Response(JSON.stringify({
        error: { message: 'Reasoning is mandatory for this endpoint and cannot be disabled.', code: 400 },
      }), { status: 400, headers: { 'content-type': 'application/json' } });
    }) as typeof globalThis.fetch;

    const result = await (provider as any).query(HISTORY, onConfig, undefined, undefined, new PaidSendBudget(4));
    expect(forceCalls).toBe(2); // 1 initial + 1 forced retry, no #5265 resend on the forced retry
    expect(result.content).toBe('');
  });

  it('never merges extraBody on cmem.ai gateway URLs', () => {
    const body = buildOpenAICompatRequestBody({
      model: 'test-model',
      messages: MESSAGES,
      apiUrl: CMEM_URL,
      liveness: { idleTimeoutMs: 1000, capMs: 5000 },
      extraBody: { chat_template_kwargs: { enable_thinking: false }, top_p: 0.9 },
    });
    expect(body).toEqual({
      model: 'test-model',
      messages: MESSAGES,
      temperature: 0.3,
      ...STREAMED_REQUEST_FIELDS,
    });
  });

  it('resolves EXTRA_BODY, REASONING, and REASONING_EFFORT hermetically from tempSettingsPath', () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'test-model',
      CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY: { top_p: 0.7 },
      CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'on',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT: 'high',
    }));

    const config = resolveOpenAICompatConfig(settingsPath);
    expect(config.extraBody).toEqual({ top_p: 0.7 });
    expect(config.reasoningMode).toBe('on');
    expect(config.reasoningEffort).toBe('high');
  });
});
