// SPDX-License-Identifier: Apache-2.0
/**
 * The personal AI folder: plain files on this computer that the page, the
 * skill, the command and the owner's own editor all change. These functions
 * are the only way Claude-Mem writes there. They know nothing about HTTP, so
 * the routes and `npx claude-mem me` share them.
 *
 * Every save names the version it changed. If the file moved on meanwhile,
 * nothing is written and the newer version comes back.
 */
import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { type FSWatcher, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, watch, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { parseJsonWithBom, physicalPathOf, writeFileAtomic, writeJsonFileAtomic, writeTextFileAtomic } from '../../shared/atomic-json.js';
import { expandHome } from '../../shared/expand-home.js';
import { EMPTY, type Sharing } from './sharing.js';

const FILE_MODE = 0o600;
const FOLDER_MODE = 0o700;
export const PHOTO_MAX_BYTES = 3.5 * 1024 * 1024;
/** Where the worker serves the folder's pictures. Saved photos are kept in page.json under this address. */
export const PICTURES_PATH = '/api/me/pictures/';

const TEXT_FILES = { me: 'me.md', choices: 'choices.md' } as const;
export type TextFile = keyof typeof TEXT_FILES;

export interface PersonalAiText { text: string; rev: string }
export interface PersonalAiPage {
  seen: Record<string, unknown>;
  notes: Record<string, unknown>;
  photos: Record<string, unknown>;
  hidden: Record<string, unknown>;
}
export interface PersonalAiLooks {
  /** Entry id to plain picture words. */
  words: Record<string, unknown>;
  /** Photos found, by those words. */
  found: Record<string, unknown>;
  /** Painted pictures, by those words. */
  painted: Record<string, unknown>;
}
interface JsonFiles { 'page.json': PersonalAiPage; 'looks.json': PersonalAiLooks }
const JSON_PARTS = {
  'page.json': ['seen', 'notes', 'photos', 'hidden'],
  'looks.json': ['words', 'found', 'painted'],
} as const;
export type BrokenFile = keyof JsonFiles | 'stories.json' | typeof TEXT_FILES[TextFile];

export type PersonalAiState = { exists: false } | {
  exists: true;
  me: PersonalAiText;
  choices: PersonalAiText;
  stories: unknown[];
  page: PersonalAiPage;
  looks: PersonalAiLooks;
  /** Story id to its film: ready to watch, or being made right now. */
  films: Record<string, 'ready' | 'making'>;
  /** Files that couldn't be read as what they should be. They show as empty and nothing writes over them. */
  broken: BrokenFile[];
};

/** Why a save wrote nothing. */
export type NotSaved = 'not-started' | 'conflict' | 'broken' | 'bad-name' | 'not-a-picture' | 'too-big';

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;
const revOf = (content: string | Uint8Array): string => createHash('sha256').update(content).digest('hex').slice(0, 16);
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isUnsafeKey = (key: string): boolean => key === '__proto__' || key === 'constructor' || key === 'prototype';

/* ---------- where it is ---------- */

/** The folder from the settings, else `~/personal-ai`. A relative path starts at the home folder, so the worker and the command agree. */
export function personalAiDir(settings: { CLAUDE_MEM_PERSONAL_AI_DIR?: string } = {}, home: string = homedir()): string {
  const set = settings.CLAUDE_MEM_PERSONAL_AI_DIR?.trim();
  return resolve(home, set ? expandHome(set, process.platform, home) : 'personal-ai');
}

/** Why this folder can't be used, in words for the owner. Null when it can. */
export function folderProblem(dir: string, home: string = homedir()): string | null {
  const fold = (path: string) => process.platform === 'win32' || process.platform === 'darwin' ? path.toLowerCase() : path;
  let path: string, homePath: string;
  try { path = fold(physicalPathOf(resolve(dir))); homePath = fold(physicalPathOf(resolve(home))); }
  catch { return `${dir} can't be opened.`; }
  if (dirname(path) === path) return `${dir} is the whole disk. Choose a folder of its own, like ~/personal-ai.`;
  if (homePath === path) return `${dir} is your home folder. Choose a folder of its own, like ~/personal-ai.`;
  if (homePath.startsWith(path + sep)) return `${dir} holds your home folder. Choose a folder of its own, like ~/personal-ai.`;
  try { if (!statSync(path).isDirectory()) return `${dir} is a file, not a folder.`; }
  catch (error) { if (errorCode(error) !== 'ENOENT') return `${dir} can't be opened.`; }
  return null;
}

/* ---------- starting one ---------- */

const STARTER: Record<string, string> = {
  '.claude-mem.json': `${JSON.stringify({ mode: 'personal-ai' }, null, 2)}\n`,
  '.gitignore': `# The folder can be shared. What's in it about you can't.
me.md
choices.md
stories.json
looks.json
page.json
sharing.json
pictures/
films/
.*.tmp
`,
  'CLAUDE.md': `# Personal AI

This folder is one person's long-term memory. Claude-Mem watches in the background and keeps the notes, in the mode named in \`.claude-mem.json\`.

Read \`me.md\` before you answer anything about the owner. When the owner asks you to find something out about their life, or tells you something they like, use the \`me\` skill, which comes with Claude-Mem.
`,
  // Last: a folder counts as started once me.md is there.
  'me.md': `# Me

Each entry is one line that says how it is now, with the dated lines behind it underneath.

## Food

## Music, books and shows

## How I like things done

## People across the years
`,
};

/** Makes the folder and only what is missing in it. A file that is already there stays as it is. */
export function startFolder(dir: string): { ok: true; made: string[] } | { ok: false; error: string } {
  const problem = folderProblem(dir);
  if (problem) return { ok: false, error: problem };
  mkdirSync(dir, { recursive: true, mode: FOLDER_MODE });
  const made: string[] = [];
  for (const [name, text] of Object.entries(STARTER)) {
    // 'wx' refuses a file that is there, also one that appeared a moment ago.
    try { writeFileSync(join(dir, name), text, { flag: 'wx', mode: FILE_MODE }); made.push(name); }
    catch (error) { if (errorCode(error) !== 'EEXIST') throw error; }
  }
  return { ok: true, made };
}

const isFile = (path: string): boolean => { try { return statSync(path).isFile(); } catch { return false; } };
/** Is there a personal AI folder here? */
export const isStarted = (dir: string): boolean => isFile(join(dir, TEXT_FILES.me)) && folderProblem(dir) === null;

/* ---------- reading ---------- */

function readIfThere(path: string): string {
  try { return readFileSync(path, 'utf8'); }
  catch (error) { if (errorCode(error) === 'ENOENT') return ''; throw error; }
}

/** The rev is of the bytes, so it also tells apart two files that read the same. */
export function readText(dir: string, name: TextFile): PersonalAiText {
  const bytes = readBytes(dir, name);
  return { text: bytes.toString('utf8'), rev: revOf(bytes) };
}
function readBytes(dir: string, name: TextFile): Buffer {
  try { return readFileSync(join(dir, TEXT_FILES[name])); }
  catch (error) { if (errorCode(error) === 'ENOENT') return Buffer.alloc(0); throw error; }
}
/** Saved in an older encoding, it would lose its accents on the first save from here. */
const isBrokenText = (dir: string, name: TextFile): boolean => !isUtf8(readBytes(dir, name));

/** The file's parts, each an object. Null when it's there but isn't that. */
function readJson<K extends keyof JsonFiles>(dir: string, name: K): JsonFiles[K] | null {
  try {
    const raw = readIfThere(join(dir, name));
    const found: unknown = raw.trim() ? parseJsonWithBom(raw) : {};
    if (!isObject(found)) return null;
    const out: Record<string, unknown> = { ...found };
    for (const part of JSON_PARTS[name]) {
      out[part] = found[part] ?? {};
      if (!isObject(out[part])) return null;
    }
    return out as unknown as JsonFiles[K];
  } catch {
    return null;
  }
}
const emptyJson = <K extends keyof JsonFiles>(name: K): JsonFiles[K] =>
  Object.fromEntries(JSON_PARTS[name].map(part => [part, {}])) as unknown as JsonFiles[K];

function readStories(dir: string): unknown[] | null {
  try {
    const raw = readIfThere(join(dir, 'stories.json'));
    const found: unknown = raw.trim() ? parseJsonWithBom(raw) : [];
    return Array.isArray(found) ? found : null;
  } catch {
    return null;
  }
}

/** Everything the page shows. */
export function readState(dir: string): PersonalAiState {
  if (!isStarted(dir)) return { exists: false };
  const stories = readStories(dir), page = readJson(dir, 'page.json'), looks = readJson(dir, 'looks.json');
  const broken: BrokenFile[] = [];
  if (!stories) broken.push('stories.json');
  if (!page) broken.push('page.json');
  if (!looks) broken.push('looks.json');
  for (const name of ['me', 'choices'] as const) if (isBrokenText(dir, name)) broken.push(TEXT_FILES[name]);
  return {
    exists: true, me: readText(dir, 'me'), choices: readText(dir, 'choices'),
    stories: stories ?? [], page: page ?? emptyJson('page.json'), looks: looks ?? emptyJson('looks.json'), films: filmsOf(dir), broken,
  };
}

/* ---------- writing ---------- */

/** Saves me.md or choices.md if it's still at `rev`. No rev means the file wasn't there. */
export function writeText(dir: string, name: TextFile, next: { text: string; rev?: string }):
  { ok: true; rev: string } | { ok: false; why: 'not-started' | 'broken' } | ({ ok: false; why: 'conflict' } & PersonalAiText) {
  if (!isStarted(dir)) return { ok: false, why: 'not-started' };
  if (isBrokenText(dir, name)) return { ok: false, why: 'broken' };
  const now = readText(dir, name);
  if (now.rev !== (next.rev || revOf(''))) return { ok: false, why: 'conflict', ...now };
  writeTextFileAtomic(join(dir, TEXT_FILES[name]), next.text, { mode: FILE_MODE });
  return { ok: true, rev: revOf(next.text) };
}

/** Changes page.json or looks.json. A file that can't be read is left alone. */
export function editJson<K extends keyof JsonFiles>(dir: string, name: K, change: (now: JsonFiles[K]) => void):
  { ok: true; value: JsonFiles[K] } | { ok: false; why: 'not-started' | 'broken' } {
  if (!isStarted(dir)) return { ok: false, why: 'not-started' };
  const value = readJson(dir, name);
  if (!value) return { ok: false, why: 'broken' };
  change(value);
  writeJsonFileAtomic(join(dir, name), value, { mode: FILE_MODE });
  return { ok: true, value };
}

/** Adds to page.json: seen stories, notes, photos and hidden people, by id. */
export function patchPage(dir: string, patch: unknown): { ok: true; page: PersonalAiPage } | { ok: false; why: 'not-started' | 'broken' } {
  const done = editJson(dir, 'page.json', page => {
    if (!isObject(patch)) return;
    for (const part of JSON_PARTS['page.json']) {
      const added = Object.hasOwn(patch, part) ? patch[part] : null;
      if (!isObject(added)) continue;
      for (const [key, value] of Object.entries(added)) if (!isUnsafeKey(key)) page[part][key] = value;
    }
  });
  return done.ok ? { ok: true, page: done.value } : done;
}

/** A folder made before one of our files existed has our .gitignore without it. A .gitignore that isn't ours stays as it is. */
export function ignoreInGit(dir: string, name: string): void {
  const path = join(dir, '.gitignore'), text = readIfThere(path), lines = text.split(/\r?\n/);
  if (lines.includes('page.json') && !lines.includes(name)) writeTextFileAtomic(path, `${text.replace(/\n*$/, '\n')}${name}\n`, { mode: FILE_MODE });
}

/* ---------- films ---------- */

/** Claude draws a film in `films/<story id>/`, and the finished one is `films/<story id>.mp4`. */
export const FILMS = 'films';
export const FILM_ID = /^[a-z0-9-]{1,100}$/;
/** A film nobody has touched for this long was left, not still being made. */
const FILM_LEFT_MS = 2 * 60 * 60_000;

function filmsOf(dir: string): Record<string, 'ready' | 'making'> {
  const films: Record<string, 'ready' | 'making'> = {}, at = join(dir, FILMS);
  try {
    for (const name of readdirSync(at)) {
      const id = name.replace(/\.mp4$/, '');
      if (!FILM_ID.test(id) || isUnsafeKey(id)) continue;
      if (name !== id) films[id] = 'ready';
      else if (films[id] !== 'ready' && lastTouched(join(at, id)) > Date.now() - FILM_LEFT_MS) films[id] = 'making';
    }
  } catch { /* none yet */ }
  return films;
}
function lastTouched(folder: string): number {
  try { return Math.max(statSync(folder).mtimeMs, ...readdirSync(folder).map(name => statSync(join(folder, name)).mtimeMs)); }
  catch { return 0; }
}

/** The finished film's file, or null. A link that leads out of the folder is not followed. */
export function filmPath(dir: string, id: string): string | null {
  if (!FILM_ID.test(id)) return null;
  try {
    const path = realpathSync(join(dir, FILMS, `${id}.mp4`));
    return dirname(path) === join(realpathSync(dir), FILMS) && statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
}

/* ---------- sharing ---------- */

/** What is public, and the key that takes it down. Null when the file is there but can't be read. */
export function readSharing(dir: string): Sharing | null {
  try {
    const raw = readIfThere(join(dir, 'sharing.json'));
    const found: unknown = raw.trim() ? parseJsonWithBom(raw) : {};
    if (!isObject(found)) return null;
    const { key, likes, shared, page } = { ...EMPTY, ...found };
    if ((key !== null && typeof key !== 'string') || !isObject(likes) || !isObject(shared) || !Array.isArray(page)) return null;
    return { key, likes, shared, page };
  } catch {
    return null;
  }
}
export function writeSharing(dir: string, next: Sharing): void {
  if (!isStarted(dir)) throw new Error('The folder is gone.');
  ignoreInGit(dir, 'sharing.json'); // it holds a key
  writeJsonFileAtomic(join(dir, 'sharing.json'), next, { mode: FILE_MODE });
}

/* ---------- pictures ---------- */

export const PICTURE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;
const PICTURE_NAME = /^[a-z0-9-]+\.(webp|png|jpe?g)$/;

/** What kind of picture these bytes are, by how they start. Null for anything else. */
export function pictureKind(bytes: Uint8Array): 'jpg' | 'png' | 'webp' | null {
  const at = (from: number, ...values: number[]) => values.every((value, i) => bytes[from + i] === value);
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp';
  return null;
}

/** Saves bytes under pictures/. The caller has checked what they are. */
export function savePicture(dir: string, name: string, bytes: Uint8Array): void {
  if (!PICTURE_NAME.test(name)) throw new Error(`Not a picture name: ${name}`);
  mkdirSync(join(dir, 'pictures'), { recursive: true, mode: FOLDER_MODE });
  const path = join(dir, 'pictures', name);
  // A link here would send the new picture over the file it points to.
  try { if (lstatSync(path).isSymbolicLink()) unlinkSync(path); }
  catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  writeFileAtomic(path, bytes, { mode: FILE_MODE, writeHardLinksInPlace: false });
}

/** Keeps the owner's own photo for an entry, and notes it in page.json. */
export function savePhoto(dir: string, id: string, bytes: Uint8Array):
  { ok: true; src: string } | { ok: false; why: Exclude<NotSaved, 'conflict'> } {
  if (!isStarted(dir)) return { ok: false, why: 'not-started' };
  if (!/^[a-z0-9-]{1,100}$/.test(id) || isUnsafeKey(id)) return { ok: false, why: 'bad-name' };
  if (bytes.length > PHOTO_MAX_BYTES) return { ok: false, why: 'too-big' };
  const kind = pictureKind(bytes);
  if (!kind) return { ok: false, why: 'not-a-picture' };
  if (!readJson(dir, 'page.json')) return { ok: false, why: 'broken' };
  const name = `me-${id}.${kind}`;
  savePicture(dir, name, bytes);
  // The version in the address makes a new photo show at once.
  const src = `${PICTURES_PATH}${name}?${revOf(bytes)}`;
  const noted = patchPage(dir, { photos: { [id]: src } });
  return noted.ok ? { ok: true, src } : noted;
}

/** The real path of a picture to serve, or null. A link that leads out of pictures/ is not served. */
export function picturePath(dir: string, name: string): string | null {
  if (!PICTURE_NAME.test(name)) return null;
  try {
    const folder = realpathSync(join(dir, 'pictures')), path = realpathSync(join(folder, name));
    return path.startsWith(folder + sep) && statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
}

/* ---------- watching ---------- */

/**
 * Calls back shortly after anything in the folder changes, once for a burst.
 * Returns how to stop, or null when the folder can't be watched (it isn't
 * there yet).
 */
export function watchFolder(dir: string, onChange: () => void, waitMs = 120): (() => void) | null {
  let soon: ReturnType<typeof setTimeout> | undefined, films: FSWatcher | null = null;
  const changed = (_event: string, name: string | Buffer | null): void => {
    if (name?.toString().endsWith('.tmp')) return; // a save on its way in; the rename follows
    clearTimeout(soon);
    soon = setTimeout(() => { watchFilms(); onChange(); }, waitMs);
  };
  /** Finished films land one folder down, and that folder comes with the first of them. */
  const watchFilms = (): void => {
    if (films) return;
    try {
      const watcher = films = watch(join(dir, FILMS), { persistent: false }, changed);
      watcher.on('error', () => { watcher.close(); if (films === watcher) films = null; });
    } catch { films = null; }
  };
  try {
    const watcher = watch(dir, { persistent: false }, changed);
    const stop = () => { clearTimeout(soon); watcher.close(); films?.close(); };
    watcher.on('error', stop);
    watchFilms();
    return stop;
  } catch {
    return null;
  }
}
