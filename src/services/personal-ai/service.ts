// SPDX-License-Identifier: Apache-2.0
/**
 * What the page and the command can do, without HTTP: PersonalAiRoutes turns
 * requests into these calls. One of these lives in the worker, with one photo
 * search, one painter and one watcher on the folder.
 */
import { PEOPLE, parts, readChoices, readMe, type Menu } from '../../../plugin/ui/personal-ai/core.mjs';
import menuJson from '../../../plugin/ui/personal-ai/menu.json';
import { logger } from '../../utils/logger.js';
import {
  editJson, isStarted, patchPage, readSharing, readState, readText, savePhoto, savePicture, startFolder, watchFolder, writeSharing, writeText,
  type PersonalAiState, type PersonalAiText, type TextFile,
} from './folder.js';
import { createPainter, isPainting, paintColor, toPaint, type Painting } from './painting.js';
import { createPhotoSearch } from './photo-search.js';
import { cleanLook, PAINTING_SOURCES, savedLook, type FoundPhoto, type PaintedPicture, type PaintingSource, type PictureStore, type Scene } from './pictures.js';
import { createPlanPictures } from './plan-pictures.js';
import { createSharing } from './sharing.js';
import type { SyncResult, TopOfMindLink } from './top-of-mind-link.js';

/** The page waits this long for the answers about ChatGPT and the cmem.ai plan, then hears them from the watcher. */
const CAN_WAIT_MS = 800;
/** A few picks in a row become one update of top of mind. */
const REFRESH_WAIT_MS = 1_500;
/** How long until what is public is checked again against the locks: soon when my-space.ai couldn't be reached. */
const SHARING_WAIT_MS = { behind: 3 * 60_000, inStep: 15 * 60_000 };

type Can = Awaited<ReturnType<ReturnType<typeof createPainter>['can']>> & {
  /** Pictures left this month on a paid cmem.ai plan. Null without one. */
  cmem: number | null;
};
export type PageState = { exists: false } | (Extract<PersonalAiState, { exists: true }> & {
  can: Can;
  painting: Painting | null;
  /** How many pictures a painting run would make now. */
  missing: number;
});

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string => typeof value === 'string' ? value : '';

export interface PersonalAiServiceDependencies {
  /** Read each time, so a change in the settings file counts at once. */
  dir: () => string;
  topOfMind: TopOfMindLink;
  /** Turns on password hiding. */
  hidePasswords: () => void;
  /** Is it really on? */
  hidesPasswords: () => boolean;
  photoSearch?: (store: PictureStore) => ReturnType<typeof createPhotoSearch>;
  painter?: (store: PictureStore, onChange: () => void) => ReturnType<typeof createPainter>;
  planPictures?: (store: PictureStore) => ReturnType<typeof createPlanPictures>;
  refreshWaitMs?: number;
  /** What the owner put on my-space.ai. */
  sharing?: typeof createSharing;
}

export const PERSONAL_AI_MENU = menuJson as Menu;

/** The names in me.md that must never leave: everyone in a section about people. */
export function peopleNames(meText: string): string[] {
  return readMe(meText).sections
    .filter(section => section.title === PEOPLE || /\b(?:people|family|friends?|partners?|kids|children)\b/i.test(section.title))
    .flatMap(section => section.entries.map(entry => entry.name));
}

/** An entry's picture has no story to take colors from. These are paintingPrompt's too. */
const withColors = (scene: Scene): Scene => ({ ...scene, deep: paintColor(scene.deep, '#3b2a20'), pop: paintColor(scene.pop, '#f2b45a') });

/** The parts of the menu whose entries are things, so their names may be looked up. */
const NAMED_BY_THINGS = ['Food and drink', 'Music, books, shows, games, art', 'Style and things'];

/**
 * Every picture the page can show, with its story's colors. An entry with no
 * picture words of its own is asked for by name only in a section about plain
 * things, like Food. Anywhere else its name could be a person's or a secret.
 */
export function scenesOf(state: Extract<PersonalAiState, { exists: true }>, menu: Menu = PERSONAL_AI_MENU): { painted: Scene[]; photos: Set<string> } {
  const painted: Scene[] = [];
  const add = (look: unknown, deep: unknown = '', pop: unknown = '') => { if (text(look)) painted.push({ look: text(look), deep: text(deep), pop: text(pop) }); };
  for (const story of state.stories) {
    if (!isRecord(story)) continue;
    add(story.cover, story.deep, story.pop);
    if (Array.isArray(story.cards)) for (const card of story.cards) if (isRecord(card)) add(card.look, story.deep, story.pop);
  }
  const looks = new Set(painted.map(scene => scene.look));
  const plainThings = new Set(parts(menu).filter(part => NAMED_BY_THINGS.includes(part.name)).flatMap(part => part.words));
  const isThings = (title: string): boolean => title.toLowerCase().split(/[^\p{L}]+/u).every(word => plainThings.has(word) || word === 'and');
  for (const section of readMe(state.me.text).sections) for (const entry of section.entries) {
    const own = Object.hasOwn(state.looks.words, entry.id) ? text(state.looks.words[entry.id]) : '';
    if (own) {
      looks.add(own);
      if (!state.page.photos[entry.id]) add(own);
    } else if (isThings(section.title) && !/\s\p{Lu}/u.test(entry.name)) { // a capital inside is a name, like a street or a person
      looks.add(entry.name);
    }
  }
  return { painted, photos: looks };
}

