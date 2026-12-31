import { DATE_ONLY_PATTERN, localDateBound } from '../../../shared/local-date-bound.js';
import { substringTerms, UNSEGMENTED_SCRIPT } from '../../../shared/search-terms.js';
import { viewerRecordIdText } from '../../../shared/viewer-record-id.js';
import { MEMORY_SEARCH_MATCHES, MEMORY_SEARCH_TOOL_ERROR_PARAM, type MemorySearchMatch } from '../../memory-search-contract';
import { isMeaningSearchCoverage } from '../../meaning-search-state';
import { MAX_LISTING_OFFSET } from '../../listing-offset-limit';
import type { FeedItem, Observation, Summary, UserPrompt } from '../types';
import type { Category } from './category';
import { epochMs } from './formatters';
import { parseStoredStringList } from './stored-string-list';

export const MEMORY_SEARCH_MATCH_WORDS = {
  keyword: 'Keyword match',
  meaning: 'Meaning match',
} as const satisfies Record<MemorySearchMatch, string>;

export interface MemorySearchDates {
  start: string;
  end: string;
}

/** What one opened record can lead to: every memory of a file or a concept. Each kind's search parameter. */
const MEMORY_SUBJECT_PARAMS = { file: 'filePath', concept: 'concept' } as const;
export type MemorySubjectKind = keyof typeof MEMORY_SUBJECT_PARAMS;

export interface MemorySubject {
  kind: MemorySubjectKind;
  value: string;
  /** What the record calls it: a file's short path. */
  label: string;
}

export type MemorySearchRow = FeedItem & { matchedBy?: MemorySearchMatch };
type SearchRows<Row> = (Row & { matchedBy?: unknown })[];

interface SearchResponse {
  observations: SearchRows<Observation>;
  sessions: SearchRows<Summary>;
  prompts: SearchRows<UserPrompt>;
  meaningSearch?: unknown;
}

/** How a search with words is ordered. Without words there is nothing to rank by: newest first is the only order. */
export const MEMORY_SEARCH_ORDERS = ['best', 'newest'] as const;
export type MemorySearchOrder = (typeof MEMORY_SEARCH_ORDERS)[number];

export const MEMORY_SEARCH_PAGE_SIZE = 20;

// Date inputs describe the reader's calendar day. Pass full timestamps so the worker uses the same boundaries.
export const LAST_MEMORY_SEARCH_DATE = '9999-12-31';

export function memorySearchDateBound(value: string, end: boolean): string | undefined {
  if (!DATE_ONLY_PATTERN.test(value) || value.startsWith('0000')) return;
  const date = localDateBound(value, end ? 'end' : 'start');
  if (!Number.isFinite(date.getTime())) return;
  return date.toISOString();
}

export function memorySearchUrl(
  query: string,
  project: string,
  kinds: ReadonlySet<Category>,
  dates: MemorySearchDates,
  hasToolError = false,
  subject: MemorySubject | null = null,
): string | null {
  const start = memorySearchDateBound(dates.start, false);
  const end = memorySearchDateBound(dates.end, true);
  if (!query && !start && !end && !hasToolError && !subject) return null;
  const params = new URLSearchParams({ query, format: 'json', viewer: 'true' });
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
  if (start) params.set('dateStart', start);
  if (end) params.set('dateEnd', end);
  if (hasToolError) params.set(MEMORY_SEARCH_TOOL_ERROR_PARAM, 'true');
  if (subject) params.set(MEMORY_SUBJECT_PARAMS[subject.kind], subject.value);
  return `/api/search?${params}`;
}

/** A search's address (memorySearchUrl) with its results in this order. */
export function inSearchOrder(url: string, order: MemorySearchOrder): string {
  // The nearest records by meaning have no end, so by date they would bury the records that hold the words.
  return order === 'newest' && !isNewestFirst(url) ? `${url}&orderBy=date_desc&viewer_keyword_only=true` : url;
}

/** Whether a search's address asks for its rows by date: always without words. */
export function isNewestFirst(url: string): boolean {
  const params = new URLSearchParams(url.slice(url.indexOf('?')));
  return !params.get('query') || params.get('orderBy') === 'date_desc';
}

export const byNewest = (a: FeedItem, b: FeedItem): number => epochMs(b.created_at_epoch) - epochMs(a.created_at_epoch);

/**
 * The loaded rows of a date-ordered search that no later page can put a row above. Each kind pages on its own, so the
 * last loaded observation can be from today while the last prompt is from last month: until older observations are
 * loaded, the prompts below that point wait, and "Load more" only ever adds rows at the end.
 */
export function settledRows(rows: MemorySearchRow[], settledTo: number | null): MemorySearchRow[] {
  return settledTo === null ? rows : rows.filter(row => epochMs(row.created_at_epoch) >= settledTo);
}

