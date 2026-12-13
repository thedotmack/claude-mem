import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { REJECTED_PARENT_REASON } from '../../../../src/shared/import-session-rejections.js';

const contentId = 'exported-content-session';
const memoryId = 'exported-memory';
const project = 'import-project';

type ExportedSession = { memory_session_id?: string | null; platform_source?: string; started_at?: string | null };
type LocalSession = { content?: string; platform?: string; memoryId?: string };

// `started_at: null` fails validation, so it rejects the parent whatever is local.
const invalid: ExportedSession = { started_at: null };

/** An export of one session with one prompt; `promptPlatform` undefined means the prompt names none. */
function exportOf(session: ExportedSession, promptPlatform?: string) {
  return {
    sessions: [{
      content_session_id: contentId, memory_session_id: memoryId, project, platform_source: 'claude',
      user_prompt: 'Exported prompt', started_at: '2026-01-01', started_at_epoch: 1, status: 'completed', ...session,
    }],
    prompts: [{
      content_session_id: contentId, prompt_number: 7, prompt_text: 'Exported prompt', platform_source: promptPlatform,
      created_at: '2026-01-01', created_at_epoch: 1,
    }],
  };
}

describe('memory import under a rejected parent session', () => {
  let store: SessionStore;
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    store = new SessionStore(':memory:');
    const app = express();
    app.use(express.json());
    const routes = new DataRoutes(
      {} as any,
      { getSessionStore: () => store, getChromaSync: () => null } as any,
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

  async function importMemory(payload: ReturnType<typeof exportOf>) {
    const response = await fetch(`${baseUrl}/api/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    expect(response.status).toBe(200);
    return await response.json() as { stats: Record<string, number>; rejected: Record<string, Array<{ index: number; reason: string }>> };
  }

  function createLocal({ content = contentId, platform = 'claude', memoryId: localMemoryId }: LocalSession): number {
    const id = store.createSDKSession(content, project, 'Local prompt', undefined, platform);
    if (localMemoryId) store.ensureMemorySessionIdRegistered(id, localMemoryId);
    return id;
  }

  // A session is its platform plus its content ID. When that session is here,
  // its prompts belong to it even though the parent row could not be imported.
  it.each<[string, ReturnType<typeof exportOf>, LocalSession[]]>([
    ['invalid parent row', exportOf(invalid, 'claude'), [{}]],
    ['invalid parent row, prompt without a platform', exportOf(invalid), [{}]],
    ['invalid parent row without a memory ID', exportOf({ ...invalid, memory_session_id: null }, 'claude'), [{}]],
    ['another session owns the exported memory ID', exportOf({}, 'claude'), [{}, { content: 'unrelated', memoryId }]],
    ['parent without a platform, as before v12', exportOf({ ...invalid, platform_source: undefined }), [{ platform: 'codex' }]],
  ])('restores a prompt to the same local session (%s)', async (_case, payload, locals) => {
    const [sessionId] = locals.map(createLocal);

    const body = await importMemory(payload);

    expect(body.stats).toMatchObject({ sessionsRejected: 1, promptsImported: 1, promptsRejected: 0 });
    expect(store.db.query('SELECT session_db_id, prompt_text FROM user_prompts').all())
      .toEqual([{ session_db_id: sessionId, prompt_text: 'Exported prompt' }]);
  });

  // Otherwise the prompt would be saved without a session, or attached to
  // another platform's session that has the same content ID.
  it.each<[string, ReturnType<typeof exportOf>, LocalSession[]]>([
    ['another session owns the exported memory ID', exportOf({}, 'claude'), [{ content: 'unrelated', memoryId }]],
    ['invalid parent row', exportOf(invalid, 'claude'), []],
    ['invalid parent row without a memory ID', exportOf({ ...invalid, memory_session_id: null }, 'claude'), []],
    ['another platform has the content ID', exportOf({ ...invalid, platform_source: 'cursor' }, 'cursor'), [{}]],
    ['another platform has the content ID, prompt without a platform', exportOf({ ...invalid, platform_source: 'cursor' }), [{}]],
  ])('rejects a prompt whose parent is not here (%s)', async (_case, payload, locals) => {
    locals.forEach(createLocal);

    const body = await importMemory(payload);

    expect(body.stats).toMatchObject({ sessionsRejected: 1, promptsImported: 0, promptsRejected: 1 });
    expect(body.rejected.prompts).toEqual([{ index: 0, reason: REJECTED_PARENT_REASON }]);
    expect(store.db.query('SELECT count(*) AS n FROM user_prompts').get()).toEqual({ n: 0 });
  });
});
