// SPDX-License-Identifier: Apache-2.0
/**
 * Top of mind: the owner's standing rules, the tools for jobs, and the how-to
 * graph (`how` nodes), plus the timeline of what happened to each (repeats,
 * corrections, agent opens, hand-outs, misses). This file holds the one
 * definition of every value those records carry, the fold, the score and the
 * writes (docs/architecture/top-of-mind.md, version 2 of the shared contract).
 *
 * Where the records live:
 * - Marks, repeats, corrections and misses are written as observations of type
 *   `top_of_mind` under the `__top_of_mind__` project, their structure under
 *   `metadata.cmem_tom_v1`. Each write is a new observation; none is edited.
 * - `shown` and `open` stay work_state events (top-of-mind-lists.mjs), where
 *   their volume is cheap.
 * - Marks written by older versions are work_state item rows. They are read
 *   beside the observations and never converted: the reader folds both stores
 *   by item id, and the later write wins.
 *
 * The timeline is the record. Top of mind is a filtered view of it: every
 * rule, tool and how node that is on. The score only orders it: repeats and
 * opens push an item up, corrections push it down, and time pushes everything
 * down. No count and no score takes an item out; only its off switch does.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { getWorkStateEntries, type WorkStateFields } from '../sqlite/work-state.js';
import { stableDocumentId } from '../sync/CanonicalContent.js';
import { ACT_R_DECAY } from '../reinforcement/strength.js';
import { isTopOfMindDate, topOfMindDateEpoch } from './dates.js';
import {
  TOP_OF_MIND_EVENTS,
  TOP_OF_MIND_EVENTS_LIST,
  TOP_OF_MIND_ITEMS_LIST,
  TOP_OF_MIND_KINDS,
  TOP_OF_MIND_MARK_EVENTS,
  TOP_OF_MIND_METADATA_KEY,
  TOP_OF_MIND_OBSERVATION_EVENTS,
  TOP_OF_MIND_OBSERVATION_TYPE,
  TOP_OF_MIND_PROJECT,
  TOP_OF_MIND_SET_BY,
  TOP_OF_MIND_STATUSES,
} from '../work-view/top-of-mind-lists.mjs';

export {
  TOP_OF_MIND_EVENTS, TOP_OF_MIND_EVENTS_LIST, TOP_OF_MIND_ITEMS_LIST, TOP_OF_MIND_KINDS, TOP_OF_MIND_MARK_EVENTS,
  TOP_OF_MIND_METADATA_KEY, TOP_OF_MIND_OBSERVATION_EVENTS, TOP_OF_MIND_OBSERVATION_TYPE,
  TOP_OF_MIND_PROJECT, TOP_OF_MIND_SET_BY, TOP_OF_MIND_STATUSES,
};

/** A standing rule, the tool for a job, or a how-to node of the graph. */
export type TopOfMindKind = typeof TOP_OF_MIND_KINDS[number];
/** `off` takes an item out of top of mind; its observation stays searchable. */
export type TopOfMindStatus = typeof TOP_OF_MIND_STATUSES[number];
export type TopOfMindSetBy = typeof TOP_OF_MIND_SET_BY[number];
/**
 * `open`: an agent opened the marked observation in full. `repeat`: the owner
 * said it again. `correction`: the owner corrected a reach for it. `shown`:
 * the per-prompt question handed it out. `miss`: a prompt asked for a job no
 * how node covers (recorded for layer 3; it moves no score).
 */
export type TopOfMindEventKind = typeof TOP_OF_MIND_EVENTS[number];
/** What one top-of-mind observation records. */
export type TopOfMindObservationEvent = typeof TOP_OF_MIND_OBSERVATION_EVENTS[number];

/** How each event moves the score: +1, −1 or nothing (being shown isn't being used; a miss belongs to no item). */
const EVENT_WEIGHT: Record<TopOfMindEventKind, 1 | -1 | 0> = { open: 1, repeat: 1, correction: -1, shown: 0, miss: 0 };

/**
 * A storage bound on an item's line, the same as the longest text a mark or an
 * import request accepts, so nothing written through them is ever cut.
 */
export const TOP_OF_MIND_TEXT_MAX_CHARS = 2_000;
/** Skill name, `observation:<43>` id or https link. Keeps a row's fields well under 2,000 characters. */
export const TOP_OF_MIND_SKILL_MAX_CHARS = 600;
/** A node key: lower-case words joined by `-`, levels joined by `/`. */
export const TOP_OF_MIND_NODE_MAX_CHARS = 120;
/** A how node's full steps, or the longer words of a rule, kept in the observation's narrative. */
export const TOP_OF_MIND_NARRATIVE_MAX_CHARS = 8_000;
/** A miss names the job in a few words. */
export const TOP_OF_MIND_MISS_JOB_MAX_CHARS = 200;
const TITLE_MAX_CHARS = 120;
const RULE_ID_MAX_CHARS = 200;
const EVENT_TEXT_MAX_CHARS = 200;

const MS_PER_DAY = 86_400_000;
/** The age floor: one hour, so a brand-new mark scores √24 rather than infinity. */
const MIN_AGE_DAYS = 1 / 24;

/** The cross-device id of an observation (`stableDocumentId`), the same id the hosted MCP uses. */
const OBSERVATION_DOC_ID = /^observation:[A-Za-z0-9_-]{43}$/;
const NODE_KEY = /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/;
/** A link an agent opens with get_observations: the node's current mark observation. */
export const TOP_OF_MIND_LINK_PREFIX = 'top-of-mind:';

export interface TopOfMindImportStamp {
  graph: string;
  version: number;
  hash: string;
}

