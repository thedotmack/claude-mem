import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { createHash } from 'crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import * as realChromaMcpManager from '../../../src/services/sync/ChromaMcpManager.js';

const realChromaMcpManagerSnapshot = { ...realChromaMcpManager };
const previousDataDir = process.env.CLAUDE_MEM_DATA_DIR;
const dataDirs: string[] = [];
const stores: SessionStore[] = [];

function useDataDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dataDirs.push(dir);
  process.env.CLAUDE_MEM_DATA_DIR = dir;
  ChromaSyncState.resetCacheForTests();
}

mock.module('../../../src/services/sync/ChromaMcpManager.js', () => ({
  ChromaMcpManager: {
    getInstance: () => ({
      acceptsMutations: () => true,
      callTool: async () => ({}),
    }),
  },
}));

import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { ChromaSyncState, type ProjectWatermarks } from '../../../src/services/sync/ChromaSyncState.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

afterAll(() => {
  ChromaSyncState.resetCacheForTests();
  if (previousDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
  else process.env.CLAUDE_MEM_DATA_DIR = previousDataDir;
  for (const dir of dataDirs) rmSync(dir, { recursive: true, force: true });
  mock.module('../../../src/services/sync/ChromaMcpManager.js', () => realChromaMcpManagerSnapshot);
});

let nextSessionId = 1;

function obsRow(id: number, project: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    memory_session_id: `mem-${id}`,
    project,
    merged_into_project: null,
    platform_source: 'claude',
    text: null,
    type: 'discovery',
    title: `Observation ${id}`,
    subtitle: null,
    facts: '[]',
    narrative: `Narrative ${id}`,
    concepts: '[]',
    files_read: '[]',
    files_modified: '[]',
    prompt_number: id,
    created_at_epoch: 1_700_000_000_000 + id,
    ...overrides,
  };
}

function sumRow(id: number, project: string) {
  return {
    id,
    memory_session_id: `mem-${id}`,
    project,
    merged_into_project: null,
    platform_source: 'claude',
    request: `Request ${id}`,
    investigated: null,
    learned: null,
    completed: null,
    next_steps: null,
    notes: null,
    prompt_number: id,
    created_at_epoch: 1_700_000_000_000 + id,
  };
}

