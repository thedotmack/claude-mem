// SPDX-License-Identifier: Apache-2.0
/**
 * Finds a free photo for a look on Wikimedia Commons, with no key and no
 * account. Only photos their Unsplash photographers gave away (CC0).
 *
 * The API: https://www.mediawiki.org/wiki/API:Search (as a generator) and
 * https://www.mediawiki.org/wiki/API:Imageinfo, at commons.wikimedia.org.
 * Its etiquette asks for one request at a time and a named client:
 * https://www.mediawiki.org/wiki/API:Etiquette
 */
import { logger } from '../../utils/logger.js';
import { PICTURES_PATH, pictureKind } from './folder.js';
import { cleanLook, lookSlug, readCapped, savedLook, type FoundPhoto, type PictureStore } from './pictures.js';

declare const __DEFAULT_PACKAGE_VERSION__: string;
const VERSION = typeof __DEFAULT_PACKAGE_VERSION__ !== 'undefined' ? __DEFAULT_PACKAGE_VERSION__ : '0.0.0-dev';
const USER_AGENT = `claude-mem/${VERSION} (https://github.com/thedotmack/claude-mem)`;

const SEARCH_HOSTS = ['commons.wikimedia.org'];
const PHOTO_HOSTS = ['upload.wikimedia.org', 'thumb.wikimedia.org'];
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const MAX_ANSWER_BYTES = 1024 * 1024;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MIN_SHORT_SIDE = 800;
const WIDTH = 960;
/** How long to stay away when Commons says to slow down without saying for how long, and at most. */
const PAUSE_MS = 60_000;
const MAX_PAUSE_MS = 60 * 60_000;

/** A stranger must not stand in for someone in the owner's life. */
const PEOPLE = new Set(['man', 'men', 'woman', 'women', 'people', 'person', 'persons', 'portrait', 'portraits', 'girl', 'girls', 'boy', 'boys', 'face', 'faces', 'couple', 'couples', 'child', 'children', 'kid', 'kids', 'baby', 'babies', 'family', 'selfie', 'crowd']);

interface CommonsImage {
  mime?: string; width?: number; height?: number; url?: string; thumburl?: string; descriptionurl?: string;
  extmetadata?: { Artist?: { value?: unknown }; LicenseShortName?: { value?: unknown } };
}
interface CommonsPage { title?: string; index?: number; imageinfo?: CommonsImage[] }
interface Candidate { title: string; index: number; portrait: boolean; address: string; by: string; link: string }

/** The address without its query, if it's https on one of these hosts. */
function plainAddress(raw: unknown, hosts: readonly string[]): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !hosts.includes(url.host) || url.username || url.password) return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (text: string): string => text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (whole, name: string) => {
  if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
});

