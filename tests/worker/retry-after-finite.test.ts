import { describe, expect, it, setSystemTime } from 'bun:test';
import { classifyOpenAICompatError } from '../../src/services/worker/OpenAICompatProvider.js';
import { classifyOpenRouterError } from '../../src/services/worker/OpenRouterProvider.js';
import { parseRetryAfterMs, withRetry } from '../../src/services/worker/retry.js';
import { parseRetryAfterMs as parseServerRetryAfterMs } from '../../src/server/generation/providers/shared/error-classification.js';

describe('finite Retry-After hints', () => {
  for (const [name, parse] of [['worker', parseRetryAfterMs], ['server', parseServerRetryAfterMs]] as const) {
    it(`${name} ignores non-finite values and overflowing millisecond conversions`, () => {
      for (const value of ['Infinity', '1e309', '1e308']) {
        expect(parse(value)).toBeUndefined();
      }
      expect(parse('0')).toBe(0);
      expect(parse('60')).toBe(60_000);
      expect(parse('Wed, 01 Jan 2020 00:00:00 GMT')).toBe(0);
      expect(parse(new Date(Date.now() + 60_000).toUTCString())).toBeGreaterThan(58_000);
    });
  }

  for (const [name, parse] of [['worker', parseRetryAfterMs], ['server', parseServerRetryAfterMs]] as const) {
    it(`${name} reads an asctime Retry-After as UTC outside the UTC time zone`, () => {
      const previous = process.env.TZ;
      try {
        process.env.TZ = 'America/New_York';
        setSystemTime(new Date('1994-11-06T08:49:30Z'));
        expect(parse('Sun Nov  6 08:49:37 1994')).toBe(7_000);
      } finally {
        setSystemTime();
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
      }
    });

    it(`${name} ignores malformed values instead of retrying at once`, () => {
      // Each of these used to parse: " " as 0 s, "0x10" as 16 s, "1e3" as 1000 s,
      // and "-1" / "-5" through Date.parse as a past date, so a 0 ms retry.
      for (const value of [' ', '-1', '-5', '0x10', '1e3', 'soon', 'Mon, 01', 'Sun 2020', 'Monday']) {
        expect(parse(value)).toBeUndefined();
      }
      expect(parse(' 30 ')).toBe(30_000);
      expect(parse('1.5')).toBe(1_500);
      expect(parse('Sunday, 06-Nov-94 08:49:37 GMT')).toBe(0);
      expect(parse('Sun Nov  6 08:49:37 1994')).toBe(0);
      expect(parse('Sun, 06 Nov 1994 08:49:37 GMT')).toBe(0);
    });
  }

  it('preserves gateway defaults only when the retry header is absent', () => {
    const input = { status: 429, bodyText: JSON.stringify({ error: { code: 'rate_limited' } }), cause: null };
    expect(classifyOpenRouterError(input).retryAfterMs).toBe(60_000);
    expect(classifyOpenRouterError({ ...input, headers: new Headers({ 'Retry-After': 'Infinity' }) }).retryAfterMs).toBeUndefined();
    expect(classifyOpenRouterError({ ...input, headers: new Headers({ 'Retry-After': '12' }) }).retryAfterMs).toBe(12_000);
  });

  for (const [name, classify] of [['compatible', classifyOpenAICompatError], ['gateway', classifyOpenRouterError]] as const) {
  it(`uses normal backoff after a real ${name} endpoint sends a non-finite rate-limit hint`, async () => {
    let requests = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      fetch() {
        requests++;
        return requests === 1
          ? new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'rate limit' } }), { status: 429, headers: { 'Retry-After': 'Infinity' } })
          : new Response('recovered');
      },
    });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2_000);
    try {
      const result = await withRetry(async signal => {
        const response = await fetch(server.url, { signal });
        const bodyText = await response.text();
        if (!response.ok) {
          throw classify({ status: response.status, headers: response.headers, bodyText, cause: null });
        }
        return bodyText;
      }, { abortSignal: controller.signal, maxRetries: 1, baseDelayMs: 0, maxDelayMs: 0, perAttemptTimeoutMs: 1_000 });
      expect(result).toBe('recovered');
      expect(requests).toBe(2);
    } finally {
      clearTimeout(timeout);
      server.stop(true);
    }
  }, 10_000);
  }
});
