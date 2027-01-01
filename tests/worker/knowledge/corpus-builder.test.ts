import { fixedVectorSearch, rankedHits } from '../../helpers/vector-search.js';
import { describe, expect, it, mock } from 'bun:test';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';
import { CorpusBuilder } from '../../../src/services/worker/knowledge/CorpusBuilder.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const bugfixObservation = {
  id: 42,
  memory_session_id: 'session-bugfix',
  project: 'corpus-project',
  text: null,
  type: 'bugfix' as const,
  title: 'Preserve corpus observation filters',
  subtitle: null,
  facts: '[]',
  narrative: 'The corpus search keeps the selected observation type.',
  concepts: '[]',
  files_read: '[]',
  files_modified: '[]',
  prompt_number: 1,
  discovery_tokens: 0,
  created_at: '2025-01-01T00:00:00.000Z',
  created_at_epoch: 1735689600000,
};

const featureObservation = {
  ...bugfixObservation,
  id: 43,
  memory_session_id: 'session-feature',
  type: 'feature' as const,
  title: 'Unrelated feature observation',
};

describe('CorpusBuilder observation type filters', () => {
  it('passes types through the search layer before phase-two hydration', async () => {
    const searchObservations = mock((_query: string | undefined, options: { type?: string[] }) => {
      // Model the default search page: without the observation-type filter the
      // requested bugfix is beyond the page and is never available to hydrate.
      return options.type?.includes('bugfix') ? [bugfixObservation] : [featureObservation];
    });
    const searchOrchestrator = new SearchOrchestrator(
      {
        searchObservations,
        searchSessions: mock(() => []),
        searchUserPrompts: mock(() => []),
      } as any,
      {} as any,
      null,
    );
    const getObservationsByIds = mock((ids: number[], options: { type?: string[] }) => {
      const rows = ids.includes(bugfixObservation.id) ? [bugfixObservation] : [];
      return options.type?.includes('bugfix') ? rows : [];
    });
    const write = mock(() => undefined);
    const builder = new CorpusBuilder(
      { getObservationsByIds } as any,
      searchOrchestrator,
      { write } as any,
    );

    const corpus = await builder.build('bugfixes', 'Bugfix observations', {
      types: ['bugfix'],
    });

    expect(searchObservations).toHaveBeenCalledWith(undefined, expect.objectContaining({
      type: ['bugfix'],
    }));
    expect(getObservationsByIds).toHaveBeenCalledWith([bugfixObservation.id], expect.objectContaining({
      type: ['bugfix'],
    }));
    expect(corpus.observations).toHaveLength(1);
    expect(corpus.observations[0]?.id).toBe(bugfixObservation.id);
    expect(write).toHaveBeenCalledWith(corpus);
  });

  it('matches types and concepts whatever their case, and trims a listed type', async () => {
    const store = new SessionStore(':memory:');
    try {
      const sessionId = store.createSDKSession('host', 'case-project', 'ask');
      store.ensureMemorySessionIdRegistered(sessionId, 'memory');
      const save = (type: string, concept: string) => store.storeObservation('memory', 'case-project', {
        type, title: `${type} ${concept}`, subtitle: null, narrative: null, facts: [], concepts: [concept], files_read: [], files_modified: [],
      }, 1);
      save('bugfix', 'gotcha');
      save('decision', 'trade-off');
      save('Risk', 'Custom');
      const builder = new CorpusBuilder(store, new SearchOrchestrator(new SessionSearch(store.db), store, null), {} as any);
      const titles = async (filter: Parameters<CorpusBuilder['build']>[2]) =>
        (await builder.build('case', '', { project: 'case-project', ...filter }, { writeFile: false })).observations.map(o => o.title).sort();

      expect(await titles({ types: ['BugFix'] })).toEqual(['bugfix gotcha']);
      expect(await titles({ types: ['bugfix', ' decision'] })).toEqual(['bugfix gotcha', 'decision trade-off']);
      expect(await titles({ concepts: ['Gotcha'] })).toEqual(['bugfix gotcha']);
      expect(await titles({ types: ['Risk'], concepts: ['Custom'] })).toEqual(['Risk Custom']);
    } finally {
      store.close();
    }
  });
});

