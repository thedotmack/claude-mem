import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import express from 'express';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../../src/services/sqlite/SessionSearch.js';
import { indexedMemorySubstringClause } from '../../../../src/services/sqlite/memory-substring-index.js';
import { SearchManager } from '../../../../src/services/worker/SearchManager.js';
import { PaginationHelper } from '../../../../src/services/worker/PaginationHelper.js';
import { SearchRoutes } from '../../../../src/services/worker/http/routes/SearchRoutes.js';
import { TimelineService } from '../../../../src/services/worker/TimelineService.js';
import { FormattingService } from '../../../../src/services/worker/FormattingService.js';
import { ModeManager } from '../../../../src/services/domain/ModeManager.js';
import { SEARCH_CATEGORY_KIND } from '../../../../src/services/worker/search/types.js';
import { MeaningSearchUnavailableError } from '../../../../src/services/worker/search/errors.js';
import type { VectorSearchSource } from '../../../../src/services/worker/search/strategies/VectorSearchStrategy.js';
import type { MeaningSearchCoverage } from '../../../../src/ui/meaning-search-state';
import { fixedVectorSearch, rankedHits } from '../../../helpers/vector-search.js';
import { asMs } from '../../../../src/services/telemetry/common.js';
import { MAX_LISTING_OFFSET } from '../../../../src/shared/listing-offset-cap.js';
import { OBSERVER_SESSIONS_PROJECT } from '../../../../src/shared/paths.js';
import { fetchMemorySearchPage, memorySearchDateBound } from '../../../../src/ui/viewer/utils/memory-search';
import { sessionRefOf } from '../../../../src/ui/viewer/utils/sessions';

const oldest = Date.UTC(2024, 0, 1);
let store: SessionStore;
let server: Server;
let url: string;

const unavailable: MeaningSearchCoverage = 'unavailable';
const limited: MeaningSearchCoverage = 'limited';

/** The index while it is still being built: one of two records is in it. */
const partlyIndexed: VectorSearchSource['status'] = () => ({ state: 'loading', model: null, indexed: 1, total: 2 });

function manager(vectors: VectorSearchSource | null = null) {
  return new SearchManager(new SessionSearch(store.db), store, vectors,
    new FormattingService(), new TimelineService());
}

