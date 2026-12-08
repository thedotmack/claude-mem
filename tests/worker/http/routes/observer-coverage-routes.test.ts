// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, spyOn } from 'bun:test';
import type { Request, Response } from 'express';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { ObserverCoverageRoutes } from '../../../../src/services/worker/http/routes/ObserverCoverageRoutes.js';
import { runObserverCommand } from '../../../../src/cli/observer-gaps.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../../../src/shared/observer-work-policy.js';
import { createLoopbackRequestMock } from './loopback-request-mock.js';

function mountGapRoutes(store: SessionStore) {
  const routes: Record<string, Array<(req: Request, res: Response, next: () => void) => unknown>> = {};
  const app = {
    get: (path: string, ...stack: any[]) => { routes[`GET ${path}`] = stack; },
    post: (path: string, ...stack: any[]) => { routes[`POST ${path}`] = stack; },
  };
  new ObserverCoverageRoutes({ getSessionStore: () => store } as never).setupRoutes(app as never);
  return async (key: string, opts: { query?: Record<string, string>; headers?: Record<string, string>; remoteAddress?: string } = {}) => {
    let status = 200;
    let body: unknown = null;
    const headers: Record<string, string> = {};
    const res = {
      status: (c: number) => { status = c; return res; },
      setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; },
      json: (p: unknown) => { body = p; },
      headersSent: false,
    } as unknown as Response;
    const req = createLoopbackRequestMock({ method: 'GET', ...opts });
    const stack = routes[key] ?? [];
    let i = 0;
    const next = async () => { if (i < stack.length) await stack[i++](req, res, next); };
    await next();
    return { status, body, headers };
  };
}

describe('ObserverCoverageRoutes & observer gaps CLI', () => {
  it('enforces requireRecoveryLocal (403), Zod validation (400), and Cache-Control: no-store (200)', async () => {
    const store = new SessionStore(':memory:');
    const call = mountGapRoutes(store);
    expect((await call('GET /api/observer/gaps', { headers: { 'x-forwarded-for': '1.2.3.4' } })).status).toBe(403);
    expect((await call('GET /api/observer/gaps', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await call('GET /api/observer/gaps', { query: { limit: '9999' } })).status).toBe(400);
    const ok = await call('GET /api/observer/gaps');
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    store.close();
  });

  it('CLI opens SQLite readonly without mutating mtime, exits 0 on missing DB, and prints OBSERVATION_BATCH_SIZE tip only in text mode with gaps + BATCH_SIZE=1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cm-obs-gaps-cli-'));
    const dbPath = join(dir, 'test.db');
    const settingsPath = join(dir, 'settings.json');
    try {
      writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_PROVIDER: 'openai-compatible', CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE: '1' }));
      const s = new SessionStore(dbPath);
      const sId = s.createSDKSession('sess-cli', 'proj', 'p1', undefined, 'claude-code');
      s.saveUserPrompt('sess-cli', 1, 'p1', sId);
      const expiredMs = Date.now() - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
      s.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES ('tu-cli-1', 'sess-cli', ?, 'proj', 'claude-code', 'Read', '{"f":"x"}', '{"r":"y"}', 1, '2026-12-05T00:00:00Z', ?)`).run(sId, expiredMs);
      s.close();

      expect(await runObserverCommand('gaps', ['--json'], { dbPath: join(dir, 'missing.db'), settingsPath })).toBe(0);
      const mtimeBefore = statSync(dbPath).mtimeMs;
      const chunks: string[] = [];
      const spy = spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => { chunks.push(String(c)); return true; });
      try {
        expect(await runObserverCommand('gaps', [], { dbPath, settingsPath })).toBe(0);
      } finally { spy.mockRestore(); }
      expect(statSync(dbPath).mtimeMs).toBe(mtimeBefore);
      expect(chunks.join('')).toContain('CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
