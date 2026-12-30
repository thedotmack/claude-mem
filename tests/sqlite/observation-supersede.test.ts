import { afterEach, describe, expect, it } from 'bun:test';
import { queryObservationsNewest } from '../../src/services/context/ObservationCompiler.js';
import type { ContextConfig } from '../../src/services/context/types.js';
import { LATEST_SCHEMA_VERSION, readSchemaWriterStamp } from '../../src/services/sqlite/connection.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { SEARCH_CONSTANTS } from '../../src/services/worker/search/types.js';
import { insertTestVectors, sqliteVectorSearch } from '../helpers/vector-search.js';

const stores: SessionStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function fixture() {
  const store = new SessionStore(':memory:');
  stores.push(store);
  const search = new SessionSearch(store.db);
  const sid = store.createSDKSession('content', 'project', 'prompt');
  store.ensureMemorySessionIdRegistered(sid, 'memory');
  const start = Date.now() - 1000;
  let index = 0;
  const add = (title: string, concepts = ['how-it-works']) => store.storeObservation('memory', 'project', {
    type: 'discovery', title, subtitle: null, narrative: null, facts: [], concepts, files_read: [], files_modified: [],
  }, ++index, 0, start + index).id;
  return { store, search, add };
}

const ids = (rows: { id: number }[]) => rows.map(row => row.id);

describe('supersession in automatic context', () => {
  it('filters before the project and house limits and keeps explicit recall intact', () => {
    const { store, search, add } = fixture();
    const current = add('Cache retention 設定');
    const old = add('Cache eviction 設定');
    const replacement = add('Storage update', ['gotcha']);
    expect(store.markObservationSuperseded(old, replacement)).toBe(true);
    const config: ContextConfig = {
      totalObservationCount: 1, fullObservationCount: 0, sessionCount: 1,
      showReadTokens: false, showWorkTokens: false,
      observationTypes: new Set(['discovery']), observationConcepts: new Set(['how-it-works']),
      fullObservationField: 'narrative', showLastSummary: true,
      showLastMessage: false, mainAgentOnly: false,
    };
    for (const projects of [undefined, ['project']]) {
      expect(ids(queryObservationsNewest(store, config, { projects, limit: 1 }))).toEqual([current]);
    }
    const filters = { project: 'project', concepts: ['how-it-works'], orderBy: 'date_desc' as const };
    expect(ids(store.getObservationsByIds([old]))).toEqual([old]);
    expect(ids(search.searchObservations('cache', filters))).toEqual([old, current]);
    const injection = { ...filters, excludeSuperseded: true, limit: 1 };
    for (const query of [undefined, 'cache', '設定']) {
      expect(ids(search.searchObservations(query, injection))).toEqual([current]);
    }
    const widened = search.searchObservationsWithMatch('cache nonexistent missing', injection);
    expect(widened.widened).toBe(true);
    expect(ids(widened.rows)).toEqual([current]);
  });

  it('excludes stale hits before vector top-K and from hybrid keyword supplementation', async () => {
    const { store, search, add } = fixture();
    const stale = Array.from({ length: SEARCH_CONSTANTS.SEMANTIC_LEG_CANDIDATES }, (_, i) => add(`obsolete ${i}`));
    const current = add('current');
    for (const id of stale) {
      expect(store.markObservationSuperseded(id, current)).toBe(true);
      insertTestVectors(store.db, 'observation', id, Float32Array.of(1, 0));
    }
    insertTestVectors(store.db, 'observation', current, Float32Array.of(0.96, 0.28));
    const manager = new SearchManager(search, store, sqliteVectorSearch(store.db), new FormattingService(), new TimelineService());
    const args = { project: 'project', type: 'observations', format: 'json', excludeSuperseded: true };
    const vector = await manager.search({ ...args, query: 'unrelated', limit: 1 });
    expect(ids(vector.observations)).toEqual([current]);
    const hybrid = await manager.search({ ...args, query: 'obsolete', limit: 5 });
    expect(ids(hybrid.observations)).toEqual([current]);
  });

  it('rechecks supersession if an observation changes while embedding the query', async () => {
    const { store, search, add } = fixture();
    const old = add('obsolete');
    const current = add('current');
    insertTestVectors(store.db, 'observation', old, Float32Array.of(1, 0));
    const vectors = sqliteVectorSearch(store.db, async () => {
      store.markObservationSuperseded(old, current);
      return Float32Array.of(1, 0);
    });
    const manager = new SearchManager(search, store, vectors, new FormattingService(), new TimelineService());
    const result = await manager.search({
      query: 'unrelated', project: 'project', type: 'observations', format: 'json', excludeSuperseded: true,
    });
    expect(result.observations).toEqual([]);
    expect(ids(store.getObservationsByIds([old]))).toEqual([old]);
  });
});

