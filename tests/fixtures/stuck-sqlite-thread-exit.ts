import { writeSync } from 'node:fs';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { Database } from 'bun:sqlite';
import { exitWorkerProcess } from '../../src/services/server/exitWorkerProcess.js';

// A worker thread stays inside one long bun:sqlite statement while the main thread ends the process, like the
// context reader at a worker restart (#7404). Usage: bun stuck-sqlite-thread-exit.ts <exit-worker-process|process-exit>
if (isMainThread) {
  const mode = process.argv[2];
  const worker = new Worker(new URL(import.meta.url));
  // The test needs this line: without it, a fixture that crashed would look like a process that ended.
  worker.once('message', () => setTimeout(() => {
    writeSync(1, 'exiting with a thread inside SQLite\n');
    if (mode === 'process-exit') process.exit(0);
    else exitWorkerProcess(0);
  }, 500));
} else {
  const db = new Database(':memory:');
  parentPort!.postMessage('started');
  db.query('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2000000000) SELECT sum(x) FROM c').get();
}
