import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mock } from 'bun:test';
import express from 'express';

const source = (file: string) => resolve(import.meta.dir, '../../../src', file);
const dataDir = process.env.CLAUDE_MEM_DATA_DIR!;
const project = 'manual-source-scoping';
mock.module(source('services/integrations/GrokBotIndexWriter.ts'), () => ({ notifyGrokBotIndex() {} }));

const { SessionStore } = await import(source('services/sqlite/SessionStore.ts'));
const { SessionSearch } = await import(source('services/sqlite/SessionSearch.ts'));
const { VectorIndexer } = await import(source('services/vector/VectorIndexer.ts'));
const { sqliteVectorSearch } = await import('../../helpers/vector-search.js');
const { MemoryRoutes } = await import(source('services/worker/http/routes/MemoryRoutes.ts'));
const { SearchRoutes } = await import(source('services/worker/http/routes/SearchRoutes.ts'));
const { SearchManager } = await import(source('services/worker/SearchManager.ts'));
const { FormattingService } = await import(source('services/worker/FormattingService.ts'));
const { TimelineService } = await import(source('services/worker/TimelineService.ts'));
const { MemoryFileWatcher } = await import(source('services/memory/file-watcher.ts'));
const { parseMemoryWatchRoots } = await import(source('services/memory/config.ts'));
const { saveMemory } = await import(source('services/memory/save-memory.ts'));

const dbPath = join(dataDir, 'memory.db');
let indexer: InstanceType<typeof VectorIndexer> | undefined;
const store = new SessionStore(dbPath, {
  onSearchDocumentSaved: (kind, id) => indexer?.noteDocumentSaved(kind, id),
});
const search = new SessionSearch(store.db);
let embedded = 0;
indexer = new VectorIndexer(store.db, {
  async embedDocuments(texts) {
    embedded += texts.length;
    return texts.map(() => [Float32Array.of(1, 0)]);
  },
}, 'multilingual-e5-small', { debounceMs: 0 });
indexer.start();
const vectors = sqliteVectorSearch(store.db);
const dbManager = {
  getConnection: () => store.db, getSessionStore: () => store,
  getCloudSync: () => null, getChromaSync: () => null,
};
const app = express();
app.use(express.json());
new MemoryRoutes(dbManager as any, project).setupRoutes(app);
new SearchRoutes(new SearchManager(search, store, vectors, new FormattingService(), new TimelineService())).setupRoutes(app);
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
let watcher: InstanceType<typeof MemoryFileWatcher> | undefined;

try {
  if (process.argv[2] === 'watcher') {
    const root = join(dataDir, 'notes');
    mkdirSync(root);
    writeFileSync(join(root, 'release.md'), 'Use blue-green releases.');
    watcher = new MemoryFileWatcher(parseMemoryWatchRoots(JSON.stringify([
      { path: root, project, platformSource: ' Codex ' },
    ])), input => saveMemory(dbManager as any, project, input), 10);
    watcher.scan(0);
    watcher.scan(11);
    watcher.stop();
  } else {
    // Exercise source normalization and the existing omitted-source default.
    for (const platformSource of [' Codex ', 'cursor', undefined]) {
      const response = await fetch(`${baseUrl}/api/memory/save`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Use blue-green releases.', title: 'Release discipline', project,
          ...(platformSource ? { metadata: { platformSource } } : {}),
        }),
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json() as { success: boolean }).success, true);
    }
  }
  const expected = watcher ? 1 : 3;
  const deadline = performance.now() + 1_000;
  while (indexer.progress().indexed < expected || indexer.progress().running) {
    assert.ok(performance.now() < deadline, 'Saved documents must reach the vector index');
    await Bun.sleep(2);
  }
  const beforeReplay = embedded;
  if (watcher) {
    const root = join(dataDir, 'notes');
    const restarted = new MemoryFileWatcher([{ path: root, project, platformSource: 'codex' }],
      input => saveMemory(dbManager as any, project, input), 10);
    restarted.scan(20); restarted.scan(31); restarted.stop();
    await Bun.sleep(20);
    assert.equal(embedded, beforeReplay, 'Exact watcher replay must not re-index the note');
  }

  const rows = store.db.query(`SELECT o.id, o.narrative, s.platform_source FROM observations o
    JOIN sdk_sessions s ON o.memory_session_id = s.memory_session_id ORDER BY o.id`).all() as
    Array<{ id: number; narrative: string; platform_source: string }>;
  assert.equal(rows.length, watcher ? 1 : 3);
  // No keyword match can hide a missing semantic candidate through FTS fallback.
  assert.equal(search.searchObservations('deployment strategy', { project, platformSource: 'codex' }).length, 0);
  assert.deepEqual(indexer.progress(), { indexed: expected, total: expected, running: false });
  for (const row of rows) {
    const response = await fetch(`${baseUrl}/api/search?` + new URLSearchParams({
      query: 'deployment strategy', project, platformSource: row.platform_source, type: 'observations', format: 'json',
    }));
    assert.equal(response.status, 200);
    const result = await response.json() as { observations: Array<{ id: number; narrative: string }> };
    assert.deepEqual(result.observations.map(item => item.id), [row.id],
      `Source-scoped semantic search must retrieve only the saved ${row.platform_source} note`);
    assert.equal(result.observations[0].narrative, 'Use blue-green releases.');
  }
} finally {
  watcher?.stop();
  await indexer.stop();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  store.close();
}
// Reopen the actual SQLite file, rather than asserting only in-memory state.
const reopened = new SessionStore(dbPath);
const persisted = reopened.db.query(`SELECT count(*) AS n FROM observations o JOIN sdk_sessions s
  ON s.memory_session_id = o.memory_session_id WHERE s.platform_source = 'codex'`).get() as { n: number };
assert.equal(persisted.n, 1);
reopened.close();
