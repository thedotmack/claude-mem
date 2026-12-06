import { lstat, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises';
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { resolveDataDir } from '../../shared/data-dir.js';
import { isPidAlive } from '../../supervisor/process-registry.js';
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
  const lockPath = join(index.directory, '.claude-mem-chroma-writer.lock');
  let claimed = false;
  let detached = false;
  try {
    const lock = await open(lockPath, 'wx').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
      const blocked = new Error(`The legacy Chroma writer lock is present at ${lockPath}. Stop the old worker before removing its index.`);
      // A legacy worker killed during an upgrade leaves the lock behind.
      const before = lstatSync(lockPath);
      if (!before.isFile()) throw blocked;
      let pid: unknown;
      try {
        pid = JSON.parse(readFileSync(lockPath, 'utf8'))?.pid;
      } catch (cause) {
        throw new Error(blocked.message, { cause });
      }
      if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0 || isPidAlive(pid)) throw blocked;
      const after = lstatSync(lockPath);
      if (after.dev !== before.dev || after.ino !== before.ino || after.mtimeMs !== before.mtimeMs) throw blocked;
      unlinkSync(lockPath);
      return open(lockPath, 'wx');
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
