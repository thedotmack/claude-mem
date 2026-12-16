#!/usr/bin/env node

const { closeSync, fstatSync, openSync, readSync, statSync, watch } = require('fs');
const path = require('path');
const { resolveDataDir } = require('./resolve-data-dir.cjs');

const LINE_COUNT = 50;
const CHUNK_SIZE = 64 * 1024;

function fileIdentity(fd) {
  // Filesystem IDs can exceed Number's exact integer range (notably on NTFS).
  // Keep identity exact while the byte offsets used by readSync stay Numbers.
  const { ino, dev, size } = fstatSync(fd, { bigint: true });
  return { ino, dev, size: Number(size) };
}

function todaysLogName() {
  const stamp = new Date().toISOString().slice(0, 10);
  return `claude-mem-${stamp}.log`;
}

// A single log entry can exceed the heap. Find the byte boundary in reverse
// without retaining the lines, then copy that range to stdout in bounded chunks.
function findTailStart(fd, size, lineCount) {
  const buffer = Buffer.alloc(CHUNK_SIZE);
  let position = size;
  let remaining = lineCount;
  while (position > 0) {
    const length = Math.min(position, CHUNK_SIZE);
    position -= length;
    const bytes = readSync(fd, buffer, 0, length, position);
    for (let i = bytes - 1; i >= 0; i--) {
      if (buffer[i] !== 0x0a || position + i === size - 1) continue;
      if (--remaining === 0) return position + i + 1;
    }
  }
  return 0;
}

async function writeRange(fd, offset, end) {
  const buffer = Buffer.alloc(Math.min(CHUNK_SIZE, end - offset));
  while (offset < end) {
    const bytes = readSync(fd, buffer, 0, Math.min(buffer.length, end - offset), offset);
    if (!bytes) break;
    await new Promise((resolve, reject) => {
      process.stdout.write(buffer.subarray(0, bytes), error => error ? reject(error) : resolve());
    });
    offset += bytes;
  }
  return offset;
}

const directory = path.join(resolveDataDir(), 'logs');
const logPath = path.join(directory, todaysLogName());

async function main() {
  const fd = openSync(logPath, 'r');
  let followedIdentity;
  let offset;
  try {
    followedIdentity = fileIdentity(fd);
    const size = followedIdentity.size;
    offset = await writeRange(fd, findTailStart(fd, size, LINE_COUNT), size);
  } finally { closeSync(fd); }

  if (!process.argv.includes('--follow')) return;
  let followedPath = logPath;
  let reading = false;
  let pending = false;

  async function drainFile(target) {
    let fd;
    try { fd = openSync(target, 'r'); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    try {
      // Stat the opened descriptor: rotation may happen after the notification.
      const current = fileIdentity(fd);
      if (target !== followedPath || current.ino !== followedIdentity.ino
          || current.dev !== followedIdentity.dev || current.size < offset) offset = 0;
      followedPath = target;
      followedIdentity = current;
      offset = await writeRange(fd, offset, current.size);
      // Writing can wait on stdout; read what was appended meanwhile before switching files.
      for (let size = fileIdentity(fd).size; size > offset; size = fileIdentity(fd).size) {
        offset = await writeRange(fd, offset, size);
      }
    } finally { closeSync(fd); }
  }

  async function drain() {
    if (reading) return;
    reading = true;
    try {
      while (pending) {
        pending = false;
        // Finish the old file first if notifications arrived together at midnight.
        await drainFile(followedPath);
        const today = path.join(directory, todaysLogName());
        if (today !== followedPath) await drainFile(today);
      }
    } finally { reading = false; }
  }

  const subscriptions = new Map();
  let failed = false;
  function drop(scope) {
    const current = subscriptions.get(scope);
    subscriptions.delete(scope);
    current?.watcher.close();
  }
  function fail(error) {
    if (failed) return;
    failed = true;
    pending = false;
    console.error(`Cannot follow worker log ${followedPath}: ${error.message}`);
    process.exitCode = 1;
    for (const scope of subscriptions.keys()) drop(scope);
  }
  function scheduleDrain() {
    if (failed) return;
    pending = true;
    drain().catch(fail);
  }
  const directoryName = path.basename(directory);
  const recursiveParent = process.platform === 'win32' || process.platform === 'darwin';
  function matches(filename, target) {
    return !filename || (process.platform === 'win32'
      ? filename.toLowerCase() === target.toLowerCase() : filename === target);
  }
  function matchesLog(filename, prefix = '') {
    const current = path.basename(followedPath);
    return matches(filename, path.join(prefix, current)) || matches(filename, path.join(prefix, todaysLogName()));
  }
  function identity(target) {
    try {
      const { dev, ino, birthtimeNs } = statSync(target, { bigint: true });
      return `${dev}:${ino}:${birthtimeNs}`;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  // Reuse the parent + child subscription pattern from SharedLedgerFileWatch:
  // a watch follows an inode, not its replacement at the same pathname.
  function ensure(scope, target, interested, recursive = false) {
    const currentIdentity = identity(target);
    const existing = subscriptions.get(scope);
    if (existing && existing.identity === currentIdentity) return;
    drop(scope);
    if (currentIdentity === null) {
      if (scope === 'parent') throw Error('Log data directory disappeared');
      return;
    }
    let watcher;
    try {
      watcher = watch(target, { recursive }, (event, filename) => {
        if (failed || subscriptions.get(scope)?.watcher !== watcher || !interested(event, filename)) return;
        refreshAndDrain();
      });
    } catch (error) {
      if (scope !== 'parent' && error.code === 'ENOENT') return;
      throw error;
    }
    subscriptions.set(scope, { watcher, identity: currentIdentity });
    const lost = error => {
      if (failed || subscriptions.get(scope)?.watcher !== watcher) return;
      try {
        // Windows can report EPERM on directory deletion. A replaced or
        // absent child is recovered by its parent; a genuine watch failure
        // must be visible rather than leaving an apparently live follower.
        if (scope !== 'parent' && identity(target) !== currentIdentity) {
          drop(scope);
          refreshAndDrain();
        } else fail(error);
      } catch (cause) { fail(cause); }
    };
    watcher.on('error', lost);
    watcher.on('close', () => lost(Error('Log subscription closed')));
  }
  function refreshAndDrain() {
    if (failed) return;
    try {
      // On Windows a child directory watch can keep a deleted directory
      // delete-pending (EPERM). On macOS a rearmed child FSEvents watch
      // can miss the first file creation while it activates. The native
      // recursive watch on the stable data directory avoids both gaps.
      // Keep listening for today's file even while the previous day is open.
      ensure('parent', path.dirname(directory), (_event, filename) =>
        matches(filename, directoryName) || (recursiveParent && matchesLog(filename, directoryName)),
      recursiveParent);
      if (!recursiveParent) ensure('directory', directory, (event, filename) => matchesLog(filename)
        || (event === 'rename' && matches(filename, directoryName)));
      // Node uses FSEvents for macOS directories and kqueue for files.
      // The former can become active asynchronously: a direct file watch
      // bridges the startup gap and is rearmed when the file rotates.
      // https://nodejs.org/api/fs.html#availability
      if (process.platform === 'darwin') ensure('file', path.join(directory, todaysLogName()), () => true);
      // Register before catching up, including when a directory is recreated.
      scheduleDrain();
    } catch (error) { fail(error); }
  }
  refreshAndDrain();
}

main().catch(error => {
  console.error(`Cannot read worker log ${logPath}: ${error.message}`);
  process.exitCode = 1;
});
