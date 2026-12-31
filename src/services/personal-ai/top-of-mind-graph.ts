// SPDX-License-Identifier: Apache-2.0
/**
 * me.md and Claude-Mem's top of mind. One way, me.md becomes a how-to graph
 * for `importTopOfMindGraph`. The other way, the scores top of mind keeps put
 * me.md in order. Top of mind does the counting; nothing here counts.
 *
 * Pure text in, text or data out. The limits below are top of mind's own,
 * kept here so the command can load this without the worker's database code;
 * tests/personal-ai/top-of-mind-graph.test.ts holds them equal.
 */
import { MARK, PEOPLE, UNMARK, parts, readChoices, readMe, slug, type Me, type MeEntry, type Menu } from '../../../plugin/ui/personal-ai/core.mjs';
import { isTopOfMindDate } from '../top-of-mind/dates.js';
import type { TopOfMindGraph, TopOfMindGraphNode } from '../top-of-mind/import-graph.js';

export const PERSONAL_AI_GRAPH = 'personal-ai';
/** An entry's node is this and its id, so its count follows it through any rewording or move. */
export const ENTRY_NODE_PREFIX = 'me/';
export const MAX_TITLE_CHARS = 120;
export const MAX_TEXT_CHARS = 2_000;
export const MAX_NARRATIVE_CHARS = 8_000;
const MAX_KEY_CHARS = 120;
/** How many names the top of mind block in me.md holds. */
export const TOP_COUNT = 7;

/** The owner's answers. Entries in a part answered never stay out of top of mind. */
export interface OwnerAnswers { choices: string; menu: Menu }

const quotes = (text: string): string => text.toLowerCase().replace(/[’‘]/g, "'");
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** More words that give a private part away. menu.json's own words are what people answer with; these are what an entry says. */
const GIVEAWAYS: Record<string, string> = {
  Health: 'medication medications medicine pills pill prescription diagnosis diagnosed surgery hospital clinic diabetes cancer asthma allergy allergies symptoms',
  'Mind and mood': 'therapist depression depressed anxiety anxious psychiatrist burnout',
  'Addiction and recovery': 'sober sobriety rehab addicted relapse',
  Love: 'girlfriend boyfriend wife husband ex-wife ex-husband divorce breakup crush',
  Identity: 'gay lesbian bisexual trans queer nonbinary',
  Faith: 'church mosque synagogue temple prayer god religious',
  Politics: 'voted vote election democrat republican',
  Money: 'debt loan loans mortgage credit bank income wage wages savings rent bankruptcy tax',
  'Legal matters': 'lawsuit lawyer court arrest arrested sued police',
  Conflict: 'fight argument feud estranged',
  Loss: 'died funeral widow widowed miscarriage',
  Children: 'daughter daughters son sons child kid baby toddler',
  Family: 'mother father mom dad sister brother aunt uncle cousin grandma grandpa grandmother grandfather wife husband daughter son',
};
/** In a sentence these mostly mean something else, like "I love it" or "never mind". In a heading or a name they count. */
const LOOSE = new Set(['love', 'mind', 'mood', 'pay', 'law', 'loss', 'identity', 'work', 'drink', 'drinks', 'drinking', 'art', 'tools', 'habits', 'style', 'places', 'job', 'conflict', 'location']);

/**
 * Does this belong to a part answered never, going by its words? Leaving out
 * one entry too many costs little, so what an entry says counts as well.
 */
function lockedBy(answers?: OwnerAnswers): (words: string, inside?: boolean) => boolean {
  if (!answers) return () => false;
  const { menu } = answers, given = readChoices(answers.choices, menu).parts;
  const never = new Map<string, boolean>();
  for (const part of parts(menu)) for (const word of [part.name, ...part.words, ...(GIVEAWAYS[part.name]?.split(' ') ?? [])].map(quotes)) {
    never.set(word, never.get(word) || given[part.name] === 'never');
  }
  if (![...never.values()].some(Boolean)) return () => false;
  const known = [...never].sort(([a], [b]) => b.length - a.length) // longest first, so "mental health" isn't read as "health"
    .map(([word, locks]) => ({ loose: LOOSE.has(word), locks, at: new RegExp(`(?<![\\p{L}\\p{N}])${escaped(word)}(?![\\p{L}\\p{N}])`, 'gu') }));
  return (words, inside = false) => {
    let left = quotes(words), locked = false;
    for (const { loose, locks, at } of known) if (!(inside && loose)) left = left.replace(at, () => { locked ||= locks; return '|'; });
    return locked;
  };
}

