import { interpolate } from '../../i18n';
import { API_ENDPOINTS } from '../constants/api';
import { kindWords, observationBody, recordTitle, SUMMARY_SECTIONS } from '../components/RecordRow';
import { PAGINATION_REQUEST_TIMEOUT_MS, offsetCapOf } from '../hooks/usePagination';
import type { FeedItem, Observation, Summary, UserPrompt } from '../types';
import { buildFeedItems } from './data';
import { formatDate, formatDayLabel, formatShortTime, localDayKey } from './formatters';
import { shortSessionId, type SessionRef } from './sessions';
import { parseStoredStringList } from './stored-string-list';

type Translate = (english: string) => string;

const PAGE_SIZE = 100;

async function allRows<Row extends { id: number }>(endpoint: string, session: SessionRef, signal: AbortSignal): Promise<Row[]> {
  const rows = new Map<number, Row>();
  // Worker feeds start with an empty cursor and seek past the last row even
  // when an earlier row disappears. Server viewer feeds only support offsets.
  let cursor: string | undefined = '';
  for (let offset = 0; ;) {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE),
      contentSessionId: session.contentSessionId, platformSource: session.platformSource });
    if (cursor === undefined) params.set('offset', String(offset));
    else params.set('cursor', cursor);
    const response = await fetch(`${endpoint}?${params}`, {
      cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(PAGINATION_REQUEST_TIMEOUT_MS)]),
    });
    if (!response.ok) throw new Error(`${endpoint} answered HTTP ${response.status}`);
    const page = await response.json() as { items: Row[]; hasMore: boolean; nextCursor?: string | null; offsetCapReached?: unknown; maxOffset?: unknown };
    if (!Array.isArray(page.items)) throw new Error(`${endpoint} sent an invalid page`);
    // A row saved meanwhile moves the pages by one and repeats a row: keep each once.
    for (const row of page.items) rows.set(row.id, row);
    // Never save a part of a session as if it were all of it.
    const cap = offsetCapOf(page);
    if (cap !== null) throw new Error(`${endpoint} stops at row ${cap}`);
    if (!page.hasMore || page.items.length === 0) return [...rows.values()];
    cursor = page.nextCursor ?? undefined;
    offset += page.items.length;
  }
}

/** Every record of a session, oldest first, however many of them the page has loaded. */
export async function fetchSessionRecords(session: SessionRef, signal: AbortSignal): Promise<FeedItem[]> {
  const [observations, summaries, prompts] = await Promise.all([
    allRows<Observation>(API_ENDPOINTS.OBSERVATIONS, session, signal),
    allRows<Summary>(API_ENDPOINTS.SUMMARIES, session, signal),
    allRows<UserPrompt>(API_ENDPOINTS.PROMPTS, session, signal),
  ]);
  return buildFeedItems(observations, summaries, prompts).reverse();
}

const oneLine = (text: string) => text.replace(/\s+/gu, ' ').trim();
const list = (items: string[]) => items.map(item => `- ${oneLine(item)}`).join('\n');
const section = (label: string, body: string) => `**${label}**\n\n${body}`;

/** A path as code: `__init__.py` must not turn bold. A path that holds a backtick needs a longer fence. */
function code(text: string): string {
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/gu) ?? []).map(run => run.length)) + 1);
  return fence.length > 1 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function recordBody(item: FeedItem, t: Translate): (string | null | undefined | false)[] {
  if (item.itemType === 'prompt') return [item.prompt_text.trim().split(/\r?\n/u).map(line => `> ${line}`.trimEnd()).join('\n')];
  if (item.itemType === 'summary') {
    return SUMMARY_SECTIONS.map(({ key, label }) => item[key]?.trim() && section(t(label), item[key].trim()));
  }
  const facts = parseStoredStringList(item.facts);
  const concepts = parseStoredStringList(item.concepts);
  const read = parseStoredStringList(item.files_read);
  const modified = parseStoredStringList(item.files_modified);
  return [
    item.subtitle && `_${oneLine(item.subtitle)}_`,
    observationBody(item),
    facts.length > 0 && section(t('Facts'), list(facts)),
    concepts.length > 0 && section(t('Concepts'), concepts.join(', ')),
    (read.length > 0 || modified.length > 0) && section(t('Files'), [
      ...read.map(path => `- ${t('read:')} ${code(path)}`),
      ...modified.map(path => `- ${t('modified:')} ${code(path)}`),
    ].join('\n')),
  ];
}

/** The session as a document: its name, where it ran, then each day's records with everything an opened row shows. */
export function sessionMarkdown({ title, project, session, records }: {
  title: string; project: string | null; session: SessionRef; records: FeedItem[];
}, t: Translate): string {
  const about = [
    project && `- ${t('Project')}: ${project}`,
    `- ${interpolate(t('Session {id}'), { id: code(session.contentSessionId) })} (${session.platformSource})`,
    records.length > 0 && `- ${interpolate(t('{start} to {end}'), {
      start: formatDate(records[0].created_at_epoch), end: formatDate(records[records.length - 1].created_at_epoch),
    })}`,
  ].filter(Boolean).join('\n');
  const parts: (string | null | undefined | false)[] = [`# ${oneLine(title)}`, about];
  let day = '';
  for (const item of records) {
    const itemDay = localDayKey(item.created_at_epoch);
    // An old enough "now" writes every day as its date: "Today" would be wrong by tomorrow.
    if (itemDay !== day) parts.push(`## ${formatDayLabel(item.created_at_epoch, 0)}`);
    day = itemDay;
    const heading = [formatShortTime(item.created_at_epoch), kindWords(item, t), item.itemType !== 'prompt' && oneLine(recordTitle(item, t))];
    parts.push(`### ${heading.filter(Boolean).join(' · ')}`, ...recordBody(item, t));
  }
  return `${parts.filter(Boolean).join('\n\n')}\n`;
}

/** "fix-the-login-bug-1a2b3c4d.md": the session's name in any language, and its short id. */
export function sessionFileName(title: string, session: SessionRef): string {
  const slug = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/gu, '');
  const name = slug(Array.from(title).slice(0, 60).join(''));
  const id = slug(shortSessionId(session.contentSessionId));
  return `${[...new Set([name, id])].filter(Boolean).join('-') || 'session'}.md`;
}
