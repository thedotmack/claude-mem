import { afterAll, beforeEach, describe, it, expect, mock } from 'bun:test';
import * as realChromaMcpManager from '../../../src/services/sync/ChromaMcpManager.js';

const realChromaMcpManagerSnapshot = { ...realChromaMcpManager };

const calls: Array<{ tool: string; args: any }> = [];
let createCollectionImpl: () => Promise<unknown> = async () => ({});
// Stateful stand-in for a Chroma collection so the reconcile path exercises
// real Chroma semantics: add rejects the whole batch on any existing ID,
// update ignores absent IDs, get reports which of the requested IDs exist
// and the text stored for each.
const stored = new Map<string, string>();
// Simulates another writer that inserts an ID between our lookup and our add.
let insertBeforeNextAdd: { id: string; document: string } | null = null;

mock.module('../../../src/services/sync/ChromaMcpManager.js', () => ({
  ChromaMcpManager: {
    getInstance: () => ({
      callTool: async (tool: string, args: any) => {
        calls.push({ tool, args });
        const ids: string[] = args?.ids ?? [];
        switch (tool) {
          case 'chroma_create_collection':
            return createCollectionImpl();
          case 'chroma_add_documents': {
            if (insertBeforeNextAdd) {
              stored.set(insertBeforeNextAdd.id, insertBeforeNextAdd.document);
              insertBeforeNextAdd = null;
            }
            // Chroma rejects the entire batch if ANY id already exists.
            if (ids.some(id => stored.has(id))) {
              throw new Error(`IDs already exist in collection: ${ids.filter(id => stored.has(id)).join(', ')}`);
            }
            ids.forEach((id, index) => stored.set(id, args.documents[index]));
            return {};
          }
          case 'chroma_get_documents': {
            // Report only the requested IDs that actually exist.
            const found = ids.filter(id => stored.has(id));
            return { ids: found, documents: found.map(id => stored.get(id)) };
          }
          case 'chroma_update_documents':
            // Chroma silently ignores IDs that are not already present.
            ids.forEach((id, index) => {
              if (stored.has(id) && args.documents) stored.set(id, args.documents[index]);
            });
            return {};
          default:
            return {};
        }
      },
    }),
  },
}));

import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';

afterAll(() => {
  mock.module('../../../src/services/sync/ChromaMcpManager.js', () => realChromaMcpManagerSnapshot);
});

beforeEach(() => {
  calls.length = 0;
  stored.clear();
  insertBeforeNextAdd = null;
  createCollectionImpl = async () => ({});
});

function newSync(): ChromaSync {
  const sync = new ChromaSync('project');
  // Mark the collection as created so ensureCollectionExists() is a no-op.
  (sync as any).collectionCreated = true;
  return sync;
}

