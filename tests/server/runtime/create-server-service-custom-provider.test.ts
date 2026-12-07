// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { createHash } from 'crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import {
  CUSTOM_PROVIDER_HELPERS_API_VERSION,
  loadCustomServerGenerationProvider,
} from '../../../src/server/runtime/create-server-service.js';
import { ClaudeObservationProvider } from '../../../src/server/generation/providers/ClaudeObservationProvider.js';
import { GeminiObservationProvider } from '../../../src/server/generation/providers/GeminiObservationProvider.js';
import { OpenRouterObservationProvider } from '../../../src/server/generation/providers/OpenRouterObservationProvider.js';
import { OpenAICompatObservationProvider } from '../../../src/server/generation/providers/OpenAICompatObservationProvider.js';
import { logger } from '../../../src/utils/logger.js';
import type { ServerGenerationContext } from '../../../src/server/generation/providers/shared/types.js';

const FIXTURES_DIR = resolve(import.meta.dir, '../../fixtures/custom-providers');
const EMPTY_CONTEXT = {} as ServerGenerationContext;

function makeGenerationContext(projectId: string): ServerGenerationContext {
  return {
    job: {
      id: `job-${projectId}`,
      projectId,
      teamId: 'team-1',
      agentEventId: `evt-${projectId}`,
      sourceType: 'agent_event',
      sourceId: `evt-${projectId}`,
      serverSessionId: null,
      jobType: 'observation_generate_for_event',
      status: 'processing',
      idempotencyKey: `key-${projectId}`,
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
        id: `evt-${projectId}`,
        projectId,
        teamId: 'team-1',
        serverSessionId: null,
        sourceAdapter: 'api',
        sourceEventId: null,
        idempotencyKey: `key-${projectId}`,
        eventType: 'tool_use',
        payload: { tool: 'bash', input: `echo ${projectId}` },
        metadata: {},
        occurredAtEpoch: 0,
        receivedAtEpoch: 0,
        createdAtEpoch: 0,
      },
    ],
    project: {
      projectId,
      teamId: 'team-1',
      serverSessionId: null,
      projectName: projectId,
    },
  };
}

