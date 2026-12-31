import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import {
  countQuarantinedDocuments, loadVectorMatrix, writeDocumentVectors,
} from '../../../src/services/sqlite/search-vectors.js';
import { createMeaningSearchIndex, VectorIndexer } from '../../../src/services/vector/VectorIndexer.js';
import { textHash } from '../../../src/services/vector/search-documents.js';
import { VectorCache } from '../../../src/services/vector/VectorCache.js';
import { VectorSearchStrategy } from '../../../src/services/worker/search/strategies/VectorSearchStrategy.js';
import { EmbeddingHostError, EmbeddingService } from '../../../src/services/vector/EmbeddingService.js';
import { logger } from '../../../src/utils/logger.js';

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

it('indexes newest first, and takes records of any kind saved meanwhile before the backlog', async () => {
  store.db.run("UPDATE sdk_sessions SET user_prompt = '' WHERE id = ?", [session]);
  // 600 records fill more than two pages of the index.
  store.db.transaction(() => { for (let n = 1; n <= 600; n++) seedObservation(`old ${n}`, ''); })();
  const embeddings = fakeEmbeddings();
  indexer = new VectorIndexer(store.db, {
    async embedDocuments(texts) {
      const vectors = await embeddings.embedDocuments(texts);
      if (embeddings.seen.length === 32) {
        seedObservation('new', '');
        store.saveUserPrompt('content', 1, 'new prompt', session);
      }
      return vectors;
    },
  }, model, { pauseRatio: 0 });
  indexer.start();
  await waitFor(() => indexer!.progress().indexed === 602 && !indexer!.progress().running);
  expect(embeddings.seen.slice(0, 33)).toEqual([...Array.from({ length: 32 }, (_, i) => `old ${600 - i}`), 'new']);
  expect(embeddings.seen.indexOf('new prompt')).toBeLessThan(embeddings.seen.indexOf('old 500'));
  expect(embeddings.seen.at(-1)).toBe('old 1');
  expect(embeddings.seen).toHaveLength(602);
});

it('reads only the part of the index a save changed, and never the rest again', async () => {
  store.db.transaction(() => { for (let n = 1; n <= 600; n++) seedObservation(`old ${n}`, ''); })();
  const embeddings = fakeEmbeddings();
  indexer = new VectorIndexer(store.db, embeddings, model, { debounceMs: 1, pauseRatio: 0 });
  indexer.start();
  await waitFor(() => indexer!.progress().indexed === 600 && !indexer!.progress().running);
  // Count the records SQLite reads for the next pass.
  const query = store.db.query.bind(store.db);
  const bounds: unknown[][] = [];
  const spy = spyOn(store.db, 'query').mockImplementation(((sql: string) => {
    const statement = query(sql);
    if (!/FROM observations d/.test(sql)) return statement;
    return new Proxy(statement, { get(target, key) {
      const value = Reflect.get(target, key);
      if (key !== 'get' && key !== 'all') return typeof value === 'function' ? value.bind(target) : value;
      return (...args: unknown[]) => {
        expect(sql).toContain('id >= ? AND id < ?');
        bounds.push(args.slice(4, 6));
        return value.apply(target, args);
      };
    } });
  }) as typeof store.db.query);
  try {
    seedObservation('new', '');
    await waitFor(() => embeddings.seen.includes('new') && !indexer!.progress().running);
    await waitFor(() => indexer!.progress().indexed === 601);
    expect(bounds.length).toBeGreaterThan(0);
    expect(new Set(bounds.map(([from]) => from))).toEqual(new Set([512]));
  } finally {
    spy.mockRestore();
  }
});

