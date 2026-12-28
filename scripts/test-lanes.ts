#!/usr/bin/env bun
/**
 * Splits the root bun suite (everything `bun test tests` finds) into two lanes:
 *
 *   fast         unit tests: the default `npm test`, run on every save
 *   integration  real Chrome, tree-sitter grammar builds, end-to-end installs
 *                and other files that need real wall-clock time
 *
 * Usage: bun scripts/test-lanes.ts <fast|integration|all|check> [--shard=<i>/<n>] [bun test args]
 *
 * `all` runs both lanes (each in its own `bun test` process, as CI does).
 * `check` proves the lanes are disjoint and together cover every test file.
 * `--shard=<i>/<n>` selects deterministic interleaved shard `i` (1-based) of `n`.
 */
import { Glob } from 'bun';

const INTEGRATION_PATH_PATTERNS: RegExp[] = [
  /\.browser\.test\.ts$/,
  /^tests\/integration\//,
  /^tests\/services\/smart-file-read\//,
];

// Unit-test locations that build or run external tools, or wait on real timers.
const INTEGRATION_TIMER_HEAVY_FILES = new Set<string>([
  'tests/infrastructure/context-reader-packaging.test.ts',
  'tests/infrastructure/plugin-distribution.test.ts',
  'tests/launcher/claude-mem-launcher.test.ts',
  'tests/launcher/dependency-recovery.test.ts',
  'tests/launcher/install-launcher.test.ts',
  'tests/npx-cli/browser-setup-install.test.ts',
  'tests/services/auto-update/auto-update-installer-npx.test.ts',
  'tests/services/vector/local-embedder-encode.test.ts',
  'tests/work-view/skill-scripts-python.test.ts',
]);

// The same names `bun test` treats as test files.
const BUN_TEST_FILE_NAME = /\.test|_test_|\.spec|_spec_/;
const BUN_TEST_FILE_EXTENSION = /\.(c|m)?[jt]sx?$/;

function listAllTestFiles(): string[] {
  const files: string[] = [];
  for (const root of ['tests', 'src/ui/my-work/src/live', 'src/ui/my-work/src/setup', 'src/ui/my-work/src/store']) {
  for (const scannedPath of new Glob(`${root}/**/*`).scanSync({ onlyFiles: true })) {
    // On Windows the scan yields `tests\integration\…`. The lane patterns,
    // the node_modules check and the file name below all split on `/`.
    const path = scannedPath.replaceAll('\\', '/');
    if (path.includes('/node_modules/')) continue;
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (BUN_TEST_FILE_NAME.test(name) && BUN_TEST_FILE_EXTENSION.test(name)) files.push(path);
  }
  }
  return files.sort();
}

function isIntegrationFile(path: string): boolean {
  return INTEGRATION_TIMER_HEAVY_FILES.has(path) || INTEGRATION_PATH_PATTERNS.some(pattern => pattern.test(path));
}

export function filesForLane(lane: 'fast' | 'integration'): string[] {
  return listAllTestFiles().filter(path => isIntegrationFile(path) === (lane === 'integration'));
}

/**
 * Windows' CreateProcess caps lpCommandLine at 32,767 characters including the
 * terminating null, so 32,766 are usable. The fast lane's ~900 paths come to
 * ~44k characters, so one `bun test` call per lane cannot start on Windows.
 */
export const WINDOWS_COMMAND_LINE_CHARACTER_LIMIT = 32_766;

/**
 * Upper bound on the Windows command line for these arguments: each one may be
 * wrapped in two quotes and is followed by one space. Test paths and bun flags
 * contain no quote characters, so escaping adds nothing more.
 */
export function commandLineLength(args: string[]): number {
  return args.reduce((total, arg) => total + arg.length + 3, 0);
}

/** Splits `files` into ordered batches whose full command line stays within the Windows limit. */
export function splitTestFilesIntoCommandLineBatches(commandPrefix: string[], files: string[]): string[][] {
  // `bun test` with no paths runs every test file, so an empty lane must never reach it.
  if (files.length === 0) throw new Error('[test-lanes] no test files to run');
  const prefixLength = commandLineLength(commandPrefix);
  const batches: string[][] = [];
  let currentBatch: string[] = [];
  let currentLength = prefixLength;
  for (const file of files) {
    const fileLength = commandLineLength([file]);
    if (prefixLength + fileLength > WINDOWS_COMMAND_LINE_CHARACTER_LIMIT) {
      throw new Error(`[test-lanes] ${file} does not fit on one command line (limit ${WINDOWS_COMMAND_LINE_CHARACTER_LIMIT} characters)`);
    }
    if (currentLength + fileLength > WINDOWS_COMMAND_LINE_CHARACTER_LIMIT) {
      batches.push(currentBatch);
      currentBatch = [];
      currentLength = prefixLength;
    }
    currentBatch.push(file);
    currentLength += fileLength;
  }
  batches.push(currentBatch);
  return batches;
}

export interface ShardSpec {
  index: number;
  total: number;
}

