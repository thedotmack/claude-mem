// SPDX-License-Identifier: Apache-2.0
/**
 * The top-of-mind corpus: one consecutive, append-only text of full
 * observations that every prompt's question is asked against
 * (docs/architecture/top-of-mind.md, "The corpus").
 *
 * - Entries come in the order their records arrived on this device: version-1
 *   work_state markers first (by local id), then top-of-mind observations (by
 *   local id); anything that arrives later, from either store and whatever its
 *   date, goes at the end. So the cached start never changes.
 * - An entry is a header line, then the mark observation in full, then the
 *   target observation and each source this device holds. Its text is rendered
 *   once, with absolute dates, and kept in the state file: the bytes never drift.
 * - Scores never enter the corpus. They travel in the tail, after it.
 * - The state file is a derived cache. The SQLite timeline is the record;
 *   deleting the file only costs a re-prime.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import { writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { CorpusRenderer } from '../worker/knowledge/CorpusRenderer.js';
import type { CorpusObservation } from '../worker/knowledge/types.js';
import type { WorkStateFields } from '../sqlite/work-state.js';
import { TOP_OF_MIND_ITEMS_LIST } from '../work-view/top-of-mind-lists.mjs';
import { resolveObservationDocIds } from './observation-bodies.js';
import { TOP_OF_MIND_PROMPT_MAX_CHARS } from './ask.js';
import {
  TOP_OF_MIND_PROJECT, readTopOfMindItems, readTopOfMindObservationRows, topOfMindItemFromObservation, topOfMindItemFromWorkState,
  topOfMindNodeLink, topOfMindNodeTitle, type RankedTopOfMindItem, type TopOfMindItem,
} from './top-of-mind.js';

/** The fixed system text of every corpus question. Part of the cached prefix: change it only with a re-prime. */
export const TOP_OF_MIND_CORPUS_SYSTEM_PROMPT = [
  "You check the user's top of mind against their new prompt. Top of mind is the corpus below: their how-to graph (kind how: a job, its steps, and the steps under it), their standing rules and the tools for their jobs, each with the observation it came from in full.",
  'Each entry starts with a header line: entry number, item id, kind, node, parent, links and the link that opens it. When an item id appears in more than one entry, its last entry is current.',
  'After the corpus comes the question: the item ids in top of mind now, with scores, highest first; the working project; and the prompt. An id that is not listed there is out of top of mind: never return it.',
  'Reply with JSON only, in this shape: {"matches":[{"id":"<item id>","fit":<0-100>,"next":"<child node key, optional>"}],"miss":"<the job in a few words, or empty>"}.',
  'Include an item only if it clearly applies to this prompt. For a rule, fit is how sure you are it applies. For a tool, how sure you are it is the right tool for this job. For a how node, how sure you are the prompt asks for that job.',
  'For a matched how node, set next to the one child the agent should open one more step of, when one child clearly fits the prompt; otherwise leave it out.',
  'Set miss only when the prompt asks for a job and no how node covers it. A question, a thank-you or chat is not a job.',
  'If nothing applies, reply {"matches":[],"miss":""}.',
].join('\n');

/** The corpus question's answer schema: matches with an optional next child, and the miss. */
export const TOP_OF_MIND_CORPUS_ANSWER_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, fit: { type: 'number' }, next: { type: 'string' } },
        required: ['id', 'fit'],
      },
    },
    miss: { type: 'string' },
  },
  required: ['matches'],
};

/** One observation body in the corpus is cut to about 2,000 tokens. */
const BODY_MAX_CHARS = 8_000;
/** The short layout (cmem, and Claude before a prime) stays near 2,000 tokens. */
export const TOP_OF_MIND_SHORT_LAYOUT_MAX_CHARS = 8_000;
/** Re-prime once dead entries pass this share of the corpus's tokens. */
export const TOP_OF_MIND_CORPUS_DEAD_SHARE = 0.3;
/** Re-prime once the corpus passes this many estimated tokens and holds dead entries. */
export const TOP_OF_MIND_CORPUS_MAX_TOKENS = 25_000;
const CORPUS_FILE_VERSION = 1;
const CORPUS_HEAD = 'Top of mind corpus. Entries in arrival order; when an item id appears twice, its last entry is current.';

const renderer = new CorpusRenderer();

export interface TopOfMindCorpusEntry {
  /** Which store the record came from, and its local id there. */
  source: 'work_state' | 'observation';
  id: number;
  itemId: string;
  /** What an agent or the corpus sees of the item; equal fingerprints add no entry. */
  fingerprint: string;
  text: string;
  tokens: number;
  /** Replaced by a later entry, or turned off: kept in the bytes until a re-prime. */
  dead: boolean;
}

