// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import {
  PHOTO_MAX_BYTES, editJson, filmPath, folderProblem, patchPage, personalAiDir, picturePath, readState, readText, savePhoto, startFolder, watchFolder, writeText,
} from '../../src/services/personal-ai/folder.js';
import { PEOPLE, addEntry, readMe } from '../../plugin/ui/personal-ai/core.mjs';

const POSIX = process.platform !== 'win32';
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const WEBP = Uint8Array.from([...Buffer.from('RIFF'), 1, 0, 0, 0, ...Buffer.from('WEBP')]);

let root: string, dir: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'personal-ai-'))); dir = join(root, 'personal-ai'); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const at = (name: string) => join(dir, name);
const raw = (name: string) => readFileSync(at(name), 'utf8');
const mode = (path: string) => statSync(path).mode & 0o777;
const state = () => {
  const now = readState(dir);
  if (!now.exists) throw new Error('not started');
  return now;
};

describe('where the folder is', () => {
  it('is ~/personal-ai unless the setting names one', () => {
    expect(personalAiDir({}, root)).toBe(dir);
    expect(personalAiDir({ CLAUDE_MEM_PERSONAL_AI_DIR: ' ' }, root)).toBe(dir);
    expect(personalAiDir({ CLAUDE_MEM_PERSONAL_AI_DIR: '~/mine' }, root)).toBe(join(root, 'mine'));
    expect(personalAiDir({ CLAUDE_MEM_PERSONAL_AI_DIR: 'mine' }, root)).toBe(join(root, 'mine'));
  });

  it('refuses the home folder, what holds it, a whole disk and a file', () => {
    writeFileSync(join(root, 'notes'), '');
    const home = join(root, 'home');
    mkdirSync(home);
    for (const bad of [home, root, parse(root).root, join(root, 'notes')]) {
      expect(folderProblem(bad, home), bad).toBeString();
    }
    if (POSIX) {
      symlinkSync(home, join(root, 'link'));
      expect(folderProblem(join(root, 'link'), home)).toContain('home folder');
    }
    expect(folderProblem(join(home, 'personal-ai'), home)).toBeNull();
    expect(startFolder(join(root, 'notes')).ok).toBe(false);
    expect(startFolder(parse(root).root)).toMatchObject({ ok: false });
  });
});

describe('starting', () => {
  it('says there is none, then makes a private one', () => {
    expect(readState(dir)).toEqual({ exists: false });
    expect(existsSync(dir)).toBe(false);
    expect(startFolder(dir)).toEqual({ ok: true, made: ['.claude-mem.json', '.gitignore', 'CLAUDE.md', 'me.md'] });
    expect(JSON.parse(raw('.claude-mem.json'))).toEqual({ mode: 'personal-ai' });
    if (POSIX) {
      expect(mode(dir)).toBe(0o700);
      for (const name of readdirSync(dir)) expect(mode(at(name)), name).toBe(0o600);
    }
    expect(state()).toMatchObject({ exists: true, choices: { text: '' }, stories: [], page: { seen: {}, notes: {}, photos: {}, hidden: {} }, looks: { words: {}, found: {}, painted: {} }, broken: [] });
  });

  it('adds only what is missing', () => {
    mkdirSync(dir);
    writeFileSync(at('me.md'), 'mine');
    writeFileSync(at('CLAUDE.md'), '');
    expect(startFolder(dir)).toEqual({ ok: true, made: ['.claude-mem.json', '.gitignore'] });
    expect([raw('me.md'), raw('CLAUDE.md')]).toEqual(['mine', '']);
    expect(startFolder(dir)).toEqual({ ok: true, made: [] });
  });

  it('has empty sections that take a first entry where it belongs', () => {
    startFolder(dir);
    const titles = ['Food', 'Music, books and shows', 'How I like things done', PEOPLE];
    let text = readText(dir, 'me').text;
    expect(readMe(text).sections.map(section => [section.title, section.entries.length])).toEqual(titles.map(title => [title, 0]));
    for (const title of titles) text = addEntry(text, title, { name: `First in ${title}`, now: 'yes' }).text;
    expect(readMe(text).sections.map(section => [section.title, section.entries.map(entry => entry.name)])).toEqual(titles.map(title => [title, [`First in ${title}`]]));
    expect(text).not.toMatch(/\n\n\n/);
  });
});

