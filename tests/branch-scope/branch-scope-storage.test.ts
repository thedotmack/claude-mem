// Branch-scoped memory (#1246, #2038): migration 81 adds branch/commit_sha to
// observations and session_summaries; storeObservations stamps them, and the
// batch helpers pass a single checkout commit through to storage.
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { LATEST_SCHEMA_VERSION } from '../../src/services/sqlite/connection.js';
import { sameObservationContext } from '../../src/services/worker/observation-batch.js';
import { claimedGitHeads } from '../../src/services/worker/agents/ResponseProcessor.js';
import type { PendingMessageWithId } from '../../src/services/worker-types.js';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

function obs(title: string, extra: Record<string, unknown> = {}) {
  return {
    type: 'discovery', title, subtitle: null, facts: [] as string[], narrative: `${title} narrative`,
    concepts: [] as string[], files_read: [] as string[], files_modified: [] as string[], ...extra,
  };
}
const summary = () => ({
  request: 'r', investigated: 'i', learned: 'l', completed: 'c', next_steps: 'n', notes: null,
});

describe('branch scope columns', () => {
  let store: SessionStore;
  beforeEach(() => { store = new SessionStore(':memory:'); });
  afterEach(() => { store.close(); });

  function session(mem: string): string {
    const id = store.createSDKSession(`content-${mem}`, 'proj', 'prompt');
    store.updateMemorySessionId(id, mem);
    return mem;
  }

  it('adds the columns and records schema version 81', () => {
    for (const table of ['observations', 'session_summaries']) {
      const cols = (store.db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name);
      expect(cols).toContain('branch');
      expect(cols).toContain('commit_sha');
    }
    expect(LATEST_SCHEMA_VERSION).toBe(81);
    expect(store.db.query('SELECT 1 AS ok FROM schema_versions WHERE version = 81').get()).toEqual({ ok: 1 });
  });

  it('stamps observations and a new summary with their checkout', () => {
    const mem = session('mem-stamp');
    const result = store.storeObservations(mem, 'proj',
      [obs('Stamped one', { branch: 'feature/x', commit_sha: SHA_A }), obs('Unstamped one')],
      summary(), 1, 0, undefined, undefined, { summaryGitHead: { branch: 'feature/x', commitSha: SHA_B } });
    const rows = store.db.query('SELECT title, branch, commit_sha FROM observations ORDER BY id').all();
    expect(rows).toEqual([
      { title: 'Stamped one', branch: 'feature/x', commit_sha: SHA_A },
      { title: 'Unstamped one', branch: null, commit_sha: null },
    ]);
    expect(store.db.query('SELECT branch, commit_sha FROM session_summaries WHERE id = ?').get(result.summaryId!))
      .toEqual({ branch: 'feature/x', commit_sha: SHA_B });
  });

  it('moves a same-prompt summary to a later stop commit, and keeps it when the stop has none', () => {
    const mem = session('mem-summary-update');
    const first = store.storeObservations(mem, 'proj', [], summary(), 1, 0, undefined, undefined,
      { summaryGitHead: { branch: 'main', commitSha: SHA_A } });
    store.storeObservations(mem, 'proj', [], summary(), 1, 0, undefined, undefined,
      { summaryGitHead: { branch: null, commitSha: SHA_B } });
    expect(store.db.query('SELECT branch, commit_sha FROM session_summaries WHERE id = ?').get(first.summaryId!))
      .toEqual({ branch: null, commit_sha: SHA_B });
    store.storeObservations(mem, 'proj', [], summary(), 1, 0, undefined, undefined, {});
    expect(store.db.query('SELECT branch, commit_sha FROM session_summaries WHERE id = ?').get(first.summaryId!))
      .toEqual({ branch: null, commit_sha: SHA_B });
  });

  it('validates optional checkout fields on import and leaves existing rows alone on replay', () => {
    const { observationIds, summaryId } = store.storeObservations(session('source'), 'proj', [obs('Note')], summary(), 1, 0);
    const [note] = store.getObservationsByIds(observationIds);
    const [recap] = store.getSessionSummariesByIds([summaryId!]);
    const unstamped = { branch: null, commit_sha: null };
    const detached = { branch: null, commit_sha: SHA_A };
    const cases = [
      [{ branch: undefined, commit_sha: undefined }, unstamped],
      [unstamped, unstamped],
      [{ branch: 'feature', commit_sha: 'bad' }, unstamped],
      [{ branch: 'bad\nname', commit_sha: SHA_A }, detached],
      [detached, detached],
    ] as const;
    for (const [index, [input, expected]] of cases.entries()) {
      const memory_session_id = session(`import-${index}`);
      const fields = { memory_session_id, ...input };
      const replay = { memory_session_id, branch: 'main', commit_sha: SHA_B };
      const observation = store.importObservation({ ...note, ...fields });
      const summaryRow = store.importSessionSummary({ ...recap, ...fields });
      expect(store.importObservation({ ...note, ...replay })).toEqual({ imported: false, id: observation.id });
      expect(store.importSessionSummary({ ...recap, ...replay })).toEqual({ imported: false, id: summaryRow.id });
      expect(store.db.query('SELECT branch, commit_sha FROM observations WHERE id = ?').get(observation.id)).toEqual(expected);
      expect(store.db.query('SELECT branch, commit_sha FROM session_summaries WHERE id = ?').get(summaryRow.id)).toEqual(expected);
    }
  });

  it('widens a Tier-0 merged row re-learned on another commit so it is never hidden', () => {
    const previous = process.env.CLAUDE_MEM_DEDUP_ENABLED;
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    try {
      const first = store.storeObservations(session('mem-branch-a'), 'proj',
        [obs('Shared lesson about the cache', { branch: 'feat', commit_sha: SHA_A })], null, 1, 0);
      const second = store.storeObservations(session('mem-branch-b'), 'proj',
        [obs('shared lesson about the cache.', { branch: 'main', commit_sha: SHA_B, narrative: 'other words' })], null, 1, 0);
      expect(second.mergedIntoExisting[0]).toBe(true);
      expect(second.observationIds[0]).toBe(first.observationIds[0]);
      expect(store.db.query('SELECT branch, commit_sha FROM observations WHERE id = ?').get(first.observationIds[0]))
        .toEqual({ branch: null, commit_sha: null });

      // Re-learned on the same commit: the row keeps its commit.
      const third = store.storeObservations(session('mem-branch-c'), 'proj',
        [obs('Another lesson', { branch: 'feat', commit_sha: SHA_A })], null, 1, 0);
      store.storeObservations(session('mem-branch-d'), 'proj',
        [obs('another lesson!', { branch: 'feat', commit_sha: SHA_A, narrative: 'again' })], null, 1, 0);
      expect(store.db.query('SELECT commit_sha FROM observations WHERE id = ?').get(third.observationIds[0]))
        .toEqual({ commit_sha: SHA_A });
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_MEM_DEDUP_ENABLED;
      else process.env.CLAUDE_MEM_DEDUP_ENABLED = previous;
    }
  });
});

