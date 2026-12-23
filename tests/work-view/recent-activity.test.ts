import { expect, test } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { buildAgentView, readAgentRecords } from '../../src/services/work-view/agent-view.mjs';
import { reduceWorkState } from '../../src/services/work-view/work-state-reduce.mjs';

test('My Work picks the newest observation and outcome across seconds and milliseconds', () => {
  const store = new SessionStore(':memory:');
  try {
    const now = Date.UTC(2026, 11, 9, 12);
    const session = store.createSDKSession('session', 'repo', 'Choose a colour');
    store.ensureMemorySessionIdRegistered(session, 'memory');
    for (const [number, colour] of [[1, 'red'], [2, 'blue']] as const) {
      const time = now - (3 - number) * 1000;
      const observation = store.storeObservation('memory', 'repo', {
        type: 'discovery', title: colour, subtitle: null, facts: [], narrative: colour,
        concepts: [], files_read: [], files_modified: [],
      }, number, 0, time);
      const summary = store.storeSummary('memory', 'repo', {
        request: 'Choose a colour', investigated: 'colours', learned: colour,
        completed: `Chose ${colour}`, next_steps: null, notes: null,
      }, number, 0, time);
      if (number === 2) {
        // The newer records came from a database that stored seconds.
        store.db.run('UPDATE observations SET created_at_epoch = ? WHERE id = ?', [time / 1000, observation.id]);
        store.db.run('UPDATE session_summaries SET created_at_epoch = ? WHERE id = ?', [time / 1000, summary.id]);
      }
    }

    const state = reduceWorkState([], { currentProject: 'repo' });
    const records = readAgentRecords(store.db, { workState: state, now, observationLimit: 1, summaryLimit: 1 });
    const view = buildAgentView(state, records, { now });

    expect(view.recentActivity.map(row => row.title)).toEqual(['blue']);
    expect(view.recentActivity[0].at).toBe(new Date(now - 1000).toISOString());
    expect(view.agents[0].work[0].outcome?.text).toBe('Chose blue');
  } finally {
    store.close();
  }
});

test('My Work limits recent requests by the time asked across seconds and milliseconds', () => {
  const store = new SessionStore(':memory:');
  try {
    const now = Date.UTC(2026, 11, 9, 12);
    for (const [session, epoch] of [
      ['newest', (now - 1000) / 1000],
      ['older', now - 2000],
      ['expired', (now - 15 * 86400000) / 1000],
    ] as const) {
      const ask = `Fix the ${session} deployment script`;
      const sessionId = store.createSDKSession(session, 'repo', ask);
      const id = store.saveUserPrompt(session, 1, ask, sessionId);
      store.db.run('UPDATE user_prompts SET created_at_epoch = ? WHERE id = ?', [epoch, id]);
    }

    const state = reduceWorkState([], { currentProject: 'repo' });
    const records = readAgentRecords(store.db, { now, requestSessionLimit: 1 });
    expect(records.prompts.map(row => row.prompt_text)).toEqual(['Fix the newest deployment script']);
    const view = buildAgentView(state, records, { now });
    expect(view.humanRequests[0].original.atEpoch).toBe(now - 1000);
    expect(readAgentRecords(store.db, { now }).prompts).toHaveLength(2);
  } finally {
    store.close();
  }
});
