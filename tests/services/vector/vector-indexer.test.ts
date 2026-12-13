import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { countQuarantinedDocuments, loadVectorMatrix } from '../../../src/services/sqlite/search-vectors.js';
import { createMeaningSearchIndex, VectorIndexer } from '../../../src/services/vector/VectorIndexer.js';
import { textHash } from '../../../src/services/vector/search-documents.js';
import { EmbeddingHostError, EmbeddingService } from '../../../src/services/vector/EmbeddingService.js';

const model = 'multilingual-e5-small';
const nextModel = 'granite-embedding-97m-multilingual-r2';
let store: SessionStore;
let indexer: VectorIndexer | undefined;
let session: number;

beforeEach(() => {
  store = new SessionStore(':memory:', { onSearchDocumentSaved: () => indexer?.noteDocumentsChanged() });
  session = store.createSDKSession('content', 'project', 'first prompt');
  store.ensureMemorySessionIdRegistered(session, 'memory');
});

afterEach(async () => {
  await indexer?.stop();
  indexer = undefined;
  store.close();
});

const seedObservation = (title: string, narrative: string) => store.storeObservation('memory', 'project', {
  type: 'discovery', title, subtitle: null, narrative, facts: [], concepts: [], files_read: [], files_modified: [],
}, 1).id;

function fakeEmbeddings() {
  const seen: string[] = [];
  return {
    seen,
    async embedDocuments(texts: string[]) {
      seen.push(...texts);
      return texts.map(text => [text.includes('updated') ? Float32Array.of(0, 1) : Float32Array.of(1, 0)]);
    },
  };
}

async function waitFor(condition: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!condition()) {
    if (performance.now() >= deadline) throw new Error('Vector index did not reach the expected state');
    await Bun.sleep(2);
  }
}

it('backfills nonempty observations, summaries and prompts in bounded batches', async () => {
  seedObservation('Title', 'Body');
  store.storeSummary('memory', 'project', {
    request: 'Request', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
  });
  store.saveUserPrompt('content', 1, 'Prompt', session);
  store.db.run("UPDATE sdk_sessions SET user_prompt = '' WHERE id = ?", [session]);
  store.storeSummary('memory', 'project', {
    request: '　', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
  });
  const embeddings = fakeEmbeddings();
  indexer = new VectorIndexer(store.db, embeddings, model, { batchSize: 1 });
  indexer.start();

  await waitFor(() => indexer!.progress().indexed === 3 && !indexer!.progress().running);
  expect(indexer.progress()).toEqual({ indexed: 3, quarantined: 0, total: 3, running: false });
  expect(embeddings.seen).toEqual(['Title\nBody', 'Request', 'Prompt']);
});

it('indexes an observation when its save commits and re-embeds a changed narrative', async () => {
  const embeddings = fakeEmbeddings();
  indexer = new VectorIndexer(store.db, embeddings, model, { debounceMs: 10 });
  indexer.start();
  await Bun.sleep(10);
  const id = seedObservation('Title', 'Body');
  await waitFor(() => indexer!.progress().indexed === 1);
  expect(embeddings.seen).toEqual(['Title\nBody']);

  store.db.run("UPDATE observations SET narrative = 'updated' WHERE id = ?", [id]);
  indexer.noteDocumentsChanged();
  await waitFor(() => indexer!.progress().indexed === 1);
  expect(embeddings.seen).toEqual(['Title\nBody', 'Title\nupdated']);
  expect(loadVectorMatrix(store.db, model).values).toEqual(Int8Array.of(0, 127));
});

it('resumes indexing on demand when the embedding host failure expires', async () => {
  seedObservation('Title', 'Body');
  let attempts = 0;
  let unavailable = false;
  indexer = new VectorIndexer(store.db, {
    unavailableReason: () => unavailable ? 'Host disconnected' : undefined,
    async embedDocuments(texts) {
      attempts++;
      if (attempts === 1) {
        unavailable = true;
        throw new EmbeddingHostError('Host disconnected');
      }
      return fakeEmbeddings().embedDocuments(texts);
    },
  }, model, { debounceMs: 1 });
  indexer.start();
  await waitFor(() => unavailable && !indexer!.progress().running);
  expect(attempts).toBe(1);
  unavailable = false;
  await waitFor(() => indexer!.progress().indexed === 1);
  expect(attempts).toBe(2);
});

