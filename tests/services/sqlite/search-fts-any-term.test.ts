import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { TOP_OF_MIND_PROJECT } from '../../../src/services/work-view/top-of-mind-lists.mjs';

// buildFTSMatchQuery joins every query token with AND (#4130), which keeps keyword queries precise. A
// natural-language question almost never has every one of its words in one row, so that form matches nothing.
// When neither the AND form nor the substring fallback matches, the search widens to any term, ranked by bm25.
describe('FTS5 any-term fallback for queries no row fully matches', () => {
  let store: SessionStore;
  let search: SessionSearch;

  function seedObservation(sessionId: string, title: string, narrative: string): void {
    const sdkId = store.createSDKSession(sessionId, 'proj', 'prompt');
    store.ensureMemorySessionIdRegistered(sdkId, `${sessionId}-mem`);
    store.storeObservation(`${sessionId}-mem`, 'proj', {
      type: 'discovery',
      title,
      subtitle: null,
      facts: [],
      narrative,
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 1);
  }

  function seedSummary(memorySessionId: string, request: string): void {
    const sdkId = store.createSDKSession(`${memorySessionId}-raw`, 'proj', 'prompt');
    store.ensureMemorySessionIdRegistered(sdkId, memorySessionId);
    store.importSessionSummary({
      memory_session_id: memorySessionId,
      project: 'proj',
      request,
      investigated: null,
      learned: null,
      completed: null,
      next_steps: null,
      files_read: null,
      files_edited: null,
      notes: null,
      prompt_number: 1,
      discovery_tokens: 0,
      created_at: new Date(1_700_000_000_000).toISOString(),
      created_at_epoch: 1_700_000_000_000,
    });
  }

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
    seedObservation('retry', 'Payment retry limit raised', 'The charge retry limit went from three to five after the outage');
    seedObservation('retry-only', 'Retry backoff', 'Exponential backoff between attempts');
    seedObservation('auth', 'Login token lifetime', 'Access tokens now expire after eight days');
    seedObservation('glued', 'payload解析 retry重试 limit限制', 'mixed-script note');
    seedSummary('sum-retry', 'Raise the payment retry limit after the outage');
    seedSummary('sum-retry-only', 'Retry policy review');
    seedSummary('sum-glued', 'payload解析 retry重试 limit限制');
    seedSummary('sum-auth', 'Shorten the login token lifetime');
  });

  afterEach(() => {
    store.close();
  });

  it('answers a natural-language question whose words never all appear in one observation', () => {
    const results = search.searchObservations('when did we change the payment retry limit', { project: 'proj' });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].title).toBe('Payment retry limit raised');
  });

  it('prefers a complete substring match to a partial any-term match (Latin glued to ideographs)', () => {
    expect(search.searchObservations('payload retry limit', { project: 'proj' }).map(r => r.title))
      .toEqual(['payload解析 retry重试 limit限制']);
    expect(search.searchSessions('payload retry limit', { project: 'proj' }).map(r => r.request))
      .toEqual(['payload解析 retry重试 limit限制']);
  });

  it('does not widen a single-token query', () => {
    expect(search.searchObservations('nonexistentterm', { project: 'proj' })).toEqual([]);
  });

  it('keeps a two-term keyword query strict even when one of its terms matches (#4130)', () => {
    expect(search.searchObservations('outage dashboards', { project: 'proj' })).toEqual([]);
  });

  it('answers a natural-language question over session summaries the same way', () => {
    const results = search.searchSessions('why did we raise the payment retry limit', { project: 'proj' });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].request).toBe('Raise the payment retry limit after the outage');
  });

  it('pages the widened results and keeps a page past the end empty', () => {
    const question = 'when did the payment retry limit and backoff change';
    const all = search.searchObservations(question, { project: 'proj' });
    expect(all.length).toBe(2);
    const second = search.searchObservations(question, { project: 'proj', limit: 1, offset: 1 });
    expect(second.map(r => r.id)).toEqual([all[1].id]);
    expect(search.searchObservations(question, { project: 'proj', limit: 1, offset: 5 })).toEqual([]);
  });

  it.each(['observations', 'summaries'] as const)('pages equally ranked %s by descending id in the viewer fallback', kind => {
    for (const session of ['tie-first', 'tie-second']) {
      if (kind === 'observations') {
        seedObservation(session, 'backpressure', 'Limit pending work');
      } else {
        seedSummary(`${session}-mem`, 'Limit backpressure');
      }
    }

    const page = (offset: number) => {
      const query = 'explain backpressure controls';
      const options = { viewerSearch: true, limit: 1, offset };
      return kind === 'observations' ? search.searchObservations(query, options) : search.searchSessions(query, options);
    };
    expect([...page(0), ...page(1)].map(row => row.memory_session_id)).toEqual(['tie-second-mem', 'tie-first-mem']);
  });

  it('does not take a word for common because searches for it found nothing', () => {
    const titles = () => search.searchObservations('login outage dashboards', { project: 'proj' }).map(r => r.title).sort();
    expect(titles()).toEqual(['Login token lifetime', 'Payment retry limit raised']);
    // Top of mind stores one such observation for each memory search that found nothing.
    const sdkId = store.createSDKSession('misses', TOP_OF_MIND_PROJECT, 'prompt');
    store.ensureMemorySessionIdRegistered(sdkId, 'misses-mem');
    for (let i = 0; i < 4; i++) {
      store.storeObservation('misses-mem', TOP_OF_MIND_PROJECT, {
        type: 'top_of_mind',
        title: 'Top of mind: miss outage',
        subtitle: null,
        facts: [],
        narrative: `A prompt asked for a job no how-to node covers: outage ${i}`,
        concepts: [],
        files_read: [],
        files_modified: [],
      }, 1);
    }
    expect(titles()).toEqual(['Login token lifetime', 'Payment retry limit raised']);
  });

  it('respects the project filter when widening', () => {
    expect(search.searchObservations('when did we change the payment retry limit', { project: 'other' })).toEqual([]);
  });
});
