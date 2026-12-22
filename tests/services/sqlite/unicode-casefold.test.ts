import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';

describe('Unicode case folding in memory search', () => {
  let store: SessionStore;
  let search: SessionSearch;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
    const sessionDbId = store.createSDKSession('content-1', 'proj', 'seed');
    store.ensureMemorySessionIdRegistered(sessionDbId, 'memory-1');
    store.saveUserPrompt('content-1', 1, 'Ошибка Привет при сборке ÉCOLE Über');
    store.storeObservation('memory-1', 'proj', {
      type: 'bugfix',
      title: 'ÉCOLE优先 notes',
      subtitle: null,
      facts: [],
      narrative: null,
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 1);
  });

  afterEach(() => {
    store.close();
  });

  it('folds prompt text for relevance and date order', () => {
    for (const orderBy of ['relevance', 'date_desc'] as const) {
      for (const query of ['привет', 'école', 'über']) {
        expect(search.searchUserPrompts(query, { project: 'proj', orderBy })).toHaveLength(1);
      }
    }
  });

  it('folds the observation substring path', () => {
    expect(search.searchObservations('école优先', { project: 'proj' }).map(row => row.title))
      .toEqual(['ÉCOLE优先 notes']);
  });
});
