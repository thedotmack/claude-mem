import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { VectorCache } from '../../../src/services/vector/VectorCache.js';
import {
  countIndexed,
  countQuarantinedDocuments,
  deleteVectorsForOtherModels,
  listDocumentsMissingVectors,
  loadVectorMatrix,
  quarantineSearchDocument,
  writeDocumentVectors,
} from '../../../src/services/sqlite/search-vectors.js';
import { assertSchemaWriterCompatible, LATEST_SCHEMA_VERSION, readSchemaWriterStamp } from '../../../src/services/sqlite/connection.js';
import { DOC_KINDS } from '../../../src/services/vector/doc-kind.js';
import { textHash } from '../../../src/services/vector/search-documents.js';

let store: SessionStore;
let session: number;
const epoch = 1_700_000_000_000;
const timestamp = new Date(epoch).toISOString();
const unitX = Float32Array.of(1, 0);
const unitY = Float32Array.of(0, -1);

beforeEach(() => {
  store = new SessionStore(':memory:');
  session = store.createSDKSession('content', 'project', 'first prompt');
  store.ensureMemorySessionIdRegistered(session, 'memory');
});

afterEach(() => store?.close());

function observation(title: string | null, narrative: string | null, facts = '[]'): number {
  return Number(store.db.run(`
    INSERT INTO observations (memory_session_id, project, type, title, narrative, facts, created_at, created_at_epoch)
    VALUES ('memory', 'project', 'discovery', ?, ?, ?, ?, ?)
  `, [title, narrative, facts, timestamp, epoch]).lastInsertRowid);
}

function summary(request: string): number {
  return Number(store.db.run(`
    INSERT INTO session_summaries (memory_session_id, project, request, created_at, created_at_epoch)
    VALUES ('memory', 'project', ?, ?, ?)
  `, [request, timestamp, epoch]).lastInsertRowid);
}

it('replaces all chunks for the document and model', () => {
  const id = observation('Title', null);
  writeDocumentVectors(store.db, 'observation', id, 'm1', textHash('Title'), [unitX, unitY]);
  writeDocumentVectors(store.db, 'observation', id, 'm2', textHash('Title'), [unitY]);
  expect(loadVectorMatrix(store.db, 'm1').chunks).toEqual(Uint32Array.of(0, 1));

  writeDocumentVectors(store.db, 'observation', id, 'm1', textHash('Title'), [unitY]);
  expect(loadVectorMatrix(store.db, 'm1').chunks).toEqual(Uint32Array.of(0));
  expect(loadVectorMatrix(store.db, 'm1').values).toEqual(Int8Array.of(0, -127));
  expect(loadVectorMatrix(store.db, 'm2').chunks).toEqual(Uint32Array.of(0));
});

it('reindexes documents that reached the old four-chunk limit once', () => {
  const short = observation('Short title', null);
  const long = observation('Long title', null);
  writeDocumentVectors(store.db, 'observation', short, 'm', 'short', [unitX]);
  writeDocumentVectors(store.db, 'observation', long, 'm', 'long', Array(4).fill(unitY));
  store.db.run('DELETE FROM schema_versions WHERE version = 80');

  store = new SessionStore(store.db);
  expect(loadVectorMatrix(store.db, 'm').ids).toEqual(Float64Array.of(short));
  writeDocumentVectors(store.db, 'observation', long, 'm', 'long', Array(257).fill(unitY));
  store = new SessionStore(store.db);
  expect(loadVectorMatrix(store.db, 'm').chunks.at(-1)).toBe(256);
});

