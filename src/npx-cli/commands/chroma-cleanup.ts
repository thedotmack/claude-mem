import { lstat, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises';
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { resolveDataDir } from '../../shared/data-dir.js';
import { readableBytes } from '../utils/format-bytes.js';

async function indexBytes(directory: string): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(directory)) {
    const filename = join(directory, entry);
    const stat = await lstat(filename);
    if (stat.isDirectory()) bytes += await indexBytes(filename);
    else if (stat.isFile()) bytes += stat.size;
  }
  return bytes;
}

export async function inspectLegacyChroma(dataDir: string) {
  const directory = join(dataDir, 'chroma');
  const stat = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return null;
  if (!stat.isDirectory()) throw new Error(`Expected a directory at ${directory}`);
  return { directory, stat, size: readableBytes(await indexBytes(directory)) };
}

async function confirmRemoval(): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log('Use --yes to confirm removal without an interactive terminal.');
    return false;
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await terminal.question('Remove the old search index? [y/N] ');
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    terminal.close();
  }
}

function inspectWriterLock(lockPath: string) {
  const stat = lstatSync(lockPath, { throwIfNoEntry: false });
  if (!stat) return null;
  const malformed = `Malformed legacy Chroma writer lock at ${lockPath}. Expected a regular file with a valid PID.`;
  if (!stat.isFile()) throw new Error(malformed);
  let contents: string;
  try {
    contents = readFileSync(lockPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let pid: unknown;
  try {
    pid = JSON.parse(contents)?.pid;
  } catch (cause) {
    throw new Error(malformed, { cause });
  }
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0 || pid > 2_147_483_647) {
    throw new Error(malformed);
  }
  assertWriterStopped(lockPath, pid);
  return { pid, stat };
}

function assertWriterStopped(lockPath: string, pid: number): void {
  try {
    process.kill(pid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return;
    if (code !== 'EPERM') throw error;
  }
  throw new Error(`The legacy Chroma writer lock is present at ${lockPath}. Stop the old worker (pid ${pid}) before removing its index.`);
}

export async function runChromaCleanup(
  dataDir: string,
  options: { yes: boolean; dryRun: boolean },
  confirm: () => Promise<boolean> = confirmRemoval,
): Promise<void> {
  const index = await inspectLegacyChroma(dataDir);
  if (!index) {
    console.log('No legacy Chroma index found.');
    return;
  }
  console.log(`Legacy Chroma index: ${index.directory} (${index.size})`);
  const lockPath = join(index.directory, '.claude-mem-chroma-writer.lock');
  const leftover = inspectWriterLock(lockPath);
  if (leftover) {
    console.log(`A leftover lock from a stopped worker (pid ${leftover.pid}) ${options.dryRun ? 'would' : 'will'} be removed.`);
  }
  if (options.dryRun) return;
  if (!options.yes && !(await confirm())) {
    console.log('Legacy search index kept.');
    return;
  }
  // Confirmation may have taken time. Refuse a different directory at the same path.
  const current = await lstat(index.directory);
  if (!current.isDirectory() || current.dev !== index.stat.dev || current.ino !== index.stat.ino) {
    throw new Error('The legacy index directory changed during confirmation.');
  }
  // Claim the same exclusive file the old worker uses. Keep it inside the
  // directory until the atomic move detaches the index from the writer's path.
  const quarantine = await mkdtemp(join(dataDir, '.chroma-cleanup-'));
  let claimed = false;
  let detached = false;
  try {
    if (leftover) {
      assertWriterStopped(lockPath, leftover.pid);
      const before = leftover.stat;
      const now = lstatSync(lockPath, { throwIfNoEntry: false });
      if (!now || now.dev !== before.dev || now.ino !== before.ino
          || now.mtimeMs !== before.mtimeMs || now.ctimeMs !== before.ctimeMs) {
        throw new Error('The legacy Chroma writer lock changed during confirmation.');
      }
      // A Chroma-era worker starting during post-upgrade cleanup can read the stale lock and unlink its replacement.
      unlinkSync(lockPath);
    }
    const lock = await open(lockPath, 'wx').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
      throw Object.assign(new Error(
        `The legacy Chroma writer lock is present at ${lockPath}. Stop the old worker before removing its index.`,
        { cause: error },
      ), { code: error.code });
    });
    claimed = true;
    try {
      await lock.writeFile(JSON.stringify({
        pid: process.pid, ownerId: randomUUID(), dataDir: index.directory, acquiredAt: new Date().toISOString(),
      }));
      const lockedDirectory = await lstat(index.directory);
      if (lockedDirectory.dev !== current.dev || lockedDirectory.ino !== current.ino) {
        throw new Error('The legacy index directory changed during cleanup.');
      }
    } finally {
      // Windows cannot rename the directory while our file handle is open.
      await lock.close();
    }
    // An older version indexes only records above the watermarks in this file.
    // Remove it first, so a downgrade at any point rebuilds the whole index.
    await rm(join(dataDir, 'chroma-sync-state.json'), { force: true });
    await rename(index.directory, join(quarantine, 'chroma'));
    detached = true;
  } finally {
    if (claimed && !detached) await rm(lockPath, { force: true });
    await rm(quarantine, { recursive: true, force: true });
  }
  console.log('Legacy Chroma index removed.');
}

export async function runChromaCleanupCommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { chroma: { type: 'boolean' }, yes: { type: 'boolean' }, 'dry-run': { type: 'boolean' } },
  });
  await runChromaCleanup(resolveDataDir(), { yes: values.yes ?? false, dryRun: values['dry-run'] ?? false });
}