/** A primed Claude session the corpus questions fork from. */
export interface TopOfMindCorpusHead {
  sessionId: string;
  /** How many entries the session holds: entries after it reach it by an extend. */
  entryCount: number;
  primedAt: number;
}

export interface TopOfMindCorpusState {
  version: typeof CORPUS_FILE_VERSION;
  systemHash: string;
  /** The highest local id read from each store: anything above it is new, wherever it came from. */
  seen: { workState: number; observation: number };
  entries: TopOfMindCorpusEntry[];
  heads: Record<string, TopOfMindCorpusHead>;
}

export const systemPromptHash = (): string => createHash('sha256').update(TOP_OF_MIND_CORPUS_SYSTEM_PROMPT).digest('hex').slice(0, 16);

export function emptyCorpusState(): TopOfMindCorpusState {
  return { version: CORPUS_FILE_VERSION, systemHash: systemPromptHash(), seen: { workState: 0, observation: 0 }, entries: [], heads: {} };
}

/** Where the derived corpus lives: `<data dir>/top-of-mind/corpus.json`. */
export function topOfMindCorpusPath(dataDir: string): string {
  return join(dataDir, 'top-of-mind', 'corpus.json');
}

export function readCorpusState(path: string): TopOfMindCorpusState {
  try {
    if (!existsSync(path)) return emptyCorpusState();
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as TopOfMindCorpusState;
    if (parsed?.version !== CORPUS_FILE_VERSION || parsed.systemHash !== systemPromptHash() || !Array.isArray(parsed.entries)) return emptyCorpusState();
    return { ...parsed, heads: parsed.heads ?? {} };
  } catch {
    // [ANTI-PATTERN IGNORED]: the file is a derived cache; an unreadable one is rebuilt by a re-prime.
    return emptyCorpusState();
  }
}

export function writeCorpusState(path: string, state: TopOfMindCorpusState): void {
  writeJsonFileAtomic(path, state);
}

interface ObservationBodyRow {
  id: number; type: string; title: string | null; subtitle: string | null; narrative: string | null;
  facts: string | null; concepts: string | null; files_read: string | null; files_modified: string | null;
  project: string; created_at: string; created_at_epoch: number;
}

const list = (value: string | null): string[] => {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    // [ANTI-PATTERN IGNORED]: a list column that is not JSON renders as no entries.
    return [];
  }
};

function renderBody(db: Database, id: number): string | null {
  const row = db.prepare(`SELECT id, type, title, subtitle, narrative, facts, concepts, files_read, files_modified,
    project, created_at, created_at_epoch FROM observations WHERE id = ?`).get(id) as ObservationBodyRow | null;
  if (!row) return null;
  const observation: CorpusObservation = {
    id: row.id, type: row.type, title: row.title ?? '', subtitle: row.subtitle,
    narrative: row.narrative === null ? null : retainTextHeadTail(row.narrative, BODY_MAX_CHARS, 0).head,
    facts: list(row.facts), concepts: list(row.concepts), files_read: list(row.files_read), files_modified: list(row.files_modified),
    project: row.project, created_at: row.created_at, created_at_epoch: row.created_at_epoch,
  };
  return renderer.renderObservation(observation);
}

/** The link that opens an item: its node, its import key, or its target. */
export function topOfMindItemLink(item: Pick<TopOfMindItem, 'kind' | 'node' | 'key' | 'observation'>): string | null {
  if (item.kind === 'how' && item.node) return topOfMindNodeLink(item.node);
  if (item.observation) return item.observation;
  return item.key ? topOfMindNodeLink(item.key) : null;
}

// A learned node's label is part of what it shows, so the owner's mark that confirms it adds a new entry. Every
// other item's fingerprint is what it was before layer 3, so no existing entry is appended again.
const fingerprintOf = (item: Omit<TopOfMindItem, 'firstMarkedAtEpoch'>): string => JSON.stringify([
  item.kind, item.status, item.text, item.title ?? null, item.skill ?? null, item.node ?? null, item.parent ?? null,
  item.links ?? [], item.observation ?? null, item.sources ?? [], item.narrative ?? null, item.key ?? null,
  ...(item.setBy === 'layer3' ? ['learned'] : []),
]);