describe('reused rows take the visibility of their newest learning', () => {
  let store: SessionStore;
  beforeEach(() => { store = new SessionStore(':memory:'); });
  afterEach(() => { store.close(); });
  const stamp = (id: number) => store.db.query('SELECT branch, commit_sha FROM observations WHERE id = ?').get(id);

  it('widens a row re-learned in the same session on another commit', () => {
    const id = store.createSDKSession('content-same', 'proj', 'prompt');
    store.updateMemorySessionId(id, 'mem-same');
    const first = store.storeObservations('mem-same', 'proj',
      [obs('Same lesson', { branch: 'feat', commit_sha: SHA_A })], null, 1, 0);
    const rowId = first.observationIds[0];

    // Same commit again: still hidden on other branches.
    store.storeObservations('mem-same', 'proj', [obs('Same lesson', { branch: 'feat', commit_sha: SHA_A })], null, 2, 0);
    expect(stamp(rowId)).toEqual({ branch: 'feat', commit_sha: SHA_A });

    // Switched to main in the same session and learned it again.
    const again = store.storeObservations('mem-same', 'proj', [obs('Same lesson', { branch: 'main', commit_sha: SHA_B })], null, 3, 0);
    expect(again.observationIds[0]).toBe(rowId);
    expect(stamp(rowId)).toEqual({ branch: null, commit_sha: null });
  });

  it('keeps the stamp when the same memory comes back with no commit (a replayed edit)', () => {
    const id = store.createSDKSession('content-unstamped', 'proj', 'prompt');
    store.updateMemorySessionId(id, 'mem-unstamped');
    const first = store.storeObservations('mem-unstamped', 'proj',
      [obs('Lesson', { branch: 'feat', commit_sha: SHA_A })], null, 1, 0);
    const replay = store.storeObservations('mem-unstamped', 'proj', [obs('Lesson')], null, 2, 0);
    expect(replay.observationIds[0]).toBe(first.observationIds[0]);
    expect(stamp(first.observationIds[0])).toEqual({ branch: 'feat', commit_sha: SHA_A });
  });

  it('widens a details variant re-learned on another commit', () => {
    const id = store.createSDKSession('content-variant', 'proj', 'prompt');
    store.updateMemorySessionId(id, 'mem-variant');
    store.storeObservations('mem-variant', 'proj', [obs('Variant', { facts: ['one'], commit_sha: SHA_A, branch: 'feat' })], null, 1, 0);
    // Same title and narrative with other facts: stored under its details hash.
    const variant = store.storeObservations('mem-variant', 'proj',
      [obs('Variant', { facts: ['two'], commit_sha: SHA_A, branch: 'feat' })], null, 2, 0);
    const variantId = variant.observationIds[0];
    expect(stamp(variantId)).toEqual({ branch: 'feat', commit_sha: SHA_A });
    const again = store.storeObservations('mem-variant', 'proj',
      [obs('Variant', { facts: ['two'], commit_sha: SHA_B, branch: 'main' })], null, 3, 0);
    expect(again.observationIds[0]).toBe(variantId);
    expect(stamp(variantId)).toEqual({ branch: null, commit_sha: null });
  });
});

