// SPDX-License-Identifier: Apache-2.0
//
// File-level helpers for the format editors (plan Phase 7 tasks 1-2): read an
// agent's config, take one away, and run a multi-file edit as one group that
// is put back exactly on a throw.
// Ported from magpie internal/edit/file.go:314-366 `Remove`/`Atomically`
// (MIT, Copyright (c) 2026 yetone).

import { chmodSync, existsSync, lstatSync, readFileSync, readdirSync, rmdirSync, statSync, unlinkSync } from 'fs';
import { dirname } from 'path';
import { resolveSymlinkWriteTarget, writeFileAtomic } from '../../../shared/atomic-json.js';

function isMissingFileError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

/** The file's bytes, or null when it does not exist. Any other read failure throws (unknown ≠ empty). */
export function readConfigFileBytes(configFilePath: string): Uint8Array | null {
  try {
    return readFileSync(configFilePath);
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
}

function bytesAreEqual(left: Uint8Array, right: Uint8Array): boolean {
  return Buffer.compare(Buffer.from(left.buffer, left.byteOffset, left.byteLength), Buffer.from(right.buffer, right.byteOffset, right.byteLength)) === 0;
}

/**
 * Take away a config file. A symlink stays and the file it points at is
 * emptied instead; a file with other hard links is emptied and kept, so every
 * name comes out empty rather than one name keeping the old text.
 */
export function removeConfigFile(configFilePath: string): void {
  let linkStats: ReturnType<typeof lstatSync>;
  try {
    linkStats = lstatSync(configFilePath);
  } catch (error) {
    if (isMissingFileError(error)) return;
    throw error;
  }
  if (!linkStats.isSymbolicLink() && Number(linkStats.nlink) <= 1) {
    unlinkSync(configFilePath);
    return;
  }
  try {
    statSync(configFilePath);
  } catch (error) {
    if (isMissingFileError(error)) return; // A link to nothing: nothing to empty.
    throw error;
  }
  writeFileAtomic(configFilePath, new Uint8Array(0));
}

interface ConfigFileSnapshot {
  configFilePath: string;
  existedBefore: boolean;
  bytesBefore: Uint8Array;
  modeBefore: number;
  /** Folders that did not exist yet and that writing this file would make, deepest first. */
  foldersMissingBefore: string[];
}

function missingFolders(filePath: string): string[] {
  const folders: string[] = [];
  let current = dirname(filePath);
  while (!existsSync(current)) {
    folders.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return folders;
}

/**
 * What a group must put back. A path that cannot be read or is not a regular
 * file throws: an edit the rollback could not undo is refused before it starts
 * (unknown ≠ empty).
 */
function snapshotConfigFile(configFilePath: string): ConfigFileSnapshot {
  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(configFilePath);
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
    // A link to nothing yet stays; only what the group made at its target goes.
    const target = resolveSymlinkWriteTarget(configFilePath);
    return { configFilePath: target, existedBefore: false, bytesBefore: new Uint8Array(0), modeBefore: 0, foldersMissingBefore: missingFolders(target) };
  }
  if (!stats.isFile()) throw new Error(`${configFilePath} is not a regular file`);
  return { configFilePath, existedBefore: true, bytesBefore: readFileSync(configFilePath), modeBefore: Number(stats.mode) & 0o777, foldersMissingBefore: [] };
}

function restoreConfigFile(snapshot: ConfigFileSnapshot): void {
  if (!snapshot.existedBefore) {
    try {
      unlinkSync(snapshot.configFilePath);
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
    }
    return;
  }
  let currentBytes: Uint8Array | null = null;
  let currentMode = -1;
  try {
    currentBytes = readFileSync(snapshot.configFilePath);
    currentMode = Number(statSync(snapshot.configFilePath).mode) & 0o777;
  } catch {
    // Gone or unreadable now: rewrite it below.
  }
  if (currentBytes === null || !bytesAreEqual(currentBytes, snapshot.bytesBefore)) {
    writeFileAtomic(snapshot.configFilePath, snapshot.bytesBefore, { mode: snapshot.modeBefore });
  }
  if (currentMode !== snapshot.modeBefore) {
    chmodSync(snapshot.configFilePath, snapshot.modeBefore);
  }
}

/** Take away the folders the group made for files that did not exist, when nothing else is in them, deepest first. */
function removeFoldersTheGroupMade(snapshots: readonly ConfigFileSnapshot[]): void {
  const folders = [...new Set(snapshots.flatMap((snapshot) => snapshot.foldersMissingBefore))].sort((a, b) => b.length - a.length);
  for (const folder of folders) {
    try {
      if (existsSync(folder) && readdirSync(folder).length === 0) rmdirSync(folder);
    } catch {
      // A folder that cannot be taken away stays; it holds nothing of the group's.
    }
  }
}

/** `atomically`'s edit group failed and putting some files back failed too: those files still hold the group's writes. */
export class ConfigFilesNotPutBackError extends AggregateError {}

/**
 * Run `editGroup`, which may write the files at `configFilePaths` in several
 * steps, and when it throws put each back as it was — its bytes and mode, or
 * its absence — so an edit that fails part way leaves no file half made. A
 * file that cannot be read beforehand refuses the group before it runs. The
 * group's error is rethrown; restore failures are joined to it.
 */
export function atomically<T>(configFilePaths: readonly string[], editGroup: () => T): T {
  const snapshots = configFilePaths.map(snapshotConfigFile);
  try {
    const result = editGroup();
    if (result instanceof Promise) {
      throw new Error('atomically() takes a synchronous edit group; an async group would escape the rollback');
    }
    return result;
  } catch (groupError) {
    const restoreErrors: unknown[] = [];
    for (const snapshot of snapshots) {
      try {
        restoreConfigFile(snapshot);
      } catch (restoreError) {
        restoreErrors.push(new Error(`put ${snapshot.configFilePath} back: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`));
      }
    }
    removeFoldersTheGroupMade(snapshots);
    if (restoreErrors.length === 0) throw groupError;
    const groupMessage = groupError instanceof Error ? groupError.message : String(groupError);
    throw new ConfigFilesNotPutBackError([groupError, ...restoreErrors], `${groupMessage} (and ${restoreErrors.length} file(s) could not be put back)`);
  }
}
