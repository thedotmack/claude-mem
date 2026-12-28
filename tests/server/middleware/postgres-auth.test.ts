import { describe, expect, it } from 'bun:test';
import type { Request, Response } from 'express';
import { requirePostgresServerAuth } from '../../../src/server/middleware/postgres-auth.js';
import type { PostgresPool } from '../../../src/storage/postgres/pool.js';
import { hashApiKey } from '../../../src/server/auth/api-key-hash.js';

const rawKey = 'cmem_test-0123456789-valid';
const keyHash = hashApiKey(rawKey);

/** An api_keys row as Postgres returns it. */
function keyRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'k1',
    key_hash: keyHash,
    team_id: 'team-1',
    project_id: 'proj-1',
    scopes: ['memories:read'],
    revoked_at: null,
    expires_at: null,
    ...overrides,
  };
}

/** Fake Postgres pool: every api_keys read returns `rows`. */
function poolWith(...rows: Record<string, unknown>[]): PostgresPool {
  return { query: async () => ({ rows, rowCount: rows.length }) } as unknown as PostgresPool;
}

async function send(pool: PostgresPool, headers: Record<string, string>, requiredScopes: string[] = ['memories:read']) {
  const req = {
    method: 'GET',
    path: '/v1/events',
    header: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request;
  let status: number | undefined;
  const res = {
    setHeader() {},
    status(code: number) { status = code; return res; },
    json() { return res; },
  } as unknown as Response;
  const nextCalls: unknown[][] = [];
  await requirePostgresServerAuth(pool, { authMode: 'api-key', requiredScopes })(req, res, (...args: unknown[]) => { nextCalls.push(args); });
  return { status, nextCalls, authContext: req.authContext };
}

const bearer = { authorization: `Bearer ${rawKey}` };
const admitted = [[]];

describe('requirePostgresServerAuth', () => {
  it('admits a valid key and scopes the request from its row', async () => {
    const result = await send(poolWith(keyRow()), bearer);
    expect(result.nextCalls).toEqual(admitted);
    expect(result.status).toBeUndefined();
    expect(result.authContext).toMatchObject({
      apiKeyId: 'k1', teamId: 'team-1', projectId: 'proj-1', scopes: ['memories:read'], mode: 'api-key',
    });
  });

  it('accepts the key from X-Api-Key when there is no bearer token', async () => {
    expect((await send(poolWith(keyRow()), { 'x-api-key': rawKey })).nextCalls).toEqual(admitted);
  });

  it('answers 401 when no key is sent', async () => {
    const result = await send(poolWith(keyRow()), {});
    expect(result).toEqual({ status: 401, nextCalls: [], authContext: undefined });
  });

  it.each([
    ['an unknown key', []],
    ['a revoked key', [keyRow({ revoked_at: new Date(0) })]],
    ['an expired key', [keyRow({ expires_at: new Date(0) })]],
  ])('answers 403 for %s', async (_name, rows) => {
    const result = await send(poolWith(...rows), bearer);
    expect(result).toEqual({ status: 403, nextCalls: [], authContext: undefined });
  });

  it('answers 403 for a key without the required scope, and admits a wildcard key', async () => {
    expect((await send(poolWith(keyRow()), bearer, ['memories:write'])).status).toBe(403);
    expect((await send(poolWith(keyRow({ scopes: ['*'] })), bearer, ['memories:write'])).nextCalls).toEqual(admitted);
  });

  it('answers 403 when a route declares no scopes, unless the key is a wildcard', async () => {
    expect((await send(poolWith(keyRow()), bearer, [])).status).toBe(403);
    expect((await send(poolWith(keyRow({ scopes: ['*'] })), bearer, [])).nextCalls).toEqual(admitted);
  });

  it('hands a storage failure to the error handler and never admits the request', async () => {
    const failure = new Error('db down');
    const badPool = { query: async () => { throw failure; } } as unknown as PostgresPool;
    const result = await send(badPool, bearer);
    expect(result.nextCalls).toEqual([[failure]]);
    expect(result.authContext).toBeUndefined();
  });
});
