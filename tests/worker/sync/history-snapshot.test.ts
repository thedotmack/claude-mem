import { Database } from 'bun:sqlite';
import { expect, it } from 'bun:test';
import { nativeHistoryPages } from '../../../scripts/sync-history.ts';

function scan(ids: string[]) {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE observations(id INTEGER PRIMARY KEY, synced_at INTEGER, origin_device_id TEXT)');
    const insert = db.prepare('INSERT INTO observations VALUES (?, 1, NULL)');
    db.transaction(() => {
      for (const id of ids) insert.run(id);
      db.run("INSERT INTO observations VALUES (2001, 1, 'replica')");
    })();
    const pages = [...nativeHistoryPages(db, 'observation')];
    expect(pages.every(page => page.length > 0 && page.length <= 1000)).toBe(true);
    return pages.flatMap(page => page.map(row => row.id));
  } finally {
    db.close();
  }
}

it('reads each native ID once when the first page crosses a decimal digit boundary', () => {
  const ids = Array.from({ length: 1005 }, (_, i) => String(i + 1));
  const actual = scan(ids);
  expect(actual).toHaveLength(ids.length);
  expect(actual).toEqual(ids);
});

it('keeps sparse lower IDs and exact 64-bit IDs when advancing the history cursor', () => {
  // Sorting as text puts 1000…1999 before 2. A numeric cursor at 1999 then loses 2.
  const ids = ['2', ...Array.from({ length: 1000 }, (_, i) => String(1000 + i)), '9007199254740993'];
  const actual = scan(ids);
  expect(actual).toHaveLength(ids.length);
  expect(actual).toEqual(ids);
});
