// SPDX-License-Identifier: Apache-2.0
/**
 * Top of mind: the owner's standing rules and tools, kept as markers on the
 * observations where they were given, plus the timeline of what happened to each
 * (repeats, corrections, agent opens, hand-outs). Both are work_state rows in
 * the `__top_of_mind__` project (top-of-mind-lists.mjs), so they sync through
 * the existing work_state lane with no new kind, field or migration. This file
 * holds the one definition of every value those rows carry, the fold, the
 * score and the writes. The shape is the shared contract with cmem.ai: the
 * list names, field names, score and output text must not drift from it.
 *
 * The timeline is the record. Top of mind is a filtered view of it: items that
 * are on and whose score is above zero, ranked. Repeats and opens push an item
 * up, corrections push it down, and time pushes everything down.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { getWorkStateEntries, type WorkStateFields } from '../sqlite/work-state.js';
import { stableDocumentId } from '../sync/CanonicalContent.js';
import { ACT_R_DECAY } from '../reinforcement/strength.js';
import {
  TOP_OF_MIND_EVENTS,
  TOP_OF_MIND_EVENTS_LIST,
  TOP_OF_MIND_ITEMS_LIST,
  TOP_OF_MIND_KINDS,
  TOP_OF_MIND_MARK_EVENTS,
  TOP_OF_MIND_PROJECT,
  TOP_OF_MIND_SET_BY,
  TOP_OF_MIND_STATUSES,
} from '../work-view/top-of-mind-lists.mjs';

export {
  TOP_OF_MIND_EVENTS, TOP_OF_MIND_EVENTS_LIST, TOP_OF_MIND_ITEMS_LIST, TOP_OF_MIND_KINDS, TOP_OF_MIND_MARK_EVENTS,
  TOP_OF_MIND_PROJECT, TOP_OF_MIND_SET_BY, TOP_OF_MIND_STATUSES,
};

/** A standing rule, or the tool for a job. */
export type TopOfMindKind = typeof TOP_OF_MIND_KINDS[number];
/** `off` takes an item out of top of mind; its observation stays searchable. */
export type TopOfMindStatus = typeof TOP_OF_MIND_STATUSES[number];
export type TopOfMindSetBy = typeof TOP_OF_MIND_SET_BY[number];
/**
 * `open`: an agent opened the marked observation in full. `repeat`: the owner
 * said it again. `correction`: the owner corrected a reach for it. `shown`:
 * the per-prompt question handed it out.
 */
export type TopOfMindEventKind = typeof TOP_OF_MIND_EVENTS[number];

/** How each event moves the score: +1, −1 or nothing (being shown isn't being used). */
const EVENT_WEIGHT: Record<TopOfMindEventKind, 1 | -1 | 0> = { open: 1, repeat: 1, correction: -1, shown: 0 };

/** At most this many items are top of mind at once. */
export const TOP_OF_MIND_MAX_ITEMS = 20;
/** One line, in the owner's words. */
export const TOP_OF_MIND_TEXT_MAX_CHARS = 280;
/** Skill name, `observation:<43>` id or https link. Keeps a row's fields well under 2,000 characters. */
export const TOP_OF_MIND_SKILL_MAX_CHARS = 600;
const RULE_ID_MAX_CHARS = 200;
const EVENT_TEXT_MAX_CHARS = 200;

const MS_PER_DAY = 86_400_000;
/** The age floor: one hour, so a brand-new mark scores √24 rather than infinity. */
const MIN_AGE_DAYS = 1 / 24;

/** The cross-device id of an observation (`stableDocumentId`), the same id the hosted MCP uses. */
const OBSERVATION_DOC_ID = /^observation:[A-Za-z0-9_-]{43}$/;

export interface TopOfMindItem {
  itemId: string;
  kind: TopOfMindKind;
  /** The marked observation's stable doc id. */
  observation: string;
  text: string;
  skill: string | null;
  ruleId: string | null;
  status: TopOfMindStatus;
  setBy: TopOfMindSetBy;
  /** The latest row's marked_at_epoch. */
  markedAtEpoch: number;
  /** The first row's marked_at_epoch: the marking itself, which counts once in the score. */
  firstMarkedAtEpoch: number;
}

export interface TopOfMindEvent {
  eventId: string;
  itemId: string;
  event: TopOfMindEventKind;
  atEpoch: number;
  readId: string | null;
  position: number | null;
  contentSessionId: string | null;
  sourceProject: string | null;
  platformSource: string | null;
  agentId: string | null;
}

export interface RankedTopOfMindItem extends TopOfMindItem {
  score: number;
}

