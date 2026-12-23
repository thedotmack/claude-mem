// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request, Response } from 'express';
import { runObserverCommand } from '../../../../src/cli/observer-gaps.js';
import { LOCAL_API_TOKEN_HEADER } from '../../../../src/shared/local-api-token.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { ObserverCoverageRoutes } from '../../../../src/services/worker/http/routes/ObserverCoverageRoutes.js';
import type { ObserverRecoveryRunner } from '../../../../src/services/worker/observer-recovery.js';
import { createLoopbackRequestMock } from './loopback-request-mock.js';

function mountRoutes(store: SessionStore, runner: Partial<ObserverRecoveryRunner>) {
  const table: Array<{ method: string; path: string; stack: Array<(req: Request, res: Response, next: () => void) => unknown> }> = [];
  const app = {
    get: (path: string, ...stack: any[]) => table.push({ method: 'GET', path, stack }),
    post: (path: string, ...stack: any[]) => table.push({ method: 'POST', path, stack }),
  };
  new ObserverCoverageRoutes({ getSessionStore: () => store } as never, undefined, runner as ObserverRecoveryRunner).setupRoutes(app as never);
  return async (method: string, urlPath: string, opts: { body?: unknown; headers?: Record<string, string>; remoteAddress?: string } = {}) => {
    const match = table.find((r) => r.method === method && (r.path === urlPath || (r.path.endsWith('/:id') && urlPath.startsWith(r.path.slice(0, -3)))));
    if (!match) return { status: 404, body: null, headers: {} as Record<string, string> };
    const params = match.path.endsWith('/:id') ? { id: urlPath.slice(match.path.length - 3) } : {};
    let status = 200;
    let body: unknown = null;
    const headers: Record<string, string> = {};
    const res = {
      status: (c: number) => { status = c; return res; },
      setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; },
      json: (p: unknown) => { body = p; },
      headersSent: false,
    } as unknown as Response;
    const req = createLoopbackRequestMock({ method, params, ...opts });
    let idx = 0;
    const next = async () => { if (idx < match.stack.length) await match.stack[idx++](req, res, next); };
    await next();
    return { status, body, headers };
  };
}