/** Parses a 1-based `<index>/<total>` shard specifier (for example `2/4`). */
export function parseShardSpec(raw: string): ShardSpec {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(raw.trim());
  if (!match) {
    throw new Error(`[test-lanes] invalid --shard value "${raw}" (expected <index>/<total>, e.g. 1/4)`);
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (index > total) {
    throw new Error(`[test-lanes] invalid --shard value "${raw}": shard index ${index} exceeds total ${total}`);
  }
  return { index, total };
}

/** Strips `--shard=<i>/<n>` or `--shard <i>/<n>` from CLI args and leaves remaining args for `bun test`. */
export function extractShardArgs(args: string[]): { shard: ShardSpec | null; bunArgs: string[] } {
  let shard: ShardSpec | null = null;
  const bunArgs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--shard=')) {
      if (shard) throw new Error('[test-lanes] duplicate --shard argument');
      shard = parseShardSpec(arg.slice('--shard='.length));
    } else if (arg === '--shard') {
      if (shard) throw new Error('[test-lanes] duplicate --shard argument');
      const next = args[++i];
      if (!next) throw new Error('[test-lanes] --shard requires a value (e.g. --shard 1/4)');
      shard = parseShardSpec(next);
    } else {
      bunArgs.push(arg);
    }
  }
  return { shard, bunArgs };
}

/**
 * Deterministic round-robin sharding over a sorted file list.
 * Interleaving spreads each directory (and browser/integration heavy files) evenly
 * across shards instead of clustering one slow directory on a single runner.
 */
export function selectShardFiles(files: string[], shard: ShardSpec): string[] {
  return files.filter((_, i) => i % shard.total === shard.index - 1);
}

/** Runs every batch (one failure doesn't hide the rest) and returns the first non-zero exit code. */
export async function runTestFilesInBatches(batches: string[][], runBatch: (batch: string[]) => Promise<number>): Promise<number> {
  let firstFailingExitCode = 0;
  for (const batch of batches) {
    const exitCode = await runBatch(batch);
    if (exitCode !== 0 && firstFailingExitCode === 0) firstFailingExitCode = exitCode;
  }
  return firstFailingExitCode;
}

async function runLane(lane: 'fast' | 'integration', extraArgs: string[]): Promise<number> {
  const { shard, bunArgs } = extractShardArgs(extraArgs);
  // `./` makes bun treat each entry as an exact path, not a substring filter.
  const laneFiles = filesForLane(lane).map(path => `./${path}`);
  const files = shard ? selectShardFiles(laneFiles, shard) : laneFiles;
  const shardLabel = shard ? ` [shard ${shard.index}/${shard.total}]` : '';
  if (shard && files.length === 0) {
    console.log(`[test-lanes] ${lane}${shardLabel}: 0 files (skipping)`);
    return 0;
  }
  const commandPrefix = [process.execPath, 'test', ...bunArgs];
  const batches = splitTestFilesIntoCommandLineBatches(commandPrefix, files);
  console.log(`[test-lanes] ${lane}${shardLabel}: ${files.length} files in ${batches.length} bun test run(s)`);
  const exitCode = await runTestFilesInBatches(batches, async batch => {
    const child = Bun.spawn([...commandPrefix, ...batch], { stdio: ['inherit', 'inherit', 'inherit'] });
    return await child.exited;
  });
  if (exitCode !== 0) console.error(`[test-lanes] ${lane}${shardLabel}: a bun test run failed (exit ${exitCode})`);
  return exitCode;
}

function checkLanes(): number {
  const all = listAllTestFiles();
  const fast = filesForLane('fast');
  const integration = filesForLane('integration');
  const overlap = fast.filter(path => integration.includes(path));
  const covered = new Set([...fast, ...integration]);
  const missing = all.filter(path => !covered.has(path));
  const staleTimerHeavy = [...INTEGRATION_TIMER_HEAVY_FILES].filter(path => !all.includes(path));
  console.log(`all test files: ${all.length}`);
  console.log(`fast lane: ${fast.length}`);
  console.log(`integration lane: ${integration.length}`);
  console.log(`in both lanes: ${overlap.length}`);
  console.log(`in neither lane: ${missing.length}`);
  console.log(`timer-heavy entries that match no file: ${staleTimerHeavy.length}`);
  for (const path of [...overlap, ...missing, ...staleTimerHeavy]) console.log(`  ${path}`);
  return overlap.length + missing.length + staleTimerHeavy.length === 0 && fast.length + integration.length === all.length ? 0 : 1;
}

if (import.meta.main) {
  const [command, ...extraArgs] = process.argv.slice(2);
  if (command === 'fast' || command === 'integration') {
    process.exit(await runLane(command, extraArgs));
  } else if (command === 'all') {
    const fastExit = await runLane('fast', extraArgs);
    const integrationExit = await runLane('integration', extraArgs);
    process.exit(fastExit || integrationExit);
  } else if (command === 'check') {
    process.exit(checkLanes());
  } else {
    console.error('usage: bun scripts/test-lanes.ts <fast|integration|all|check> [bun test args]');
    process.exit(2);
  }
}