describe('loadCustomServerGenerationProvider', () => {
  const originalModulePath = process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE;
  const originalMaxOutputTokens = process.env.CLAUDE_MEM_SERVER_MAX_OUTPUT_TOKENS;

  afterEach(() => {
    if (originalModulePath === undefined) delete process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE;
    else process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE = originalModulePath;
    if (originalMaxOutputTokens === undefined) delete process.env.CLAUDE_MEM_SERVER_MAX_OUTPUT_TOKENS;
    else process.env.CLAUDE_MEM_SERVER_MAX_OUTPUT_TOKENS = originalMaxOutputTokens;
  });

  it('returns null when CLAUDE_MEM_CUSTOM_PROVIDER_MODULE is unset', async () => {
    delete process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE;
    expect(await loadCustomServerGenerationProvider()).toBeNull();
  });

  it('loads a module authored as a named createProvider export, and passes it the shared helpers', async () => {
    process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE = resolve(FIXTURES_DIR, 'named-export.mjs');
    process.env.CLAUDE_MEM_SERVER_MAX_OUTPUT_TOKENS = '8192';
    const provider = await loadCustomServerGenerationProvider();
    expect(provider).not.toBeNull();
    const result = await provider!.generate(EMPTY_CONTEXT);
    // Confirms the factory actually received live references to this
    // server's own prompt builder, Anthropic provider class, and error
    // classification, not stubs — a custom provider has no other way to
    // reach any of them. The helpers are versioned, and carry the resolved
    // output-token cap the built-in providers use.
    expect(result.rawText).toBe(
      `apiVersion:${CUSTOM_PROVIDER_HELPERS_API_VERSION} maxOutputTokens:8192 `
        + 'buildServerGenerationPrompt:function ClaudeObservationProvider:function ServerClassifiedProviderError:function',
    );
  });

  it('refuses a relative module path', async () => {
    process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE = 'tests/fixtures/custom-providers/named-export.mjs';
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      expect(await loadCustomServerGenerationProvider()).toBeNull();
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('logs the resolved module path and its sha256 before loading it', async () => {
    const modulePath = resolve(FIXTURES_DIR, 'default-function-export.mjs');
    process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE = modulePath;
    const info = spyOn(logger, 'info').mockImplementation(() => {});
    try {
      await loadCustomServerGenerationProvider();
      const sha256 = createHash('sha256').update(readFileSync(modulePath)).digest('hex');
      expect(info).toHaveBeenCalledWith('SYSTEM', expect.stringContaining('custom generation provider'), { modulePath, sha256 });
    } finally {
      info.mockRestore();
    }
  });

  it('loads a module authored as a default function export', async () => {
    process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE = resolve(FIXTURES_DIR, 'default-function-export.mjs');
    const provider = await loadCustomServerGenerationProvider();
    const result = await provider!.generate(EMPTY_CONTEXT);
    expect(result.rawText).toBe('default-function-export');
  });

  it('loads a module authored as a default object export with a createProvider method (CJS interop shape)', async () => {
    process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE = resolve(FIXTURES_DIR, 'default-object-export.mjs');
    const provider = await loadCustomServerGenerationProvider();
    const result = await provider!.generate(EMPTY_CONTEXT);
    expect(result.rawText).toBe('default-object-export');
  });

  it('returns null (not throw) when the module has no recognizable factory export', async () => {
    process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE = resolve(FIXTURES_DIR, 'no-factory.mjs');
    expect(await loadCustomServerGenerationProvider()).toBeNull();
  });

  it('propagates a module-not-found error (caught and logged one layer up, by buildServerGenerationProviderFromEnv)', async () => {
    process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE = resolve(FIXTURES_DIR, 'does-not-exist.mjs');
    await expect(loadCustomServerGenerationProvider()).rejects.toThrow();
  });

  it('exposes all built-in provider clients in frozen helpers and routes projects to distinct OpenAI-compatible endpoints', async () => {
    const receivedA: Array<{ auth: string | null; model: string; maxTokens: number }> = [];
    const receivedB: Array<{ auth: string | null; model: string; maxTokens: number }> = [];

    const serverA = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const body = await req.json() as { model: string; max_tokens: number };
        receivedA.push({ auth: req.headers.get('authorization'), model: body.model, maxTokens: body.max_tokens });
        return new Response(JSON.stringify({
          choices: [{ message: { content: '<think>plan</think><observation>from-tenant-a</observation>' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
    const serverB = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const body = await req.json() as { model: string; max_tokens: number };
        receivedB.push({ auth: req.headers.get('authorization'), model: body.model, maxTokens: body.max_tokens });
        return new Response(JSON.stringify({
          choices: [{ message: { content: '<observation>from-tenant-b</observation>' } }],
          usage: { prompt_tokens: 12, completion_tokens: 6 },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });

    const tempDir = mkdtempSync(join(tmpdir(), 'cmem-custom-compat-'));
    const modulePath = join(tempDir, 'multi-tenant-compat.mjs');
    writeFileSync(modulePath, `
export function createProvider(helpers) {
  if (typeof helpers.OpenAICompatObservationProvider !== 'function') {
    throw new Error('missing OpenAICompatObservationProvider helper');
  }
  const byProject = new Map([
    ['proj-alpha', new helpers.OpenAICompatObservationProvider({
      apiKey: 'sk-tenant-a',
      baseUrl: 'http://127.0.0.1:${serverA.port}/v1',
      model: 'tenant-a-model',
      maxOutputTokens: helpers.maxOutputTokens,
    })],
    ['proj-beta', new helpers.OpenAICompatObservationProvider({
      apiKey: 'sk-tenant-b',
      baseUrl: 'http://127.0.0.1:${serverB.port}/v1',
      model: 'tenant-b-model',
      maxOutputTokens: helpers.maxOutputTokens,
    })],
  ]);
  return {
    providerLabel: 'custom-multi-tenant',
    helpersFrozen: Object.isFrozen(helpers),
    ctors: {
      claude: helpers.ClaudeObservationProvider,
      gemini: helpers.GeminiObservationProvider,
      openrouter: helpers.OpenRouterObservationProvider,
      openaiCompat: helpers.OpenAICompatObservationProvider,
    },
    async generate(context) {
      const target = byProject.get(context.project.projectId);
      if (!target) throw new Error('unknown project');
      return target.generate(context);
    },
  };
}
`);

    try {
      process.env.CLAUDE_MEM_CUSTOM_PROVIDER_MODULE = modulePath;
      process.env.CLAUDE_MEM_SERVER_MAX_OUTPUT_TOKENS = '2048';
      const provider = await loadCustomServerGenerationProvider();
      expect(provider).not.toBeNull();
      const exposed = provider as unknown as {
        helpersFrozen: boolean;
        ctors: {
          claude: unknown;
          gemini: unknown;
          openrouter: unknown;
          openaiCompat: unknown;
        };
      };
      expect(exposed.helpersFrozen).toBe(true);
      expect(exposed.ctors.claude).toBe(ClaudeObservationProvider);
      expect(exposed.ctors.gemini).toBe(GeminiObservationProvider);
      expect(exposed.ctors.openrouter).toBe(OpenRouterObservationProvider);
      expect(exposed.ctors.openaiCompat).toBe(OpenAICompatObservationProvider);

      const resA = await provider!.generate(makeGenerationContext('proj-alpha'));
      const resB = await provider!.generate(makeGenerationContext('proj-beta'));

      expect(resA.rawText).toBe('<observation>from-tenant-a</observation>');
      expect(resB.rawText).toBe('<observation>from-tenant-b</observation>');
      expect(receivedA).toEqual([{ auth: 'Bearer sk-tenant-a', model: 'tenant-a-model', maxTokens: 2048 }]);
      expect(receivedB).toEqual([{ auth: 'Bearer sk-tenant-b', model: 'tenant-b-model', maxTokens: 2048 }]);
    } finally {
      serverA.stop(true);
      serverB.stop(true);
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
