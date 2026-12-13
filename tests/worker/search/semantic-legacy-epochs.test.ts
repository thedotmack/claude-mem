import { afterEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { ChromaSearchStrategy } from '../../../src/services/worker/search/strategies/ChromaSearchStrategy.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';

const PROJECT = 'semantic-legacy-dates';
const OLD = Date.UTC(2023, 0, 1);
const MIDDLE = Date.UTC(2024, 5, 1);
const NEW = Date.UTC(2025, 8, 1);
const CATEGORIES = ['observations', 'sessions', 'prompts'] as const;
let store: SessionStore;
afterEach(() => store?.close());

function fixture(epochs = [OLD, NEW / 1000, MIDDLE], semanticIds = [1, 2, 3]) {
  ModeManager.getInstance().loadMode('code');
  store = new SessionStore(':memory:');
  const sid = store.createSDKSession('content', PROJECT, 'ask');
  store.ensureMemorySessionIdRegistered(sid, 'memory');
  for (const [index, epoch] of epochs.entries()) {
    store.storeObservation('memory', PROJECT, {
      type: 'discovery', title: `tokenrefresh ${index + 1}`, subtitle: null,
      narrative: null, facts: [], concepts: [], files_read: [], files_modified: [],
    }, index + 1, 0, epoch);
    store.storeSummary('memory', PROJECT, {
      request: `tokenrefresh ${index + 1}`, investigated: null, learned: null,
      completed: null, next_steps: null, notes: null,
    }, index + 1, 0, epoch);
    store.db.prepare(`INSERT INTO user_prompts
      (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
      VALUES (?, ?, ?, ?, ?, ?)`).run(sid, 'content', index + 1,
        `tokenrefresh ${index + 1}`, new Date(epoch < 1e12 ? epoch * 1000 : epoch).toISOString(), epoch);
  }
  const chroma = Object.create(ChromaSync.prototype) as ChromaSync;
  chroma.queryChroma = async () => {
    const docs = semanticIds.flatMap(id => ['observation', 'session_summary', 'user_prompt'].map(doc_type => ({
      id, metadata: { sqlite_id: id, doc_type, project: PROJECT, created_at_epoch: epochs[id - 1] },
    })));
    return { ids: docs.map(row => row.id), distances: docs.map(() => 0.1), metadatas: docs.map(row => row.metadata) };
  };
  const search = new SessionSearch(store.db);
  const manager = new SearchManager(search, store, chroma, new FormattingService(), new TimelineService());
  return { chroma, search, manager };
}

describe('semantic recall across historical timestamp units', () => {
  for (const pipeline of ['strategy', 'orchestrator', 'manager'] as const) {
    it(`filters and pages semantic-only matches by their actual dates through ${pipeline}`, async () => {
      const { chroma, manager } = fixture();
      const search = async (options: Record<string, unknown>) => {
        const args = { query: 'semantic-only-needle', project: PROJECT, ...options };
        return pipeline === 'manager' ? manager.search({ ...args, format: 'json' })
          : pipeline === 'orchestrator' ? (await manager.getOrchestrator().search(args)).results
            : (await new ChromaSearchStrategy(chroma, store).search(args)).results;
      };
      const newest = await search({ dateRange: {}, orderBy: 'date_desc', limit: 1 });
      const second = await search({ dateRange: {}, orderBy: 'date_desc', limit: 1, offset: 1 });
      const exact = await search({ dateRange: { start: NEW, end: NEW }, orderBy: 'relevance' });
      for (const category of CATEGORIES) {
        expect(newest[category].map((row: { id: number }) => row.id)).toEqual([2]);
        expect(second[category].map((row: { id: number }) => row.id)).toEqual([3]);
        expect(exact[category].map((row: { id: number }) => row.id)).toEqual([2]);
      }
    });
  }

  it('keeps recent seconds rows in the implicit semantic window', async () => {
    const now = Math.floor(Date.now() / 1000) * 1000;
    const { chroma } = fixture([now - 120 * 86_400_000, now / 1000, now - 60_000]);
    const result = await new ChromaSearchStrategy(chroma, store).search({
      query: 'semantic-only-needle', project: PROJECT, orderBy: 'date_desc', limit: 1,
    });
    for (const category of CATEGORIES) expect(result.results[category].map(row => row.id)).toEqual([2]);
  });

  it('preserves the newest keyword match when combining it with older semantic matches', async () => {
    const { manager } = fixture(undefined, [1]);
    const result = await manager.search({
      query: 'tokenrefresh', project: PROJECT, dateRange: {}, orderBy: 'date_desc', limit: 1, format: 'json',
    });
    for (const category of CATEGORIES) expect(result[category].map((row: { id: number }) => row.id)).toEqual([2]);
  });

  it('orders keyword supplementation at the semantic work cap by actual date', async () => {
    const { search, manager } = fixture();
    const options = { project: PROJECT, dateRange: {}, orderBy: 'date_desc' as const, limit: 2 };
    const oldest = { limit: 1, orderBy: 'date_asc' as const, project: PROJECT };
    const result = await manager.getOrchestrator().supplementEmptyCategories({ query: 'tokenrefresh', ...options }, {
      results: {
        observations: search.searchObservations(undefined, oldest),
        sessions: search.searchSessions(undefined, oldest),
        prompts: search.searchUserPrompts(undefined, oldest),
      },
      usedChroma: true, strategy: 'chroma', semanticBudgetReached: true,
    });
    for (const category of CATEGORIES) expect(result.results[category].map(row => row.id)).toEqual([2, 3]);
  });

  for (const interactive of [false, true]) {
    it(`keeps a recent seconds row eligible as a timeline anchor, interactive=${interactive}`, async () => {
      const now = Math.floor(Date.now() / 1000) * 1000;
      const { manager } = fixture([now - 120 * 86_400_000, now / 1000, now - 60_000]);
      const result = interactive
        ? await manager.getTimelineByQuery({ query: 'semantic-only-needle', project: PROJECT, mode: 'interactive', limit: 1 })
        : await manager.timeline({ query: 'semantic-only-needle', project: PROJECT });
      expect(result.content[0].text).toContain(interactive ? ' - ID: 2' : '**Anchor:** Observation #2 - tokenrefresh 2');
    });
  }
});
