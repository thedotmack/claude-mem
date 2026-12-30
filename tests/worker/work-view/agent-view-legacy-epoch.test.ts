import { describe, expect, it, afterEach } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { buildAgentView, readAgentRecords, readEvidence } from '../../../src/services/work-view/agent-view.mjs';
import { reduceWorkState } from '../../../src/services/work-view/work-state-reduce.mjs';

const BASE = Date.UTC(2026, 5, 1, 12, 0, 0);
let store: SessionStore | undefined;

afterEach(() => {
  store?.close();
  store = undefined;
});

describe('Work View session and evidence epochs across units', () => {
  it('reports a legacy seconds session start and prompt evidence in milliseconds', () => {
    store = new SessionStore(':memory:');
    const sessionDbId = store.createSDKSession('legacy-chat', 'repo', 'Build the shared release report.');
    // A legacy writer stored started_at_epoch in seconds.
    store.db.prepare('UPDATE sdk_sessions SET started_at_epoch = ?, started_at = ? WHERE id = ?')
      .run(BASE / 1000, new Date(BASE).toISOString(), sessionDbId);
    const promptMs = BASE + 1_000;
    const promptId = store.saveUserPrompt('legacy-chat', 2, 'Follow up on the release', sessionDbId,
      undefined, undefined, promptMs / 1000);

    const state = reduceWorkState([], { currentProject: 'repo', currentProjectScope: ['repo'] });
    const records = readAgentRecords(store.db, { workState: state, now: BASE + 60_000 });

    const session = records.sessions.find((row: { id: number }) => row.id === sessionDbId);
    expect(session.started_at_epoch).toBe(BASE);

    const view = buildAgentView(state, records, { now: BASE + 60_000 });
    const request = view.humanRequests[0];
    expect(request.original.atEpoch).toBe(BASE);
    expect(request.startedAtEpoch).toBe(BASE);

    // The evidence drawer reads the same rows directly instead of through the list query.
    expect(readEvidence(store.db, 'prompt', promptId)?.created_at_epoch).toBe(promptMs);
    expect(readEvidence(store.db, 'session', sessionDbId)?.started_at_epoch).toBe(BASE);
  });
});
