import { closeSync, existsSync, fstatSync, openSync, readSync, statSync } from 'fs';
import path from 'path';
import { logger } from './logger.js';
import { parseJsonWithBom } from '../shared/atomic-json.js';
import { isValidModeId } from '../services/domain/mode-validation.js';
import { markerWalkStops, realpathOrSelf } from './project-name.js';

/** The per-project settings file. Its `mode` picks this project's observer mode. */
export const PROJECT_MODE_FILE = '.claude-mem.json';

/** Larger than any real settings file; a bigger one is not read. */
const MAX_PROJECT_FILE_BYTES = 64 * 1024;

/** Upper bound on the walk up, as for project-root markers in project-name.ts. */
const MAX_WALK_DEPTH = 64;

/**
 * The file's text, or undefined for anything but a small regular file. A
 * checkout's `.claude-mem.json` can be a link to a device or a pipe; the hooks
 * read it on their own, so it is checked before it is opened and never read
 * past the cap.
 */
function readSmallRegularFile(file: string): string | undefined {
  const before = statSync(file);
  if (!before.isFile() || before.size > MAX_PROJECT_FILE_BYTES) return undefined;
  const fd = openSync(file, 'r');
  try {
    if (!fstatSync(fd).isFile()) return undefined;
    const buffer = Buffer.alloc(MAX_PROJECT_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
    }
    if (length > MAX_PROJECT_FILE_BYTES) return undefined;
    return buffer.subarray(0, length).toString('utf-8');
  } finally {
    closeSync(fd);
  }
}

function readModeFrom(file: string): string | undefined {
  try {
    const text = readSmallRegularFile(file);
    if (text === undefined) {
      logger.warn('PROJECT_MODE', `Ignoring ${file}: not a small regular file`);
      return undefined;
    }
    // An empty file is a project-root marker, not a mode choice (#3194).
    if (!text.trim()) return undefined;
    const parsed = parseJsonWithBom<unknown>(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      logger.warn('PROJECT_MODE', `Ignoring ${file}: not a JSON object`);
      return undefined;
    }
    const mode = (parsed as { mode?: unknown }).mode;
    if (mode === undefined) return undefined;
    if (isValidModeId(mode)) return mode;
    logger.warn('PROJECT_MODE', `Ignoring mode in ${file}: not a mode id`, { mode: String(mode).slice(0, 80) });
  } catch (error) {
    logger.warn('PROJECT_MODE', `Ignoring ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return undefined;
}

/**
 * The mode a project picked in `.claude-mem.json` (`{ "mode": "code--gstack" }`).
 * The nearest file between the working folder and its checkout root (the
 * folder holding `.git`) is the project's file. A missing, empty or broken
 * file, or one with no `mode`, returns undefined and the session uses the
 * global CLAUDE_MEM_MODE. Runs no git command and never throws. Like the
 * project-root marker walk, it stops at the home folder, TMPDIR and Claude's
 * config folder: a file there would apply to every folder below it.
 */
export function readProjectModeId(cwd: string | undefined | null, stops: string[] = markerWalkStops()): string | undefined {
  if (!cwd || typeof cwd !== 'string') return undefined;
  try {
    // Windows paths compare without case: C:\Users\x and c:\users\x are one folder.
    // A stop can be given as a path that resolves through a link (macOS $TMPDIR is
    // /var/folders/..., a link to /private/var/folders/...). The walk below is on
    // physical directories, so a stop counts under both its own and its real path.
    const key = (dir: string) => process.platform === 'win32' ? dir.toLowerCase() : dir;
    const stopKeys = new Set(stops.flatMap(stop => {
      const resolved = path.resolve(stop);
      return [key(resolved), key(realpathOrSelf(resolved))];
    }));
    let dir = realpathOrSelf(path.resolve(cwd));
    for (let depth = 0; depth < MAX_WALK_DEPTH && !stopKeys.has(key(dir)); depth++) {
      const file = path.join(dir, PROJECT_MODE_FILE);
      if (existsSync(file)) return readModeFrom(file);
      const parent = path.dirname(dir);
      if (parent === dir || existsSync(path.join(dir, '.git'))) return undefined;
      dir = parent;
    }
  } catch (error) {
    logger.warn('PROJECT_MODE', `Could not read the project mode for ${cwd}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return undefined;
}
