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
  capReasoningEffortForSummaryTurn,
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

  it('caps a summary turn at the low budget while observation turns keep the effort', () => {
    expect(openAICompatReasoningBudgetTokens({
      effort: 'high',
      label: { kind: 'summary', sessionId: 's1' },
    })).toBe(OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.low);
    expect(openAICompatReasoningBudgetTokens({
      effort: 'high',
      label: { kind: 'observation', sessionId: 's1' },
    })).toBe(OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.high);
  });

  it('caps summary-turn efforts above low and passes none/low/unset through', () => {
    for (const effort of ['medium', 'high', 'xhigh', 'max'] as const) {
      expect(capReasoningEffortForSummaryTurn(effort, true)).toBe('low');
      expect(capReasoningEffortForSummaryTurn(effort, false)).toBe(effort);
    }
    expect(capReasoningEffortForSummaryTurn('none', true)).toBe('none');
    expect(capReasoningEffortForSummaryTurn('minimal', true)).toBe('minimal');
    expect(capReasoningEffortForSummaryTurn('low', true)).toBe('low');
    expect(capReasoningEffortForSummaryTurn(undefined, true)).toBeUndefined();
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

  it('sends a summary turn at low effort while observation turns keep the configured effort', async () => {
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
      return sseReply('<summary><request>r</request><investigated>i</investigated><learned>l</learned><completed>c</completed><next_steps>n</next_steps><notes>done</notes></summary>', 'stop');
    }) as typeof globalThis.fetch;

    const provider = new OpenAICompatProvider();
    await (provider as any).query(HISTORY, config, undefined, undefined, undefined, {
      kind: 'summary',
      sessionId: 'session-summary',
    });
    await (provider as any).query(HISTORY, config, undefined, undefined, undefined, {
      kind: 'observation',
      sessionId: 'session-observation',
    });

    expect(bodies).toHaveLength(2);
    // #7321: at the configured high effort the model keeps the conversation's
    // observation pattern instead of the forced <summary> marker, so a summary
    // turn asks for low.
    expect(bodies[0]?.reasoning_effort).toBe('low');
    expect(bodies[0]?.max_tokens).toBe(
      DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS + OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.low,
    );
    expect(bodies[1]?.reasoning_effort).toBe('high');
    expect(bodies[1]?.max_tokens).toBe(
      DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS + OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.high,
    );
  });

  it('leaves a summary turn without a reasoning field when no effort is configured', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'reasoning-model',
    }));
    const config = resolveOpenAICompatConfig(settingsPath);
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sseReply('<summary><request>r</request><investigated>i</investigated><learned>l</learned><completed>c</completed><next_steps>n</next_steps><notes>done</notes></summary>', 'stop');
    }) as typeof globalThis.fetch;

    const provider = new OpenAICompatProvider();
    await (provider as any).query(HISTORY, config, undefined, undefined, undefined, {
      kind: 'summary',
      sessionId: 'session-summary',
    });

    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.reasoning_effort).toBeUndefined();
    expect(bodies[0]?.reasoning).toEqual({ enabled: false });
    expect(bodies[0]?.max_tokens).toBe(DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS);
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

  // Short rewrites ask for no reasoning on their own, so a model that refuses
  // that must still answer them. Wordings: OpenAI, Groq, pydantic and GLM style.
  const refusals = {
    'quoted none': "Unsupported value: 'reasoning_effort' does not support 'none' with this model.",
    'must be one of': '`reasoning_effort` must be one of `low`, `medium`, or `high`',
    'input should be': "body.reasoning_effort: Input should be 'low', 'medium' or 'high'",
    'GLM, no English word for it': '[1210][该模型始终思考，不支持关闭思考；请使用 low、high 或 max。]',
  };
  const answerOnlyTurns = ['field_compression', 'plainText'] as const;

  async function answerOnlyQuery(provider: OpenAICompatProvider, config: object, turn: typeof answerOnlyTurns[number]) {
    return turn === 'plainText'
      ? (provider as any).query(HISTORY, { ...config, plainText: true })
      : (provider as any).query(HISTORY, config, undefined, undefined, undefined, { kind: 'field_compression', sessionId: 's1' });
  }

  function effortSettings(extra: Record<string, string> = {}) {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://compat.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'test-key',
      CLAUDE_MEM_OPENAI_COMPAT_MODEL: 'always-reasons',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'on',
      CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT: 'medium',
      ...extra,
    }));
    return resolveOpenAICompatConfig(settingsPath);
  }

  function refuseWith(bodies: Record<string, unknown>[], refuses: (body: Record<string, unknown>) => boolean, message: string) {
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      return refuses(body)
        ? new Response(JSON.stringify({ error: { message } }), { status: 400, headers: { 'content-type': 'application/json' } })
        : sseReply('condensed summary');
    }) as typeof globalThis.fetch;
  }

  for (const turn of answerOnlyTurns) {
    for (const [name, message] of Object.entries(refusals)) {
      it(`resends a ${turn} turn once without the field when the model refuses no reasoning (${name})`, async () => {
        const config = effortSettings();
        const bodies: Record<string, unknown>[] = [];
        const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
        try {
          refuseWith(bodies, body => body.reasoning_effort === 'none', message);
          const provider = new OpenAICompatProvider();
          expect((await answerOnlyQuery(provider, config, turn)).content).toBe('condensed summary');
          expect(bodies.map(body => body.reasoning_effort)).toEqual(['none', undefined]);
          expect(bodies[1]?.max_tokens).toBe(DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS);

          // The refusal is not remembered: an observation turn keeps the user's effort and its budget.
          await (provider as any).query(HISTORY, config);
          expect(bodies).toHaveLength(3);
          expect(bodies[2]?.reasoning_effort).toBe('medium');
          expect(bodies[2]?.max_tokens).toBe(
            DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS + OBSERVER_REASONING_BUDGET_TOKENS_BY_EFFORT.medium,
          );
        } finally {
          warnSpy.mockRestore();
        }
      });
    }

    it(`does not resend a ${turn} turn refused for something else, or refused twice`, async () => {
      const config = effortSettings();
      const bodies: Record<string, unknown>[] = [];
      const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
      try {
        refuseWith(bodies, () => true, 'Invalid request payload');
        await expect(answerOnlyQuery(new OpenAICompatProvider(), config, turn)).rejects.toThrow(/Invalid request payload/);
        expect(bodies).toHaveLength(1);

        bodies.length = 0;
        refuseWith(bodies, () => true, refusals['quoted none']);
        await expect(answerOnlyQuery(new OpenAICompatProvider(), config, turn)).rejects.toThrow(/does not support/);
        expect(bodies).toHaveLength(2);
      } finally {
        warnSpy.mockRestore();
      }
    });
  }

  it('leaves room for a prompt whose characters are about one token each', async () => {
    process.env.CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW = '16384';
    const config = effortSettings({ CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT: 'high' });
    const bodies: Record<string, unknown>[] = [];
    refuseWith(bodies, () => false, '');
    // 8,000 CJK characters is about 8,000 tokens, not the 2,000 a 4-characters-per-token guess gives.
    await (new OpenAICompatProvider() as any).query([{ role: 'user', content: '缓'.repeat(8000) }], config);
    expect(8000 + (bodies[0]?.max_tokens as number)).toBeLessThanOrEqual(16384);
    expect(bodies[0]?.max_tokens).toBeGreaterThan(DEFAULT_OBSERVER_MAX_OUTPUT_TOKENS);
  });
});
