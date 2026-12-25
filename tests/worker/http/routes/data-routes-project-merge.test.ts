import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import type { Server } from 'node:http';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { OBSERVER_SESSIONS_PROJECT } from '../../../../src/shared/paths.js';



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
  it('merges inside the worker', async () => {
    const response = await postMerge({ from: 'frontend', into: 'work' });
    expect(response.status).toBe(200);
    const result = await response.json() as Record<string, unknown>;
    expect(result).toMatchObject({ from: 'frontend', into: 'work', mergedObservations: 1, dryRun: false });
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

describe('GET /api/observations and /api/summaries after a project merge', () => {
  function saveWork(content: string, project: string, createdAt: number): void {
    const session = store.createSDKSession(content, project, content);
    const memory = store.ensureMemorySessionIdRegistered(session, `memory-${content}`);
    store.storeObservation(memory, project, {
      type: 'discovery', title: content, subtitle: null, facts: [], narrative: null, concepts: [], files_read: [], files_modified: [],
    }, 1, 0, createdAt);
    store.storeSummary(memory, project, {
      request: content, investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, createdAt);
  }

  async function feed(params: Record<string, string>): Promise<{ observations: string[]; summaries: string[] }> {
    const read = async (kind: string) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/${kind}?${new URLSearchParams(params)}`);
      expect(response.status).toBe(200);
      return (await response.json() as PaginatedResult<Record<string, unknown>>).items;
    };
    return {
      observations: (await read('observations')).map(row => String(row.title)),
      summaries: (await read('summaries')).map(row => String(row.request)),
    };
  }

  async function search(project: string): Promise<{ observations: string[]; summaries: string[] }> {
    const response = await fetch(`http://127.0.0.1:${port}/api/search?${new URLSearchParams({ project, format: 'json' })}`);
    expect(response.status).toBe(200);
    const found = await response.json() as { observations: Array<{ title: string }>; sessions: Array<{ request: string }> };
    return { observations: found.observations.map(row => row.title), summaries: found.sessions.map(row => row.request) };
  }

  it('follows chained whole-project merges like search', async () => {
    saveWork('from worktree', 'repo/feature', epoch + 1);
    saveWork('from repo', 'repo', epoch + 2);
    saveWork('from environment', 'acme', epoch + 3);
    saveWork('outside', 'unrelated', epoch + 4);
    expect((await postMerge({ from: 'repo/feature', into: 'repo' })).status).toBe(200);
    expect((await postMerge({ from: 'repo', into: 'acme' })).status).toBe(200);

    const titles = ['from environment', 'from repo', 'from worktree'];
    expect(await search('acme')).toEqual({ observations: titles, summaries: titles });
    expect(await feed({ project: 'acme' })).toEqual({ observations: titles, summaries: titles });
    expect(await feed({ project: 'ACME', offset: '2', limit: '2' })).toEqual({
      observations: ['from worktree'], summaries: ['from worktree'],
    });
  });

  it('shows only the picked rows of a partly merged project', async () => {
    saveWork('picked', 'big', epoch + 1);
    saveWork('not picked', 'big', epoch + 2);
    saveWork('below big', 'big/part', epoch + 3);
    expect((await postMerge({ from: 'big/part', into: 'big' })).status).toBe(200);
    store.db.run("UPDATE observations SET merged_into_project = 'acme' WHERE title = 'picked'");
    store.db.run("UPDATE session_summaries SET merged_into_project = 'acme' WHERE request = 'picked'");

    expect(await feed({ project: 'acme' })).toEqual({ observations: ['picked'], summaries: ['picked'] });
    const big = ['below big', 'not picked', 'picked'];
    expect(await feed({ project: 'big' })).toEqual({ observations: big, summaries: big });
    expect(await feed({ project: 'big/part' })).toEqual({ observations: ['below big'], summaries: ['below big'] });
  });
});

describe('GET /api/projects?foldMerged=true after a project merge', () => {
  async function catalog(query = '?foldMerged=true'): Promise<{ projects: string[]; projectsBySource: Record<string, string[]> }> {
    const response = await fetch(`http://127.0.0.1:${port}/api/projects${query}`);
    expect(response.status).toBe(200);
    return response.json();
  }

  function openSession(content: string, project: string, startedAt: number, platformSource = 'claude'): void {
    const session = store.createSDKSession(content, project, content, undefined, platformSource);
    store.ensureMemorySessionIdRegistered(session, `memory-${content}`);
    store.db.run('UPDATE sdk_sessions SET started_at_epoch = ? WHERE id = ?', [startedAt, session]);
  }

  it('lists a merged worktree once, under its repository', async () => {
    openSession('repo', 'work', epoch - 1, 'codex');
    openSession('outside', 'unrelated', epoch - 2);

    expect((await catalog()).projects).toEqual(['frontend', 'work', 'unrelated']);
    expect((await postMerge({ from: 'frontend', into: 'work' })).status).toBe(200);

    expect(await catalog()).toMatchObject({
      projects: ['work', 'unrelated'],
      projectsBySource: { claude: ['work', 'unrelated'], codex: ['work'] },
    });
    // Readers that need every stored key (exclusions, sharing, the context cache) still get them.
    expect((await catalog('')).projects).toEqual(['frontend', 'work', 'unrelated']);
  });

  it('lists a target that has no session of its own', async () => {
    expect((await postMerge({ from: 'frontend', into: 'work' })).status).toBe(200);
    expect((await catalog()).projects).toEqual(['work']);
  });

  it('folds the list of one platform too, even when the target has no session there', async () => {
    openSession('repo', 'work', epoch - 1, 'codex');
    openSession('outside', 'archive', epoch - 2);
    expect((await postMerge({ from: 'frontend', into: 'work' })).status).toBe(200);

    expect(await catalog('?platformSource=claude&foldMerged=true')).toEqual({
      projects: ['archive', 'work'], sources: ['claude'], projectsBySource: { claude: ['archive', 'work'] },
    });
    expect((await catalog('?platformSource=codex&foldMerged=true')).projects).toEqual(['work']);
    expect((await catalog('?platformSource=claude')).projects).toEqual(['archive', 'frontend']);
  });

  it('names the target once when the merge spelled it differently', async () => {
    openSession('repo', 'work', epoch - 1);
    expect((await postMerge({ from: 'frontend', into: 'Work' })).status).toBe(200);
    expect((await catalog()).projects).toEqual(['work']);
  });

  it('follows chained merges to the last target', async () => {
    openSession('repo', 'work', epoch - 1);
    store.storeSummary('memory-repo', 'work', {
      request: 'work summary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, epoch);
    expect((await postMerge({ from: 'frontend', into: 'work' })).status).toBe(200);
    expect((await postMerge({ from: 'work', into: 'archive' })).status).toBe(200);
    expect((await catalog()).projects).toEqual(['archive']);
  });

  it('keeps a partly merged project in the list, since its other rows are only there', async () => {
    openSession('repo', 'work', epoch - 1);
    expect((await postMerge({ from: 'frontend', into: 'work' })).status).toBe(200);
    store.storeSummary('memory-frontend', 'frontend', {
      request: 'work after the merge', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, epoch);
    expect((await catalog()).projects).toEqual(['frontend', 'work']);
  });

  it('keeps both of two projects merged into each other', async () => {
    openSession('repo', 'work', epoch - 1);
    store.storeSummary('memory-repo', 'work', {
      request: 'work summary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, epoch);
    expect((await postMerge({ from: 'frontend', into: 'work' })).status).toBe(200);
    expect((await postMerge({ from: 'work', into: 'frontend' })).status).toBe(200);
    expect((await catalog()).projects).toEqual(['frontend', 'work']);
  });
});