/** One line without links or our own ids: a mail link stays in me.md. */
const words = (line: string): string => line
  .replace(/<!--.*?-->/g, '')
  .replace(/[,;]?\s*\[(?:(?:the|open the) )?e?-?mail\]\([^)]*\)/gi, '')
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/<?\b(?:https?:\/\/|mailto:|message:|googlegmail:)[^\s>)]+>?/gi, '')
  .replace(/\s+/g, ' ').trim();

/** Everything an entry says, its dated lines too. */
const insideOf = (entry: MeEntry): string => [entry.now, ...entry.lines].map(words).join('\n');
const story = (entry: MeEntry): string | null => entry.lines
  .filter(line => !line.includes(MARK) && !line.includes(UNMARK))
  .map(line => words(line.trim().replace(/^[-*] /, '')))
  .filter(Boolean).join('\n').slice(0, MAX_NARRATIVE_CHARS).trim() || null;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** A date as it's written: `2006-04-09`, `April 9, 2006`, `April 9`, `April 2006`, `April` or `2006`. */
const WRITTEN_DATE = new RegExp(`\\b(?:(\\d{4}-\\d\\d(?:-\\d\\d)?)|(${MONTHS.join('|')})(?: (\\d{1,2})(?:st|nd|rd|th)?\\b)?(?:,? ((?:19|20)\\d\\d))?|((?:19|20)\\d\\d))\\b`, 'g');
const YEARS = /\b((?:19|20)\d\d) ?(?:to|-|–) ?(?:((?:19|20)\d\d)|now|today)\b/g;
const two = (n: number): string => String(n).padStart(2, '0');

/**
 * When an entry came up, as top of mind takes it: `2006-04-09`, `2006-04` or
 * `2006`. A dated line says it before its colon ("April 9, 2006:", "August 3 and
 * May 4, 2026:", "2011:"). People are known by their years, so "2005 to 2012"
 * or "2005 to now" on a person's first line is one a year. A line that only
 * says the entry was marked important is the pin, not a use.
 */
function datesOf(entry: MeEntry): string[] {
  const dates = new Set<string>();
  for (const line of entry.lines) {
    if (line.includes(MARK) || line.includes(UNMARK)) continue;
    const head = /^\s*[-*] ([^:]*):/.exec(line)?.[1] ?? '', found = [...head.matchAll(WRITTEN_DATE)];
    found.forEach(([, iso, month, day, itsYear, bareYear], i) => {
      if (iso) dates.add(iso);
      else if (month) {
        // "August 3 and May 4, 2026": a date without a year has the next one's.
        const year = itsYear ?? found.slice(i + 1).map(next => next[4] ?? next[5]).find(Boolean);
        if (year) dates.add(`${year}-${two(MONTHS.indexOf(month) + 1)}${day ? `-${two(Number(day))}` : ''}`);
      // A year alone is a date when the line starts with it or with other dates, not in the middle of a sentence.
      } else if (/^(?:(?:and|to|or|early|late|spring|summer|fall|autumn|winter|christmas)\b|[\s,&-])*$/i.test(head.slice(0, found[i].index).replace(WRITTEN_DATE, ''))) dates.add(bareYear);
    });
  }
  if (entry.section === PEOPLE) {
    for (const [, from, to] of entry.now.matchAll(YEARS)) {
      for (let year = Number(from); year <= (to ? Number(to) : new Date().getFullYear()); year++) dates.add(String(year));
    }
  }
  return [...dates].filter(isTopOfMindDate).sort();
}

/** What me.md says of an entry's pin: on, taken off, or (null) nothing, which leaves one set in top of mind itself. */
const pinOf = (entry: MeEntry): boolean | null => entry.important || (entry.lines.some(line => line.includes(UNMARK)) ? false : null);