function seed(project: string, observations: [type: string, title: string, epoch: number, narrative?: string][]) {
  const session = store.createSDKSession(`content-${project}`, project, 'needle');
  store.ensureMemorySessionIdRegistered(session, `memory-${project}`);
  for (const [type, title, epoch, narrative = 'needle'] of observations) {
    store.storeObservation(`memory-${project}`, project, {
      type, title, subtitle: null, narrative, facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, epoch);
  }
  store.storeSummary(`memory-${project}`, project, {
    request: 'needle summary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
  }, 1, 0, oldest);
  store.saveUserPrompt(`content-${project}`, 1, 'needle prompt', session);
}

function seedBoundaryObservations(count: number) {
  store.db.run(`WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM numbers WHERE n < ?)
    INSERT INTO observations(memory_session_id, project, type, title, created_at, created_at_epoch)
    SELECT 'memory-alpha', 'alpha', 'discovery', 'Capped result ' || n, '2024-01-01', ? FROM numbers`,
  [count, oldest]);
}

beforeEach(async () => {
  ModeManager.getInstance().loadMode('code');
  store = new SessionStore(':memory:');
  seed('alpha', [['discovery', 'Known', oldest + 86400000], ['custom', 'Custom newest', oldest + 1000], ['bespoke', 'Custom oldest', oldest]]);
  seed('beta', [['custom', 'Wrong project', oldest]]);
  const app = express();
  new SearchRoutes(manager()).setupRoutes(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected an ephemeral TCP port');
  url = `http://127.0.0.1:${address.port}/api/search`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  store.close();
});

it('returns viewer JSON for each saved kind and preserves default text and plain JSON', async () => {
  const response = await fetch(`${url}?query=needle&project=alpha&format=json&viewer=true`);
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.observations).toHaveLength(3);
  expect(result.sessions).toMatchObject([{ project: 'alpha', request: 'needle summary', matchedBy: 'keyword' }]);
  expect(result.prompts).toMatchObject([{ project: 'alpha', prompt_text: 'needle prompt', matchedBy: 'keyword' }]);
  const plain = await (await fetch(`${url}?query=needle&project=alpha&format=json`)).json();
  expect(plain.observations[0].matchedBy).toBeUndefined();
  const legacy = await (await fetch(`${url}?query=needle&project=alpha`)).json();
  expect(legacy.content).toEqual([{ type: 'text', text: expect.stringContaining('needle') }]);
});

const savedKinds = ['observations', 'sessions', 'prompts'] as const;

function seedLegacyObserverRows() {
  seed(OBSERVER_SESSIONS_PROJECT, [['discovery', 'Observer only', oldest + 2000]]);
  store.db.run("UPDATE observations SET narrative = 'needle 東京'");
  for (const [project, epoch] of [['alpha', oldest + 3000], [OBSERVER_SESSIONS_PROJECT, oldest + 2000], ['beta', oldest]] as const) {
    store.db.run("UPDATE session_summaries SET request = 'needle 東京', created_at_epoch = ? WHERE project = ?", [epoch, project]);
    store.db.run("UPDATE user_prompts SET prompt_text = 'needle 東京', created_at_epoch = ? WHERE content_session_id = ?", [epoch, `content-${project}`]);
  }
}

function timelineRows(project?: string) {
  const timeline = new PaginationHelper({ getSessionStore: () => store } as ConstructorParameters<typeof PaginationHelper>[0]);
  return {
    observations: timeline.getObservations(0, 10, project).items,
    sessions: timeline.getSummaries(0, 10, project).items,
    prompts: timeline.getPrompts(0, 10, project).items,
  };
}

for (const [capture, elapsed, olderNativeId, newerNativeId, visibleCount, seconds] of [
  ['legacy retry at ten seconds', 10_000, undefined, undefined, 1],
  ['legacy retry at the same timestamp', 0, undefined, undefined, 1],
  ['older capture with a native ID', 1, 'native-older', undefined, 2],
  ['newer capture with a native ID', 1, undefined, 'native-newer', 2],
  ['legacy captures more than ten seconds apart', 10_001, undefined, undefined, 2],
  ['legacy seconds captures a minute apart', 60_000, undefined, undefined, 2, true],
] as const) {
  for (const keywordOnly of [true, false]) {
    it(`pages ${capture} like the timeline in ${keywordOnly ? 'keyword-only' : 'hybrid'} viewer search`, async () => {
      const contentId = 'prompt-retry-session';
      const project = 'prompt-retry-project';
      const prompt = 'retryneedle';
      const session = store.createSDKSession(contentId, project, prompt);
      const older = store.saveUserPrompt(contentId, 1, prompt, session, olderNativeId, undefined, oldest);
      const newer = store.saveUserPrompt(contentId, 2, prompt, session, newerNativeId, undefined, oldest + elapsed);
      if (seconds) store.db.run('UPDATE user_prompts SET created_at_epoch = created_at_epoch / 1000 WHERE session_db_id = ?', [session]);
      const ids = [newer, older];
      const expected = ids.slice(0, visibleCount);
      expect(timelineRows(project).prompts.map(row => row.id)).toEqual(expected);

      const vectors = fixedVectorSearch(rankedHits('prompt', ids));
      const semanticQueries = spyOn(vectors, 'searchByMeaning');
      const search = manager(vectors);
      const args = {
        query: prompt, project, format: 'json', type: 'prompts',
        ...(keywordOnly && { viewer_keyword_only: 'true' }),
      };
      // A one-row viewer page asks for two rows to detect a next page.
      const lookahead = await search.search({ ...args, limit: 2 }, undefined, { viewer: true });
      expect(lookahead.prompts.map((row: { id: number }) => row.id)).toEqual(expected);
      expect(lookahead.totalResults).toBe(visibleCount);
      const next = await search.search({ ...args, offset: 1, limit: 2 }, undefined, { viewer: true });
      expect(next.prompts.map((row: { id: number }) => row.id)).toEqual(expected.slice(1));
      expect(next.totalResults).toBe(visibleCount - 1);
      expect(semanticQueries).toHaveBeenCalledTimes(keywordOnly ? 0 : 2);

      expect(new SessionSearch(store.db).searchUserPrompts(prompt, { project }).map(row => row.id)).toEqual(ids);
      expect(store.getUserPromptsByIds(ids).map(row => row.id)).toEqual(ids);
    });
  }
}

function seedRowsWithoutOwners() {
  // Old databases can contain rows written with foreign keys disabled.
  store.db.run('PRAGMA foreign_keys = OFF');
  try {
    const newer = oldest + 2 * 86400000;
    store.db.run(`WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 21)
      INSERT INTO session_summaries (memory_session_id, project, request, created_at, created_at_epoch)
      SELECT 'missing-' || n, 'alpha', 'needle 東京', '2024-01-03', ? FROM numbers`, [newer]);
    store.db.run(`INSERT INTO observations (memory_session_id, project, type, title, created_at, created_at_epoch)
      VALUES ('missing-observation-owner', 'alpha', 'discovery', 'needle orphan observation', '2024-01-03', ?)`, [newer]);
    store.db.run(`INSERT INTO user_prompts (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES (-1, 'content-alpha', 2, 'needle orphan prompt', '2024-01-03', ?)`, [newer]);
  } finally {
    store.db.run('PRAGMA foreign_keys = ON');
  }
  store.db.run("UPDATE session_summaries SET request = 'needle 東京' WHERE memory_session_id IN ('memory-alpha', 'memory-beta')");
}

for (const [path, filters] of [
  ['filter-only', `dateStart=${oldest}`],
  ['substring', 'query=東京'],
  ['FTS union', 'query=needle'],
]) {
  it(`requires summary owners before the page and lookahead for ${path} viewer search`, async () => {
    seedRowsWithoutOwners();
    const expected = timelineRows().sessions.map(row => row.id);
    expect(expected).toHaveLength(2);
    const base = `${url}?viewer=true&format=json&type=sessions&orderBy=date_desc&${filters}`;
    const signal = new AbortController().signal;
    const first = await fetchMemorySearchPage(base, 0, 1, signal);
    expect(first.rows.map(row => row.id)).toEqual(expected.slice(0, 1));
    expect(first.nextOffset).toBe(1);
    const second = await fetchMemorySearchPage(base, first.nextOffset!, 1, signal);
    expect(second.rows.map(row => row.id)).toEqual(expected.slice(1));
    expect(second.nextOffset).toBeNull();
    const plain = await (await fetch(`${url}?format=json&type=sessions&orderBy=date_desc&limit=21&${filters}`)).json();
    expect(plain.sessions).toHaveLength(21);
    expect(plain.sessions.every((row: { memory_session_id: string }) => row.memory_session_id.startsWith('missing-'))).toBe(true);
  });
}

it('keeps the same owning-session requirements as the feed before ranking semantic hits', async () => {
  seedRowsWithoutOwners();
  const expected = timelineRows();
  expect(expected.observations[0].title).toBe('needle orphan observation');
  expect(expected.prompts).toHaveLength(2);
  const sources = [['observations', 'observation'], ['session_summaries', 'summary'], ['user_prompts', 'prompt']] as const;
  const search = manager(fixedVectorSearch(sources.flatMap(([table, kind]) => rankedHits(kind, store.db.query<{ id: number }, []>(
    `SELECT id FROM ${table} ORDER BY created_at_epoch DESC, id DESC`,
  ).all().map(({ id }) => id)))));
  const args = { query: 'related-but-no-keyword-match', format: 'json', limit: 2 };
  const first = await search.search(args, undefined, { viewer: true });
  const second = await search.search({ ...args, offset: 1 }, undefined, { viewer: true });
  for (const kind of savedKinds) {
    expect(first[kind]).toEqual(expected[kind].slice(0, 2).map(row => ({ ...row, matchedBy: 'meaning' })));
    expect(second[kind]).toEqual(expected[kind].slice(1, 3).map(row => ({ ...row, matchedBy: 'meaning' })));
  }
  const plain = await search.search({ ...args, type: 'sessions' });
  expect(plain.sessions).toMatchObject([
    { memory_session_id: 'missing-21' }, { memory_session_id: 'missing-20' },
  ]);

  const keyword = await (await fetch(`${url}?viewer=true&format=json&orderBy=date_desc&query=needle&limit=5`)).json();
  for (const kind of savedKinds) {
    expect(keyword[kind]).toEqual(expected[kind].map(row => ({ ...row, matchedBy: 'keyword' })));
  }
});

it('excludes orphaned summaries from the viewer semantic scope', async () => {
  seedRowsWithoutOwners();
  const search = new SessionSearch(store.db);
  const summaries = store.db.query<{ id: number }, []>('SELECT id FROM session_summaries ORDER BY id').all().map(row => row.id);
  const scope = await search.getVectorScopeIds('summary', { viewerSearch: true });
  expect(summaries.filter(id => scope?.has(id))).toEqual(timelineRows().sessions.map(row => row.id).sort((a, b) => a - b));
  expect(await search.getVectorScopeIds('summary', {})).toBeUndefined();
});

function managerWithObserverCandidates() {
  const visible = timelineRows();
  const hidden = timelineRows(OBSERVER_SESSIONS_PROJECT);
  return manager(fixedVectorSearch(savedKinds.flatMap(kind =>
    rankedHits(SEARCH_CATEGORY_KIND[kind], [...hidden[kind], ...visible[kind]].map(row => row.id)))));
}

it('returns only matching observations for a viewer search by observation type alone', async () => {
  seed('gamma', [['bugfix', 'Fixed a bug', oldest + 1000]]);
  seed(OBSERVER_SESSIONS_PROJECT, [['bugfix', 'Observer bugfix', oldest + 2000]]);
  const response = await fetch(`${url}?viewer=true&format=json&obs_type=bugfix`);
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.observations).toMatchObject([{ project: 'gamma', type: 'bugfix', title: 'Fixed a bug' }]);
  expect(result.sessions).toEqual([]);
  expect(result.prompts).toEqual([]);
  expect(result.totalResults).toBe(1);
});

it('returns summaries and prompts for a viewer search by project alone', async () => {
  seedLegacyObserverRows();
  const response = await fetch(`${url}?viewer=true&format=json&project=alpha`);
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.sessions).toMatchObject([{ project: 'alpha' }]);
  expect(result.prompts).toMatchObject([{ project: 'alpha' }]);
});