describe('CorpusBuilder query with a limit', () => {
  const dayMs = 24 * 60 * 60 * 1000;

  async function buildLimited(searchByMeaning: boolean, nearest: (ids: number[]) => number[]) {
    const store = new SessionStore(':memory:');
    try {
      const sessionId = store.createSDKSession('host', 'query-project', 'ask');
      store.ensureMemorySessionIdRegistered(sessionId, 'memory');
      const start = Date.now() - 10 * dayMs;
      // The two about hooks are the oldest; each later one only mentions a hook.
      const ids = ['Hooks architecture', 'Hooks lifecycle architecture', 'Invoice layout', 'Billing copy', 'Font sizes'].map((title, day) =>
        store.storeObservation('memory', 'query-project', {
          type: 'discovery', title, subtitle: null, narrative: day < 2 ? 'hooks architecture' : `${'Unrelated words about a page. '.repeat(20)} hooks architecture`,
          facts: [], concepts: [], files_read: [], files_modified: [],
        }, 1, 0, start + day * dayMs).id);
      const vectors = searchByMeaning ? fixedVectorSearch(rankedHits('observation', nearest(ids))) : null;
      const builder = new CorpusBuilder(store, new SearchOrchestrator(new SessionSearch(store.db), store, vectors), {} as any);
      return await builder.build('hooks', '', { project: 'query-project', query: 'hooks architecture', limit: 2 }, { writeFile: false });
    } finally {
      store.close();
    }
  }

  it('keeps the best matches, oldest first, rather than the newest', async () => {
    const corpus = await buildLimited(true, ids => [ids[1], ids[0], ids[4], ids[2], ids[3]]);
    expect(corpus.observations.map(o => o.title)).toEqual(['Hooks architecture', 'Hooks lifecycle architecture']);
    expect(corpus.keywordFallback).toBeUndefined();
  });

  it('does the same with search by meaning turned off', async () => {
    const corpus = await buildLimited(false, () => []);
    expect(corpus.observations.map(o => o.title)).toEqual(['Hooks architecture', 'Hooks lifecycle architecture']);
  });

  it('still says so when only keywords matched', async () => {
    const corpus = await buildLimited(true, () => []);
    expect(corpus.observations).toHaveLength(2);
    expect(corpus.keywordFallback).toBe(true);
  });
});

// A corpus is defined by its stored filter. Without dates, the implicit 90-day window that
// interactive vector search search applies would silently drop everything older than 90 days on each
// rebuild, so an ageing corpus would trip the shrink guard and need force to refresh.
describe('CorpusBuilder recency window', () => {
  it('keeps vector search matches older than 90 days when the filter has no date range', async () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const recent = { ...bugfixObservation, id: 51, created_at_epoch: Date.now() - dayMs };
    const old = { ...bugfixObservation, id: 52, created_at_epoch: Date.now() - 200 * dayMs };
    const rowsById = new Map([[recent.id, recent], [old.id, old]]);
    const getObservationsByIds = mock((ids: number[]) => ids.map(id => rowsById.get(id)).filter(Boolean));
    const vectors = fixedVectorSearch(rankedHits('observation', [recent.id, old.id]));
    const sessionStore = {
      getObservationsByIds,
      getSessionSummariesByIds: mock(() => []),
      getUserPromptsByIds: mock(() => []),
    };
    const searchOrchestrator = new SearchOrchestrator(
      { getVectorScopeIds: () => undefined, searchObservations: mock(() => []), searchSessions: mock(() => []), searchUserPrompts: mock(() => []) } as any,
      sessionStore as any,
      vectors,
    );
    const builder = new CorpusBuilder(sessionStore as any, searchOrchestrator, { write: mock(() => undefined) } as any);

    const corpus = await builder.build('everything-about-corpora', '', { query: 'corpus filters' });

    expect(corpus.observations.map(o => o.id).sort()).toEqual([recent.id, old.id]);
  });
});
