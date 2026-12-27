// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { PaginationHelper } from '../../../src/services/worker/PaginationHelper.js';
import { listDocumentsMissingVectors } from '../../../src/services/sqlite/search-vectors.js';
import { searchProjectScopeSql } from '../../../src/services/sqlite/search-project-scope.js';
import { shouldEmitProjectRow } from '../../../src/shared/should-track-project.js';
import { HIDDEN_DISPLAY_PROJECTS } from '../../../src/shared/hidden-projects.js';
import { OBSERVER_SESSIONS_PROJECT } from '../../../src/shared/paths.js';
import { TOP_OF_MIND_PROJECT, markTopOfMind } from '../../../src/services/top-of-mind/top-of-mind.js';

const NOW = Date.parse('2026-12-27T00:00:00Z');

describe('top of mind records stay out of display, search, lists and the vector index', () => {
  let store: SessionStore;
  let ordinaryId: number;
  let markId: number;

  beforeEach(() => {
    store = new SessionStore(':memory:', { syncOpsEnabled: false });
    store.setLocalSyncDeviceId('device-a');
    const session = store.createSDKSession('content-1', 'proj', 'ask', undefined, 'claude');
    store.ensureMemorySessionIdRegistered(session, 'memory-1');
    ordinaryId = store.storeObservation('memory-1', 'proj', {
      type: 'discovery', title: 'Release videos', subtitle: null, narrative: 'Release videos come from the zebracorn script',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, NOW - 1000).id;
    const marked = markTopOfMind(store, { observation: ordinaryId, kind: 'tool', text: 'Release videos: the zebracorn script' }, NOW);
    if (!marked.ok || marked.observationId === null) throw new Error('mark failed');
    markId = marked.observationId;
  });
  afterEach(() => store.close());

  it('names both hidden projects once', () => {
    expect([...HIDDEN_DISPLAY_PROJECTS]).toEqual([OBSERVER_SESSIONS_PROJECT, TOP_OF_MIND_PROJECT]);
  });

  it('leaves them out of viewer search and unscoped MCP search, and keeps the observer project viewer-only', () => {
    const search = new SessionSearch(store.db);
    const unscoped = search.searchObservations('zebracorn', {}).map(row => row.id);
    expect(unscoped).toContain(ordinaryId);
    expect(unscoped).not.toContain(markId);
    const viewer = search.searchObservations('zebracorn', { viewerSearch: true }).map(row => row.id);
    expect(viewer).toContain(ordinaryId);
    expect(viewer).not.toContain(markId);
    expect(searchProjectScopeSql('o', {}, { includeMerged: true })).toEqual({ sql: 'o.project != ?', params: [TOP_OF_MIND_PROJECT] });
    expect(searchProjectScopeSql('o', { viewerSearch: true }, { includeMerged: true }))
      .toEqual({ sql: 'o.project NOT IN (?, ?)', params: [OBSERVER_SESSIONS_PROJECT, TOP_OF_MIND_PROJECT] });
    expect(searchProjectScopeSql('o', { defaultExclusion: false }, { includeMerged: true })).toBeUndefined();
  });

  it('still needs a criterion for a search with no query and no filters', () => {
    expect(new SessionSearch(store.db).searchObservations(undefined, {})).toEqual([]);
  });

  it('leaves them out of project lists, catalogs and the viewer timeline', () => {
    expect(store.getAllProjects()).not.toContain(TOP_OF_MIND_PROJECT);
    expect(store.getAllProjects()).toContain('proj');
    expect(JSON.stringify(store.getProjectCatalog())).not.toContain(TOP_OF_MIND_PROJECT);
    expect(store.getSessionCatalog().sessions.map(row => row.project)).not.toContain(TOP_OF_MIND_PROJECT);
    const feed = new PaginationHelper({ getSessionStore: () => store } as never).getObservations(0, 50);
    const ids = feed.items.map(item => item.id);
    expect(ids).toContain(ordinaryId);
    expect(ids).not.toContain(markId);
  });

  it('keeps them out of the live broadcast and the exports', () => {
    expect(shouldEmitProjectRow(TOP_OF_MIND_PROJECT)).toBe(false);
    expect(shouldEmitProjectRow(OBSERVER_SESSIONS_PROJECT)).toBe(false);
    expect(shouldEmitProjectRow('proj')).toBe(true);
  });

  it('never lists them for embedding', () => {
    const missing = listDocumentsMissingVectors(store.db, 'test-model', 100).filter(doc => doc.kind === 'observation').map(doc => doc.id);
    expect(missing).toContain(ordinaryId);
    expect(missing).not.toContain(markId);
  });

  it('still opens one by id', () => {
    expect(store.getObservationsByIds([markId]).map(row => row.id)).toEqual([markId]);
  });
});
