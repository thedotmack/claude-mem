import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModeConfig } from '../../../src/services/domain/types.js';
import { replayHistoricalChats } from '../../../src/services/history-import/replay.js';
import type { HistoricalChat } from '../../../src/services/history-import/sources.js';
import { HistoryReplayStore } from '../../../src/services/history-import/store.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const mode: ModeConfig = JSON.parse(readFileSync(new URL('../../../plugin/modes/code.json', import.meta.url), 'utf8'));
const first = 'The release will use the new database format.';
const second = 'The team will validate the migration on Friday.';

function replay(sessions: SessionStore, project: string, texts: string[], projectId = 'p1', excludedProjects = '') {
  const chat: HistoricalChat = { source: 'claude', id: 'c1', project, projectId, projectOrigin: 'export',
    messages: texts.map((text, i) => ({ id: String(i), timestampMs: 1000 + i, role: 'user', text })) };
  return replayHistoricalChats([chat], new HistoryReplayStore(sessions), async () => ({
    model: 'test', async observe(_system, evidence) {
      const passage = JSON.parse(evidence).current.passages[0];
      return `<observation><source_id>${passage.id}</source_id><type>discovery</type></observation>`;
    },
  }), mode, Infinity, () => {}, excludedProjects);
}

for (const legacy of [false, true]) {
  test(`resumes into the original project after a catalog rename (v77 upgrade: ${legacy})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cmem-project-rename-'));
    const path = join(dir, 'history.db');
    let store = new SessionStore(path);
    try {
      expect((await replay(store, 'Alpha', [first])).stored).toBe(1);
      const initial = store.db.query('SELECT id, memory_session_id, project FROM observations').get();
      if (legacy) {
        store.db.exec('DROP TABLE IF EXISTS history_replay_projects; DELETE FROM schema_versions WHERE version = 78; PRAGMA user_version = 77');
      }
      store.close();
      store = new SessionStore(path);
      expect(await replay(store, 'Beta', [first, second])).toMatchObject({ existing: 1, stored: 1, calls: 1 });
      const rows = store.db.query('SELECT id, memory_session_id, project FROM observations ORDER BY id').all();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual(initial);
      expect(rows[1]).toMatchObject({ memory_session_id: (initial as {memory_session_id: string}).memory_session_id, project: 'Alpha' });
      expect(await replay(store, 'Gamma', [first, second])).toMatchObject({ existing: 2, calls: 0 });
      await expect(replay(store, 'Beta', ['The previous decision was revised.'])).rejects.toThrow('changed');
      await expect(replay(store, 'Beta', [first], 'another-project')).rejects.toThrow('changed');
    } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
  });
}

test('an upgrade does not bind a group to a project renamed after import', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmem-project-remap-'));
  const path = join(dir, 'history.db');
  let store = new SessionStore(path);
  try {
    await replay(store, 'Alpha', [first]);
    store.db.run(`UPDATE observations SET project = 'Renamed'`);
    store.db.exec('DROP TABLE IF EXISTS history_replay_projects; DELETE FROM schema_versions WHERE version = 78; PRAGMA user_version = 77');
    store.close();
    store = new SessionStore(path);
    expect(store.db.query('SELECT COUNT(*) AS n FROM history_replay_projects').get()).toEqual({ n: 0 });
    expect(await replay(store, 'Alpha', [first, second])).toMatchObject({ existing: 1, stored: 1 });
    expect(store.db.query('SELECT project FROM history_replay_projects').all()).toEqual([{ project: 'Alpha' }]);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('remembers the project when the first imported turn was a skip', async () => {
  const store = new SessionStore(':memory:');
  try {
    expect(await replay(store, 'Alpha', ['thanks'])).toMatchObject({ calls: 0, skipped: 1 });
    expect(await replay(store, 'Beta', ['thanks', second])).toMatchObject({ calls: 1, existing: 1, stored: 1 });
  } finally { store.close(); }
});

test('a retained destination still honors exclusions and the session deletion cutoff', async () => {
  const store = new SessionStore(':memory:');
  try {
    await replay(store, 'Alpha', [first]);
    expect(await replay(store, 'Beta', [first, second], 'p1', 'Alpha')).toMatchObject({ calls: 0, stored: 0 });
    const session = store.db.query<{ content_session_id: string; memory_session_id: string }, []>(
      'SELECT content_session_id, memory_session_id FROM sdk_sessions'
    ).get()!;
    store.markSessionDeleted('claude', session.content_session_id, session.memory_session_id);
    store.db.run('DELETE FROM sdk_sessions');
    expect(await replay(store, 'Beta', [first, second])).toMatchObject({ stored: 0 });
    expect(store.db.query('SELECT COUNT(*) AS n FROM sdk_sessions').get()).toEqual({ n: 0 });
  } finally { store.close(); }
});

test('an unprovable legacy skip can still be resumed with the original catalog', async () => {
  const store = new SessionStore(':memory:');
  try {
    await replay(store, 'Alpha', ['thanks']);
    store.db.run('DELETE FROM history_replay_projects');
    await expect(replay(store, 'Beta', ['thanks', second])).rejects.toThrow('changed');
    expect(store.db.query('SELECT COUNT(*) AS n FROM history_replay_projects').get()).toEqual({ n: 0 });
    expect(await replay(store, 'Alpha', ['thanks', second])).toMatchObject({ calls: 1, existing: 1, stored: 1 });
    expect(await replay(store, 'Beta', ['thanks', second])).toMatchObject({ calls: 0, existing: 2 });
  } finally { store.close(); }
});
