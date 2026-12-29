import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { ModeConfig } from '../../../src/services/domain/types.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { HistoryReplayStore } from '../../../src/services/history-import/store.js';
import {
  IncompleteObserverOutputError, replayHistoricalChats, sourcePassages, type ChatObserver,
} from '../../../src/services/history-import/replay.js';
import type { HistoricalChat } from '../../../src/services/history-import/sources.js';

const mode: ModeConfig = JSON.parse(readFileSync(new URL('../../../plugin/modes/code.json', import.meta.url), 'utf8'));
// Repository text stands in for the source turns; no transcript or observer output is fabricated beyond the reply format.
const [first, second] = mode.prompts.system_identity.split('\n').map(line => line.trim()).filter(line => sourcePassages(line, line, 1).length);

function chat(): HistoricalChat {
  return {
    id: 'conversation-1', source: 'claude-code', project: 'Dates', projectId: 'p1', projectOrigin: 'export',
    messages: [
      { id: 'm1', role: 'user', text: first, timestampMs: 1_000 },
      { id: 'm2', role: 'user', text: second, timestampMs: 2_000 },
    ],
  };
}

function observer(replies: Array<() => string>): ChatObserver {
  let call = 0;
  return { model: 'observer-model', async observe() { return replies[call++](); } };
}

test('a cut-off observer reply leaves that turn retryable and the run goes on to the next turn', async () => {
  const sessions = new SessionStore(':memory:');
  try {
    const store = new HistoryReplayStore(sessions);
    const reply = `<observation><source_id>${sourcePassages(second, second, 2)[0].id}</source_id><type>discovery</type></observation>`;
    // One observer for the run, handed out for each turn.
    const replies = observer([
      () => { throw new IncompleteObserverOutputError('Observer output was incomplete.'); },
      () => reply,
    ]);
    const result = await replayHistoricalChats([chat()], store, async () => replies, mode, Infinity, () => {});

    expect(result).toEqual({ calls: 2, stored: 1, existing: 0, skipped: 0, unverified: 1, limited: false });
    const rows = sessions.db.query<{ facts: string }, []>('SELECT facts FROM observations').all();
    expect(rows.map(row => JSON.parse(row.facts))).toEqual([[sourcePassages(second, second, 2)[0].text]]);
    // The cut-off turn has no receipt, so a rerun asks about it again.
    expect(sessions.db.query('SELECT count(*) AS n FROM history_replay_receipts').get()).toEqual({ n: 1 });
  } finally {
    sessions.close();
  }
});

test('a transport failure still stops the run', async () => {
  const sessions = new SessionStore(':memory:');
  try {
    const run = replayHistoricalChats([chat()], new HistoryReplayStore(sessions), async () => observer([
      () => { throw new Error('Could not reach the observer.'); },
    ]), mode, Infinity, () => {});
    await expect(run).rejects.toThrow('Could not reach the observer.');
    expect(sessions.db.query('SELECT count(*) AS n FROM history_replay_receipts').get()).toEqual({ n: 0 });
  } finally {
    sessions.close();
  }
});
