import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { applySyncedObservation } from '../../../fixtures/worker/synced-observation.js';

const contentId = 'shared-content-session';
const project = 'import-project';

function exportedMemory(platform = 'claude') {
  const source = new SessionStore(':memory:');
  try {
    const memoryId = `exported-${platform}-memory`;
    const sessionId = source.createSDKSession(contentId, project, 'Exported prompt', 'Backup title', platform);
    source.ensureMemorySessionIdRegistered(sessionId, memoryId);
    const observationId = source.storeObservation(memoryId, project, {
      type: 'discovery', title: `Recovered ${platform} knowledge`, subtitle: null,
      narrative: 'Historical retry policy', facts: ['Use exponential backoff'],
      concepts: [], files_read: [], files_modified: [],
    }, 2).id;
    const summaryId = source.storeSummary(memoryId, project, {
      request: `Recovered ${platform} summary`, investigated: 'Retries', learned: 'Backoff',
      completed: 'Retry policy', next_steps: 'Add monitoring', notes: null,
    }, 2).id;
    const promptId = source.saveUserPrompt(contentId, 2, 'Exported retry prompt', sessionId);
    return {
      sessions: source.getSdkSessionsBySessionIds([memoryId]),
      observations: source.getObservationsByIds([observationId]),
      summaries: source.getSessionSummariesByIds([summaryId]),
      prompts: source.getUserPromptsByIds([promptId]),
    };
  } finally {
    source.close();
  }
}

