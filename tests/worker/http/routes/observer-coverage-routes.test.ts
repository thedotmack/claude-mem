// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, spyOn } from 'bun:test';
import type { Request, Response } from 'express';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import type { ObserverGapsSummary, SessionCoverageReport } from '../../../../src/services/sqlite/observer-coverage.js';
import type { SessionManager } from '../../../../src/services/worker/SessionManager.js';
import { SessionMessageBuffer } from '../../../../src/services/worker/SessionMessageBuffer.js';
import { ObserverCoverageRoutes } from '../../../../src/services/worker/http/routes/ObserverCoverageRoutes.js';
import { runObserverCommand } from '../../../../src/cli/observer-gaps.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../../../src/shared/observer-work-policy.js';
import { createLoopbackRequestMock } from './loopback-request-mock.js';

function mountGapRoutes(store: SessionStore, sessionManager?: SessionManager) {
  const routes: Record<string, Array<(req: Request, res: Response, next: () => void) => unknown>> = {};
  const app = {
    get: (path: string, ...stack: any[]) => { routes[`GET ${path}`] = stack; },
    post: (path: string, ...stack: any[]) => { routes[`POST ${path}`] = stack; },
  };
  new ObserverCoverageRoutes({ getSessionStore: () => store } as never, sessionManager).setupRoutes(app as never);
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
  for (const [platformSource, contentSessionId, expectedGaps, pending] of [
    ['claude', 'other', ['old', 'same', 'bb'], 0],
    ['codex', 'resumed', ['old', 'same', 'bb'], 0],
    ['claude', 'resumed', ['old', 'bb'], 1],
    ['claude-code', 'resumed', ['old', 'bb'], 1],
  ] as const) {
    it(`scopes gaps for claude/resumed when ${platformSource}/${contentSessionId} claims same`, async () => {
      const store = new SessionStore(':memory:');
      try {
        const time = Date.now() - 3_600_000;
        const insert = store.db.prepare(`
          INSERT INTO tool_uses (tool_use_id, content_session_id, project, platform_source, tool_name,
            tool_input, tool_response, created_at, created_at_epoch)
          VALUES (?, 'resumed', 'alpha', 'claude', 'Edit', '{}', 'ok', ?, ?)
        `);
        for (const id of ['old', 'same', 'bb']) insert.run(id, new Date(time).toISOString(), time);

        const buffer = new SessionMessageBuffer();
        const session = { sessionDbId: 1, platformSource, contentSessionId, claimedMessageIds: [] as number[] };
        const call = mountGapRoutes(store, {
          getActiveSessions: () => [session],
          getMessageBuffer: () => buffer,
        } as SessionManager);

        async function check(gaps: readonly string[], pendingCount: number) {
          const detail = await call('GET /api/observer/gaps', { query: { sessionId: 'resumed' } });
          const summary = await call('GET /api/observer/gaps');
          expect(detail.status).toBe(200);
          expect(summary.status).toBe(200);
          const report = detail.body as SessionCoverageReport;
          const totals = summary.body as ObserverGapsSummary;
          expect(totals.totalGapCount).toBe(gaps.length);
          expect(totals.sessions).toMatchObject([{ gapCount: gaps.length, pendingCount }]);
          expect(report.counts).toMatchObject({ unobserved_gap: gaps.length, pending: pendingCount });
          expect(report.gaps.map(gap => gap.toolUseId)).toEqual([...gaps]);
        }

        const messageId = buffer.enqueue(session.sessionDbId, {
          type: 'observation', tool_name: 'Edit', tool_input: {}, tool_response: 'ok', toolUseId: 'same',
        });
        await check(['old', 'same', 'bb'], 0);
        expect(buffer.claimNextMatching(session.sessionDbId, () => true)?._persistentId).toBe(messageId);
        session.claimedMessageIds.push(messageId);
        await check(expectedGaps, pending);
      } finally {
        store.close();
      }
    });
  }

  it('filters session gaps by project and inclusive start time before counting and limiting', async () => {
    const dir = mkdtempSync(join(process.env.CLAUDE_MEM_DATA_DIR!, 'session-gaps-'));
    const dbPath = join(dir, 'claude-mem.db');
    const settingsPath = join(dir, 'settings.json');
    const store = new SessionStore(dbPath);
    try {
      writeFileSync(settingsPath, '{}');
      const now = Date.now();
      const since = String(now - 86_400_000);
      const hour = 3_600_000;
      const same = now - 2 * hour;
      const insert = store.db.prepare(`
        INSERT INTO tool_uses (tool_use_id, content_session_id, project, platform_source, tool_name,
          tool_input, tool_response, prompt_number, created_at, created_at_epoch)
        VALUES (?, 'resumed', ?, 'claude', 'Edit', '{}', 'ok', ?, ?, ?)
      `);
      for (const [id, project, prompt, time] of [
        ['old', 'alpha', 1, now - 168 * hour],
        ['same', 'alpha', 2, same],
        ['bb', 'beta', 3, now - hour],
      ] as const) {
        insert.run(id, project, prompt, new Date(time).toISOString(), time);
      }

      const call = mountGapRoutes(store);
      async function check(args: string[], filters: Record<string, string>, expected: string[]) {
        const http = await call('GET /api/observer/gaps', { query: { sessionId: 'resumed', ...filters } });
        expect(http.status).toBe(200);
        const out: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
        try {
          expect(await runObserverCommand('gaps', ['--json', '--session', 'resumed', ...args], { dbPath, settingsPath })).toBe(0);
        } finally { spy.mockRestore(); }
        const cli: SessionCoverageReport = JSON.parse(out.join(''));
        for (const report of [cli, http.body as SessionCoverageReport]) {
          expect(report.counts.unobserved_gap).toBe(expected.length);
          expect(report.gaps.map(gap => gap.toolUseId)).toEqual(expected);
          expect(report.truncated).toBe(false);
        }
      }

      await check(['--project', 'alpha', '--since-ms', since, '--limit', '1'],
        { project: 'alpha', sinceEpochMs: since, limit: '1' }, ['same']);
      await check(['--project', 'alpha'], { project: 'alpha' }, ['old', 'same']);
      await check(['--since-ms', since], { sinceEpochMs: since }, ['same', 'bb']);
      await check([], {}, ['old', 'same', 'bb']);
      await check(['--since-ms', String(same)], { sinceEpochMs: String(same) }, ['same', 'bb']);
      const range = await call('GET /api/observer/gaps', {
        query: { sessionId: 'resumed', sinceEpochMs: '0', fromPrompt: '2', toPrompt: '2' },
      });
      expect(range.status).toBe(200);
      expect((range.body as SessionCoverageReport).gaps.map(gap => gap.toolUseId)).toEqual(['same']);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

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

  it('CLI refuses exactly the gap queries the route answers 400 for, and otherwise gives the route\'s report', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cm-obs-gaps-parity-'));
    const dbPath = join(dir, 'test.db');
    const settingsPath = join(dir, 'settings.json');
    const store = new SessionStore(dbPath);
    try {
      writeFileSync(settingsPath, '{}');
      const expiredMs = Date.now() - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
      for (const [id, session, project] of [['tu-1', 'sess-1', 'proj'], ['tu-2', 'sess-2', '-repo']]) {
        store.db.prepare(`INSERT INTO tool_uses (tool_use_id, content_session_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES (?, ?, ?, 'claude-code', 'Read', '{}', '{}', 1, '2026-12-05T00:00:00Z', ?)`).run(id, session, project, expiredMs);
      }
      const call = mountGapRoutes(store);
      const flagOf = { platformSource: '--source', project: '--project', sessionId: '--session', sinceEpochMs: '--since-ms', limit: '--limit' } as const;
      const cases: Array<[keyof typeof flagOf, string | string[]]> = [
        ['project', ''], ['project', '-repo'], ['project', 'p'.repeat(512)], ['project', 'p'.repeat(513)],
        ['platformSource', ''], ['platformSource', 'claude-code'], ['platformSource', 's'.repeat(65)],
        ['sessionId', ''], ['sessionId', 'sess-1'], ['sessionId', 'x'.repeat(201)],
        ['limit', '0'], ['limit', '1'], ['limit', '500'], ['limit', '501'], ['limit', '1.5'], ['limit', 'ten'], ['limit', ''], ['limit', '1e2'],
        ['sinceEpochMs', '0'], ['sinceEpochMs', '1.5'], ['sinceEpochMs', '-1'], ['sinceEpochMs', '9007199254740991'], ['sinceEpochMs', '9007199254740992'], ['sinceEpochMs', ''],
        ['limit', ['1', '2']], ['project', ['proj', '-repo']],
      ];
      const mismatches: string[] = [];
      for (const [field, value] of cases) {
        const label = `${field}=${JSON.stringify(value).replace(/(.)\1{15,}/g, (run) => `${run[0]}×${run.length}`)}`;
        const http = await call('GET /api/observer/gaps', { query: { [field]: value } as never });
        const values = Array.isArray(value) ? value : [value];
        const out: string[] = [];
        const spy = spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => { out.push(String(c)); return true; });
        const errSpy = spyOn(process.stderr, 'write').mockImplementation(() => true);
        let code: number;
        try {
          code = await runObserverCommand('gaps', ['--json', ...values.flatMap((v) => [flagOf[field], v])], { dbPath, settingsPath });
        } finally { spy.mockRestore(); errSpy.mockRestore(); }
        const agrees = http.status === 400
          ? code === 1 && out.join('') === ''
          : http.status === 200 && code === 0 && Bun.deepEquals(JSON.parse(out.join('')), http.body);
        if (!agrees) mismatches.push(`${label}: HTTP ${http.status}, CLI exit ${code}`);
      }
      expect(mismatches).toEqual([]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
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