export function createPersonalAiService(dependencies: PersonalAiServiceDependencies) {
  const { dir, topOfMind, hidePasswords, hidesPasswords, refreshWaitMs = REFRESH_WAIT_MS } = dependencies;
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of listeners) listener(); };

  const store: PictureStore = {
    readLooks: () => {
      const state = readState(dir());
      return state.exists ? state.looks : { found: {}, painted: {} };
    },
    saveLook: (kind: 'found' | 'painted', look: string, value: unknown) => {
      const saved = editJson(dir(), 'looks.json', looks => { looks[kind][look] = value; });
      if (!saved.ok) throw new Error(`looks.json: ${saved.why}`);
    },
    savePicture: (name, bytes) => {
      if (!isStarted(dir())) throw new Error('The folder is gone.');
      savePicture(dir(), name, bytes);
    },
  };
  const photoSearch = (dependencies.photoSearch ?? (pictures => createPhotoSearch({ store: pictures })))(store);
  const painter = (dependencies.painter ?? ((pictures, onChange) => createPainter({ store: pictures, onChange })))(store, tell);
  const planPictures = (dependencies.planPictures ?? (pictures => createPlanPictures({ store: pictures })))(store);

  /* ---------- what this computer can do ---------- */

  let lastCan: Can = { photos: true, chatgpt: false, key: null, cmem: null };
  async function canNow(): Promise<Can> {
    let late = false;
    const learn = (news: Partial<Can>) => {
      const moved = (Object.keys(news) as Array<keyof Can>).some(id => news[id] !== lastCan[id]);
      lastCan = { ...lastCan, ...news };
      if (late && moved) tell();
    };
    const asked = Promise.all([painter.can().then(learn).catch(() => {}), planPictures.left().then(cmem => learn({ cmem })).catch(() => {})]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race<unknown>([asked, new Promise<void>(resolve => { timer = setTimeout(() => { late = true; resolve(); }, CAN_WAIT_MS); })]);
    clearTimeout(timer);
    return lastCan;
  }

  /* ---------- the watcher ---------- */

  let watched: { dir: string; stop: () => void } | null = null;
  const stopWatching = () => { watched?.stop(); watched = null; };

  /* ---------- top of mind follows the files ---------- */

  let refreshSoon: ReturnType<typeof setTimeout> | null = null;
  const refreshNow = () => {
    if (refreshSoon) clearTimeout(refreshSoon);
    refreshSoon = null;
    quietly('refresh', () => topOfMind.refresh(dir()));
  };
  const refreshTopOfMind = () => {
    if (refreshSoon) clearTimeout(refreshSoon);
    refreshSoon = setTimeout(refreshNow, refreshWaitMs);
    refreshSoon.unref?.();
  };
  /** Top of mind is a copy. When it can't keep up, the files are still right. */
  const quietly = (what: string, act: () => void): void => {
    try { act(); }
    // The kind of error only: its words could hold a line of me.md.
    catch (error) { logger.warn('WORKER', 'Personal AI could not reach top of mind', { what, error: error instanceof Error ? error.name : 'unknown' }); }
  };

  /* ---------- what is public follows the locks ---------- */

  const sharing = (dependencies.sharing ?? createSharing)({
    file: { read: () => readSharing(dir()), write: next => writeSharing(dir(), next) },
    state: () => readState(dir()), menu: PERSONAL_AI_MENU,
  });
  let checkSoon: ReturnType<typeof setTimeout> | null = null, checking: Promise<void> | null = null, checkAgain = false, closed = false;
  /** One check at a time. While anything is up it keeps checking, because the owner can also change a lock in their own editor. */
  const checkSharing = (): Promise<void> => {
    if (checkSoon) clearTimeout(checkSoon);
    checkSoon = null;
    if (checking) { checkAgain = true; return checking; }
    return checking = (async () => {
      let inStep = true;
      do {
        checkAgain = false;
        // The kind of error only, as above.
        try { inStep = await sharing.keepInStep(); }
        catch (error) { inStep = false; logger.warn('WORKER', 'Personal AI could not check what is public', { error: error instanceof Error ? error.name : 'unknown' }); }
      } while (checkAgain && !closed);
      checking = null;
      if (!closed && isStarted(dir()) && sharing.any()) {
        checkSoon = setTimeout(checkSharing, inStep ? SHARING_WAIT_MS.inStep : SHARING_WAIT_MS.behind);
        checkSoon.unref?.();
      }
    })();
  };
  if (isStarted(dir()) && sharing.any()) void checkSharing();

  const picturesChoice = (): string | null => readChoices(readText(dir(), 'choices').text, PERSONAL_AI_MENU).pictures;

  return {
    dir,

    async state(): Promise<PageState> {
      const state = readState(dir());
      if (!state.exists) return state;
      const missing = toPaint(scenesOf(state).painted, state.looks.painted, peopleNames(state.me.text)).length;
      return { ...state, can: await canNow(), painting: painter.state(), missing };
    },

    start(): { ok: true; dir: string; made: string[]; hidesPasswords: boolean } | { ok: false; error: string } {
      const started = startFolder(dir());
      if (!started.ok) return started;
      // Only for a new folder: an owner who turned it off again keeps it off.
      if (started.made.includes('me.md')) hidePasswords();
      return { ...started, dir: dir(), hidesPasswords: hidesPasswords() };
    },

    readFile: (name: TextFile): PersonalAiText | null => isStarted(dir()) ? readText(dir(), name) : null,

    writeFile(name: TextFile, next: { text: string; rev?: string }): ReturnType<typeof writeText> {
      const done = writeText(dir(), name, next);
      if (done.ok) { refreshTopOfMind(); void checkSharing(); }
      return done;
    },

    patchPage: (patch: unknown): ReturnType<typeof patchPage> => patchPage(dir(), patch),
    savePhoto: (id: string, bytes: Uint8Array): ReturnType<typeof savePhoto> => savePhoto(dir(), id, bytes),

    /** Does the owner's cmem.ai plan paint pictures? */
    planPaints: async (): Promise<boolean> => await planPictures.left().catch(() => null) !== null,

    /**
     * A picture for words the page really shows, when the owner chose one of
     * the sources that work by themselves. Their plan's painting comes first;
     * without one, a matching photo.
     */
    async look(words: unknown): Promise<FoundPhoto | PaintedPicture | null> {
      const state = readState(dir());
      if (!state.exists || state.broken.includes('looks.json')) return null;
      const asked = text(words), names = peopleNames(state.me.text), chose = picturesChoice();
      const known = savedLook(state.looks.found, asked) as FoundPhoto | undefined;
      if ((chose !== 'photos' && chose !== 'cmem') || !cleanLook(asked, names)) return known ?? null;
      const { painted, photos } = scenesOf(state), scene = painted.find(one => one.look === asked);
      if (chose === 'cmem' && scene) {
        const painting = savedLook(state.looks.painted, asked) as PaintedPicture | undefined ?? await planPictures.draw(withColors(scene), names, () => picturesChoice() === 'cmem');
        if (painting) return painting;
      }
      if (known || !photos.has(asked)) return known ?? null;
      return photoSearch.find(asked, names, () => ['photos', 'cmem'].includes(picturesChoice() ?? ''));
    },

    /** Paints what's missing, on the plan or key the owner chose. Null when they chose neither. */
    async paint(): Promise<Painting | null> {
      const state = readState(dir()), source = picturesChoice();
      if (!state.exists || state.broken.includes('looks.json') || !PAINTING_SOURCES.some(known => known === source)) return null;
      return painter.start(scenesOf(state).painted, source as PaintingSource, peopleNames(state.me.text));
    },
    painting: (): Painting | null => painter.state(),

    /** The owner used an entry: they opened it, or said something about it. */
    used(entry: string, kind: string): void {
      if (kind === 'opened') quietly('opened', () => topOfMind.opened(entry));
      else if (kind === 'said') quietly('said', () => topOfMind.said(entry));
    },

    sync(): SyncResult | null {
      return isStarted(dir()) ? topOfMind.sync(dir()) : null;
    },
    syncOff: (): number => topOfMind.off(),

    /** Sharing on my-space.ai. Null means sharing.json can't be read, or the story is locked. */
    sharing: {
      /** The page asks this right after a post too, so a lock made just before it still counts. */
      look: async () => {
        if (isStarted(dir()) && sharing.any()) await checkSharing();
        return sharing.look();
      },
      ready: (what: Parameters<typeof sharing.ready>[0]) => {
        const ready = sharing.ready(what);
        if (ready) void checkSharing(); // from now on
        return ready;
      },
      like: async (id: string, on: boolean) => {
        const done = await sharing.like(id, on);
        if (!done) void checkSharing(); // it comes off as soon as my-space.ai answers
        return done;
      },
      takeDown: (story: string) => sharing.takeDown(story),
    },

    /** Calls back after anything changes. Null when there's no folder to watch. */
    watch(listener: () => void): (() => void) | null {
      const now = dir();
      if (watched && watched.dir !== now) stopWatching();
      if (!watched) {
        const stop = isStarted(now) ? watchFolder(now, () => {
          // A folder that was taken away is watched anew once it's back.
          if (!isStarted(now)) stopWatching();
          else if (sharing.any()) void checkSharing();
          tell();
        }) : null;
        if (!stop) return null;
        watched = { dir: now, stop };
      }
      listeners.add(listener);
      return () => { listeners.delete(listener); if (!listeners.size) stopWatching(); };
    },

    async close(): Promise<void> {
      if (refreshSoon) refreshNow(); // a lock made a moment ago still counts
      closed = true;
      if (checkSoon) clearTimeout(checkSoon);
      listeners.clear();
      stopWatching();
      if (isPainting(painter.state())) await painter.cancel();
    },
  };
}
export type PersonalAiService = ReturnType<typeof createPersonalAiService>;
