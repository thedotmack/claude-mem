// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { instantiateServerGenerationProvider } from '../../../src/server/runtime/create-server-service.js';
import { OpenAICompatObservationProvider } from '../../../src/server/generation/providers/OpenAICompatObservationProvider.js';
import { logger } from '../../../src/utils/logger.js';

const ENV_KEYS = [
  'OPENAI_COMPAT_API_KEY',
  'CLAUDE_MEM_OPENAI_COMPAT_API_KEY',
  'CLAUDE_MEM_OPENAI_COMPAT_PRESET',
  'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL',
  'CLAUDE_MEM_OPENAI_COMPAT_MODEL',
  'CLAUDE_MEM_SERVER_MODEL',
  'CLAUDE_MEM_SERVER_MAX_OUTPUT_TOKENS',
  'CLAUDE_MEM_OPENAI_COMPAT_REASONING',
  'CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT',
  'CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY',
  'CMEM_PRO_ORIGIN',
];

interface ProviderInternals {
  apiKey?: string;
  apiUrl: string;
  model: string;
  maxOutputTokens: number;
  extraBody?: Record<string, unknown>;
  sessionHeader?: string;
  reasoningOff?: string;
  reasoningMode: 'off' | 'on';
  reasoningEffort?: string;
  endpointLabel: string;
}

function internals(provider: unknown): ProviderInternals {
  return provider as ProviderInternals;
}

