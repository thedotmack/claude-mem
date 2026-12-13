// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OpenAICompatProvider,
  openAICompatReasoningBudgetTokens,
  resolveOpenAICompatConfig,
} from '../../src/services/worker/OpenAICompatProvider.js';
import {
  OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT,
  resetReasoningFieldRejectionsForTesting,
} from '../../src/services/worker/reasoning-budget.js';
import { DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS } from '../../src/services/worker/context-window.js';
import { logger } from '../../src/utils/logger.js';
import type { ConversationMessage } from '../../src/services/worker-types.js';

const ENV_KEYS = [
  'CLAUDE_MEM_PROVIDER',
  'CLAUDE_MEM_OPENAI_COMPAT_PRESET',
  'CLAUDE_MEM_OPENAI_COMPAT_API_KEY',
  'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL',
  'CLAUDE_MEM_OPENAI_COMPAT_MODEL',
  'CLAUDE_MEM_OPENAI_COMPAT_REASONING',
  'CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT',
  'CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY',
  'CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS',
  'CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW',
] as const;

const HISTORY: ConversationMessage[] = [{ role: 'user', content: 'Observe this tool call.' }];

function sseReply(content: string, finishReason: string = 'stop'): Response {
  const body = [
    `data: ${JSON.stringify({
      id: 'chatcmpl-1',
      model: 'test-model',
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    })}`,
    `data: ${JSON.stringify({
      id: 'chatcmpl-1',
      model: 'test-model',
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 },
    })}`,
    'data: [DONE]',
  ].join('\n\n') + '\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('openAICompatReasoningBudgetTokens', () => {
  it('adds reasoning budget matching effort and 0 for off/none/answer-only/retry/omitted', () => {
    expect(openAICompatReasoningBudgetTokens({})).toBe(0);
    expect(openAICompatReasoningBudgetTokens({ effort: 'none' })).toBe(0);
    expect(openAICompatReasoningBudgetTokens({ effort: 'low' })).toBe(OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.low);
    expect(openAICompatReasoningBudgetTokens({ effort: 'medium' })).toBe(OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.medium);
    expect(openAICompatReasoningBudgetTokens({ effort: 'high' })).toBe(OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.high);
    expect(openAICompatReasoningBudgetTokens({ effort: 'xhigh' })).toBe(OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.high);
    expect(openAICompatReasoningBudgetTokens({ effort: 'max' })).toBe(OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.high);

    expect(openAICompatReasoningBudgetTokens({ effort: 'high', forceReasoningOff: true })).toBe(0);
    expect(openAICompatReasoningBudgetTokens({ effort: 'high', omitReasoning: true })).toBe(0);
    expect(openAICompatReasoningBudgetTokens({ effort: 'high', plainText: true })).toBe(0);
    expect(openAICompatReasoningBudgetTokens({
      effort: 'high',
      label: { kind: 'field_compression', sessionId: 's1' },
    })).toBe(0);
    expect(openAICompatReasoningBudgetTokens({ alwaysThinking: true, plainText: true })).toBe(
      OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.low,
    );
  });

  it('bounds the added reasoning allowance to the remaining model context window', () => {
    // 16,384 window with 4,096 answer cap and 500 prompt tokens leaves 11,788 for reasoning.
    expect(openAICompatReasoningBudgetTokens({
      effort: 'high',
      maxOutputTokens: 4096,
      contextWindowTokens: 16384,
      promptTokens: 500,
    })).toBe(11788);

    // Lowering maxOutputTokens still keeps combined output inside window - prompt.
    expect(openAICompatReasoningBudgetTokens({
      effort: 'high',
      maxOutputTokens: 1024,
      contextWindowTokens: 16384,
      promptTokens: 500,
    })).toBe(14860);

    // When the prompt already fills the remaining headroom, no reasoning budget is added.
    expect(openAICompatReasoningBudgetTokens({
      effort: 'high',
      maxOutputTokens: 4096,
      contextWindowTokens: 16384,
      promptTokens: 13000,
    })).toBe(0);
  });
});