const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value);

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** One line, at most 280 characters: newlines and runs of spaces become one space. */
export function topOfMindLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, TOP_OF_MIND_TEXT_MAX_CHARS);
}

export function isObservationDocId(value: unknown): value is string {
  return typeof value === 'string' && OBSERVATION_DOC_ID.test(value);
}

/** `tom_` + the first 20 hex characters of sha256(`<kind>\n<observation>`): the same on every device. */
export function topOfMindItemId(kind: TopOfMindKind, observation: string): string {
  return `tom_${createHash('sha256').update(`${kind}\n${observation}`).digest('hex').slice(0, 20)}`;
}

/**
 * The stable doc id of a local observation: its origin device and local id
 * when it was pulled from another device, else this device and its own id
 * (what CloudSync pushes it under). Null when the observation does not exist,
 * or when it is native and this device has no sync id yet, since then no id
 * exists that another device or cmem.ai would know.
 */
export function observationDocIdForLocalId(db: Database, localId: number, localDeviceId: string): string | null {
  if (!Number.isSafeInteger(localId) || localId <= 0) return null;
  const row = db.prepare('SELECT id, origin_device_id, origin_local_id FROM observations WHERE id = ?')
    .get(localId) as { id: number; origin_device_id: string | null; origin_local_id: string | number | null } | null;
  if (!row) return null;
  try {
    if (row.origin_device_id && row.origin_local_id !== null && row.origin_local_id !== undefined) {
      return stableDocumentId('observation', row.origin_device_id, String(row.origin_local_id));
    }
    return localDeviceId ? stableDocumentId('observation', localDeviceId, String(row.id)) : null;
  } catch {
    // [ANTI-PATTERN IGNORED]: an origin id the canonical form refuses has no doc id; the caller reports it.
    return null;
  }
}

function parseItem(fields: WorkStateFields): Omit<TopOfMindItem, 'firstMarkedAtEpoch'> | null {
  const itemId = text(fields.item_id, 64);
  const observation = fields.observation;
  const markedAtEpoch = finite(fields.marked_at_epoch);
  if (!itemId || !isOneOf(TOP_OF_MIND_KINDS, fields.kind) || !isObservationDocId(observation)
    || !isOneOf(TOP_OF_MIND_STATUSES, fields.status) || !isOneOf(TOP_OF_MIND_SET_BY, fields.set_by)
    || markedAtEpoch === null) return null;
  const line = text(fields.text, TOP_OF_MIND_TEXT_MAX_CHARS);
  if (!line) return null;
  return {
    itemId, kind: fields.kind, observation, text: line,
    skill: text(fields.skill, TOP_OF_MIND_SKILL_MAX_CHARS), ruleId: text(fields.rule_id, RULE_ID_MAX_CHARS),
    status: fields.status, setBy: fields.set_by, markedAtEpoch,
  };
}

function parseEvent(fields: WorkStateFields): TopOfMindEvent | null {
  const eventId = text(fields.event_id, 64);
  const itemId = text(fields.item_id, 64);
  const atEpoch = finite(fields.at_epoch);
  if (!eventId || !itemId || !isOneOf(TOP_OF_MIND_EVENTS, fields.event) || atEpoch === null) return null;
  return {
    eventId, itemId, event: fields.event, atEpoch,
    readId: text(fields.read_id, EVENT_TEXT_MAX_CHARS), position: finite(fields.position),
    contentSessionId: text(fields.content_session_id, EVENT_TEXT_MAX_CHARS),
    sourceProject: text(fields.source_project, EVENT_TEXT_MAX_CHARS),
    platformSource: text(fields.platform_source, EVENT_TEXT_MAX_CHARS),
    agentId: text(fields.agent_id, EVENT_TEXT_MAX_CHARS),
  };
}

/**
 * Every marker (the latest row per item_id, by write order) and every event,
 * read from this device's rows and the rows pulled from other devices and
 * cmem.ai. Write order is getWorkStateEntries': the write clock, then the
 * writing device, then its rowid, the order every device folds in.
 */
export function readTopOfMind(db: Database, localDeviceId = ''): { items: TopOfMindItem[]; events: TopOfMindEvent[] } {
  const events: TopOfMindEvent[] = [];
  for (const entry of getWorkStateEntries(db, [TOP_OF_MIND_PROJECT], TOP_OF_MIND_EVENTS_LIST, localDeviceId)) {
    const parsed = parseEvent(entry.fields);
    if (parsed) events.push(parsed);
  }
  return { items: readTopOfMindItems(db, localDeviceId), events };
}