for (const [path, filters] of [
  ['date range only', `dateStart=${oldest}&dateEnd=${oldest + 86400000}`],
  ['substring', 'query=東京'],
  ['FTS union', 'query=needle'],
]) {
  it(`excludes legacy observer rows before paging ${path} viewer results`, async () => {
    seedLegacyObserverRows();
    await new SessionSearch(store.db).initializeMemorySubstringIndexes();
    const expected = timelineRows();
    expect(expected.observations).toHaveLength(4);
    expect(expected.sessions).toHaveLength(2);
    expect(expected.prompts).toHaveLength(2);
    const base = `${url}?viewer=true&viewer_keyword_only=true&format=json&orderBy=date_desc&limit=2&${filters}`;
    for (const offset of [0, 2, 4]) {
      const response = await fetch(`${base}&offset=${offset}`);
      expect(response.status).toBe(200);
      const result = await response.json();
      let pageTotal = 0;
      for (const kind of savedKinds) {
        const page = expected[kind].slice(offset, offset + 2);
        expect(result[kind].map((row: { id: number }) => row.id)).toEqual(page.map(row => row.id));
        pageTotal += page.length;
      }
      expect(result.totalResults).toBe(pageTotal);
    }
  });
}

it('excludes legacy observer rows before paging hybrid candidates in every kind', async () => {
  seedLegacyObserverRows();
  const expected = timelineRows();
  const search = managerWithObserverCandidates();
  const args = { query: 'related-but-no-keyword-match', format: 'json', limit: 2 };
  for (const offset of [0, 2, 4]) {
    const result = await search.search({ ...args, offset }, undefined, { viewer: true });
    let pageTotal = 0;
    for (const kind of savedKinds) {
      const page = expected[kind].slice(offset, offset + 2);
      expect(result[kind]).toEqual(page.map(row => ({ ...row, matchedBy: 'meaning' })));
      pageTotal += page.length;
    }
    expect(result.totalResults).toBe(pageTotal);
  }
  const plain = await search.search({ ...args, limit: 10 });
  for (const kind of savedKinds) {
    expect(plain[kind]).toEqual(expect.arrayContaining([expect.objectContaining({ project: OBSERVER_SESSIONS_PROJECT })]));
  }
});

it('matches the timeline project selection for explicitly selected and merged observer rows', async () => {
  seedLegacyObserverRows();
  for (const table of ['observations', 'session_summaries']) {
    store.db.run(`UPDATE ${table} SET merged_into_project = 'alpha' WHERE project = ?`, [OBSERVER_SESSIONS_PROJECT]);
  }
  const search = managerWithObserverCandidates();
  for (const project of [OBSERVER_SESSIONS_PROJECT.toUpperCase(), 'ALPHA']) {
    const expected = timelineRows(project);
    expect(expected.observations.some(row => row.project === OBSERVER_SESSIONS_PROJECT)).toBe(true);
    expect(expected.sessions.some(row => row.project === OBSERVER_SESSIONS_PROJECT)).toBe(true);
    expect(expected.prompts.some(row => row.project === OBSERVER_SESSIONS_PROJECT)).toBe(true);
    const response = await fetch(`${url}?viewer=true&viewer_keyword_only=true&format=json&orderBy=date_desc&query=needle&project=${project}`);
    expect(response.status).toBe(200);
    const result = await response.json();
    const semantic = await search.search({
      query: 'related-but-no-keyword-match', format: 'json', orderBy: 'date_desc', dateStart: oldest, project,
    }, undefined, { viewer: true });
    for (const kind of savedKinds) {
      expect(result[kind]).toEqual(expected[kind].map(row => ({ ...row, matchedBy: 'keyword' })));
      expect(semantic[kind]).toEqual(expected[kind].map(row => ({ ...row, matchedBy: 'meaning' })));
    }
  }
});

for (const mode of ['keyword', 'meaning'] as const) {
  it(`matches the viewer timeline through chained merges in ${mode} search`, async () => {
    seed('alpha/tree', [['discovery', 'From the worktree', oldest + 2000]]);
    seed('mixed', [['discovery', 'Selected', oldest + 4000], ['discovery', 'Unselected', oldest + 5000]]);
    for (const table of ['observations', 'session_summaries']) {
      store.db.run(`UPDATE ${table} SET merged_into_project = 'alpha' WHERE project = 'alpha/tree'`);
      store.db.run(`UPDATE ${table} SET merged_into_project = 'team' WHERE project = 'alpha'`);
    }
    // Only this row joined alpha. The rest of mixed must stay out of team.
    store.db.run("UPDATE observations SET merged_into_project = 'alpha' WHERE title = 'Selected'");
    const expected = timelineRows('TEAM');
    expect(expected.observations.map(row => row.title).sort()).toEqual([
      'Custom newest', 'Custom oldest', 'From the worktree', 'Known', 'Selected',
    ]);
    for (const rows of [expected.sessions, expected.prompts]) {
      expect(rows.map(row => row.project).sort()).toEqual(['alpha', 'alpha/tree']);
    }
    const result = mode === 'keyword'
      ? await (await fetch(`${url}?viewer=true&viewer_keyword_only=true&format=json&orderBy=date_desc&query=needle&project=TEAM`)).json()
      : await managerWithObserverCandidates().search({
        query: 'no-literal-match', project: 'TEAM', format: 'json', orderBy: 'date_desc', dateStart: oldest,
      }, undefined, { viewer: true });
    for (const kind of savedKinds) {
      expect(result[kind]).toEqual(expected[kind].map(row => ({ ...row, matchedBy: mode })));
    }
  });
}

it('returns the timeline row and Codex session reference for keyword and semantic hits of every kind', async () => {
  const contentId = 'shared-content';
  store.createSDKSession(contentId, 'alpha', 'Other platform');
  const session = store.createSDKSession(contentId, 'alpha', 'Codex', undefined, 'codex');
  store.ensureMemorySessionIdRegistered(session, 'codex-memory');
  store.storeObservation('codex-memory', 'alpha', {
    type: 'discovery', title: 'termcode observation', subtitle: null, narrative: null,
    facts: [], concepts: [], files_read: ['/work/alpha/config.json'], files_modified: [],
  }, 1, 0, oldest);
  store.storeSummary('codex-memory', 'alpha', {
    request: 'termcode summary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
  }, 1, 0, oldest);
  store.saveUserPrompt(contentId, 1, 'termcode prompt', session);

  const timeline = new PaginationHelper({ getSessionStore: () => store } as ConstructorParameters<typeof PaginationHelper>[0]);
  const expected = {
    observations: timeline.getObservations(0, 10, 'alpha', 'codex', contentId).items,
    sessions: timeline.getSummaries(0, 10, 'alpha', 'codex', contentId).items,
    prompts: timeline.getPrompts(0, 10, 'alpha', 'codex', contentId).items,
  };
  const semantic = manager(fixedVectorSearch(savedKinds.flatMap(kind => rankedHits(SEARCH_CATEGORY_KIND[kind], [expected[kind][0].id]))));
  const keywordResult = await (await fetch(`${url}?viewer=true&format=json&query=termcode`)).json();
  const semanticResult = await semantic.search({ viewer: 'true', format: 'json', query: 'unrelated' }, undefined, { viewer: true });
  for (const [result, matchedBy] of [[keywordResult, 'keyword'], [semanticResult, 'meaning']] as const) {
    for (const kind of ['observations', 'sessions', 'prompts'] as const) {
      expect(result[kind]).toEqual(expected[kind].map(row => ({ ...row, matchedBy })));
      expect(sessionRefOf(result[kind][0])).toEqual({ platformSource: 'codex', contentSessionId: contentId });
    }
  }
});