it('does not blame documents while the model fails on any text, and tries them again later', async () => {
  for (const title of ['First', 'Last']) seedObservation(title, 'Body');
  let outOfMemory = true;
  const embedded: string[] = [];
  indexer = new VectorIndexer(store.db, {
    async embedDocuments() { throw new Error('unused'); },
    async embedDocumentBatch(texts) {
      if (outOfMemory) return texts.map(() => ({ error: 'bad allocation' }));
      embedded.push(...texts);
      return texts.map(() => ({ vectors: [Float32Array.of(1, 0)] }));
    },
  }, model, { debounceMs: 1, pauseRatio: 0, retryMs: 50 });
  indexer.start();
  await waitFor(() => Boolean(indexer!.unavailableReason()));
  expect(indexer.unavailableReason()).toContain('could not embed any text: bad allocation');
  expect(countQuarantinedDocuments(store.db, model)).toBe(0);
  outOfMemory = false;
  await waitFor(() => !indexer!.unavailableReason() && indexer!.progress().indexed === 2);
  expect(embedded).toContain('First\nBody');
});

it('keeps a document that fails only once, and gives a quarantined one another try on an explicit backfill', async () => {
  for (const title of ['Once', 'Always']) seedObservation(title, 'Body');
  const attempts = new Map<string, number>();
  let modelFixed = false;
  indexer = new VectorIndexer(store.db, {
    async embedDocuments() { throw new Error('unused'); },
    async embedDocumentBatch(texts) {
      return texts.map(text => {
        const attempt = (attempts.get(text) ?? 0) + 1;
        attempts.set(text, attempt);
        if (text.startsWith('Once') && attempt === 1) return { error: 'temporary' };
        if (text.startsWith('Always') && !modelFixed) return { error: 'cannot read this text' };
        return { vectors: [Float32Array.of(1, 0)] };
      });
    },
  }, model, { debounceMs: 1, pauseRatio: 0 });
  indexer.start();
  await waitFor(() => indexer!.progress().indexed === 1 && !indexer!.progress().running);
  expect(store.db.query('SELECT o.title, f.error FROM search_vector_failures f JOIN observations o ON o.id = f.doc_id').all())
    .toEqual([{ title: 'Always', error: 'cannot read this text' }]);
  modelFixed = true;
  indexer.noteDocumentsChanged();
  await Bun.sleep(30);
  expect(indexer.progress()).toMatchObject({ indexed: 1, quarantined: 1 });
  indexer.start();
  await waitFor(() => indexer!.progress().indexed === 2);
  expect(indexer.progress()).toMatchObject({ indexed: 2, quarantined: 0, total: 2 });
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
    // The retry writes the vectors it already has instead of embedding the text again.
    expect(attempts).toBe(1);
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

it('indexes and searches SQLite remotely, then stops on a redirect without replay or quarantine', async () => {
  const inputs: string[][] = [];
  let redirect = false;
  using server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    expect(new URL(request.url).pathname).toBe('/v1/embeddings');
    expect(request.headers.get('authorization')).toBe('Bearer mock');
    const { input, model } = await request.json() as { input: string[]; model: string };
    expect(model).toBe('mock-model');
    inputs.push(input);
    if (redirect) return new Response(null, { status: 307, headers: { Location: '/other' } });
    return Response.json({ data: input.map((_, index) => ({ index, embedding: [3, 4] })) });
  } });
  const dir = mkdtempSync(join(tmpdir(), 'remote-index-'));
  const file = join(dir, 'remote-embeddings.json');
  writeFileSync(file, JSON.stringify({
    enabled: true, provider: 'openai-compatible', apiKey: 'mock',
    baseUrl: `${server.url}v1`, model: 'mock-model', dimensions: 2,
  }), { mode: 0o600 });
  expect(createMeaningSearchIndex(store.db, 'false', undefined, undefined, dir)).toBeNull();
  const search = createMeaningSearchIndex(store.db, 'true', undefined, undefined, dir)!;
  rmSync(dir, { recursive: true, force: true });
  indexer = search.indexer;
  seedObservation('Title', 'Body');
  store.saveUserPrompt('content', 1, 'Prompt', session);
  store.storeSummary('memory', 'project', {
    request: 'Request', investigated: '', learned: '', completed: '', next_steps: '', notes: null,
  });
  indexer.start();
  await waitFor(() => indexer!.progress().indexed === 3 && !indexer!.progress().running);
  const strategy = new VectorSearchStrategy({ ...search, cache: new VectorCache(store.db, search.model) });
  expect(await strategy.searchByMeaning('query', { kinds: ['observation'] }, 1)).toHaveLength(1);
  expect(inputs).toEqual([['Title\nBody', 'Request', 'Prompt'], ['query']]);
  expect(search.embeddings.getReplayEmbeddings()).toBeUndefined();
  redirect = true;
  seedObservation('Another', 'Body');
  indexer.start();
  await waitFor(() => search.embeddings.state() === 'unavailable', 2000);
  await expect(search.embeddings.embedQuery('again')).rejects.toThrow('Remote embedding failed');
  expect(inputs).toHaveLength(3);
  expect(indexer.progress().quarantined).toBe(0);
  await search.embeddings.dispose();
});

