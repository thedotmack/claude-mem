// Gate P2-4: `project merge` has to patch Chroma, and only the worker can (it
// holds the Chroma writer lock; a second process is refused), so the merge runs
// through a worker route. The merge re-keys memory and syncs to every device, so
// browser pages on other localhost origins may not call it.
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import type { Server } from 'node:http';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { OBSERVER_SESSIONS_PROJECT } from '../../../../src/shared/paths.js';
import * as realChromaMcpManager from '../../../../src/services/sync/ChromaMcpManager.js';

const realChromaMcpManagerSnapshot = { ...realChromaMcpManager };

mock.module('../../../../src/services/sync/ChromaMcpManager.js', () => ({
  ChromaMcpManager: {
    getInstance: () => ({
      callTool: async () => ({})
    })
  }
}));

import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { FormattingService } from '../../../../src/services/worker/FormattingService.js';
import { PaginationHelper } from '../../../../src/services/worker/PaginationHelper.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { TimelineService } from '../../../../src/services/worker/TimelineService.js';
import type { PaginatedResult, UserPrompt } from '../../../../src/services/worker-types.js';

let server: Server | undefined;
let store: SessionStore;
let port = 0;
let dataDirectory: string;
let savedDataDir: string | undefined;
let observationId: number;
const epoch = 1_700_000_000_000;

afterAll(() => {
  mock.module('../../../../src/services/sync/ChromaMcpManager.js', () => realChromaMcpManagerSnapshot);
});

beforeEach(async () => {
  dataDirectory = mkdtempSync(path.join(tmpdir(), 'claude-mem-merge-route-'));
  savedDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  process.env.CLAUDE_MEM_DATA_DIR = dataDirectory;

  store = new SessionStore(path.join(dataDirectory, 'claude-mem.db'));
  const sessionDbId = store.createSDKSession('content-frontend', 'frontend', 'prompt');
  store.ensureMemorySessionIdRegistered(sessionDbId, 'memory-frontend');
  observationId = store.importObservation({
    memory_session_id: 'memory-frontend',
    project: 'frontend',
    text: 'work',
    type: 'discovery',
    title: 'work in frontend',
    subtitle: null,
    facts: null,
    narrative: null,
    concepts: null,
    files_read: null,
    files_modified: null,
    prompt_number: 1,
    discovery_tokens: 0,
    created_at: new Date(epoch).toISOString(),
    created_at_epoch: epoch,
  }).id;

  const dbManager = { getSessionStore: () => store } as ConstructorParameters<typeof PaginationHelper>[0];
  const app = express();
  app.use(express.json());
  new DataRoutes(new PaginationHelper(dbManager), dbManager, {} as any, {} as any, {} as any, Date.now()).setupRoutes(app);
  new SearchRoutes(new SearchManager(new SessionSearch(store.db), store, null,
    new FormattingService(), new TimelineService())).setupRoutes(app);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server!.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('project merge test server did not bind a port'));
        return;
      }
      port = addr.port;
      resolve();
    });
  });
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => {
    if (!server) {
      resolve();
      return;
    }
    server.closeAllConnections();
    server.close(err => (err ? reject(err) : resolve()));
    server = undefined;
  });
  store.close();
  if (savedDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
  else process.env.CLAUDE_MEM_DATA_DIR = savedDataDir;
  rmSync(dataDirectory, { recursive: true, force: true });
});

