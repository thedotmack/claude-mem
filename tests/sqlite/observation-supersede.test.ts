import { afterEach, describe, expect, it } from 'bun:test';
import { onContextInvalidation, type ContextInvalidation } from '../../src/shared/context-invalidation.js';
import { queryObservationsNewest } from '../../src/services/context/ObservationCompiler.js';
import type { ContextConfig } from '../../src/services/context/types.js';
import { LATEST_SCHEMA_VERSION, readSchemaWriterStamp } from '../../src/services/sqlite/connection.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { getObservationsByFilePath } from '../../src/services/sqlite/observations/get.js';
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
  const config: ContextConfig = {
    totalObservationCount: 1, fullObservationCount: 0, sessionCount: 1,
    showReadTokens: false, showWorkTokens: false,
    observationTypes: new Set(['discovery']), observationConcepts: new Set(['how-it-works']),
    fullObservationField: 'narrative', showLastSummary: true,
    showLastMessage: false, mainAgentOnly: false,
  };
  it('returns a reversed decision to SessionStart and semantic search on a Tier-0 merge', async () => {
    const { store, search, add } = fixture();
    const title = 'Keep the cache on local disk';
    const old = add(title);
    const replacement = add('Move the cache to shared storage', ['gotcha']);
    expect(store.markObservationSuperseded(old, replacement)).toBe(true);
    insertTestVectors(store.db, 'observation', old, Float32Array.of(1, 0));
    const manager = new SearchManager(search, store, sqliteVectorSearch(store.db), new FormattingService(), new TimelineService());
    const semantic = async () => ids((await manager.search({
      query: 'unrelated', project: 'project', type: 'observations', format: 'json', excludeSuperseded: true,
    })).observations);
    const context = () => ids(queryObservationsNewest(store, config, { projects: ['project'], limit: 1 }));
    expect(context()).toEqual([]);
    expect(await semantic()).toEqual([]);

    const sid = store.createSDKSession('later', 'project', 'prompt');
    store.ensureMemorySessionIdRegistered(sid, 'later-memory');
    const previous = process.env.CLAUDE_MEM_DEDUP_ENABLED;
    try {
      process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
      const result = store.storeObservations('later-memory', 'project', [{
        type: 'discovery', title, subtitle: null, narrative: 'Local storage is required again.',
        facts: [], concepts: ['how-it-works'], files_read: [], files_modified: [],
      }], null);
      expect(result.observationIds).toEqual([old]);
      expect(result.mergedIntoExisting).toEqual([true]);
      expect(result.insertedObservationIds).toEqual([]);
      expect(result.restoredObservationIds).toEqual([old]);
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_MEM_DEDUP_ENABLED;
      else process.env.CLAUDE_MEM_DEDUP_ENABLED = previous;
    }
    expect(store.getObservationById(old)?.superseded_by).toBeNull();
    expect(context()).toEqual([old]);
    expect(await semantic()).toEqual([old]);
  });

  it('filters before the project and house limits and keeps explicit recall intact', () => {
    const { store, search, add } = fixture();
    const current = add('Cache retention 設定');
    const old = add('Cache eviction 設定');
    const replacement = add('Storage update', ['gotcha']);
    expect(store.markObservationSuperseded(old, replacement)).toBe(true);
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
  it('enforces the main-agent boundary and rejects replacements that were already superseded', () => {
    const { store, add } = fixture();
    const mainOld = add('Main decision A');
    const mainMid = add('Main decision B');
    const mainNew = add('Main decision C');
    // Overlapping pass: once C supersedes B, B's late answer must not supersede A.
    expect(store.markObservationSuperseded(mainMid, mainNew)).toBe(true);
    expect(store.markObservationSuperseded(mainOld, mainMid)).toBe(false);
    expect(store.getObservationById(mainOld)?.superseded_by).toBeNull();

    // Subagent rows carry BOTH agent_id and agent_type; they cannot retire main-agent rows.
    const sub1 = store.storeObservation('memory', 'project', {
      type: 'decision', title: 'Subagent old', subtitle: null, narrative: null,
      facts: [], concepts: [], files_read: [], files_modified: [],
      agent_id: 'sub-1', agent_type: 'research',
    }).id;
    const sub2 = store.storeObservation('memory', 'project', {
      type: 'decision', title: 'Subagent new', subtitle: null, narrative: null,
      facts: [], concepts: [], files_read: [], files_modified: [],
      agent_id: 'sub-2', agent_type: 'research',
    }).id;
    expect(ids(store.findSupersedeCandidates({
      project: 'project', excludeId: sub2, maxId: sub2, maxCreatedAtEpoch: Date.now() + 1000, isSubagent: true, limit: 10,
    }))).toEqual([sub1]);
    expect(store.markObservationSuperseded(mainOld, sub2)).toBe(false);
    expect(store.markObservationSuperseded(sub1, sub2)).toBe(true);

    // Main-agent rows cannot match subagent candidates either.
    const mainLatest = add('Main decision D');
    expect(ids(store.findSupersedeCandidates({
      project: 'project', excludeId: mainLatest, maxId: mainLatest, maxCreatedAtEpoch: Date.now() + 1000, isSubagent: false, limit: 10,
    }))).not.toContain(sub2);
    expect(store.markObservationSuperseded(sub2, mainLatest)).toBe(false);
  });

  it('never lets one tool retire a memory of another, in selection or the final write', () => {
    const { store, add } = fixture();
    const claude = add('Claude decision');
    const sid = store.createSDKSession('codex-content', 'project', 'prompt', undefined, 'codex');
    store.ensureMemorySessionIdRegistered(sid, 'codex-memory');
    const addCodex = (title: string) => store.storeObservation('codex-memory', 'project', {
      type: 'decision', title, subtitle: null, narrative: null, facts: [], concepts: [], files_read: [], files_modified: [],
    }).id;
    const codexOld = addCodex('Codex decision');
    const codexNew = addCodex('Newer Codex decision');
    expect(ids(store.findSupersedeCandidates({
      project: 'project', excludeId: codexNew, maxId: codexNew, maxCreatedAtEpoch: Date.now() + 1000, limit: 10,
    }))).toEqual([codexOld]);
    expect(store.markObservationSuperseded(claude, codexNew)).toBe(false);
    expect(store.markObservationSuperseded(codexOld, codexNew)).toBe(true);
    // A session saved before sources were recorded counts as Claude's.
    store.db.run("UPDATE sdk_sessions SET platform_source = '' WHERE memory_session_id = 'memory'");
    expect(store.markObservationSuperseded(claude, add('Newer Claude decision'))).toBe(true);
  });

  it('leaves replaced memories out of the history shown before a Read', () => {
    const { store } = fixture();
    const save = (title: string) => store.storeObservation('memory', 'project', {
      type: 'decision', title, subtitle: null, narrative: null, facts: [], concepts: [], files_read: ['src/a.ts'], files_modified: [],
    }).id;
    const old = save('Old rule');
    const current = save('Current rule');
    expect(ids(getObservationsByFilePath(store.db, 'src/a.ts')).sort()).toEqual([old, current]);
    expect(store.markObservationSuperseded(old, current)).toBe(true);
    expect(ids(getObservationsByFilePath(store.db, 'src/a.ts'))).toEqual([current]);
  });

  it('protects manual memories and security observations during selection and the final write', () => {
    const { store, add } = fixture();
    const sid = store.createSDKSession('manual', 'project', 'prompt');
    store.ensureMemorySessionIdRegistered(sid, 'manual-test');
    const manual = store.storeObservation('manual-test', 'project', {
      type: 'decision', title: 'Saved by hand', subtitle: null, narrative: null,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }).id;
    const protectedIds = [manual];
    for (const type of ['security_alert', 'security_note']) {
      const id = add(type);
      store.db.query('UPDATE observations SET type = ? WHERE id = ?').run(type, id);
      protectedIds.push(id);
    }
    const eligible = add('Previous policy');
    const newer = add('Current policy');
    expect(ids(store.findSupersedeCandidates({
      project: 'project', excludeId: newer, maxId: newer, maxCreatedAtEpoch: Date.now(), limit: 10,
    }))).toEqual([eligible]);
    for (const id of protectedIds) {
      expect(store.markObservationSuperseded(id, newer)).toBe(false);
      expect(store.getObservationById(id)?.superseded_by).toBeNull();
    }
  });

  it('reports a restored row only once across repeated exact retries', () => {
    const { store, add } = fixture();
    const title = 'Use the local cache';
    const old = add(title);
    expect(store.markObservationSuperseded(old, add('Disable caching'))).toBe(true);
    const row = { type: 'discovery', title, subtitle: null, narrative: null, facts: [],
      concepts: ['how-it-works'], files_read: [], files_modified: [] };
    const events: ContextInvalidation[] = [];
    const unsubscribe = onContextInvalidation(event => events.push(event));
    try {
      const result = store.storeObservations('memory', 'project', [row, row], null);
      expect(result.observationIds).toEqual([old, old]);
      expect(result.restoredObservationIds).toEqual([old]);
      expect(events).toEqual([{ reason: 'storeObservations', scope: { projects: ['project'] }, kind: 'removal' }]);
    } finally {
      unsubscribe();
    }
    expect(store.getObservationById(old)?.superseded_by).toBeNull();
  });

  it('pages replacements by normalized time and restores only the requested row', () => {
    const { store, add } = fixture();
    const first = add('First rule');
    const second = add('Second rule');
    const other = add('Other project rule');
    const replacement = add('Updated rule');
    for (const id of [first, second, other]) expect(store.markObservationSuperseded(id, replacement)).toBe(true);
    store.db.query("UPDATE observations SET project = 'other' WHERE id = ?").run(other);
    store.db.query('UPDATE observations SET created_at_epoch = ? WHERE id = ?')
      .run(Math.floor(Date.now() / 1000) + 60, first);
    expect(store.listSupersededObservations().total).toBe(3);
    const page = store.listSupersededObservations({ project: 'PROJECT', limit: 1 });
    expect(page.total).toBe(2);
    expect(ids(page.items)).toEqual([first]);
    expect(page.items[0].superseded_by_title).toBe('Updated rule');
    expect(ids(store.listSupersededObservations({ project: 'project', offset: 1 }).items)).toEqual([second]);
    expect(store.listSupersededObservations({ offset: 3 })).toEqual({ items: [], total: 3 });
    expect(store.restoreSupersededObservation(first)).toEqual({ found: true, restored: true, project: 'project' });
    expect(store.restoreSupersededObservation(first)).toEqual({ found: true, restored: false, project: 'project' });
    expect(store.restoreSupersededObservation(999)).toEqual({ found: false, restored: false, project: null });
    expect(ids(store.listSupersededObservations({ project: 'project' }).items)).toEqual([second]);
    expect(store.getObservationById(first)?.superseded_by).toBeNull();
  });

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