describe('me.md and choices.md', () => {
  it('saves on the version it read, and gives back the newer one otherwise', () => {
    startFolder(dir);
    const read = readText(dir, 'me');
    writeFileSync(at('me.md'), 'edited by hand');
    expect(writeText(dir, 'me', { text: 'from the page', rev: read.rev })).toEqual({ ok: false, why: 'conflict', ...readText(dir, 'me') });
    expect(raw('me.md')).toBe('edited by hand');
    const saved = writeText(dir, 'me', { text: 'from the page', rev: readText(dir, 'me').rev });
    expect(saved).toEqual({ ok: true, rev: readText(dir, 'me').rev });
    if (POSIX) expect(mode(at('me.md'))).toBe(0o600);
  });

  it('leaves a file in an older encoding as it is', () => {
    startFolder(dir);
    const old = Buffer.from('# Me\n\nCaf\xe9\n', 'latin1');
    writeFileSync(at('me.md'), old);
    expect(readState(dir)).toMatchObject({ broken: ['me.md'] });
    expect(writeText(dir, 'me', { text: 'new', rev: readText(dir, 'me').rev })).toEqual({ ok: false, why: 'broken' });
    expect(readFileSync(at('me.md')).equals(old)).toBe(true);
  });

  it('makes choices.md the first time, and only once without a version', () => {
    startFolder(dir);
    expect(writeText(dir, 'choices', { text: 'one' }).ok).toBe(true);
    expect(writeText(dir, 'choices', { text: 'two' })).toMatchObject({ ok: false, why: 'conflict', text: 'one' });
  });

  it('writes nothing where no folder was started', () => {
    expect(writeText(dir, 'me', { text: 'x' })).toEqual({ ok: false, why: 'not-started' });
    expect(patchPage(dir, { seen: { a: true } })).toEqual({ ok: false, why: 'not-started' });
    expect(savePhoto(dir, 'theo', JPEG)).toEqual({ ok: false, why: 'not-started' });
    expect(existsSync(dir)).toBe(false);
  });
});

describe('page.json, looks.json and stories.json', () => {
  beforeEach(() => { startFolder(dir); });

  it('adds to what is there', () => {
    writeFileSync(at('page.json'), JSON.stringify({ seen: { chili: true }, mine: 1 }));
    expect(patchPage(dir, { seen: { show: true }, notes: { chili: 'more beans' }, other: { a: 1 }, hidden: 'no' })).toMatchObject({ ok: true });
    expect(JSON.parse(raw('page.json'))).toEqual({ mine: 1, seen: { chili: true, show: true }, notes: { chili: 'more beans' }, photos: {}, hidden: {} });
  });

  it('drops keys that reach into objects', () => {
    patchPage(dir, JSON.parse('{"seen":{"__proto__":{"bad":true},"constructor":1,"prototype":1,"chili":true},"__proto__":{"notes":{"x":1}}}'));
    expect(JSON.parse(raw('page.json'))).toEqual({ seen: { chili: true }, notes: {}, photos: {}, hidden: {} });
    expect(({} as { bad?: boolean }).bad).toBeUndefined();
  });

  it.each(['{ "seen": ', '[]', '{"seen":[],"words":[]}', 'null'])('names a broken file and leaves it alone: %s', text => {
    for (const name of ['page.json', 'looks.json']) writeFileSync(at(name), text);
    writeFileSync(at('stories.json'), '{"title":');
    expect(state()).toMatchObject({ stories: [], page: { seen: {} }, looks: { words: {} }, broken: ['stories.json', 'page.json', 'looks.json'] });
    expect(patchPage(dir, { seen: { a: true } })).toEqual({ ok: false, why: 'broken' });
    expect(editJson(dir, 'looks.json', looks => { looks.words.a = 'b'; })).toEqual({ ok: false, why: 'broken' });
    expect(savePhoto(dir, 'theo', JPEG)).toEqual({ ok: false, why: 'broken' });
    expect([raw('page.json'), raw('looks.json'), existsSync(at('pictures'))]).toEqual([text, text, false]);
  });
});

