import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, it } from 'bun:test';
import {
  createTranscriptMetaSchema, listSourceObservationIds, metaForTurn, saveMetaObservation, searchMetaObservations,
} from '../../../src/services/sqlite/transcript-meta.js';

let db: Database;
const note = {
  projects: ['alpha'], text: 'Prefer push notifications', sourceEventIds: [1, 2], sourceObservationIds: [11],
};
const query = { projects: ['alpha'], match: '"notifications"', limit: 3 };

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE sdk_sessions(id INTEGER PRIMARY KEY, memory_session_id TEXT UNIQUE, project TEXT, platform_source TEXT);
    CREATE TABLE transcript_events(id INTEGER PRIMARY KEY, session_db_id INTEGER, prompt_number INTEGER, created_at_epoch INTEGER);
    CREATE TABLE observations(id INTEGER PRIMARY KEY, memory_session_id TEXT, prompt_number INTEGER, project TEXT,
      title TEXT, subtitle TEXT, text TEXT, facts TEXT, narrative TEXT);
    INSERT INTO sdk_sessions VALUES (1,'a','alpha','claude'), (2,'b','alpha','codex'), (3,'c','beta','claude');
    INSERT INTO transcript_events VALUES (1,1,1,100), (2,1,2,200), (3,2,1,300), (4,3,1,400);
    INSERT INTO observations(id,memory_session_id,prompt_number,project) VALUES
      (11,'a',1,'alpha'), (12,'a',3,'alpha'), (13,'b',1,'alpha'), (14,'c',1,'beta'), (15,'a',1,'beta');
  `);
});
afterEach(() => db.close());

it('reads an old database without creating the archive or requesting inference', () => {
  expect(metaForTurn(db, 1, 1)).toEqual([]);
  expect(listSourceObservationIds(db, 1, 1)).toEqual([]);
  expect(searchMetaObservations(db, query)).toEqual([]);
  expect(db.query("SELECT name FROM sqlite_master WHERE name = 'transcript_meta'").get()).toBeNull();
});

it('deduplicates repeated findings, retains both sets of edges, and traces a note from either turn', () => {
  createTranscriptMetaSchema(db);
  const saved = db.transaction(() => saveMetaObservation(db, note)).immediate();
  createTranscriptMetaSchema(db);
  expect(saveMetaObservation(db, {
    ...note, sourceEventIds: [2, 1, 2], sourceObservationIds: [11, 11], question: 'A new question',
  })).toEqual(saved);
  expect(listSourceObservationIds(db, 1, 1)).toEqual([11]);
  expect(listSourceObservationIds(db, 1, 2)).toEqual([]);
  expect(metaForTurn(db, 1, 1)).toEqual([saved]);
  expect(metaForTurn(db, 1, 2)).toEqual([saved]);
  expect(metaForTurn(db, 2, 1)).toEqual([]);
  expect(db.query('SELECT meta_id FROM transcript_meta_observations WHERE observation_id=11').all()).toEqual([{ meta_id: saved.id }]);
  expect(db.query('SELECT COUNT(*) AS n FROM observations').get()).toEqual({ n: 5 });
});

it('allows a missed turn without an original observation and keeps private text out of the index', () => {
  createTranscriptMetaSchema(db);
  const saved = saveMetaObservation(db, {
    ...note, sourceEventIds: [2], sourceObservationIds: [], text: '<private>irrelevant</private>Reconnected',
  });
  expect(saved.text).toBe('Reconnected');
  expect(metaForTurn(db, 1, 2)).toEqual([saved]);
  expect(searchMetaObservations(db, { ...query, match: 'irrelevant' })).toEqual([]);
  expect(searchMetaObservations(db, { ...query, match: 'reconnected' })).toEqual([saved]);
});

it('rejects unrelated observations, stale IDs, mixed sessions and out-of-scope writes atomically', () => {
  createTranscriptMetaSchema(db);
  for (const patch of [
    { sourceEventIds: [] }, { sourceEventIds: [1, 2, 3] }, { sourceEventIds: [1, 4] }, { sourceEventIds: [1, 999] },
    { sourceObservationIds: [12] }, { sourceObservationIds: [13] }, { sourceObservationIds: [11, 14] },
    { sourceObservationIds: [15] }, { sourceObservationIds: [11, 999] }, { sourceObservationIds: [1.5] },
    { projects: [] }, { projects: ['beta'] }, { platformSource: 'codex' }, { text: '<private>secret</private>' },
  ]) expect(() => saveMetaObservation(db, { ...note, ...patch })).toThrow();
  expect(searchMetaObservations(db, query)).toEqual([]);
  expect(db.query('SELECT COUNT(*) AS n FROM transcript_meta_events').get()).toEqual({ n: 0 });
});

it('excludes only the turn used to locate a finding and still scopes every citation', () => {
  createTranscriptMetaSchema(db);
  const saved = saveMetaObservation(db, note);
  const excludeTurn = { sessionDbId: 1, promptNumber: 2 };
  expect(searchMetaObservations(db, { ...query, excludeTurn })).toEqual([saved]);
  expect(searchMetaObservations(db, { ...query, excludeTurn, dateEnd: 199 })).toEqual([]);
  expect(searchMetaObservations(db, { ...query, excludeTurn: { sessionDbId: 1, promptNumber: 1 } })).toEqual([]);
  expect(searchMetaObservations(db, { ...query, excludeTurn: { sessionDbId: 2, promptNumber: 1 } })).toEqual([saved]);
});

it('scopes FTS matches by project, platform and the dates of every source', () => {
  createTranscriptMetaSchema(db);
  const saved = saveMetaObservation(db, note);
  expect(searchMetaObservations(db, { ...query, projects: ['ALPHA'], dateStart: 100, dateEnd: 200 })).toEqual([saved]);
  for (const patch of [{ projects: [] }, { projects: ['beta'] }, { platformSource: 'codex' }, { dateStart: 101 }, { dateEnd: 199 }]) {
    expect(searchMetaObservations(db, { ...query, ...patch })).toEqual([]);
  }
});

it.each([
  'DELETE FROM transcript_events WHERE id=2',
  'DELETE FROM observations WHERE id=11',
  "UPDATE observations SET title='Redacted' WHERE id=11",
])('removes the note, both edge directions and the FTS match on %s', sql => {
  createTranscriptMetaSchema(db);
  saveMetaObservation(db, note);
  db.run(sql);
  expect(searchMetaObservations(db, query)).toEqual([]);
  for (const table of ['transcript_meta', 'transcript_meta_events', 'transcript_meta_observations']) {
    expect(db.query(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  }
  expect(db.query("SELECT rowid FROM transcript_meta_fts WHERE transcript_meta_fts MATCH 'notifications'").all()).toEqual([]);
});
