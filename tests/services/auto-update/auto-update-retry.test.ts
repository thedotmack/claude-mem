import { describe, expect, it } from 'bun:test';
import {
  AUTO_UPDATE_TRANSIENT_RETRY_DELAYS_MS,
  clampRetryAt,
  isTransientNetworkFailure,
  planTransientRetry,
  remainingRetryDelayMs,
} from '../../../src/services/auto-update/auto-update-retry.js';

const NOW = Date.UTC(2026, 11, 9, 21, 0, 0);
const code = (name: string) => Object.assign(new Error(`connect ${name}`), { code: name });

describe('isTransientNetworkFailure', () => {
  it('accepts the four resolver and unreachable codes', () => {
    for (const name of ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ECONNREFUSED']) {
      expect(isTransientNetworkFailure(code(name))).toBe(true);
    }
  });

  it('accepts the Bun wake failure by its message alone', () => {
    expect(isTransientNetworkFailure(new TypeError('getaddrinfo ENOTFOUND raw.githubusercontent.com'))).toBe(true);
    expect(isTransientNetworkFailure(new Error('request failed: getaddrinfo EAI_AGAIN raw.githubusercontent.com'))).toBe(true);
  });

  it('walks a cause chain and an AggregateError', () => {
    const dns = Object.assign(new Error('getaddrinfo ENOTFOUND raw.githubusercontent.com'), { code: 'ENOTFOUND' });
    expect(isTransientNetworkFailure(new TypeError('fetch failed', { cause: dns }))).toBe(true);
    expect(isTransientNetworkFailure(new AggregateError([code('ECONNREFUSED')], 'aggregate error'))).toBe(true);
  });

  it('rejects a connect timeout, an HTTP failure and a plain error', () => {
    expect(isTransientNetworkFailure(code('ETIMEDOUT'))).toBe(false);
    expect(isTransientNetworkFailure(new Error('HTTP 503'))).toBe(false);
    expect(isTransientNetworkFailure('ENOTFOUND')).toBe(false);
  });

  it('rejects a JSON-parse error whose quoted body contains a transient token', () => {
    const syntaxError = new SyntaxError('Unexpected token \'g\', "getaddrinfo ENOTFOUND raw.githubusercontent.com" is not valid JSON');
    expect(isTransientNetworkFailure(syntaxError)).toBe(false);
    expect(isTransientNetworkFailure(new TypeError('fetch failed', { cause: syntaxError }))).toBe(false);
  });

  it('terminates on a cyclic cause chain', () => {
    const error = new Error('fetch failed');
    error.cause = error;
    expect(isTransientNetworkFailure(error)).toBe(false);
  });
});

describe('planTransientRetry', () => {
  it('schedules 1, 5 and 15 minutes, then resets', () => {
    expect(AUTO_UPDATE_TRANSIENT_RETRY_DELAYS_MS).toEqual([60_000, 300_000, 900_000]);
    expect(planTransientRetry(NOW, 0)).toEqual({ retryAt: NOW + 60_000, retryCount: 1 });
    expect(planTransientRetry(NOW, 1)).toEqual({ retryAt: NOW + 300_000, retryCount: 2 });
    expect(planTransientRetry(NOW, 2)).toEqual({ retryAt: NOW + 900_000, retryCount: 3 });
    expect(planTransientRetry(NOW, 3)).toEqual({ retryAt: null, retryCount: 0 });
  });
});

describe('remainingRetryDelayMs', () => {
  it('returns the remaining time, capped at the largest policy delay', () => {
    expect(remainingRetryDelayMs(NOW + 30_000, NOW)).toBe(30_000);
    expect(remainingRetryDelayMs(NOW + 4 * 60 * 60_000, NOW)).toBe(900_000);
    expect(remainingRetryDelayMs(NOW - 1, NOW)).toBe(0);
  });
});

describe('clampRetryAt', () => {
  it('keeps a due or in-range time and clamps one left too far ahead', () => {
    expect(clampRetryAt(NOW - 1, NOW)).toBe(NOW - 1);
    expect(clampRetryAt(NOW + 14 * 60_000, NOW)).toBe(NOW + 14 * 60_000);
    expect(clampRetryAt(NOW + 48 * 60 * 60_000, NOW)).toBe(NOW + 900_000);
  });
});