describe('device-local observation replacements', () => {
  it('adds a nullable pointer and partial index without raising the writer version', () => {
    const { store: { db } } = fixture();
    expect(LATEST_SCHEMA_VERSION).toBe(81);
    expect(readSchemaWriterStamp(db)).toBe(81);
    expect(db.query("SELECT type, [notnull] FROM pragma_table_info('observations') WHERE name = 'superseded_by'").get())
      .toEqual({ type: 'INTEGER', notnull: 0 });
    expect(db.query("SELECT partial FROM pragma_index_list('observations') WHERE name = 'idx_observations_superseded_by'").get())
      .toEqual({ partial: 1 });
  });

  it('only lets the first forward link win and clears it when the replacement disappears', () => {
    const { store, add } = fixture();
    const older = add('Use a single cache');
    const newer = add('Partition the cache');
    const next = add('Remove caching');
    expect(store.markObservationSuperseded(older, older)).toBe(false);
    expect(store.markObservationSuperseded(newer, older)).toBe(false);
    expect(store.markObservationSuperseded(older, newer)).toBe(true);
    expect(store.markObservationSuperseded(older, next)).toBe(false);
    expect(store.getObservationById(older)?.superseded_by).toBe(newer);
    store.db.query('DELETE FROM observations WHERE id = ?').run(newer);
    expect(store.getObservationById(older)?.superseded_by).toBeNull();
    expect(store.markObservationSuperseded(older, newer)).toBe(false);
  });

  it('rechecks branch and project at write time after a candidate changes scope', () => {
    const { store, add } = fixture();
    const old = add('Previous constraint');
    const replacement = add('New constraint');
    store.db.query("UPDATE observations SET branch = 'feature' WHERE id = ?").run(replacement);
    expect(store.markObservationSuperseded(old, replacement)).toBe(false);
    store.db.query("UPDATE observations SET branch = NULL, project = 'another' WHERE id = ?").run(replacement);
    expect(store.markObservationSuperseded(old, replacement)).toBe(false);
    expect(store.getObservationById(old)?.superseded_by).toBeNull();
  });

  it('ranks shared files first and checks both insertion order and normalized time', () => {
    const { store, add } = fixture();
    const shared = add('Previous config');
    const recent = add('Recent config');
    const future = add('Future config');
    const current = add('Updated config');
    add('Later insertion');
    store.db.query('INSERT INTO observation_files VALUES (?, ?)').run('app.ts', shared);
    store.db.query('UPDATE observations SET created_at_epoch = ? WHERE id = ?')
      .run(Math.floor(Date.now() / 1000) + 3600, future);
    const input = { project: 'PROJECT', excludeId: current, maxId: current, maxCreatedAtEpoch: Date.now(),
      filesModified: ['app.ts'], limit: 1 };
    expect(ids(store.findSupersedeCandidates(input))).toEqual([shared]);
    expect(ids(store.findSupersedeCandidates({ ...input, limit: 10 }))).toEqual([shared, recent]);
    store.markObservationSuperseded(shared, current);
    expect(ids(store.findSupersedeCandidates(input))).toEqual([recent]);
    expect(store.findSupersedeCandidates({ ...input, branch: 'main' })).toEqual([]);
  });
});
