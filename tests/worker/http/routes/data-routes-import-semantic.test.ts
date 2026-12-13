import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { VectorIndexer } from '../../../../src/services/vector/VectorIndexer.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';

const NOW = 1_800_000_000_000;
const summary = (platform = 'claude') => ({
  memory_session_id: `exported-${platform}`, project: 'backup-project', merged_into_project: 'main-project',
  request: `Recovered ${platform} request`, investigated: null, learned: 'Recovered conclusion',
  completed: null, next_steps: null, notes: null, prompt_number: 1,
  created_at: new Date(NOW).toISOString(), created_at_epoch: NOW,
});
const prompt = (platform = 'claude') => ({
  content_session_id: 'same-content', platform_source: platform, session_db_id: 9999,
  prompt_number: 1, prompt_text: `Recovered ${platform} prompt`,
  created_at: new Date(NOW).toISOString(), created_at_epoch: NOW,
});
const session = (platform = 'claude') => ({
  content_session_id: 'same-content', platform_source: platform, memory_session_id: `exported-${platform}`,
  project: 'backup-project', user_prompt: 'Backup opening',
  started_at: new Date(NOW).toISOString(), started_at_epoch: NOW,
  completed_at: null, completed_at_epoch: null, status: 'active',
});

describe('HTTP imports enter the semantic index', () => {
  let store: SessionStore, server: Server, baseUrl: string, indexer: VectorIndexer;
  const embedded: string[] = [];

  beforeEach(async () => {
    embedded.length = 0;
    store = new SessionStore(':memory:', {
      onSearchDocumentSaved: () => indexer.noteDocumentsChanged(),
    });
    indexer = new VectorIndexer(store.db, {
      async embedDocuments(texts) {
        expect(store.db.inTransaction).toBe(false);
        embedded.push(...texts);
        return texts.map(() => [new Float32Array([1])]);
      },
    }, 'multilingual-e5-small', { debounceMs: 0 });
    // Imports are indexed as they arrive once a first search has started the index.
    indexer.start();
    const app = express();
    app.use(express.json());
    new DataRoutes({} as any, { getSessionStore: () => store } as any,
      {} as any, {} as any, {} as any, Date.now()).setupRoutes(app);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await indexer.stop();
    store.close();
  });

  async function waitForIndex(count: number) {
    const deadline = performance.now() + 1000;
    while (indexer.progress().indexed !== count && performance.now() < deadline) await Bun.sleep(5);
    expect(indexer.progress().indexed).toBe(count);
  }

  async function importRows(body: unknown) {
    const response = await fetch(`${baseUrl}/api/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    const result = await response.json();

    return result;
  }

  it('indexes restored summaries and prompts using their resolved local session and platform', async () => {
    for (const platform of ['claude', 'cursor']) {
      const id = store.createSDKSession('same-content', `local-${platform}`, 'Local opening', undefined, platform);
      store.ensureMemorySessionIdRegistered(id, `local-${platform}-memory`);
    }
    const payload = {
      sessions: ['claude', 'cursor'].map(session),
      summaries: ['claude', 'cursor'].map(summary),
      prompts: ['claude', 'cursor'].map(prompt),
    };
    const result = await importRows(payload);
    expect(result.stats).toMatchObject({ sessionsSkipped: 2, summariesImported: 2, promptsImported: 2 });
    await waitForIndex(4);
    for (const [index, platform] of ['claude', 'cursor'].entries()) {
      expect(store.getSessionSummariesByIds([index + 1], { platformSource: platform })[0]).toMatchObject({
        memory_session_id: `local-${platform}-memory`, merged_into_project: 'main-project',
      });
      expect(store.getUserPromptsByIds([index + 1], { platformSource: platform })[0]).toMatchObject({
        memory_session_id: `local-${platform}-memory`, prompt_text: `Recovered ${platform} prompt`,
      });
      expect(embedded).toContain(`Recovered ${platform} request\nRecovered conclusion`);
      expect(embedded).toContain(`Recovered ${platform} prompt`);
    }
    expect((await importRows(payload)).stats).toMatchObject({ summariesSkipped: 2, promptsSkipped: 2 });
    expect(indexer.progress()).toMatchObject({ indexed: 4, total: 4 });
  });

  it('indexes canonical persisted scalar text and isolates rejected neighbors', async () => {
    const result = await importRows({
      sessions: [session()],
      summaries: [{ ...summary(), request: 0, learned: false }, { ...summary(), memory_session_id: 'missing-parent' }],
      prompts: [{ ...prompt(), prompt_text: 123 }, { ...prompt(), prompt_number: null }],
    });
    expect(result.stats).toMatchObject({ summariesImported: 1, summariesRejected: 1, promptsImported: 1, promptsRejected: 1 });
    await waitForIndex(2);
    expect(embedded.sort()).toEqual(['0\n0', '123']);
  });
});
