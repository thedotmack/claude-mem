// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  OpenRouterProvider,
  buildOpenRouterRequestBody,
  resolveOpenRouterConfigFromSettings,
} from '../../src/services/worker/OpenRouterProvider.js';
import { PaidSendBudget } from '../../src/services/worker/paid-send-budget.js';
import {
  resetReasoningFieldRejectionsForTesting,
  resetTemperatureRejectionsForTesting,
} from '../../src/services/worker/reasoning-budget.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

const CMEM_GATEWAY_BASE_URL = 'https://cmem.ai/api/inference/v1';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('OpenRouterProvider chat-completions parity', () => {
  beforeEach(() => {
    resetTemperatureRejectionsForTesting();
    resetReasoningFieldRejectionsForTesting();
  });

  afterEach(() => {
    resetTemperatureRejectionsForTesting();
    resetReasoningFieldRejectionsForTesting();
  });

  it('omits temperature after a 400 rejection and remembers (apiUrl, model)', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const body = await req.json() as Record<string, unknown>;
        seenBodies.push(body);
        if ('temperature' in body) {
          return jsonResponse(400, {
            error: { message: 'temperature: does not support non-default temperature' },
          });
        }
        return jsonResponse(200, {
          model: 'fixed-temp-model',
          choices: [{
            message: { role: 'assistant', content: '<observation><title>Ok</title></observation>' },
            finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      },
    });

    try {
      const apiUrl = `http://127.0.0.1:${server.port}/v1/chat/completions`;
      const provider = new OpenRouterProvider({} as any, {} as any);
      const config = {
        apiKey: 'test-key',
        model: 'fixed-temp-model',
        fallbackModels: [],
        apiUrl,
        extraBody: { temperature: 0.7, top_p: 0.9 },
      };

      const first = await (provider as any).query(
        [{ role: 'user', content: 'turn 1' }],
        config,
      );
      expect(first.content).toBe('<observation><title>Ok</title></observation>');

      const second = await (provider as any).query(
        [{ role: 'user', content: 'turn 2' }],
        config,
      );
      expect(second.content).toBe('<observation><title>Ok</title></observation>');

      expect(seenBodies).toHaveLength(3);
      expect(seenBodies[0].temperature).toBe(0.7);
      expect(seenBodies[0].top_p).toBe(0.9);
      expect('temperature' in seenBodies[1]).toBe(false);
      expect(seenBodies[1].top_p).toBe(0.9);
      expect('temperature' in seenBodies[2]).toBe(false);
      expect(seenBodies[2].top_p).toBe(0.9);
    } finally {
      server.stop(true);
    }
  });

  it('recovers from a temperature and reasoning double rejection within the default paid-send budget', async () => {
    // Both 400s are rejected before any work, so withRetry never counts them as
    // paid sends: the batch still reaches the one request the endpoint accepts.
    const seenBodies: Array<Record<string, unknown>> = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const body = await req.json() as Record<string, unknown>;
        seenBodies.push(body);
        if ('temperature' in body) {
          return jsonResponse(400, { error: { message: 'temperature: does not support non-default temperature' } });
        }
        if ('reasoning' in body) {
          return jsonResponse(400, { error: { message: 'Extra inputs are not permitted: reasoning' } });
        }
        return jsonResponse(200, {
          model: 'strict-fixed-temp-model',
          choices: [{ message: { role: 'assistant', content: '<observation><title>Both</title></observation>' }, finish_reason: 'stop' }],
        });
      },
    });

    try {
      const apiUrl = `http://127.0.0.1:${server.port}/v1/chat/completions`;
      const provider = new OpenRouterProvider({} as any, {} as any);
      const result = await (provider as any).query(
        [{ role: 'user', content: 'turn 1' }],
        { apiKey: 'test-key', model: 'strict-fixed-temp-model', fallbackModels: [], apiUrl, extraBody: { temperature: 0.7, reasoning: { enabled: false } } },
        undefined,
        undefined,
        new PaidSendBudget(1, 2),
      );
      expect(result.content).toBe('<observation><title>Both</title></observation>');
      expect(seenBodies).toHaveLength(3);
      expect('temperature' in seenBodies[2]).toBe(false);
      expect('reasoning' in seenBodies[2]).toBe(false);
    } finally {
      server.stop(true);
    }
  });

  it('never resends a billed output failure', async () => {
    let requests = 0;
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch() {
        requests += 1;
        return jsonResponse(200, { error: { code: 200, message: 'Unable to get json response - Expecting value: line 45 column 1' } });
      },
    });

    try {
      const apiUrl = `http://127.0.0.1:${server.port}/v1/chat/completions`;
      const provider = new OpenRouterProvider({} as any, {} as any);
      await expect((provider as any).query(
        [{ role: 'user', content: 'turn 1' }],
        { apiKey: 'test-key', model: 'output-failure-model', fallbackModels: [], apiUrl },
        undefined,
        undefined,
        new PaidSendBudget(1, 2),
      )).rejects.toThrow();
      expect(requests).toBe(1);
    } finally {
      server.stop(true);
    }
  });

  it('skips the reasoning-off retry on an endpoint remembered as rejecting reasoning, so no identical body is resent', async () => {
    const batches: Array<Array<Record<string, unknown>>> = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const body = await req.json() as Record<string, unknown>;
        batches[batches.length - 1].push(body);
        if ('reasoning' in body) {
          return jsonResponse(400, { error: { message: 'Extra inputs are not permitted: reasoning' } });
        }
        return jsonResponse(200, {
          model: 'strict-thinking-model',
          choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'length' }],
        });
      },
    });

    try {
      const apiUrl = `http://127.0.0.1:${server.port}/v1/chat/completions`;
      const provider = new OpenRouterProvider({} as any, {} as any);
      const config = { apiKey: 'test-key', model: 'strict-thinking-model', fallbackModels: [], apiUrl };
      for (const turn of ['turn 1', 'turn 2']) {
        batches.push([]);
        try {
          await (provider as any).query([{ role: 'user', content: turn }], config, undefined, undefined, new PaidSendBudget(1, 2));
        } catch {
          // An empty, cut-off reply is a give-up either way; only the sends matter here.
        }
      }

      // Batch 1 learns the endpoint rejects `reasoning`; batch 2 sends once and gives up.
      expect(batches[1]).toHaveLength(1);
      for (const sent of batches) {
        const withoutReasoning = sent.filter(body => !('reasoning' in body)).map(body => JSON.stringify(body));
        expect(new Set(withoutReasoning).size).toBe(withoutReasoning.length);
      }
    } finally {
      server.stop(true);
    }
  });

  it('omits unknown reasoning field on a custom endpoint and remembers apiUrl', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const body = await req.json() as Record<string, unknown>;
        seenBodies.push(body);
        if ('reasoning' in body) {
          return jsonResponse(400, {
            error: { message: 'Extra inputs are not permitted: reasoning' },
          });
        }
        return jsonResponse(200, {
          model: 'vllm-strict-model',
          choices: [{
            message: { role: 'assistant', content: '<observation><title>Strict</title></observation>' },
            finish_reason: 'stop',
          }],
        });
      },
    });

    try {
      const apiUrl = `http://127.0.0.1:${server.port}/v1/chat/completions`;
      const provider = new OpenRouterProvider({} as any, {} as any);
      const config = {
        apiKey: 'test-key',
        model: 'vllm-strict-model',
        fallbackModels: [],
        apiUrl,
        extraBody: { reasoning: { enabled: false }, top_p: 0.95 },
      };

      const first = await (provider as any).query(
        [{ role: 'user', content: 'turn 1' }],
        config,
      );
      expect(first.content).toBe('<observation><title>Strict</title></observation>');

      const second = await (provider as any).query(
        [{ role: 'user', content: 'turn 2' }],
        config,
      );
      expect(second.content).toBe('<observation><title>Strict</title></observation>');

      expect(seenBodies).toHaveLength(3);
      expect(seenBodies[0].reasoning).toEqual({ enabled: false });
      expect('reasoning' in seenBodies[1]).toBe(false);
      expect(seenBodies[1].top_p).toBe(0.95);
      expect('reasoning' in seenBodies[2]).toBe(false);
    } finally {
      server.stop(true);
    }
  });

  it('strips leading <think> block after a 400 temperature retry on loopback', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const body = await req.json() as Record<string, unknown>;
        seenBodies.push(body);
        if ('temperature' in body) {
          return jsonResponse(400, {
            error: { message: "Unsupported value: 'temperature' does not support 0.3 with this model. Only the default (1) value is supported." },
          });
        }
        return jsonResponse(200, {
          model: 'thinking-fixed-temp',
          choices: [{
            message: {
              role: 'assistant',
              content: '<think>internal reasoning</think>\n<observation><title>Ok</title></observation>',
            },
            finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 14, completion_tokens: 9, total_tokens: 23 },
        });
      },
    });

    try {
      const apiUrl = `http://127.0.0.1:${server.port}/v1/chat/completions`;
      const provider = new OpenRouterProvider({} as any, {} as any);
      const result = await (provider as any).query(
        [{ role: 'user', content: 'observe this' }],
        {
          apiKey: 'test-key',
          model: 'thinking-fixed-temp',
          fallbackModels: [],
          apiUrl,
        },
      );

      expect(seenBodies).toHaveLength(2);
      expect('temperature' in seenBodies[0]).toBe(true);
      expect('temperature' in seenBodies[1]).toBe(false);
      expect(result.content).toBe('<observation><title>Ok</title></observation>');
    } finally {
      server.stop(true);
    }
  });

  it('strips leading <think> block on openrouter.ai without corrupting plain XML or non-leading tags', async () => {
    const originalFetch = global.fetch;
    const replies = [
      '<think>chain of thought</think>\n<observation><title>Stripped</title></observation>',
      '<observation><title>Mentions <think>tag</think> inline</title></observation>',
      '<think>unclosed thinking without end tag',
    ];
    global.fetch = (async () => jsonResponse(200, {
      model: 'deepseek/deepseek-r1',
      choices: [{
        message: { role: 'assistant', content: replies.shift() },
        finish_reason: 'stop',
      }],
    })) as unknown as typeof fetch;

    try {
      const provider = new OpenRouterProvider({} as any, {} as any);
      const config = {
        apiKey: 'sk-or-test',
        model: 'deepseek/deepseek-r1',
        fallbackModels: [],
        apiUrl: 'https://openrouter.ai/api/v1/chat/completions',
      };

      const first = await (provider as any).query([{ role: 'user', content: '1' }], config);
      const second = await (provider as any).query([{ role: 'user', content: '2' }], config);
      const third = await (provider as any).query([{ role: 'user', content: '3' }], config);

      expect(first.content).toBe('<observation><title>Stripped</title></observation>');
      expect(second.content).toBe('<observation><title>Mentions <think>tag</think> inline</title></observation>');
      expect(third.content).toBe('<think>unclosed thinking without end tag');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('preserves cmem.ai gateway key lock and extraBody exclusion', () => {
    const defaults = SettingsDefaultsManager.getAllDefaults();
    const persisted = {
      ...defaults,
      CLAUDE_MEM_OPENROUTER_BASE_URL: CMEM_GATEWAY_BASE_URL,
      CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-personal-key',
    };
    const resolved = resolveOpenRouterConfigFromSettings(persisted, persisted);
    expect(resolved.apiKey).toBe('');

    const body = buildOpenRouterRequestBody({
      model: 'cmem-observer',
      fallbackModels: [],
      messages: [{ role: 'user', content: 'hello' }],
      apiUrl: `${CMEM_GATEWAY_BASE_URL}/chat/completions`,
      extraBody: { temperature: 0.9, custom_field: true },
    });
    expect(body.temperature).toBe(0.3);
    expect('custom_field' in body).toBe(false);
    expect(body.reasoning).toEqual({ enabled: false });
  });
});
