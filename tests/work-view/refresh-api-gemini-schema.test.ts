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
  it('keeps sameAs a required string or null in the shared JSON Schema', () => {
    const { properties: { proposals: { items } } } = FOCUS_ANSWER_SCHEMA as {
      properties: { proposals: { items: { required: string[]; properties: { sameAs: unknown } } } };
    };
    expect(items.required).toContain('sameAs');
    expect(items.properties.sameAs).toEqual({ type: ['string', 'null'] });
  });

  it('resends the focus question as json_object when the gateway rejects response_schema', async () => {
    const savedFetch = globalThis.fetch;
    const answer = {
      placements: [],
      proposals: [{ kind: 'new', name: 'Release cards', goal: 'Ship the cards', about: 'Release prep',
        anchors: ['request-1'], sameAs: null, evidence: 'The owner asked to ship the cards.' }],
      ignored: [],
    };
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
      { text: JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }) },
    ]);
    try {
      const actual = await askApiTarget(geminiGateway, 'the focus question', { answerSchema: FOCUS_ANSWER_SCHEMA });
      expect(calls).toHaveLength(2);
      expect(calls[0].body.response_format).toEqual({
        type: 'json_schema', json_schema: { name: 'answer', schema: FOCUS_ANSWER_SCHEMA, strict: false },
      });
      expect(calls[1].body.response_format).toEqual({ type: 'json_object' });
      expect(JSON.parse(actual)).toEqual(answer);
    } finally {
      globalThis.fetch = savedFetch;
    }
  });
});