function makeStore(spec: {
  observations?: ReturnType<typeof obsRow>[];
  summaries?: ReturnType<typeof sumRow>[];
  prompts?: Array<{ id: number; project: string }>;
}) {
  const store = new SessionStore(':memory:');
  stores.push(store);
  const sessions: Array<{
    id: number; content_session_id: string; memory_session_id: string;
    project: string; platform_source: string; started_at: string; started_at_epoch: number;
  }> = [];
  const sessionByMemoryId = new Map<string, number>();
  const register = (project: string, epoch: number, memorySessionId?: string) => {
    const memoryId = memorySessionId ?? `memsess-${nextSessionId}`;
    const existing = sessionByMemoryId.get(memoryId);
    if (existing !== undefined) return existing;
    const id = nextSessionId++;
    sessionByMemoryId.set(memoryId, id);
    sessions.push({
      id,
      content_session_id: `content-${id}`,
      memory_session_id: memoryId,
      project,
      platform_source: 'claude',
      started_at: new Date(epoch).toISOString(),
      started_at_epoch: epoch,
    });
    return id;
  };
  const promptRows = (spec.prompts ?? []).map(prompt => ({
    id: prompt.id,
    content_session_id: `sess-${prompt.id}`,
    prompt_number: prompt.id,
    prompt_text: `Prompt ${prompt.id}`,
    created_at_epoch: 1_700_000_000_000 + prompt.id,
    session_db_id: register(prompt.project, 1_700_000_000_000 + prompt.id),
  }));
  for (const row of spec.observations ?? []) register(row.project, row.created_at_epoch, row.memory_session_id);
  for (const row of spec.summaries ?? []) register(row.project, row.created_at_epoch, row.memory_session_id);

  const insertSession = store.db.prepare(`INSERT INTO sdk_sessions
    (id, content_session_id, memory_session_id, project, platform_source, started_at, started_at_epoch)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  function insertRows(table: string, rows: Record<string, unknown>[]) {
    if (!rows.length) return;
    const columns = Object.keys(rows[0]).filter(column => column !== 'platform_source');
    const insert = store.db.prepare(`INSERT INTO ${table} (${columns.join(', ')})
      VALUES (${columns.map(() => '?').join(', ')})`);
    try {
      for (const row of rows) insert.run(...columns.map(column => row[column]) as any[]);
    } finally {
      insert.finalize();
    }
  }
  try {
    store.db.transaction(() => {
      for (const session of sessions) {
        insertSession.run(session.id, session.content_session_id, session.memory_session_id,
          session.project, session.platform_source, session.started_at, session.started_at_epoch);
      }
      const dated = <T extends { created_at_epoch: number }>(row: T) => ({
        ...row,
        created_at: new Date(row.created_at_epoch).toISOString(),
      });
      insertRows('observations', (spec.observations ?? []).map(dated));
      insertRows('session_summaries', (spec.summaries ?? []).map(dated));
      insertRows('user_prompts', promptRows.map(dated));
    })();
  } finally {
    insertSession.finalize();
  }
  return store;
}

function setState(project: string, marks: Partial<ProjectWatermarks>) {
  ChromaSyncState.replace(project, marks as ProjectWatermarks);
}

function hashStateFileAndPending(project: string): string {
  const path = join(process.env.CLAUDE_MEM_DATA_DIR!, 'chroma-sync-state.json');
  const file = existsSync(path)
    ? createHash('sha256').update(readFileSync(path)).digest('hex')
    : 'absent';
  const pending = (['observations', 'summaries', 'prompts'] as const)
    .map(kind => ChromaSyncState.getPending(project, kind).join(','))
    .join('|');
  return `${file}:${pending}`;
}

describe('ChromaSync.getIndexLag', async () => {
  beforeEach(() => {
    useDataDir('claude-mem-index-lag-');
    nextSessionId = 1;
  });

  it('counts the tail behind the watermark per kind; complete projects absent', async () => {
    const store = makeStore({
      observations: [
        ...[1, 2, 3, 4, 5].map(id => obsRow(id, 'A')),
        ...[6, 7].map(id => obsRow(id, 'B')),
      ],
      summaries: [1, 2].map(id => sumRow(id, 'A')),
      prompts: [1, 2, 3].map(id => ({ id, project: 'A' })),
    });
    setState('A', { observations: 2, summaries: 2, prompts: 0 });
    setState('B', { observations: 7, summaries: 0, prompts: 0 });

    const lag = (await new ChromaSync('A').getIndexLag(store))!;
    expect(lag.totalBehind).toBe(6);
    expect(lag.projects).toEqual([{ project: 'A', behind: 6, kinds: { observations: 3, prompts: 3 } }]);
  });

  it('pending ids at or below the watermark count when they still exist (holes)', async () => {
    const store = makeStore({ observations: [1, 2, 3, 4, 5].map(id => obsRow(id, 'p')) });
    setState('p', { observations: 4, summaries: 0, prompts: 0, pending: { observations: [2] } });

    const lag = (await new ChromaSync('p').getIndexLag(store))!;
    expect(lag.projects[0].kinds.observations).toBe(1 /* queue id 5 */ + 1 /* pending 2 */);
  });

  it('pending ids of deleted rows do not count', async () => {
    const store = makeStore({ observations: [2, 3].map(id => obsRow(id, 'p')) });
    setState('p', { observations: 3, summaries: 0, prompts: 0, pending: { observations: [1] } });

    expect((await new ChromaSync('p').getIndexLag(store))!.totalBehind).toBe(0);
    expect((await new ChromaSync('p').getIndexLag(store))!.projects).toEqual([]);
  });

  it('title-only rows at or below the watermark count once, before and after bootstrap pending', async () => {
    const store = makeStore({
      observations: [
        obsRow(1, 'p'),
        obsRow(2, 'p', { title: 'Only a title', subtitle: null, narrative: '', text: null, facts: '[]' }),
        obsRow(3, 'p'),
        obsRow(4, 'p'),
      ],
    });
    setState('p', { observations: 4, summaries: 0, prompts: 0 });
    const sync = new ChromaSync('p');

    const before = (await sync.getIndexLag(store))!;
    expect(before.projects[0].project).toBe('p');
    expect(before.projects[0].kinds.observations).toBe(1);

    // Bootstrap pose les trous — y compris title-only — en pending sans poser le flag.
    setState('p', { observations: 4, summaries: 0, prompts: 0, pending: { observations: [2] } });
    const after = (await sync.getIndexLag(store))!;
    expect(after.projects[0].kinds.observations).toBe(before.projects[0].kinds.observations);
  });

  it('rebuildPending counts every row of the project from zero despite a high watermark', async () => {
    const store = makeStore({ observations: [1, 2, 3].map(id => obsRow(id, 'p')) });
    setState('p', { observations: 11, summaries: 0, prompts: 0, rebuildPending: true });

    const lag = (await new ChromaSync('p').getIndexLag(store))!;
    expect(lag.projects[0]).toEqual({ project: 'p', behind: 3, kinds: { observations: 3 } });
  });

  it('project absent from state counts from watermark zero (once bootstrapped state exists)', async () => {
    const store = makeStore({
      observations: [
        ...[1, 2, 3, 4, 5].map(id => obsRow(id, 'A')),
        ...[6, 7, 8, 9].map(id => obsRow(id, 'B')),
      ],
    });
    setState('A', { observations: 5, summaries: 0, prompts: 0 });

    const lag = (await new ChromaSync('A').getIndexLag(store))!;
    expect(lag.projects).toContainEqual({ project: 'B', behind: 4, kinds: { observations: 4 } });
    expect(lag.totalBehind).toBe(4);
  });

  it('returns null before any state exists instead of counting the whole database', async () => {
    const store = makeStore({ observations: [1, 2, 3].map(id => obsRow(id, 'p')) });

    expect(await new ChromaSync('p').getIndexLag(store)).toBeNull();
  });

  it('list is capped at the largest lags with an overflow count', async () => {
    const observations: ReturnType<typeof obsRow>[] = [];
    let id = 1;
    for (let i = 0; i < 12; i++) {
      const project = `p${String(i).padStart(2, '0')}`;
      for (let n = 0; n < i + 1; n++) observations.push(obsRow(id++, project));
    }
    const store = makeStore({ observations });
    setState('seed', { observations: 0, summaries: 0, prompts: 0 });

    const lag = (await new ChromaSync('p00').getIndexLag(store))!;
    expect(lag.totalBehind).toBe(78);
    expect(lag.projectCount).toBe(12);
    expect(lag.truncatedProjectCount).toBe(2);
    expect(lag.projects).toHaveLength(10);
    expect(lag.projects[0]).toEqual({ project: 'p11', behind: 12, kinds: { observations: 12 } });
    expect(lag.projects[9].behind).toBe(3);
    expect(lag.projects.map(project => project.project)).not.toContain('p00');
    expect(lag.projects.map(project => project.project)).not.toContain('p01');
  });

  it('read-only: state file and pending are identical before and after', async () => {
    const store = makeStore({ observations: [1, 2, 3, 4, 5].map(id => obsRow(id, 'p')) });
    setState('p', { observations: 4, summaries: 0, prompts: 0, pending: { observations: [2] } });
    ChromaSyncState.flush();

    const before = hashStateFileAndPending('p');
    await new ChromaSync('p').getIndexLag(store);
    expect(hashStateFileAndPending('p')).toBe(before);
  });

  it('summaries pending ids at or below the watermark count only when they still exist', async () => {
    const store = makeStore({ summaries: [2].map(id => sumRow(id, 'p')) });
    setState('p', { observations: 0, summaries: 3, prompts: 0, pending: { summaries: [1, 2] } });

    const lag = (await new ChromaSync('p').getIndexLag(store))!;
    expect(lag.projects).toEqual([{ project: 'p', behind: 1, kinds: { summaries: 1 } }]);
  });

  it('prompts pending ids at or below the watermark count only when they still exist', async () => {
    const store = makeStore({ prompts: [{ id: 2, project: 'p' }] });
    setState('p', { observations: 0, summaries: 0, prompts: 3, pending: { prompts: [1, 2] } });

    const lag = (await new ChromaSync('p').getIndexLag(store))!;
    expect(lag.projects).toEqual([{ project: 'p', behind: 1, kinds: { prompts: 1 } }]);
  });

  it('returns null while the one-time bootstrap is still running', async () => {
    const store = makeStore({ observations: [obsRow(1, 'boot-a'), obsRow(2, 'boot-b')] });
    const sync = new ChromaSync('boot-a');
    let lagDuringBootstrap: ReturnType<ChromaSync['getIndexLag']> | undefined;
    let firstBootstrap = true;
    const bootstrapSpy = spyOn(ChromaSync.prototype as any, 'bootstrapWatermarksFromChroma')
      .mockImplementation(async (project: string) => {
        if (!firstBootstrap) return;
        firstBootstrap = false;
        // The first project has just persisted its watermarks, so state exists
        // while the remaining projects are still being bootstrapped.
        setState(project, { observations: 1, summaries: 0, prompts: 0 });
        lagDuringBootstrap = await sync.getIndexLag(store);
      });
    const ensureSpy = spyOn(ChromaSync.prototype, 'ensureBackfilled')
      .mockImplementation(async () => 'completed');
    try {
      expect(await ChromaSync.backfillAllProjects(store)).toBe(true);
    } finally {
      bootstrapSpy.mockRestore();
      ensureSpy.mockRestore();
    }
    expect(lagDuringBootstrap).toBeNull();
  });

  it('aborts the title-only scan at the deadline instead of reading every candidate', async () => {
    const store = makeStore({
      observations: Array.from({ length: 2000 }, (_, index) => obsRow(index + 1, 'p', {
        title: `Title ${index + 1}`, subtitle: null, narrative: '', text: null, facts: '[]',
      })),
    });
    setState('p', { observations: 2000, summaries: 0, prompts: 0 });
    let nowCalls = 0;
    const nowSpy = spyOn(Date, 'now').mockImplementation(() => {
      nowCalls += 1;
      return nowCalls <= 3 ? 1000 + nowCalls : 5000;
    });
    try {
      const pending = new ChromaSync('p').getIndexLag(store);
      expect(pending).toBeInstanceOf(Promise);
      expect(await pending).toBeNull();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('prompts lag count uses indexes (EXPLAIN QUERY PLAN has no scan)', async () => {
    const store = makeStore({
      prompts: [
        ...Array.from({ length: 30 }, (_, index) => ({ id: index + 1, project: 'A' })),
        ...Array.from({ length: 30 }, (_, index) => ({ id: index + 31, project: 'B' })),
      ],
    });
    setState('A', { observations: 0, summaries: 0, prompts: 0 });
    setState('B', { observations: 0, summaries: 0, prompts: 60 });

    const prepared: string[] = [];
    const prepare = store.db.prepare.bind(store.db);
    const prepareSpy = spyOn(store.db, 'prepare').mockImplementation(((sql: string) => {
      prepared.push(sql);
      return prepare(sql);
    }) as typeof store.db.prepare);

    try {
      await new ChromaSync('A').getIndexLag(store);
    } finally {
      prepareSpy.mockRestore();
    }

    const countSql = prepared.find(sql => sql.includes('user_prompts') && /COUNT/i.test(sql));
    expect(countSql).toBeDefined();
    const plan = (store.db.prepare(`EXPLAIN QUERY PLAN ${countSql}`).all() as { detail: string }[])
      .map(row => row.detail);
    expect(plan.filter(detail => /^SCAN (user_prompts|sdk_sessions|s|up)\b/.test(detail)))
      .toEqual([]);
  });
});