/** Every marker: the latest row per item_id, by write order, with the first row's marking time. */
export function readTopOfMindItems(db: Database, localDeviceId = ''): TopOfMindItem[] {
  const items = new Map<string, TopOfMindItem>();
  for (const entry of getWorkStateEntries(db, [TOP_OF_MIND_PROJECT], TOP_OF_MIND_ITEMS_LIST, localDeviceId)) {
    const parsed = parseItem(entry.fields);
    if (!parsed) continue;
    const first = items.get(parsed.itemId)?.firstMarkedAtEpoch ?? parsed.markedAtEpoch;
    items.set(parsed.itemId, { ...parsed, firstMarkedAtEpoch: first });
  }
  return [...items.values()];
}

/** The events that move a score; `shown` rows, which grow with every prompt, stay in SQLite. */
const SCORING_EVENTS = TOP_OF_MIND_EVENTS.filter(event => EVENT_WEIGHT[event] !== 0);

/**
 * What the ranking needs: every marker, and only the events that move a
 * score. The timeline keeps every row; this read leaves the `shown` rows in
 * SQLite so the per-prompt check does not grow with lifetime prompt traffic.
 * Order does not matter for a score, so the events are read without sorting.
 */
export function readTopOfMindForRanking(db: Database, localDeviceId = ''): { items: TopOfMindItem[]; events: TopOfMindEvent[] } {
  const rows = db.prepare(`
    SELECT fields FROM work_state_entries
    WHERE project COLLATE NOCASE = ? AND list_name = ? AND json_valid(fields)
      AND json_extract(fields, '$.event') IN (SELECT value FROM json_each(?))
  `).all(TOP_OF_MIND_PROJECT, TOP_OF_MIND_EVENTS_LIST, JSON.stringify(SCORING_EVENTS)) as Array<{ fields: string }>;
  const events: TopOfMindEvent[] = [];
  for (const row of rows) {
    try {
      const parsed = parseEvent(JSON.parse(row.fields) as WorkStateFields);
      if (parsed) events.push(parsed);
    } catch {
      // [ANTI-PATTERN IGNORED]: json_valid already passed; an unreadable row counts for nothing, as in the fold.
    }
  }
  return { items: readTopOfMindItems(db, localDeviceId), events };
}

const ageWeight = (nowEpoch: number, atEpoch: number): number =>
  Math.max((nowEpoch - atEpoch) / MS_PER_DAY, MIN_AGE_DAYS) ** -ACT_R_DECAY;

/**
 * ACT-R base level, decay 0.5 (the same decay as src/services/reinforcement):
 * the marking itself and each repeat and open add age^−0.5, each correction
 * takes it away, `shown` adds nothing. Age is in days, floored at one hour.
 */
export function topOfMindScore(
  item: Pick<TopOfMindItem, 'itemId' | 'firstMarkedAtEpoch'>,
  events: readonly TopOfMindEvent[],
  nowEpoch: number,
): number {
  let score = ageWeight(nowEpoch, item.firstMarkedAtEpoch);
  for (const event of events) {
    if (event.itemId !== item.itemId) continue;
    const weight = EVENT_WEIGHT[event.event];
    if (weight !== 0) score += weight * ageWeight(nowEpoch, event.atEpoch);
  }
  return score;
}

/**
 * Top of mind: items that are on and score above zero, highest first, ties by
 * the newest positive event, then item_id; at most 20.
 */