describe('OpenAICompatProvider reasoning budget and answer-only behavior', () => {
  let tempDir: string;
  let settingsPath: string;
  let savedEnv: Record<string, string | undefined>;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'cmem-compat-budget-'));
    settingsPath = join(tempDir, 'settings.json');
    savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
    for (const key of ENV_KEYS) delete process.env[key];
    originalFetch = globalThis.fetch;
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

  it('adds reasoning budget to max_tokens on effort turns and drops it on the reasoning-off retry', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'reasoning-model',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'on',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT: 'high',
    }));
    const config = resolveOpenAICompatConfig(settingsPath);
    const bodies: Record<string, unknown>[] = [];
    const errorSpy = spyOn(logger, 'error').mockImplementation(() => {});
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        if (bodies.length === 1) {
          return sseReply('', 'length');
        }
        return sseReply('<observation><title>Recovered</title></observation>', 'stop');
      }) as typeof globalThis.fetch;

      const provider = new OpenAICompatProvider();
      const result = await (provider as any).query(HISTORY, config);

      expect(bodies).toHaveLength(2);
      expect(bodies[0]?.reasoning_effort).toBe('high');
      expect(bodies[0]?.max_tokens).toBe(
        DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS + OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.high,
      );
      expect(bodies[1]?.reasoning_effort).toBe('none');
      expect(bodies[1]?.max_tokens).toBe(DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS);
      expect(result.content).toContain('Recovered');
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('keeps default max_tokens and disables reasoning for field_compression and plainText turns even when effort is high', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'reasoning-model',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'on',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT: 'high',
    }));
    const config = resolveOpenAICompatConfig(settingsPath);
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sseReply('condensed summary', 'stop');
    }) as typeof globalThis.fetch;

    const provider = new OpenAICompatProvider();
    await (provider as any).query(HISTORY, config, undefined, undefined, undefined, {
      kind: 'field_compression',
      sessionId: 'session-1',
    });
    await (provider as any).query(HISTORY, { ...config, plainText: true });

    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body.reasoning_effort).toBe('none');
      expect(body.max_tokens).toBe(DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS);
    }
  });

  it('drops the reasoning budget when the endpoint rejects reasoning_effort as an unknown parameter', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://strict-vllm.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'strict-model',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'on',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT: 'medium',
    }));
    const config = resolveOpenAICompatConfig(settingsPath);
    const bodies: Record<string, unknown>[] = [];
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        if (bodies.length === 1) {
          return new Response(
            JSON.stringify({ error: { message: 'Unsupported parameter: reasoning_effort' } }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          );
        }
        return sseReply('<observation><title>Ok</title></observation>', 'stop');
      }) as typeof globalThis.fetch;

      const provider = new OpenAICompatProvider();
      await (provider as any).query(HISTORY, config);

      expect(bodies).toHaveLength(2);
      expect(bodies[0]?.reasoning_effort).toBe('medium');
      expect(bodies[0]?.max_tokens).toBe(
        DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS + OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.medium,
      );
      expect(bodies[1]?.reasoning_effort).toBeUndefined();
      expect(bodies[1]?.max_tokens).toBe(DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('bounds combined max_tokens to the configured model context window minus prompt tokens', async () => {
    process.env.CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW = '16384';
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'http://127.0.0.1:8080/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'local-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'local-16k-model',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'on',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT: 'high',
    }));
    const config = resolveOpenAICompatConfig(settingsPath);
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sseReply('<observation><title>Fits 16k window</title></observation>', 'stop');
    }) as typeof globalThis.fetch;

    const provider = new OpenAICompatProvider();
    await (provider as any).query(HISTORY, config);

    expect(bodies).toHaveLength(1);
    const maxTokens = bodies[0]?.max_tokens as number;
    expect(maxTokens).toBeGreaterThan(DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS);
    expect(maxTokens).toBeLessThan(16384);
    expect(maxTokens).toBeLessThan(
      DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS + OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.high,
    );
  });

  it('prevents extraBody reasoning from re-enabling thinking during field_compression when effort is unset', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'reasoning-model',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'on',
      CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY: JSON.stringify({
        reasoning: { enabled: true },
        top_p: 0.9,
      }),
    }));
    const config = resolveOpenAICompatConfig(settingsPath);
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sseReply('condensed summary', 'stop');
    }) as typeof globalThis.fetch;

    const provider = new OpenAICompatProvider();
    await (provider as any).query(HISTORY, config, undefined, undefined, undefined, {
      kind: 'field_compression',
      sessionId: 'session-extra-body',
    });

    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.reasoning).toEqual({ enabled: false });
    expect(bodies[0]?.top_p).toBe(0.9);
    expect(bodies[0]?.max_tokens).toBe(DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS);
  });
});
