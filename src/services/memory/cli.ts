import {
  dryRunMemorySource,
  formatMemoryDryRunReport,
  memoryDirForCwd,
  claudeProjectsDir,
  type MemoryIngestReport,
} from './ingest.js';
import { spawnSync } from 'child_process';
import { realpathSync } from 'fs';
import { basename, dirname, isAbsolute, join, resolve } from 'path';
import { ensureWorkerRunning, workerHttpRequest } from '../../shared/worker-utils.js';
import { expandHome } from '../../shared/expand-home.js';
import { cliFlagValue } from '../../shared/cli-flag-value.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { getPlatformTimeout } from '../infrastructure/ProcessManager.js';

function getArgValue(args: string[], name: string): string | undefined {
  const value = cliFlagValue(args, name);
  if (value === null) throw new Error(`${name} requires a value`);
  return value;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

const USAGE =
  'Usage: claude-mem memory ingest [--source <dir> | --all] [--dry-run] [--require-cwd]\n' +
  '  default: the current repo\'s memory dir (cwd)\n' +
  '  --all:   sweep every ~/.claude/projects/*/memory/\n' +
  '  --dry-run:     zero-spend scan + count (do this first)\n' +
  '  --require-cwd: skip orphaned dirs whose cwd cannot be resolved';

/** Resolve symlinks so git's relative --git-common-dir is joined to the real dir. */
function physicalCwd(cwd: string): string {
  try {
    return realpathSync(cwd);
  } catch {
    return cwd;
  }
}

/**
 * The main checkout for a repository, worktree, or subdirectory. Hooks can
 * carry an inherited GIT_DIR that names another repository, so the lookup runs
 * without the git environment overrides. A bare repository has no checkout.
 */
export function mainCheckoutForCwd(cwd: string): string | undefined {
  const physical = physicalCwd(cwd);
  const env = sanitizeEnv({ ...process.env });
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) {
    delete env[key];
  }
  const result = spawnSync('git', ['rev-parse', '--git-common-dir'], {
    cwd: physical,
    env,
    encoding: 'utf8',
    // A hung git must not hang the CLI. Same budget as ProcessManager's
    // gitQuery (5s), doubled on Windows where process start is slower.
    timeout: getPlatformTimeout(5000),
    windowsHide: true,
  });
  if (result.status !== 0 || typeof result.stdout !== 'string') return undefined;
  const raw = result.stdout.trim();
  if (!raw) return undefined;
  try {
    const common = realpathSync(isAbsolute(raw) ? raw : resolve(physical, raw));
    // Only a normal repository/worktree has a checkout beside .git; a bare
    // repository named .git has no working tree to encode.
    if (basename(common) !== '.git') return undefined;
    return dirname(common);
  } catch {
    return undefined;
  }
}

/**
 * Claude Code's documented override: <config dir>/projects/<name>. A custom
 * autoMemoryDirectory is not read here: ingest only reads inside
 * claudeProjectsDir(), so such a directory needs --source.
 */
function explicitMemorySource(): string | undefined {
  const projectName = process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
  return projectName ? join(claudeProjectsDir(), projectName, 'memory') : undefined;
}

/** The memory dir Claude Code uses for this checkout, not just this subdirectory. */
export function memorySourceForCwd(cwd: string): string {
  const explicit = explicitMemorySource();
  if (explicit) return explicit;
  // In a repo the key is the main checkout's real path. With no repo, keep the
  // caller's spelling: Claude Code encodes the path it was given, and resolving
  // a symlinked cwd would change the key.
  return memoryDirForCwd(mainCheckoutForCwd(cwd) ?? cwd);
}

/**
 * Resolve the effective source dir from flags (default = the caller's repo
 * memory). The npx CLI runs this from the plugin root and passes the directory
 * the user ran it in as --cwd, as it does for adopt; process.cwd() is only the
 * fallback for a direct invocation. A relative --source is relative to it too.
 */
function resolveSource(args: string[]): { source: string; all: boolean; cwd?: string } {
  const explicit = getArgValue(args, '--source');
  const cwd = getArgValue(args, '--cwd');
  const all = hasFlag(args, '--all');
  if (all) return { source: claudeProjectsDir(), all: true };
  const callerCwd = resolve(cwd ?? process.cwd());
  if (explicit) return { source: resolve(callerCwd, expandHome(explicit)), all: false };
  return { source: memorySourceForCwd(callerCwd), all: false, cwd: mainCheckoutForCwd(callerCwd) ?? callerCwd };
}

export async function runMemoryCommand(subcommand: string | undefined, args: string[]): Promise<number> {
  switch (subcommand) {
    case 'ingest': {
      let resolved: ReturnType<typeof resolveSource>;
      try {
        resolved = resolveSource(args);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        return 1;
      }
      const { source, all, cwd } = resolved;
      const requireCwd = hasFlag(args, '--require-cwd');

      // Dry-run is pure parse + count — no worker, no spend — so run it here.
      if (hasFlag(args, '--dry-run')) {
        try {
          console.log(formatMemoryDryRunReport(await dryRunMemorySource(source, { all, requireCwd, cwd })));
          return 0;
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
          return 1;
        }
      }

      // Real ingest stores into the SQLite observation DB, which lives in the
      // worker. Drive it over HTTP, as summaries reach it.
      const workerReady = await ensureWorkerRunning();
      if (!workerReady) {
        console.error('Worker is not running and could not be started. Cannot ingest.');
        return 1;
      }
      const response = await workerHttpRequest('/api/memory/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source, all, requireCwd, cwd }),
        timeoutMs: 0, // bulk import can be long; do not time out
      });
      if (!response.ok) {
        console.error(`Memory ingest failed: HTTP ${response.status} ${await response.text()}`);
        return 1;
      }

      const report = (await response.json()) as MemoryIngestReport;
      // Every file but an already-imported one is listed, so a skipped note
      // (a symlink, or one over the size cap) is named with its reason.
      for (const f of report.files) {
        if (f.status !== 'deduped') {
          console.log(`${f.project}/${f.file}: ${f.status}${f.reason ? ` (${f.reason})` : ''}` +
            (f.observationId ? ` -> obs #${f.observationId}` : ''));
        }
      }
      console.log(
        `MEMORY INGEST: ${report.stored} stored, ${report.deduped} already-imported, ` +
          `${report.skipped} skipped, ${report.failed} failed, of ${report.found} files ` +
          `across ${report.dirs} dirs` +
          (report.cwdUnresolvedDirs ? ` (${report.cwdUnresolvedDirs} orphaned/cwd-unresolved)` : '')
      );
      return report.failed > 0 ? 1 : 0;
    }
    default:
      console.log(USAGE);
      return subcommand ? 1 : 0;
  }
}