export function rankTopOfMind(
  items: readonly TopOfMindItem[],
  events: readonly TopOfMindEvent[],
  nowEpoch: number,
  limit = TOP_OF_MIND_MAX_ITEMS,
): RankedTopOfMindItem[] {
  // One pass over the events, grouped by item, so scoring is not items × events.
  const byItem = new Map<string, TopOfMindEvent[]>();
  const newestPositive = new Map<string, number>();
  for (const item of items) newestPositive.set(item.itemId, item.firstMarkedAtEpoch);
  for (const event of events) {
    if (EVENT_WEIGHT[event.event] === 0) continue;
    const group = byItem.get(event.itemId);
    if (group) group.push(event); else byItem.set(event.itemId, [event]);
    if (EVENT_WEIGHT[event.event] !== 1) continue;
    const seen = newestPositive.get(event.itemId);
    if (seen !== undefined && event.atEpoch > seen) newestPositive.set(event.itemId, event.atEpoch);
  }
  return items
    .filter(item => item.status === 'on')
    .map(item => ({ ...item, score: topOfMindScore(item, byItem.get(item.itemId) ?? [], nowEpoch) }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score
      || (newestPositive.get(b.itemId) ?? 0) - (newestPositive.get(a.itemId) ?? 0)
      || (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0))
    .slice(0, limit);
}

/** The worker's store, as far as top of mind writes through it (SessionStore fits). */
export interface TopOfMindStore {
  db: Database;
  appendWorkStateEntry(entry: { project: string; listName: string; fields: WorkStateFields; createdAtEpoch?: number }): number;
  getLocalSyncDeviceId(): string;
}

export interface TopOfMindEventContext {
  readId?: string | null;
  position?: number | null;
  contentSessionId?: string | null;
  sourceProject?: string | null;
  platformSource?: string | null;
  agentId?: string | null;
}

const nullable = (value: string | null | undefined, max = EVENT_TEXT_MAX_CHARS): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

export function topOfMindEventFields(
  itemId: string,
  event: TopOfMindEventKind,
  atEpoch: number,
  context: TopOfMindEventContext = {},
): WorkStateFields {
  const eventId = randomUUID();
  return {
    task: `Event: ${eventId}`,
    event_id: eventId,
    item_id: itemId,
    event,
    at_epoch: atEpoch,
    read_id: nullable(context.readId),
    position: typeof context.position === 'number' && Number.isFinite(context.position) ? context.position : null,
    content_session_id: nullable(context.contentSessionId),
    source_project: nullable(context.sourceProject),
    platform_source: nullable(context.platformSource),
    agent_id: nullable(context.agentId),
  };
}

/** Append events to the timeline, one row each. Returns how many were written. */
export function appendTopOfMindEvents(
  store: TopOfMindStore,
  events: Array<{ itemId: string; event: TopOfMindEventKind; context?: TopOfMindEventContext }>,
  atEpoch = Date.now(),
): number {
  for (const { itemId, event, context } of events) {
    store.appendWorkStateEntry({
      project: TOP_OF_MIND_PROJECT,
      listName: TOP_OF_MIND_EVENTS_LIST,
      fields: topOfMindEventFields(itemId, event, atEpoch, context),
      createdAtEpoch: atEpoch,
    });
  }
  return events.length;
}

export interface TopOfMindMarkInput {
  /** `observation:<43>`, or a local observation id (a number or its digits). */
  observation: string | number;
  kind: TopOfMindKind;
  text: string;
  skill?: string | null;
  status?: TopOfMindStatus;
  event?: typeof TOP_OF_MIND_MARK_EVENTS[number];
  setBy?: TopOfMindSetBy;
  ruleId?: string | null;
}

export type TopOfMindMarkResult =
  | { ok: true; item: TopOfMindItem; created: boolean; event: TopOfMindEventKind | null }
  | { ok: false; error: string };

/** The stable doc id the input names, or why there is none. */
export function resolveObservationDocId(
  store: Pick<TopOfMindStore, 'db' | 'getLocalSyncDeviceId'>,
  observation: string | number,
): { ok: true; docId: string } | { ok: false; error: string } {
  if (typeof observation === 'string' && OBSERVATION_DOC_ID.test(observation)) return { ok: true, docId: observation };
  const localId = typeof observation === 'number' ? observation
    : /^\s*\d+\s*$/.test(observation) ? Number(observation.trim()) : NaN;
  if (!Number.isSafeInteger(localId) || localId <= 0) {
    return { ok: false, error: 'observation must be an observation:<43 characters> id or a local observation id.' };
  }
  const exists = store.db.prepare('SELECT 1 FROM observations WHERE id = ?').get(localId);
  if (!exists) return { ok: false, error: `No observation ${localId} on this device.` };
  const docId = observationDocIdForLocalId(store.db, localId, store.getLocalSyncDeviceId());
  if (!docId) {
    return { ok: false, error: `Observation ${localId} has no cross-device id yet: this device has no Cloud Sync device id. Turn on Cloud Sync, or pass the observation:<43> id.` };
  }
  return { ok: true, docId };
}

/**
 * Mark an observation as a rule or a tool: write one item row. When the item
 * already exists and stays on, the mark is also a repeat (or the correction
 * asked for), written as one event row.
 */
export function markTopOfMind(store: TopOfMindStore, input: TopOfMindMarkInput, nowEpoch = Date.now()): TopOfMindMarkResult {
  const resolved = resolveObservationDocId(store, input.observation);
  if (!resolved.ok) return resolved;
  const line = topOfMindLine(input.text ?? '');
  if (!line) return { ok: false, error: 'text must say the rule, or what the tool is for, in one line.' };
  const itemId = topOfMindItemId(input.kind, resolved.docId);
  const items = readTopOfMindItems(store.db, store.getLocalSyncDeviceId());
  const existing = items.find(item => item.itemId === itemId) ?? null;
  const status = input.status ?? 'on';
  const skill = input.skill === undefined ? existing?.skill ?? null : nullable(input.skill?.replace(/\s+/g, ' '), TOP_OF_MIND_SKILL_MAX_CHARS);
  const ruleId = input.ruleId === undefined ? existing?.ruleId ?? null : nullable(input.ruleId, RULE_ID_MAX_CHARS);
  const setBy = input.setBy ?? 'agent';
  store.appendWorkStateEntry({
    project: TOP_OF_MIND_PROJECT,
    listName: TOP_OF_MIND_ITEMS_LIST,
    fields: {
      task: `Top of mind: ${itemId}`,
      item_id: itemId,
      kind: input.kind,
      observation: resolved.docId,
      text: line,
      skill,
      rule_id: ruleId,
      status,
      set_by: setBy,
      marked_at_epoch: nowEpoch,
    },
    createdAtEpoch: nowEpoch,
  });
  let event: TopOfMindEventKind | null = null;
  if (existing && existing.status === 'on' && status === 'on') {
    event = input.event ?? 'repeat';
    appendTopOfMindEvents(store, [{ itemId, event }], nowEpoch);
  }
  return {
    ok: true,
    created: existing === null,
    event,
    item: {
      itemId, kind: input.kind, observation: resolved.docId, text: line, skill, ruleId, status, setBy,
      markedAtEpoch: nowEpoch, firstMarkedAtEpoch: existing?.firstMarkedAtEpoch ?? nowEpoch,
    },
  };
}

/**
 * The `open` events for observations an agent just opened in full: one per
 * opened observation that is a marked item with status on. `opened` is the
 * answer's order (position), local ids. Returns the events written.
 */
export function recordTopOfMindOpens(
  store: TopOfMindStore,
  opened: readonly number[],
  context: Omit<TopOfMindEventContext, 'position'> & { atEpoch?: number },
): number {
  if (opened.length === 0) return 0;
  const deviceId = store.getLocalSyncDeviceId();
  const items = readTopOfMindItems(store.db, deviceId);
  const marked = new Map<string, string[]>();
  for (const item of items) {
    if (item.status !== 'on') continue;
    marked.set(item.observation, [...(marked.get(item.observation) ?? []), item.itemId]);
  }
  if (marked.size === 0) return 0;
  const events: Array<{ itemId: string; event: TopOfMindEventKind; context: TopOfMindEventContext }> = [];
  opened.forEach((localId, position) => {
    const docId = observationDocIdForLocalId(store.db, localId, deviceId);
    for (const itemId of docId ? marked.get(docId) ?? [] : []) {
      events.push({ itemId, event: 'open', context: { ...context, position } });
    }
  });
  return appendTopOfMindEventsWithoutWaiting(store, events, context.atEpoch ?? Date.now());
}

/**
 * Append events in one transaction that never waits for a lock: like the open
 * count (SessionStore.recordObservationAccess), a busy database throws at once
 * and the caller drops these optional rows, so a prompt or a read is never
 * held by another process's write. The busy timeout is restored after.
 */
export function appendTopOfMindEventsWithoutWaiting(
  store: TopOfMindStore,
  events: Array<{ itemId: string; event: TopOfMindEventKind; context?: TopOfMindEventContext }>,
  atEpoch = Date.now(),
): number {
  if (events.length === 0) return 0;
  const previous = (store.db.query('PRAGMA busy_timeout').get() as { timeout: number } | null)?.timeout;
  store.db.run('PRAGMA busy_timeout = 0');
  try {
    return store.db.transaction(() => appendTopOfMindEvents(store, events, atEpoch)).immediate();
  } finally {
    if (typeof previous === 'number' && Number.isSafeInteger(previous) && previous >= 0) store.db.run(`PRAGMA busy_timeout = ${previous}`);
  }
}

/** Top of mind as a listing an agent reads: ranked, with score, kind, text, steps and both ids. */
export function formatTopOfMindListing(ranked: readonly RankedTopOfMindItem[]): string {
  if (ranked.length === 0) return 'Top of mind is empty.';
  return ['Top of mind, highest first:', ...ranked.map((item, index) => [
    `${index + 1}. [${item.kind}] ${item.text}`,
    `   score ${item.score.toFixed(3)} · item ${item.itemId} · ${item.observation}${item.skill ? ` · steps: ${item.skill}` : ''}`,
  ].join('\n'))].join('\n');
}