it('indexes newest first, and records of any kind saved meanwhile before the backlog', async () => {
  store.db.run("UPDATE sdk_sessions SET user_prompt = '' WHERE id = ?", [session]);
  for (const title of ['1', '2', '3', '4', '5']) seedObservation(title, '');
  const embeddings = fakeEmbeddings();
  indexer = new VectorIndexer(store.db, {
    async embedDocuments(texts) {
      const vectors = await embeddings.embedDocuments(texts);
      if (embeddings.seen.length === 2) {
        seedObservation('new A', '');
        seedObservation('new B', '');
        seedObservation('new C', '');
        store.saveUserPrompt('content', 1, 'new prompt', session);
      }
      return vectors;
    },
  }, model, { batchSize: 2, pauseRatio: 0 });
  indexer.start();
  await waitFor(() => indexer!.progress().indexed === 9 && !indexer!.progress().running);
  expect(embeddings.seen).toEqual(['5', '4', 'new A', 'new B', 'new C', 'new prompt', '3', '2', '1']);
});

/** A real child process that stops on any text matching `fatal`, as a native crash does. */
function crashingHost(fatal: string): { embeddings: EmbeddingService; starts: () => number } {
  let starts = 0;
  const embeddings = new EmbeddingService({
    model,
    spawnHost: ipc => {
      starts++;
      return Bun.spawn([process.execPath, '-e', `
        process.on('message', ({ id, texts }) => {
          process.send({ type: 'processing', id });
          if (texts.some(text => /${fatal}/.test(text))) process.exit(139);
          process.send({ type: 'result', id, outcomes: texts.map(() => ({ vectors: [Float32Array.of(1, 0)] })) });
        });
      `], { ipc, stdio: ['ignore', 'ignore', 'inherit'] });
    },
  });
  return { embeddings, starts: () => starts };
}

it('quarantines only the document that stops the host', async () => {
  for (const title of ['First', 'Poison', 'Last']) seedObservation(title, 'Body');
  const { embeddings } = crashingHost('Poison');
  try {
    indexer = new VectorIndexer(store.db, embeddings, model, { pauseRatio: 0 });
    indexer.start();
    await waitFor(() => countQuarantinedDocuments(store.db, model) === 1 && !indexer!.progress().running, 10_000);
    expect(store.db.query('SELECT o.title, f.error FROM search_vector_failures f JOIN observations o ON o.id = f.doc_id').all())
      .toEqual([{ title: 'Poison', error: 'The search model host stopped on this document: Embedding host exited with code 139' }]);
    expect(indexer.progress()).toMatchObject({ indexed: 2, quarantined: 1, total: 3 });
    expect(embeddings.state()).toBe('ready');
  } finally {
    await indexer?.stop();
    await embeddings.dispose();
  }
}, 15_000);

it('quarantines nothing when the host stops on every text', async () => {
  for (const title of ['First', 'Last']) seedObservation(title, 'Body');
  const { embeddings, starts } = crashingHost('.');
  try {
    indexer = new VectorIndexer(store.db, embeddings, model, { pauseRatio: 0 });
    indexer.start();
    await waitFor(() => embeddings.state() === 'unavailable' && starts() === 3 && !indexer!.progress().running, 10_000);
    expect(countQuarantinedDocuments(store.db, model)).toBe(0);
    expect(indexer.progress().indexed).toBe(0);
    // The batch, its first document alone, and the plain word. Then it waits.
    await Bun.sleep(50);
    expect(starts()).toBe(3);
  } finally {
    await indexer?.stop();
    await embeddings.dispose();
  }
}, 15_000);

