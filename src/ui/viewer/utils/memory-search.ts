import { MEMORY_SEARCH_MATCHES, type MemorySearchMatch } from '../../memory-search-contract';
import { isMeaningSearchState, type MeaningSearchProgress } from '../../meaning-search-state';
import type { FeedItem, Observation, Summary, UserPrompt } from '../types';
import type { Category } from './category';
import { parseStoredStringList } from './stored-string-list';

export const MEMORY_SEARCH_MATCH_WORDS = {
  keyword: 'Keyword match',
  meaning: 'Meaning match',
} as const satisfies Record<MemorySearchMatch, string>;

export interface MemorySearchDates {
  start: string;
  end: string;
}

export type MemorySearchRow = FeedItem & { matchedBy?: MemorySearchMatch };
type SearchRows<Row> = (Row & { matchedBy?: unknown })[];

interface SearchResponse {
  observations: SearchRows<Observation>;
  sessions: SearchRows<Summary>;
  prompts: SearchRows<UserPrompt>;
  meaningSearch?: unknown;
}

const PAGE_SIZE = 20;

// Date inputs describe the reader's calendar day. Pass full timestamps so the worker uses the same boundaries.
function dateBound(value: string, end: boolean): string {
  return new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}`).toISOString();
}

export function memorySearchUrl(query: string, project: string, kinds: ReadonlySet<Category>, dates: MemorySearchDates): string {
  const params = new URLSearchParams({ query, format: 'json', viewer: 'true', limit: String(PAGE_SIZE + 1) });
  if (project) params.set('project', project);
  if (kinds.size) {
    const observationTypes = [...kinds].filter(kind => kind !== 'prompt' && kind !== 'summary' && kind !== 'other');
    const categories = [
      ...(observationTypes.length || kinds.has('other') ? ['observations'] : []),
      ...(kinds.has('summary') ? ['sessions'] : []),
      ...(kinds.has('prompt') ? ['prompts'] : []),
    ];
    params.set('type', categories.join(','));
    if (observationTypes.length) params.set('obs_type', observationTypes.sort().join(','));
    if (kinds.has('other')) params.set('obs_other', 'true');
  }
  if (dates.start) params.set('dateStart', dateBound(dates.start, false));
  if (dates.end) params.set('dateEnd', dateBound(dates.end, true));
  return `/api/search?${params}`;
}

function parseMeaningSearch(value: unknown): MeaningSearchProgress | undefined {
  if (!value || typeof value !== 'object' || !('state' in value) || !isMeaningSearchState(value.state)) return;
  if (!('indexed' in value) || typeof value.indexed !== 'number' || !Number.isSafeInteger(value.indexed) || value.indexed < 0) return;
  if (!('total' in value) || typeof value.total !== 'number' || !Number.isSafeInteger(value.total) || value.total < 0) return;
  return { state: value.state, indexed: value.indexed, total: value.total };
}

export async function fetchMemorySearchPage(url: string, offset: number, signal: AbortSignal) {
  const response = await fetch(`${url}&offset=${offset}`, { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`Memory search failed (${response.status})`);
  const { observations, sessions, prompts, meaningSearch }: SearchResponse = await response.json();
  if (![observations, sessions, prompts].every(Array.isArray)) throw new Error('Invalid memory search response');

  const tagRows = <Row, Kind extends FeedItem['itemType']>(rows: SearchRows<Row>, itemType: Kind) =>
    rows.slice(0, PAGE_SIZE).map(row => ({
      ...row, itemType,
      matchedBy: MEMORY_SEARCH_MATCHES.find(match => match === row.matchedBy),
    }));
  const byKind: MemorySearchRow[][] = [tagRows(observations, 'observation'), tagRows(sessions, 'summary'), tagRows(prompts, 'prompt')];
  // Preserve the worker's ranking within each kind. Its offset applies independently to each kind.
  const rows = Array.from({ length: PAGE_SIZE }, (_, i) => byKind.flatMap(kind => kind[i] ? [kind[i]] : [])).flat();
  return {
    rows,
    nextOffset: [observations, sessions, prompts].some(kind => kind.length > PAGE_SIZE) ? offset + PAGE_SIZE : null,
    meaningSearch: parseMeaningSearch(meaningSearch),
  };
}

function matchPattern(query: string): RegExp | undefined {
  const terms = [...new Set(query.trim().split(/\s+/u).filter(Boolean))].sort((a, b) => b.length - a.length);
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return escaped.length ? new RegExp(escaped.join('|'), 'giu') : undefined;
}

export function highlightMatches(text: string, query: string): { text: string; match: boolean }[] {
  const parts = [];
  let cursor = 0;
  const pattern = matchPattern(query);
  if (!pattern) return [{ text, match: false }];
  for (const match of text.matchAll(pattern)) {
    if (cursor < match.index) parts.push({ text: text.slice(cursor, match.index), match: false });
    parts.push({ text: match[0], match: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
  return parts;
}

export function searchExcerpt(item: FeedItem, query: string): string {
  const sources = item.itemType === 'observation'
    ? [item.subtitle, item.narrative, item.text, ...parseStoredStringList(item.facts), ...parseStoredStringList(item.concepts),
      ...parseStoredStringList(item.files_read), ...parseStoredStringList(item.files_modified)]
    : item.itemType === 'summary'
      ? [item.learned, item.completed, item.investigated, item.next_steps, item.notes]
      : [item.prompt_text];
  const texts = sources.flatMap(text => typeof text === 'string' && text.trim() ? [text.trim().replace(/\s+/gu, ' ')] : []);
  const pattern = matchPattern(query);
  const matched = pattern ? texts.map(text => ({ text, start: text.search(pattern) })).find(candidate => candidate.start >= 0) : undefined;
  const text = matched?.text ?? texts[0] ?? '';
  const excerptLength = 190;
  // Slice by code point so a clip never leaves half an emoji at either end.
  const chars = Array.from(text);
  const matchAt = matched ? Array.from(text.slice(0, matched.start)).length : 0;
  const start = Math.min(Math.max(0, matchAt - 55), Math.max(0, chars.length - excerptLength));
  const end = start + excerptLength;
  return `${start ? '…' : ''}${chars.slice(start, end).join('').trim()}${end < chars.length ? '…' : ''}`;
}
