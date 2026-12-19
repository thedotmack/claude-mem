// Run with bun scripts/bench-shared-record-heads.ts on each revision.
import { Database } from 'bun:sqlite';
import { SessionStore } from '../src/services/sqlite/SessionStore.js';
import { canonicalJson } from '../src/services/sync/CanonicalContent.js';
import { readSharedRecords } from '../src/services/work-view/shared-record-store.mjs';
import { createSharedBatch, createSharedEntry } from '../src/services/work-view/shared-records.mjs';

const db = new Database(':memory:');
const deviceId = 'benchmark';
new SessionStore(db).setLocalSyncDeviceId(deviceId);
const insert = db.prepare('INSERT INTO work_state_entries(project,list_name,fields,created_at,created_at_epoch) VALUES (?,?,?,?,?)');
db.transaction(() => {
  for (let i = 0; i < 1000; i++) {
    const batchId = 'batch-' + i;
    const entry = createSharedEntry({ batchId, writer: deviceId, kind: 'group', key: 'g-' + i,
      revision: '1', value: { title: 'request ' + i, detail: 'x'.repeat(4096) } });
    for (const row of createSharedBatch([entry], { writer: deviceId, batchId })) {
      insert.run('repo', row.listName, canonicalJson(row.fields), '2026-11-01T00:00:00Z', 1793491200000);
    }
  }
})();
insert.finalize();
for (const includeHistory of [false, true]) {
  const read = () => readSharedRecords(db, { deviceId, includeHistory });
  const expected = read();
  for (let i = 0; i < 5; i++) read();
  const times: number[] = [];
  for (let i = 0; i < 31; i++) {
    const start = performance.now();
    const actual = read();
    times.push(performance.now() - start);
    if (actual.revision !== expected.revision || actual.records.size !== 1000) throw new Error('unexpected shared state');
  }
  times.sort((a, b) => a - b);
  console.log(JSON.stringify({ includeHistory, revision: expected.revision, medianMs: times[15], p95Ms: times[29] }));
}
db.close();