it('resumes on the next demand after a competing SQLite writer releases its lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vector-indexer-busy-'));
  const filename = join(dir, 'test.db');
  store.close();
  store = new SessionStore(filename);
  session = store.createSDKSession('content', 'project', 'first prompt');
  store.ensureMemorySessionIdRegistered(session, 'memory');
  seedObservation('Title', 'Body');
  store.db.run('PRAGMA busy_timeout = 0');
  const other = new Database(filename);
  let locked = false;
  let attempts = 0;
  try {
    indexer = new VectorIndexer(store.db, {
      async embedDocuments(texts) {
        if (++attempts === 1) {
          other.run('BEGIN IMMEDIATE');
          locked = true;
        }
        return fakeEmbeddings().embedDocuments(texts);
      },
    }, model, { debounceMs: 1 });
    indexer.start();
    await waitFor(() => Boolean(indexer!.unavailableReason()));
    expect(indexer.unavailableReason()).toContain('locked');
    other.run('ROLLBACK');
    locked = false;
    expect(attempts).toBe(1);
    await waitFor(() => indexer!.progress().indexed === 1 && !indexer!.progress().running);
    expect(indexer.unavailableReason()).toBeUndefined();
    expect(attempts).toBe(2);
  } finally {
    if (locked) other.run('ROLLBACK');
    other.close();
    await indexer?.stop();
    indexer = undefined;
    store.close();
    store = new SessionStore(':memory:');
    rmSync(dir, { recursive: true, force: true });
  }
});

it('recounts only the changed ID range and checks for demand without counting records', async () => {
  const first = seedObservation('First', 'Body');
  store.db.run("UPDATE sqlite_sequence SET seq = 511 WHERE name = 'observations'");
  seedObservation('Later', 'Body');
  indexer = new VectorIndexer(store.db, fakeEmbeddings(), model);
  expect(indexer.progress().total).toBe(2);
  store.db.run('DELETE FROM observations WHERE id = ?', [first]);
  const query = spyOn(store.db, 'query');
  try {
    indexer.observeChanges();
    const countQueries = () => query.mock.calls.filter(([sql]) => String(sql).includes('COUNT(*) AS total'));
    expect(countQueries()).toHaveLength(0);
    expect(indexer.progress().total).toBe(1);
    expect(countQueries()).toHaveLength(1);
  } finally {
    query.mockRestore();
  }
});

it('indexes a newly committed workspace import after startup backfill has finished', async () => {
  seedObservation('Existing note', 'Body');
  const embeddings = fakeEmbeddings();
  indexer = new VectorIndexer(store.db, embeddings, model, { debounceMs: 1 });
  indexer.start();
  await waitFor(() => indexer!.progress().indexed === 1 && !indexer!.progress().running);

  const id = store.importWorkspaceSyncPrompt({
    platformSource: 'claude-code', contentSessionId: 'content', project: 'project',
    nativePromptId: 'turn', promptText: 'Imported workspace question', createdAtEpoch: Date.now(),
    hookMatchWindowMs: 0, claimedHookRowIds: new Set(),
  }, 'account');
  expect(id).not.toBeNull();
  await waitFor(() => indexer!.progress().indexed === 2 && !indexer!.progress().running);
  expect(embeddings.seen).toContain('Imported workspace question');
});

it('embeds a legacy observation whose only searchable field is text', async () => {
  store.db.run(`
    INSERT INTO observations (memory_session_id, project, type, text, created_at, created_at_epoch)
    VALUES ('memory', 'project', 'discovery', 'Legacy body', '2025-01-01', 1735689600000)
  `);
  const embeddings = fakeEmbeddings();
  indexer = new VectorIndexer(store.db, embeddings, model);
  indexer.start();

  await waitFor(() => indexer!.progress().indexed === 1);
  expect(embeddings.seen).toEqual(['Legacy body']);
});

it('starts indexing while new observations keep arriving', async () => {
  const embeddings = fakeEmbeddings();
  indexer = new VectorIndexer(store.db, embeddings, model, { debounceMs: 100, pauseRatio: 0 });
  indexer.start();
  let saves = 0;
  const saving = setInterval(() => seedObservation(`Record ${++saves}`, 'Body'), 10);
  try {
    await waitFor(() => indexer!.progress().indexed > 0);
    expect(saves).toBeGreaterThan(1);
    expect(embeddings.seen).toContain('Record 1\nBody');
  } finally {
    clearInterval(saving);
  }
});

it('re-embeds under a new model and removes the old rows after backfill', async () => {
  seedObservation('Title', 'Body');
  indexer = new VectorIndexer(store.db, fakeEmbeddings(), model);
  indexer.start();
  await waitFor(() => indexer!.progress().indexed === 1);
  await indexer.stop();

  const embeddings = fakeEmbeddings();
  indexer = new VectorIndexer(store.db, embeddings, nextModel);
  indexer.start();
  await waitFor(() => indexer!.progress().indexed === 1 && !indexer!.progress().running);
  expect(embeddings.seen).toEqual(['Title\nBody']);
  expect(loadVectorMatrix(store.db, model).ids).toHaveLength(0);
});