export interface TopOfMindItem {
  itemId: string;
  kind: TopOfMindKind;
  /** The marked observation's stable doc id (the target), or null for a how node or a keyed rule with none. */
  observation: string | null;
  text: string;
  skill: string | null;
  ruleId: string | null;
  status: TopOfMindStatus;
  setBy: TopOfMindSetBy;
  /** The latest write's time. */
  markedAtEpoch: number;
  /** The first write's time: the marking itself, which counts once in the score. */
  firstMarkedAtEpoch: number;
  /** A how node's key, or the node a rule or tool sits under. */
  node?: string | null;
  /** A how node's parent key; null for a top node. */
  parent?: string | null;
  /** Node keys a step points to. */
  links?: string[];
  /** Related observations (`observation:<43>`), rendered in the corpus when this device holds them. */
  sources?: string[];
  /** The stable key a rule or tool was imported under. */
  key?: string | null;
  /** A short name, e.g. a how node's "publish a blog post". */
  title?: string | null;
  /** The longer words: a how node's full steps. */
  narrative?: string | null;
  /** Set when an import wrote the item. */
  importStamp?: TopOfMindImportStamp | null;
  /** The owner said to always keep this up: it goes before everything else of its kind, whatever its score. */
  pinned?: boolean;
  /** Days it already came up before it was marked (dates.ts), each counted like a repeat on that day. */
  dates?: string[];
  /** The local id of the observation that holds the latest write, when it is one. */
  markObservationId?: number | null;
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

export interface TopOfMindMiss {
  eventId: string;
  observationId: number;
  job: string;
  atEpoch: number;
  contentSessionId: string | null;
  promptNumber: number | null;
  sourceProject: string | null;
  platformSource: string | null;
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

/** One line: newlines and runs of spaces become one space. Never cut: a cut rule reads as a different rule. */
export function topOfMindLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function isObservationDocId(value: unknown): value is string {
  return typeof value === 'string' && OBSERVATION_DOC_ID.test(value);
}

export function isTopOfMindNodeKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= TOP_OF_MIND_NODE_MAX_CHARS && NODE_KEY.test(value);
}

/** The link an agent opens for a node: `top-of-mind:<node>`. */
export function topOfMindNodeLink(node: string): string {
  return `${TOP_OF_MIND_LINK_PREFIX}${node}`;
}

const itemIdFor = (input: string): string => `tom_${createHash('sha256').update(input).digest('hex').slice(0, 20)}`;

/**
 * `tom_` + the first 20 hex characters of sha256: of `how\n<node>` for a how
 * node, of `<kind>\n<key>` for a rule or tool imported under a key, else of
 * `<kind>\n<observation>`. The same on every device, so re-pointing a node or a
 * keyed rule keeps its id, history and score.
 */
export function topOfMindItemId(kind: TopOfMindKind, observation: string): string {
  return itemIdFor(`${kind}\n${observation}`);
}

export function topOfMindHowItemId(node: string): string {
  return itemIdFor(`how\n${node}`);
}

export function topOfMindKeyedItemId(kind: TopOfMindKind, key: string): string {
  return itemIdFor(`${kind}\n${key}`);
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

/** A version-1 work_state marker. `how` is never written there, so a row that claims it is refused. */
function parseItem(fields: WorkStateFields): Omit<TopOfMindItem, 'firstMarkedAtEpoch'> | null {
  const itemId = text(fields.item_id, 64);
  const observation = fields.observation;
  const markedAtEpoch = finite(fields.marked_at_epoch);
  if (!itemId || !isOneOf(TOP_OF_MIND_KINDS, fields.kind) || fields.kind === 'how' || !isObservationDocId(observation)
    || !isOneOf(TOP_OF_MIND_STATUSES, fields.status) || !isOneOf(TOP_OF_MIND_SET_BY, fields.set_by)
    || markedAtEpoch === null) return null;
  const line = text(fields.text, TOP_OF_MIND_TEXT_MAX_CHARS);
  if (!line) return null;
  return {
    itemId, kind: fields.kind, observation, text: line,
    skill: text(fields.skill, TOP_OF_MIND_SKILL_MAX_CHARS), ruleId: text(fields.rule_id, RULE_ID_MAX_CHARS),
    status: fields.status, setBy: fields.set_by, markedAtEpoch,
    node: null, parent: null, links: [], sources: [], key: null, title: null, narrative: null, importStamp: null, markObservationId: null,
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

/** Every valid entry, once each: a node's links and sources are never cut to a count. */
const stringList = (value: unknown, valid: (entry: string) => boolean): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((entry): entry is string => typeof entry === 'string' && valid(entry)))] : [];

/** The `cmem_tom_v1` record a top-of-mind observation carries, as stored. */
export interface TopOfMindObservationRecord {
  v: 1;
  event: TopOfMindObservationEvent;
  event_id: string;
  at_epoch: number;
  item_id?: string;
  kind?: TopOfMindKind;
  status?: TopOfMindStatus;
  set_by?: TopOfMindSetBy;
  text?: string;
  title?: string | null;
  skill?: string | null;
  rule_id?: string | null;
  node?: string | null;
  parent?: string | null;
  links?: string[];
  target?: string | null;
  sources?: string[];
  key?: string | null;
  import?: TopOfMindImportStamp | null;
  /** Written when a write sets it; a write without it (an older version's, too) leaves it as it was. */
  pinned?: boolean;
  /** As `pinned`: a write without it leaves the dates as they were. */
  dates?: string[];
  job?: string;
  /** A layer 3 run record, or what a learned how node came from (top-of-mind/layer3.ts). */
  layer3?: TopOfMindLayer3Record;
  content_session_id?: string | null;
  prompt_number?: number | null;
  source_project?: string | null;
  platform_source?: string | null;
}

/**
 * How a layer 3 step ended (the run record's `outcome`): `reobserved` when the
 * miss's turn was handed to the memory observer; then `learned` (the observer
 * wrote an observation, now a learned node), `nothing_found` (it wrote none)
 * or `failed` (its answer was lost, or the node could not be saved);
 * `turned_off_sources` when a learned node's sources were all deleted.
 * `turned_off_cap` is only read: builds before the learned-node cap was
 * removed wrote it, and nothing writes it now.
 */
export const TOP_OF_MIND_LAYER3_OUTCOMES = ['reobserved', 'learned', 'nothing_found', 'failed', 'turned_off_cap', 'turned_off_sources'] as const;
export type TopOfMindLayer3Outcome = typeof TOP_OF_MIND_LAYER3_OUTCOMES[number];

/**
 * The `layer3` field. On a run record (event `layer3`): what the step did. On a
 * learned how node's mark: the misses and archived events it came from. Local
 * ids (events, turns, the tool use) mean something only on the device that wrote them.
 */
export interface TopOfMindLayer3Record {
  /** The job the miss named. Run records only. */
  job?: string;
  /** The job's group key (topOfMindJobKey). */
  key?: string;
  outcome?: TopOfMindLayer3Outcome;
  /** Every miss event on this device with this job's key. */
  miss_event_ids?: string[];
  /** The re-observation's tool use id in the observer's queue (`top-of-mind-layer3:<key>:<miss event id>`). */
  tool_use_id?: string;
  /** The session the re-observation was filed under (reobserved records). */
  content_session_id?: string;
  platform_source?: string;
  /** Archived events (transcript_events ids on the writing device) handed to the observer. */
  source_event_ids?: number[];
  /** The archived turns those events belong to, on the writing device. */
  source_turns?: Array<{ session_db_id: number; prompt_number: number }>;
  /** The learned node's item id (run records of a learned or turned-off node). */
  learned_item_id?: string | null;
}

export interface TopOfMindObservationRow { id: number; metadata: string | null; narrative: string | null; created_at_epoch: number }

type ParsedObservation =
  | { type: 'item'; item: Omit<TopOfMindItem, 'firstMarkedAtEpoch'>; event: TopOfMindEvent | null }
  | { type: 'miss'; miss: TopOfMindMiss };

/** The record of one top-of-mind observation, or null when it is not one this version reads. */
export function readTopOfMindRecord(metadata: string | null): TopOfMindObservationRecord | null {
  if (!metadata) return null;
  try {
    const parsed = JSON.parse(metadata) as Record<string, unknown> | null;
    const record = parsed && typeof parsed === 'object' ? parsed[TOP_OF_MIND_METADATA_KEY] as TopOfMindObservationRecord | undefined : undefined;
    if (!record || typeof record !== 'object' || record.v !== 1 || !isOneOf(TOP_OF_MIND_OBSERVATION_EVENTS, record.event)) return null;
    return record;
  } catch {
    // [ANTI-PATTERN IGNORED]: metadata that is not JSON is not a top-of-mind record; the fold skips it.
    return null;
  }
}

function parseObservation(row: TopOfMindObservationRow): ParsedObservation | null {
  const record = readTopOfMindRecord(row.metadata);
  if (!record) return null;
  const eventId = text(record.event_id, 64);
  const atEpoch = finite(record.at_epoch) ?? finite(row.created_at_epoch);
  if (!eventId || atEpoch === null) return null;
  // A layer 3 run record is timeline only: no item, no score.
  if (record.event === 'layer3') return null;
  if (record.event === 'miss') {
    const job = text(record.job, TOP_OF_MIND_MISS_JOB_MAX_CHARS);
    if (!job) return null;
    return { type: 'miss', miss: {
      eventId, observationId: row.id, job, atEpoch,
      contentSessionId: text(record.content_session_id, EVENT_TEXT_MAX_CHARS),
      promptNumber: finite(record.prompt_number),
      sourceProject: text(record.source_project, EVENT_TEXT_MAX_CHARS),
      platformSource: text(record.platform_source, EVENT_TEXT_MAX_CHARS),
    } };
  }
  const itemId = text(record.item_id, 64);
  const line = text(record.text, TOP_OF_MIND_TEXT_MAX_CHARS);
  if (!itemId || !line || !isOneOf(TOP_OF_MIND_KINDS, record.kind) || !isOneOf(TOP_OF_MIND_STATUSES, record.status)
    || !isOneOf(TOP_OF_MIND_SET_BY, record.set_by)) return null;
  const node = isTopOfMindNodeKey(record.node) ? record.node : null;
  if (record.kind === 'how' && !node) return null;
  const target = isObservationDocId(record.target) ? record.target : null;
  const stampVersion = finite(record.import?.version);
  const stamp = record.import && typeof record.import === 'object' && typeof record.import.graph === 'string'
    && typeof record.import.hash === 'string' && stampVersion !== null
    ? { graph: record.import.graph, version: stampVersion, hash: record.import.hash } : null;
  // The narrative is the line, then a blank line, then the longer words (markTopOfMind's layout).
  const fullNarrative = typeof row.narrative === 'string' ? row.narrative : '';
  const longer = fullNarrative.startsWith(`${line}\n\n`) ? fullNarrative.slice(line.length + 2) : null;
  const item: Omit<TopOfMindItem, 'firstMarkedAtEpoch'> = {
    itemId, kind: record.kind, observation: target, text: line,
    skill: text(record.skill, TOP_OF_MIND_SKILL_MAX_CHARS), ruleId: text(record.rule_id, RULE_ID_MAX_CHARS),
    status: record.status, setBy: record.set_by, markedAtEpoch: atEpoch,
    node, parent: isTopOfMindNodeKey(record.parent) ? record.parent : null,
    links: stringList(record.links, isTopOfMindNodeKey),
    sources: stringList(record.sources, isObservationDocId),
    key: text(record.key, TOP_OF_MIND_NODE_MAX_CHARS), title: text(record.title, TITLE_MAX_CHARS),
    narrative: text(longer, TOP_OF_MIND_NARRATIVE_MAX_CHARS), importStamp: stamp, markObservationId: row.id,
    // Left out, not false, when the record has none: the fold then keeps what an earlier write set.
    ...(typeof record.pinned === 'boolean' ? { pinned: record.pinned } : {}),
    ...(Array.isArray(record.dates) ? { dates: stringList(record.dates, isTopOfMindDate) } : {}),
  };
  const event: TopOfMindEvent | null = record.event === 'repeat' || record.event === 'correction'
    ? {
      eventId, itemId, event: record.event, atEpoch, readId: null, position: null,
      contentSessionId: null, sourceProject: null, platformSource: null, agentId: null,
    }
    : null;
  return { type: 'item', item, event };
}

/** The events that write an item: what a read of the items alone needs. Misses and layer 3 run records add none. */
export const TOP_OF_MIND_ITEM_OBSERVATION_EVENTS: readonly TopOfMindObservationEvent[] = ['mark', 'repeat', 'correction'];

/** A row's `cmem_tom_v1` value at `path`, in SQL. CASE keeps json_extract off a row whose metadata is not JSON. */
export const topOfMindRecordSql = (path: string, column = 'metadata'): string =>
  `CASE WHEN json_valid(${column}) THEN json_extract(${column}, '$.${TOP_OF_MIND_METADATA_KEY}${path ? `.${path}` : ''}') END`;

/**
 * Every top-of-mind observation on this device after `afterId`, in arrival
 * order (local id). With `events`, only rows of those events: a read of the
 * items alone leaves misses and layer 3 run records in SQLite, so the
 * per-prompt check does not grow with them.
 */
export function readTopOfMindObservationRows(db: Database, afterId = 0, events?: readonly TopOfMindObservationEvent[]): TopOfMindObservationRow[] {
  const filter = events ? `AND ${topOfMindRecordSql('event')} IN (SELECT value FROM json_each(?))` : '';
  return db.prepare(`
    SELECT id, metadata, narrative, created_at_epoch FROM observations
    WHERE project = ? AND type = ? AND id > ? ${filter}
    ORDER BY id
  `).all(TOP_OF_MIND_PROJECT, TOP_OF_MIND_OBSERVATION_TYPE, afterId, ...(events ? [JSON.stringify(events)] : [])) as TopOfMindObservationRow[];
}

/** One observation row's item write, or null for a miss or a row this version doesn't read. */
export function topOfMindItemFromObservation(row: TopOfMindObservationRow): Omit<TopOfMindItem, 'firstMarkedAtEpoch'> | null {
  const parsed = parseObservation(row);
  return parsed?.type === 'item' ? parsed.item : null;
}

/** One version-1 work_state marker row, or null. */
export function topOfMindItemFromWorkState(fields: WorkStateFields): Omit<TopOfMindItem, 'firstMarkedAtEpoch'> | null {
  return parseItem(fields);
}

interface Fold {
  items: TopOfMindItem[];
  /** Repeats and corrections written as observations. */
  observationEvents: TopOfMindEvent[];
  misses: TopOfMindMiss[];
}

/**
 * Fold both stores by item id: version-1 work_state markers and top-of-mind
 * observations, ordered by write time (work_state rows first on a tie, since
 * they are the older format). The latest write per item wins; the first one
 * keeps the marking time. A pin and dates stay until a write names them, so a
 * repeat from a version that doesn't know them can't take them away.
 */
function foldTopOfMind(db: Database, localDeviceId: string, withMisses = false): Fold {
  const writes: Array<{ at: number; item: Omit<TopOfMindItem, 'firstMarkedAtEpoch'> }> = [];
  for (const entry of getWorkStateEntries(db, [TOP_OF_MIND_PROJECT], TOP_OF_MIND_ITEMS_LIST, localDeviceId)) {
    const parsed = parseItem(entry.fields);
    if (parsed) writes.push({ at: parsed.markedAtEpoch, item: parsed });
  }
  const observationEvents: TopOfMindEvent[] = [];
  const misses: TopOfMindMiss[] = [];
  const seenEvents = new Set<string>();
  for (const row of readTopOfMindObservationRows(db, 0, withMisses ? undefined : TOP_OF_MIND_ITEM_OBSERVATION_EVENTS)) {
    const parsed = parseObservation(row);
    if (!parsed) continue;
    if (parsed.type === 'miss') {
      if (!seenEvents.has(parsed.miss.eventId)) misses.push(parsed.miss);
      seenEvents.add(parsed.miss.eventId);
      continue;
    }
    writes.push({ at: parsed.item.markedAtEpoch, item: parsed.item });
    if (parsed.event && !seenEvents.has(parsed.event.eventId)) observationEvents.push(parsed.event);
    if (parsed.event) seenEvents.add(parsed.event.eventId);
  }
  // A stable sort keeps each store's own order on equal times.
  writes.sort((a, b) => a.at - b.at);
  const items = new Map<string, TopOfMindItem>();
  for (const { item } of writes) {
    const earlier = items.get(item.itemId);
    items.set(item.itemId, {
      ...item, firstMarkedAtEpoch: earlier?.firstMarkedAtEpoch ?? item.markedAtEpoch,
      pinned: item.pinned ?? earlier?.pinned ?? false, dates: item.dates ?? earlier?.dates ?? [],
    });
  }
  return { items: [...items.values()], observationEvents, misses };
}

/**
 * Every marker (the latest write per item_id) and every event, read from this
 * device's records and the ones pulled from other devices and cmem.ai.
 */
export function readTopOfMind(db: Database, localDeviceId = ''): { items: TopOfMindItem[]; events: TopOfMindEvent[]; misses: TopOfMindMiss[] } {
  const fold = foldTopOfMind(db, localDeviceId, true);
  const events: TopOfMindEvent[] = [];
  const seen = new Set<string>();
  for (const entry of getWorkStateEntries(db, [TOP_OF_MIND_PROJECT], TOP_OF_MIND_EVENTS_LIST, localDeviceId)) {
    const parsed = parseEvent(entry.fields);
    if (parsed && !seen.has(parsed.eventId)) { events.push(parsed); seen.add(parsed.eventId); }
  }
  for (const event of fold.observationEvents) if (!seen.has(event.eventId)) { events.push(event); seen.add(event.eventId); }
  return { items: fold.items, events, misses: fold.misses };
}

/** Every marker: the latest write per item_id, with the first write's marking time. */
export function readTopOfMindItems(db: Database, localDeviceId = ''): TopOfMindItem[] {
  return foldTopOfMind(db, localDeviceId).items;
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
  const seen = new Set<string>();
  for (const row of rows) {
    try {
      const parsed = parseEvent(JSON.parse(row.fields) as WorkStateFields);
      if (parsed && !seen.has(parsed.eventId)) { events.push(parsed); seen.add(parsed.eventId); }
    } catch {
      // [ANTI-PATTERN IGNORED]: json_valid already passed; an unreadable row counts for nothing, as in the fold.
    }
  }
  const fold = foldTopOfMind(db, localDeviceId);
  for (const event of fold.observationEvents) if (!seen.has(event.eventId)) { events.push(event); seen.add(event.eventId); }
  return { items: fold.items, events };
}

const ageWeight = (nowEpoch: number, atEpoch: number): number =>
  Math.max((nowEpoch - atEpoch) / MS_PER_DAY, MIN_AGE_DAYS) ** -ACT_R_DECAY;

/**
 * ACT-R base level, decay 0.5 (the same decay as src/services/reinforcement):
 * the marking itself and each repeat and open add age^−0.5, each correction
 * takes it away, `shown` and `miss` add nothing. Each date it came up before it
 * was marked adds the same as a repeat then. Age is in days, floored at one hour.
 */
export function topOfMindScore(
  item: Pick<TopOfMindItem, 'itemId' | 'firstMarkedAtEpoch' | 'dates'>,
  events: readonly TopOfMindEvent[],
  nowEpoch: number,
): number {
  let score = ageWeight(nowEpoch, item.firstMarkedAtEpoch);
  for (const date of item.dates ?? []) {
    const atEpoch = topOfMindDateEpoch(date, nowEpoch);
    if (atEpoch !== null) score += ageWeight(nowEpoch, atEpoch);
  }
  for (const event of events) {
    if (event.itemId !== item.itemId) continue;
    const weight = EVENT_WEIGHT[event.event];
    if (weight !== 0) score += weight * ageWeight(nowEpoch, event.atEpoch);
  }
  return score;
}

function scoreAll(
  items: readonly TopOfMindItem[],
  events: readonly TopOfMindEvent[],
  nowEpoch: number,
): { scored: RankedTopOfMindItem[]; newestPositive: Map<string, number> } {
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
  return {
    scored: items.filter(item => item.status === 'on')
      .map(item => ({ ...item, score: topOfMindScore(item, byItem.get(item.itemId) ?? [], nowEpoch) })),
    newestPositive,
  };
}

/** Pinned first, then the highest score. Equal how nodes go by key, so a graph no one has used yet reads in a steady order. */
const byRank = (newestPositive: Map<string, number>) => (a: RankedTopOfMindItem, b: RankedTopOfMindItem): number =>
  Number(b.pinned ?? false) - Number(a.pinned ?? false)
  || b.score - a.score
  || (newestPositive.get(b.itemId) ?? 0) - (newestPositive.get(a.itemId) ?? 0)
  || (a.kind === 'how' && b.kind === 'how' && a.node! !== b.node! ? a.node! < b.node! ? -1 : 1 : 0)
  || (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);

/**
 * Top of mind's rules and tools: every one that is on, pinned ones first, then
 * the highest score, ties by the newest positive event, then item_id. The score orders them and
 * never removes one: a corrected rule sinks, an old one fades, and both are
 * still asked about. Only the off switch takes an item out. How nodes are
 * ranked apart (rankTopOfMindHowNodes).
 */
export function rankTopOfMind(
  items: readonly TopOfMindItem[],
  events: readonly TopOfMindEvent[],
  nowEpoch: number,
): RankedTopOfMindItem[] {
  const { scored, newestPositive } = scoreAll(items.filter(item => item.kind !== 'how'), events, nowEpoch);
  return scored.sort(byRank(newestPositive));
}

/** Every how node that is on, scored, pinned ones first and then the highest, never cut by score or count ("the top nodes are always in top of mind"). */
export function rankTopOfMindHowNodes(
  items: readonly TopOfMindItem[],
  events: readonly TopOfMindEvent[],
  nowEpoch: number,
): RankedTopOfMindItem[] {
  const { scored, newestPositive } = scoreAll(items.filter(item => item.kind === 'how'), events, nowEpoch);
  return scored.sort(byRank(newestPositive));
}

/** The worker's store, as far as top of mind writes through it (SessionStore fits). */
export interface TopOfMindStore {
  db: Database;
  appendWorkStateEntry(entry: { project: string; listName: string; fields: WorkStateFields; createdAtEpoch?: number }): number;
  getLocalSyncDeviceId(): string;
  getOrCreateManualSession(project: string, platformSource?: string): string;
  storeObservations(
    memorySessionId: string,
    project: string,
    observations: Array<{
      type: string; title: string | null; subtitle: string | null; facts: string[]; narrative: string | null;
      concepts: string[]; files_read: string[]; files_modified: string[]; metadata?: string | null;
    }>,
    summary: null,
    promptNumber?: number,
    discoveryTokens?: number,
    overrideTimestampEpoch?: number,
    generatedByModel?: string,
    options?: { skipTitleDedup?: boolean; sourceEventKey?: string },
  ): { observationIds: number[] };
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

/** Append `shown` and `open` events to the work_state timeline, one row each. Returns how many were written. */
export function appendTopOfMindEvents(
  store: Pick<TopOfMindStore, 'appendWorkStateEntry'>,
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

/**
 * Write one top-of-mind observation: one new row under the project's manual
 * session, through the batch store with the write's own event id as its
 * source-event key. The key makes the stored hash unique per write, so two
 * identical repeats stay two rows (here and on every device, since the hash
 * travels with the row), and `skipTitleDedup` keeps the title merge away. No
 * export hook runs: top-of-mind records are not memories to export. Returns the
 * local id, or null when the store kept nothing.
 */
export function writeTopOfMindObservation(
  store: Pick<TopOfMindStore, 'getOrCreateManualSession' | 'storeObservations'>,
  record: TopOfMindObservationRecord,
  words: { title: string; narrative: string },
  options: { promptNumber?: number } = {},
): number | null {
  const sessionId = store.getOrCreateManualSession(TOP_OF_MIND_PROJECT);
  const result = store.storeObservations(sessionId, TOP_OF_MIND_PROJECT, [{
    type: TOP_OF_MIND_OBSERVATION_TYPE,
    title: words.title.replace(/\s+/g, ' ').trim().slice(0, 200),
    subtitle: null,
    facts: [],
    narrative: words.narrative,
    concepts: [],
    files_read: [],
    files_modified: [],
    metadata: JSON.stringify({ [TOP_OF_MIND_METADATA_KEY]: record }),
  }], null, options.promptNumber, 0, record.at_epoch, undefined, { skipTitleDedup: true, sourceEventKey: record.event_id });
  return result.observationIds[0] ?? null;
}

export interface TopOfMindMarkInput {
  /** The target: `observation:<43>`, or a local observation id (a number or its digits). Optional for a how node or a keyed item. */
  observation?: string | number | null;
  kind: TopOfMindKind;
  /** One line. A how node with no line of its own uses its title. */
  text: string;
  skill?: string | null;
  status?: TopOfMindStatus;
  /** For an item already marked and on: repeat (default) or correction. `mark` records an update that is neither. */
  event?: typeof TOP_OF_MIND_MARK_EVENTS[number] | 'mark';
  setBy?: TopOfMindSetBy;
  ruleId?: string | null;
  node?: string | null;
  parent?: string | null;
  links?: string[] | null;
  sources?: string[] | null;
  key?: string | null;
  title?: string | null;
  narrative?: string | null;
  importStamp?: TopOfMindImportStamp | null;
  /** Always keep it up, or stop. Leave it out to change nothing. Setting it is not a repeat. */
  pinned?: boolean;
  /** Every date it came up before it was marked (dates.ts); replaces the ones it has. Leave it out to change nothing. */
  dates?: string[];
  /** What a learned how node came from. Only layer 3 passes it; any later write leaves it out. */
  layer3?: TopOfMindLayer3Record | null;
}

export type TopOfMindMarkResult =
  | { ok: true; item: TopOfMindItem; created: boolean; event: TopOfMindEventKind | null; observationId: number | null }
  | { ok: false; error: string };

/** The stable doc id the input names, or why there is none. */
export function resolveObservationDocId(
  store: Pick<TopOfMindStore, 'db' | 'getLocalSyncDeviceId'>,
  observation: string | number,
): { ok: true; docId: string } | { ok: false; error: string } {
  if (typeof observation === 'string' && OBSERVATION_DOC_ID.test(observation)) return { ok: true, docId: observation };
  const localId = typeof observation === 'number' ? observation
    // Search, timeline and get_observations print a local id as #123.
    : /^\s*#?\d+\s*$/.test(observation) ? Number(observation.trim().replace('#', '')) : NaN;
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

/** True when making `node` a child of `parent` would put it under itself. */
function wouldCycle(items: readonly TopOfMindItem[], node: string, parent: string | null): boolean {
  if (!parent) return false;
  const parentOf = new Map<string, string | null>();
  for (const item of items) if (item.kind === 'how' && item.node) parentOf.set(item.node, item.parent ?? null);
  parentOf.set(node, parent);
  const seen = new Set<string>();
  let at: string | null = parent;
  while (at) {
    if (at === node || seen.has(at)) return true;
    seen.add(at);
    at = parentOf.get(at) ?? null;
  }
  return false;
}

const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
  JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/**
 * Mark an item: write one top-of-mind observation. When the item already
 * exists and stays on, the write is also a repeat (or the correction asked
 * for). A rule or tool names its target observation (or an import key); a how
 * node names its key, and may name a parent, links and sources. A cycle in the
 * parents is refused.
 */
export function markTopOfMind(store: TopOfMindStore, input: TopOfMindMarkInput, nowEpoch = Date.now()): TopOfMindMarkResult {
  if (!isOneOf(TOP_OF_MIND_KINDS, input.kind)) return { ok: false, error: `kind must be one of ${TOP_OF_MIND_KINDS.join(', ')}.` };
  const node = input.node === undefined || input.node === null || input.node === '' ? null : input.node;
  if (node !== null && !isTopOfMindNodeKey(node)) {
    return { ok: false, error: 'node must be lower-case words joined by -, with levels joined by / (for example publish-a-blog-post/newsletter).' };
  }
  if (input.kind === 'how' && !node) return { ok: false, error: 'A how node needs its node key.' };
  // undefined keeps the parent an item has; null (or '') makes it a top node.
  const parent = input.parent === undefined ? undefined : input.parent === null || input.parent === '' ? null : input.parent;
  if (parent && !isTopOfMindNodeKey(parent)) return { ok: false, error: 'parent must be a node key.' };
  const key = nullable(input.key ?? null, TOP_OF_MIND_NODE_MAX_CHARS);
  let target: string | null = null;
  if (input.observation !== undefined && input.observation !== null && input.observation !== '') {
    const resolved = resolveObservationDocId(store, input.observation);
    if (!resolved.ok) return resolved;
    target = resolved.docId;
  }
  if (input.kind !== 'how' && !target && !key) {
    return { ok: false, error: 'A rule or tool needs the observation it marks (observation:<43> or a local id).' };
  }
  if (input.dates && !input.dates.every(isTopOfMindDate)) return { ok: false, error: 'dates must be days, months or years, like 2006-04-09, 2006-04 or 2006.' };
  const title = nullable(input.title ?? null, TITLE_MAX_CHARS);
  const itemId = input.kind === 'how' ? topOfMindHowItemId(node!) : key ? topOfMindKeyedItemId(input.kind, key) : topOfMindItemId(input.kind, target!);
  const items = readTopOfMindItems(store.db, store.getLocalSyncDeviceId());
  const existing = items.find(item => item.itemId === itemId) ?? null;
  // Pinning or repeating an item without its words leaves its words alone.
  const line = topOfMindLine(input.text || (existing?.text ?? (input.kind === 'how' ? title ?? node! : '')));
  if (!line) return { ok: false, error: 'text must say the rule, what the tool is for, or the step, in one line.' };
  const nextParent = parent === undefined ? existing?.parent ?? null : parent;
  if (input.kind === 'how' && wouldCycle(items, node!, nextParent)) {
    return { ok: false, error: `${node} cannot sit under ${nextParent}: that puts it under itself.` };
  }
  // Letting go of an item that is off doesn't turn it on.
  const status = input.status ?? (input.pinned === false && existing ? existing.status : 'on');
  const skill = input.skill === undefined ? existing?.skill ?? null : nullable(input.skill?.replace(/\s+/g, ' '), TOP_OF_MIND_SKILL_MAX_CHARS);
  const ruleId = input.ruleId === undefined ? existing?.ruleId ?? null : nullable(input.ruleId, RULE_ID_MAX_CHARS);
  const links = input.links === undefined || input.links === null ? existing?.links ?? [] : stringList(input.links, isTopOfMindNodeKey);
  const sources = input.sources === undefined || input.sources === null ? existing?.sources ?? [] : stringList(input.sources, isObservationDocId);
  const narrative = input.narrative === undefined ? existing?.narrative ?? null : nullable(input.narrative, TOP_OF_MIND_NARRATIVE_MAX_CHARS);
  const setBy = input.setBy ?? 'agent';
  const nextTarget = target ?? existing?.observation ?? null;
  const nextNode = input.node === undefined ? existing?.node ?? null : node;
  const nextTitle = input.title === undefined ? existing?.title ?? null : title;
  const importStamp = input.importStamp === undefined ? existing?.importStamp ?? null : input.importStamp;
  const dates = input.dates && [...new Set(input.dates)].sort();
  // "Always keep this up" is said about the list, not a use of the item, so it's no repeat unless the caller says so.
  const onlyPins = input.pinned !== undefined && input.event === undefined;
  const repeat = existing !== null && existing.status === 'on' && status === 'on' && input.event !== 'mark' && !onlyPins;
  const event: TopOfMindObservationEvent = repeat ? input.event === 'correction' ? 'correction' : 'repeat' : 'mark';
  const record: TopOfMindObservationRecord = {
    v: 1, event, event_id: randomUUID(), at_epoch: nowEpoch,
    item_id: itemId, kind: input.kind, status, set_by: setBy, text: line, title: nextTitle, skill, rule_id: ruleId,
    node: nextNode, parent: input.kind === 'how' ? nextParent : null, links, target: nextTarget, sources,
    key: key ?? existing?.key ?? null, import: importStamp,
    ...(input.pinned === undefined ? {} : { pinned: input.pinned }), ...(dates ? { dates } : {}),
    ...(input.layer3 ? { layer3: input.layer3 } : {}),
  };
  const label = nextNode ?? line.split(' ').slice(0, 8).join(' ');
  const observationId = writeTopOfMindObservation(store, record, {
    title: `Top of mind: ${event} ${input.kind} ${label}`,
    narrative: narrative ? `${line}\n\n${narrative}` : line,
  });
  return {
    ok: true,
    created: existing === null,
    event: event === 'mark' ? null : event,
    observationId,
    item: {
      itemId, kind: input.kind, observation: nextTarget, text: line, skill, ruleId, status, setBy,
      markedAtEpoch: nowEpoch, firstMarkedAtEpoch: existing?.firstMarkedAtEpoch ?? nowEpoch,
      node: nextNode, parent: input.kind === 'how' ? nextParent : null, links, sources, key: record.key ?? null,
      title: nextTitle, narrative, importStamp, markObservationId: observationId,
      pinned: input.pinned ?? existing?.pinned ?? false, dates: dates ?? existing?.dates ?? [],
    },
  };
}

/** True when a write would change nothing an agent or the corpus sees. */
export function sameTopOfMindState(item: TopOfMindItem, next: {
  text: string; status: TopOfMindStatus; title?: string | null; skill?: string | null; node?: string | null; parent?: string | null;
  links?: string[]; sources?: string[]; narrative?: string | null; observation?: string | null; importHash?: string | null;
  pinned?: boolean; dates?: string[];
}): boolean {
  return item.text === next.text && item.status === next.status && (item.title ?? null) === (next.title ?? null)
    && (item.skill ?? null) === (next.skill ?? null) && (item.node ?? null) === (next.node ?? null)
    && (item.parent ?? null) === (next.parent ?? null) && sameList(item.links, next.links) && sameList(item.sources, next.sources)
    && (item.narrative ?? null) === (next.narrative ?? null) && (item.observation ?? null) === (next.observation ?? null)
    && (next.pinned === undefined || (item.pinned ?? false) === next.pinned) && (next.dates === undefined || sameList(item.dates, next.dates))
    && (next.importHash === undefined || (item.importStamp?.hash ?? null) === next.importHash);
}

export interface TopOfMindMissInput {
  job: string;
  contentSessionId?: string | null;
  promptNumber?: number | null;
  sourceProject?: string | null;
  platformSource?: string | null;
}

/**
 * Record a miss: a prompt asked for a job no how node covers. One new
 * observation, the job in a few words; layer 3 learns from these later. The
 * prompt itself is never stored here.
 */
export function appendTopOfMindMiss(
  store: Pick<TopOfMindStore, 'getOrCreateManualSession' | 'storeObservations'>,
  input: TopOfMindMissInput,
  nowEpoch = Date.now(),
): number | null {
  const job = topOfMindLine(input.job).slice(0, TOP_OF_MIND_MISS_JOB_MAX_CHARS);
  if (!job) return null;
  const promptNumber = typeof input.promptNumber === 'number' && Number.isSafeInteger(input.promptNumber) && input.promptNumber > 0
    ? input.promptNumber : null;
  const record: TopOfMindObservationRecord = {
    v: 1, event: 'miss', event_id: randomUUID(), at_epoch: nowEpoch, job,
    content_session_id: nullable(input.contentSessionId), prompt_number: promptNumber,
    source_project: nullable(input.sourceProject), platform_source: nullable(input.platformSource),
  };
  return writeTopOfMindObservation(store, record, {
    title: `Top of mind: miss ${job}`,
    narrative: `A prompt asked for a job no how-to node covers: ${job}`,
  }, promptNumber === null ? {} : { promptNumber });
}

/**
 * The `open` events for observations an agent just opened in full: one per
 * opened observation that is a marked item's target, or the observation that
 * holds an item's latest write (a `top-of-mind:` link), with status on.
 * `opened` is the answer's order (position), local ids. Returns the events written.
 */
export function recordTopOfMindOpens(
  store: Pick<TopOfMindStore, 'db' | 'appendWorkStateEntry' | 'getLocalSyncDeviceId'>,
  opened: readonly number[],
  context: Omit<TopOfMindEventContext, 'position'> & { atEpoch?: number },
): number {
  if (opened.length === 0) return 0;
  const deviceId = store.getLocalSyncDeviceId();
  const items = readTopOfMindItems(store.db, deviceId);
  const marked = new Map<string, string[]>();
  const byMark = new Map<number, string[]>();
  for (const item of items) {
    if (item.status !== 'on') continue;
    if (item.observation) marked.set(item.observation, [...(marked.get(item.observation) ?? []), item.itemId]);
    if (item.markObservationId) byMark.set(item.markObservationId, [...(byMark.get(item.markObservationId) ?? []), item.itemId]);
  }
  if (marked.size === 0 && byMark.size === 0) return 0;
  const events: Array<{ itemId: string; event: TopOfMindEventKind; context: TopOfMindEventContext }> = [];
  opened.forEach((localId, position) => {
    const docId = marked.size > 0 ? observationDocIdForLocalId(store.db, localId, deviceId) : null;
    const itemIds = new Set([...(docId ? marked.get(docId) ?? [] : []), ...(byMark.get(localId) ?? [])]);
    for (const itemId of itemIds) events.push({ itemId, event: 'open', context: { ...context, position } });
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
  store: Pick<TopOfMindStore, 'db' | 'appendWorkStateEntry'>,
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

/** A how node's name for people: its title, else the last part of its key with spaces. */
export function topOfMindNodeTitle(item: Pick<TopOfMindItem, 'title' | 'node' | 'text'>): string {
  if (item.title) return item.title;
  const last = item.node?.split('/').pop();
  return last ? last.replace(/-/g, ' ') : item.text;
}

/**
 * Top of mind as a listing an agent reads: the how-to graph as a tree (top
 * nodes, children indented, `→` for a step that points to another node), then
 * the ranked rules and tools with score, kind, text, steps and both ids. Both
 * lists come ranked, and every level of the tree keeps that order.
 */
export function formatTopOfMindListing(ranked: readonly RankedTopOfMindItem[], howNodes: readonly RankedTopOfMindItem[] = []): string {
  if (ranked.length === 0 && howNodes.length === 0) return 'Top of mind is empty.';
  const lines: string[] = [];
  if (howNodes.length > 0) {
    lines.push('How-to graph (open a node with get_observations and its top-of-mind: link):');
    const byNode = new Map(howNodes.map(item => [item.node!, item]));
    const children = new Map<string, RankedTopOfMindItem[]>();
    const tops: RankedTopOfMindItem[] = [];
    for (const item of howNodes) {
      if (item.parent && byNode.has(item.parent)) children.set(item.parent, [...(children.get(item.parent) ?? []), item]);
      else tops.push(item);
    }
    const walk = (item: RankedTopOfMindItem, depth: number, path: Set<string>): void => {
      const indent = '  '.repeat(depth);
      const words = item.text === topOfMindNodeTitle(item) ? '' : `: ${item.text}`;
      lines.push(`${indent}- ${topOfMindNodeTitle(item)}${words} (${topOfMindNodeLink(item.node!)})${item.pinned ? ' · always kept up' : ''}`);
      for (const link of item.links ?? []) lines.push(`${indent}  → ${topOfMindNodeLink(link)}`);
      if (path.has(item.node!)) return;
      const next = new Set(path).add(item.node!);
      for (const child of children.get(item.node!) ?? []) walk(child, depth + 1, next);
    };
    for (const top of tops) walk(top, 0, new Set());
  }
  if (ranked.length > 0) {
    if (lines.length > 0) lines.push('');
    lines.push('Top of mind, highest first:');
    ranked.forEach((item, index) => {
      const ids = [`item ${item.itemId}`, item.observation ?? (item.key ? `key ${item.key}` : null)].filter(Boolean).join(' · ');
      lines.push(`${index + 1}. [${item.kind}] ${item.text}`);
      lines.push(`   score ${item.score.toFixed(3)}${item.pinned ? ' · always kept up' : ''} · ${ids}${item.node ? ` · under ${topOfMindNodeLink(item.node)}` : ''}${item.skill ? ` · steps: ${item.skill}` : ''}`);
    });
  }
  return lines.join('\n');
}
