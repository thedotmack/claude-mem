/**
 * Local chronological control. Only already-eligible observation rows are passed
 * over stdin. Build FTS incrementally so even term frequencies are time-scoped.
 */
import { Database } from 'bun:sqlite';
import { OBSERVATIONS_FTS_TRIGGERS_SQL, SessionSearch } from '../../src/services/sqlite/SessionSearch';

interface Case { index: number; at: number; query: string }
interface Row { id: number; at: number; title: string; kind: string }
const input: { rows: Row[]; cases: Case[] } = JSON.parse(await Bun.stdin.text());
const db = new Database(':memory:');
db.exec(`
    CREATE TABLE observations (
      id INTEGER PRIMARY KEY, created_at_epoch INTEGER, title TEXT, type TEXT,
      project TEXT DEFAULT 'fixture', discovery_tokens INTEGER DEFAULT 0,
      subtitle TEXT, narrative TEXT, text TEXT, facts TEXT, concepts TEXT, metadata TEXT, merged_into_project TEXT
    );
    CREATE VIRTUAL TABLE observations_fts USING fts5(
      title,subtitle,narrative,text,facts,concepts,content='observations',content_rowid='id'
    );
    ${OBSERVATIONS_FTS_TRIGGERS_SQL}
`);
const insert = db.prepare('INSERT INTO observations (id,created_at_epoch,title,type) VALUES (?,?,?,?)');
const search = new SessionSearch(db, { readOnly: true });
const results: Record<number, number[]> = {};
let n = 0;
input.rows.sort((a,b) => a.at - b.at || a.id - b.id);
for (const item of input.cases.sort((a,b) => a.at - b.at)) {
  while (n < input.rows.length && input.rows[n].at < item.at) {
    const row = input.rows[n++];
    insert.run(row.id, row.at, row.title, row.kind);
  }
  results[item.index] = search.searchObservations(item.query, { project: 'fixture', limit: 10 })
    .map(row => {
      if (row.created_at_epoch >= item.at) throw new Error('Unexpected future record');
      return row.id;
    });
}
db.close();
process.stdout.write(JSON.stringify(results));
