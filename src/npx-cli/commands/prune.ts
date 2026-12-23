/**
 * `npx claude-mem prune` — remove superseded plugin cache versions. Auto-update
 * keeps every version ever installed under the plugin cache, one runnable
 * old-version worker source per release, which wastes disk and lets a stale
 * worker act on the shared database (#4105). The installer prunes when it
 * copies a version into the cache. A Claude Code marketplace update writes
 * the next folder itself, so the worker sweeps the same cache while it runs
 * (#5681). This command exposes the routine on demand, beside `doctor`.
 *
 * Keeps the newest two usable versions, whatever version a live worker
 * reports, the version installed_plugins.json registers, the version the
 * worker resolver would launch, the newest version whose dependencies are
 * complete, and every version a running Claude Code session is still loaded
 * from (#5970), so it never removes the directory a running worker was
 * launched from, the one Claude Code loads, one an open session's hooks still
 * need, or the only copy that can still start a worker. When a worker is
 * present but its version cannot be read, every
 * version is retained. `--dry-run` reports the plan without deleting. `--keep <n>`
 * overrides how many newest usable versions to retain.
 */

import { styleText } from 'node:util';
import { join } from 'path';
import { pluginCacheRootDirectory } from '../utils/paths.js';
import {
  DEFAULT_CACHE_RETENTION,
  describeProcessNameOverride,
  describePrunedVersion,
  planPluginCachePrune,
  prunePluginCacheSafely,
  resolvePruneProtection,
} from '../utils/prune-cache.js';
import {
  DEFAULT_NPX_GRACE_MS,
  DEFAULT_NPX_KEEP_VERSIONS,
  pruneNpxCacheSafely,
  resolveNpmCacheRoot,
  type NpxCacheKeepReason,
} from '../utils/npx-cache.js';

const USAGE = 'Usage: npx claude-mem prune [--dry-run] [--keep <n>] [--npx]';

interface PruneArgs {
  dryRun: boolean;
  npx: boolean;
  keepCount: number | null;
}

/**
 * Parse the argument list strictly: reject any unknown flag and require `--keep`
 * to be a whole positive integer. A permissive parser turned a typo like
 * `--dry-rnu` into a real deletion and let `--keep 2junk` through as 2 (#4105
 * review), so an unrecognized argument must abort before anything is removed.
 */
function parseArgs(argv: string[]): PruneArgs {
  let dryRun = false;
  let npx = false;
  let keepCount: number | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--npx') {
      npx = true;
    } else if (arg === '--keep') {
      const raw = argv[++i];
      if (raw === undefined || !/^\d+$/.test(raw) || Number.parseInt(raw, 10) < 1) {
        console.error(styleText('red', `Invalid --keep value: ${raw ?? '(missing)'}. Use a whole positive integer.`));
        console.error(USAGE);
        process.exit(1);
      }
      keepCount = Number.parseInt(raw, 10);
    } else {
      console.error(styleText('red', `Unknown argument: ${arg}`));
      console.error(USAGE);
      process.exit(1);
    }
  }

  return { dryRun, npx, keepCount };
}

