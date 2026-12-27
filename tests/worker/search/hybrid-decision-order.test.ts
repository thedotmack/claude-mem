import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { SEARCH_CONSTANTS } from '../../../src/services/worker/search/types.js';
import { fuseByReciprocalRank } from '../../../src/shared/reciprocal-rank-fusion.js';
import { fixedVectorSearch, rankedHits } from '../../helpers/vector-search.js';

describe('decision order in hybrid search', () => {
  let store: SessionStore;
  let search: SessionSearch;
  let sequence: number;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
    sequence = 0;
  });
  afterEach(() => store.close());

  function save(narrative: string, project = 'shop') {
    const n = ++sequence;
    const session = store.createSDKSession('session-' + n, project, 'seed');
    const memory = store.ensureMemorySessionIdRegistered(session, 'memory-' + n);
    return store.storeObservation(memory, project, {
      type: 'decision', title: 'Note ' + n, subtitle: null, narrative,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, Date.now() - 60_000 + n).id;
  }

  function manager(ids: number[], fusion = true) {
    const vectors = fixedVectorSearch(rankedHits('observation', ids));
    return new SearchManager(search, store, vectors, new FormattingService(), new TimelineService(),
      undefined, null, null, Infinity, fusion);
  }

  async function find(worker: SearchManager, query: string, options: Record<string, unknown> = {}): Promise<number[]> {
    const page = await worker.search({ query, type: 'observations', project: 'shop', format: 'json', ...options });
    return page.observations.map((row: { id: number }) => row.id);
  }

  it('keeps the current choice first even on a one-result page, with every older choice still reachable', async () => {
    const redis = save('Our cache is Redis.');
    const memcached = save('Our cache is now Memcached.');
    const dragonfly = save('Our cache is now Dragonfly.');
    const worker = manager([memcached, redis, dragonfly]);
    const pages = await Promise.all([0, 1, 2, 3].map(offset => find(worker, 'cache', { limit: 1, offset })));
    expect(pages).toEqual([[dragonfly], [memcached], [redis], []]);
    expect(await find(worker, 'cache')).toEqual([dragonfly, memcached, redis]);
    expect(await find(worker, 'cache', { orderBy: 'date_asc' })).toEqual([redis, memcached, dragonfly]);
    expect(await find(manager([memcached, redis, dragonfly], false), 'cache')).toEqual([memcached, redis, dragonfly]);
  });

  it('preserves the requested revision on a widened question without changing literal lookups', async () => {
    const mocha = save('Our test runner is Mocha.');
    const jest = save('Our test runner is now Jest.');
    const vitest = save('Our test runner is now Vitest.');
    const worker = manager([jest, vitest, mocha]);
    expect(await find(worker, 'What was our test runner before switching to Jest?', { limit: 1 })).toEqual([mocha]);
    expect(await find(worker, 'What was our original test runner?', { limit: 1 })).toEqual([mocha]);
    expect(await find(manager([vitest, mocha, jest]), 'What was our previous test runner?', { limit: 1 })).toEqual([jest]);
    expect(await find(worker, 'test runner Jest', { limit: 1 })).toEqual([jest]);
  });

  it('does not move a semantic-only hit or transfer a decision between projects', async () => {
    const one = save('Our cache is Redis.');
    const two = save('Our cache is now Memcached.');
    const three = save('Our cache is now Dragonfly.');
    const other = save('Our cache is Valkey.', 'blog');
    const extra = save('Invalidate stale entries on writes.');
    const ids = [extra, two, other, one, three];
    const projects = ['shop', 'blog'];
    const semantic = store.getObservationsByIds(ids, { orderBy: 'relevance' });
    const keyword = search.searchObservations('cache', { projects });
    const fused = fuseByReciprocalRank([semantic, keyword]).map(row => row.id);
    const rows = await find(manager(ids), 'cache', { project: undefined, projects });
    expect(rows.filter(id => id !== other && id !== extra)).toEqual([three, two, one]);
    expect(rows.indexOf(other)).toBe(fused.indexOf(other));
    expect(rows.indexOf(extra)).toBe(fused.indexOf(extra));
  });

  it('does not give a later keyword page a vote when an older decision ranks by meaning alone', async () => {
    const window = SEARCH_CONSTANTS.KEYWORD_LEG_CANDIDATES;
    const choices = Array.from({ length: window + 1 }, (_, n) => save(`Our cache is now Store${n}.`));
    const worker = manager([choices[0]]);
    const first = await find(worker, 'cache', { limit: window });
    const next = await find(worker, 'cache', { limit: 1, offset: window });
    const all = await find(worker, 'cache', { limit: window + 1 });
    expect(all.slice(0, 2)).toEqual([choices[window], choices[0]]);
    expect([...first, ...next]).toEqual(all);
    expect(new Set(all)).toEqual(new Set(choices));
  });

  it('keeps a newer update in everyday language ahead of the older decisions it replaced', async () => {
    const redis = save('Our cache is Redis.');
    const memcached = save('Our cache is now Memcached.');
    const latest = save('We updated the cache to Dragonfly after testing failover.');
    expect(await find(manager([memcached, redis, latest]), 'cache')).toEqual([latest, memcached, redis]);
  });
});
