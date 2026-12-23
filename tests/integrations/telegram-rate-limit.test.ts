import { describe, expect, it } from 'bun:test';
import { postTelegramMessage } from '../../src/services/integrations/telegram-transport.js';

function limited(retryAfter: unknown): Response {
  return Response.json({ ok: false, error_code: 429, parameters: { retry_after: retryAfter } }, {
    status: 429, statusText: 'Too Many Requests',
  });
}

describe('Telegram flood control', () => {
  it('waits the advertised seconds and retries the same message under one deadline', async () => {
    const sent: Array<{ url: string; init: RequestInit; at: number }> = [];
    const refusal = limited(1);
    const request = (async (url, init) => {
      sent.push({ url: String(url), init: init!, at: performance.now() });
      return sent.length === 1 ? refusal : new Response(null, { status: 200 });
    }) as typeof fetch;

    await postTelegramMessage('test-token', 'test-chat', 'Escaped \\*text\\*', request);

    expect(sent).toHaveLength(2);
    expect(sent[1].at - sent[0].at).toBeGreaterThanOrEqual(950);
    expect(refusal.bodyUsed).toBe(true);
    expect(sent[1].url).toBe(sent[0].url);
    expect(sent[1].init.body).toBe(sent[0].init.body);
    expect(sent[1].init.signal).toBe(sent[0].init.signal);
    expect(JSON.parse(String(sent[1].init.body))).toEqual({
      chat_id: 'test-chat', text: 'Escaped \\*text\\*', parse_mode: 'MarkdownV2',
    });
  });

  it('bounds repeated zero-delay refusals to two retries', async () => {
    let calls = 0;
    const request = (async () => { calls++; return limited(0); }) as typeof fetch;
    await expect(postTelegramMessage('token', 'chat', 'message', request))
      .rejects.toThrow('Telegram API responded 429 Too Many Requests');
    expect(calls).toBe(3);
  });

  it.each([undefined, null, '1', -1, 0.5, 15, 86_400])(
    'does not retry an invalid or out-of-budget delay: %s', async retryAfter => {
      let calls = 0;
      const request = (async () => { calls++; return limited(retryAfter); }) as typeof fetch;
      await expect(postTelegramMessage('token', 'chat', 'message', request))
        .rejects.toThrow('Telegram API responded 429 Too Many Requests');
      expect(calls).toBe(1);
    },
  );

  it.each([400, 401, 403, 500, 503])('does not retry HTTP %i', async status => {
    let calls = 0;
    const request = (async () => {
      calls++;
      return Response.json({ parameters: { retry_after: 0 } }, { status, statusText: 'Failure' });
    }) as typeof fetch;
    await expect(postTelegramMessage('token', 'chat', 'message', request))
      .rejects.toThrow(`Telegram API responded ${status} Failure`);
    expect(calls).toBe(1);
  });

  it.each(['null', '{unfinished'])('preserves HTTP diagnostics for an unusable JSON refusal', async body => {
    let calls = 0;
    const request = (async () => {
      calls++;
      return new Response(body, {
        status: 429, statusText: 'Too Many Requests', headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    await expect(postTelegramMessage('token', 'chat', 'message', request))
      .rejects.toThrow('Telegram API responded 429 Too Many Requests');
    expect(calls).toBe(1);
  });

  it('does not retry an ambiguous network failure after an explicit refusal', async () => {
    let calls = 0;
    const failure = new TypeError('connection closed');
    const request = (async () => {
      if (++calls === 1) return limited(0);
      throw failure;
    }) as typeof fetch;
    await expect(postTelegramMessage('token', 'chat', 'message', request)).rejects.toBe(failure);
    expect(calls).toBe(2);
  });
});
