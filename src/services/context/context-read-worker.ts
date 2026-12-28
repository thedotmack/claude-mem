import { Database } from 'bun:sqlite';
import { parentPort } from 'node:worker_threads';
import { DB_PATH } from '../../shared/paths.js';
import { getProjectContext } from '../../utils/project-name.js';
import { ModeManager } from '../domain/ModeManager.js';
import { resolveRuntimeContext } from '../hooks/runtime-selector.js';
import { SQLITE_BUSY_TIMEOUT_MS, openReaderDatabase } from '../sqlite/connection.js';
import { projectReadKeys } from '../sqlite/project-read-keys.js';
import { getWorkStateEntries, scopeWorkStateEntries } from '../sqlite/work-state.js';
import { SessionSearch } from '../sqlite/SessionSearch.js';
import { hasContextMemory } from './ObservationCompiler.js';
import { generateContextWithStats } from './ContextBuilder.js';
import type { ContextReadReply, ContextReadRequest } from './ContextReadProtocol.js';
import { oneAtATime } from './one-at-a-time.js';

if (!parentPort) throw new Error('Context reader requires a worker thread');
const port = parentPort;

function readDatabase<T>(read: (db: Database) => T): T {
  const db = openReaderDatabase(DB_PATH);
  try {
    db.run(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    db.run('PRAGMA query_only = ON');
    return read(db);
  } finally {
    db.close();
  }
}

/**
 * Keyword search keeps one read-only connection for the life of this thread.
 * It is not `query_only`: SessionSearch builds fts5vocab tables in the
 * connection's temp schema to pick rare terms (#4804), and query_only refuses
 * even temp DDL, which silently degraded long and multi-word queries. The
 * read-only open still refuses every write to the database. Keeping the
 * connection also reuses those vocab tables and never closes a connection
 * under SessionSearch's prepared statements.
 */
let keywordSearch: SessionSearch | null = null;

function keywordSearchReader(): SessionSearch {
  if (keywordSearch) return keywordSearch;
  const db = openReaderDatabase(DB_PATH);
  try {
    db.run(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    keywordSearch = new SessionSearch(db, { readOnly: true });
  } catch (error) {
    db.close();
    throw error;
  }
  return keywordSearch;
}

async function execute(request: ContextReadRequest): Promise<unknown> {
  switch (request.method) {
    case 'render':
      if (resolveRuntimeContext().runtime !== 'worker') throw new Error('Context render reader only supports local SQLite');
      ModeManager.getInstance().useModeSnapshot(request.input.mode, request.input.globalMode);
      return generateContextWithStats(request.input.context, request.input.forHuman, { config: request.input.config });
    case 'readKeys':
      return readDatabase(db => projectReadKeys(db, request.input.projects));
    case 'workState':
      return readDatabase(db => scopeWorkStateEntries(
        getWorkStateEntries(db, projectReadKeys(db, request.input.projects), undefined, request.input.localDeviceId),
        request.input.checkoutProjects ?? request.input.projects,
      ));
    case 'hasObservations':
      // The protocol name also identifies the read in timeout telemetry.
      return readDatabase(db => hasContextMemory({ db }, request.input.projects, request.input.platformSource));
    case 'projectsForCwd':
      return getProjectContext(request.input.cwd).allProjects;
    case 'searchObservations':
      return keywordSearchReader().searchObservations(request.input.query, request.input.options);
    case 'searchSessions':
      return keywordSearchReader().searchSessions(request.input.query, request.input.options);
    case 'searchUserPrompts':
      return keywordSearchReader().searchUserPrompts(request.input.query, request.input.options);
    case 'searchObservationsWithMatch':
      return keywordSearchReader().searchObservationsWithMatch(request.input.query, request.input.options);
    case 'searchSessionsWithMatch':
      return keywordSearchReader().searchSessionsWithMatch(request.input.query, request.input.options);
  }
}

/**
 * Renders run one at a time: each sets the thread's mode snapshot, then awaits
 * inside generateContextWithStats, so a second render started meanwhile would
 * swap the mode under the first one's icons and legend.
 */
const nextRender = oneAtATime();

function run(request: ContextReadRequest): Promise<unknown> {
  return request.method === 'render' ? nextRender(() => execute(request)) : execute(request);
}

port.on('message', async (request: ContextReadRequest) => {
  try {
    const result = await run(request);
    port.postMessage({ id: request.id, ok: true, result } satisfies ContextReadReply);
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    port.postMessage({ id: request.id, ok: false, error: { name: failure.name, message: failure.message } } satisfies ContextReadReply);
  }
});