function renderEntry(
  db: Database,
  number: number,
  item: Omit<TopOfMindItem, 'firstMarkedAtEpoch'>,
  markId: number | null,
  bodies: Map<string, number>,
): string {
  const header = [
    `### Entry ${number}`, item.itemId, item.kind,
    item.node ? `node ${item.node}` : null,
    item.parent ? `parent ${item.parent}` : null,
    item.links && item.links.length > 0 ? `links ${item.links.join(', ')}` : null,
    item.kind === 'how' ? `title ${topOfMindNodeTitle(item)}` : null,
    topOfMindItemLink(item) ? `link ${topOfMindItemLink(item)}` : null,
    // Learned by layer 3 from past work: weaker than the owner's own steps until someone marks it again.
    item.setBy === 'layer3' ? 'learned, not confirmed' : null,
  ].filter(Boolean).join(' · ');
  const parts = [header, item.text];
  if (item.skill) parts.push(`Steps: ${item.skill}`);
  if (markId !== null) {
    const mark = renderBody(db, markId);
    if (mark) parts.push(mark);
  }
  for (const docId of [item.observation, ...(item.sources ?? [])].filter((value): value is string => !!value)) {
    const localId = bodies.get(docId);
    const body = localId === undefined ? null : renderBody(db, localId);
    parts.push(body ?? `Full note not on this device (${docId}).`);
  }
  return parts.join('\n');
}

interface ArrivedRecord {
  source: TopOfMindCorpusEntry['source'];
  id: number;
  item: Omit<TopOfMindItem, 'firstMarkedAtEpoch'>;
}

/** Records above the state's `seen` ids, work_state markers first, each store in local-id order. */
function arrivedSince(db: Database, seen: TopOfMindCorpusState['seen']): { records: ArrivedRecord[]; seen: TopOfMindCorpusState['seen'] } {
  const records: ArrivedRecord[] = [];
  let workState = seen.workState;
  const rows = db.prepare(`SELECT id, fields FROM work_state_entries
    WHERE project COLLATE NOCASE = ? AND list_name = ? AND id > ? AND json_valid(fields) ORDER BY id`)
    .all(TOP_OF_MIND_PROJECT, TOP_OF_MIND_ITEMS_LIST, seen.workState) as Array<{ id: number; fields: string }>;
  for (const row of rows) {
    workState = Math.max(workState, row.id);
    try {
      const item = topOfMindItemFromWorkState(JSON.parse(row.fields) as WorkStateFields);
      if (item) records.push({ source: 'work_state', id: row.id, item });
    } catch {
      // [ANTI-PATTERN IGNORED]: json_valid passed; a row the fold refuses adds nothing to the corpus either.
    }
  }
  let observation = seen.observation;
  for (const row of readTopOfMindObservationRows(db, seen.observation)) {
    observation = Math.max(observation, row.id);
    const item = topOfMindItemFromObservation(row);
    if (item) records.push({ source: 'observation', id: row.id, item });
  }
  return { records, seen: { workState, observation } };
}

/**
 * Append what arrived since the state was last synced. Each item an arrival
 * touched is rendered in its current folded state (the latest write by date,
 * as the tail and the note see it), never the raw arriving record: a late
 * write with an older date changes nothing the corpus shows. An item whose
 * current state matches its live entry adds no entry; a changed one adds an
 * entry at the end and marks the earlier one dead; one turned off only marks
 * it dead. Never reorders or rewrites an entry. Returns whether anything changed.
 */
export function syncCorpusEntries(db: Database, state: TopOfMindCorpusState, localDeviceId: string): boolean {
  const { records, seen } = arrivedSince(db, state.seen);
  const changedSeen = seen.workState !== state.seen.workState || seen.observation !== state.seen.observation;
  state.seen = seen;
  if (records.length === 0) return changedSeen;
  // Each touched item once, in the order of its last arrival, with that arriving record.
  const touched = new Map<string, ArrivedRecord>();
  for (const record of records) {
    touched.delete(record.item.itemId);
    touched.set(record.item.itemId, record);
  }
  const current = new Map(readTopOfMindItems(db, localDeviceId).map(item => [item.itemId, item]));
  const latest = new Map<string, TopOfMindCorpusEntry>();
  for (const entry of state.entries) if (!entry.dead) latest.set(entry.itemId, entry);
  const docIds = new Set<string>();
  for (const itemId of touched.keys()) {
    const item = current.get(itemId);
    for (const docId of [item?.observation, ...(item?.sources ?? [])]) if (docId) docIds.add(docId);
  }
  const bodies = resolveObservationDocIds(db, [...docIds], localDeviceId);
  for (const [itemId, record] of touched) {
    const folded = current.get(itemId);
    if (!folded) continue;
    const { firstMarkedAtEpoch: _first, ...item } = folded;
    const fingerprint = fingerprintOf(item);
    const previous = latest.get(itemId);
    if (previous?.fingerprint === fingerprint) continue;
    if (previous) previous.dead = true;
    if (item.status === 'off') {
      latest.delete(itemId);
      continue;
    }
    const markId = item.markObservationId ?? null;
    const text = renderEntry(db, state.entries.length + 1, item, markId, bodies);
    const entry: TopOfMindCorpusEntry = {
      source: markId === null ? 'work_state' : 'observation', id: markId ?? record.id, itemId, fingerprint, text,
      tokens: renderer.estimateTokens(text), dead: false,
    };
    state.entries.push(entry);
    latest.set(itemId, entry);
  }
  return true;
}