const importantFirst = (a: MeEntry, b: MeEntry): number => Number(b.important) - Number(a.important);
const isNodeKey = (key: string): boolean => key.length <= MAX_KEY_CHARS && /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/.test(key);

/**
 * The graph `importTopOfMindGraph` takes: one job per section, every entry of
 * it under it, important entries first and kept up, each with the dates it came
 * up. `leftOut` has the ids that aren't in
 * it: a part answered never, or an id that is there twice. No count leaves an
 * entry out.
 */
export function buildTopOfMindGraph(meText: string, answers?: OwnerAnswers): { graph: TopOfMindGraph; leftOut: string[] } {
  const locked = lockedBy(answers), me = readMe(meText), leftOut: string[] = [];
  const ids = new Set(me.sections.flatMap(section => section.entries.map(entry => entry.id)));

  // Two headings with the same words are one job. A job never takes an entry's key.
  const jobs = new Map<string, { key: string; title: string; entries: MeEntry[] }>();
  const taken = new Set<string>(), fits: Array<{ entry: MeEntry; title: string }> = [];
  for (const section of me.sections) {
    const title = words(section.title);
    if (!jobs.has(title)) {
      const base = slug(title);
      let key = base;
      for (let n = 2; ids.has(key) || taken.has(key); n++) key = `${base}-${n}`;
      taken.add(key);
      jobs.set(title, { key: ENTRY_NODE_PREFIX + key, title, entries: [] });
    }
    const closed = locked(title);
    for (const entry of section.entries) {
      if (closed || locked(entry.name) || locked(insideOf(entry), true) || !isNodeKey(ENTRY_NODE_PREFIX + entry.id)) leftOut.push(entry.id);
      else fits.push({ entry, title });
    }
  }

  // Important entries first, then the order of the file.
  const placed = new Set<string>();
  for (const { entry, title } of fits.sort((a, b) => importantFirst(a.entry, b.entry))) {
    if (placed.has(entry.id)) { leftOut.push(entry.id); continue; }
    placed.add(entry.id);
    jobs.get(title)!.entries.push(entry);
  }

  const nodes: TopOfMindGraphNode[] = [];
  for (const job of jobs.values()) {
    if (job.entries.length === 0) continue;
    // It's read after "How to".
    nodes.push({ key: job.key, title: `go by my notes: ${job.title.slice(0, MAX_TITLE_CHARS - 30)}`, parent: null });
    for (const entry of job.entries) {
      const name = words(entry.name).slice(0, MAX_TITLE_CHARS) || entry.id;
      nodes.push({ key: ENTRY_NODE_PREFIX + entry.id, title: name, parent: job.key, text: words(entry.now).slice(0, MAX_TEXT_CHARS).trim() || name, narrative: story(entry), pinned: pinOf(entry), dates: datesOf(entry) });
    }
  }
  return { graph: { graph: PERSONAL_AI_GRAPH, version: 1, nodes, rules: [] }, leftOut };
}

/* ---------- top of mind's order, back into me.md ---------- */

const TOP_START = '<!-- top of mind: start', TOP_END = '<!-- top of mind: end';
const isTopMark = (row: string): boolean => row.startsWith(TOP_START) || row.startsWith(TOP_END);
const isWall = (row: string): boolean => isTopMark(row) || /^#{1,6}\s/.test(row);
const isTopEntry = (row: string): boolean => /^- \*\*.+?\*\*/.test(row);

/**
 * me.md with each section's entries highest first and the top of mind block
 * rebuilt from the top seven. Important entries go before the rest, and equal
 * ones keep their order. An entry moves with everything under it; all other
 * text stays where it is, byte for byte.
 */
