import { afterEach, beforeEach, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { DataRoutes } from '../../../src/services/worker/http/routes/DataRoutes.js';

const kinds = ['observations', 'summaries', 'prompts'] as const;
type Kind = typeof kinds[number];
const OLDER = Date.parse('2025-01-01T00:00:00Z');
const NEWER = Date.parse('2026-01-02T00:00:00Z');
let store: SessionStore;
let ids: Record<Kind, number[]>;

beforeEach(() => {
  store = new SessionStore(':memory:', { syncOpsEnabled: false });
  ids = { observations: [], summaries: [], prompts: [] };
  for (const [index, epoch] of [OLDER, NEWER / 1000, NEWER, NEWER + 1000, NEWER + 2000].entries()) {
    const project = index === 3 ? 'other-project' : 'selected-project';
    const platform = index === 4 ? 'claude' : 'codex';
    const content = `content-${index}`, memory = `memory-${index}`;
    const session = store.createSDKSession(content, project, 'ask', undefined, platform);
    store.ensureMemorySessionIdRegistered(session, memory);
    const actualEpoch = epoch < 1e12 ? epoch * 1000 : epoch;
    ids.observations.push(store.storeObservation(memory, project, {
      type: 'discovery', title: `Memory ${index}`, subtitle: null, narrative: `Finding ${index}`,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, actualEpoch).id);
    ids.summaries.push(store.importSessionSummary({
      memory_session_id: memory, project, request: `Summary ${index}`,
      investigated: null, learned: null, completed: null, next_steps: null, notes: null,
      files_read: null, files_edited: null, prompt_number: 1, discovery_tokens: 0,
      created_at: new Date(actualEpoch).toISOString(), created_at_epoch: actualEpoch,
    }).id);
    ids.prompts.push(store.saveUserPrompt(content, 1, `Prompt ${index}`, session));
    // Historical stores contain both units. Keep their ISO date and payload,
    // and reproduce that storage shape without rewriting rows in the reader.
    for (const [kind, table] of [['observations', 'observations'], ['summaries', 'session_summaries'], ['prompts', 'user_prompts']] as const) {
      store.db.prepare(`UPDATE ${table} SET created_at = ?, created_at_epoch = ? WHERE id = ?`)
        .run(new Date(actualEpoch).toISOString(), epoch, ids[kind].at(-1)!);
    }
  }
});
afterEach(() => store.close());

function read(kind: Kind, selected: number[], orderBy: 'date_asc' | 'date_desc' | 'relevance', limit?: number) {
  const options = { orderBy, limit, project: 'selected-project', platformSource: 'codex' };
  return kind === 'observations' ? store.getObservationsByIds(selected, options)
    : kind === 'summaries' ? store.getSessionSummariesByIds(selected, options)
    : store.getUserPromptsByIds(selected, options);
}

for (const kind of kinds) {
  for (const orderBy of ['date_asc', 'date_desc'] as const) {
    it(`orders selected ${kind} by their actual dates before applying ${orderBy} limits`, () => {
      const selected = ids[kind];
      const expected = orderBy === 'date_asc' ? selected.slice(0, 3) : selected.slice(0, 3).reverse();
      expect(read(kind, selected, orderBy).map(row => row.id)).toEqual(expected);
      // With only the old millisecond and new second rows, LIMIT 1 must not
      // discard the requested chronological result before it is returned.
      const pair = selected.slice(0, 2);
      expect(read(kind, pair, orderBy, 1).map(row => row.id)).toEqual([orderBy === 'date_asc' ? pair[0] : pair[1]]);
      const rows = read(kind, selected, orderBy);
      expect(rows.find(row => row.id === selected[1])?.created_at_epoch).toBe(NEWER / 1000);
      expect(rows.find(row => row.id === selected[2])?.created_at_epoch).toBe(NEWER);
    });
  }
  it(`retains relevance order and its limit for selected ${kind} with mixed timestamp units`, () => {
    const selected = [ids[kind][1], ids[kind][0], ids[kind][2]];
    expect(read(kind, selected, 'relevance', 2).map(row => row.id)).toEqual(selected.slice(0, 2));
  });
}

for (const orderBy of ['date_asc', 'date_desc'] as const) {
  it(`returns the requested ${orderBy} memory through the real HTTP batch endpoint`, async () => {
    const app = express();
    app.use(express.json());
    new DataRoutes({} as any, { getSessionStore: () => store, getChromaSync: () => null } as any,
      {} as any, {} as any, {} as any, Date.now()).setupRoutes(app);
    const server = await new Promise<Server>(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No owned HTTP listener');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/observations/batch`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ids.observations.slice(0, 2), orderBy, limit: 1,
          project: 'selected-project', platformSource: 'codex' }),
      });
      expect(response.status).toBe(200);
      const rows = await response.json() as Array<{ id: number; created_at_epoch: number }>;
      expect(rows.map(row => row.id)).toEqual([ids.observations[orderBy === 'date_asc' ? 0 : 1]]);
      expect(rows[0].created_at_epoch).toBe(orderBy === 'date_asc' ? OLDER : NEWER / 1000);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
}
