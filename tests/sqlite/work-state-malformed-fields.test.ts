import { describe, it, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createWorkStateSchema, getWorkStateEntries } from '../../src/services/sqlite/work-state.js';

// One unreadable row must not take the whole list with it: a corrupted or
// half-written `fields` blob used to make getWorkStateEntries throw, so every
// read of that project's work state failed.
describe('getWorkStateEntries tolerates a row whose fields do not parse', () => {
  function seed(fieldsValues: string[]) {
    const db = new Database(':memory:');
    createWorkStateSchema(db);
    const insert = db.prepare(
      'INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?)',
    );
    fieldsValues.forEach((fields, index) => {
      const epoch = (index + 1) * 1000;
      insert.run('acme', 'release', fields, new Date(epoch).toISOString(), epoch);
    });
    return db;
  }

  it('returns the good rows and reads the malformed one as empty fields', () => {
    const db = seed(['{"version":"1.0"}', '{ this is not json', '{"attempt":2}']);
    try {
      const entries = getWorkStateEntries(db, ['acme']);

      expect(entries).toHaveLength(3);
      expect(entries.map(entry => entry.fields)).toEqual([{ version: '1.0' }, {}, { attempt: 2 }]);
      expect(entries.map(entry => entry.created_at_epoch)).toEqual([1000, 2000, 3000]);
    } finally {
      db.close();
    }
  });

  it('reads a truncated blob as empty fields rather than failing', () => {
    const db = seed(['{"version":"1.0","blocked_on":"npm tok']);
    try {
      expect(getWorkStateEntries(db, ['acme']).map(entry => entry.fields)).toEqual([{}]);
    } finally {
      db.close();
    }
  });
});
