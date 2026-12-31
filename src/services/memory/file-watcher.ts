import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync, realpathSync, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { isWithinMemoryRoot, type MemoryWatchRoot } from './config.js';
import type { SaveMemoryInput } from './save-memory.js';
import { logger } from '../../utils/logger.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { TAG_NAMES, removeTagBlocks } from '../../utils/tag-stripping.js';

const MAX_FILE_BYTES = 64 * 1024;
// scan() runs synchronously on the worker's event loop once per poll, so this
// bounds the stat/read work each root adds to one poll. Unvisited files are
// picked up on later polls, not dropped.
const MAX_FILES_PER_ROOT_PER_POLL = 500;
const SELF_BLOCK = /<!-- claude-mem-memory-instructions:start -->[\s\S]*?<!-- claude-mem-memory-instructions:end -->/g;

interface Candidate { hash: string; firstSeen: number; saved: boolean; signature: string; seenIn: number; }
const sameSnapshot = (left: BigIntStats, right: BigIntStats): boolean => left.dev === right.dev && left.ino === right.ino
  && left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;

/**
 * Polling catches new files, atomic renames and missing roots on every platform.
 * Only explicit roots are read; no global memory-folder discovery for ingestion.
 * Exact fingerprints are checked at the DB boundary, so no checkpoint file or
 * second source of truth is needed. Source files are never modified.
 */
