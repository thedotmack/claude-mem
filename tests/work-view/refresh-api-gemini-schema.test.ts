import { describe, expect, it } from 'bun:test';
import { askApiTarget, type ApiTarget } from '../../src/services/agent-runner/api-agent.js';
import { FOCUS_ANSWER_SCHEMA } from '../../src/services/work-view/refresh-task.js';

interface FetchCall { url: string; body: Record<string, unknown> }

/** Replace fetch with a recorder that answers with the given replies in order. */
function fakeFetch(replies: Array<{ status?: number; text?: string }>): { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: any, init: any = {}) => {
    calls.push({ url: String(input), body: JSON.parse(String(init.body ?? '{}')) });
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
    const text = reply.text ?? JSON.stringify({ choices: [{ message: { content: '{}' } }] });
    return new Response(text, { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls };
}

const geminiGateway: ApiTarget = {
  provider: 'openai-compatible',
  url: 'https://gateway.test/v1/chat/completions',
  apiKey: 'test-key',
  model: 'gemini-3.8-flash',
};

describe('the focus answer on a Gemini-backed OpenAI-compatible provider', () => {
  it('describes a nullable sameAs without a type array, which response_schema rejects', () => {
    const typeArrays: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (!node || typeof node !== 'object') return;
      const record = node as Record<string, unknown>;
      if (Array.isArray(record.type)) typeArrays.push(path);
      for (const [key, value] of Object.entries(record)) walk(value, `${path}.${key}`);
    };
    walk(FOCUS_ANSWER_SCHEMA, 'schema');
    expect(typeArrays).toEqual([]);
    expect((FOCUS_ANSWER_SCHEMA as any).properties.proposals.items.properties.sameAs)
      .toEqual({ type: 'string', nullable: true });
  });

  it('resends the focus question as json_object when the gateway rejects response_schema', async () => {
    const savedFetch = globalThis.fetch;
    const { calls } = fakeFetch([
      {
        status: 400,
        text: JSON.stringify({
          error: {
            message: 'Invalid JSON payload received. Unknown name "type" at \'generation_config.response_schema.properties[2].items.properties[6].value\': Proto field is not repeating, cannot start list.',
            type: 'upstream_error', param: '', code: 400,
          },
        }),
      },
      {},
    ]);
    try {
      await askApiTarget(geminiGateway, 'the focus question', { answerSchema: FOCUS_ANSWER_SCHEMA });
      expect(calls).toHaveLength(2);
      expect(calls[0].body.response_format).toEqual(expect.objectContaining({ type: 'json_schema' }));
      expect(calls[1].body.response_format).toEqual({ type: 'json_object' });
    } finally {
      globalThis.fetch = savedFetch;
    }
  });
});
