import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { OpenRouterProvider } from '../../src/services/worker/OpenRouterProvider.js';
import { logger } from '../../src/utils/logger.js';

describe('OpenRouterProvider empty content', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('accepts an empty message from a reasoning model and preserves usage', async () => {
    global.fetch = mock(() => Promise.resolve(new Response(JSON.stringify({
      model: 'reasoning-model',
      choices: [{
        message: {
          role: 'assistant',
          content: '',
          reasoning_content: 'internal reasoning',
        },
        finish_reason: 'stop',
      }],
      usage: {
        prompt_tokens: 12,
        completion_tokens: 8,
        total_tokens: 20,
      },
    }), { status: 200 })));
    const errorSpy = spyOn(logger, 'error').mockImplementation(() => {});

    try {
      const provider = new OpenRouterProvider({} as any, {} as any);
      const result = await (provider as any).query(
        [{ role: 'user', content: 'remember this' }],
        {
          apiKey: 'test-key',
          model: 'reasoning-model',
          fallbackModels: [],
          apiUrl: 'https://openrouter.ai/api/v1/chat/completions',
        },
      );

      expect(result).toEqual({
        content: '',
        tokensUsed: 20,
        inputTokens: 12,
        outputTokens: 8,
        costUsd: undefined,
        servedModel: 'reasoning-model',
        finishReason: 'stop',
      });
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('keeps the usage and model of a reply whose content is null', async () => {
    global.fetch = mock(() => Promise.resolve(new Response(JSON.stringify({
      model: 'served-model',
      choices: [{
        message: { role: 'assistant', content: null, reasoning_content: 'nothing to record' },
        finish_reason: 'stop',
      }],
      usage: { prompt_tokens: 900, completion_tokens: 30, total_tokens: 930, cost: 0.002 },
    }), { status: 200 })));
    const errorSpy = spyOn(logger, 'error').mockImplementation(() => {});

    try {
      const provider = new OpenRouterProvider({} as any, {} as any);
      const result = await (provider as any).query(
        [{ role: 'user', content: 'remember this' }],
        {
          apiKey: 'test-key',
          model: 'reasoning-model',
          fallbackModels: [],
          apiUrl: 'https://openrouter.ai/api/v1/chat/completions',
        },
      );

      expect(result).toEqual({
        content: '',
        tokensUsed: 930,
        inputTokens: 900,
        outputTokens: 30,
        costUsd: 0.002,
        servedModel: 'served-model',
        finishReason: 'stop',
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('preserves bookkeeping for an empty initialization response', () => {
    const provider = new OpenRouterProvider({} as any, {} as any);
    const session = {
      sessionDbId: 42,
      conversationHistory: [],
      cumulativeInputTokens: 0,
      cumulativeOutputTokens: 0,
    } as any;
    const errorSpy = spyOn(logger, 'error').mockImplementation(() => {});

    try {
      (provider as any).handleInitResponse(
        {
          content: '',
          tokensUsed: 20,
          inputTokens: 12,
          outputTokens: 8,
          servedModel: 'reasoning-model',
        },
        session,
        'configured-model',
      );

      expect(session.conversationHistory).toEqual([{ role: 'assistant', content: '' }]);
      // The reported split wins over the 70/30 estimate (#3508).
      expect(session.cumulativeInputTokens).toBe(12);
      expect(session.cumulativeOutputTokens).toBe(8);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('still rejects a response without a message object', async () => {
    global.fetch = mock(() => Promise.resolve(new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop' }],
    }), { status: 200 })));
    const errorSpy = spyOn(logger, 'error').mockImplementation(() => {});

    try {
      const provider = new OpenRouterProvider({} as any, {} as any);
      const result = await (provider as any).query(
        [{ role: 'user', content: 'remember this' }],
        {
          apiKey: 'test-key',
          model: 'reasoning-model',
          fallbackModels: [],
          apiUrl: 'https://openrouter.ai/api/v1/chat/completions',
        },
      );

      expect(result).toEqual({ content: '', finishReason: 'stop' });
      expect(errorSpy).toHaveBeenCalledWith('SDK', 'Empty response from OpenRouter');
    } finally {
      errorSpy.mockRestore();
    }
  });
});
