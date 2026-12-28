import { afterEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';
import { SEARCH_CONSTANTS, type StrategySearchResult } from '../../../src/services/worker/search/types.js';
import { fixedVectorSearch, rankedHits } from '../../helpers/vector-search.js';

// #7538: when no record holds every query word, FTS5 widens to records
// holding any one word. A single shared word must not get the same fusion
// vote as a record that matches the query, or it lifts a wrong record above
// the correct first hit from search by meaning.
const PROJECT = 'weak-keyword-fusion';

let store: SessionStore;
afterEach(() => store?.close());

function save(rows: Array<[string, string]>) {
  store = new SessionStore(':memory:');
  const sessionId = store.createSDKSession('content', PROJECT, 'weak keyword fusion fixture');
  store.ensureMemorySessionIdRegistered(sessionId, 'memory');
  const epoch = Date.now() - 100_000;
  return rows.map(([title, narrative], index) => store.storeObservation('memory', PROJECT, {
    type: 'discovery', title, subtitle: null, narrative, facts: [], concepts: [], files_read: [], files_modified: [],
  }, index + 1, 0, epoch + index, undefined, { skipTitleDedup: true }).id);
}

function searchFor(query: string, ids: number[], semantic: number[], limit = ids.length) {
  const sqlite = new SessionSearch(store.db);
  const vectors = fixedVectorSearch(rankedHits('observation', semantic));
  const args = { query, project: PROJECT, format: 'json', orderBy: 'relevance', limit };
  return {
    sqlite,
    vectors,
    args,
    keywordIds: () => sqlite.searchObservations(query, { project: PROJECT, orderBy: 'relevance', limit }).map(row => row.id),
    orchestrator: async () => (await new SearchOrchestrator(
      sqlite, store, vectors, SEARCH_CONSTANTS.RECENCY_WINDOW_MS, Infinity,
    ).search(args)) as StrategySearchResult,
    manager: async () => (await new SearchManager(
      sqlite, store, vectors, {} as any, {} as any,
    ).search(args)) as unknown as { observations: Array<{ id: number }> },
  };
}

describe('weak keyword fusion votes', () => {
  it('does not let single-word any-term matches demote the semantic winner', async () => {
    const ids = save([
      ['Antenna tuning', 'Shortening the radiator moved the standing wave minimum toward a higher frequency.'],
      ['Warped platform', 'A warped print made every layer uneven.'],
      ['Stringy filament', 'Wet filament left strings on the print.'],
      ['Tape surface', 'Blue tape covered the print before the first layer.'],
    ]);
    const [target, ...decoys] = ids;
    const query = 'print bed adhesion leveling';
    const { keywordIds, orchestrator, manager } = searchFor(query, ids, ids);
    // The keyword leg was widened to rows sharing only "print"; the target
    // shares no word with the query.
    expect(keywordIds()).not.toContain(target);
    expect(keywordIds()).toEqual(decoys);

    const fused = await orchestrator();
    expect(fused.strategy).toBe('hybrid');
    expect(fused.results.observations[0].id).toBe(target);
    expect((await manager()).observations[0].id).toBe(target);
  });

  it('still lets a literal any-term match with several query words reach the first place', async () => {
    const ids = save([
      ['Antenna cable', 'Unrelated radio wiring notes.'],
      ['Weld joint', 'Weld tape held the sample after the pull test.'],
    ]);
    const [decoy, target] = ids;
    // "nickel" is absent everywhere, so FTS5 widens; the target matches
    // "weld" and "tape" while the first semantic row matches nothing.
    const query = 'weld tape nickel alloy';
    const { keywordIds, orchestrator } = searchFor(query, ids, [decoy, target]);
    expect(keywordIds()).toEqual([target]);
    const fused = await orchestrator();
    expect(fused.results.observations[0].id).toBe(target);
  });

  it('keeps a record that matches every query word at full fusion weight', async () => {
    const ids = save([
      ['Antenna cable', 'Unrelated radio wiring notes.'],
      ['Print bed adhesion', 'The print bed adhesion improved after cleaning the sheet.'],
    ]);
    const [decoy, target] = ids;
    const query = 'print bed adhesion';
    const { orchestrator } = searchFor(query, ids, [decoy, target]);
    const fused = await orchestrator();
    expect(fused.results.observations[0].id).toBe(target);
  });

  it('keeps the keyword order of a category search by meaning found nothing in', async () => {
    const ids = save([
      ['Nickel plating', 'Nickel nickel nickel.'],
      ['Weld tape', 'A long note about a weld and some tape, with many other words that make it a weaker keyword match than the short one.'],
    ]);
    const { keywordIds, orchestrator } = searchFor('weld tape nickel alloy', ids, []);
    expect((await orchestrator()).results.observations.map(row => row.id)).toEqual(keywordIds());
  });

  it('demotes any-word matches of a query made of short words', async () => {
    const ids = save([
      ['Antenna tuning', 'Shortening the radiator moved the standing wave minimum.'],
      ['Database', 'The db was slow.'],
    ]);
    const [target] = ids;
    const { orchestrator } = searchFor('go io db', ids, ids);
    expect((await orchestrator()).results.observations[0].id).toBe(target);
  });

  it('never lets a single shared word reorder rows found by meaning, however deep', async () => {
    const ids = save(Array.from({ length: 100 }, (_, index): [string, string] =>
      [`Record ${index}`, index === 99 ? 'Print notes.' : 'Unrelated wiring.']));
    const { keywordIds, orchestrator } = searchFor('print bed adhesion leveling', ids, ids);
    expect(keywordIds()).toEqual([ids[99]]);
    expect((await orchestrator()).results.observations.map(row => row.id)).toEqual(ids);
  });
});