describe('memory import into an existing content session', () => {
  let store: SessionStore;
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    store = new SessionStore(':memory:');
    const app = express();
    app.use(express.json());
    const routes = new DataRoutes(
      {} as any,
      { getSessionStore: () => store } as any,
      {} as any, {} as any, {} as any, Date.now(),
    );
    routes.setupRoutes(app);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
  });

  async function importMemory(payload: ReturnType<typeof exportedMemory>) {
    const response = await fetch(`${baseUrl}/api/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    expect(response.status).toBe(200);
    return response.json();
  }

  it.each([null, 'local-memory', 'exported-claude-memory'])('restores searchable memories without replacing local state (memory id=%s)', async (localMemoryId) => {
    const payload = exportedMemory();
    const sessionId = store.createSDKSession(contentId, project, 'Local prompt', 'Local title');
    const localPromptId = store.saveUserPrompt(contentId, 1, 'Local prompt', sessionId);
    if (localMemoryId) store.ensureMemorySessionIdRegistered(sessionId, localMemoryId);
    const localObservationId = localMemoryId ? store.storeObservation(localMemoryId, project, {
      type: 'decision', title: 'Existing local knowledge', subtitle: null,
      narrative: 'Keep this memory', facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1).id : undefined;
    const localObservation = localObservationId ? store.getObservationById(localObservationId) : undefined;
    const memoryId = localMemoryId ?? payload.sessions[0].memory_session_id;
    const before = store.getSessionById(sessionId)!;
    const restored = await importMemory(payload);

    expect(restored.stats).toMatchObject({
      sessionsImported: 0, sessionsSkipped: 1, sessionsRejected: 0,
      observationsImported: 1, observationsRejected: 0,
      summariesImported: 1, summariesRejected: 0, promptsImported: 1, promptsRejected: 0,
    });
    expect(store.getSessionById(sessionId)).toEqual({ ...before, memory_session_id: memoryId });
    expect(store.getUserPromptById(localPromptId)?.prompt_text).toBe('Local prompt');
    expect(store.getObservationsForSession(memoryId!)).toHaveLength(localObservation ? 2 : 1);
    if (localObservationId) expect(store.getObservationById(localObservationId)).toEqual(localObservation);
    expect(store.getSummaryForSession(memoryId!)?.learned).toBe('Backoff');
    expect(store.getUserPrompt(contentId, 2, sessionId)).toBe('Exported retry prompt');
    expect(store.db.query('SELECT count(*) AS n FROM sdk_sessions').get()).toEqual({ n: 1 });
    expect(store.db.query('PRAGMA foreign_key_check').all()).toEqual([]);

    const search = new SessionSearch(store.db);
    expect(search.searchObservations('Recovered', { project }).map(row => row.memory_session_id)).toEqual([memoryId]);
    expect(search.searchSessions('Recovered', { project }).map(row => row.memory_session_id)).toEqual([memoryId]);

    const replayed = await importMemory(payload);
    expect(replayed.stats).toMatchObject({
      sessionsSkipped: 1, observationsImported: 0, observationsSkipped: 1,
      summariesImported: 0, summariesSkipped: 1, promptsImported: 0, promptsSkipped: 1,
      observationsRejected: 0, summariesRejected: 0, promptsRejected: 0,
    });
  });

  it('keeps overlapping Claude and Cursor content ids in their own existing sessions', async () => {
    const claude = exportedMemory('claude');
    const cursor = exportedMemory('cursor');
    const payload = {
      sessions: [...claude.sessions, ...cursor.sessions],
      observations: [...claude.observations, ...cursor.observations],
      summaries: [...claude.summaries, ...cursor.summaries],
      prompts: [...claude.prompts, ...cursor.prompts],
    };
    for (const platform of ['claude', 'cursor']) {
      const sessionId = store.createSDKSession(contentId, project, 'Local prompt', undefined, platform);
      store.ensureMemorySessionIdRegistered(sessionId, `local-${platform}-memory`);
    }
    const restored = await importMemory(payload);
    expect(restored.stats).toMatchObject({
      sessionsSkipped: 2, observationsImported: 2, observationsRejected: 0,
      summariesImported: 2, summariesRejected: 0, promptsImported: 2, promptsRejected: 0,
    });
    for (const platform of ['claude', 'cursor']) {
      const memoryId = `local-${platform}-memory`;
      expect(store.getObservationsForSession(memoryId, platform).map(row => row.title)).toEqual([`Recovered ${platform} knowledge`]);
      expect(store.getSummaryForSession(memoryId, platform)?.request).toBe(`Recovered ${platform} summary`);
    }
    expect(store.db.query(`
      SELECT s.platform_source, up.prompt_number FROM user_prompts up
      JOIN sdk_sessions s ON s.id = up.session_db_id ORDER BY s.platform_source
    `).all()).toEqual([
      { platform_source: 'claude', prompt_number: 2 },
      { platform_source: 'cursor', prompt_number: 2 },
    ]);
    expect(store.db.query('SELECT count(*) AS n FROM sdk_sessions').get()).toEqual({ n: 2 });
    expect(store.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('finds an imported merged observation under its merge target', async () => {
    const payload = exportedMemory();
    payload.observations[0].merged_into_project = 'app';
    const restored = await importMemory(payload);
    expect(restored.stats).toMatchObject({ observationsImported: 1, observationsRejected: 0 });
    expect(new SessionSearch(store.db).searchObservations('Recovered', { project: 'app' })).toHaveLength(1);
  });

  it.each(['collision', 'invalid'] as const)('rejects children of a rejected session (%s)', async (failure) => {
    const payload = exportedMemory();
    const memoryId = payload.sessions[0].memory_session_id!;
    const local = store.createSDKSession('unrelated', project, 'Keep this session');
    store.ensureMemorySessionIdRegistered(local, memoryId);
    if (failure === 'invalid') payload.sessions[0].content_session_id = '';

    const result = await importMemory({ ...payload, prompts: [] });
    expect(result.stats).toMatchObject({
      sessionsRejected: 1, observationsRejected: 1, summariesRejected: 1,
      observationsImported: 0, summariesImported: 0,
    });
    for (const kind of ['observations', 'summaries']) {
      expect(result.rejected[kind][0].index).toBe(0);
      expect(result.rejected[kind][0].reason).toContain('parent session');
    }
    expect(store.getObservationsForSession(memoryId)).toHaveLength(0);
    expect(store.getSummaryForSession(memoryId)).toBeFalsy();
  });

  // A rejected parent row says nothing about its children when the local owner
  // of the memory ID is that same session.
  it.each(['export from before v12', 'Cloud Sync stub', 'invalid parent row'] as const)('restores children of a rejected parent that is the same local session (%s)', async (reason) => {
    const platform = reason === 'export from before v12' ? 'codex' : 'claude';
    const payload = exportedMemory(platform);
    const memoryId = payload.sessions[0].memory_session_id!;
    if (reason === 'Cloud Sync stub') {
      applySyncedObservation(store, memoryId, project);
    } else {
      store.ensureMemorySessionIdRegistered(
        store.createSDKSession(contentId, project, 'Local prompt', undefined, platform), memoryId);
    }
    if (reason === 'export from before v12') delete (payload.sessions[0] as any).platform_source;
    if (reason === 'invalid parent row') (payload.sessions[0] as any).started_at = null;
    const localSessions = store.db.query('SELECT * FROM sdk_sessions').all();

    const result = await importMemory({ ...payload, prompts: [] });
    expect(result.stats).toMatchObject({
      sessionsRejected: 1, observationsImported: 1, observationsRejected: 0, summariesImported: 1, summariesRejected: 0,
    });
    expect(result.sessionIdentities.rejectedMemorySessionIds).toEqual([]);
    expect(store.getObservationsForSession(memoryId).map(row => row.title)).toContain(`Recovered ${platform} knowledge`);
    expect(store.db.query('SELECT * FROM sdk_sessions').all()).toEqual(localSessions);
    expect(store.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('accepts child-only imports for a known local session', async () => {
    const payload = exportedMemory();
    const local = store.createSDKSession(contentId, project, 'Existing session');
    store.ensureMemorySessionIdRegistered(local, payload.sessions[0].memory_session_id!);
    const result = await importMemory({ ...payload, sessions: [] });
    expect(result.stats).toMatchObject({ summariesImported: 1, observationsImported: 1, promptsImported: 1 });
  });

  it('does not count a matching prompt on another platform as a replay when the parent is missing', async () => {
    const [prompt] = exportedMemory('cursor').prompts;
    const local = store.createSDKSession(contentId, project, 'Local prompt', undefined, 'claude');
    store.saveUserPrompt(contentId, prompt.prompt_number, prompt.prompt_text, local, undefined, undefined, prompt.created_at_epoch);

    const result = await importMemory({ sessions: [], observations: [], summaries: [], prompts: [prompt] });
    expect(result.stats).toMatchObject({ promptsImported: 0, promptsSkipped: 0, promptsRejected: 1 });
    expect(result.rejected.prompts[0]).toMatchObject({ index: 0 });
  });

  it('still rejects memories whose exported parent session is missing', async () => {
    const payload = exportedMemory();
    const restored = await importMemory({ ...payload, sessions: [] });
    expect(restored.stats).toMatchObject({
      observationsImported: 0, observationsRejected: 1, summariesImported: 0, summariesRejected: 1,
      promptsImported: 0, promptsRejected: 1,
    });
    expect(restored.rejected.observations[0].reason).toContain('FOREIGN KEY constraint failed');
    expect(restored.rejected.summaries[0].reason).toContain('FOREIGN KEY constraint failed');
    expect(restored.rejected.prompts[0].reason).toContain('matching session');
    expect(store.db.query('SELECT count(*) AS n FROM user_prompts').get()).toEqual({ n: 0 });
    expect(store.db.query('SELECT count(*) AS n FROM sdk_sessions').get()).toEqual({ n: 0 });
  });
});
