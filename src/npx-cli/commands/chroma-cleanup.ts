import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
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
  await rm(index.directory, { recursive: true, force: false });
  console.log('Legacy Chroma index removed.');
}
