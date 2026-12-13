import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { ProgressiveMemorySearch } from '../../src/services/worker/ProgressiveMemorySearch.js';
import type { SearchManager } from '../../src/services/worker/SearchManager.js';
import type { MemoryIndexRow } from '../../src/shared/progressive-search.js';

let db: Database;
let store: SessionStore;
const project = 'mixed-epoch-timeline';
const epoch = Date.UTC(2026, 11, 8, 12);
type Kind = MemoryIndexRow['kind'];

beforeEach(() => { db = new Database(':memory:'); store = new SessionStore(db); });
afterEach(() => db.close());

function seed(kind: Kind, at: number, seconds: boolean, title: string, target = project): MemoryIndexRow {
  const memory = store.getOrCreateManualSession(target);
  let id: number;
  if (kind === 'observation') {
    id = store.storeObservation(memory, target, {
      type: 'decision', title, subtitle: null, narrative: title + ' body',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, at).id;
  } else if (kind === 'summary') {
    id = store.storeSummary(memory, target, {
      request: title, investigated: title + ' body', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, at).id;
  } else {
    const session = db.query('SELECT id, content_session_id FROM sdk_sessions WHERE memory_session_id = ?').get(memory) as { id: number; content_session_id: string };
    id = store.saveUserPrompt(session.content_session_id, at, title, session.id);
  }
  const table = kind === 'observation' ? 'observations' : kind === 'summary' ? 'session_summaries' : 'user_prompts';
  const storedEpoch = seconds ? at / 1000 : at;
  db.query(`UPDATE ${table} SET created_at_epoch = ? WHERE id = ?`).run(storedEpoch, id);
  return { id: kind === 'summary' ? `S${id}` : kind === 'prompt' ? `P${id}` : String(id), kind,
    project: target, title, createdAt: storedEpoch, type: kind === 'observation' ? 'decision' : null };
}

function timeline(anchor: MemoryIndexRow, before: number, after: number): MemoryIndexRow[] {
  const search = new ProgressiveMemorySearch({} as SearchManager, store) as unknown as {
    timeline(anchor: MemoryIndexRow, before: number, after: number): MemoryIndexRow[];
  };
  return search.timeline(anchor, before, after);
}

test.each([false, true])('selects nearest cross-kind neighbors around a seconds=%s anchor', seconds => {
  seed('observation', epoch - 60_000, true, 'distant seconds');
  seed('summary', epoch + 60_000, false, 'distant milliseconds');
  const before = seed('summary', epoch - 1000, !seconds, 'immediately before');
  const anchor = seed('observation', epoch, seconds, 'anchor');
  const after = seed('prompt', epoch + 1000, !seconds, 'immediately after');
  seed('observation', epoch + 1, false, 'other project', 'outside');
  expect(timeline(anchor, 1, 1)).toEqual([before, anchor, after]);
  expect(timeline(anchor, 0, 1)).toEqual([anchor, after]);
  expect(timeline(anchor, 1, 0)).toEqual([before, anchor]);
});

test('orders equal instants by kind and ID even when their stored units differ', () => {
  const first = seed('observation', epoch, true, 'first');
  const second = seed('observation', epoch, false, 'second');
  const prompt = seed('prompt', epoch, true, 'prompt');
  const summary = seed('summary', epoch, false, 'summary');
  expect(timeline(second, 1, 2)).toEqual([first, second, prompt, summary]);
  expect(timeline(prompt, 2, 1)).toEqual([first, second, prompt, summary]);
});

test('keeps a millisecond anchor between adjacent integer-second neighbors', () => {
  const before = seed('observation', epoch, true, 'before fractional second');
  const anchor = seed('observation', epoch + 501, false, 'millisecond anchor');
  const after = seed('summary', epoch + 1000, true, 'after fractional second');
  expect(timeline(anchor, 1, 1)).toEqual([before, anchor, after]);
});

test('shallow recall can select a stronger nearby memory across the historical unit boundary', async () => {
  seed('observation', epoch - 60_000, true, 'distant unrelated');
  const target = seed('summary', epoch - 1000, false, 'Authentication token expiry');
  const anchor = seed('observation', epoch, true, 'Authentication');
  const manager = { search: async () => ({ observations: [store.getObservationById(Number(anchor.id))!], sessions: [], prompts: [] }) } as unknown as SearchManager;
  const result = await new ProgressiveMemorySearch(manager, store).run({
    query: 'Authentication token expiry', project, maxDetails: 1, depthBefore: 1, depthAfter: 0,
  });
  expect(result.step).toBe(3);
  expect(result.observations.map(row => row.id)).toEqual([target.id]);
  expect(result.observations[0].content).toContain('Authentication token expiry body');
});