describe('ChromaSync duplicate-ID reconcile', () => {
  it('sanitizes NUL bytes before Chroma add to prevent trigram FTS corruption', async () => {
    const sync = newSync();

    const written = await sync.addDocuments([
      { id: 'prompt_1', document: 'before\0after', metadata: { sqlite_id: 1 } },
    ]);

    expect(written).toBe(1);
    const add = calls.find(call => call.tool === 'chroma_add_documents');
    expect(add?.args.documents).toEqual(['before\uFFFDafter']);
    expect(add?.args.documents[0]).not.toContain('\0');
  });

  it('coalesces concurrent collection creation into one Chroma mutation', async () => {
    const sync = new ChromaSync('project');
    let releaseCreation: (() => void) | null = null;
    createCollectionImpl = async () => new Promise<void>(resolve => {
      releaseCreation = resolve;
    });

    const creations = Array.from({ length: 50 }, () => sync.ensureCollectionExists());
    await Promise.resolve();

    expect(calls.filter(call => call.tool === 'chroma_create_collection')).toHaveLength(1);
    releaseCreation?.();
    await Promise.all(creations);
    await sync.ensureCollectionExists();

    expect(calls.filter(call => call.tool === 'chroma_create_collection')).toHaveLength(1);
  });

  it('reconciles a changed duplicate with an in-place update, never delete+add', async () => {
    const sync = newSync();

    // First write inserts, second collides and must reconcile in place.
    await sync.addDocuments([{ id: 'obs_1_narrative', document: 'hello world', metadata: { sqlite_id: 1 } }]);
    calls.length = 0;
    const written = await sync.addDocuments([
      { id: 'obs_1_narrative', document: 'hello again', metadata: { sqlite_id: 1 } },
    ]);

    expect(written).toBe(1);
    const tools = calls.map(c => c.tool);
    expect(tools).toContain('chroma_update_documents');
    // Soft-deleted HNSW nodes would otherwise accumulate in link_lists.bin.
    expect(tools).not.toContain('chroma_delete_documents');

    const update = calls.find(c => c.tool === 'chroma_update_documents');
    expect(update?.args.ids).toEqual(['obs_1_narrative']);
    expect(update?.args.documents).toEqual(['hello again']);
    expect(stored.get('obs_1_narrative')).toBe('hello again');
  });

  it('does not re-send unchanged text, so Chroma does not embed it again', async () => {
    const sync = newSync();
    const docs = [{ id: 'obs_1_narrative', document: 'hello world', metadata: { sqlite_id: 1, title: 'old' } }];

    // A rebuild that restarts replays rows that are already indexed.
    await sync.addDocuments(docs);
    calls.length = 0;
    const written = await sync.addDocuments([{ ...docs[0], metadata: { sqlite_id: 1, title: 'new' } }]);

    expect(written).toBe(1);
    const updates = calls.filter(c => c.tool === 'chroma_update_documents');
    expect(updates).toHaveLength(1);
    expect(updates[0].args.ids).toEqual(['obs_1_narrative']);
    expect(updates[0].args.documents).toBeUndefined();
    expect(updates[0].args.metadatas).toEqual([{ sqlite_id: 1, title: 'new' }]);
    expect(calls.map(c => c.tool)).not.toContain('chroma_delete_documents');
  });

  it('looks up batch IDs before adding, so a rebuild replay never calls chroma_add_documents', async () => {
    const sync = newSync();
    const docs = [
      { id: 'obs_1_narrative', document: 'hello world', metadata: { sqlite_id: 1 } },
      { id: 'obs_2_narrative', document: 'second row', metadata: { sqlite_id: 2 } },
    ];

    await sync.addDocuments(docs);
    calls.length = 0;
    const written = await sync.addDocuments(docs);

    expect(written).toBe(2);
    const get = calls.find(call => call.tool === 'chroma_get_documents');
    expect(get?.args.ids).toEqual(['obs_1_narrative', 'obs_2_narrative']);
    expect(calls.map(call => call.tool)).not.toContain('chroma_add_documents');
    const updates = calls.filter(call => call.tool === 'chroma_update_documents');
    expect(updates).toHaveLength(1);
    expect(updates[0].args.documents).toBeUndefined();
  });

  it('only adds the missing IDs of a mixed batch instead of retrying the whole batch', async () => {
    const sync = newSync();
    await sync.addDocuments([{ id: 'obs_1_narrative', document: 'v1', metadata: { sqlite_id: 1 } }]);
    calls.length = 0;

    const written = await sync.addDocuments([
      { id: 'obs_1_narrative', document: 'v1', metadata: { sqlite_id: 1 } },
      { id: 'obs_2_narrative', document: 'brand new', metadata: { sqlite_id: 2 } },
    ]);

    expect(written).toBe(2);
    const adds = calls.filter(call => call.tool === 'chroma_add_documents');
    expect(adds).toHaveLength(1);
    expect(adds[0].args.ids).toEqual(['obs_2_narrative']);
  });

  it('reconciles only the missing IDs again when another writer adds one after the lookup', async () => {
    const sync = newSync();
    await sync.addDocuments([{ id: 'obs_1_narrative', document: 'v1', metadata: { sqlite_id: 1 } }]);
    calls.length = 0;
    insertBeforeNextAdd = { id: 'obs_2_narrative', document: 'from another writer' };

    const written = await sync.addDocuments([
      { id: 'obs_1_narrative', document: 'v1', metadata: { sqlite_id: 1 } },
      { id: 'obs_2_narrative', document: 'brand new', metadata: { sqlite_id: 2 } },
    ]);

    expect(written).toBe(2);
    expect(calls.map(c => c.tool)).toEqual([
      'chroma_get_documents',
      'chroma_update_documents',
      'chroma_add_documents',
      'chroma_get_documents',
      'chroma_update_documents',
    ]);
    // The second lookup asks only for the ID that collided, not the whole batch.
    expect(calls[3].args.ids).toEqual(['obs_2_narrative']);
    expect(stored.get('obs_2_narrative')).toBe('brand new');
  });

  it('splits a mixed batch: updates the existing ID and INSERTS the new one', async () => {
    const sync = newSync();
    // Pre-seed one document so the next batch has one colliding + one new ID.
    await sync.addDocuments([{ id: 'obs_1_narrative', document: 'v1', metadata: { sqlite_id: 1 } }]);
    calls.length = 0;

    const written = await sync.addDocuments([
      { id: 'obs_1_narrative', document: 'v2', metadata: { sqlite_id: 1 } },
      { id: 'obs_2_narrative', document: 'brand new', metadata: { sqlite_id: 2 } },
    ]);

    // Both docs must count — the new one is genuinely inserted, not dropped.
    expect(written).toBe(2);
    expect(stored.has('obs_2_narrative')).toBe(true);

    const update = calls.find(c => c.tool === 'chroma_update_documents');
    const add = calls.filter(c => c.tool === 'chroma_add_documents').at(-1);
    expect(update?.args.ids).toEqual(['obs_1_narrative']);
    // The genuinely-new ID is added, not swallowed by the update.
    expect(add?.args.ids).toEqual(['obs_2_narrative']);
    expect(calls.map(c => c.tool)).not.toContain('chroma_delete_documents');
  });
});
