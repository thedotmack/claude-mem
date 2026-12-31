import { SETTINGS_SECTIONS, type SettingsSection } from './settings-form';
import { CATEGORY_ORDER, type Category } from './category';
import { memorySearchDateBound } from './memory-search';
import type { SessionRef } from './sessions';

/**
 * Memory's pages and their addresses (My Work design pass, Phase 11). The one definition: the page switch in App.tsx,
 * the tabs, the bar's "…" menu and the tests import it. Every address is a hash, so the viewer stays one page that the
 * worker serves at /viewer (and the server runtime at /), and My Work links into it from src/ui/app-places.ts
 * (MEMORY_SETTINGS_ADDRESS is `#/settings`, memoryFindAddress is `#/?find=<words>`).
 *
 * - `#/` (or no hash): the timeline; `#/?find=<words>` opens it with those words in "Find in loaded memories".
 *   Its filters follow them (TimelineFilters), so a reload, Back and a copied link show the same list.
 * - `#/sessions`: the Sessions list; `#/sessions/<platform>/<id>`: one session.
 * - `#/settings`: Memory settings on its first category; `#/settings/<category>` on that one, with an optional `?setting=<key>` to focus a field.
 * - `#/context-preview`: the saved context preview, one action from the settings.
 * - `#/logs`: Memory logs.
 *
 * Anything else reads as the timeline, so an old or hand-edited link still opens Memory.
 */
export type ViewRoute =
  /** `filters` is there when the address names any: then it says all of them. Without it, the page keeps its own. */
  | { view: 'timeline'; find: string | null; filters?: TimelineFilters }
  | { view: 'sessions' }
  | { view: 'session'; session: SessionRef }
  | { view: 'settings'; section: SettingsSection; setting?: string }
  | { view: 'context-preview' }
  | { view: 'repo-index' }
  | { view: 'logs' };

/** What narrows the timeline besides its words. Empty values mean no filter. */
export interface TimelineFilters {
  project: string;
  kinds: ReadonlySet<Category>;
  /** Calendar days, YYYY-MM-DD. */
  start: string;
  end: string;
  toolErrors: boolean;
}

/** Memory's pages, by the route that names them. */
export type MemoryView = ViewRoute['view'];

/** The two tabs under the Memory heading, in the order they show: one array, so another tab is one entry (PR #4800). */
export const MEMORY_TABS = ['timeline', 'sessions'] as const satisfies readonly MemoryView[];
export type MemoryTab = (typeof MEMORY_TABS)[number];

/** Which tab a page sits under; the settings, preview and logs pages sit under none. */
export function tabOfRoute(route: ViewRoute): MemoryTab | null {
  if (route.view === 'timeline') return 'timeline';
  if (route.view === 'sessions' || route.view === 'session') return 'sessions';
  return null;
}

const FIND_PARAMETER = 'find';
const SESSIONS_HASH = '#/sessions';
const SETTINGS_HASH = '#/settings';
const CONTEXT_PREVIEW_HASH = '#/context-preview';
const REPO_INDEX_HASH = '#/repo-index';
const LOGS_HASH = '#/logs';

/** A filter's parameters, as they are written and read; one that filters nothing has none. */
function filterParameters({ project, kinds, start, end, toolErrors }: TimelineFilters): [string, string][] {
  const parameters: [string, string][] = [
    ['project', project],
    ['type', CATEGORY_ORDER.filter(kind => kinds.has(kind)).join(',')],
    ['from', memorySearchDateBound(start, false) ? start : ''],
    ['to', memorySearchDateBound(end, true) ? end : ''],
    ['errors', toolErrors ? '1' : ''],
  ];
  return parameters.filter(([, value]) => value !== '');
}

function readFilters(hash: string): TimelineFilters | undefined {
  const query = hash.indexOf('?');
  if (query < 0) return undefined;
  const parameters = new URLSearchParams(hash.slice(query + 1));
  const kinds = parameters.get('type')?.split(',') ?? [];
  const filters: TimelineFilters = {
    project: parameters.get('project') ?? '',
    kinds: new Set(CATEGORY_ORDER.filter(kind => kinds.includes(kind))),
    start: parameters.get('from') ?? '',
    end: parameters.get('to') ?? '',
    toolErrors: parameters.get('errors') === '1',
  };
  return filterParameters(filters).length ? filters : undefined;
}

/** The timeline's address, with the words in its find box and its filters when there are any. */
export function timelineHash(find: string | null = null, filters?: TimelineFilters): string {
  const words = find?.trim();
  const parameters = [...(words ? [[FIND_PARAMETER, words]] : []), ...(filters ? filterParameters(filters) : [])];
  return parameters.length ? `#/?${parameters.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')}` : '#/';
}

export function sessionsHash(): string {
  return SESSIONS_HASH;
}

export function sessionHash(ref: SessionRef): string {
  return `${SESSIONS_HASH}/${encodeURIComponent(ref.platformSource)}/${encodeURIComponent(ref.contentSessionId)}`;
}

const OPEN_PARAMETER = 'open';