/** The photographer's name from Commons' Artist field: a name, then their Unsplash handle as a link. */
export function photographer(artist: unknown): string {
  if (typeof artist !== 'string') return '';
  const plain = (html: string) => decode(html.replace(/<[^>]*>/g, ' ')).replace(/[<>\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...(plain(artist.split(/<a\b/i)[0]) || plain(artist))].slice(0, 80).join('');
}

/** The photos in an answer that may be used, best match first. */
function candidates(answer: unknown): Candidate[] {
  const pages = (answer as { query?: { pages?: CommonsPage[] } } | null)?.query?.pages;
  if (!Array.isArray(pages)) return [];
  return pages.flatMap((page): Candidate[] => {
    const title = page?.title, image = page?.imageinfo?.[0];
    if (typeof title !== 'string' || !/\bunsplash\b/i.test(title) || !image) return [];
    if (!/^image\/(jpeg|png|webp)$/.test(image.mime ?? '') || !/^cc0\b/i.test(String(image.extmetadata?.LicenseShortName?.value ?? ''))) return [];
    const width = Number(image.width), height = Number(image.height);
    if (!(Math.min(width, height) >= MIN_SHORT_SIDE)) return [];
    const address = plainAddress(image.thumburl, PHOTO_HOSTS), link = plainAddress(image.descriptionurl, SEARCH_HOSTS);
    if (!address || !link) return [];
    return [{ title, index: Number(page.index) || Infinity, portrait: height > width, address, by: photographer(image.extmetadata?.Artist?.value), link }];
  }).sort((a, b) => a.index - b.index);
}
const wordsIn = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** What a word could be the plural of, itself included: "berries" is berries, berrie, berri or berry. */
const singulars = (word: string): string[] => [word, ...(/[^s]s$/.test(word) ? [word.slice(0, -1)] : []), ...(word.endsWith('es') ? [word.slice(0, -2)] : []), ...(word.endsWith('ies') ? [`${word.slice(0, -3)}y`] : [])]
  .filter(one => one.length > 1);
const COLORS = new Set(['black', 'white', 'red', 'green', 'blue', 'yellow', 'orange', 'purple', 'pink', 'brown', 'gray', 'grey', 'golden', 'silver']);
/**
 * How well a photo's title fits: how many of the words it has, or -1 for one
 * that doesn't name the thing, which is the last word, or names another color.
 * Commons also finds words deep in a description, where they mean little.
 */
function fits(title: string, look: string): number {
  const asked = wordsIn(look), said = wordsIn(title), all = new Set(said.flatMap(singulars));
  const names = (word: string | undefined) => !!word && singulars(word).some(one => all.has(one));
  if (!names(asked.at(-1))) return -1;
  const color = asked.find(word => COLORS.has(word));
  if (color && !names(color) && said.some(word => COLORS.has(word))) return -1;
  return asked.filter(names).length;
}
const showsPeople = (title: string): boolean => title.toLowerCase().split(/[^a-z]+/).some(word => PEOPLE.has(word));

/** A look with no photo is asked about again after a day. */
const MISS_MS = 24 * 60 * 60 * 1000;

export interface PhotoSearchDependencies {
  store: PictureStore;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
}

/** One search for the whole worker, so Commons gets one request at a time. */
export function createPhotoSearch({ store, fetch: request = fetch, now = Date.now }: PhotoSearchDependencies) {
  let last: Promise<unknown> = Promise.resolve();
  let quietUntil = 0;
  /** Looks nothing fits, and when to ask again. */
  const missed = new Map<string, number>();

  /** The response, or null for anything but a plain yes from one of these hosts. */
  async function get(address: string, hosts: readonly string[]): Promise<Response | null> {
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await request(address, { headers: { 'user-agent': USER_AGENT }, redirect: 'manual', signal, credentials: 'omit' });
      if (response.status === 200) return response;
      await response.body?.cancel().catch(() => {});
      const after = response.headers.get('retry-after');
      if (response.status === 429 || after) {
        const asked = after === null ? NaN : /^\d+$/.test(after.trim()) ? Number(after) * 1000 : Date.parse(after) - now();
        quietUntil = now() + Math.min(Number.isFinite(asked) ? Math.max(asked, 0) : PAUSE_MS, MAX_PAUSE_MS);
        return null;
      }
      const to = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
      if (!to) return null;
      const next = new URL(to, address).href;
      if (plainAddress(next, hosts) === null) return null;
      address = next;
    }
    return null;
  }

  /** Null when Commons couldn't be asked. */
  async function search(words: string): Promise<Candidate[] | null> {
    const query = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2',
      generator: 'search', gsrsearch: `${words.toLowerCase()} Unsplash haslicense:unrestricted`, gsrnamespace: '6', gsrlimit: '20',
      prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: String(WIDTH), iiextmetadatafilter: 'LicenseShortName|Artist',
    });
    const response = await get(`https://commons.wikimedia.org/w/api.php?${query}`, SEARCH_HOSTS);
    const bytes = response && await readCapped(response, MAX_ANSWER_BYTES);
    return bytes ? candidates(JSON.parse(Buffer.from(bytes).toString('utf8'))) : null;
  }

  async function findNow(look: string, wanted: () => boolean): Promise<FoundPhoto | null> {
    // The owner may have chosen something else while this waited in line.
    if (!wanted()) return null;
    // Someone else in the line may have found it meanwhile.
    const known = savedLook((await store.readLooks()).found, look);
    if (known) return known as FoundPhoto;
    if (now() < quietUntil || now() < (missed.get(look) ?? 0)) return null;
    // The best fit first, then a tall one, then Commons' own order.
    const pick = (list: Candidate[] | null): Candidate | undefined => (list ?? []).map(photo => ({ photo, fit: fits(photo.title, look) }))
      .filter(({ photo, fit }) => fit > 0 && !showsPeople(photo.title))
      .sort((a, b) => b.fit - a.fit || Number(b.photo.portrait) - Number(a.photo.portrait) || a.photo.index - b.photo.index)[0]?.photo;
    let found = await search(look), photo = pick(found);
    const lastWord = look.split(' ').at(-1)!;
    if (found && !photo && lastWord !== look && lastWord.length > 1) photo = pick(found = await search(lastWord));
    if (!photo) {
      if (found) missed.set(look, now() + MISS_MS); // null means nobody answered
      return null;
    }
    if (!wanted()) return null;
    const response = await get(photo.address, PHOTO_HOSTS);
    const bytes = response && await readCapped(response, MAX_PHOTO_BYTES);
    const kind = bytes && pictureKind(bytes);
    if (!bytes || !kind) return null;
    const name = `photo-${lookSlug(look)}.${kind}`;
    const value: FoundPhoto = { src: PICTURES_PATH + name, by: photo.by, link: photo.link };
    await store.savePicture(name, bytes);
    await store.saveLook('found', look, value);
    return value;
  }

  /**
   * A photo for the look, saved in the folder. Null when the look may not
   * leave this computer, nothing fits or Commons can't be reached; the page
   * then draws one. `wanted` is asked again just before anything is sent.
   */
  function find(words: unknown, names: readonly string[], wanted: () => boolean = () => true): Promise<FoundPhoto | null> {
    const look = cleanLook(words, names);
    if (!look) return Promise.resolve(null);
    const mine = last.then(() => findNow(look, wanted)).catch((error: unknown) => {
      // The kind of failure only: its message can hold the address, and so the look.
      logger.debug('WORKER', 'No photo for a look', { error: error instanceof Error ? error.name : 'unknown' });
      return null;
    });
    last = mine;
    return mine;
  }
  return { find };
}
