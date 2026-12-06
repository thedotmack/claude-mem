import { expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { OBSERVATION_SUBSTRING_INDEX } from '../../../src/services/sqlite/observation-substring-index.js';

it('yields during backfill, keeps writes in sync across the cursor and resumes after abort', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'observation-index-'));
  const file = join(directory, 'test.db');
  const store = new SessionStore(file);
  const writer = new Database(file);
  const reader = new Database(file, { readonly: true });
  try {
    const insert = writer.query(`INSERT INTO observations(id, memory_session_id, project, type, title, created_at, created_at_epoch)
      VALUES (?, 'test-memory', 'test-project', 'discovery', ?, '2024-01-01', 1704067200000)`);
    const session = store.createSDKSession('test-content', 'test-project', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'test-memory');
    writer.transaction(() => {
      for (let id = 1; id <= 130; id++) insert.run(id, 'Original body');
      insert.run(200, 'prefarendpost');
    })();

    const search = new SessionSearch(store.db);
    const readSearch = new SessionSearch(reader, { readOnly: true });
    const lookup = (query: string) => readSearch.searchObservations(query, { includeObservationFiles: true }).map(row => row.id);
    const rowIds = (trigram: string) => reader.query<{ rowid: number }, [string]>(`
      SELECT rowid FROM ${OBSERVATION_SUBSTRING_INDEX} WHERE ${OBSERVATION_SUBSTRING_INDEX} MATCH ? ORDER BY rowid
    `).all(trigram).map(row => row.rowid);

    const controller = new AbortController();
    const pending = search.initializeObservationSubstringIndex(controller.signal);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(rowIds('ori').length).toBeGreaterThan(0);
    expect(rowIds('ori').length).toBeLessThan(130);
    expect(lookup('farend')).toEqual([200]);

    writer.exec(`UPDATE observations SET title = 'preupdatedpost' WHERE id IN (1, 130);
      DELETE FROM observations WHERE id IN (2, 129)`);
    insert.run(0, 'preinsertedpost');
    insert.run(201, 'preinsertedpost');
    expect(rowIds('upd')).toEqual([1]);
    expect(rowIds('ins')).toEqual([0]);
    expect(rowIds('ori')).not.toContain(2);
    controller.abort();
    await pending;

    const resumed = search.initializeObservationSubstringIndex();
    expect(rowIds('upd')).toEqual([1]);
    await resumed;
    expect(rowIds('ori')).toEqual(Array.from({ length: 126 }, (_, i) => i + 3));
    expect(rowIds('upd')).toEqual([1, 130]);
    expect(rowIds('ins')).toEqual([0, 201]);
    expect(lookup('farend')).toEqual([200]);

    writer.exec(`UPDATE observations SET title = 'prechangedpost' WHERE id = 130;
      DELETE FROM observations WHERE id = 201`);
    expect(rowIds('upd')).toEqual([1]);
    expect(rowIds('cha')).toEqual([130]);
    expect(rowIds('ins')).toEqual([0]);
  } finally {
    reader.close();
    writer.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