describe('batch helpers', () => {
  const base = (over: Partial<PendingMessageWithId>): PendingMessageWithId => ({
    type: 'observation', prompt_number: 1, cwd: '/r', _persistentId: 1, _originalTimestamp: 1, ...over,
  });

  it('treats a commit change as a batch barrier', () => {
    expect(sameObservationContext(base({ commitSha: SHA_A, branch: 'x' }), base({ commitSha: SHA_A, branch: 'x' }))).toBe(true);
    expect(sameObservationContext(base({ commitSha: SHA_A }), base({ commitSha: SHA_B }))).toBe(false);
    expect(sameObservationContext(base({ commitSha: SHA_A, branch: 'x' }), base({ commitSha: SHA_A, branch: 'y' }))).toBe(false);
    expect(sameObservationContext(base({}), base({}))).toBe(true);
  });

  it('stamps observations only when every claimed observation agrees; summaries prefer their Stop', () => {
    expect(claimedGitHeads([base({ commitSha: SHA_A, branch: 'x' }), base({ commitSha: SHA_A, branch: 'x' })]))
      .toEqual({ observations: { branch: 'x', commitSha: SHA_A }, summary: { branch: 'x', commitSha: SHA_A } });
    expect(claimedGitHeads([base({ commitSha: SHA_A }), base({ commitSha: SHA_B })]).observations).toBeNull();
    expect(claimedGitHeads([base({ commitSha: SHA_A }), base({})]).observations).toBeNull();
    expect(claimedGitHeads([base({ commitSha: SHA_A, branch: 'x' }), base({ type: 'summarize', commitSha: SHA_B, branch: null })]))
      .toEqual({ observations: { branch: 'x', commitSha: SHA_A }, summary: { branch: null, commitSha: SHA_B } });
    expect(claimedGitHeads([])).toEqual({ observations: null, summary: null });
  });
});