export function orderMe(meText: string, scores: ReadonlyMap<string, number> | Record<string, number>, answers?: OwnerAnswers): string {
  const score = scores instanceof Map
    ? (entry: MeEntry): number => scores.get(entry.id) ?? -Infinity
    : (entry: MeEntry): number => Object.hasOwn(scores, entry.id) ? (scores as Record<string, number>)[entry.id] : -Infinity;
  const highestFirst = (a: MeEntry, b: MeEntry): number => {
    const byFlag = importantFirst(a, b), x = score(a), y = score(b);
    return byFlag || (x === y ? 0 : y > x ? 1 : -1);
  };
  const me = readMe(meText);
  // Windows line ends: the last row has none, so lend it one while rows move.
  const crlf = /\r\n/.test(meText), lend = crlf && !/[\r\n]$/.test(meText);
  const rows = (lend ? `${meText}\r` : meText).split('\n'), next = [...rows];
  const out: Array<{ from: number; to: number; rows: string[] }> = [];

  for (const section of me.sections) {
    // A smaller heading or the top of mind block between two entries stays put, so entries only trade places on their side of it.
    const runs: Array<Array<{ entry: MeEntry; from: number; to: number }>> = [[]];
    let from = section.at + 1;
    for (const entry of section.entries) {
      if (rows.slice(from, entry.at).some(isWall)) runs.push([]);
      from = entry.end + 1;
      let to = entry.at + 1;
      while (to <= entry.end && !isWall(rows[to])) to++;
      const stopped = to <= entry.end;
      // Lines of its own on the far side would be read as another entry's if it moved, so it stays.
      const pinned = stopped && rows.slice(to, entry.end + 1).some(row => row.trim() && !isWall(row) && !isTopEntry(row));
      while (!rows[to - 1].trim()) to--;
      if (!pinned) runs.at(-1)!.push({ entry, from: entry.at, to });
      if (stopped) runs.push([]);
    }
    for (const places of runs) {
      const sorted = [...places].sort((a, b) => highestFirst(a.entry, b.entry));
      places.forEach((place, i) => out.push({ from: place.from, to: place.to, rows: rows.slice(sorted[i].from, sorted[i].to) }));
    }
  }
  for (const place of out.sort((a, b) => b.from - a.from)) next.splice(place.from, place.to - place.from, ...place.rows);
  rebuildTop(next, me, highestFirst, lockedBy(answers), crlf ? '\r' : '');
  const text = next.join('\n');
  return lend ? text.replace(/\r$/, '') : text;
}

function rebuildTop(rows: string[], me: Me, highestFirst: (a: MeEntry, b: MeEntry) => number, locked: (words: string, inside?: boolean) => boolean, cr: string): void {
  const before = new Map(me.top.map((name, i) => [name, i]));
  const place = (entry: MeEntry): number => before.get(entry.name) ?? me.top.length;
  const top = me.sections.filter(section => !locked(section.title)).flatMap(section => section.entries)
    .filter(entry => !locked(entry.name) && !locked(insideOf(entry), true))
    .sort((a, b) => highestFirst(a, b) || place(a) - place(b))
    .slice(0, TOP_COUNT)
    .map(entry => `- **${entry.name}:** ${entry.now}${cr}`);

  const start = rows.findIndex(row => row.startsWith(TOP_START));
  const end = rows.findIndex((row, i) => i > start && row.startsWith(TOP_END));
  if (start >= 0 && end > start) {
    // Its heading and its line of introduction are the owner's; only the entries are rebuilt.
    const inside = rows.slice(start + 1, end), at = inside.findIndex(isTopEntry);
    if (at >= 0) rows.splice(start + 1 + at, inside.length - [...inside].reverse().findIndex(isTopEntry) - at, ...top);
    else if (!inside.some(row => row.trim())) rows.splice(start + 1, inside.length, ...topBlock(top, cr));
    else if (top.length > 0) rows.splice(end, 0, ...(inside.at(-1)!.trim() ? [cr] : []), ...top);
    return;
  }
  // No block yet: it goes above the first section. With only half of one, leave it for the owner to fix.
  if (start >= 0 || top.length === 0) return;
  rows.splice(me.sections[0].at, 0, `${TOP_START} -->${cr}`, ...topBlock(top, cr), `${TOP_END} -->${cr}`, cr);
}

const topBlock = (top: string[], cr: string): string[] =>
  [...['## Top of mind', '', 'What I come back to most, lately.', ''].map(row => row + cr), ...top];