export class MemoryFileWatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private candidates = new Map<string, Candidate>();
  private readonly walks = new Map<MemoryWatchRoot, Generator<string>>();
  private readonly completedRoots = new Set<MemoryWatchRoot>();
  private pass = 0;
  private stopped = false;

  constructor(
    private roots: MemoryWatchRoot[],
    private save: (input: SaveMemoryInput) => unknown,
    private debounceMs = 400,
    private pollMs = 1_000,
  ) {}

  start(): void {
    if (this.timer || this.roots.length === 0) return;
    this.stopped = false;
    this.scan();
    this.timer = setInterval(() => this.scan(), this.pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.closeWalks();
    this.completedRoots.clear();
  }

  private closeWalks(): void {
    for (const walk of this.walks.values()) walk.return(undefined);
    this.walks.clear();
  }

  scan(now = Date.now()): void {
    if (this.stopped) return;
    for (const root of this.roots) {
      let canonicalRoot: string | undefined;
      try {
        if (!lstatSync(root.path).isSymbolicLink()) canonicalRoot = realpathSync(root.path);
      } catch { /* The root may not exist yet. */ }
      if (!canonicalRoot) {
        this.walks.get(root)?.return(undefined);
        this.walks.delete(root);
        this.completedRoots.add(root);
        continue;
      }
      const walk = this.walks.get(root) ?? this.listMarkdown(root.path, canonicalRoot);
      this.walks.set(root, walk);
      for (let count = 0; count < MAX_FILES_PER_ROOT_PER_POLL; count++) {
        const entry = walk.next();
        if (entry.done) {
          this.walks.delete(root);
          this.completedRoots.add(root);
          break;
        }
        const file = entry.value;
        const key = `${root.project}\0${normalizePlatformSource(root.platformSource)}\0${file}`;
        const prior = this.candidates.get(key);
        if (prior) prior.seenIn = this.pass;
        try {
          const stat = lstatSync(file);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES || !isWithinMemoryRoot(realpathSync(file), canonicalRoot)) continue;
          const signature = `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
          if (prior?.saved && prior.signature === signature) continue;
          // Nobody submits this text, so <private> holds here, as it does when `memory ingest` reads the same notes.
          const text = removeTagBlocks(this.readMarkdown(file, canonicalRoot).replace(SELF_BLOCK, ''), TAG_NAMES).trim();
          if (!text) continue;
          const hash = createHash('sha256').update(text).digest('hex');
          if (!prior || prior.hash !== hash) {
            this.candidates.set(key, { hash, firstSeen: now, saved: false, signature, seenIn: this.pass });
            continue;
          }
          prior.signature = signature;
          if (prior.saved || now - prior.firstSeen < this.debounceMs) continue;
          const fingerprint = createHash('sha256').update(`${root.project}\0${file}\0${hash}`).digest('hex');
          // SessionStore's optional Tier-0 dedup keys on title, not narrative.
          // Give each content revision a distinct title so edited notes survive.
          this.save({ text, title: `Memory file: ${path.relative(root.path, file)} (revision ${hash.slice(0, 16)})`, project: root.project,
            metadata: { source: 'memory-file', sourcePath: file, sourceFingerprint: fingerprint, contentHash: hash, ...(root.platformSource ? { platformSource: root.platformSource } : {}) } });
          prior.saved = true;
        } catch (error) {
          logger.debug('HOOK', 'Memory file bridge skipped a file', { path: file, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    // A missing path is meaningful only after every root has been visited in full.
    // Small roots can start a fresh walk on every poll while a larger root continues.
    if (this.roots.every(root => this.completedRoots.has(root))) {
      for (const [key, candidate] of this.candidates) {
        if (candidate.seenIn !== this.pass) this.candidates.delete(key);
      }
      this.pass++;
      this.closeWalks();
      this.completedRoots.clear();
    }
  }

  private readMarkdown(file: string, root: string): string {
    const canonicalFile = realpathSync(file);
    if (!isWithinMemoryRoot(canonicalFile, root)) throw new Error('Memory file moved outside watched root');
    const candidate = lstatSync(canonicalFile, { bigint: true });
    if (!candidate.isFile() || candidate.isSymbolicLink() || candidate.size > BigInt(MAX_FILE_BYTES)) throw new Error('Memory file is not a bounded regular file');
    const fd = openSync(canonicalFile, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const opened = fstatSync(fd, { bigint: true });
      // O_NOFOLLOW only guards the leaf. A swapped parent can open an outside
      // file and then be restored; bind this descriptor to the checked inode.
      if (!opened.isFile() || !sameSnapshot(candidate, opened)) throw new Error('Memory file changed while being opened');
      const verifyLocation = () => {
        const current = realpathSync(file);
        if (current !== canonicalFile || !isWithinMemoryRoot(current, root)) throw new Error('Memory file moved outside watched root');
        const located = lstatSync(current, { bigint: true });
        if (!located.isFile() || located.isSymbolicLink() || !sameSnapshot(opened, located)) throw new Error('Opened memory file no longer matches the watched path');
      };
      verifyLocation();
      // Allocate at most the checked size plus one byte, so concurrent growth
      // cannot turn the descriptor read into an unbounded allocation.
      const buffer = Buffer.alloc(Number(opened.size) + 1);
      let bytes = 0;
      while (bytes < buffer.length) {
        const count = readSync(fd, buffer, bytes, buffer.length - bytes, null);
        if (count === 0) break;
        bytes += count;
      }
      if (BigInt(bytes) !== opened.size || !sameSnapshot(opened, fstatSync(fd, { bigint: true }))) throw new Error('Memory file changed while being read');
      verifyLocation();
      return buffer.subarray(0, bytes).toString('utf8');
    } finally { closeSync(fd); }
  }

  private *listMarkdown(directory: string, root: string, depth = 0): Generator<string> {
    if (depth > 8) return;
    let dir;
    try {
      if (lstatSync(directory).isSymbolicLink() || !isWithinMemoryRoot(realpathSync(directory), root)) return;
      dir = opendirSync(directory);
    } catch { return; }
    try {
      let entry;
      while ((entry = dir.readSync()) !== null) {
        if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) yield* this.listMarkdown(file, root, depth + 1);
        else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) yield file;
      }
    } catch { /* A watched directory may disappear mid-walk. */ }
    finally { dir.closeSync(); }
  }
}