it('returns the same local day as the viewer for each pair of search date aliases', async () => {
  const previousTZ = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  try {
    const day = '2026-12-18';
    seed('calendar', [
      ['discovery', 'Previous day', Date.parse('2026-12-18T07:59:59.999Z')],
      ['discovery', 'First', Date.parse('2026-12-18T08:00:00.000Z')],
      ['discovery', 'Last', Date.parse('2026-12-19T07:59:59.999Z')],
      ['discovery', 'Next day', Date.parse('2026-12-19T08:00:00.000Z')],
    ]);
    const base = `${url}?project=calendar&type=observations&format=json&orderBy=date_asc`;
    const rows = async (params: Record<string, string>, headers?: Record<string, string>) => {
      const response = await fetch(`${base}&${new URLSearchParams(params)}`, { headers });
      expect(response.status).toBe(200);
      return (await response.json()).observations.map(({ title }: { title: string }) => title);
    };
    const viewer = await rows({
      viewer: 'true', dateStart: memorySearchDateBound(day, false)!, dateEnd: memorySearchDateBound(day, true)!,
    });
    expect(viewer).toEqual(['First', 'Last']);
    for (const start of ['dateStart', 'date_start', 'date_from']) {
      for (const end of ['dateEnd', 'date_end', 'date_to']) {
        expect(await rows({ [start]: day, [end]: day })).toEqual(viewer);
      }
    }
    expect(await rows({ dateStart: day, dateEnd: day }, { 'X-Forwarded-For': '192.0.2.1' }))
      .toEqual(['Previous day', 'First']);
  } finally {
    if (previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = previousTZ;
  }
});

it('returns everything in a month or year given as the search date', async () => {
  const previousTZ = process.env.TZ;
  process.env.TZ = 'Asia/Bangkok';
  try {
    seed('calendar', [
      ['discovery', 'August', Date.parse('2025-08-31T16:59:59.999Z')],
      ['discovery', 'First', Date.parse('2025-08-31T17:00:00.000Z')],
      ['discovery', 'Middle', Date.parse('2025-09-15T12:00:00.000Z')],
      ['discovery', 'Last', Date.parse('2025-09-30T16:59:59.999Z')],
      ['discovery', 'October', Date.parse('2025-09-30T17:00:00.000Z')],
      ['discovery', 'Next year', Date.parse('2025-12-31T17:00:00.000Z')],
    ]);
    const rows = async (params: Record<string, string>, headers?: Record<string, string>) => {
      const query = new URLSearchParams({ project: 'calendar', type: 'observations', format: 'json', orderBy: 'date_asc', ...params });
      const response = await fetch(`${url}?${query}`, { headers });
      expect(response.status).toBe(200);
      return (await response.json()).observations.map(({ title }: { title: string }) => title);
    };
    expect(await rows({ dateStart: '2025-09', dateEnd: '2025-09' })).toEqual(['First', 'Middle', 'Last']);
    expect(await rows({ dateStart: '2025', dateEnd: '2025' }))
      .toEqual(['August', 'First', 'Middle', 'Last', 'October']);
    // A forwarded request uses UTC days.
    expect(await rows({ dateStart: '2025-09', dateEnd: '2025-09' }, { 'X-Forwarded-For': '192.0.2.1' }))
      .toEqual(['Middle', 'Last', 'October']);
  } finally {
    if (previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = previousTZ;
  }
});

it('keeps full ISO timestamps as inclusive instants', async () => {
  const instant = new Date(oldest + 1000).toISOString();
  const response = await fetch(`${url}?project=alpha&type=observations&format=json&dateStart=${instant}&dateEnd=${instant}`);
  expect(response.status).toBe(200);
  expect((await response.json()).observations.map(({ title }: { title: string }) => title)).toEqual(['Custom newest']);
});

it('applies Other, project and date filters before paginating observations', async () => {
  const base = `${url}?query=needle&viewer=true&format=json&type=observations,sessions&obs_other=true&project=alpha&dateEnd=2024-01-01T23:59:59.999Z&limit=1&orderBy=date_desc`;
  const first = await (await fetch(base)).json();
  expect(first.observations).toMatchObject([{ title: 'Custom newest', matchedBy: 'keyword' }]);
  expect(first.sessions).toHaveLength(1);
  const second = await (await fetch(`${base}&offset=1`)).json();
  expect(second.observations).toMatchObject([{ title: 'Custom oldest', matchedBy: 'keyword' }]);
  expect(second.sessions).toEqual([]);
  expect(second.prompts).toEqual([]);
  const eitherType = await (await fetch(`${url}?query=needle&viewer=true&format=json&type=observations&obs_type=discovery&obs_other=true&project=alpha`)).json();
  expect(eitherType.observations.map((row: { title: string }) => row.title).sort()).toEqual(['Custom newest', 'Custom oldest', 'Known']);
});

it('filters saved rows by date without a search term', async () => {
  const result = await (await fetch(`${url}?viewer=true&format=json&project=alpha&dateEnd=2024-01-01T23:59:59.999Z`)).json();
  expect(result.observations.map((row: { title: string }) => row.title)).toEqual(['Custom newest', 'Custom oldest']);
  expect(result.observations[0].matchedBy).toBeUndefined();
  expect(result.meaningSearch).toBeUndefined();
  expect(result.sessions).toHaveLength(1);
  expect(result.prompts).toEqual([]);
});

it('uses the normalized date range and ordering indexes for every saved kind', () => {
  const epoch = asMs('row.created_at_epoch');
  for (const table of ['observations', 'session_summaries', 'user_prompts']) {
    const plan = store.db.query<{ detail: string }, [number, number]>(`
      EXPLAIN QUERY PLAN SELECT row.* FROM ${table} row
      ${table === 'user_prompts' ? 'JOIN sdk_sessions s ON s.id = row.session_db_id' : ''}
      WHERE ${epoch} >= ? AND ${epoch} <= ? ORDER BY ${epoch} DESC, row.id DESC LIMIT 21
    `).all(oldest, oldest + 86_400_000).map(row => row.detail);
    expect(plan.some(detail => detail.startsWith('SEARCH row USING INDEX') && detail.includes('<expr>>? AND <expr><?'))).toBe(true);
    expect(plan.some(detail => detail.includes('TEMP B-TREE'))).toBe(false);
  }
});

it('filters and orders mixed seconds and milliseconds in both viewer search paths', async () => {
  const seconds = (epoch: number) => epoch / 1000;
  const { id: included } = store.db.query<{ id: number }, []>("SELECT id FROM observations WHERE title = 'Custom newest'").get()!;
  const { id: excluded } = store.db.query<{ id: number }, []>("SELECT id FROM observations WHERE title = 'Known'").get()!;
  store.db.run('UPDATE observations SET created_at_epoch = created_at_epoch / 1000 WHERE id IN (?, ?)', [included, excluded]);
  store.db.run("UPDATE session_summaries SET created_at_epoch = created_at_epoch / 1000 WHERE project = 'alpha'");
  store.db.run('UPDATE user_prompts SET created_at_epoch = ?', [seconds(oldest + 1000)]);
  const day = `${url}?viewer=true&format=json&project=alpha&dateEnd=2024-01-01T23:59:59.999Z`;
  for (const bounds of ['', '&dateStart=2024-01-01T00:00:00.000Z']) {
    const result = await (await fetch(day + bounds)).json();
    expect(result.observations.map((row: { title: string }) => row.title)).toEqual(['Custom newest', 'Custom oldest']);
    expect(result.sessions).toMatchObject([{ project: 'alpha' }]);
    expect(result.prompts).toMatchObject([{ project: 'alpha' }]);
  }

  const search = manager(fixedVectorSearch(rankedHits('observation', [excluded, included])));
  for (const bounds of [{}, { dateStart: '2024-01-01' }]) {
    const result = await search.search({
      query: 'semantic-only', format: 'json', type: 'observations', dateEnd: '2024-01-01', ...bounds,
    }, undefined, { viewer: true });
    expect(result.observations).toMatchObject([{ id: included, matchedBy: 'meaning' }]);
  }
});

it('keeps repeated observation types when Other is selected', async () => {
  store.db.query("UPDATE observations SET type = 'bugfix' WHERE title = 'Known'").run();
  store.db.query("UPDATE observations SET type = 'feature' WHERE title = 'Custom newest'").run();
  const result = await (await fetch(`${url}?query=needle&viewer=true&format=json&type=observations&project=alpha&obs_type=bugfix&obs_type=feature&obs_other=true`)).json();
  expect(result.observations.map((row: { type: string }) => row.type).sort()).toEqual(['bespoke', 'bugfix', 'feature']);
});

it('keeps repeated document categories when Other has no observation types to search', async () => {
  store.db.query("UPDATE observations SET type = 'discovery'").run();
  const result = await (await fetch(`${url}?query=needle&viewer=true&format=json&type=observations&type=sessions&obs_other=true`)).json();
  expect(result.observations).toEqual([]);
  expect(result.sessions).toHaveLength(2);
  expect(result.prompts).toEqual([]);
});

it('prioritizes copied ids within the project and pages text mentions without duplicates', async () => {
  const id = store.db.query<{ id: number }, []>("SELECT id FROM observations WHERE title = 'Known'").get()!.id;
  store.db.query('UPDATE observations SET narrative = ? WHERE project = ?').run(`See #${id} for context`, 'alpha');
  store.db.query('UPDATE observations SET narrative = ? WHERE project = ?').run(`Version ${id} ships today`, 'beta');
  const base = `${url}?query=%23${id}&viewer=true&format=json&project=alpha&limit=1`;
  const result = await (await fetch(base)).json();
  expect(result.observations).toMatchObject([{ id, title: 'Known', matchedBy: 'keyword' }]);
  expect(result.sessions).toMatchObject([{ id, project: 'alpha' }]);
  expect(result.prompts).toMatchObject([{ id, project: 'alpha' }]);
  const rest = await Promise.all([1, 2, 3].map(async offset =>
    (await (await fetch(`${base}&offset=${offset}`)).json()).observations.map((row: { title: string }) => row.title)));
  expect(rest).toEqual([['Custom newest'], ['Custom oldest'], []]);
  const other = await (await fetch(`${url}?query=%23${id}&viewer=true&format=json&project=beta&type=observations`)).json();
  expect(other.observations).toEqual([]);
  const bare = await (await fetch(`${url}?query=${id}&viewer=true&format=json&project=alpha`)).json();
  expect(bare.observations).toHaveLength(3);
  expect(bare.sessions).toEqual([]);
  expect(bare.prompts).toEqual([]);
  store.db.query("UPDATE observations SET narrative = 'See #6809 for details' WHERE title = 'Custom oldest'").run();
  store.db.run("UPDATE observations SET narrative = 'Version 6809 and #68090 ship today' WHERE title = 'Custom newest'");
  store.db.run("UPDATE session_summaries SET notes = 'Version 6809 ships today' WHERE project = 'alpha'");
  store.db.run("UPDATE user_prompts SET prompt_text = 'See #68090 for details'");
  const mention = await (await fetch(`${url}?query=%236809&viewer=true&format=json`)).json();
  expect(mention.observations).toMatchObject([{ title: 'Custom oldest' }]);
  expect(mention.sessions).toEqual([]);
  expect(mention.prompts).toEqual([]);
  expect(result.meaningSearch).toBeUndefined();
});

it('applies the files filter to exact-id session summary lookups', async () => {
  const id = store.db.query<{ id: number }, []>("SELECT id FROM session_summaries WHERE project = 'alpha'").get()!.id;
  store.db.run('UPDATE session_summaries SET files_read = ?, files_edited = ? WHERE id = ?', [
    JSON.stringify(['src/auth.ts']), JSON.stringify(['src/checkout.ts']), id,
  ]);
  const base = `${url}?query=%23${id}&viewer=true&format=json&project=alpha`;

  const unmatchedDefault = await (await fetch(`${base}&files=src/billing.ts`)).json();
  expect(unmatchedDefault.observations).toEqual([]);
  expect(unmatchedDefault.sessions).toEqual([]);
  expect(unmatchedDefault.prompts).toEqual([]);

  const unmatchedSessions = await (await fetch(`${base}&type=sessions&files=src/billing.ts`)).json();
  expect(unmatchedSessions.sessions).toEqual([]);

  const matchedRead = await (await fetch(`${base}&files=src/auth.ts`)).json();
  expect(matchedRead.sessions).toMatchObject([{ id, project: 'alpha', matchedBy: 'keyword' }]);
  expect(matchedRead.observations).toEqual([]);

  const matchedEdited = await (await fetch(`${base}&type=sessions&files=src/checkout.ts`)).json();
  expect(matchedEdited.sessions).toMatchObject([{ id, project: 'alpha', matchedBy: 'keyword' }]);
});

it('looks for literal references to a missing id without searching by meaning', async () => {
  const digits = '9007199254740992';
  store.db.run("UPDATE observations SET narrative = ? WHERE title = 'Custom oldest'", [`Build ${digits} passed`]);
  const vectors = fixedVectorSearch();
  const searchByMeaning = spyOn(vectors, 'searchByMeaning');
  const search = manager(vectors);
  const result = await search.search({ query: `#${digits}`, format: 'json', type: 'observations' }, undefined, { viewer: true });
  expect(result.observations).toEqual([]);
  expect(searchByMeaning).not.toHaveBeenCalled();
});

it('reports limited coverage while the index is being built, even when filters leave no visible candidate', async () => {
  const id = store.db.query<{ id: number }, []>("SELECT id FROM observations WHERE title = 'Known'").get()!.id;
  const args = { query: 'no-text-hit', format: 'json', type: 'observations', dateEnd: oldest, limit: 21 };
  const vectors = fixedVectorSearch(rankedHits('observation', [id]));
  const partial = await manager({ ...vectors, status: partlyIndexed }).search(args, undefined, { viewer: true });
  expect(partial.observations).toEqual([]);
  expect(partial.meaningSearch).toBe(limited);
  expect((await manager(vectors).search(args, undefined, { viewer: true })).meaningSearch).toBeUndefined();
});

it('keeps a newer meaning-only row stored in seconds when refilling a date-ordered page', async () => {
  const id = store.db.query<{ id: number }, []>("SELECT id FROM observations WHERE title = 'Known'").get()!.id;
  store.db.run("UPDATE observations SET narrative = 'related concept', created_at_epoch = created_at_epoch / 1000 WHERE id = ?", [id]);
  const search = manager({ ...fixedVectorSearch(rankedHits('observation', [id])), status: partlyIndexed });
  const args = { query: 'needle', format: 'json', project: 'alpha', type: 'observations', orderBy: 'date_desc', dateStart: oldest, limit: 2 };
  const result = await search.search(args, undefined, { viewer: true });
  expect(result.observations).toMatchObject([{ title: 'Known', matchedBy: 'meaning' }, { title: 'Custom newest', matchedBy: 'keyword' }]);
});

it('bounds viewer search to the listing window plus one lookahead row', async () => {
  const base = `${url}?query=needle&format=json&type=observations`;
  expect((await fetch(`${base}&viewer=true&limit=${MAX_LISTING_OFFSET + 1}`)).status).toBe(200);
  expect((await fetch(`${base}&viewer=true&offset=${MAX_LISTING_OFFSET - 20}&limit=21`)).status).toBe(200);
  const rejected = await fetch(`${base}&viewer=true&limit=${MAX_LISTING_OFFSET + 2}`);
  expect(rejected.status).toBe(400);
  expect((await fetch(`${base}&viewer=true&offset=${MAX_LISTING_OFFSET}&limit=21`)).status).toBe(400);
  expect((await fetch(`${base}&limit=${MAX_LISTING_OFFSET + 2}`)).status).toBe(200);

  seedBoundaryObservations(MAX_LISTING_OFFSET + 1);
  const page = await fetchMemorySearchPage(`${url}?viewer=true&format=json&type=observations&dateStart=${oldest}`,
    MAX_LISTING_OFFSET - 1, 1, new AbortController().signal);
  expect(page.rows).toHaveLength(1);
  expect(page.offsetCapReached).toBe(true);
  expect(page.nextOffset).toBeNull();
});

it('uses a 20-row default for filter-only viewer search at offset 9981', async () => {
  seedBoundaryObservations(10_031);
  const response = await fetch(`${url}?viewer=true&format=json&type=observations&project=alpha&offset=9981`);
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.observations).toHaveLength(20);
});

it('reports that meaning search is unavailable when it is turned off', async () => {
  const response = await fetch(`${url}?query=needle&project=alpha&format=json&viewer=true&limit=1`);
  const result = await response.json();
  expect(result.observations).toHaveLength(1);
  expect(result.meaningSearch).toBe(unavailable);
});

for (const body of ['preПРОВЕРКА_étiquettepost', 'preпроверка_ÉTIQUETTEpost']) {
  it(`matches Unicode substrings in all saved kinds with keyword-only search for ${body}`, async () => {
    store.db.run("UPDATE observations SET narrative = ? WHERE title = 'Known'", [body]);
    store.db.run("UPDATE session_summaries SET request = ? WHERE project = 'alpha'", [body]);
    store.db.run("UPDATE user_prompts SET prompt_text = ? WHERE content_session_id = 'content-alpha'", [body]);
    // These rows contain the indexed trigrams individually, but no full substring.
    const decoy = 'ПРО ОВЕ РКА ÉTI QUE TTE';
    store.db.run("UPDATE observations SET narrative = ? WHERE title = 'Wrong project'", [decoy]);
    store.db.run("UPDATE session_summaries SET request = ? WHERE project = 'beta'", [decoy]);
    store.db.run("UPDATE user_prompts SET prompt_text = ? WHERE content_session_id = 'content-beta'", [decoy]);
    for (const indexed of [false, true]) {
      if (indexed) await new SessionSearch(store.db).initializeMemorySubstringIndexes();
      for (const query of ['проверка', 'ПРОВЕРКА', 'пр', 'ПР', 'п', 'П', 'étiquette', 'ÉTIQUETTE', 'ét', 'ÉT', 'é', 'É']) {
        const base = `${url}?viewer=true&viewer_keyword_only=true&format=json&query=${encodeURIComponent(query)}`;
        const response = await fetch(base + '&project=alpha');
        expect(response.status).toBe(200);
        const result = await response.json();
        expect(result.observations).toMatchObject([{ title: 'Known', matchedBy: 'keyword' }]);
        expect(result.sessions).toMatchObject([{ request: body, matchedBy: 'keyword' }]);
        expect(result.prompts).toMatchObject([{ prompt_text: body, matchedBy: 'keyword' }]);
      }
    }
    const response = await fetch(`${url}?viewer=true&viewer_keyword_only=true&format=json&query=проверка&limit=1`);
    const result = await response.json();
    expect(result.observations).toMatchObject([{ title: 'Known', matchedBy: 'keyword' }]);
    expect(result.sessions).toMatchObject([{ request: body, matchedBy: 'keyword' }]);
    expect(result.prompts).toMatchObject([{ prompt_text: body, matchedBy: 'keyword' }]);
  });
}

for (const [searchPath, extraTerm] of [['SQL LIMIT', ''], ['recheck', ' é']] as const) {
  it.each([
    ['100%', '100% done'],
    ['a_b', 'a_b'],
    ['back\\slash', 'back\\slash'],
  ])(`matches %s literally on the viewer keyword-only ${searchPath} path`, async (term, title) => {
    const titles = ['100% done', '100 done', 'a_b', 'axb', 'a b', 'back\\slash', 'backslash', 'back slash'];
    // All rows match the extra term so it cannot filter out the decoys.
    seed('literal', titles.map((value, index) => ['discovery', value, oldest + index, 'É']));

    const query = encodeURIComponent(term + extraTerm);
    for (const indexed of [false, true]) {
      if (indexed) await new SessionSearch(store.db).initializeMemorySubstringIndexes();
      const response = await fetch(`${url}?viewer=true&viewer_keyword_only=true&format=json&type=observations&query=${query}`);
      expect(response.status).toBe(200);
      const { observations } = await response.json();
      expect(observations).toMatchObject([{ title, matchedBy: 'keyword' }]);
    }
  });
}

it('requires both viewer keyword terms and allows them in different columns', async () => {
  seed('cross-column', [
    ['discovery', 'Deploy plan', oldest, 'Quota approved'],
    ['discovery', 'Deploy notes', oldest + 1, 'Ready to go'],
    ['discovery', 'Release notes', oldest + 2, 'Quota approved'],
  ]);

  const response = await fetch(`${url}?viewer=true&viewer_keyword_only=true&format=json&type=observations&query=deploy%20quota`);
  expect(response.status).toBe(200);
  const { observations } = await response.json();
  expect(observations).toMatchObject([{ title: 'Deploy plan', narrative: 'Quota approved', matchedBy: 'keyword' }]);
});

it.each([
  ['cafe deployment', ['café deployment'], []],
  ['explain CI failures', ['CI'], []],
  ['where is WidgetRegistry?', ['WidgetRegistry owns registrations'], []],
  ['find the WidgetRegistry', ['WidgetRegistry owns registrations'], []],
  ['locate module regulatory', [], ['regulatory']],
])('matches observation details in keyword-only viewer search for %s', async (query, facts, concepts) => {
  const { id } = store.storeObservation('memory-alpha', 'alpha', {
    type: 'discovery', title: 'Saved details', subtitle: null, narrative: null,
    facts, concepts, files_read: [], files_modified: [],
  }, 1);

  for (const indexed of [false, true]) {
    if (indexed) await new SessionSearch(store.db).initializeMemorySubstringIndexes();
    const response = await fetch(`${url}?viewer=true&viewer_keyword_only=true&format=json&type=observations&query=${encodeURIComponent(query)}`);
    expect(response.status).toBe(200);
    const { observations } = await response.json();
    expect(observations).toMatchObject([{ id, matchedBy: 'keyword' }]);
  }
});

it('pages all 50 same-timestamp observations when the trigram index becomes ready between pages', async () => {
  const query = '東京都';
  seed('tied', Array.from({ length: 50 }, (_, index) => [
    'discovery', `${query} ${index + 1}`, oldest,
  ]));
  const expected = store.db.query<{ id: number }, []>(
    "SELECT id FROM observations WHERE project = 'tied' ORDER BY id DESC",
  ).all().map(row => row.id);
  expect(expected).toHaveLength(50);

  const base = `${url}?viewer=true&viewer_keyword_only=true&format=json&type=observations&query=${encodeURIComponent(query)}&limit=20`;
  const page = async (offset: number) => {
    const response = await fetch(`${base}&offset=${offset}`);
    expect(response.status).toBe(200);
    const { observations } = await response.json();
    return observations.map((row: { id: number }) => row.id);
  };

  const first = await page(0);
  await new SessionSearch(store.db).initializeMemorySubstringIndexes();
  expect(indexedMemorySubstringClause(store.db, 'observations', 'o', query, true).clause)
    .toContain('observation_substring_fts');
  const second = await page(20);
  const third = await page(40);
  expect([...first, ...second, ...third]).toEqual(expected);
});

it('pages all saved kinds in date and id order after rejecting trigram decoys', async () => {
  // The decoys supply both sampled trigrams and pass LIKE '%ab_p%', but İ
  // folds to i + combining dot, so the full substring doesn't match.
  const bodies = ['xabipy', 'xabipy', 'xabipy', 'xABİpy xbipx', 'xABİpy xbipx'];
  const epochs = [oldest + 2000, oldest + 1000, oldest + 2000, oldest + 3000, oldest + 2000];
  for (const [index, body] of bodies.entries()) {
    const project = `paged-${index}`;
    seed(project, [['discovery', body, epochs[index]]]);
    store.db.run('UPDATE session_summaries SET request = ?, created_at_epoch = ? WHERE project = ?', [body, epochs[index], project]);
    store.db.run('UPDATE user_prompts SET prompt_text = ?, created_at_epoch = ? WHERE content_session_id = ?',
      [body, epochs[index], `content-${project}`]);
  }

  const base = `${url}?viewer=true&viewer_keyword_only=true&format=json&query=abip`;
  for (const indexed of [false, true]) {
    if (indexed) await new SessionSearch(store.db).initializeMemorySubstringIndexes();
    for (const table of ['observations', 'session_summaries'] as const) {
      const match = indexedMemorySubstringClause(store.db, table, 'row', 'abip', true);
      const candidates = store.db.query(`SELECT project FROM ${table} row WHERE ${match.clause} ORDER BY id`).all(...match.params);
      expect(candidates).toEqual(bodies.map((_, index) => ({ project: `paged-${index}` })));
    }

    for (const [order, expected] of [['date_desc', [2, 0, 1]], ['date_asc', [1, 0, 2]]] as const) {
      for (const [offset, index] of [...expected, undefined].entries()) {
        const result = await (await fetch(`${base}&orderBy=${order}&offset=${offset}&limit=1`)).json();
        const projects = index === undefined ? [] : [`paged-${index}`];
        for (const kind of ['observations', 'sessions', 'prompts']) {
          expect(result[kind].map((row: { project: string }) => row.project)).toEqual(projects);
        }
      }
      const result = await (await fetch(`${base}&orderBy=${order}&offset=1&limit=2`)).json();
      const projects = expected.slice(1).map(index => `paged-${index}`);
      for (const kind of ['observations', 'sessions', 'prompts']) {
        expect(result[kind].map((row: { project: string }) => row.project)).toEqual(projects);
      }
    }
  }
});

it('keeps Unicode substrings after a NUL and folds Kelvin and dotted I in prompt search', async () => {
  store.db.run("UPDATE user_prompts SET prompt_text = ? WHERE content_session_id = 'content-alpha'",
    ['before\0preABİpost preKapost preΟΣpost']);
  store.db.run("UPDATE user_prompts SET prompt_text = ? WHERE content_session_id = 'content-beta'",
    ['before\0preABipost prekApost preλας.']);
  const projects = async (query: string) => {
    const result = await (await fetch(`${url}?viewer=true&viewer_keyword_only=true&format=json&type=prompts&query=${encodeURIComponent(query)}`)).json();
    return result.prompts.map((row: { project: string }) => row.project).sort();
  };
  expect(await projects('ab')).toEqual(['alpha', 'beta']);
  expect(await projects('ka')).toEqual(['alpha', 'beta']);
  expect(await projects('Ka')).toEqual(['alpha', 'beta']);
  expect(await projects('abi')).toEqual(['alpha', 'beta']);
  expect(await projects('abİp')).toEqual(['alpha']);
  expect(await projects('abip')).toEqual(['beta']);
  expect(await projects('reος')).toEqual(['alpha']);
  expect(await projects('λΑσ')).toEqual(['beta']);
});

it('includes observation file matches alongside indexed text matches', async () => {
  store.db.query("UPDATE observations SET files_modified = ? WHERE title = 'Known'").run(JSON.stringify(['src/visible-file.ts']));
  store.db.query("UPDATE observations SET narrative = ? WHERE title = 'Custom newest'").run('needle visible-file.ts');
  const base = `${url}?query=needle%20visible-file.ts&viewer=true&format=json&project=alpha&type=observations&limit=1`;
  const first = await (await fetch(base)).json();
  expect(first.observations).toMatchObject([{ title: 'Custom newest', matchedBy: 'keyword' }]);
  const second = await (await fetch(`${base}&offset=1`)).json();
  expect(second.observations).toMatchObject([{ title: 'Known', matchedBy: 'keyword' }]);
});

it('pages summary substring matches alongside whole-word matches with search by meaning off', async () => {
  store.db.run("UPDATE session_summaries SET request = 'Deploy plan' WHERE project = 'alpha'");
  store.db.run("UPDATE session_summaries SET request = 'Predeploy plan' WHERE project = 'beta'");
  const base = `${url}?query=deploy&viewer=true&format=json&type=sessions&limit=1`;
  const pages = () => Promise.all([0, 1, 2].map(async offset => (await (await fetch(`${base}&offset=${offset}`)).json()).sessions));
  const unindexed = await pages();
  expect(unindexed).toMatchObject([[{ request: 'Deploy plan', matchedBy: 'keyword' }],
    [{ request: 'Predeploy plan', matchedBy: 'keyword' }], []]);
  await new SessionSearch(store.db).initializeMemorySubstringIndexes();
  expect(await pages()).toEqual(unindexed);

  store.db.run("UPDATE session_summaries SET request = 'Postdeploy plan' WHERE project = 'beta'");
  store.db.run("DELETE FROM session_summaries WHERE project = 'alpha'");
  expect((await (await fetch(base)).json()).sessions).toMatchObject([{ request: 'Postdeploy plan', matchedBy: 'keyword' }]);
  expect(store.db.query(`SELECT rowid FROM summary_substring_fts WHERE summary_substring_fts MATCH 'dep'`).all())
    .toEqual([{ rowid: unindexed[1][0].id }]);
});

it('matches the project shown on all kinds and the observation type along with text terms', async () => {
  const search = manager(fixedVectorSearch());
  for (const query of ['alpha needle', 'alpha discovery needle']) {
    const args = { query, format: 'json' };
    const result = await search.search(args, undefined, { viewer: true });
    const keyword = await (await fetch(`${url}?query=${encodeURIComponent(query)}&viewer=true&format=json`)).json();
    expect(result.observations).toMatchObject(keyword.observations);
    expect(result.sessions).toMatchObject(keyword.sessions);
    expect(result.prompts).toMatchObject(keyword.prompts);
    expect(result.observations).toHaveLength(query.includes('discovery') ? 1 : 3);
    if (query === 'alpha needle') {
      expect(result.sessions).toMatchObject([{ project: 'alpha' }]);
      expect(result.prompts).toMatchObject([{ project: 'alpha' }]);
    } else {
      expect(result.observations).toMatchObject([{ title: 'Known', project: 'alpha', type: 'discovery' }]);
    }
  }
});

it('returns only validated image references on viewer observations', async () => {
  const media = { version: 1, attachments: [{ id: '3f8a1c2e-5b6d-4e7f-8a9b-123456789abc', label: 'event1_image1', inspection: 'inspected' }] };
  const setMetadata = store.db.query('UPDATE observations SET metadata = ? WHERE title = ?');
  setMetadata.run(JSON.stringify({ cmem_media_v1: media }), 'Known');
  setMetadata.run(JSON.stringify({ cmem_media_v1: { ...media, version: 2 } }), 'Custom newest');
  const result = await (await fetch(`${url}?query=needle&viewer=true&format=json&project=alpha`)).json();
  expect(result.observations.find((row: { title: string }) => row.title === 'Known').media).toEqual(media);
  expect(result.observations.find((row: { title: string }) => row.title === 'Custom newest').media).toBeUndefined();
});

it('keeps one relevance order across pages with a date filter', async () => {
  seed('ranked', Array.from({ length: 210 }, (_, index) => [
    'discovery', `Record ${index}`, index < 78 ? oldest - 1 : oldest + index,
  ]));
  const ids = store.db.query<{ id: number }, []>("SELECT id FROM observations WHERE project = 'ranked' ORDER BY id").all();
  const content = store.db.query('UPDATE observations SET narrative = ? WHERE id = ?');
  for (const [index, { id }] of ids.entries()) {
    content.run(index < 100 ? 'needle with extra background' : 'needle', id);
  }
  const search = manager(fixedVectorSearch(rankedHits('observation', ids.slice(0, 121).map(row => row.id))));
  const args = { query: 'needle', format: 'json', type: 'observations', project: 'ranked', dateStart: oldest };
  const options = { viewer: true };
  const all = await search.search({ ...args, limit: ids.length }, undefined, options);
  expect(all.meaningSearch).toBeUndefined();
  const pages: number[] = [];
  for (let offset = 0; ; offset += 20) {
    const { observations } = await search.search({ ...args, limit: 21, offset }, undefined, options);
    pages.push(...observations.slice(0, 20).map((row: { id: number }) => row.id));
    if (observations.length <= 20) break;
  }
  expect(pages).toHaveLength(132);
  expect(pages).toEqual(all.observations.map((row: { id: number }) => row.id));
});

it('reports meaning search unavailable when the worker serves the keyword fallback', async () => {
  let semanticCalls = 0;
  const search = manager({ ...fixedVectorSearch(), async searchByMeaning() {
    semanticCalls++;
    throw new MeaningSearchUnavailableError('semantic search timed out', true);
  } });
  const args = { query: 'needle', project: 'alpha', format: 'json' };
  const result = await search.search(args, undefined, { viewer: true });
  expect(result.meaningSearch).toBe(unavailable);
  expect(result.observations).toHaveLength(3);
  expect(result.observations.every((row: { matchedBy: string }) => row.matchedBy === 'keyword')).toBe(true);
  const continued = await search.search({ ...args, viewer_keyword_only: 'true', offset: 1 }, undefined, { viewer: true });
  expect(continued.observations).toEqual(result.observations.slice(1));
  expect(continued.meaningSearch).toBe(result.meaningSearch);
  expect(semanticCalls).toBe(1);
  expect((await search.search(args)).meaningSearch).toBeUndefined();
});

it('matches Windows observation file paths queried with forward slashes over viewer HTTP search', async () => {
  store.db.query("UPDATE observations SET files_read = ?, files_modified = ?, narrative = ? WHERE title = 'Known'")
    .run(JSON.stringify([String.raw`C:\repo\src\api\report.ts`]), JSON.stringify([String.raw`C:\repo\docs\guide.md`]), 'left\\right');
  for (const indexed of [false, true]) {
    if (indexed) await new SessionSearch(store.db).initializeMemorySubstringIndexes();
    for (const query of ['src/api/report.ts', 'docs/guide.md', 'C:/repo report.ts']) {
      const hit = await (await fetch(`${url}?viewer=true&format=json&query=${encodeURIComponent(query)}`)).json();
      expect(hit.observations).toMatchObject([{ title: 'Known', matchedBy: 'keyword' }]);
    }
    const proseMiss = await (await fetch(`${url}?viewer=true&format=json&query=${encodeURIComponent('ft/ri')}`)).json();
    expect(proseMiss.observations).toEqual([]);
  }
});

it('leaves out the kinds that record no files or concepts, also when the reader chose them by type', async () => {
  store.storeObservation('memory-alpha', 'alpha', {
    type: 'bugfix', title: 'needle in auth', subtitle: null, narrative: null, facts: [], concepts: ['login'],
    files_read: ['src/a, b/auth.ts'], files_modified: [],
  }, 1, 0, oldest);
  const read = async (parameters: string) => {
    const { observations, sessions, prompts } = await (await fetch(`${url}?viewer=true&format=json&${parameters}`)).json();
    return [observations.length, sessions.length, prompts.length];
  };
  for (const words of ['', '&query=needle']) {
    for (const subject of [`filePath=${encodeURIComponent('src/a, b/auth.ts')}`, 'concept=login']) {
      expect(await read(`${subject}${words}`)).toEqual([1, 0, 0]);
      expect(await read(`${subject}${words}&type=observations,sessions,prompts`)).toEqual([1, 0, 0]);
      expect(await read(`${subject}${words}&type=prompts`)).toEqual([0, 0, 0]);
    }
  }
});

it('keeps viewer concept filters when searching selected kinds by meaning', async () => {
  store.db.run("UPDATE observations SET concepts = ? WHERE title = 'Known'", [JSON.stringify(['login'])]);
  const search = managerWithObserverCandidates();
  const args = { query: 'related', format: 'json', project: 'alpha', concept: 'login' };
  const result = await search.search({ ...args, type: 'observations,sessions,prompts' }, undefined, { viewer: true });
  expect(result.observations).toMatchObject([{ title: 'Known', matchedBy: 'meaning' }]);
  expect(result.sessions).toEqual([]);
  expect(result.prompts).toEqual([]);
  const promptsOnly = { ...args, type: 'prompts' };
  const empty = await search.search(promptsOnly, undefined, { viewer: true });
  expect(empty.totalResults).toBe(0);
  expect(empty.meaningSearch).toBeUndefined();
  // Outside the viewer an explicit category still selects what to search.
  expect((await search.search(promptsOnly)).prompts).toHaveLength(1);
});

it('keeps file-matching summaries but excludes prompts from viewer keyword supplementation', async () => {
  store.db.run("UPDATE session_summaries SET files_edited = ? WHERE project = 'alpha'", [JSON.stringify(['src/auth.ts'])]);
  const search = manager(fixedVectorSearch());
  const args = { query: 'needle', format: 'json', filePath: 'src/auth.ts', type: 'sessions,prompts' };
  for (const orderBy of ['relevance', 'date_desc']) {
    const result = await search.search({ ...args, orderBy }, undefined, { viewer: true });
    expect(result.sessions).toMatchObject([{ project: 'alpha', matchedBy: 'keyword' }]);
    expect(result.prompts).toEqual([]);
    expect(result.totalResults).toBe(1);
  }
});
