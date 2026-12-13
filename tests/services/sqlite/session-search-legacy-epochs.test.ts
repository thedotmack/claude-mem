import { afterEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';

const PROJECT = 'legacy-search-dates';
const OLD = Date.UTC(2023, 0, 1);
const MIDDLE = Date.UTC(2024, 5, 1);
const NEW = Date.UTC(2025, 8, 1);
let store: SessionStore;
afterEach(() => store?.close());

function fixture() {
  store = new SessionStore(':memory:');
  const sessionId = store.createSDKSession('content', PROJECT, 'prompt');
  store.ensureMemorySessionIdRegistered(sessionId, 'memory');
  // Rows restored from old exports retain seconds alongside current milliseconds.
  for (const [index, epoch] of [OLD, NEW / 1000, MIDDLE].entries()) {
    store.storeObservation('memory', PROJECT, {
      type: 'discovery', title: `tokenrefresh cache ${index}`, subtitle: null,
      narrative: '缓存 tokenrefresh', facts: [], concepts: [],
      files_read: ['src/cache.ts'], files_modified: [],
    }, index + 1, 0, epoch);
    store.storeSummary('memory', PROJECT, {
      request: `tokenrefresh cache ${index}`, investigated: '缓存 tokenrefresh',
      learned: null, completed: null, next_steps: null, notes: null,
      files_read: ['src/cache.ts'],
    }, index + 1, 0, epoch);
    store.db.prepare(`INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?)`).run(sessionId, 'content', index + 1,
        'tokenrefresh 缓存', new Date(epoch === NEW / 1000 ? NEW : epoch).toISOString(), epoch);
  }
  return new SessionSearch(store.db);
}
const ids = (rows: Array<{ id: number }>) => rows.map(row => row.id);

describe('keyword recall across historical timestamp units', () => {
  for (const query of [undefined, 'tokenrefresh', '缓存']) {
    it(`selects the true newest rows before pagination for ${query ?? 'filter-only'} recall`, () => {
      const search = fixture();
      const options = { project: PROJECT, orderBy: 'date_desc' as const, limit: 1 };
      expect(ids(search.searchObservations(query, options))).toEqual([2]);
      expect(ids(search.searchSessions(query, options))).toEqual([2]);
      expect(ids(search.searchUserPrompts(query, options))).toEqual([2]);
      expect(ids(search.searchObservations(query, { ...options, offset: 1 }))).toEqual([3]);
      expect(ids(search.searchSessions(query, { ...options, offset: 1 }))).toEqual([3]);
      expect(ids(search.searchUserPrompts(query, { ...options, offset: 1 }))).toEqual([3]);
    });

    it(`keeps a legacy row in its actual date range for ${query ?? 'filter-only'} recall`, () => {
      const search = fixture();
      const options = { project: PROJECT, dateRange: { start: NEW, end: NEW } };
      expect(ids(search.searchObservations(query, options))).toEqual([2]);
      expect(ids(search.searchSessions(query, options))).toEqual([2]);
      expect(ids(search.searchUserPrompts(query, options))).toEqual([2]);
    });
  }

  it('breaks equal prompt relevance scores by the actual creation time', () => {
    const search = fixture();
    expect(ids(search.searchUserPrompts('tokenrefresh', { project: PROJECT, limit: 1 }))).toEqual([2]);
  });

  for (const isFolder of [false, true]) {
    it(`keeps legacy ${isFolder ? 'folder' : 'file'} matches in range and in date order`, () => {
      const search = fixture();
      const path = isFolder ? 'src' : 'src/cache.ts';
      const result = search.findByFile(path, {
        project: PROJECT, isFolder, orderBy: 'date_desc', limit: 1,
      });
      expect(ids(result.observations)).toEqual([2]);
      expect(ids(result.sessions)).toEqual([2]);
      const filtered = search.findByFile(path, {
        project: PROJECT, isFolder, dateRange: { start: NEW, end: NEW },
      });
      expect(ids(filtered.observations)).toEqual([2]);
      expect(ids(filtered.sessions)).toEqual([2]);
    });
  }

  it('keeps normalized ordering when semantic file search has no ranked candidates', async () => {
    const search = fixture();
    const chroma = { queryChroma: async () => ({ ids: [], distances: [], metadatas: [] }) };
    const orchestrator = new SearchOrchestrator(search, store, chroma as any);
    const result = await orchestrator.findByFile('src/cache.ts', { project: PROJECT, limit: 3 });
    expect(ids(result.observations)).toEqual([2, 3, 1]);
    expect(result.usedChroma).toBe(false);
    expect(result.observations.map(row => row.created_at_epoch)).toEqual([NEW / 1000, MIDDLE, OLD]);
  });
});
