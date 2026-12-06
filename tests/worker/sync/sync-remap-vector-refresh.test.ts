import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { writeDocumentVectors } from '../../../src/services/sqlite/search-vectors.js';
import { VectorCache } from '../../../src/services/vector/VectorCache.js';
import { VectorSearchStrategy } from '../../../src/services/worker/search/strategies/VectorSearchStrategy.js';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SyncApply, type SyncOp } from '../../../src/services/sync/SyncApply.js';

type Kind = 'observation' | 'summary';
const TABLES = { observation: 'observations', summary: 'session_summaries' };
const NOW = 1_750_000_000_000;

function rowOp(seq: number, kind: Kind, rev = 1): SyncOp {
  const common = { memory_session_id: 'remote-memory', project: 'checkout', created_at_epoch: NOW, prompt_number: 1 };
  const body = kind === 'observation' ? { ...common, type: 'discovery', title: 'Useful memory', narrative: 'Stored detail' }
    : { ...common, request: 'Build', completed: 'Done' };
  return {
    seq: String(seq), kind, origin_device: 'remote-device', origin_id: '800', rev: String(rev),
    body: JSON.stringify(body), server_ts: NOW,
  };
}

function remap(seq: number, fields: Record<string, string>, options: { rev?: number; where?: Record<string, unknown> } = {}): SyncOp {
  return {
    seq: String(seq), kind: 'mutation', origin_device: 'remote-device', origin_id: `remap-${seq}`,
    rev: String(options.rev ?? 2), server_ts: NOW,
    body: JSON.stringify({ op: 'remap_project', where: options.where ?? { project: 'checkout' }, fields }),
  };
}

describe('remote project remaps use current SQLite scope for indexed records', () => {
  for (const kind of ['observation', 'summary'] as const) {
    it(`finds the same indexed ${kind} under a newly merged project without re-embedding`, async () => {
      const store = new SessionStore(':memory:');
      const vector = new Float32Array([1]);
      const model = 'test-model';
      const apply = new SyncApply(store.db, { deviceId: 'local-device' });
      const strategy = new VectorSearchStrategy({
        cache: new VectorCache(store.db, model),
        model,
        embeddings: { embedQuery: async () => vector, state: () => 'ready',
          onStateChange: () => () => {}, unavailableReason: () => undefined },
        indexer: { observeChanges: () => {}, progress: () => ({ indexed: 1, total: 1, running: false }), unavailableReason: () => undefined },
      });
      const search = new SearchOrchestrator(new SessionSearch(store.db), store, strategy, 0);
      const category = kind === 'observation' ? 'observations' : 'sessions';
      const searchProject = async (project: string) =>
        (await search.searchVector({ query: 'similar text', project, searchType: category })).results[category].map(row => row.id);
      try {
        apply.applyOps([rowOp(1, kind)]);
        const { id } = store.db.query<{ id: number }, []>(`SELECT id FROM ${TABLES[kind]}`).get()!;
        writeDocumentVectors(store.db, kind, id, model, 'hash', [vector]);
        assert.deepEqual(await searchProject('parent'), []);
        assert.deepEqual(await searchProject('checkout'), [id]);

        apply.applyOps([remap(2, { merged_into_project: 'parent' })]);
        assert.equal(apply.applyOps([rowOp(3, kind, 2)]).skippedStale, 1);
        assert.deepEqual(await searchProject('parent'), [id]);
        assert.deepEqual(await searchProject('checkout'), [id]);
      } finally { store.close(); }
    });
  }
});
