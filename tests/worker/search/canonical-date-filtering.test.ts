import { afterEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { fixedVectorSearch, rankedHits } from '../../helpers/vector-search.js';
import type { VectorSearchHit } from '../../../src/services/worker/search/strategies/VectorSearchStrategy.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';

const DAY = 86_400_000;
const PROJECT = 'canonical-dates';
const QUERY = 'semantic-only-needle';
const CATEGORIES = ['observations', 'sessions', 'prompts'] as const;
type Dates = { stored: number; indexed: number };
let store: SessionStore;
afterEach(() => store?.close());

function fixture(dates: Dates[], observationsOnly = false) {
  ModeManager.getInstance().loadMode('code');
  store = new SessionStore(':memory:');
  const sid = store.createSDKSession('content', PROJECT, 'ask');
  store.ensureMemorySessionIdRegistered(sid, 'memory');
  const hits: VectorSearchHit[] = [];
  store.db.transaction(() => {
    for (const [index, date] of dates.entries()) {
      const observation = store.storeObservation('memory', PROJECT, {
        type: 'discovery', title: `Memory ${index + 1}`, subtitle: null, narrative: 'A paraphrased result',
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, index + 1, 0, date.indexed);
      hits.push(...rankedHits('observation', [observation.id], () => index / 1000));
      store.db.run('UPDATE observations SET created_at_epoch = ? WHERE id = ?', [date.stored, observation.id]);
      if (observationsOnly) continue;
      const summary = store.storeSummary('memory', PROJECT, {
        request: `Task ${index + 1}`, investigated: null, learned: null, completed: null, next_steps: null, notes: null,
      }, index + 1, 0, date.indexed);
      hits.push(...rankedHits('summary', [summary.id], () => index / 1000));
      store.db.run('UPDATE session_summaries SET created_at_epoch = ? WHERE id = ?', [date.stored, summary.id]);
      const promptId = Number(store.db.prepare(`INSERT INTO user_prompts
        (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
        VALUES (?, ?, ?, ?, ?, ?)`).run(sid, 'content', index + 1, `Question ${index + 1}`, new Date(date.indexed).toISOString(), date.indexed).lastInsertRowid);
      hits.push(...rankedHits('prompt', [promptId], () => index / 1000));
      store.db.run('UPDATE user_prompts SET created_at_epoch = ? WHERE id = ?', [date.stored, promptId]);
    }
  })();
  const windows: number[] = [];
  const vectors = fixedVectorSearch(hits);
  const rank = vectors.searchByMeaning;
  vectors.searchByMeaning = async (query, scope, k) => {
    windows.push(k);
    return rank(query, scope, k);
  };
  const hydrated: number[] = [];
  const getObservations = store.getObservationsByIds.bind(store);
  store.getObservationsByIds = (ids, options) => {
    hydrated.push(...ids);
    return getObservations(ids, options);
  };
  const sqlite = new SessionSearch(store.db);
  const manager = new SearchManager(sqlite, store, vectors, new FormattingService(), new TimelineService());
  return { vectors, sqlite, manager, windows, hydrated };
}

describe('semantic date filtering against current SQLite rows', () => {
  for (const pipeline of ['strategy', 'orchestrator', 'manager'] as const) {
    it(`uses current dates and inclusive explicit bounds through ${pipeline}`, async () => {
      const start = Date.UTC(2020, 5, 1);
      const end = start + DAY;
      const { manager } = fixture([
        { stored: start - 1, indexed: start },
        { stored: start + 1000, indexed: start - DAY },
        { stored: end + 1, indexed: end },
        { stored: start, indexed: end + DAY },
        { stored: end, indexed: start - DAY },
      ]);
      const args = { query: QUERY, project: PROJECT, dateRange: { start, end }, orderBy: 'relevance' as const, limit: 20 };
      const result = pipeline === 'manager'
        ? await manager.search({ ...args, format: 'json' })
        : pipeline === 'orchestrator'
          ? (await manager.getOrchestrator().search(args)).results
          : (await manager.getOrchestrator().searchVector(args)).results;
      for (const category of CATEGORIES) expect(result[category].map((row: { id: number }) => row.id)).toEqual([2, 4, 5]);
    });
  }

  it('uses current dates for the default recency window', async () => {
    const now = Date.now();
    const old = now - 120 * DAY;
    const { manager, vectors, sqlite } = fixture([{ stored: old, indexed: now }, { stored: now, indexed: old }]);
    const result = await manager.getOrchestrator().searchVector({ query: QUERY, project: PROJECT });
    for (const category of CATEGORIES) expect(result.results[category].map(row => row.id)).toEqual([2]);
  });

  it.each(['explicit', 'default'] as const)('rechecks %s date bounds after embedding', async bound => {
    const now = Date.now();
    const { manager, vectors } = fixture(Array.from({ length: 3 }, () => ({ stored: now, indexed: now })));
    const embedding = Promise.withResolvers<void>();
    const rank = vectors.searchByMeaning;
    vectors.searchByMeaning = async (...args) => {
      await embedding.promise;
      return rank(...args);
    };
    const pending = manager.getOrchestrator().searchVector({
      query: QUERY, project: PROJECT, orderBy: 'relevance',
      ...(bound === 'explicit' ? { dateRange: { start: now - DAY, end: now } } : {}),
    });
    for (const table of ['observations', 'session_summaries', 'user_prompts']) {
      store.db.run(`UPDATE ${table} SET created_at_epoch = ? WHERE id = 1`, [
        bound === 'explicit' ? now + 1 : now - 120 * DAY,
      ]);
    }
    embedding.resolve();
    const { results } = await pending;
    for (const category of CATEGORIES) expect(results[category].map(row => row.id)).toEqual([2, 3]);
  });

  it('keeps disabled and explicitly unrestricted date windows', async () => {
    const now = Date.now();
    const old = now - 120 * DAY;
    const { manager, vectors, sqlite } = fixture([{ stored: old, indexed: now }, { stored: now, indexed: old }]);
    for (const options of [{ ignoreDefaultRecencyWindow: true }, { dateRange: {} }]) {
      const result = await manager.getOrchestrator().searchVector({ query: QUERY, project: PROJECT, orderBy: 'relevance', ...options });
      for (const category of CATEGORIES) expect(result.results[category].map(row => row.id)).toEqual([1, 2]);
    }
    const disabled = await new SearchOrchestrator(sqlite, store, vectors, 0).searchVector({ query: QUERY, project: PROJECT, orderBy: 'relevance' });
    for (const category of CATEGORIES) expect(disabled.results[category].map(row => row.id)).toEqual([1, 2]);
  });

  it('applies current date bounds before scoring', async () => {
    const now = Date.now();
    const old = now - 120 * DAY;
    const { manager, windows, hydrated } = fixture([
      { stored: now, indexed: old },
      ...Array.from({ length: 100 }, () => ({ stored: old, indexed: now })),
      { stored: now, indexed: old },
      { stored: now, indexed: old },
    ], true);
    const result = await manager.getOrchestrator().searchVector({ query: QUERY, project: PROJECT,
      searchType: 'observations', orderBy: 'relevance' });
    expect(result.results.observations.map(row => row.id)).toEqual([1, 102, 103]);
    expect(windows).toEqual([100]);
    expect(hydrated).toEqual([1, 102, 103]);
    expect(new Set(hydrated).size).toBe(hydrated.length);
  });

  it('finds the eligible row even when every high-ranked row is too old', async () => {
    const now = Date.now();
    const old = now - 120 * DAY;
    const { manager, windows, hydrated } = fixture([
      ...Array.from({ length: 1600 }, () => ({ stored: old, indexed: now })),
      { stored: now, indexed: old },
    ], true);
    const result = await manager.getOrchestrator().searchVector({ query: QUERY, project: PROJECT,
      searchType: 'observations', orderBy: 'relevance', limit: 1 });
    expect(result.results.observations.map(row => row.id)).toEqual([1601]);
    expect(windows).toEqual([100]);
    expect(hydrated).toEqual([1601]);
    expect(new Set(hydrated).size).toBe(hydrated.length);
  });

  for (const interactive of [false, true]) {
    it(`applies canonical recency before the timeline anchor limit, interactive=${interactive}`, async () => {
      const now = Date.now();
      const old = now - 120 * DAY;
      const { manager, windows } = fixture([
        { stored: old, indexed: now },
        { stored: now, indexed: old },
        { stored: now, indexed: now },
        { stored: now, indexed: now },
      ], true);
      const result = interactive
        ? await manager.getTimelineByQuery({ query: QUERY, project: PROJECT, mode: 'interactive', limit: 2 })
        : await manager.timeline({ query: QUERY, project: PROJECT });
      const text = result.content[0].text;
      if (interactive) {
        expect([...text.matchAll(/ - ID: (\d+)/g)].map(match => Number(match[1]))).toEqual([2, 3]);
        expect(text).toContain('Found 2 observation(s)');
      } else {
        expect(text).toContain('**Anchor:** Observation #2 - Memory 2');
      }
      expect(windows).toEqual([100]);
    });
  }

  it.each([[false], [true]])('honors explicit timeline dates with keyword fallback=%s', async keywordFallback => {
    const now = Date.now();
    const start = now - 180 * DAY;
    const dates = [start - DAY, start, now].map(epoch => ({ stored: epoch, indexed: epoch }));
    const { manager, vectors } = fixture(dates, true);
    if (keywordFallback) vectors.searchByMeaning = async () => [];
    const args = {
      query: 'Memory', project: PROJECT,
      dateStart: new Date(start).toISOString(), dateEnd: new Date(start + DAY).toISOString(),
    };

    const timeline = await manager.timeline({ ...args, depth_before: 1, depth_after: 1 });
    const candidates = await manager.getTimelineByQuery({ ...args, mode: 'interactive' });
    expect({
      anchor: timeline.content[0].text.match(/^\*\*Anchor:\*\* Observation #(\d+)/m)?.[1],
      candidates: [...candidates.content[0].text.matchAll(/ - ID: (\d+)/g)].map(match => match[1]),
    }).toEqual({ anchor: '2', candidates: ['2'] });
    expect(timeline.content[0].text).toContain('**Items:** 3');
    expect(timeline.keywordFallback ?? false).toBe(keywordFallback);
    expect(candidates.keywordFallback ?? false).toBe(keywordFallback);
  });
});