describe('ObserverCoverageRoutes recovery endpoints', () => {
  it('enforces loopback guard (403), route precedence (gaps vs :id), 200 preview -> 202 start flow, 400/404/409/503, and maps session/platform -> contentSessionId/platformSource', async () => {
    const store = new SessionStore(':memory:');
    const expiredMs = Date.now() - 10 * 60_000;
    const sId = store.createSDKSession('sess-ok', 'proj', 'prompt 1', undefined, 'opencode');
    store.saveUserPrompt('sess-ok', 1, 'prompt 1', sId);
    store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES ('tu-ok-1', 'sess-ok', ?, 'proj', 'opencode', 'Read', '{"f":"SECRET_TOOL_INPUT"}', '{"r":"y"}', 1, '2026-12-05T00:00:00Z', ?)`).run(sId, expiredMs);

    const startMock = mock(async (arg: { contentSessionId: string; platformSource: string; previewToken: string }) => {
      if (arg.contentSessionId === 'sess-ok') {
        return { ok: true as const, run: { runId: 'run-ok', platformSource: arg.platformSource, contentSessionId: arg.contentSessionId, status: 'running' as const, maxPaidSends: 10, paidSends: 0, candidates: 1, observed: 0, alreadyCommitted: 0, failed: 0, remainingGap: 1, startedAtMs: Date.now(), finishedAtMs: null } };
      }
      if (arg.contentSessionId === 'empty') return { ok: false as const, code: 'no_candidates' as const };
      if (arg.contentSessionId === 'down') return { ok: false as const, code: 'no_servable_provider' as const };
      if (arg.contentSessionId === 'missing') return { ok: false as const, code: 'unknown_session' as const };
      return { ok: false as const, code: 'stale_preview' as const };
    });
    const call = mountRoutes(store, { start: startMock as never, getRun: () => null });

    expect((await call('POST', '/api/observer/recovery/preview', { body: { session: 's1' }, headers: { 'x-forwarded-for': '10.0.0.1' } })).status).toBe(403);
    expect((await call('GET', '/api/observer/gaps')).status).toBe(200);
    expect((await call('GET', '/api/observer/recovery/does-not-exist')).status).toBe(404);
    expect((await call('POST', '/api/observer/recovery/preview', { body: {} })).status).toBe(400);

    const previewRes = await call('POST', '/api/observer/recovery/preview', { body: { session: 'sess-ok', platform: 'opencode' } });
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers['cache-control']).toBe('no-store');
    const manifest = previewRes.body as { candidateCount: number; previewToken: string };
    expect(manifest.candidateCount).toBe(1);
    expect(manifest.previewToken).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(manifest)).not.toContain('SECRET_TOOL_INPUT');

    const startOk = await call('POST', '/api/observer/recovery/start', { body: { session: 'sess-ok', platform: 'opencode', previewToken: manifest.previewToken } });
    expect(startOk.status).toBe(202);
    expect(startMock.mock.calls[0]?.[0]).toMatchObject({ contentSessionId: 'sess-ok', platformSource: 'opencode', previewToken: manifest.previewToken });

    const token = 'a'.repeat(64);
    expect((await call('POST', '/api/observer/recovery/start', { body: { session: 'empty', platform: 'opencode', previewToken: token } })).status).toBe(409);
    expect((await call('POST', '/api/observer/recovery/start', { body: { session: 'down', platform: 'opencode', previewToken: token } })).status).toBe(503);
    const missingRes = await call('POST', '/api/observer/recovery/start', { body: { session: 'missing', platform: 'opencode', previewToken: token } });
    expect(missingRes.status).toBe(404);
    expect(missingRes.body).toEqual({ code: 'unknown_session' });
    store.close();
  });

  it('CLI recover respects preview-only without --yes, completes with --yes --json, and exits 1 on poll timeout or unreachable worker', async () => {
    let startCount = 0;
    let statusMode: 'completed' | 'running' = 'completed';
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/observer/recovery/preview') {
        res.end(JSON.stringify({ version: 1, candidateCount: 2, maxPaidSends: 5, previewToken: 'b'.repeat(64), promptRange: { min: 1, max: 2 }, estimatedPaidSends: { min: 1, max: 2 } }));
        return;
      }
      if (req.url === '/api/observer/recovery/start') {
        startCount = Math.min(startCount + 1, 100);
        res.statusCode = 202;
        res.end(JSON.stringify({ runId: 'run-1', status: 'running' }));
        return;
      }
      res.end(JSON.stringify({ runId: 'run-1', status: statusMode, observed: 2, paidSends: 1, remainingGap: 0 }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as { port: number };
    const workerBaseUrl = `http://127.0.0.1:${port}`;
    try {
      const previewOut: string[] = [];
      const previewSpy = spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => { previewOut.push(String(c)); return true; });
      try {
        expect(await runObserverCommand('recover', ['--session', 'sess-1', '--max-paid-sends', '5', '--json'], { workerBaseUrl })).toBe(0);
      } finally { previewSpy.mockRestore(); }
      expect(JSON.parse(previewOut.join('')).candidateCount).toBe(2);
      expect(startCount).toBe(0);

      const out: string[] = [];
      const spy = spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => { out.push(String(c)); return true; });
      try {
        expect(await runObserverCommand('recover', ['--session', 'sess-1', '--max-paid-sends', '5', '--yes', '--json'], { workerBaseUrl, pollIntervalMs: 5, pollTimeoutMs: 500 })).toBe(0);
      } finally { spy.mockRestore(); }
      expect(JSON.parse(out.join('')).status).toBe('completed');
      expect(startCount).toBe(1);

      statusMode = 'running';
      expect(await runObserverCommand('recover', ['--session', 'sess-1', '--yes'], { workerBaseUrl, pollIntervalMs: 5, pollTimeoutMs: 25 })).toBe(1);
      expect(await runObserverCommand('recover', ['--session', 'sess-1', '--yes'], { workerBaseUrl: 'http://127.0.0.1:1' })).toBe(1);
    } finally { server.close(); }
  });

  it('CLI recover sends X-Claude-Mem-Token from settings.json to the configured local worker and omits it for other loopback ports', async () => {
    const token = 'recover-local-api-secret';
    const seenTokens: Array<{ path: string; token: string | undefined }> = [];
    const server = createServer((req, res) => {
      const presented = req.headers[LOCAL_API_TOKEN_HEADER.toLowerCase()];
      const headerVal = typeof presented === 'string' ? presented : undefined;
      seenTokens.push({ path: req.url ?? '', token: headerVal });
      res.setHeader('Content-Type', 'application/json');
      if (headerVal !== token) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      if (req.url === '/api/observer/recovery/preview') {
        res.end(JSON.stringify({ version: 1, candidateCount: 1, maxPaidSends: 5, previewToken: 'c'.repeat(64), promptRange: { min: 1, max: 1 }, estimatedPaidSends: { min: 1, max: 1 } }));
        return;
      }
      if (req.url === '/api/observer/recovery/start') {
        res.statusCode = 202;
        res.end(JSON.stringify({ runId: 'run-auth', status: 'running' }));
        return;
      }
      res.end(JSON.stringify({ runId: 'run-auth', status: 'completed', observed: 1, paidSends: 1, remainingGap: 0 }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as { port: number };
    const dir = mkdtempSync(join(tmpdir(), 'observer-recover-auth-'));
    const settingsPath = join(dir, 'settings.json');
    const envKeys = ['CLAUDE_MEM_WORKER_HOST', 'CLAUDE_MEM_WORKER_PORT', 'CLAUDE_MEM_LOCAL_API_TOKEN'] as const;
    const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
    for (const k of envKeys) delete process.env[k];
    try {
      writeFileSync(settingsPath, JSON.stringify({
        CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
        CLAUDE_MEM_WORKER_PORT: String(port),
        CLAUDE_MEM_LOCAL_API_TOKEN: token,
      }));
      process.env.CLAUDE_MEM_LOCAL_API_TOKEN = 'wrong-env-override';

      const out: string[] = [];
      const stdoutSpy = spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => { out.push(String(c)); return true; });
      const stderrSpy = spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        expect(await runObserverCommand('recover', ['--session', 'sess-1', '--yes', '--json'], { settingsPath, pollIntervalMs: 5, pollTimeoutMs: 500 })).toBe(0);
        expect(JSON.parse(out.join('')).status).toBe('completed');
        expect(seenTokens).toEqual([
          { path: '/api/observer/recovery/preview', token },
          { path: '/api/observer/recovery/start', token },
          { path: '/api/observer/recovery/run-auth', token },
        ]);

        // An explicit workerBaseUrl on a different loopback port (e.g. an SSH forward) never receives the token.
        seenTokens.length = 0;
        writeFileSync(settingsPath, JSON.stringify({
          CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
          CLAUDE_MEM_WORKER_PORT: String(port === 37777 ? 37778 : 37777),
          CLAUDE_MEM_LOCAL_API_TOKEN: token,
        }));
        expect(await runObserverCommand('recover', ['--session', 'sess-1'], { settingsPath, workerBaseUrl: `http://127.0.0.1:${port}` })).toBe(1);
        expect(seenTokens).toEqual([{ path: '/api/observer/recovery/preview', token: undefined }]);
      } finally {
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
      }
    } finally {
      for (const k of envKeys) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
      }
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
