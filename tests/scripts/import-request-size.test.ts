import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { DataRoutes } from '../../src/services/worker/http/routes/DataRoutes.js';
import { applySyncedObservation } from '../fixtures/worker/synced-observation.js';
import { createMiddleware } from '../../src/services/worker/http/middleware.js';
import { errorHandler } from '../../src/services/server/ErrorHandler.js';
import { WORKER_JSON_BODY_LIMIT_BYTES } from '../../src/shared/worker-http-limits.js';

describe('memory import request sizes', () => {
  let directory: string;
  let store: SessionStore;
  let server: Server;
  let requests: number[];
  let missingWorkerFields: string[];
  let rejectRequest: number | undefined;
  let rebuilds: number;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'cmem-import-size-'));
    store = new SessionStore(':memory:');
    new SessionSearch(store.db);
    requests = [];
    missingWorkerFields = [];
    rejectRequest = undefined;
    rebuilds = 0;
    const rebuild = store.rebuildObservationsFTSIndex.bind(store);
    store.rebuildObservationsFTSIndex = () => { rebuilds++; rebuild(); };
    const app = express();
    app.use((req, res, next) => {
      if (req.path === '/api/import') requests.push(Number(req.headers['content-length']));
      if (req.path === '/api/import' && requests.length === rejectRequest) {
        res.status(503).json({ error: 'fixture worker unavailable' });
        return;
      }
      if (missingWorkerFields.length && req.path === '/api/import') {
        const json = res.json.bind(res);
        res.json = body => {
          for (const field of missingWorkerFields) delete body.sessionIdentities[field];
          return json(body);
        };
      }
      next();
    });
    app.use(createMiddleware());
    app.get('/api/stats', (_req, res) => res.json({}));
    new DataRoutes({} as any, { getSessionStore: () => store } as any,
      {} as any, {} as any, {} as any, Date.now()).setupRoutes(app);
    app.use(errorHandler);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    writeFileSync(join(directory, 'settings.json'), JSON.stringify({
      CLAUDE_MEM_WORKER_PORT: String((server.address() as AddressInfo).port),
    }));
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function exportedMemory(large = true) {
    const source = new SessionStore(':memory:');
    try {
      const memoryIds: string[] = [];
      const promptIds: number[] = [];
      const observationIds: number[] = [];
      const summaryIds: number[] = [];
      for (const platform of ['claude', 'cursor', 'codex']) {
        const session = source.createSDKSession('shared-content', 'import-project', 'Original prompt', undefined, platform);
        const memory = `exported-${platform}`;
        source.ensureMemorySessionIdRegistered(session, memory);
        memoryIds.push(memory);
        promptIds.push(source.saveUserPrompt('shared-content', 1, `Original ${platform} prompt`, session));
        observationIds.push(source.storeObservation(memory, 'import-project', {
          type: 'decision', title: `${platform} Unicode export`, subtitle: null,
          // Each row fits; three rows exceed the worker's actual UTF-8 byte limit.
          narrative: large ? '知识'.repeat(350_000) : 'small observation',
          facts: [], concepts: [], files_read: [], files_modified: [],
        }, 1).id);
        summaryIds.push(source.storeSummary(memory, 'import-project', {
          request: `${platform} request`, investigated: 'Stored history', learned: 'Preserve ownership',
          completed: `${platform} result`, next_steps: 'Import', notes: null,
        }, 1).id);
      }
      return {
        sessions: source.getSdkSessionsBySessionIds(memoryIds),
        summaries: source.getSessionSummariesByIds(summaryIds),
        observations: source.getObservationsByIds(observationIds),
        prompts: source.getUserPromptsByIds(promptIds),
      };
    } finally { source.close(); }
  }

  async function run(payload: unknown) {
    const file = join(directory, 'export.json');
    writeFileSync(file, JSON.stringify(payload));
    const child = Bun.spawn([process.execPath, '--preload', join(import.meta.dir, '../preload.ts'),
      join(import.meta.dir, '../../scripts/import-memories.ts'), file], {
      cwd: directory,
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: directory, CLAUDE_CONFIG_DIR: join(directory, 'config') },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [status, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ]);
    return { status, stdout, stderr };
  }

  it('imports a large Unicode export with existing local session identities and skips its replay', async () => {
    const payload = exportedMemory();
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(WORKER_JSON_BODY_LIMIT_BYTES);
    expect(JSON.stringify(payload).length).toBeLessThan(WORKER_JSON_BODY_LIMIT_BYTES);
    for (const platform of ['claude', 'cursor']) {
      const session = store.createSDKSession('shared-content', 'import-project', 'Keep local prompt', 'Keep title', platform);
      store.ensureMemorySessionIdRegistered(session, `local-${platform}`);
    }
    const result = await run(payload);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Sessions:     1 imported, 2 skipped, 0 rejected');
    for (const label of ['Summaries:', 'Observations:', 'Prompts:']) {
      expect(result.stdout).toMatch(new RegExp(`${label}\\s+3 imported, 0 skipped, 0 rejected`));
    }
    expect(requests.length).toBeGreaterThan(1);
    expect(requests.every(size => size <= WORKER_JSON_BODY_LIMIT_BYTES)).toBe(true);
    const rows = store.db.query(`SELECT o.narrative, s.platform_source, s.memory_session_id FROM observations o
      JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id ORDER BY s.platform_source`).all() as any[];
    expect(rows.map(row => [row.platform_source, row.memory_session_id])).toEqual([
      ['claude', 'local-claude'], ['codex', 'exported-codex'], ['cursor', 'local-cursor'],
    ]);
    expect(rows.every(row => row.narrative === '知识'.repeat(350_000))).toBe(true);
    expect(store.db.query(`SELECT s.platform_source, p.prompt_text FROM user_prompts p
      JOIN sdk_sessions s ON s.id = p.session_db_id ORDER BY s.platform_source`).all()).toEqual([
      { platform_source: 'claude', prompt_text: 'Original claude prompt' },
      { platform_source: 'codex', prompt_text: 'Original codex prompt' },
      { platform_source: 'cursor', prompt_text: 'Original cursor prompt' },
    ]);
    expect(store.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    const replay = await run(payload);
    expect(replay.status, replay.stderr).toBe(0);
    for (const label of ['Sessions:', 'Summaries:', 'Observations:', 'Prompts:']) {
      expect(replay.stdout).toMatch(new RegExp(`${label}\\s+0 imported, 3 skipped, 0 rejected`));
    }
    expect(store.db.query('SELECT count(*) AS n FROM observations').get()).toEqual({ n: 3 });
  }, 30_000);

  it.each([true, false])('keeps a replaced memory replaced (several requests: %s)', async (large) => {
    const payload = exportedMemory(large);
    // A local row first, so the source's ids cannot be right by chance.
    const local = store.createSDKSession('local-content', 'import-project', 'Local prompt');
    store.ensureMemorySessionIdRegistered(local, 'local-memory');
    store.storeObservation('local-memory', 'import-project', { type: 'decision', title: 'Local row', subtitle: null,
      narrative: 'Local', facts: [], concepts: [], files_read: [], files_modified: [] }, 1);
    const [older, newer, alone] = payload.observations as any[];
    older.superseded_by = newer.id;
    alone.superseded_by = 9_999; // its replacement is not in this export
    const result = await run(payload);
    expect(result.status, result.stderr).toBe(0);
    expect(requests.length > 1).toBe(large);
    const replaced = () => store.db.query(`SELECT o.title, r.title AS replacement FROM observations o
      JOIN observations r ON r.id = o.superseded_by`).all() as any[];
    expect(replaced()).toEqual([{ title: older.title, replacement: newer.title }]);
    // A memory someone made current again here stays current when the file is imported again.
    store.db.run('UPDATE observations SET superseded_by = NULL');
    expect((await run(payload)).status).toBe(0);
    expect(replaced()).toEqual([]);
  }, 30_000);

  it('keeps a small export on the existing single-request path', async () => {
    const result = await run(exportedMemory(false));
    expect(result.status, result.stderr).toBe(0);
    expect(requests).toHaveLength(1);
    expect(store.db.query('SELECT count(*) AS n FROM observations').get()).toEqual({ n: 3 });
  });

  it('splits the parent sessions too and preserves a legacy prompt without a platform field', async () => {
    const payload = exportedMemory(false);
    for (const session of payload.sessions) session.user_prompt = '知识'.repeat(350_000);
    const claudeSession = payload.sessions.find(row => row.platform_source === 'claude')!;
    const claudePrompt = payload.prompts.find(row => row.platform_source === 'claude')!;
    claudeSession.content_session_id = 'legacy-content';
    claudePrompt.content_session_id = 'legacy-content';
    delete (claudePrompt as any).platform_source;
    const result = await run(payload);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Sessions:     3 imported, 0 skipped, 0 rejected');
    expect(requests.every(size => size <= WORKER_JSON_BODY_LIMIT_BYTES)).toBe(true);
    expect(store.db.query(`SELECT s.platform_source, p.prompt_text FROM user_prompts p
      JOIN sdk_sessions s ON s.id = p.session_db_id ORDER BY s.platform_source`).all()).toEqual([
      { platform_source: 'claude', prompt_text: 'Original claude prompt' },
      { platform_source: 'codex', prompt_text: 'Original codex prompt' },
      { platform_source: 'cursor', prompt_text: 'Original cursor prompt' },
    ]);
    expect(store.db.query('SELECT count(*) AS n FROM observations').get()).toEqual({ n: 3 });
    expect(store.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  }, 30_000);

  it('withholds children of rejected sessions across requests and preserves original indexes', async () => {
    const payload = exportedMemory();
    const memoryId = payload.observations[1].memory_session_id;
    const local = store.createSDKSession('unrelated', 'import-project', 'Local only');
    store.ensureMemorySessionIdRegistered(local, memoryId);
    const summaryIndex = payload.summaries.findIndex(row => row.memory_session_id === memoryId);
    // This independent validation failure follows a locally withheld row.
    payload.observations.push({ ...payload.observations[2], memory_session_id: '', narrative: 'invalid' });

    const result = await run({ ...payload, prompts: [] });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Sessions:     2 imported, 0 skipped, 1 rejected');
    expect(result.stdout).toContain('Summaries:    2 imported, 0 skipped, 1 rejected');
    expect(result.stdout).toContain('Observations: 2 imported, 0 skipped, 2 rejected');
    expect(result.stdout).toContain(`summaries[${summaryIndex}] rejected:`);
    expect(result.stdout).toContain('observations[1] rejected:');
    expect(result.stdout).toContain('observations[3] rejected:');
    expect(store.getObservationsForSession(memoryId)).toHaveLength(0);
    expect(store.getSummaryForSession(memoryId)).toBeFalsy();
  }, 30_000);

  it.each(['export from before v12', 'Cloud Sync stub', 'invalid parent row'] as const)('restores children of a rejected parent that is the same local session (%s)', async (reason) => {
    const payload = exportedMemory();
    const parent = payload.sessions.find(row => row.platform_source === 'codex') as any;
    const memoryId = parent.memory_session_id;
    if (reason === 'Cloud Sync stub') {
      applySyncedObservation(store, memoryId, 'import-project');
    } else {
      store.ensureMemorySessionIdRegistered(
        store.createSDKSession('shared-content', 'import-project', 'Local prompt', undefined, 'codex'), memoryId);
    }
    if (reason === 'invalid parent row') parent.started_at = null;
    // Without a platform the row reads as a Claude session, so it is the only
    // one in this file that may use the shared content ID as Claude's.
    if (reason === 'export from before v12') {
      delete parent.platform_source;
      payload.sessions = payload.sessions.filter(row => row.platform_source !== 'claude');
      for (const kind of ['observations', 'summaries'] as const) {
        payload[kind] = (payload[kind] as any[]).filter(row => row.memory_session_id !== 'exported-claude') as any;
      }
      payload.observations.push({ ...payload.observations[0], title: 'Second row', narrative: '知识'.repeat(350_001) });
    }

    const result = await run({ ...payload, prompts: [] });
    expect(requests.length).toBeGreaterThan(1);
    expect(result.stdout).toMatch(/Sessions: .* 1 rejected/);
    expect(result.stdout).toMatch(/Summaries: .* 0 rejected/);
    expect(result.stdout).toMatch(/Observations: .* 0 rejected/);
    expect(store.getObservationsForSession(memoryId).map(row => row.title)).toContain('codex Unicode export');
    expect(store.getSummaryForSession(memoryId)?.request).toBe('codex request');
    expect(store.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  }, 30_000);

  it('sends no empty child requests when a later session chunk rejects the only parent', async () => {
    const payload = exportedMemory(false);
    for (const session of payload.sessions) session.user_prompt = '知识'.repeat(350_000);
    const id = payload.sessions[2].memory_session_id!;
    const local = store.createSDKSession('unrelated', 'import-project', 'Local only');
    store.ensureMemorySessionIdRegistered(local, id);
    const result = await run({
      sessions: payload.sessions,
      observations: payload.observations.filter(row => row.memory_session_id === id),
      summaries: payload.summaries.filter(row => row.memory_session_id === id),
      prompts: [],
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('sessions[2] rejected:');
    expect(result.stdout).toContain('Summaries:    0 imported, 0 skipped, 1 rejected');
    expect(result.stdout).toContain('Observations: 0 imported, 0 skipped, 1 rejected');
    expect(requests).toHaveLength(2);
  }, 30_000);

  it('reports a rejected row using its original export index after a request boundary', async () => {
    const payload = exportedMemory();
    payload.observations.push({ ...payload.observations[0], memory_session_id: null } as any);
    const result = await run(payload);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Observations: 3 imported, 0 skipped, 1 rejected');
    expect(result.stdout).toContain('observations[3] rejected:');
    expect(store.db.query('SELECT count(*) AS n FROM observations').get()).toEqual({ n: 3 });
  }, 30_000);

  it('refuses an indivisible oversized row before writing any earlier rows', async () => {
    const payload = exportedMemory(false);
    payload.observations[2].narrative = 'x'.repeat(WORKER_JSON_BODY_LIMIT_BYTES);
    const result = await run(payload);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("observations[2] exceeds the worker's");
    expect(requests).toHaveLength(0);
    expect(store.db.query('SELECT count(*) AS n FROM sdk_sessions').get()).toEqual({ n: 0 });
  });

  it('checks resolved row sizes before importing any children and reports the original row index', async () => {
    const payload = exportedMemory(false);
    const session = store.createSDKSession('shared-content', 'import-project', 'Keep local prompt', undefined, 'claude');
    store.ensureMemorySessionIdRegistered(session, 'destination-memory-'.repeat(256));
    const index = payload.observations.findIndex(row => row.memory_session_id === 'exported-claude');
    const row = payload.observations[index];
    row.narrative = '';
    const overhead = Buffer.byteLength(JSON.stringify({ observations: [row] }));
    row.narrative = 'x'.repeat(WORKER_JSON_BODY_LIMIT_BYTES - overhead - 64);
    expect(Buffer.byteLength(JSON.stringify({ observations: [row] }))).toBeLessThan(WORKER_JSON_BODY_LIMIT_BYTES);
    const result = await run(payload);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`observations[${index}] exceeds the worker's`);
    expect(result.stderr).toContain('after resolving its session');
    // Destination identities are only available after the parent request.
    // Its accepted sessions remain, but no child batch should have started.
    expect(requests).toHaveLength(1);
    expect(store.db.query('SELECT count(*) AS n FROM sdk_sessions').get()).toEqual({ n: 3 });
    for (const table of ['session_summaries', 'observations', 'user_prompts']) {
      expect(store.db.query(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
    expect(result.stdout).not.toContain('Import complete!');
  });

  it('keeps accepted chunks searchable after a later failure without rebuilding all observations', async () => {
    rejectRequest = 4;
    const result = await run(exportedMemory());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('503');
    expect(requests).toHaveLength(4);
    expect(store.db.query("SELECT count(*) AS n FROM observations_fts WHERE observations_fts MATCH 'Unicode'").get())
      .toEqual({ n: 2 });
    expect(store.db.query("SELECT count(*) AS n FROM session_summaries_fts WHERE session_summaries_fts MATCH 'ownership'").get())
      .toEqual({ n: 3 });
    expect(rebuilds).toBe(0);
  }, 30_000);

  it.each([
    ['any identities', ['memorySessionIds', 'contentSessionIds', 'rejectedMemorySessionIds', 'rejectedContentSessionIds']],
    ['the rejected content IDs', ['rejectedContentSessionIds']],
  ])('refuses to import children in another request when the worker does not return %s', async (_case, fields) => {
    missingWorkerFields = fields;
    const result = await run(exportedMemory());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Update the worker');
    expect(requests).toHaveLength(1);
    expect(store.db.query('SELECT count(*) AS n FROM observations').get()).toEqual({ n: 0 });
    expect(result.stdout).not.toContain('Import complete!');
  }, 30_000);

  it('stops on a failed request without retrying it or reporting completion', async () => {
    rejectRequest = 2;
    const result = await run(exportedMemory());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('503');
    expect(requests).toHaveLength(2);
    expect(store.db.query('SELECT count(*) AS n FROM observations').get()).toEqual({ n: 0 });
    expect(result.stdout).not.toContain('Import complete!');
  }, 30_000);

  it('withholds the prompts of a rejected parent across requests', async () => {
    const payload = exportedMemory();
    // The cursor parent is rejected: the local session holding its memory ID is
    // another session under another content ID, so its prompt would resolve to
    // that one. Prompts name a content ID, not a memory ID, so the script has to
    // be told which rejected parents own one.
    const memoryId = payload.sessions.find(row => row.platform_source === 'cursor')!.memory_session_id;
    const local = store.createSDKSession('unrelated', 'import-project', 'Local only');
    store.ensureMemorySessionIdRegistered(local, memoryId);

    const result = await run(payload);
    // Rejected rows (the parent session and its prompt) make the run report them.
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toContain('Prompts:      2 imported, 0 skipped, 1 rejected');
    expect(store.db.query(`SELECT s.platform_source, p.prompt_text FROM user_prompts p
      JOIN sdk_sessions s ON s.id = p.session_db_id ORDER BY s.platform_source`).all()).toEqual([
      { platform_source: 'claude', prompt_text: 'Original claude prompt' },
      { platform_source: 'codex', prompt_text: 'Original codex prompt' },
    ]);
    expect(store.db.query(`SELECT count(*) AS n FROM user_prompts WHERE prompt_text = 'Original cursor prompt'`).get())
      .toEqual({ n: 0 });
  }, 30_000);

  it('keeps a Claude prompt with an empty platform when only the Cursor parent is rejected', async () => {
    const payload = exportedMemory();
    (payload.sessions.find(row => row.platform_source === 'cursor') as any).started_at = null;
    (payload.prompts.find(row => row.prompt_text === 'Original claude prompt') as any).platform_source = '';

    const result = await run(payload);

    expect(result.stdout).toContain('Prompts:      2 imported, 0 skipped, 1 rejected');
    expect(store.db.query(`SELECT s.platform_source FROM user_prompts p JOIN sdk_sessions s ON s.id = p.session_db_id
      WHERE p.prompt_text = 'Original claude prompt'`).all()).toEqual([{ platform_source: 'claude' }]);
  }, 30_000);

  it('lists withheld and worker-rejected prompts in export order when no memory ID was rejected', async () => {
    const payload = exportedMemory();
    const cursor = payload.sessions.find(row => row.platform_source === 'cursor') as any;
    const cursorMemoryId = cursor.memory_session_id;
    Object.assign(cursor, { memory_session_id: null, started_at: null });
    payload.observations = payload.observations.filter(row => row.memory_session_id !== cursorMemoryId);
    payload.observations.push({ ...payload.observations[0], title: 'Third large row' });
    payload.summaries = payload.summaries.filter(row => row.memory_session_id !== cursorMemoryId);
    const promptOf = (platform: string) => payload.prompts.find(row => row.prompt_text === `Original ${platform} prompt`)!;
    payload.prompts = [{ ...promptOf('claude'), prompt_text: null } as any, promptOf('cursor'), promptOf('codex')];

    const result = await run(payload);

    expect(result.stdout).toContain('Prompts:      1 imported, 0 skipped, 2 rejected');
    expect(result.stdout.match(/prompts\[\d\] rejected/g)).toEqual(['prompts[0] rejected', 'prompts[1] rejected']);
  }, 30_000);
});
