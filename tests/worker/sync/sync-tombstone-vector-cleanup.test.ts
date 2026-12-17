import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { writeDocumentVectors } from '../../../src/services/sqlite/search-vectors.js';
import { SyncApply, type SyncOp } from '../../../src/services/sync/SyncApply.js';

type IndexedKind = 'observation' | 'summary' | 'prompt';
const TABLES = { observation: 'observations', summary: 'session_summaries', prompt: 'user_prompts' };
const NOW = 1_750_000_000_000;

function op(seq: number, kind: IndexedKind, originId = '800', deleted = false): SyncOp {
  const common = { memory_session_id: 'remote-memory', project: 'remote-project', created_at_epoch: NOW, prompt_number: 1 };
  const body = kind === 'observation' ? { ...common, type: 'discovery', title: 'Remote title', narrative: 'Remote memory' }
    : kind === 'summary' ? { ...common, request: 'Remote request', completed: 'Remote completion' }
    : { ...common, content_session_id: 'remote-session', prompt_text: 'Remote prompt', platform_source: 'claude' };
  const rev = deleted ? '2' : '1';
  return {
    seq: String(seq), kind, origin_device: 'remote-device', origin_id: originId,
    rev, body: deleted ? 'null' : JSON.stringify(body), server_ts: NOW,
    entity_id: `${kind}:remote-device:${originId}`, entity_rev: rev,
    operation_sha256: (deleted ? 'b' : 'a').repeat(64), deleted,
  };
}

function fixture() {
  const store = new SessionStore(':memory:');
  const apply = new SyncApply(store.db, { deviceId: 'local-device' });
  const rowId = (kind: IndexedKind) => (store.db.query(
    `SELECT id FROM ${TABLES[kind]} WHERE origin_device_id = 'remote-device' AND origin_local_id = '800'`,
  ).get() as { id: number }).id;
  const seedVector = (kind: IndexedKind) => {
    writeDocumentVectors(store.db, kind, rowId(kind), 'test-model', 'hash', [new Float32Array([1])]);
  };
  const vectors = () => store.db.query('SELECT doc_kind FROM search_vectors ORDER BY doc_kind').all();
  return { store, apply, rowId, seedVector, vectors };
}

describe('remote tombstones remove local search vectors in the same transaction', () => {
  for (const kind of ['observation', 'summary', 'prompt'] as const) {
    it(`removes only the ${kind} vector even when row IDs overlap`, () => {
      const f = fixture();
      try {
        const kinds = ['observation', 'summary', 'prompt'] as const;
        f.apply.applyOps(kinds.map((k, index) => op(index + 1, k)));
        for (const k of kinds) f.seedVector(k);
        assert.notEqual(f.rowId(kind), 800);
        assert.equal(f.apply.applyOps([op(4, kind, '800', true)]).cursor, '4');
        const remaining = kinds.filter(k => k !== kind).sort().map(doc_kind => ({ doc_kind }));
        assert.deepEqual(f.vectors(), remaining);
        f.apply.applyOps([op(5, kind, '800', true)]);
        assert.deepEqual(f.vectors(), remaining);
      } finally { f.store.close(); }
    });
  }

  it('preserves vectors when the batch rolls back', () => {
    const f = fixture();
    try {
      f.apply.applyOps([op(1, 'observation')]);
      f.seedVector('observation');
      assert.throws(() => f.apply.applyOps([
        op(2, 'observation', '800', true), op(4, 'observation', '801'),
      ], { requireContiguous: true }), /sequence gap/);
      assert.equal(f.apply.getCursor(), '1');
      assert.deepEqual(f.vectors(), [{ doc_kind: 'observation' }]);
      assert.ok(f.rowId('observation'));
    } finally { f.store.close(); }
  });
});
