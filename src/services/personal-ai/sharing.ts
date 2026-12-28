// SPDX-License-Identifier: Apache-2.0
/**
 * What the owner put on my-space.ai, and keeping it in step with their locks.
 *
 * `sharing.json` holds the public switches and a random key. The key is made the first time they share something, so
 * before that nothing here talks to anyone. With it, this computer can ask cmem.ai what is up and take things down.
 * It can't put anything up: that takes a press on my-space.ai's own last look, by someone signed in.
 */
import { createHash, randomBytes } from 'node:crypto';
import { rules } from '../../../plugin/ui/personal-ai/share-rules.mjs';
import type { Menu } from '../../../plugin/ui/personal-ai/core.mjs';
import type { PersonalAiState } from './folder.js';

const MIRROR = 'https://cmem.ai/api/space/mirror';
export interface Live { name: string | null; stories: { ref: string; id: string; url: string; title: string; hidden: boolean }[]; shelves: { title: string; items: { name: string; now: string }[] }[] }
export interface Sharing {
  key: string | null;
  /** Entry id to true: may be on the page. Off to start. */
  likes: Record<string, boolean>;
  /** Story id to the parts that were open when it was shared. */
  shared: Record<string, string[]>;
  /** The likes last sent to the page: where each one is on it, and which entry it came from. */
  page: { title: string; name: string; id: string }[];
}
/** `read` is null for a file that is there and can't be read. It may hold the only key, so nothing writes over it. */
export interface SharingFile { read(): Sharing | null; write(next: Sharing): void }
export const EMPTY: Sharing = { key: null, likes: {}, shared: {}, page: [] };
const started = (state: PersonalAiState): state is Extract<PersonalAiState, { exists: true }> => state.exists;
/** A story's name on my-space.ai. It says nothing about the story, and only this folder can work it out. */
export const refOf = (key: string, storyId: string): string => createHash('sha256').update(`${key}:${storyId}`).digest('base64url').slice(0, 24);

export function createSharing({ file, state, menu, fetcher = fetch }: { file: SharingFile; state(): PersonalAiState; menu: Menu; fetcher?: typeof fetch }) {
  const call = async (key: string, body?: unknown): Promise<Live | 'nothing' | null> => {
    try {
      const r = await fetcher(MIRROR, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000) });
      return r.ok ? await r.json() as Live : r.status === 401 ? 'nothing' : null;
    } catch { return null; }
  };
  const ids = (s: Extract<PersonalAiState, { exists: true }>) => s.stories.filter((x): x is { id: string } => typeof (x as { id?: unknown })?.id === 'string');

  /** Takes down whatever is locked, closed, switched off or gone. `false` means it couldn't reach my-space.ai, so call again later. */
  async function keepInStep(): Promise<boolean> {
    const s = state(), now = file.read();
    // A file that can't be read looks empty. Don't take everything down over a typo.
    if (!started(s) || !now?.key || s.broken.length || (!Object.keys(now.shared).length && !now.page.length)) return true;
    const live = await call(now.key);
    if (live === null) return false;
    if (live === 'nothing') return true;
    const r = rules(s.me.text, s.choices.text, menu), byId = new Map(ids(s).map(x => [x.id, x])), up = new Set(live.stories.map(x => x.ref));
    const stories = Object.entries(now.shared).filter(([id, was]) => up.has(refOf(now.key!, id)) && (!byId.has(id) || r.storyBlock(byId.get(id), was))).map(([id]) => refOf(now.key!, id));
    const may = new Set(r.likes().flatMap(x => x.entries.map(e => e.id)).filter(id => now.likes[id])), shown = (title: string, name: string) => live.shelves.some(x => x.title === title && x.items.some(i => i.name === name));
    const likes = now.page.filter(x => !may.has(x.id) && shown(x.title, x.name)).map(x => ({ title: x.title, names: [x.name] }));
    if (!stories.length && !likes.length) return true;
    return await call(now.key, { stories, likes }) !== null;
  }

  return {
    keepInStep,
    /** Is anything of theirs up, as far as this folder knows? */
    any: (): boolean => { const now = file.read(); return !!now?.key && (Object.keys(now.shared).length > 0 || now.page.length > 0); },
    /** For the page: the switches, each story's name on my-space.ai, and what is up right now (null when that can't be seen). */
    async look() {
      const s = state(), now = file.read();
      if (!now) return null;
      const live = now.key ? await call(now.key) : 'nothing';
      return { key: now.key, likes: now.likes, refs: now.key && started(s) ? Object.fromEntries(ids(s).map(x => [x.id, refOf(now.key!, x.id)])) : {}, live: live === 'nothing' ? { name: null, stories: [], shelves: [] } : live };
    },
    /** Called right before a story or the page is handed to my-space.ai. Makes the key the first time. */
    ready(what: { story?: string; page?: Sharing['page'] }) {
      const s = state(), now = file.read();
      if (!started(s) || !now) return null;
      const key = now.key ?? `space_${randomBytes(32).toString('base64url')}`;
      const r = rules(s.me.text, s.choices.text, menu), story = what.story ? ids(s).find(x => x.id === what.story) : undefined;
      if (what.story && (!story || r.storyBlock(story))) return null;
      file.write({ ...now, key, shared: story ? { ...now.shared, [story.id]: r.openParts(story) } : now.shared, page: what.page ?? now.page });
      return { key, ref: story ? refOf(key, story.id) : null };
    },
    /** A public switch. Turning one off also takes it off the page. */
    async like(id: string, on: boolean) {
      const now = file.read(); if (!now) return false;
      const likes = { ...now.likes }; if (on) likes[id] = true; else delete likes[id];
      file.write({ ...now, likes }); return on ? true : keepInStep();
    },
    /** Take one down from the app. */
    async takeDown(storyId: string) {
      const key = file.read()?.key; if (key === undefined) return false; if (!key) return true;
      const done = await call(key, { stories: [refOf(key, storyId)] }), now = file.read(); if (done === null || !now) return false; // read again: the wait was long enough for another change
      const { [storyId]: _, ...shared } = now.shared; file.write({ ...now, shared }); return true;
    },
  };
}