function postMerge(body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/projects/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

function mergedInto(): string | null {
  const row = store.db.prepare('SELECT merged_into_project FROM observations WHERE id = ?').get(observationId) as { merged_into_project: string | null };
  return row.merged_into_project;
}

describe('POST /api/projects/merge (gate P2-4)', () => {
  it('merges inside the worker and patches Chroma', async () => {
    const response = await postMerge({ from: 'frontend', into: 'work' });
    expect(response.status).toBe(200);
    const result = await response.json() as Record<string, unknown>;
    expect(result).toMatchObject({ from: 'frontend', into: 'work', mergedObservations: 1, chromaUpdates: 1, chromaFailed: 0, dryRun: false });
    expect(mergedInto()).toBe('work');
  });

  it('refuses a browser page on another localhost origin', async () => {
    const response = await postMerge({ from: 'frontend', into: 'work' }, { Origin: 'http://localhost:5173' });
    expect(response.status).toBe(403);
    expect(mergedInto()).toBeNull();
  });

  it('rejects a request that does not name both projects', async () => {
    const response = await postMerge({ from: 'frontend' });
    expect(response.status).toBe(400);
    expect(mergedInto()).toBeNull();
  });

  it('rejects whitespace-only project keys without merging', async () => {
    for (const body of [{ from: ' \t\n', into: 'work' }, { from: 'frontend', into: ' \t\n' }]) {
      const response = await postMerge(body);
      expect(response.status).toBe(400);
    }
    expect(mergedInto()).toBeNull();
  });
});

function savePrompt(content: string, project: string, createdAt: number, platformSource = 'claude'): number {
  const session = store.createSDKSession(content, project, content, undefined, platformSource);
  store.ensureMemorySessionIdRegistered(session, `memory-${content}`);
  return store.saveUserPrompt(content, 1, content, session, undefined, undefined, createdAt);
}

async function promptPage(params: Record<string, string> = {}): Promise<PaginatedResult<UserPrompt>> {
  const response = await fetch(`http://127.0.0.1:${port}/api/prompts?${new URLSearchParams(params)}`);
  expect(response.status).toBe(200);
  return response.json();
}

async function searchPromptIds(project: string, viewer = false): Promise<number[]> {
  const params = new URLSearchParams({ project, format: 'json', type: 'prompts' });
  if (viewer) params.set('viewer', 'true');
  const response = await fetch(`http://127.0.0.1:${port}/api/search?${params}`);
  expect(response.status).toBe(200);
  const { prompts } = await response.json() as { prompts: UserPrompt[] };
  return prompts.map(row => row.id);
}

describe('GET /api/prompts after a project merge', () => {
  it('lists source prompts under the destination in stable pages', async () => {
    const earlier = savePrompt('earlier', 'frontend', epoch - 1);
    const tiedSource = savePrompt('source', 'frontend', epoch);
    const tiedDestination = savePrompt('destination', 'work', epoch);
    savePrompt('outside', 'unrelated', epoch + 1);

    expect((await postMerge({ from: 'frontend', into: 'work' })).status).toBe(200);

    const first = await promptPage({ project: 'WORK', limit: '2' });
    expect(first.items.map(row => [row.id, row.project])).toEqual([
      [tiedDestination, 'work'], [tiedSource, 'frontend'],
    ]);
    expect(first).toMatchObject({ offset: 0, limit: 2, hasMore: true });
    const second = await promptPage({ project: 'work', offset: '2', limit: '2' });
    expect(second.items.map(row => row.id)).toEqual([earlier]);
    expect(second).toMatchObject({ offset: 2, limit: 2, hasMore: false });
    expect((await promptPage({ project: 'work', offset: '3', limit: '2' })).items).toEqual([]);
  });

  it('keeps unfiltered, source, and unrelated project listings scoped as before', async () => {
    const source = savePrompt('source', 'frontend', epoch);
    const destination = savePrompt('destination', 'work', epoch + 1);
    const unrelated = savePrompt('outside', 'unrelated', epoch + 2);
    savePrompt('observer', OBSERVER_SESSIONS_PROJECT, epoch + 3);

    expect((await postMerge({ from: 'frontend', into: 'work' })).status).toBe(200);

    expect((await promptPage()).items.map(row => row.id)).toEqual([unrelated, destination, source]);
    expect((await promptPage({ project: 'frontend' })).items.map(row => row.id)).toEqual([source]);
    expect((await promptPage({ project: 'unrelated' })).items.map(row => row.id)).toEqual([unrelated]);
  });

  it('keeps platform and content session filters on merged prompt pages', async () => {
    savePrompt('claude-source', 'frontend', epoch + 1);
    const codex = savePrompt('codex-source', 'frontend', epoch, 'codex');
    savePrompt('claude-destination', 'work', epoch + 2);

    expect((await postMerge({ from: 'frontend', into: 'work' })).status).toBe(200);

    const page = await promptPage({ project: 'work', platformSource: 'codex', limit: '1' });
    expect(page.items.map(row => row.id)).toEqual([codex]);
    expect(page.hasMore).toBe(false);
    const session = await promptPage({ project: 'work', platformSource: 'codex', contentSessionId: 'codex-source' });
    expect(session.items.map(row => row.id)).toEqual([codex]);
    expect((await promptPage({ project: 'work', platformSource: 'codex', contentSessionId: 'claude-source' })).items).toEqual([]);
  });

  it('matches search without adopting prompts from a partially stamped project', async () => {
    savePrompt('content-frontend-other', 'frontend', epoch + 1);
    const destination = savePrompt('destination', 'work', epoch);
    // Model worktree adoption stamping one observation but leaving a summary under the same source unadopted.
    store.saveUserPrompt('content-frontend', 1, 'adopted session prompt', undefined, undefined, undefined, epoch + 2);
    store.db.run("UPDATE observations SET merged_into_project = 'work' WHERE id = ?", [observationId]);
    store.storeSummary('memory-content-frontend-other', 'frontend', {
      request: 'unadopted work', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, epoch);

    const expected = await searchPromptIds('work');
    expect(expected).toEqual([destination]);
    expect((await promptPage({ project: 'work' })).items.map(row => row.id)).toEqual(expected);
    expect(await searchPromptIds('work', true)).toEqual(expected);
  });

  it('follows chained whole-project merges like search', async () => {
    const source = savePrompt('source', 'frontend', epoch);
    const intermediate = savePrompt('intermediate', 'work', epoch + 1);
    store.storeSummary('memory-intermediate', 'work', {
      request: 'work summary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, epoch);

    expect((await postMerge({ from: 'frontend', into: 'work' })).status).toBe(200);
    expect((await postMerge({ from: 'work', into: 'archive' })).status).toBe(200);

    const expected = await searchPromptIds('archive');
    expect(expected).toEqual([intermediate, source]);
    expect((await promptPage({ project: 'archive' })).items.map(row => row.id)).toEqual(expected);
    expect(await searchPromptIds('archive', true)).toEqual(expected);
  });
});