function runNpxPrune({ dryRun, keepCount }: { dryRun: boolean; keepCount: number | null }): void {
  const keep = keepCount ?? DEFAULT_NPX_KEEP_VERSIONS;
  const graceHours = DEFAULT_NPX_GRACE_MS / 3_600_000;
  const npxRoot = join(resolveNpmCacheRoot(), '_npx');
  const outcome = pruneNpxCacheSafely({
    npxRoot,
    keepVersions: keep,
    dryRun,
    runningScriptPath: process.argv[1] ?? null,
  });

  console.log(styleText('bold', '\nclaude-mem prune --npx\n'));
  console.log(`  ${styleText('dim', 'Npx cache root:')} ${npxRoot}`);
  console.log(`  ${styleText('dim', 'Keeping:')}   newest ${keep} claude-mem version(s), plus entries younger than ${graceHours} h`);

  if (outcome.blocked) {
    console.log(`  ${styleText('yellow', 'Nothing removed:')} ${outcome.blocked.reason}`);
    if (dryRun) console.log(styleText('dim', '\nDry run — nothing was deleted.'));
    return;
  }
  if (outcome.entries.length === 0) {
    console.log(`  ${styleText('dim', 'No claude-mem entries in the npx cache.')}`);
    if (dryRun) console.log(styleText('dim', '\nDry run — nothing was deleted.'));
    return;
  }

  const keepReasonLabels: Record<NpxCacheKeepReason, string> = {
    'newest-version': 'newest version',
    'running-cli': 'running CLI',
    'recent': `recent (younger than ${graceHours} h)`,
  };
  const plan = outcome.plan!;
  for (const kept of plan.keep) {
    console.log(`  ${styleText('dim', 'Keep:')}      ${kept.entry.version} (${kept.entry.key}) — ${keepReasonLabels[kept.reason]}`);
  }
  if (dryRun) {
    const wouldRemove = plan.prune.length > 0
      ? plan.prune.map(entry => `${entry.version} (${entry.key})`).join(', ')
      : '(none)';
    console.log(`  ${styleText('yellow', 'Would remove:')} ${wouldRemove}`);
    console.log(styleText('dim', '\nDry run — nothing was deleted.'));
    return;
  }

  const result = outcome.result!;
  const removed = result.removed.length > 0
    ? result.removed.map(entry => `${entry.version} (${entry.key})`).join(', ')
    : '(none)';
  console.log(`  ${styleText('green', 'Removed:')}   ${removed}`);
  for (const failure of result.failed) {
    console.log(`  ${styleText('yellow', '!')} Could not remove ${failure.entry.version} (${failure.entry.key}): ${failure.reason}`);
  }
  const count = result.removed.length;
  console.log('');
  console.log(styleText('green', `Pruned ${count} npx cache ${count === 1 ? 'entry' : 'entries'}.`));
}

export async function runPruneCommand(argv: string[] = []): Promise<void> {
  const parsed = parseArgs(argv);
  const { dryRun } = parsed;
  if (parsed.npx) {
    runNpxPrune({ dryRun, keepCount: parsed.keepCount });
    return;
  }
  const keepCount = parsed.keepCount ?? DEFAULT_CACHE_RETENTION;
  const root = pluginCacheRootDirectory();

  console.log(styleText('bold', '\nclaude-mem prune\n'));
  console.log(`  ${styleText('dim', 'Cache root:')} ${root}`);
  console.log(`  ${styleText('dim', 'Keeping:')}   newest ${keepCount} usable version(s)`);

  if (dryRun) {
    const { protectedVersions, retainAll } = await resolvePruneProtection();
    if (retainAll) {
      console.log(`  ${styleText('yellow', 'Would remove:')} (none — a worker is running but its version could not be read)`);
      console.log(styleText('dim', '\nDry run — nothing was deleted.'));
      return;
    }
    const plan = planPluginCachePrune(root, keepCount, protectedVersions);
    const { keep, prune } = plan;
    if (protectedVersions.length > 0) {
      console.log(`  ${styleText('dim', 'Protected:')} ${protectedVersions.join(', ')} (live worker / registered install)`);
    }
    console.log(`  ${styleText('dim', 'Keep:')}      ${keep.length > 0 ? keep.join(', ') : '(none)'}`);
    console.log(`  ${styleText('yellow', 'Would remove:')} ${prune.length > 0 ? prune.map(version => describePrunedVersion(version, plan)).join(', ') : '(none)'}`);
    for (const record of plan.keptByProcessNameOverride) {
      console.log(`  ${styleText('dim', describeProcessNameOverride(record))}`);
    }
    console.log(styleText('dim', '\nDry run — nothing was deleted.'));
    return;
  }

  const result = await prunePluginCacheSafely({ cacheRoot: root, keepCount });
  if (result.retainedForLiveWorker) {
    console.log(styleText('yellow', '\nA worker is running but its version could not be read — retained all versions.'));
    return;
  }
  console.log(`  ${styleText('dim', 'Kept:')}      ${result.kept.length > 0 ? result.kept.join(', ') : '(none)'}`);
  if (result.removed.length > 0) {
    console.log(`  ${styleText('green', 'Removed:')}   ${result.removed.map(version => describePrunedVersion(version, result)).join(', ')}`);
  } else {
    console.log(`  ${styleText('dim', 'Removed:')}   (none)`);
  }
  for (const record of result.keptByProcessNameOverride) {
    console.log(`  ${styleText('dim', describeProcessNameOverride(record))}`);
  }
  for (const failure of result.failed) {
    console.log(`  ${styleText('yellow', '!')} Could not remove ${failure.version}: ${failure.reason}`);
  }
  console.log('');
  console.log(styleText('green', `Pruned ${result.removed.length} stale version(s).`));
}
