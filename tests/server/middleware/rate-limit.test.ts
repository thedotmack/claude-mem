// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test';
import type { NextFunction, Request, Response } from 'express';
import { requireRateLimit } from '../../../src/server/middleware/rate-limit.js';
import type { PostgresPool } from '../../../src/storage/postgres/pool.js';

interface RateRow { subjectId: string; windowStart: Date; count: number }

/** Fake rate-limit repository: fixed-window hit counter over an in-memory map. */
function rateLimitPool(rows: RateRow[]): PostgresPool {
  return {
    async query(sql: string, params: unknown[]) {
      if (sql.includes('INSERT INTO rate_limit')) {
        const subjectId = String(params[0]);
        const windowStart = new Date(String(params[1]));
        const existing = rows.find(r => r.subjectId === subjectId && r.windowStart.getTime() === windowStart.getTime());
        if (existing) {
          existing.count++;
        } else {
          rows.push({ subjectId, windowStart, count: 1 });
        }
        const row = rows.find(r => r.subjectId === subjectId && r.windowStart.getTime() === windowStart.getTime())!;
        return { rows: [{ count: String(row.count) }] };
      }
      return { rows: [] };
    },
  } as unknown as PostgresPool;
}

function makeReq(subjectId = 'key-1') {
  return ({ method: 'GET', path: '/v1/events', authContext: { apiKeyId: subjectId } } as unknown) as Request;
}

function makeRes() {
  let status = 200;
  const res = {
    setHeader() {},
    status(code: number) { status = code; return res; },
    json() { return res; },
    get statusCode() { return status; },
  };
  return res;
}

async function send(pool: PostgresPool, subjectId = 'key-1', max = 3, windowSec = 60) {
  const req = makeReq(subjectId);
  const res = makeRes();
  let passed = false;
  const next: NextFunction = () => { passed = true; };
  await requireRateLimit(pool, { windowSec, max })(req, res as unknown as Response, next);
  return { status: res.statusCode, passed };
}

describe('rate-limit.ts', () => {
  // Fixed windows start on the minute, so a real clock could cross one mid-test.
  beforeEach(() => { setSystemTime(new Date('2026-01-01T00:00:30Z')); });
  afterEach(() => { setSystemTime(); });

  it('allows requests up to max, then answers 429', async () => {
    const pool = rateLimitPool([]);
    for (let i = 0; i < 3; i++) {
      const result = await send(pool, 'key-1', 3);
      expect(result.status).toBe(200);
      expect(result.passed).toBe(true);
    }
    const result = await send(pool, 'key-1', 3);
    expect(result.status).toBe(429);
    expect(result.passed).toBe(false);
  });

  it('sets rate-limit headers on allow', async () => {
    const pool = rateLimitPool([]);
    const headers: Record<string, string> = {};
    const res = {
      setHeader(name: string, value: string | number) { headers[String(name).toLowerCase()] = String(value); },
      status(code: number) { return res; },
      json() { return res; },
    } as unknown as Response;
    await requireRateLimit(pool, { windowSec: 60, max: 5 })(makeReq('key-1'), res, () => {});
    expect(headers['x-ratelimit-limit']).toBe('5');
    expect(headers['x-ratelimit-remaining']).toBe('4');
  });

  it('counts each key on its own: one key at its max does not limit another', async () => {
    const pool = rateLimitPool([]);
    expect(await send(pool, 'key-a', 1)).toEqual({ status: 200, passed: true });
    expect(await send(pool, 'key-a', 1)).toEqual({ status: 429, passed: false });
    expect(await send(pool, 'key-b', 1)).toEqual({ status: 200, passed: true });
  });

  it('fails closed with 503 when the rate-limit store errors', async () => {
    const badPool = { async query() { throw new Error('db down'); } } as unknown as PostgresPool;
    expect(await send(badPool, 'key-1', 5)).toEqual({ status: 503, passed: false });
  });

  it('does not limit unauthenticated / local-dev requests (no apiKeyId)', async () => {
    const pool = rateLimitPool([]);
    const req = ({ method: 'GET', path: '/v1/events', authContext: {} } as unknown) as Request;
    const res = makeRes();
    let passed = false;
    await requireRateLimit(pool, { windowSec: 60, max: 0 })(req, res as unknown as Response, () => { passed = true; });
    expect(passed).toBe(true);
  });
});