export async function fetchMemorySearchPage(url: string, offset: number, limit: number, signal: AbortSignal) {
  const response = await fetch(`${url}&offset=${offset}&limit=${limit + 1}`, { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`Memory search failed (${response.status})`);
  const { observations, sessions, prompts, meaningSearch }: SearchResponse = await response.json();
  if (![observations, sessions, prompts].every(Array.isArray)) throw new Error('Invalid memory search response');

  const tagRows = <Row, Kind extends FeedItem['itemType']>(rows: SearchRows<Row>, itemType: Kind) =>
    rows.slice(0, limit).map(row => ({
      ...row, itemType,
      matchedBy: MEMORY_SEARCH_MATCHES.find(match => match === row.matchedBy),
    }));
  const byKind: MemorySearchRow[][] = [tagRows(observations, 'observation'), tagRows(sessions, 'summary'), tagRows(prompts, 'prompt')];
  const newestFirst = isNewestFirst(url);
  // Preserve the worker's ranking within each kind. Its offset applies independently to each kind.
  const rows = newestFirst ? byKind.flat().sort(byNewest) : Array.from({ length: Math.max(...byKind.map(kind => kind.length)) }, (_, i) =>
    byKind.flatMap(kind => kind[i] ? [kind[i]] : [])).flat();
  const hasMore = [observations, sessions, prompts].some(kind => kind.length > limit);
  const nextOffset = offset + limit;
  // The kinds with older rows still to load, by the oldest row each has shown (settledRows).
  const unfinished = [observations, sessions, prompts].flatMap(kind => kind.length > limit ? [epochMs(kind[limit - 1].created_at_epoch)] : []);
  const offsetCapReached = hasMore && nextOffset >= MAX_LISTING_OFFSET;
  return {
    rows,
    nextOffset: hasMore && !offsetCapReached ? nextOffset : null,
    offsetCapReached,
    settledTo: newestFirst && unfinished.length ? Math.max(...unfinished) : null,
    // Newest first asks for the words alone, so there is no missing search by meaning to report.
    meaningSearch: !newestFirst && isMeaningSearchCoverage(meaningSearch) ? meaningSearch : undefined,
  };
}

function queryTerms(query: string, includeRuns = false): string[] {
  // Match both Unicode spellings in the original text so excerpt offsets and highlighted slices stay intact.
  const terms = query.trim().split(/\s+/u).filter(Boolean);
  // The worker can match 部署+配置 or SQLite索引 across separate words.
  if (includeRuns && UNSEGMENTED_SCRIPT.test(query)) terms.push(...substringTerms(query));
  const spellings = terms.flatMap(term => {
    // Fold dotted I before ranking terms so its combining dot doesn't affect length or path match counts.
    const word = term.replace(/[iI]\u0307?|İ/gu, 'i');
    return [word, word.normalize('NFC'), word.normalize('NFD')];
  });
  return [...new Set(spellings)].sort((a, b) => b.length - a.length);
}

function termPattern(term: string): string {
  // Match the original spelling, including any combining dot, without shifting offsets in the stored text.
  const literal = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return literal.replace(/[iI]/g, '(?:i\u0307?|İ)');
}

function matchPattern(query: string, includeRuns = false): RegExp | undefined {
  const id = viewerRecordIdText(query);
  if (id !== undefined) return new RegExp(`#${id}(?![0-9])`, 'gu');
  const patterns = queryTerms(query, includeRuns).map(termPattern);
  return patterns.length ? new RegExp(patterns.join('|'), 'giu') : undefined;
}

/** Use the Files section's forward-slash spelling when it matches more query terms than the stored Windows path. */
function excerptFiles(raw: string | null, query: string): string[] {
  const paths = parseStoredStringList(raw);
  if (viewerRecordIdText(query) !== undefined || !paths.some(path => path.includes('\\'))) return paths;
  const termPatterns = queryTerms(query).map(term => new RegExp(termPattern(term), 'iu'));
  if (!termPatterns.length) return paths;
  const matchCount = (text: string) => termPatterns.filter(term => term.test(text)).length;
  return paths.map(path => {
    if (!path.includes('\\')) return path;
    const forward = path.replaceAll('\\', '/');
    return matchCount(forward) > matchCount(path) ? forward : path;
  });
}

export function highlightMatches(text: string, query: string): { text: string; match: boolean }[] {
  const parts = [];
  let cursor = 0;
  const pattern = matchPattern(query, true);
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
      ...excerptFiles(item.files_read, query), ...excerptFiles(item.files_modified, query)]
    : item.itemType === 'summary'
      ? [item.learned, item.completed, item.investigated, item.next_steps, item.notes]
      : [item.prompt_text];
  const texts = sources.flatMap(text => typeof text === 'string' && text.trim() ? [text.trim().replace(/\s+/gu, ' ')] : []);
  const firstMatch = (pattern?: RegExp) => {
    if (!pattern) return;
    for (const candidate of texts) {
      const match = pattern.exec(candidate);
      if (match) return match;
    }
  };
  // A complete path in a later field outranks a single run in an earlier one.
  const matched = firstMatch(matchPattern(query))
    ?? (UNSEGMENTED_SCRIPT.test(query) ? firstMatch(matchPattern(query, true)) : undefined);
  const text = matched?.input ?? texts[0] ?? '';
  const excerptLength = 190;
  // A code point takes at most two UTF-16 units. Keep one spare on each side
  // for ellipses and the id check, even if the whole window is emoji.
  const index = matched?.index ?? 0;
  const reach = 2 * (excerptLength + 1);
  const from = Math.max(0, index - reach);
  const chars = Array.from(text.slice(from, index + reach));
  const matchAt = Array.from(text.slice(from, index)).length;
  // Give up leading context before clipping a long match such as a file path.
  const matchLength = Array.from(matched?.[0].slice(0, reach) ?? '').length;
  const context = Math.min(55, Math.max(0, excerptLength - matchLength));
  const start = Math.min(Math.max(0, matchAt - context), Math.max(0, chars.length - excerptLength));
  const end = start + excerptLength;
  let excerpt = chars.slice(start, end).join('');
  // Highlight runs on the clipped text. Don't turn a longer id into the requested one at the cut.
  const id = viewerRecordIdText(query);
  if (id && excerpt.endsWith(`#${id}`) && /[0-9]/.test(chars[end] ?? '')) {
    excerpt = excerpt.slice(0, -id.length - 1);
  }
  return `${start ? '…' : ''}${excerpt.trim()}${end < chars.length ? '…' : ''}`;
}