/**
 * One record's address: the search for its #id, with that record opened. `key` is its feedItemKey, as an observation,
 * a summary and a prompt can share an id. An address without a key it knows still finds the #id.
 */
export function recordHash(id: number, key: string): string {
  return `${timelineHash(`#${id}`)}&${OPEN_PARAMETER}=${encodeURIComponent(key)}`;
}

/** The record a timeline address opens (recordHash), or null. */
export function openRecordKey(hash = globalThis.location?.hash ?? ''): string | null {
  const query = hash.indexOf('?');
  if (query < 0 || parseViewRoute(hash).view !== 'timeline') return null;
  return new URLSearchParams(hash.slice(query + 1)).get(OPEN_PARAMETER);
}

/** Memory settings, on one category when it is given. */
export function settingsHash(section: SettingsSection | null = null, setting?: string): string {
  if (!section) return SETTINGS_HASH;
  const hash = `${SETTINGS_HASH}/${section}`;
  return setting ? `${hash}?setting=${encodeURIComponent(setting)}` : hash;
}

export function contextPreviewHash(): string {
  return CONTEXT_PREVIEW_HASH;
}

export function repoIndexHash(): string {
  return REPO_INDEX_HASH;
}

export function logsHash(): string {
  return LOGS_HASH;
}

/** The address of a tab's page. */
export function tabHash(tab: MemoryTab): string {
  return tab === 'sessions' ? sessionsHash() : timelineHash();
}

const LEGACY_SETTINGS_SECTIONS: Readonly<Record<string, SettingsSection>> = {
  loading: 'next-session', display: 'next-session', context: 'next-session', images: 'privacy',
  provider: 'record-and-summarize', fallbacks: 'record-and-summarize',
};

const isSettingsSection = (value: string): value is SettingsSection => (SETTINGS_SECTIONS as readonly string[]).includes(value);

/**
 * The address to show in place of `hash` when it names a settings category this version does not have (an older link,
 * a typo): the category that opened instead, so a reload or a copied link says what is shown. Null when it reads right.
 */
export function correctedSettingsHash(hash: string): string | null {
  const [address, query] = hash.split('?', 2);
  if (!address.startsWith(`${SETTINGS_HASH}/`)) return null;
  const name = address.slice(SETTINGS_HASH.length + 1);
  if (isSettingsSection(name)) return null;
  const setting = new URLSearchParams(query).get('setting') ?? undefined;
  return settingsHash(resolveSettingsSection(name), setting);
}

function resolveSettingsSection(name: string): SettingsSection {
  if (isSettingsSection(name)) return name;
  return Object.hasOwn(LEGACY_SETTINGS_SECTIONS, name) ? LEGACY_SETTINGS_SECTIONS[name] : SETTINGS_SECTIONS[0];
}

/** The words of `#/?find=<words>`, or null when there are none. */
function findWords(hash: string): string | null {
  const query = hash.indexOf('?');
  if (query < 0) return null;
  const words = new URLSearchParams(hash.slice(query + 1)).get(FIND_PARAMETER)?.trim();
  return words ? words : null;
}

export function parseViewRoute(hash: string): ViewRoute {
  if (hash === SESSIONS_HASH) return { view: 'sessions' };
  if (hash.startsWith(`${SESSIONS_HASH}/`)) {
    const parts = hash.slice(SESSIONS_HASH.length + 1).split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return { view: 'sessions' };
    try {
      return {
        view: 'session',
        session: { platformSource: decodeURIComponent(parts[0]), contentSessionId: decodeURIComponent(parts[1]) },
      };
    } catch {
      // A hand-edited hash with broken percent-encoding: fall back to the list.
      return { view: 'sessions' };
    }
  }
  if (hash === SETTINGS_HASH || hash.startsWith(`${SETTINGS_HASH}/`)) {
    const [address, query] = hash.split('?', 2);
    const asked = address.slice(SETTINGS_HASH.length + 1);
    // An unknown category (an older link, a typo) opens the first one rather than an empty page.
    const setting = new URLSearchParams(query).get('setting');
    return { view: 'settings', section: resolveSettingsSection(asked), ...(setting ? { setting } : {}) };
  }
  if (hash === CONTEXT_PREVIEW_HASH) return { view: 'context-preview' };
  if (hash === REPO_INDEX_HASH) return { view: 'repo-index' };
  if (hash === LOGS_HASH) return { view: 'logs' };
  const filters = readFilters(hash);
  return { view: 'timeline', find: findWords(hash), ...(filters && { filters }) };
}

/** The hash of a route, so a route read from an address writes back to the same address. */
export function routeHash(route: ViewRoute): string {
  switch (route.view) {
    case 'timeline': return timelineHash(route.find, route.filters);
    case 'sessions': return sessionsHash();
    case 'session': return sessionHash(route.session);
    case 'settings': return settingsHash(route.section, route.setting);
    case 'context-preview': return contextPreviewHash();
    case 'repo-index': return repoIndexHash();
    case 'logs': return logsHash();
  }
}
