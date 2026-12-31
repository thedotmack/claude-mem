import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { CorpusBuilder } from '../../../src/services/worker/knowledge/CorpusBuilder.js';
import { AppError } from '../../../src/services/server/ErrorHandler.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';

// Each SessionSearch leg returns [] when none of the filters apply to it, so a filter-only
// search like obs_type-only no longer 400s on the sessions/prompts legs. The request as a
// whole still needs a query or at least one filter: that check lives at the request boundary.
describe('search request boundary', () => {
  let db: Database;
  let store: SessionStore;
  let manager: SearchManager;

  beforeEach(() => {
    db = new Database(':memory:');
    store = new SessionStore(db);
    const search = new SessionSearch(db);
    manager = new SearchManager(search, store, null, new FormattingService(), new TimelineService());

    const sdkId = store.createSDKSession('boundary-content', 'boundary-project', 'prompt');
    store.ensureMemorySessionIdRegistered(sdkId, 'boundary-mem');
    store.storeObservation('boundary-mem', 'boundary-project', {
      type: 'bugfix',
      title: 'Fixed the flaky boundary',
      subtitle: null,
      facts: [],
      narrative: 'a bugfix narrative',
      concepts: ['gotcha'],
      files_read: [],
      files_modified: [],
    }, 1);
  });

  afterEach(() => {
    db.close();
  });

  async function expectInvalidSearchRequest(run: () => Promise<unknown>): Promise<void> {
    const error = await run().then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(400);
    expect((error as AppError).code).toBe('INVALID_SEARCH_REQUEST');
  }

  it('returns observations for an obs_type-only search with no project', async () => {
    const result = await manager.search({ obs_type: 'bugfix', format: 'json' });
    expect(result.observations.map((o: { title: string }) => o.title)).toEqual(['Fixed the flaky boundary']);
    expect(result.sessions).toEqual([]);
    expect(result.prompts).toEqual([]);
  });

  it('returns observations for a concepts-only search with no project', async () => {
    const result = await manager.search({ concepts: 'gotcha', format: 'json' });
    expect(result.observations.map((o: { title: string }) => o.title)).toEqual(['Fixed the flaky boundary']);
  });

  it('finds a type, concept or category written with capitals or in the singular', async () => {
    const titles = async (args: Record<string, unknown>) =>
      (await manager.search({ query: 'flaky', format: 'json', ...args })).observations.map((o: { title: string }) => o.title);
    for (const args of [
      { obs_type: 'BugFix' }, { type: 'BugFix' }, { type: 'Decision,Bugfix' }, { concepts: 'Gotcha' },
      { type: 'observation' }, { type: 'Observations' }, { type: 'observation,session' },
    ]) expect(await titles(args)).toEqual(['Fixed the flaky boundary']);
    expect(await titles({ type: 'Session' })).toEqual([]);

    // A custom mode's own spelling still matches.
    store.storeObservation('boundary-mem', 'boundary-project', {
      type: 'ADR', title: 'A flaky choice', subtitle: null, facts: [], narrative: '', concepts: ['API'], files_read: [], files_modified: [],
    }, 1);
    expect(await titles({ obs_type: 'ADR' })).toEqual(['A flaky choice']);
    expect(await titles({ concepts: 'API' })).toEqual(['A flaky choice']);
  });

  it('leaves summaries and prompts out of a concepts search, which cannot filter them', async () => {
    ModeManager.getInstance().loadMode('code');
    const sdkId = store.createSDKSession('boundary-content', 'boundary-project', 'prompt');
    store.saveUserPrompt('boundary-content', 1, 'fix the flaky boundary', sdkId);
    store.storeSummary('boundary-mem', 'boundary-project', {
      request: 'Fix the flaky boundary', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1);

    for (const query of [undefined, 'flaky']) {
      const result = await manager.search({ query, concepts: 'gotcha', project: 'boundary-project', format: 'json' });
      expect(result.observations.map((o: { title: string }) => o.title)).toEqual(['Fixed the flaky boundary']);
      expect(result.sessions).toEqual([]);
      expect(result.prompts).toEqual([]);
    }
    const none = await manager.search({ concepts: 'no-such-concept', project: 'boundary-project' });
    expect(none.content[0].text.split('\n')[0]).toBe('No results found matching ""');
    // An explicit category still selects what is searched.
    const sessions = await manager.search({ type: 'sessions', concepts: 'gotcha', project: 'boundary-project', format: 'json' });
    expect(sessions.sessions).toHaveLength(1);
  });

  it('leaves prompts out of a files search, which cannot filter them', async () => {
    ModeManager.getInstance().loadMode('code');
    const sdkId = store.createSDKSession('boundary-content', 'boundary-project', 'prompt');
    store.saveUserPrompt('boundary-content', 1, 'fix the flaky payment', sdkId);
    store.storeObservations('boundary-mem', 'boundary-project', [{
      type: 'bugfix', title: 'Fixed the flaky payment', subtitle: '', narrative: 'payment', facts: [], concepts: [],
      files_read: [], files_modified: ['src/pay.ts'],
    }], {
      request: 'Fix the flaky payment', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1);

    for (const query of [undefined, 'flaky']) {
      const result = await manager.search({ query, files: 'src/pay.ts', project: 'boundary-project', format: 'json' });
      expect(result.observations.map((o: { title: string }) => o.title)).toEqual(['Fixed the flaky payment']);
      // Summaries carry their session's files, so they stay.
      expect(result.sessions).toHaveLength(1);
      expect(result.prompts).toEqual([]);
    }
    const none = await manager.search({ files: 'src/nope.ts', project: 'boundary-project' });
    expect(none.content[0].text.split('\n')[0]).toBe('No results found matching ""');
  });

  // GET /api/search and the MCP search tool pass no `query` for a filter-only search.
  it('prints a filter-only search like an empty query, not as the word "undefined"', async () => {
    ModeManager.getInstance().loadMode('code');
    const header = async (result: Promise<{ content: Array<{ text: string }> }>) => (await result).content[0].text.split('\n')[0];

    expect(await header(manager.search({ obs_type: 'bugfix' }))).toBe('Found 1 result(s) matching "" (1 obs, 0 sessions, 0 prompts)');
    expect(await header(manager.search({ obs_type: 'refactor' }))).toBe('No results found matching ""');
    expect(await header(manager.searchObservations({ type: 'bugfix' }))).toBe('Found 1 observation(s) matching ""');
    expect(await header(manager.searchObservations({ type: 'refactor' }))).toBe('No observations found matching ""');
  });

  it('rejects a search with no query and no filter with a 400', async () => {
    await expectInvalidSearchRequest(() => manager.search({ format: 'json' }));
  });

  it('treats a category-only type as no filter', async () => {
    await expectInvalidSearchRequest(() => manager.search({ type: 'observations', format: 'json' }));
  });

  it('rejects an orchestrator search with no query and no filter with a 400', async () => {
    await expectInvalidSearchRequest(() => manager.getOrchestrator().search({ limit: 5 }));
  });

  it('returns rows from an orchestrator search filtered only by obs_type', async () => {
    const result = await manager.getOrchestrator().search({ obs_type: 'bugfix' });
    expect(result.results.observations.map(o => o.title)).toEqual(['Fixed the flaky boundary']);
  });

  it('refuses to build a corpus from an empty filter instead of writing an empty corpus', async () => {
    const writes: unknown[] = [];
    const builder = new CorpusBuilder(store, manager.getOrchestrator(), { write: (corpus: unknown) => writes.push(corpus) } as any);

    await expectInvalidSearchRequest(() => builder.build('everything', '', {}));
    expect(writes).toEqual([]);
  });
});
