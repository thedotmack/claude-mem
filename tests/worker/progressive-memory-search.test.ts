import { fixedVectorSearch, rankedHits } from '../helpers/vector-search.js';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import express from 'express';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { ProgressiveMemorySearch } from '../../src/services/worker/ProgressiveMemorySearch.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { progressiveSearchToolResult, PROGRESSIVE_RESPONSE_BYTES, type MemoryIndexRow } from '../../src/shared/progressive-search.js';

describe('worker Dumb search with real SQLite fixtures', () => {
  let db: Database;
  let store: SessionStore;
  let manager: SearchManager;
  let progressive: ProgressiveMemorySearch;
  let authId: string;
  let unrelatedId: string;
  const project = 'progressive-fixture';
  const epoch = Date.UTC(2026, 9, 8, 12, 0, 0);

  function seed(target: string, title: string, narrative: string, timestamp: number): string {
    const memory = store.getOrCreateManualSession(target);
    return String(store.storeObservation(memory, target, {
      type: 'decision', title, subtitle: null, narrative, facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, timestamp).id);
  }

  beforeEach(() => {
    db = new Database(':memory:');
    store = new SessionStore(db);
    manager = new SearchManager(new SessionSearch(db), store, null, new FormattingService(), new TimelineService());
    progressive = new ProgressiveMemorySearch(manager, store);
    seed(project, 'Authentication retry context', 'PRIVATE_CONTEXT_BODY', epoch - 1000);
    authId = seed(project, 'Authentication expiry fixed', 'PRIVATE_AUTH_BODY ' + '😀'.repeat(10_000), epoch);
    seed(project, 'Authentication tied sibling', 'PRIVATE_TIED_BODY', epoch);
    seed(project, 'Unrelated gardening', 'PRIVATE_GARDEN_BODY', epoch + 1000);
    unrelatedId = seed('another-project', 'Authentication elsewhere', 'PRIVATE_OTHER_BODY', epoch);
  });

  afterEach(() => db.close());

  it('performs bounded index, context and a selected fetch in one call', async () => {
    const response = await progressive.run({ query: 'authentication', project, limit: 8, maxDetails: 2 });
    expect(response.step).toBe(3);
    expect(response.trace.map(row => row.operation)).toEqual(['search', 'timeline', 'fetch']);
    expect(response.observations.length).toBeLessThanOrEqual(2);
    expect(response.observations.every(row => row.project === project)).toBe(true);
    expect(response.observations.some(row => row.content.includes('PRIVATE_OTHER_BODY'))).toBe(false);
  });

  it('uses the stored matching project for timeline context across checkout aliases', async () => {
    const response = await progressive.run({ query: 'authentication', project: 'checkout-new' }, ['checkout-new', project]);
    expect(response.trace.map(row => row.operation)).toEqual(['search', 'timeline', 'fetch']);
    expect(response.observations.length).toBeGreaterThan(0);
    expect(response.observations.every(row => row.project === project)).toBe(true);
  });

  it('keeps unselected neighbors out of a partially merged project', async () => {
    const target = 'selected-history';
    db.prepare('UPDATE observations SET merged_into_project = ? WHERE id = ?').run(target, authId);
    store.storeSummary(store.getOrCreateManualSession(project), project, {
      request: 'Authentication notes', investigated: 'PRIVATE_SUMMARY', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, epoch);

    const result = await progressive.run({ query: 'authentication', project: target, maxDetails: 5 });
    expect(result.observations.map(row => row.id)).toEqual([authId]);
    expect(result.index.map(row => row.id)).toEqual([authId]);

    // Neither an unselected observation nor a source prompt can take the one neighbor slot.
    const session = store.createSDKSession('source-session', project, 'Source prompt');
    store.saveUserPrompt('source-session', 1, 'Source prompt', session, undefined, undefined, epoch - 500);
    const earlier = seed(project, 'Authentication history', 'EARLIER_DETAIL', epoch - 2000);
    db.prepare('UPDATE observations SET merged_into_project = ? WHERE id = ?').run(target, earlier);
    const expanded = await progressive.run({
      query: 'authentication expiry', limit: 1, depthBefore: 1, depthAfter: 0,
    }, [target]);
    expect(expanded.observations.map(row => row.id)).toEqual([authId, earlier]);
  });

  it('keeps a strongly matching summary when observations fill their entire candidate budget', async () => {
    const memory = store.getOrCreateManualSession(project);
    const summary = store.storeSummary(memory, project, {
      request: 'Authentication token expiry', investigated: 'SUMMARY_DETAIL', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, epoch).id;
    const weak = Array.from({ length: 20 }, (_, i) => {
      const id = seed(project, `Authentication generic item ${i}`, 'WEAK_OBSERVATION', epoch - 1000 - i);
      return store.getObservationById(Number(id))!;
    });
    const summaryRow = store.getSessionSummariesByIds([summary])[0];
    const adapterManager = { search: async () => ({ observations: weak, sessions: [summaryRow], prompts: [] }) } as unknown as SearchManager;
    const adapter = new ProgressiveMemorySearch(adapterManager, store);
    const result = await adapter.run({ query: 'Authentication token expiry', project, limit: 20, maxDetails: 1 });
    expect(result.observations[0].id).toBe(`S${summary}`);
    expect(result.observations[0].content).toContain('SUMMARY_DETAIL');
  });

  for (const kind of ['observation', 'summary'] as const) for (const limit of [1, 2, 20]) {
    it(`keeps a matching ${kind} when prompts fill the index limit of ${limit}`, async () => {
      const title = 'Authentication token expiry';
      const memory = store.getOrCreateManualSession(project);
      const observation = store.getObservationById(Number(authId))!;
      const summaryId = store.storeSummary(memory, project, {
        request: 'Authentication expiry', investigated: 'SUMMARY_DETAIL', learned: '', completed: '', next_steps: '', notes: null,
      }, 1, 0, epoch).id;
      const summary = store.getSessionSummariesByIds([summaryId])[0];
      const adapterManager = { search: async () => ({
        observations: kind === 'observation' ? [observation] : [],
        sessions: kind === 'summary' ? [summary] : [],
        prompts: Array.from({ length: limit }, (_, i) => ({
          id: 999 + i, project, prompt_text: title, created_at_epoch: epoch,
        })),
      }) } as unknown as SearchManager;
      const result = await new ProgressiveMemorySearch(adapterManager, store).run({
        query: title, project, limit, maxDetails: 1, depthBefore: 0, depthAfter: 0,
      });
      expect(result.step).toBe(3);
      expect(result.observations).toHaveLength(1);
      expect(result.observations[0].id).toBe(kind === 'observation' ? authId : `S${summaryId}`);
    });
  }

  it('uses the detail selector prefix rule when protecting a memory from prompts', async () => {
    const id = seed(project, 'Authenticating requests', 'PREFIX_MATCH_DETAIL', epoch);
    const adapterManager = { search: async () => ({
      observations: [store.getObservationById(Number(id))!], sessions: [],
      prompts: [{ id: 999, project, prompt_text: 'Authentication', created_at_epoch: epoch }],
    }) } as unknown as SearchManager;
    const result = await new ProgressiveMemorySearch(adapterManager, store).run({
      query: 'authentication', project, limit: 1, maxDetails: 1, depthBefore: 0, depthAfter: 0,
    });
    expect(result.step).toBe(3);
    expect(result.observations.map(row => row.id)).toEqual([id]);
  });

  it.each([
    ['stop-word-only memories', 'What did we do for the garden', 'STOP_WORD_ONLY_DETAIL', 'what did we do for the authentication expiry', 'What did we do for the authentication expiry'],
    ['matches beyond the bounded title', `${'Garden '.repeat(40)}authentication`, 'TRUNCATED_TITLE_DETAIL', 'authentication expiry', 'Authentication expiry'],
    ['unrelated observations', 'Gardening notes', 'UNRELATED_BODY', 'Authentication expiry', 'Authentication expiry'],
    ['no matching memories', null, null, 'Authentication expiry', 'Authentication expiry'],
  ] as const)('keeps prompt-only matches visible with %s', async (_name, title, narrative, query, prompt) => {
    const observations = title === null ? [] : [store.getObservationById(Number(seed(project, title, narrative!, epoch)))!];
    const adapterManager = { search: async () => ({
      observations, sessions: [],
      prompts: [{ id: 999, project, prompt_text: prompt, created_at_epoch: epoch }],
    }) } as unknown as SearchManager;
    const result = await new ProgressiveMemorySearch(adapterManager, store).run({ query, project, limit: 1 });
    expect(result.step).toBe(1);
    expect(result.index.map(row => row.id)).toEqual(['P999']);
    expect(result.observations).toEqual([]);
  });

  it('keeps exact identifiers ahead of same-prefix neighbors in the timeline', async () => {
    const target = 'identifier-fixture';
    // The two titles occur two commits apart in the project history (#5844, #5974).
    const neighbor = seed(target, 'fix(openclaw): use the selected host config and state paths', 'CLAW_BODY', epoch - 2000);
    seed(target, 'Purge in-flight results before returning', 'UNRELATED_BODY', epoch - 1000);
    const exact = seed(target, 'perf(setup): stream OpenCode token usage rows', 'CODE_BODY', epoch);
    const input = { query: 'OpenCode', project: target, limit: 1, maxDetails: 1 };
    const result = await progressive.run(input);
    expect(result.observations.map(row => row.id)).toEqual([exact]);
    expect(result.observations[0].content).toContain('CODE_BODY');
    expect(result.trace.map(row => row.operation)).toEqual(['search', 'timeline', 'fetch']);

    // The earlier neighbor remains eligible through the existing prefix fallback.
    const expanded = await progressive.run({ ...input, maxDetails: 2 });
    expect(expanded.observations.map(row => row.id)).toEqual([exact, neighbor]);
  });

  it('keeps the preferred search hit ahead of a separate window with a more literal title', async () => {
    const target = 'checklist-fixture';
    seed(target, 'Release checklist prepared', 'The last release checklist allows deployment without sign-off.', epoch - 60_000);
    // Separate the two hits so neither can appear in the other's timeline.
    for (let i = 0; i < 3; i++) seed(target, `Gardening ${i}`, 'Unrelated', epoch - 30_000 + i * 1000);
    const correction = seed(target, 'The last release checklists now require sign-off',
      'The last release checklist now requires two approvals.', epoch);
    const input = { query: 'what was the last release checklist', project: target };

    // Exercise both the selection of a single anchor and the merge of two windows.
    const single = await progressive.run({ ...input, maxDetails: 1 });
    expect(single.observations.map(row => row.id)).toEqual([correction]);
    const expanded = await progressive.run(input);
    expect(expanded.observations[0].id).toBe(correction);
    expect(expanded.observations[0].content).toContain('requires two approvals');
  });

  it('preserves timeline order between equally strong exact matches', async () => {
    const target = 'identifier-order-fixture';
    const earlier = seed(target, 'OpenCode initial configuration', 'EARLIER', epoch - 1000);
    const later = seed(target, 'OpenCode configuration correction', 'LATER', epoch);
    const result = await progressive.run({ query: 'OpenCode', project: target, maxDetails: 2 });
    expect(result.observations.map(row => row.id)).toEqual([earlier, later]);
  });

  it.each([
    ['What did we do for the embedding cache', 'Embedding cache', 'What did we do for the embedding rollout'],
    ['Where are the release checklists', 'Release checklist', 'Where are the release notes'],
    ['用户 登录', '修复用户登录失败', '用户'],
    ['ユーザー 認証', 'ユーザー認証の不具合修正', 'ユーザー'],
    ['ข้อมูล ผู้ใช้', 'แก้ไขข้อมูลผู้ใช้', 'ข้อมูล'],
  ])('keeps both title terms in %s at the one-row cutoff', async (query, title, partial) => {
    const target = 'script-ranking';
    const match = seed(target, title, query, epoch - 1000);
    seed(target, partial, query, epoch);
    // Both bodies match. With no timeline neighbors, only the index can select the better title.
    const input = { query, project: target, maxDetails: 1, depthBefore: 0, depthAfter: 0 };
    for (const limit of [2, 1]) {
      const result = await progressive.run({ ...input, limit });
      expect(result.observations.map(row => row.id)).toEqual([match]);
    }
  });

  it('reranks semantic candidates beyond the requested limit before cutting the index (#4865)', async () => {
    const target = 'candidate-limit-fixture';
    const query = 'Authentication token expiry correction';
    const recent = Date.now() - 60_000;
    const ids = [...Array.from({ length: 5 }, (_, i) => `Authentication notes ${i}`), query]
      .map((title, i) => seed(target, title, `CANDIDATE_BODY_${i}`, recent + i));
    const exactId = ids[5];
    const vectors = fixedVectorSearch(rankedHits('observation', ids.map(Number)));
    const semantic = new ProgressiveMemorySearch(
      new SearchManager(new SessionSearch(db), store, vectors, new FormattingService(), new TimelineService()),
      store,
    );
    const result = await semantic.run({ query, project: target, limit: 5, maxDetails: 1, depthBefore: 0, depthAfter: 0 });
    expect(result.index).toHaveLength(1);
    expect(result.index[0].id).toBe(exactId);
    expect(result.observations[0].id).toBe(exactId);
  });

  it('returns the same curated text from the HTTP worker route without duplicate internal state', async () => {
    const app = express();
    app.use(express.json());
    new SearchRoutes(manager).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const address = server.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${address.port}/api/dumb-search`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'authentication', project }),
      });
      const payload = await response.json() as any;
      const expected = await progressive.run({ query: 'authentication', project });
      expect(payload).toEqual(progressiveSearchToolResult(expected));
      expect(payload.structuredContent).toBeUndefined();
      expect(payload.content[0].text).toStartWith('dumb-search — selected details');
      const invalid = await fetch(`http://127.0.0.1:${address.port}/api/dumb-search`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: 'authentication', limit: 1000 }),
      });
      const error = await invalid.json() as any;
      expect(error.isError).toBe(true);
      expect(error.content[0].text).toContain('limit must be an integer');
      expect(() => JSON.parse(error.content[0].text)).toThrow();
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('scopes the HTTP route to a folder\'s project keys when a host sends only its cwd (the wire gateway)', async () => {
    const app = express();
    app.use(express.json());
    new SearchRoutes(manager).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const address = server.address() as { port: number };
      const post = (body: Record<string, unknown>, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${address.port}/api/dumb-search`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
      });
      const ask = async (body: Record<string, unknown>) => (await post(body)).json();
      const byFolder = await ask({ query: 'authentication', cwd: `/no/such/dir/${project}` });
      expect(byFolder).toEqual(progressiveSearchToolResult(await progressive.run({ query: 'authentication' }, [project])));
      expect(await ask({ query: 'authentication', cwd: '/no/such/dir/some-other-project' })).not.toEqual(byFolder);
      // Resolving a folder runs git in it, so a page on another local port may not choose one.
      const fromAnotherPage = { Origin: 'http://localhost:4999' };
      expect((await post({ query: 'authentication', cwd: `/no/such/dir/${project}` }, fromAnotherPage)).status).toBe(403);
      expect((await post({ query: 'authentication', project }, fromAnotherPage)).status).toBe(200);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('preserves JSON examples in selected SQLite narratives and the HTTP text response', async () => {
    const target = 'literal-json-fixture';
    const bodies = ['{"timeoutSeconds":30}', '["use staging"]'];
    const ids = bodies.map((body, index) => seed(target, `Literal JSON example ${index}`, body, epoch + index));
    const response = await progressive.run({ query: 'Literal JSON', project: target, maxDetails: 2 });
    expect(response.observations.map(row => row.id).sort()).toEqual([...ids].sort());
    const selected = progressiveSearchToolResult(response).content[0].text;
    for (const body of bodies) expect(selected).toContain(body);
    expect(selected).not.toContain('No readable memory details');
    const app = express(); app.use(express.json()); new SearchRoutes(manager).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const address = server.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${address.port}/api/dumb-search`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'Literal JSON', project: target, maxDetails: 2 }),
      });
      const payload = await response.json() as { content: Array<{ type: string; text: string }>; structuredContent?: unknown };
      expect(response.status).toBe(200);
      expect(payload.structuredContent).toBeUndefined();
      for (const body of bodies) expect(payload.content[0].text).toContain(body);
      expect(() => JSON.parse(payload.content[0].text)).toThrow();
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});

describe('worker timeline context window', () => {
  let db: Database;
  let store: SessionStore;
  let manager: SearchManager;
  let progressive: ProgressiveMemorySearch;
  const project = 'timeline-window-fixture';
  const decoyProject = 'timeline-window-decoy';
  const base = Date.UTC(2026, 9, 8, 12, 0, 0);
  type SeedRow = { id: number; kind: MemoryIndexRow['kind']; epoch: number; title: string; type: string | null };
  let seeded: SeedRow[];

  function observation(title: string, timestamp: number, target = project): SeedRow {
    const memory = store.getOrCreateManualSession(target);
    const id = store.storeObservation(memory, target, {
      type: 'decision', title, subtitle: null, narrative: title, facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, timestamp).id;
    return { id, kind: 'observation', epoch: timestamp, title, type: 'decision' };
  }
  function summary(request: string, timestamp: number): SeedRow {
    const memory = store.getOrCreateManualSession(project);
    const id = store.storeSummary(memory, project, {
      request, investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, timestamp).id;
    return { id, kind: 'summary', epoch: timestamp, title: request, type: null };
  }
  function prompt(text: string, timestamp: number, promptNumber: number): SeedRow {
    const memory = store.getOrCreateManualSession(project);
    const session = store.db.prepare('SELECT id, content_session_id FROM sdk_sessions WHERE memory_session_id = ?')
      .get(memory) as { id: number; content_session_id: string };
    const id = store.saveUserPrompt(session.content_session_id, promptNumber, text, session.id);
    // The store stamps prompts with "now"; this fixture needs controlled epochs.
    store.db.prepare('UPDATE user_prompts SET created_at_epoch = ? WHERE id = ?').run(timestamp, id);
    return { id, kind: 'prompt', epoch: timestamp, title: text.slice(0, 160), type: null };
  }

  beforeEach(() => {
    db = new Database(':memory:');
    store = new SessionStore(db);
    manager = new SearchManager(new SessionSearch(db), store, null, new FormattingService(), new TimelineService());
    progressive = new ProgressiveMemorySearch(manager, store);
    // Every kind shares epochs with the others so ties and kind ordering decide
    // the window, not insertion order.
    seeded = [
      observation('Authentication earliest', base - 3000),
      observation('Authentication tied before a', base - 2000),
      observation('Authentication tied before b', base - 2000),
      summary('Authentication summary before', base - 2000),
      observation('Authentication just before', base - 1000),
      prompt('Authentication prompt before', base - 1000, 1),
      observation('Authentication anchor', base),
      observation('Authentication anchor sibling', base),
      summary('Authentication summary at anchor', base),
      prompt('Authentication prompt at anchor', base, 2),
      observation('Authentication just after', base + 1000),
      prompt('Authentication prompt after', base + 1000, 3),
      observation('Authentication tied after a', base + 2000),
      observation('Authentication tied after b', base + 2000),
      summary('Authentication summary after', base + 2000),
      observation('Authentication latest', base + 3000),
    ];
    observation('Authentication decoy', base, decoyProject);
  });

  afterEach(() => db.close());

  const pick = (title: string) => seeded.find(row => row.title === title)!;
  const refId = (row: { id: number; kind: MemoryIndexRow['kind'] }) =>
    row.kind === 'summary' ? `S${row.id}` : row.kind === 'prompt' ? `P${row.id}` : String(row.id);
  const asIndexRow = (row: SeedRow): MemoryIndexRow =>
    ({ id: refId(row), kind: row.kind, project, title: row.title, createdAt: row.epoch, type: row.type });
  const orderKey = (row: { id: number; kind: MemoryIndexRow['kind']; epoch: number }) => [row.epoch, row.kind, row.id] as const;
  const compareKeys = (a: readonly [number, string, number], b: readonly [number, string, number]) =>
    a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || a[2] - b[2];

  it('bounds each timeline union arm instead of materialising the project', async () => {
    // A project large enough that an unbounded arm has to read all of it.
    for (let i = 0; i < 300; i++) observation(`Authentication filler ${i}`, base + 10_000 + i * 7);
    const captured: string[] = [];
    const originalPrepare = db.prepare.bind(db);
    (db as unknown as { prepare: Database['prepare'] }).prepare = ((sql: string, ...rest: unknown[]) => {
      if (sql.includes('memory_index')) captured.push(sql);
      return (originalPrepare as (...args: unknown[]) => unknown)(sql, ...rest);
    }) as unknown as Database['prepare'];
    try {
      const response = await progressive.run({ query: 'authentication', project, limit: 8, maxDetails: 2 });
      expect(response.trace.map(row => row.operation)).toContain('timeline');
    } finally {
      (db as unknown as { prepare: Database['prepare'] }).prepare = originalPrepare as unknown as Database['prepare'];
    }
    expect(captured.length).toBeGreaterThan(0);

    for (const sql of captured) {
      const union = sql.slice(sql.indexOf('WITH memory_index AS (') + 'WITH memory_index AS ('.length, sql.lastIndexOf('SELECT * FROM memory_index'));
      const arms = union.split(/\bUNION\s+ALL\b/i);
      expect(arms).toHaveLength(3);
      for (const arm of arms) {
        expect(arm).toMatch(/\bORDER\s+BY[\s\S]*\bLIMIT\s+\?\s*\)(?:\s*\))?\s*$/i);
      }
    }
  });

  it('returns exactly the boundary window rows for matched and mismatched anchors', () => {
    const timeline = progressive as unknown as {
      timeline(anchor: MemoryIndexRow, before: number, after: number): MemoryIndexRow[];
    };
    const anchors: Array<{ id: number; kind: MemoryIndexRow['kind']; epoch: number; title: string; type: string | null }> = [
      pick('Authentication anchor'),
      pick('Authentication summary at anchor'),
      pick('Authentication prompt at anchor'),
      pick('Authentication earliest'),
      pick('Authentication latest'),
      // An anchor that is not a stored row still windows by the same tuple.
      { id: 4242, kind: 'prompt', epoch: base, title: 'Phantom anchor', type: null },
    ];
    const windows: Array<[number, number]> = [[3, 3], [1, 3], [3, 1], [0, 2], [2, 0]];
    for (const anchor of anchors) {
      const anchorKey = orderKey(anchor);
      const sorted = [...seeded].sort((a, b) => compareKeys(orderKey(a), orderKey(b)));
      const below = sorted.filter(row => compareKeys(orderKey(row), anchorKey) < 0);
      const above = sorted.filter(row => compareKeys(orderKey(row), anchorKey) > 0);
      for (const [before, after] of windows) {
        const anchorRow: MemoryIndexRow = {
          id: refId(anchor), kind: anchor.kind, project, title: anchor.title, createdAt: anchor.epoch, type: anchor.type,
        };
        const expected = [
          ...(before ? below.slice(-before) : []).map(asIndexRow),
          anchorRow,
          ...above.slice(0, after).map(asIndexRow),
        ];
        expect(timeline.timeline(anchorRow, before, after)).toEqual(expected);
      }
    }
  });
});