describe('pictures', () => {
  beforeEach(() => { startFolder(dir); });

  it.each([['jpg', JPEG], ['png', PNG], ['webp', WEBP]])('keeps a %s photo and notes it', (kind, bytes) => {
    const saved = savePhoto(dir, 'grandma-june', bytes);
    expect(saved).toEqual({ ok: true, src: expect.stringMatching(new RegExp(`^/api/me/pictures/me-grandma-june\\.${kind}\\?[0-9a-f]{16}$`)) });
    expect(state().page.photos).toEqual({ 'grandma-june': saved.ok && saved.src });
    const path = picturePath(dir, `me-grandma-june.${kind}`)!;
    expect(new Uint8Array(readFileSync(path))).toEqual(bytes);
    if (POSIX) expect([mode(path), mode(at('pictures'))]).toEqual([0o600, 0o700]);
  });

  it('takes only pictures, of a size, for an entry', () => {
    expect(savePhoto(dir, 'theo', Buffer.from('<svg onload="x">'))).toEqual({ ok: false, why: 'not-a-picture' });
    expect(savePhoto(dir, 'theo', new Uint8Array(PHOTO_MAX_BYTES + 1).fill(0xff))).toEqual({ ok: false, why: 'too-big' });
    for (const id of ['', '../theo', 'Theo', 'constructor', '__proto__']) expect(savePhoto(dir, id, JPEG)).toEqual({ ok: false, why: 'bad-name' });
  });

  it('serves nothing from outside pictures/', () => {
    savePhoto(dir, 'theo', JPEG);
    for (const name of ['../me.md', 'me.md', '..%2fme.md', 'ME-THEO.JPG', 'me-theo.jpg/', '.jpg', 'gone.jpg']) expect(picturePath(dir, name), name).toBeNull();
    if (!POSIX) return;
    symlinkSync(at('me.md'), at('pictures/way-out.jpg'));
    expect(picturePath(dir, 'way-out.jpg')).toBeNull();
  });

  it('never saves a photo through a link', () => {
    if (!POSIX) return;
    mkdirSync(at('pictures'));
    writeFileSync(join(root, 'original.jpg'), 'keep me');
    symlinkSync(join(root, 'original.jpg'), at('pictures/me-theo.jpg'));
    expect(savePhoto(dir, 'theo', JPEG).ok).toBe(true);
    expect(readFileSync(join(root, 'original.jpg'), 'utf8')).toBe('keep me');
    expect(picturePath(dir, 'me-theo.jpg')).toBe(at('pictures/me-theo.jpg'));
  });
});

describe('watching', () => {
  it('says so once when a file changes', async () => {
    startFolder(dir);
    let calls = 0, told!: () => void;
    const heard = new Promise<void>(done => { told = done; });
    const stop = watchFolder(dir, () => { calls++; told(); }, 30);
    writeText(dir, 'choices', { text: 'one' });
    patchPage(dir, { seen: { chili: true } });
    await heard;
    expect(calls).toBe(1);
    stop!();
  });

  it('hears a finished film land, also in a films folder that came later', async () => {
    startFolder(dir);
    let told!: () => void; const next = () => new Promise<void>(done => { told = done; });
    const stop = watchFolder(dir, () => told(), 30);
    let heard = next(); mkdirSync(at('films')); await heard;
    heard = next(); writeFileSync(at('films/one-show.mp4'), 'film'); await heard;
    expect(state().films).toEqual({ 'one-show': 'ready' });
    stop!();
  });

  it('gives null where there is no folder', () => { expect(watchFolder(dir, () => {})).toBeNull(); });
});

describe('films', () => {
  it('says which stories have one, and which is being made', () => {
    startFolder(dir);
    expect(state().films).toEqual({});
    for (const id of ['one-show', 'chili', 'left-off', 'Bad Name', '__proto__']) mkdirSync(at(`films/${id}`), { recursive: true });
    writeFileSync(at('films/one-show.mp4'), 'film');
    const old = new Date(Date.now() - 3 * 60 * 60_000); utimesSync(at('films/left-off'), old, old);
    expect(state().films).toEqual({ 'one-show': 'ready', chili: 'making' });
    expect(filmPath(dir, 'one-show')).toBe(realpathSync(at('films/one-show.mp4')));
    for (const id of ['chili', '../me', 'Bad Name', '', 'gone']) expect(filmPath(dir, id)).toBeNull();
    expect(raw('.gitignore')).toContain('films/');
  });
  it.if(POSIX)('does not follow a link out of the folder', () => {
    startFolder(dir);
    mkdirSync(at('films')); writeFileSync(join(root, 'secret.txt'), 'secret');
    symlinkSync(join(root, 'secret.txt'), at('films/leak.mp4'));
    expect(filmPath(dir, 'leak')).toBeNull();
  });
});