it('does not write stale or orphaned chunks when a document changes during embedding', async () => {
  const id = seedObservation('Title', 'Body');
  const removed = seedObservation('Delete me', 'Body');
  let firstPass = true;
  const embeddings = fakeEmbeddings();
  indexer = new VectorIndexer(store.db, {
    async embedDocuments(texts) {
      if (firstPass) {
        firstPass = false;
        store.db.run("UPDATE observations SET narrative = 'updated' WHERE id = ?", [id]);
        store.db.run('DELETE FROM observations WHERE id = ?', [removed]);
      }
      return embeddings.embedDocuments(texts);
    },
  }, model);
  indexer.start();

  await waitFor(() => indexer!.progress().indexed === 1);
  expect(embeddings.seen).toEqual(['Delete me\nBody', 'Title\nBody', 'Title\nupdated']);
  expect(store.db.query('SELECT doc_id, text_hash FROM search_vectors').all())
    .toEqual([{ doc_id: id, text_hash: textHash('Title\nupdated') }]);
});

it('does not construct an embedding service when search by meaning is disabled', () => {
  seedObservation('Title', 'Body');
  const search = createMeaningSearchIndex(store.db, 'false', () => {
    throw new Error('A disabled worker must not construct embeddings');
  });
  expect(search).toBeNull();
  expect(loadVectorMatrix(store.db, model).ids).toHaveLength(0);
});

it('recovers from non-busy storage failures after retryMs or on explicit start()', async () => {
  seedObservation('Recoverable', 'Body');
  let failWrite = true;
  let now = 1_000_000;
  const nowSpy = spyOn(Date, 'now').mockImplementation(() => now);
  const originalTransaction = store.db.transaction.bind(store.db);
  // Wrap immediate transactions to simulate a transient disk-full write failure.
  const txSpy = spyOn(store.db, 'transaction').mockImplementation(((fn: (...args: unknown[]) => unknown) => {
    const wrapped = originalTransaction(fn);
    const proxy = ((...args: unknown[]) => wrapped(...args)) as typeof wrapped;
    proxy.immediate = ((...args: unknown[]) => {
      if (failWrite) throw new Error('SQLITE_FULL: database or disk is full');
      return wrapped.immediate(...args);
    }) as typeof wrapped.immediate;
    return proxy;
  }) as typeof store.db.transaction);

  try {
    // 1. Explicit start() clears a non-busy failure immediately even with a long retryMs.
    indexer = new VectorIndexer(store.db, fakeEmbeddings(), model, { debounceMs: 1, retryMs: 60_000 });
    indexer.start();
    await waitFor(() => Boolean(indexer!.unavailableReason()));
    expect(indexer.unavailableReason()).toContain('SQLITE_FULL');

    // Demand before retryMs stays paused.
    indexer.observeChanges();
    expect(indexer.progress().running).toBe(false);
    expect(indexer.progress().indexed).toBe(0);

    // Freeing disk space and calling start() (e.g. POST /api/search/backfill) recovers immediately.
    failWrite = false;
    indexer.start();
    await waitFor(() => indexer!.progress().indexed === 1 && !indexer!.progress().running);
    expect(indexer.unavailableReason()).toBeUndefined();

    // 2. A subsequent non-busy failure also expires automatically once retryMs elapses.
    await indexer.stop();
    seedObservation('Second', 'Body');
    failWrite = true;
    indexer = new VectorIndexer(store.db, fakeEmbeddings(), model, { debounceMs: 1, retryMs: 60_000 });
    indexer.start();
    await waitFor(() => Boolean(indexer!.unavailableReason()));
    expect(indexer.unavailableReason()).toContain('SQLITE_FULL');

    failWrite = false;
    now += 60_000;
    expect(indexer.unavailableReason()).toBeUndefined();
    indexer.observeChanges();
    await waitFor(() => indexer!.progress().indexed === 2 && !indexer!.progress().running);
  } finally {
    txSpy.mockRestore();
    nowSpy.mockRestore();
  }
});
