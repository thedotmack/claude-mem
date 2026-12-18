import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { NextFunction, Request, Response } from 'express';
import { requirePostgresServerAuth } from '../../../src/server/middleware/postgres-auth.js';
import type { PostgresPool } from '../../../src/storage/postgres/pool.js';
import { hashApiKeyAsync } from '../../../src/server/auth/api-key-hash.js';

interface ApiKeyRow {
  id: string;
  keyHash: string;
  keyPrefix: string;
  teamId: string | null;
  projectId: string | null;
  scopes: unknown;
  revokedAtEpoch: number | null;
  expiresAtEpoch: number | null;
}

/** Fake Postgres pool returning a single api_keys row. */
function poolWithKey(rows: ApiKeyRow[]): PostgresPool {
  return {
    async query(_sql: string, _params: unknown[]) {
      return { rows };
    },
  } as unknown as PostgresPool;
}

function makeRes() {
  let status = 200;
  let body: unknown;
  const res = {
    setHeader() {},
    status(code: number) { status = code; return res; },
    json(value: unknown) { body = value; return res; },
    get statusCode() { return status; },
    get body() { return body; },
  };
  return res;
}

async function send(pool: PostgresPool, rawKey = 'sk_test_abcdef', requiredScopes: string[] = []) {
  const req = ({ method: 'GET', path: '/v1/events', authContext: undefined } as unknown) as Request;
  const res = makeRes();
  let passed = false;
  const next: NextFunction = () => { passed = true; };
  await requirePostgresServerAuth(pool, { requiredScopes })(req, res, next);
  return { status: res.statusCode, body: res.body, passed };
}

describe('postgres-auth.ts', () => {
  let goodHash: string;

  beforeEach(async () => {
    delete process.env.CLAUDE_MEM_AUTH_MODE;
    delete process.env.CLAUDE_MEM_ALLOW_LOCAL_DEV_BYPASS;
    goodHash = await hashApiKeyAsync('sk_test_abcdef');
  });

  const goodKey = (overrides: Partial<ApiKeyRow> = {}): ApiKeyRow => ({
    id: 'k1',
    keyHash: goodHash,
    keyPrefix: 'sk_test',
    teamId: 'team-1',
    projectId: 'proj-1',
    scopes: ['*'],
    revokedAtEpoch: null,
    expiresAtEpoch: null,
    ...overrides,
  });

  it('authenticates a valid salted key with required scopes', async () => {
    const pool = poolWithKey([goodKey()]);
    const result = await send(pool, 'sk_test_abcdef', ['memories:read']);
    expect(result.status).toBe(200);
    expect(result.passed).toBe(true);
  });

  it('rejects a key missing a required scope', async () => {
    const pool = poolWithKey([goodKey({ scopes: ['memories:read'] })]);
    const result = await send(pool, 'sk_test_abcdef', ['memories:write']);
    expect(result.status).toBe(403);
    expect(result.passed).toBe(false);
  });

  it('rejects an unknown key', async () => {
    const pool = poolWithKey([]);
    const result = await send(pool, 'sk_unknown');
    expect(result.status).toBe(403);
  });

  it('rejects a revoked key', async () => {
    const pool = poolWithKey([goodKey({ revokedAtEpoch: Date.now() - 1000 })]);
    const result = await send(pool, 'sk_test_abcdef');
    expect(result.status).toBe(403);
  });

  it('rejects an expired key', async () => {
    const pool = poolWithKey([goodKey({ expiresAtEpoch: Date.now() - 1000 })]);
    const result = await send(pool, 'sk_test_abcdef');
    expect(result.status).toBe(403);
  });

  it('requires an API key (no raw key = 401)', async () => {
    const pool = poolWithKey([goodKey()]);
    const req = ({ method: 'GET', path: '/v1/events', authContext: undefined } as unknown) as Request;
    const res = makeRes();
    await requirePostgresServerAuth(pool, {})(req, res, () => {});
    expect(res.statusCode).toBe(401);
  });

  it('allows wildcard scope (*) for any required scope', async () => {
    const pool = poolWithKey([goodKey()]);
    const result = await send(pool, 'sk_test_abcdef', ['memories:admin']);
    expect(result.status).toBe(200);
    expect(result.passed).toBe(true);
  });

  it('denies empty required scopes for a non-wildcard key', async () => {
    const pool = poolWithKey([goodKey({ scopes: ['memories:read'] })]);
    const result = await send(pool, 'sk_test_abcdef', []);
    expect(result.status).toBe(403);
  });

  it('fails closed with 503 when key verification throws', async () => {
    const badPool = { async query() { throw new Error('db down'); } } as unknown as PostgresPool;
    const res = makeRes();
    let passed = false;
    const next: NextFunction = () => { passed = true; };
    await requirePostgresServerAuth(badPool, {})(makeReq(), res, next);
    expect(res.statusCode).toBe(503);
    expect(passed).toBe(false);
  });

  it('scopes req.authContext from the verified row', async () => {
    const pool = poolWithKey([goodKey({ teamId: 'team-1', projectId: 'proj-1' })]);
    const req = ({ method: 'GET', path: '/v1/events', authContext: undefined } as unknown) as Request;
    const res = makeRes();
    await requirePostgresServerAuth(pool, {})(req, res, () => {});
    expect((req as any).authContext?.teamId).toBe('team-1');
    expect((req as any).authContext?.projectId).toBe('proj-1');
    expect((req as any).authContext?.mode).toBe('api-key');
  });
});
