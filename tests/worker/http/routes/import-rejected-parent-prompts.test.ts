import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { REJECTED_PARENT_REASON } from '../../../../src/shared/import-session-rejections.js';

const contentId = 'shared-content-session';
const project = 'import-project';

/**
 * An export whose only session row fails validation (`started_at` is null), so
 * the session is rejected and its children must not be imported. The local
 * store already holds a different session under the same content id, which is
 * exactly the confusion #7157 guards against.
 */
function rejectedParentPayload() {
  return {
    sessions: [{
      content_session_id: contentId, memory_session_id: 'exported-memory',
      project, platform_source: 'claude', started_at: null, started_at_epoch: 1,
    }],
    observations: [{
      memory_session_id: 'exported-memory', project, type: 'discovery',
      title: 'Rejected parent knowledge', subtitle: null, narrative: 'Should not land',
      facts: [], concepts: [], files_read: [], files_modified: [], created_at: '2026-01-01', created_at_epoch: 1,
    }],
    summaries: [{
      memory_session_id: 'exported-memory', project, request: 'Rejected parent summary',
      investigated: '', learned: '', completed: '', next_steps: '', notes: null,
      created_at: '2026-01-01', created_at_epoch: 1,
    }],
    prompts: [{
      content_session_id: contentId, prompt_number: 7, prompt_text: 'Prompt of the rejected session',
      created_at: '2026-01-01', created_at_epoch: 1,
    }],
  };
}

describe('memory import under a rejected parent session', () => {
  let store: SessionStore;
  let server: Server;
  let baseUrl: string;
  const syncObservation = mock(async (..._args: unknown[]) => {});

  beforeEach(async () => {
    store = new SessionStore(':memory:');
    syncObservation.mockClear();
    const app = express();
    app.use(express.json());
    const routes = new DataRoutes(
      {} as any,
      { getSessionStore: () => store, getChromaSync: () => ({ syncObservation }) } as any,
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

  it('rejects the prompts of a rejected session instead of attaching them to an unrelated local session', async () => {
    const localSessionId = store.createSDKSession(contentId, 'unrelated-local-project', 'Local prompt', 'Local title');
    const localPromptId = store.saveUserPrompt(contentId, 1, 'Local prompt', localSessionId);
    const payload = rejectedParentPayload();

    const response = await fetch(`${baseUrl}/api/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { stats: Record<string, number>; rejected: Record<string, Array<{ index: number; reason: string }>> };

    expect(body.stats).toMatchObject({ sessionsImported: 0, sessionsRejected: 1, observationsImported: 0, summariesImported: 0 });
    expect(body.rejected.observations[0].reason).toBe(REJECTED_PARENT_REASON);
    expect(body.rejected.summaries[0].reason).toBe(REJECTED_PARENT_REASON);

    // The unrelated local session must not receive the rejected session's prompt.
    expect(body.stats.promptsImported).toBe(0);
    expect(body.rejected.prompts[0]?.reason).toBe(REJECTED_PARENT_REASON);
    expect(store.db.query('SELECT count(*) AS n FROM user_prompts').get()).toEqual({ n: 1 });
    expect(store.getUserPromptById(localPromptId)?.prompt_text).toBe('Local prompt');
    expect(store.getUserPrompt(contentId, 7, localSessionId)).toBe(null);
  });
});