it('keeps the cached matrix across unrelated commits and reloads it after an external vector change', () => {
  const dir = mkdtempSync(join(tmpdir(), 'search-vector-cache-'));
  const dbPath = join(dir, 'test.db');
  const reader = new SessionStore(dbPath);
  const writer = new Database(dbPath);
  try {
    const cache = new VectorCache(reader.db, 'm');
    const empty = cache.snapshot();
    reader.createSDKSession('local', 'project', 'Local session');
    writer.run("UPDATE sdk_sessions SET user_prompt = 'External update'");
    expect(cache.snapshot()).toBe(empty);
    writeDocumentVectors(writer, 'observation', 42, 'm', 'new', [unitX]);
    const loaded = cache.snapshot();
    expect(loaded[0].ids).toEqual(Float64Array.of(42));
    reader.db.run("UPDATE sdk_sessions SET user_prompt = 'Another update'");
    expect(cache.snapshot()).toBe(loaded);
    writer.run('DELETE FROM search_vectors');
    expect(cache.snapshot()).toHaveLength(0);
  } finally {
    writer.close();
    reader.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('deletes the vectors for a deleted observation without touching other kinds with the same ID', () => {
  const id = observation('Title', null);
  const summaryId = summary('Request');
  expect(summaryId).toBe(id);
  writeDocumentVectors(store.db, 'observation', id, 'm', textHash('Title'), [unitX]);
  writeDocumentVectors(store.db, 'summary', summaryId, 'm', textHash('Request'), [unitY]);

  store.db.run('DELETE FROM observations WHERE id = ?', [id]);
  expect(Array.from(loadVectorMatrix(store.db, 'm').kinds, index => DOC_KINDS[index])).toEqual(['summary']);
});

it('invalidates vectors on text edits and preserves them on project adoption', () => {
  const id = observation('Title', 'Before');
  writeDocumentVectors(store.db, 'observation', id, 'm', textHash('Title\nBefore'), [unitX, unitY]);
  store.db.run("UPDATE observations SET merged_into_project = 'other' WHERE id = ?", [id]);
  expect(countIndexed(store.db, 'm')).toEqual({ indexed: 1, total: 1 });

  store.db.run("UPDATE observations SET narrative = 'After' WHERE id = ?", [id]);
  expect(loadVectorMatrix(store.db, 'm').ids).toHaveLength(0);
  expect(listDocumentsMissingVectors(store.db, 'm', 1)).toEqual([
    { kind: 'observation', id, text: 'Title\nAfter', textHash: textHash('Title\nAfter') },
  ]);
});

it('repairs an existing observation trigger and reindexes rows with legacy text', () => {
  const legacy = observation('Title', null);
  const current = observation('Current title', null);
  store.db.run("UPDATE observations SET text = 'Old body' WHERE id = ?", [legacy]);
  store.db.run(`
    DROP TRIGGER search_vectors_observation_update;
    CREATE TRIGGER search_vectors_observation_update AFTER UPDATE OF id, title, subtitle, narrative, facts ON observations
    BEGIN DELETE FROM search_vectors WHERE doc_kind = 'observation' AND doc_id = OLD.id; END;
  `);
  writeDocumentVectors(store.db, 'observation', legacy, 'm', textHash('Title'), [unitX]);
  writeDocumentVectors(store.db, 'observation', current, 'm', textHash('Current title'), [unitX]);

  store = new SessionStore(store.db);
  expect(loadVectorMatrix(store.db, 'm').ids).toEqual(Float64Array.of(current));
  expect(listDocumentsMissingVectors(store.db, 'm', 2)).toEqual([
    { kind: 'observation', id: legacy, text: 'Title\nOld body', textHash: textHash('Title\nOld body') },
  ]);
  writeDocumentVectors(store.db, 'observation', legacy, 'm', textHash('Title\nOld body'), [unitX]);
  store = new SessionStore(store.db);
  expect(countIndexed(store.db, 'm')).toEqual({ indexed: 2, total: 2 });
  store.db.run("UPDATE observations SET text = 'New body' WHERE id = ?", [legacy]);
  expect(loadVectorMatrix(store.db, 'm').ids).toEqual(Float64Array.of(current));
});

it('lists and counts only nonempty documents that need the requested model', () => {
  const indexed = observation('Indexed', null);
  observation(null, '\t　', '[" ",null]');
  const id = observation(null, null, '["Fact"]');
  const summaryId = summary('Request');
  const promptId = store.saveUserPrompt('content', 1, 'Prompt', session);
  writeDocumentVectors(store.db, 'observation', indexed, 'm', textHash('Indexed'), [unitX]);
  writeDocumentVectors(store.db, 'summary', summaryId, 'other', textHash('Request'), [unitX]);

  expect(listDocumentsMissingVectors(store.db, 'm', 2)).toEqual([
    { kind: 'observation', id, text: 'Fact', textHash: textHash('Fact') },
    { kind: 'summary', id: summaryId, text: 'Request', textHash: textHash('Request') },
  ]);
  expect(listDocumentsMissingVectors(store.db, 'm', 10)).toContainEqual(
    { kind: 'prompt', id: promptId, text: 'Prompt', textHash: textHash('Prompt') },
  );
  expect(countIndexed(store.db, 'm')).toEqual({ indexed: 1, total: 4 });
});

it('round-trips document kinds, IDs, chunk indices and signed vector values', () => {
  const id = observation('Title', null);
  const summaryId = summary('Request');
  const promptId = store.saveUserPrompt('content', 1, 'Prompt', session);
  writeDocumentVectors(store.db, 'observation', id, 'm', textHash('Title'), [unitX, unitY]);
  writeDocumentVectors(store.db, 'summary', summaryId, 'm', textHash('Request'), [unitY]);
  writeDocumentVectors(store.db, 'prompt', promptId, 'm', textHash('Prompt'), [unitX]);
  const matrix = loadVectorMatrix(store.db, 'm');

  expect(matrix.dims).toBe(2);
  expect(Array.from(matrix.ids, (rowId, i) => ({
    kind: DOC_KINDS[matrix.kinds[i]],
    id: rowId,
    chunk: matrix.chunks[i],
    vector: [...matrix.values.subarray(i * matrix.dims, (i + 1) * matrix.dims)],
  }))).toEqual([
    { kind: 'observation', id, chunk: 0, vector: [127, 0] },
    { kind: 'observation', id, chunk: 1, vector: [0, -127] },
    { kind: 'summary', id: summaryId, chunk: 0, vector: [0, -127] },
    { kind: 'prompt', id: promptId, chunk: 0, vector: [127, 0] },
  ]);
  expect(matrix.scales[0]).toBeCloseTo(1 / 127, 8);
});

it('removes old models after switching models', () => {
  const id = observation('Title', null);
  writeDocumentVectors(store.db, 'observation', id, 'm1', textHash('Title'), [unitX]);
  writeDocumentVectors(store.db, 'observation', id, 'm2', textHash('Title'), [unitY]);
  expect(deleteVectorsForOtherModels(store.db, 'm2')).toBe(1);
  expect(loadVectorMatrix(store.db, 'm1').ids).toHaveLength(0);
  expect(loadVectorMatrix(store.db, 'm2').ids).toEqual(Float64Array.of(id));
});

it('keeps search_vectors additive so older workers can still open the database on downgrade', () => {
  expect(readSchemaWriterStamp(store.db)).toBe(LATEST_SCHEMA_VERSION);
  expect(() => assertSchemaWriterCompatible(store.db, LATEST_SCHEMA_VERSION)).not.toThrow();
  const stampedAbove = store.db.query<{ count: number }, [number]>(
    'SELECT COUNT(*) AS count FROM schema_versions WHERE version > ?',
  ).get(LATEST_SCHEMA_VERSION);
  expect(stampedAbove?.count).toBe(0);
});

it('quarantines poison documents and clears quarantine when the document is edited', () => {
  const id = observation('Poison', 'bad input');
  quarantineSearchDocument(store.db, 'observation', id, 'm', textHash('Poison\nbad input'), 'tensor error');
  expect(countQuarantinedDocuments(store.db, 'm')).toBe(1);
  expect(listDocumentsMissingVectors(store.db, 'm', 10)).toEqual([]);

  store.db.run("UPDATE observations SET narrative = 'fixed input' WHERE id = ?", [id]);
  expect(countQuarantinedDocuments(store.db, 'm')).toBe(0);
  expect(listDocumentsMissingVectors(store.db, 'm', 10)).toEqual([
    { kind: 'observation', id, text: 'Poison\nfixed input', textHash: textHash('Poison\nfixed input') },
  ]);
});
