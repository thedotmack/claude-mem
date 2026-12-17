import path from 'path';
import { existsSync } from 'fs';
import { logger } from '../../utils/logger.js';
import { emitRemapProject, hasSyncLane } from '../sync/remap-outbox.js';
import { resolveDbPath } from '../../shared/paths.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { openConfiguredSqliteDatabase } from '../sqlite/connection.js';

export interface ProjectMergeResult {
  from: string;
  into: string;
  mergedObservations: number;
  mergedSummaries: number;
  dryRun: boolean;
}

class DryRunRollback extends Error {}

/**
 * `claude-mem project merge <from> <into>` (plan-20 step 2): fold the memory
 * stored under project `from` into project `into`, e.g. the old per-folder keys
 * of directories a CLAUDE_MEM_PROJECT_ENVIRONMENTS entry now groups.
 *
 * Nothing is rewritten. Rows keep their `project` and are stamped
 * `merged_into_project = into`, the alias every read path already honors, the
 * same way worktree adoption folds a worktree into its repository. On a synced
 * database the stamp goes through emitRemapProject, so a remap_project op is
 * queued in the same transaction and cloud sync converges on every device.
 *
 * Rows already merged somewhere else are left alone. Any SQL error rolls the
 * whole merge back and propagates.
 */
export async function mergeProjectInto(opts: {
  from: string;
  into: string;
  dataDirectory?: string;
  dryRun?: boolean;
}): Promise<ProjectMergeResult> {
  // Project keys retain the checkout's literal spelling. Trimming here can
  // merge a different sibling project and publish that remap to every device.
  const from = opts.from;
  const into = opts.into;
  if (!from.trim() || !into.trim()) {
    throw new Error('project merge needs both <from> and <into>');
  }
  if (from === into) {
    throw new Error(`project merge: <from> and <into> are both "${from}"`);
  }

  const dryRun = opts.dryRun ?? false;
  const result: ProjectMergeResult = {
    from,
    into,
    mergedObservations: 0,
    mergedSummaries: 0,
    dryRun,
  };

  // Resolved at call time, like resolveDbPath's other callers: the same
  // database for the worker and the CLI, and one a test can point elsewhere.
  const dbPath = opts.dataDirectory ? path.join(opts.dataDirectory, 'claude-mem.db') : resolveDbPath();
  if (!existsSync(dbPath)) {
    throw new Error(`No claude-mem database at ${dbPath}`);
  }

  const db = openConfiguredSqliteDatabase(dbPath);
  try {
    const merge = db.transaction(() => {
      if (hasSyncLane(db)) {
        const remap = emitRemapProject(
          db,
          { project: from, merged_into_project_is_null: true },
          { merged_into_project: into }
        );
        result.mergedObservations = remap.observations;
        result.mergedSummaries = remap.summaries;
      } else {
        // A database that has never had the sync lane has never synced, so
        // there is no replica state to keep converged.
        result.mergedObservations = db.prepare(
          'UPDATE observations SET merged_into_project = ? WHERE project = ? AND merged_into_project IS NULL'
        ).run(into, from).changes;
        result.mergedSummaries = db.prepare(
          'UPDATE session_summaries SET merged_into_project = ? WHERE project = ? AND merged_into_project IS NULL'
        ).run(into, from).changes;
      }
      if (dryRun) throw new DryRunRollback();
    });

    try {
      merge();
    } catch (error) {
      if (!(error instanceof DryRunRollback)) throw error;
    }
  } finally {
    db.close();
  }

  logger.info('SYSTEM', 'Project merge finished', { ...result });
  return result;
}

/** A large merge can take a while; the CLI waits for it. */
const WORKER_MERGE_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Route the merge to the running worker so it can invalidate the context cache.
 * This process runs it directly only when the connection is refused, or when the
 * worker is an older one without that route. Any other
 * worker failure is raised rather than retried here, so a merge never runs
 * twice against two writers (gate P2-4).
 */
export async function runProjectMergeCommand(
  opts: {
    from: string;
    into: string;
    dryRun?: boolean;
    /** Data directory for the in-process fallback (tests). */
    dataDirectory?: string;
  },
  requestWorker: typeof workerHttpRequest = workerHttpRequest,
): Promise<ProjectMergeResult & { ranIn: 'worker' | 'cli' }> {
  const dryRun = opts.dryRun ?? false;
  let response: Response | null = null;
  try {
    response = await requestWorker('/api/projects/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: opts.from, into: opts.into, dryRun }),
      timeoutMs: WORKER_MERGE_TIMEOUT_MS,
    });
  } catch (error: unknown) {
    // A timeout or reset can follow an accepted POST. The worker still owns
    // that merge; only a refused connection proves no request reached it.
    if (!isConnectionRefusedError(error)) throw error;
    logger.info('SYSTEM', 'Worker connection refused; running the project merge in this process', {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  if (response && response.status !== 404) {
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`The worker refused the project merge (HTTP ${response.status}): ${body}`);
    }
    return { ...(JSON.parse(body) as ProjectMergeResult), ranIn: 'worker' };
  }

  const result = await mergeProjectInto({ from: opts.from, into: opts.into, dryRun, dataDirectory: opts.dataDirectory });
  return { ...result, ranIn: 'cli' };
}