it('keeps local and remote indexes across switches without paying to re-embed', async () => {
  seedObservation('Title', 'Body');
  const remote = 'openai-compatible:test';
  for (const [step, name] of [model, remote, nextModel, remote].entries()) {
    const embeddings = fakeEmbeddings();
    indexer = new VectorIndexer(store.db, embeddings, name, { pauseRatio: 0 });
    indexer.start();
    await waitFor(() => indexer!.progress().indexed === 1 && !indexer!.progress().running);
    await indexer.stop();
    expect(embeddings.seen.length).toBe(step === 3 ? 0 : 1);
    expect(loadVectorMatrix(store.db, step < 2 ? model : nextModel).ids).toHaveLength(1);
    if (step > 0) expect(loadVectorMatrix(store.db, remote).ids).toHaveLength(1);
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

it('embeds the records again on x86, where an overflow could have spoiled the vectors, and nowhere else', async () => {
  seedObservation('Title', 'Body');
  indexer = new VectorIndexer(store.db, fakeEmbeddings(), nextModel); // the name every machine used up to 17.15.1
  indexer.start();
  await waitFor(() => indexer!.progress().indexed === 1 && !indexer!.progress().running);
  await indexer.stop();

  const realArch = process.arch;
  try {
    for (const [arch, embedded] of [['arm64', []], ['x64', ['Title\nBody']]] as const) {
      Object.defineProperty(process, 'arch', { value: arch });
      const embeddings = fakeEmbeddings();
      const search = createMeaningSearchIndex(store.db, 'true', () => embeddings as unknown as EmbeddingService)!;
      indexer = search.indexer;
      indexer.start();
      await waitFor(() => indexer!.progress().indexed === 1 && !indexer!.progress().running);
      await indexer.stop();
      expect(embeddings.seen).toEqual([...embedded]);
      expect(loadVectorMatrix(store.db, search.model).ids).toHaveLength(1);
      expect(loadVectorMatrix(store.db, nextModel).ids).toHaveLength(arch === 'x64' ? 0 : 1);
    }
  } finally {
    Object.defineProperty(process, 'arch', { value: realArch });
  }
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
    const embeddings = fakeEmbeddings();
    indexer = new VectorIndexer(store.db, embeddings, model, { debounceMs: 1, retryMs: 60_000 });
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
    // The retry wrote the vectors it already had. A remote provider is paid for each request.
    expect(embeddings.seen).toEqual(['Recoverable\nBody']);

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

type BusyDb = { lock(): void; unlock(): void; calls(): number;
  make(m?: string, batchSize?: number, onEmbed?: (n: number) => unknown): VectorSearchStrategy };
async function withBusyDb(run: (ctx: BusyDb) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'vector-indexer-busy-')), file = join(dir, 'test.db');
  const prev = store, { db } = (store = new SessionStore(file));
  store.ensureMemorySessionIdRegistered(store.createSDKSession('c', 'project', 'p'), 'memory');
  db.run('PRAGMA busy_timeout = 0');
  const other = new Database(file);
  let locked = false, calls = 0;
  const lock = () => { other.run('BEGIN IMMEDIATE'); locked = true; };
  const unlock = () => { if (locked) { other.run('ROLLBACK'); locked = false; } };
  const make: BusyDb['make'] = (m = model, batchSize, onEmbed) => {
    const e = { async embedDocuments(t: string[]) {
      await onEmbed?.(++calls); return fakeEmbeddings().embedDocuments(t);
    } };
    indexer = new VectorIndexer(db, e, m, { batchSize, debounceMs: 1, pauseRatio: 0, retryMs: 60_000 });
    const embeddings = { embedQuery: async () => Float32Array.of(1, 0), state: () => 'ready' as const,
      onStateChange: () => () => {}, unavailableReason: () => undefined };
    return new VectorSearchStrategy({ cache: new VectorCache(db, m), model: m, indexer, embeddings });
  };
  try { await run({ lock, unlock, calls: () => calls, make }); } finally {
    unlock(); other.close(); await indexer?.stop(); indexer = undefined;
    store.close(); store = prev; rmSync(dir, { recursive: true, force: true });
  }
}

it('clears SQLITE_BUSY on the first committed batch mid-backfill', () =>
  withBusyDb(async ({ lock, unlock, calls, make }) => {
    seedObservation('First', 'Body'); seedObservation('Second', 'Body');
    const batch2 = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    try {
      const search = make(model, 1, async n => {
        if (n === 1) lock(); else if (n === 2) { batch2.resolve(); await release.promise; }
      });
      indexer!.start();
      await waitFor(() => Boolean(indexer!.unavailableReason()));
      expect(search.status()).toMatchObject({ state: 'unavailable', indexed: 0, total: 2 });
      unlock();
      await batch2.promise;
      expect(calls()).toBe(2);
      expect(indexer!.unavailableReason()).toBeUndefined();
      expect(search.status()).toMatchObject({ state: 'loading', indexed: 1, total: 2 });
      expect(await search.searchByMeaning('query', { kinds: ['observation'] }, 5)).toHaveLength(1);
    } finally { release.resolve(); }
  }));

it('expires SQLITE_BUSY after retryMs without dropping unsaved vectors', () =>
  withBusyDb(async ({ lock, unlock, calls, make }) => {
    seedObservation('Pending', 'Body');
    let now = 1_000_000;
    const nowSpy = spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const search = make(model, undefined, n => { if (n === 1) lock(); });
      indexer!.start();
      await waitFor(() => Boolean(indexer!.unavailableReason()));
      unlock(); now += 59_999;
      expect(indexer!.unavailableReason()).toContain('locked');
      now += 1;
      expect(indexer!.unavailableReason()).toBeUndefined();
      expect(await search.searchByMeaning('query', { kinds: ['observation'] }, 5)).toBeArray();
      await waitFor(() => indexer!.progress().indexed === 1 && !indexer!.progress().running);
      expect(calls()).toBe(1);
    } finally { nowSpy.mockRestore(); }
  }));

it('resumes post-index model cleanup via progress() after SQLITE_BUSY', () =>
  withBusyDb(async ({ lock, unlock, make }) => {
    const id = seedObservation('Title', 'Body'), hash = textHash('Title\nBody');
    writeDocumentVectors(store.db, 'observation', id, model, hash, [Float32Array.of(1, 0)]);
    writeDocumentVectors(store.db, 'observation', id, nextModel, hash, [Float32Array.of(1, 0)]);
    lock();
    const search = make(nextModel); indexer!.observeChanges();
    await waitFor(() => Boolean(indexer!.unavailableReason()));
    expect(search.status()).toMatchObject({ state: 'unavailable', indexed: 1, total: 1 });
    expect(loadVectorMatrix(store.db, model).ids).toHaveLength(1);
    unlock();
    await waitFor(() => search.status().state === 'ready');
    expect(indexer!.unavailableReason()).toBeUndefined();
    expect(loadVectorMatrix(store.db, model).ids).toHaveLength(0);
  }));

it('passes worker settings to the embedding host and uses the same dimensions for the index', async () => {
  const savedModel = process.env.CLAUDE_MEM_WORKER_EMBEDDING_MODEL;
  const savedDims = process.env.CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS;
  const suffix = process.arch === 'x64' ? ':x64-precise' : '';
  const settings = { CLAUDE_MEM_WORKER_EMBEDDING_MODEL: 'embeddinggemma-2', CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS: '512' };
  const warn = spyOn(logger, 'warn');
  try {
    delete process.env.CLAUDE_MEM_WORKER_EMBEDDING_MODEL;
    delete process.env.CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS;
    const defaults = createMeaningSearchIndex(store.db, 'true')!;
    expect(defaults.model).toBe('granite-embedding-97m-multilingual-r2' + suffix);
    await defaults.embeddings.dispose();

    const configured = createMeaningSearchIndex(store.db, 'true', undefined, settings)!;
    expect(configured.model).toBe('embeddinggemma-2@512' + suffix);
    expect(configured.embeddings['options']).toMatchObject({ model: 'embeddinggemma-2', truncateDims: 512 });
    await configured.embeddings.dispose();

    process.env.CLAUDE_MEM_WORKER_EMBEDDING_MODEL = model;
    expect(createMeaningSearchIndex(store.db, 'true', undefined, settings)).toBeNull();
    // The warning names the widths that would work, not only the setting.
    expect(JSON.stringify(warn.mock.calls.at(-1))).toContain('must be 384 for multilingual-e5-small');
    delete process.env.CLAUDE_MEM_WORKER_EMBEDDING_MODEL;
    process.env.CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS = '256';
    const overridden = createMeaningSearchIndex(store.db, 'true', undefined, settings)!;
    expect(overridden.model).toBe('embeddinggemma-2@256' + suffix);
    await overridden.embeddings.dispose();
    process.env.CLAUDE_MEM_WORKER_EMBEDDING_MODEL = 'unknown';
    expect(createMeaningSearchIndex(store.db, 'true', undefined, settings)).toBeNull();
    expect(JSON.stringify(warn.mock.calls.at(-1))).toContain('Use one of all-MiniLM-L6-v2');

    // Remote embedder takes precedence and must not fail on local-only truncation/model settings.
    const remoteDir = mkdtempSync(join(tmpdir(), 'cmem-remote-'));
    try {
      const remoteFile = join(remoteDir, 'remote-embeddings.json');
      writeFileSync(remoteFile, JSON.stringify({
        enabled: true, provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1',
        model: 'text-embedding-3-large', dimensions: 1536, truncateDimensions: 512,
      }), { mode: 0o600 });
      chmodSync(remoteFile, 0o600);
      process.env.CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS = '1024';
      const remoteIndex = createMeaningSearchIndex(store.db, 'true', undefined, settings, remoteDir)!;
      expect(remoteIndex).not.toBeNull();
      expect(remoteIndex.model.startsWith('openai-compatible:')).toBe(true);
      await remoteIndex.embeddings.dispose();
    } finally {
      rmSync(remoteDir, { recursive: true, force: true });
    }
  } finally {
    warn.mockRestore();
    if (savedModel === undefined) delete process.env.CLAUDE_MEM_WORKER_EMBEDDING_MODEL;
    else process.env.CLAUDE_MEM_WORKER_EMBEDDING_MODEL = savedModel;
    if (savedDims === undefined) delete process.env.CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS;
    else process.env.CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS = savedDims;
  }
});