/** A fresh corpus with only the live entries, renumbered: what a re-prime caches. */
export function rebuildCorpus(db: Database, localDeviceId: string, heads: TopOfMindCorpusState['heads'] = {}): TopOfMindCorpusState {
  const built = emptyCorpusState();
  syncCorpusEntries(db, built, localDeviceId);
  const live = built.entries.filter(entry => !entry.dead);
  if (live.length === built.entries.length) return { ...built, heads };
  const fresh = emptyCorpusState();
  fresh.seen = built.seen;
  fresh.heads = heads;
  // Renumber by rendering again in the same order; only live entries remain.
  fresh.entries = live.map((entry, index) => {
    const text = entry.text.replace(/^### Entry \d+/, `### Entry ${index + 1}`);
    return { ...entry, text, tokens: renderer.estimateTokens(text) };
  });
  return fresh;
}

/** The cached part: the same bytes for every prompt until an entry is appended. */
export function renderCorpusPrefix(state: TopOfMindCorpusState): string {
  return [CORPUS_HEAD, ...state.entries.map(entry => entry.text)].join('\n\n');
}

/** Entries after the first `from`: what an extend sends to a primed session. */
export function renderCorpusEntriesFrom(state: TopOfMindCorpusState, from: number): string {
  return state.entries.slice(from).map(entry => entry.text).join('\n\n');
}

/** A short id of the corpus's start: OpenRouter's sticky-routing session id. */
export function corpusPrefixHash(state: TopOfMindCorpusState): string {
  return createHash('sha256').update(renderCorpusPrefix(state)).digest('hex').slice(0, 32);
}

/**
 * The question after the cached part: the item ids in top of mind now with
 * scores (rules and tools highest first, then every on how node), the working
 * project, and the prompt.
 */
export function renderCorpusTail(input: {
  ranked: readonly RankedTopOfMindItem[];
  howNodes: readonly RankedTopOfMindItem[];
  project?: string | null;
  prompt: string;
}): string {
  const line = (item: RankedTopOfMindItem) => `- ${item.itemId} ${item.kind} ${item.score.toFixed(3)}`;
  return [
    'Top of mind now (item id, kind, score), highest first:',
    ...input.ranked.map(line),
    ...input.howNodes.map(line),
    '',
    `Working project: ${input.project?.trim() || 'none'}`,
    '',
    'Prompt:',
    retainTextHeadTail(input.prompt, TOP_OF_MIND_PROMPT_MAX_CHARS, 0).head,
  ].join('\n');
}

/**
 * The short layout, for the cmem gateway and for Claude before a prime: one
 * line per rule and tool, then one per how node with its parent, no bodies,
 * capped near 2,000 tokens. With no how nodes it is exactly the version-1
 * question.
 */
export function renderShortLayout(prompt: string, ranked: readonly RankedTopOfMindItem[], howNodes: readonly RankedTopOfMindItem[]): string {
  const lines = [
    ...ranked.map(item => `- ${item.itemId} [${item.kind}] ${item.text}`),
    ...howNodes.map(item => `- ${item.itemId} [how] ${topOfMindNodeTitle(item)}${item.text === topOfMindNodeTitle(item) ? '' : `: ${item.text}`}${item.parent ? ` (under ${item.parent})` : ''}`),
  ];
  const head = `Prompt:\n${retainTextHeadTail(prompt, TOP_OF_MIND_PROMPT_MAX_CHARS, 0).head}\n\nTop of mind:\n`;
  const kept: string[] = [];
  let size = head.length;
  for (const line of lines) {
    if (size + line.length + 1 > TOP_OF_MIND_SHORT_LAYOUT_MAX_CHARS + TOP_OF_MIND_PROMPT_MAX_CHARS) break;
    kept.push(line);
    size += line.length + 1;
  }
  return head + kept.join('\n');
}

export function corpusTokens(state: TopOfMindCorpusState): { total: number; dead: number } {
  let total = 0;
  let dead = 0;
  for (const entry of state.entries) {
    total += entry.tokens;
    if (entry.dead) dead += entry.tokens;
  }
  return { total, dead };
}

/**
 * Re-prime when dead weight passes 30% of the tokens, or the corpus passes
 * 25,000 tokens and holds dead entries a rebuild would drop. A corpus of only
 * live entries never asks for one, whatever its size: a rebuild would give the
 * same bytes, and every later job would prime it again.
 */
export function corpusNeedsReprime(state: TopOfMindCorpusState): boolean {
  const { total, dead } = corpusTokens(state);
  if (total === 0 || dead === 0) return false;
  return dead / total > TOP_OF_MIND_CORPUS_DEAD_SHARE || total > TOP_OF_MIND_CORPUS_MAX_TOKENS;
}
