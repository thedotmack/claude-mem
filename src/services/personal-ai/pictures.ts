// SPDX-License-Identifier: Apache-2.0
/**
 * What the photo search and the painter share: which picture sources there
 * are, which words may leave this computer, and how a picture is checked.
 *
 * A look is two to four plain words for an object or a scene, like "bowling
 * shoes". It's the only thing about the owner either one ever sends.
 */
import { PICTURES_PATH, PICTURE_TYPES, pictureKind, type PersonalAiLooks } from './folder.js';

/** Where the owner's pictures come from. The ids of `pictures` in menu.json. */
export const PICTURE_SOURCES = ['photos', 'cmem', 'shapes', 'chatgpt', 'key'] as const;
export type PictureSource = typeof PICTURE_SOURCES[number];
/** The sources that paint on the owner's own plan or money, so they only start when asked. `cmem` comes with a paid cmem.ai plan and paints by itself. */
export const PAINTING_SOURCES = ['chatgpt', 'key'] as const satisfies readonly PictureSource[];
export type PaintingSource = typeof PAINTING_SOURCES[number];

/** What looks.json keeps for a found photo. */
export interface FoundPhoto { src: string; by: string; link: string }
/** What looks.json keeps for a painted picture. */
export interface PaintedPicture { src: string }
/** A drawn picture's words and the story's dark and bright colors. */
export interface Scene { look: string; deep: string; pop: string }

type Maybe<T> = T | Promise<T>;
/** The folder, as far as pictures go. */
export interface PictureStore {
  readLooks(): Maybe<Pick<PersonalAiLooks, 'found' | 'painted'>>;
  saveLook(kind: 'found', look: string, value: FoundPhoto): Maybe<unknown>;
  saveLook(kind: 'painted', look: string, value: PaintedPicture): Maybe<unknown>;
  /** Saves the bytes in pictures/ under this name. */
  savePicture(name: string, bytes: Uint8Array): Maybe<unknown>;
}

export const MAX_PICTURE_BYTES = 12 * 1024 * 1024;

/** Words inside a person's entry that aren't their name. */
const NOT_NAMES = new Set(['the', 'and', 'of', 'a', 'an', 'my', 'our', 'from', 'at', 'in', 'on']);
const fold = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * The look if it may leave this computer, else null: 2 to 40 letters, digits,
 * spaces and hyphens, five words at most, and no word of any person's name.
 * `names` are the people in me.md.
 */
export function cleanLook(words: unknown, names: readonly string[]): string | null {
  if (typeof words !== 'string') return null;
  const look = words.trim().replace(/ +/g, ' ');
  // A hyphen only joins two words. At the start of one it would mean "not" to the search.
  if (look.length < 2 || look.length > 40 || !/^[a-z0-9]+(?:[ -][a-z0-9]+)*$/i.test(look)) return null;
  const said = look.toLowerCase().split(/[ -]/);
  if (said.length > 5) return null;
  const people = new Set(names.flatMap(name => fold(name).replace(/['’]s\b/g, '').split(/[^\p{L}\p{N}]+/u)).filter(word => word && !NOT_NAMES.has(word)));
  return said.some(word => people.has(word) || people.has(word.replace(/s$/, ''))) ? null : look;
}

/** The look as part of a file name. */
export const lookSlug = (look: string): string => look.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/** What looks.json already has for a look. */
export function savedLook(looks: Record<string, unknown>, look: string): unknown {
  return Object.hasOwn(looks, look) ? looks[look] : undefined;
}

/** A response's bytes, or null once there are more than `max`. */
export async function readCapped(response: Response, max: number): Promise<Uint8Array | null> {
  if (Number(response.headers.get('content-length') ?? 0) > max) { await response.body?.cancel().catch(() => {}); return null; }
  const pieces: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    pieces.push(value);
  }
  return Buffer.concat(pieces);
}

/** The full-size copy Claude-Mem would keep of any picture: WebP, under 1 MB. */
export async function shrinkPicture(bytes: Uint8Array, mime: string): Promise<Uint8Array> {
  const { convertMedia } = await import('../media/converter.js');
  return (await convertMedia(bytes, mime, 'photo-v1')).viewer.bytes;
}

/** Keeps a painting for its look, smaller where it can be. Throws 'not-a-picture' for bytes that aren't one. */
export async function savePainting(store: PictureStore, shrink: typeof shrinkPicture, look: string, came: Uint8Array): Promise<PaintedPicture> {
  let bytes = came, kind = came.length <= MAX_PICTURE_BYTES ? pictureKind(came) : null;
  if (!kind) throw new Error('not-a-picture');
  try {
    const smaller = await shrink(came, PICTURE_TYPES[kind]), smallerKind = pictureKind(smaller);
    if (smallerKind && smaller.length < came.length) { bytes = smaller; kind = smallerKind; }
  } catch { /* no converter here: it stays as it came */ }
  const name = `painted-${lookSlug(look)}.${kind}`, value: PaintedPicture = { src: PICTURES_PATH + name };
  await store.savePicture(name, bytes);
  await store.saveLook('painted', look, value);
  return value;
}