describe('instantiateServerGenerationProvider("openai-compatible")', () => {
  let saved: Record<string, string | undefined>;
  let warnSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    saved = {};
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('instantiates nvidia-nim preset with NVIDIA base URL and preset default model', async () => {
    process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = 'nvidia-nim';
    process.env.OPENAI_COMPAT_API_KEY = 'nvapi-test';

    const provider = await instantiateServerGenerationProvider('openai-compatible');
    expect(provider).toBeInstanceOf(OpenAICompatObservationProvider);
    const p = internals(provider);
    expect(p.apiUrl).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    expect(p.model).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
    expect(p.apiKey).toBe('nvapi-test');
    expect(p.endpointLabel).toBe('NVIDIA NIM (build.nvidia.com)');
  });

  it('prefers OPENAI_COMPAT_API_KEY over CLAUDE_MEM_OPENAI_COMPAT_API_KEY and falls back when unset', async () => {
    process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = 'nvidia-nim';
    process.env.OPENAI_COMPAT_API_KEY = 'nvapi-primary';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_API_KEY = 'nvapi-fallback';

    const first = await instantiateServerGenerationProvider('openai-compatible');
    expect(first).toBeInstanceOf(OpenAICompatObservationProvider);
    expect(internals(first).apiKey).toBe('nvapi-primary');

    delete process.env.OPENAI_COMPAT_API_KEY;
    const second = await instantiateServerGenerationProvider('openai-compatible');
    expect(second).toBeInstanceOf(OpenAICompatObservationProvider);
    expect(internals(second).apiKey).toBe('nvapi-fallback');
  });

  it('applies model precedence: CLAUDE_MEM_SERVER_MODEL > CLAUDE_MEM_OPENAI_COMPAT_MODEL > preset.defaultModel', async () => {
    process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = 'nvidia-nim';
    process.env.OPENAI_COMPAT_API_KEY = 'nvapi-test';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'compat-model';
    process.env.CLAUDE_MEM_SERVER_MODEL = 'server-model';

    const withServerModel = await instantiateServerGenerationProvider('openai-compatible');
    expect(internals(withServerModel).model).toBe('server-model');

    delete process.env.CLAUDE_MEM_SERVER_MODEL;
    const withCompatModel = await instantiateServerGenerationProvider('openai-compatible');
    expect(internals(withCompatModel).model).toBe('compat-model');

    delete process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL;
    const withPresetModel = await instantiateServerGenerationProvider('openai-compatible');
    expect(internals(withPresetModel).model).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
  });

  it('wires maxOutputTokens, reasoningMode, reasoningEffort, extraBody, sessionHeader, and reasoningOff', async () => {
    process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = 'opencode-go';
    process.env.OPENAI_COMPAT_API_KEY = 'oc-key';
    process.env.CLAUDE_MEM_SERVER_MAX_OUTPUT_TOKENS = '2048';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_REASONING = 'on';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT = 'high';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY = '{"top_p":0.9}';

    const provider = await instantiateServerGenerationProvider('openai-compatible');
    expect(provider).toBeInstanceOf(OpenAICompatObservationProvider);
    const p = internals(provider);
    expect(p.maxOutputTokens).toBe(2048);
    expect(p.reasoningMode).toBe('on');
    expect(p.reasoningEffort).toBe('high');
    expect(p.extraBody).toEqual({ top_p: 0.9 });
    expect(p.sessionHeader).toBe('x-opencode-session');
    expect(p.reasoningOff).toBe('effort-none');
  });

  it('warns on invalid CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY JSON without failing instantiation', async () => {
    process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = 'nvidia-nim';
    process.env.OPENAI_COMPAT_API_KEY = 'nvapi-test';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY = '{not-valid-json';

    const provider = await instantiateServerGenerationProvider('openai-compatible');
    expect(provider).toBeInstanceOf(OpenAICompatObservationProvider);
    expect(internals(provider).extraBody).toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('returns null when both base URL and preset base URL are missing', async () => {
    process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'some-model';
    expect(await instantiateServerGenerationProvider('openai-compatible')).toBeNull();
  });

  it('returns null when model is missing (custom or ollama without model)', async () => {
    process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = 'http://127.0.0.1:20128/v1';
    expect(await instantiateServerGenerationProvider('openai-compatible')).toBeNull();

    delete process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL;
    process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = 'ollama';
    expect(await instantiateServerGenerationProvider('openai-compatible')).toBeNull();
  });

  it('returns null for hosted preset without an API key', async () => {
    process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = 'nvidia-nim';
    expect(await instantiateServerGenerationProvider('openai-compatible')).toBeNull();
  });

  it('instantiates local endpoint and ollama preset without API key and omits Authorization header', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: '<observation/>' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    try {
      process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = 'http://127.0.0.1:20128/v1';
      process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'qwen2.5-coder';

      const customLocal = await instantiateServerGenerationProvider('openai-compatible');
      expect(customLocal).toBeInstanceOf(OpenAICompatObservationProvider);
      expect(internals(customLocal).apiKey).toBeUndefined();

      delete process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL;
      process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = 'ollama';
      const ollamaLocal = await instantiateServerGenerationProvider('openai-compatible');
      expect(ollamaLocal).toBeInstanceOf(OpenAICompatObservationProvider);
      expect(internals(ollamaLocal).apiKey).toBeUndefined();

      await ollamaLocal!.generate({
        job: {
          id: 'job-local-1',
          projectId: 'proj-1',
          teamId: 'team-1',
          agentEventId: 'evt-1',
          sourceType: 'agent_event',
          sourceId: 'evt-1',
          serverSessionId: null,
          jobType: 'observation_generate_for_event',
          status: 'processing',
          idempotencyKey: 'k-1',
          bullmqJobId: null,
          attempts: 1,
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
        events: [
          {
            id: 'evt-1',
            projectId: 'proj-1',
            teamId: 'team-1',
            serverSessionId: null,
            sourceAdapter: 'api',
            sourceEventId: null,
            idempotencyKey: 'k-1',
            eventType: 'tool_use',
            payload: { tool: 'bash', input: 'ls' },
            metadata: {},
            occurredAtEpoch: 0,
            receivedAtEpoch: 0,
            createdAtEpoch: 0,
          },
        ],
        project: {
          projectId: 'proj-1',
          teamId: 'team-1',
          serverSessionId: null,
          projectName: 'demo',
        },
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const callInit = fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined;
      const headers = (callInit?.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
      expect(headers.authorization).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('re-evaluates requiresApiKey when local preset is overridden with remote base URL', async () => {
    process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = 'ollama';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = 'https://remote.example/v1';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'llama3';

    expect(await instantiateServerGenerationProvider('openai-compatible')).toBeNull();
  });

  it('withholds cm_pro_ key on non-gateway hosted and local endpoints and returns null', async () => {
    process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET = 'nvidia-nim';
    process.env.OPENAI_COMPAT_API_KEY = 'cm_pro_0123456789abcdef01234567';
    expect(await instantiateServerGenerationProvider('openai-compatible')).toBeNull();
    expect(warnSpy).toHaveBeenCalled();

    warnSpy.mockClear();
    delete process.env.CLAUDE_MEM_OPENAI_COMPAT_PRESET;
    process.env.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL = 'http://127.0.0.1:20128/v1';
    process.env.CLAUDE_MEM_OPENAI_COMPAT_MODEL = 'qwen2.5-coder';
    process.env.OPENAI_COMPAT_API_KEY = 'cm_pro_0123456789abcdef01234567';
    expect(await instantiateServerGenerationProvider('openai-compatible')).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
  });
});
