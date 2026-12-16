// A non-streamed success body is read whole. The error path already caps at
// MAX_ERROR_BODY_BYTES (64 KiB), but the success path passed
// Number.POSITIVE_INFINITY, so a hostile or misconfigured OpenAI-compatible
// endpoint that answers 200 with an enormous JSON body makes the worker buffer
// it with no bound — an OOM/DoS from a provider that is otherwise answering
// fine. The response is one chat completion; its text cannot be megabytes, so a
// bound well above any real reply costs nothing and closes the read.
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { classifyOpenAICompatError } from '../../src/services/worker/OpenAICompatProvider.js';
import { paidSendOutcomeOf } from '../../src/services/worker/provider-errors.js';
import { sendChatCompletion } from '../../src/services/worker/streamed-chat-completion.js';
import { createStreamFetchMock } from '../helpers/stream-fetch-mock.js';

const URL_ = 'https://compat.example/v1/chat/completions';
const LABEL = 'Compat Endpoint';

/** Enough 1 MiB filler chunks to be strictly past the 32 MiB success cap. */
function overflowingChunks(): Array<{ chunk: string }> {
  const chunk = 'x'.repeat(1024 * 1024);
  // 40 MiB of body, comfortably past MAX_SUCCESS_BODY_BYTES (32 MiB).
  return Array.from({ length: 40 }, () => ({ chunk }));
}

function send() {
  return sendChatCompletion({
    url: URL_,
    headers: { 'Content-Type': 'application/json' },
    body: { model: 'compat-model', messages: [] },
    maxOutputTokens: 64,
    signal: new AbortController().signal,
    liveness: null,
    label: LABEL,
    classify: input => classifyOpenAICompatError({ ...input, endpointLabel: LABEL, requestUrl: URL_ }),
  });
}

describe('non-streamed chat completion body cap', () => {
  let fetchSpy: ReturnType<typeof spyOn> | undefined;
  afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = undefined;
  });

  it('refuses a success body past the cap instead of buffering it whole', async () => {
    const mock = createStreamFetchMock({
      headers: { 'content-type': 'application/json' },
      body: overflowingChunks(),
    });
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((input, init) => mock.fetch(input, init));

    const error = await send().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(paidSendOutcomeOf(error)).toBe('output_failure');
    expect(String((error as Error).message)).toMatch(/too large|exceeds|cap/i);
  });

  it('still parses a real-sized success body', async () => {
    const reply = JSON.stringify({
      id: 'chatcmpl-1',
      model: 'compat-model',
      choices: [{ index: 0, message: { role: 'assistant', content: '<observation/>' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
    });
    const mock = createStreamFetchMock({
      headers: { 'content-type': 'application/json' },
      body: [{ chunk: reply }],
    });
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((input, init) => mock.fetch(input, init));

    const exchange = await send();
    const choices = exchange.body.choices as Array<{ message: { content: string } }>;
    expect(choices[0].message.content).toBe('<observation/>');
  });
});