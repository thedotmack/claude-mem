// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { OpenRouterObservationProvider } from '../../../src/server/generation/providers/OpenRouterObservationProvider.js';
import { OpenAICompatObservationProvider } from '../../../src/server/generation/providers/OpenAICompatObservationProvider.js';
import { resetTemperatureRejectionsForTesting } from '../../../src/shared/temperature-compatibility.js';
import type { ServerGenerationContext } from '../../../src/server/generation/providers/shared/types.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeContext(): ServerGenerationContext {
  return {
    job: {
      id: 'job-1',
      projectId: 'proj-1',
      teamId: 'team-1',
      agentEventId: 'evt-1',
      sourceType: 'agent_event',
      sourceId: 'evt-1',
      serverSessionId: 'sess-1',
      jobType: 'observation_generate_for_event',
      status: 'processing',
      idempotencyKey: 'k',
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
        serverSessionId: 'sess-1',
        sourceAdapter: 'api',
        sourceEventId: null,
        idempotencyKey: 'k',
        eventType: 'tool_use',
        payload: { tool: 'Read', input: '{"path":"src/index.ts"}' },
        metadata: {},
        occurredAtEpoch: 0,
        receivedAtEpoch: 0,
        createdAtEpoch: 0,
      },
    ],
    project: {
      projectId: 'proj-1',
      teamId: 'team-1',
      serverSessionId: 'sess-1',
      projectName: 'demo',
    },
  };
}

describe('OpenRouterObservationProvider parity', () => {
  beforeEach(() => {
    resetTemperatureRejectionsForTesting();
  });

  afterEach(() => {
    resetTemperatureRejectionsForTesting();
  });

  it('strips leading <think> block before returning rawText', async () => {
    const provider = new OpenRouterObservationProvider({
      apiKey: 'fake',
      fetchImpl: async () => jsonResponse(200, {
        choices: [{
          message: {
            content: '<think>server reasoning</think>\n<observation><title>Clean</title></observation>',
          },
          finish_reason: 'stop',
        }],
        usage: { total_tokens: 18 },
      }),
    });

    const result = await provider.generate(makeContext());
    expect(result.rawText).toBe('<observation><title>Clean</title></observation>');
    expect(result.tokensUsed).toBe(18);
  });

  it('retries once without temperature on HTTP 400 temperature rejection', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const provider = new OpenRouterObservationProvider({
      apiKey: 'fake',
      model: 'fixed-temp-model',
      extraBody: { temperature: 0.7, top_p: 0.9 },
      fetchImpl: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        seenBodies.push(body);
        if ('temperature' in body) {
          return jsonResponse(400, {
            error: { message: 'temperature: does not support non-default temperature' },
          });
        }
        return jsonResponse(200, {
          choices: [{
            message: {
              content: '<think>reasoning</think>\n<observation><title>Retried</title></observation>',
            },
            finish_reason: 'stop',
          }],
          usage: { total_tokens: 12 },
        });
      },
    });

    const result = await provider.generate(makeContext());
    expect(result.rawText).toBe('<observation><title>Retried</title></observation>');
    expect(seenBodies).toHaveLength(2);
    expect(seenBodies[0].temperature).toBe(0.7);
    expect('temperature' in seenBodies[1]).toBe(false);
    expect(seenBodies[1].top_p).toBe(0.9);
  });

  it('remembers a temperature rejection across server requests', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const provider = new OpenRouterObservationProvider({
      apiKey: 'fake',
      model: 'fixed-temp-cached',
      fetchImpl: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        seenBodies.push(body);
        if ('temperature' in body) {
          return jsonResponse(400, {
            error: { message: 'temperature: does not support non-default temperature' },
          });
        }
        return jsonResponse(200, {
          choices: [{
            message: { content: '<observation><title>Ok</title></observation>' },
            finish_reason: 'stop',
          }],
        });
      },
    });

    const first = await provider.generate(makeContext());
    const second = await provider.generate(makeContext());

    expect(first.rawText).toBe('<observation><title>Ok</title></observation>');
    expect(second.rawText).toBe('<observation><title>Ok</title></observation>');
    expect(seenBodies).toHaveLength(3);
    expect('temperature' in seenBodies[0]).toBe(true);
    expect('temperature' in seenBodies[1]).toBe(false);
    expect('temperature' in seenBodies[2]).toBe(false);
  });

  it('shares the one-shot HTTP 400 temperature retry with OpenAICompatObservationProvider', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const provider = new OpenAICompatObservationProvider({
      apiKey: 'fake',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'fixed-temp-compat',
      fetchImpl: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        seenBodies.push(body);
        if ('temperature' in body) {
          return jsonResponse(400, {
            error: { message: 'Unsupported temperature value; only default temperature is supported' },
          });
        }
        return jsonResponse(200, {
          choices: [{
            message: { content: '<observation><title>CompatRetried</title></observation>' },
            finish_reason: 'stop',
          }],
        });
      },
    });

    const result = await provider.generate(makeContext());
    expect(result.rawText).toBe('<observation><title>CompatRetried</title></observation>');
    expect(seenBodies).toHaveLength(2);
    expect(seenBodies[0].temperature).toBe(0.3);
    expect('temperature' in seenBodies[1]).toBe(false);
  });
});
