// SPDX-License-Identifier: Apache-2.0
/**
 * Layer 3 of top of mind (docs/architecture/top-of-mind.md, "Layer 3"): when
 * a prompt asked for a job no how node covers, the memory observer that is
 * already running re-observes the work and writes the observation. After the
 * turn, layer 3 reads one page of the archive (the missed turn's assistant
 * replies and tool events first, then earlier turns that match the job's
 * words) and hands it to the observer as one tool event through the observer's
 * own ingest and queue (worker/http/shared.ts ingestObservation). The observer
 * writes its observation the way it writes every other one; once it has, that
 * observation becomes a learned how node the next question reads, pointing at
 * the observer's observation. Each step is a `layer3` record on the timeline.
 *
 * Layer 3 makes no model call of its own. The observer's provider, quota
 * cooldown, off switches and <private> rules apply as they do to every tool
 * event. Every real miss is handed over once (its tool use id names the miss);
 * the same miss, or the observer's own output, never starts another, and there
 * is no wait between misses of the same job.
 */
import { randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { hasTranscriptArchive, readArchivedTurn, searchArchivedEvents, type ArchiveEvent } from '../sqlite/transcript-archive.js';
import { getToolUseObservations, type ToolUseObservationRow } from '../sqlite/tool-uses.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { redactSecrets } from '../telemetry/error-scrub.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import type { TopOfMindLayer3Decision } from '../telemetry/usage.js';
import { logger } from '../../utils/logger.js';
import {
  TOP_OF_MIND_NARRATIVE_MAX_CHARS, markTopOfMind, observationDocIdForLocalId, readTopOfMind, readTopOfMindItems, readTopOfMindRecord,
  topOfMindLine, writeTopOfMindObservation,
  type TopOfMindItem, type TopOfMindLayer3Record, type TopOfMindMiss, type TopOfMindStore,
} from './top-of-mind.js';
import {
  findTurnMiss, findTurnMisses, layer3RunListsMiss, learnedNodeKey, openReobservations, topOfMindJobKey,
} from './layer3-store.js';
import { isTopOfMindEnabled } from './ask.js';
import { isTranscriptArchiveEnabled } from '../../shared/archived-turn.js';
import { isTopOfMindReobservation, TOP_OF_MIND_REOBSERVE_ID_PREFIX, TOP_OF_MIND_REOBSERVE_TOOL } from '../../shared/top-of-mind-reobserve.js';
import { captureEvent } from '../telemetry/telemetry.js';
import { topOfMindLayer3Properties, type TopOfMindLayer3Telemetry } from '../telemetry/usage.js';

export { TOP_OF_MIND_REOBSERVE_TOOL };

/** At most this many archived events go to the observer (the page dreamFromArchive reads). */
export const LAYER3_MAX_EVENTS = 16;
/** At most this many characters of event text go to the observer. */
export const LAYER3_MAX_EVIDENCE_CHARS = 12_000;
/** One event's text is cut to this, so one long tool result cannot take the whole page. */
const LAYER3_MAX_EVENT_CHARS = 3_000;
/** An event cut below this many characters is left out: too little to observe. */
const LAYER3_MIN_EVENT_CHARS = 200;
/** Earlier archived turns searched for the job's words. */
const LAYER3_SEARCH_HITS = 5;
/** An earlier turn is read from this many events before the one the search matched, so a long turn's later step is on the page. */
const LAYER3_HIT_LEAD_EVENTS = 3;
/** At most this many of the observer's observations make up a learned node's notes. */
const LAYER3_MAX_NODE_OBSERVATIONS = 3;
/** At most this many learned nodes are on at once: every how node is in every question. */
export const LAYER3_MAX_LEARNED_NODES = 30;
/**
 * How far back the look for the observer's answers reads open hand-overs. It
 * bounds that read only: it never holds a miss back. An open hand-over is
 * closed as `failed` after a day (LAYER3_HANDOFF_MAX_MS), well inside it.
 */
export const LAYER3_OPEN_LOOKBACK_MS = 7 * 86_400_000;
/**
 * A re-observation the observer has neither answered nor written for by then
 * was lost with its queue (a worker restart): it is closed as `failed`, so a
 * new miss for the job may hand it over again.
 */
export const LAYER3_HANDOFF_MAX_MS = 86_400_000;

/** CLAUDE_MEM_TOP_OF_MIND_LAYER3: on unless set to 'false'. */
export function isLayer3Enabled(value: unknown): boolean {
  return String(value ?? 'true').trim().toLowerCase() !== 'false';
}

/** What the tool event tells the observer, beside the job. The events are data, as every tool event is. */
const LAYER3_NOTE = 'Asked for this job; no how-to note covered it. These are archived assistant replies and tool events of the turn that asked and of earlier turns that may have done it. If they show how the job was done, observe how.';

/** The turn a miss pointed to, as the trigger knows it. */
export interface Layer3Turn {
  sessionDbId: number;
  contentSessionId: string;
  promptNumber: number;
  platformSource: string;
}

/** One re-observation, as the observer's own ingest takes a tool event. */
export interface Layer3Reobservation {
  contentSessionId: string;
  platformSource: string;
  /** The missed turn: the observer's ingest files the event under this prompt number, never by time. */
  promptNumber: number;
  /** The session's checkout, so the observer's project exclusions apply; null when the session has none. */
  cwd: string | null;
  toolName: typeof TOP_OF_MIND_REOBSERVE_TOOL;
  toolUseId: string;
  toolInput: { job: string; note: string };
  toolResponse: { events: Array<{ eventId: number; promptNumber: number; role: string; toolName?: string; text: string }> };
}

/** What the observer's ingest answered: queued, or why it did not take the event (off, private, excluded, already observed...). */
export type Layer3Handoff = { queued: true } | { queued: false; reason: string };

export interface Layer3Deps {
  store: TopOfMindStore;
  /** The observer's own ingest and queue (the worker wires ingestObservation). */
  reobserve: (input: Layer3Reobservation) => Promise<Layer3Handoff>;
  now?: () => number;
}

export interface Layer3Result {
  outcome: TopOfMindLayer3Decision;
  evidenceEvents: number;
  evidenceChars: number;
  /** Records layer 3 wrote: the run record and any off marks. True means the corpus should catch up. */
  wrote: boolean;
  /** Off marks written before the run (deleted sources, the 30-node cap). */
  turnedOff: Array<'turned_off_sources' | 'turned_off_cap'>;
}

const writeRunRecord = (store: TopOfMindStore, layer3: TopOfMindLayer3Record, nowEpoch: number): number | null =>
  writeTopOfMindObservation(store, { v: 1, event: 'layer3', event_id: randomUUID(), at_epoch: nowEpoch, layer3 }, {
    title: `Top of mind: layer 3 ${layer3.outcome} ${layer3.job ?? ''}`,
    narrative: `Layer 3 ${String(layer3.outcome).replace(/_/g, ' ')}${layer3.job ? `: ${layer3.job}` : ''}`,
  });

/** Turn a learned node off, as layer 3 (never the owner's no), with its run record. */
function turnOff(store: TopOfMindStore, item: TopOfMindItem, outcome: 'turned_off_sources' | 'turned_off_cap', nowEpoch: number): void {
  markTopOfMind(store, { kind: 'how', node: item.node!, text: item.text, status: 'off', setBy: 'layer3', event: 'mark' }, nowEpoch);
  writeRunRecord(store, {
    job: item.title ?? item.text, key: item.key?.replace(/^layer3:/, '') ?? undefined, outcome,
    learned_item_id: item.itemId,
  }, nowEpoch);
}

const isLearned = (item: TopOfMindItem) => item.kind === 'how' && item.setBy === 'layer3' && !!item.node;

/**
 * Learned nodes this device wrote whose sources are all gone from its archive
 * (deleted sessions or prompts): each gets an `off` mark and a
 * `turned_off_sources` record, which sync, so every device drops it. No
 * observer work. A node any of whose events or turns is still archived stays on.
 */
export function checkLearnedSources(store: TopOfMindStore, nowEpoch = Date.now()): number {
  const db = store.db;
  if (!hasTranscriptArchive(db)) return 0;
  let off = 0;
  for (const item of readTopOfMindItems(db, store.getLocalSyncDeviceId())) {
    if (!isLearned(item) || item.status !== 'on' || !item.markObservationId) continue;
    const row = db.prepare('SELECT origin_device_id, metadata FROM observations WHERE id = ?')
      .get(item.markObservationId) as { origin_device_id: string | null; metadata: string | null } | null;
    if (!row || row.origin_device_id !== null) continue;
    const layer3 = readTopOfMindRecord(row.metadata)?.layer3;
    const events = Array.isArray(layer3?.source_event_ids) ? layer3!.source_event_ids.filter(Number.isSafeInteger) : [];
    const turns = Array.isArray(layer3?.source_turns) ? layer3!.source_turns : [];
    if (events.length === 0 && turns.length === 0) continue;
    const eventLeft = events.length > 0 && !!db.prepare(`SELECT 1 FROM transcript_events WHERE id IN (SELECT value FROM json_each(?)) LIMIT 1`)
      .get(JSON.stringify(events));
    const turnLeft = !eventLeft && turns.some(turn => !!db.prepare('SELECT 1 FROM transcript_events WHERE session_db_id = ? AND prompt_number = ? LIMIT 1')
      .get(turn.session_db_id, turn.prompt_number));
    if (eventLeft || turnLeft) continue;
    turnOff(store, item, 'turned_off_sources', nowEpoch);
    off++;
  }
  return off;
}

/** The learned node with the oldest last `shown` (its first marking when never shown): "time pushes it down". */
function oldestShownLearned(db: Database, deviceId: string, learned: TopOfMindItem[]): TopOfMindItem | null {
  const lastShown = new Map<string, number>();
  for (const event of readTopOfMind(db, deviceId).events) {
    if (event.event === 'shown' && event.atEpoch > (lastShown.get(event.itemId) ?? -Infinity)) lastShown.set(event.itemId, event.atEpoch);
  }
  const at = (item: TopOfMindItem) => lastShown.get(item.itemId) ?? item.firstMarkedAtEpoch;
  return [...learned].sort((a, b) => at(a) - at(b) || (a.itemId < b.itemId ? -1 : 1))[0] ?? null;
}

type NodeTarget = { node: string } | { ownerOff: true };

/**
 * Where a learned job goes: its shared key when no node holds it or a learned
 * node does (a new mark on the same item; the latest write wins on every
 * device); `-2`, `-3`… when the owner or an agent wrote that key (their steps
 * are never overwritten). Their `off` on any of these keys is their no.
 */
function learnedTarget(items: readonly TopOfMindItem[], job: string): NodeTarget {
  const base = learnedNodeKey(job);
  for (let n = 1; n <= 9; n++) {
    const node = n === 1 ? base : `${base}-${n}`;
    const item = items.find(entry => entry.kind === 'how' && entry.node === node);
    if (!item || item.setBy === 'layer3') return { node };
    // The owner (or an agent at their word) turned this job's node off, at its own key or a suffix: their no.
    if (item.status === 'off') return { ownerOff: true };
  }
  return { node: `${base}-${randomUUID().slice(0, 6)}` };
}

interface Page {
  events: ArchiveEvent[];
  chars: number;
}

const turnKey = (sessionDbId: number, promptNumber: number) => `${sessionDbId}:${promptNumber}`;

/** Roles whose text shows how the job was done; the user's prompt only restates it. */
const WORK_ROLES: ReadonlySet<string> = new Set(['assistant', 'tool_use', 'tool_result']);

/**
 * Only the work itself goes to the observer: assistant replies and tool
 * events, never the user's prompt (it only restates the job), and never an
 * earlier re-observation (its text is the archive already).
 */
const isWork = (event: ArchiveEvent) => WORK_ROLES.has(event.role) && !isTopOfMindReobservation(event.toolName);

/**
 * The evidence: the missed turn first, then earlier archived turns that match
 * the job's words, at most 16 events and 12,000 characters, of the work only.
 * The missed turn may take half of each at first, so earlier turns (where the
 * job was done before) always get room; what they leave goes back to the
 * missed turn. Each event is a copy whose text is cut to its share.
 */
function buildPage(db: Database, project: string, turn: Layer3Turn, job: string): Page {
  const read = (sessionDbId: number, promptNumber: number, cursor = 0) =>
    readArchivedTurn(db, { projects: [project], sessionDbId, promptNumber, limit: LAYER3_MAX_EVENTS, cursor }).events.filter(isWork);
  const missedTurn = read(turn.sessionDbId, turn.promptNumber);
  // Earlier turns: the search's best hits outside the missed turn (so its own matches cannot fill the results), at most 5 turns.
  const earlierTurns: ArchiveEvent[][] = [];
  const seen = new Set([turnKey(turn.sessionDbId, turn.promptNumber)]);
  const excludeTurn = { sessionDbId: turn.sessionDbId, promptNumber: turn.promptNumber };
  for (const hit of searchArchivedEvents(db, { projects: [project], query: job, limit: 12, excludeTurn })) {
    const key = turnKey(hit.sessionDbId, hit.promptNumber);
    if (seen.has(key)) continue;
    seen.add(key);
    // From just before the matching event, not the turn's start: in a long turn the step that did the job may come late.
    const events = read(hit.sessionDbId, hit.promptNumber, Math.max(0, hit.sequence - 1 - LAYER3_HIT_LEAD_EVENTS));
    if (events.length > 0) earlierTurns.push(events);
    if (earlierTurns.length >= LAYER3_SEARCH_HITS) break;
  }

  let count = 0;
  let chars = 0;
  const take = (source: ArchiveEvent[], into: ArchiveEvent[], maxEvents: number, maxChars: number): void => {
    while (source.length > 0 && count < maxEvents) {
      const room = Math.min(LAYER3_MAX_EVENT_CHARS, maxChars - chars, LAYER3_MAX_EVIDENCE_CHARS - chars);
      if (room < LAYER3_MIN_EVENT_CHARS) return;
      const event = source.shift()!;
      const text = event.text.slice(0, room);
      into.push({ ...event, text });
      count++;
      chars += text.length;
    }
  };
  const missed: ArchiveEvent[] = [];
  const earlier: ArchiveEvent[] = [];
  const share = earlierTurns.length > 0 ? 2 : 1;
  take(missedTurn, missed, LAYER3_MAX_EVENTS / share, LAYER3_MAX_EVIDENCE_CHARS / share);
  for (const events of earlierTurns) take(events, earlier, LAYER3_MAX_EVENTS, LAYER3_MAX_EVIDENCE_CHARS);
  take(missedTurn, missed, LAYER3_MAX_EVENTS, LAYER3_MAX_EVIDENCE_CHARS);
  return { events: [...missed, ...earlier], chars };
}

const day = (epoch: number) => new Date(epoch).toISOString().slice(0, 10);

/** The one tool use id of one miss's re-observation: the observer's ingest and queue never take it twice. */
export const reobservationToolUseId = (key: string, missEventId: string) => `${TOP_OF_MIND_REOBSERVE_ID_PREFIX}${key}:${missEventId}`;

/**
 * One layer 3 run for one real miss: skips first (a miss already handed over;
 * a job the owner turned off; no archived work), then one tool event handed to the observer's own
 * ingest and queue, and a `reobserved` record listing the miss. The observer
 * decides the rest, as it does for every tool event.
 */
export async function runLayer3(deps: Layer3Deps, turn: Layer3Turn, miss: TopOfMindMiss): Promise<Layer3Result> {
  const now = (deps.now ?? Date.now)();
  const { store } = deps;
  const db = store.db;
  const deviceId = store.getLocalSyncDeviceId();
  const turnedOff: Layer3Result['turnedOff'] = [];
  const result = (outcome: TopOfMindLayer3Decision, extra: Partial<Layer3Result> = {}): Layer3Result => ({
    outcome, evidenceEvents: 0, evidenceChars: 0, wrote: turnedOff.length > 0, turnedOff, ...extra,
  });
  for (let n = checkLearnedSources(store, now); n > 0; n--) turnedOff.push('turned_off_sources');

  const job = topOfMindLine(redactSecrets(stripMemoryTags(miss.job)));
  const key = topOfMindJobKey(miss.job);
  // One miss, one hand-over: a miss a run record already lists (this one, or the same job earlier in its turn) is never handed over again.
  if (layer3RunListsMiss(db, miss.eventId)) return result('skipped_handed_over');
  if ('ownerOff' in learnedTarget(readTopOfMindItems(db, deviceId), miss.job)) return result('skipped_owner_off');

  const session = db.prepare('SELECT project, platform_source, cwd FROM sdk_sessions WHERE id = ?')
    .get(turn.sessionDbId) as { project: string; platform_source: string | null; cwd: string | null } | null;
  if (!session) return result('skipped_no_evidence');
  const page = buildPage(db, session.project, turn, job);
  if (page.events.length === 0) return result('skipped_no_evidence');
  const sized = { evidenceEvents: page.events.length, evidenceChars: page.chars };

  const toolUseId = reobservationToolUseId(key, miss.eventId);
  const platformSource = normalizePlatformSource(session.platform_source ?? turn.platformSource);
  const handoff = await deps.reobserve({
    contentSessionId: turn.contentSessionId, platformSource, promptNumber: turn.promptNumber, cwd: session.cwd?.trim() ? session.cwd : null,
    toolName: TOP_OF_MIND_REOBSERVE_TOOL, toolUseId,
    toolInput: { job, note: LAYER3_NOTE },
    toolResponse: {
      events: page.events.map(event => ({
        eventId: event.eventId, promptNumber: event.promptNumber, role: event.role,
        ...(event.toolName ? { toolName: event.toolName } : {}), text: event.text,
      })),
    },
  });
  if (!handoff.queued) {
    logger.debug('WORKER', 'top of mind layer 3: the observer did not take the re-observation', { reason: handoff.reason });
    return result('skipped_observer', sized);
  }

  const sourceTurns = [...new Map(page.events
    .map(event => [turnKey(event.sessionDbId, event.promptNumber), { session_db_id: event.sessionDbId, prompt_number: event.promptNumber }])).values()];
  writeRunRecord(store, {
    job, key, outcome: 'reobserved', tool_use_id: toolUseId, content_session_id: turn.contentSessionId, platform_source: platformSource,
    // This miss and the turn's other misses of the same job: one hand-over covers them. Another turn's miss is its own.
    miss_event_ids: [...new Set([miss.eventId, ...findTurnMisses(db, turn.contentSessionId, turn.promptNumber)
      .filter(other => topOfMindJobKey(other.job) === key).map(other => other.eventId)])].slice(0, 50),
    source_event_ids: [...new Set(page.events.map(event => event.eventId))].sort((a, b) => a - b),
    source_turns: sourceTurns,
  }, (deps.now ?? Date.now)());
  return result('reobserved', { ...sized, wrote: true });
}

/** The observer's own words for a learned node: each observation's title, narrative and facts, cleaned as a mark is. */
function observerNotes(rows: readonly ToolUseObservationRow[]): string {
  const facts = (value: string | null): string[] => {
    try { const parsed = JSON.parse(value ?? '[]'); return Array.isArray(parsed) ? parsed.filter((fact): fact is string => typeof fact === 'string') : []; }
    catch { return []; }
  };
  return rows.slice(0, LAYER3_MAX_NODE_OBSERVATIONS).map(row => [
    row.title?.trim() ?? '', row.narrative?.trim() ?? '', ...facts(row.facts).map(fact => `- ${fact.trim()}`),
  ].filter(Boolean).join('\n')).filter(Boolean).map(note => redactSecrets(stripMemoryTags(note)).trim()).filter(Boolean).join('\n\n');
}

export interface Layer3Harvest {
  /** How each re-observation the observer finished ended. */
  outcomes: Array<'learned' | 'nothing_found' | 'failed'>;
  turnedOff: Array<'turned_off_cap'>;
  wrote: boolean;
}

/**
 * The observer's answers to re-observations this device handed over. For
 * each `reobserved` record not yet closed: the observations the observer
 * stored for its tool use become a learned how node (its notes are the
 * observer's words, its sources the observer's observations) and a `learned`
 * record; an answer with no observation closes it as `nothing_found`; one
 * still unanswered after a day was lost with the observer's queue and closes
 * as `failed`. Synchronous, so it never interleaves with another write here.
 */
export function harvestReobservations(store: TopOfMindStore, nowEpoch = Date.now()): Layer3Harvest {
  const db = store.db;
  const deviceId = store.getLocalSyncDeviceId();
  const harvest: Layer3Harvest = { outcomes: [], turnedOff: [], wrote: false };
  for (const open of openReobservations(db, nowEpoch - LAYER3_OPEN_LOOKBACK_MS)) {
    const { layer3 } = open;
    const toolUseId = layer3.tool_use_id!;
    const close = (outcome: 'nothing_found' | 'failed', extra: Partial<TopOfMindLayer3Record> = {}) => {
      writeRunRecord(store, {
        job: layer3.job, key: layer3.key, outcome, tool_use_id: toolUseId, miss_event_ids: layer3.miss_event_ids, ...extra,
      }, nowEpoch);
      harvest.outcomes.push(outcome);
      harvest.wrote = true;
    };
    const contentSessionId = layer3.content_session_id ?? '';
    const observed = contentSessionId
      ? getToolUseObservations(db, { contentSessionId, platformSource: layer3.platform_source ?? undefined, toolUseIds: [toolUseId] })
        .filter(row => !!row.title?.trim() || !!row.narrative?.trim())
      : [];
    if (observed.length === 0) {
      const answered = !!contentSessionId && !!db.prepare(`SELECT 1 FROM committed_observation_tool_uses
        WHERE platform_source = ? AND content_session_id = ? AND tool_use_id = ?`)
        .get(normalizePlatformSource(layer3.platform_source ?? undefined), contentSessionId, toolUseId);
      if (answered) close('nothing_found');
      else if (nowEpoch - open.atEpoch >= LAYER3_HANDOFF_MAX_MS) close('failed');
      continue;
    }
    const job = layer3.job ?? '';
    const notes = observerNotes(observed);
    if (!job || !notes) { close('nothing_found'); continue; }
    const narrative = `${notes}\n\nRe-observed by the memory observer from past work on ${day(nowEpoch)}.`.slice(0, TOP_OF_MIND_NARRATIVE_MAX_CHARS);
    const sources = observed.map(row => observationDocIdForLocalId(db, row.observation_id, deviceId))
      .filter((id): id is string => !!id).slice(0, 20);
    let learnedItemId: string | null = null;
    const capOff: Layer3Harvest['turnedOff'] = [];
    try {
      db.transaction(() => {
        const current = readTopOfMindItems(db, deviceId);
        const place = learnedTarget(current, job);
        if ('ownerOff' in place) return;
        const existing = current.find(item => item.kind === 'how' && item.node === place.node);
        const learnedOn = current.filter(item => isLearned(item) && item.status === 'on' && item.node !== place.node);
        if (learnedOn.length >= LAYER3_MAX_LEARNED_NODES && existing?.status !== 'on') {
          const oldest = oldestShownLearned(db, deviceId, learnedOn);
          if (oldest) { turnOff(store, oldest, 'turned_off_cap', nowEpoch); capOff.push('turned_off_cap'); }
        }
        const marked = markTopOfMind(store, {
          kind: 'how', node: place.node, parent: null, text: job, title: job, narrative, sources, key: `layer3:${layer3.key ?? topOfMindJobKey(job)}`,
          status: 'on', setBy: 'layer3', event: 'mark',
          layer3: {
            miss_event_ids: layer3.miss_event_ids, source_event_ids: layer3.source_event_ids, source_turns: layer3.source_turns, tool_use_id: toolUseId,
          },
        }, nowEpoch);
        if (!marked.ok) throw new Error(marked.error);
        learnedItemId = marked.item.itemId;
        writeRunRecord(store, {
          job, key: layer3.key, outcome: 'learned', tool_use_id: toolUseId, miss_event_ids: layer3.miss_event_ids, learned_item_id: learnedItemId,
        }, nowEpoch);
      }).immediate();
    } catch (error) {
      // The transaction rolled back, the cap's off mark with it.
      learnedItemId = null;
      logger.warn('WORKER', 'top of mind layer 3: the learned node could not be saved; the re-observation is closed as failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      try { close('failed'); }
      catch (recordError) {
        logger.warn('WORKER', 'top of mind layer 3: the failed re-observation could not be recorded', { error: recordError instanceof Error ? recordError.message : String(recordError) });
      }
      continue;
    }
    harvest.turnedOff.push(...capOff);
    // The owner turned the job off before the observer answered: their no stands; the re-observation closes with nothing learned.
    if (!learnedItemId) { close('nothing_found'); continue; }
    harvest.outcomes.push('learned');
    harvest.wrote = true;
  }
  return harvest;
}

/** A turn waits this long after its Stop, so its own observer rows can land first. */
export const LAYER3_DELAY_MS = 30_000;
/** While the turn's session still has observer work, a run waits again, at most this many times, then runs anyway. */
export const LAYER3_MAX_WAITS = 3;
/** After a hand-over, the observer's answer is looked for this many times, each after the delay and once the session is idle. */
export const LAYER3_MAX_ANSWER_CHECKS = 10;
/** At most this many turns wait out their delay at once (their miss is not known yet); a new one past that is dropped. */
export const LAYER3_MAX_WAITING = 64;
/** At most this many turns with a real miss queue to run; a new one past that is dropped. Turns with no miss never queue. */
export const LAYER3_MAX_PENDING = 8;
/** The deleted-sources check and the look for the observer's answers run from a turn's Stop at most this often (and around every run). */
export const LAYER3_SOURCES_CHECK_MS = 3_600_000;

export interface Layer3Settings {
  CLAUDE_MEM_TOP_OF_MIND?: unknown;
  CLAUDE_MEM_TOP_OF_MIND_LAYER3?: unknown;
  CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED?: unknown;
  CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED?: unknown;
  CLAUDE_MEM_OBSERVER_ENABLED?: unknown;
}

export interface Layer3ServiceDeps {
  store: () => TopOfMindStore;
  settings: () => Layer3Settings;
  /** The observer's own ingest and queue (ingestObservation). */
  reobserve: (input: Layer3Reobservation) => Promise<Layer3Handoff>;
  /** Whether the turn's session still has observer work queued or running. */
  hasActiveOrPendingWork: (sessionDbId: number) => boolean;
  isShuttingDown: () => boolean;
  /** After layer 3 wrote: the corpus catches up and Cloud Sync is nudged. */
  afterWrite?: () => void;
  capture?: (properties: Record<string, string | number>) => void;
  delayMs?: number;
  now?: () => number;
}

/**
 * Layer 3 after each turn, in the background (docs/architecture/top-of-mind.md,
 * "Layer 3"). The summarize ingest calls onTurnArchived once the turn's archive
 * is complete, never awaited. The turn waits 30 seconds (longer while its
 * session is busy), then the miss is looked up: a turn with no miss of its own
 * hands nothing to the observer and never takes a queue place. Each miss of
 * the turn (the prompt's own, an agent's top_of_mind call, an agent's empty
 * memory search) is handed over once. One run at a
 * time; at most 64 turns waiting and 8 turns with a miss queued; no retries, no startup
 * sweep. After a hand-over, the observer's answer is looked for once the
 * session is idle; an answer missed then is found at a later Stop.
 */
export class TopOfMindLayer3Service {
  private readonly waiting = new Map<string, { turn: Layer3Turn; timer: ReturnType<typeof setTimeout> }>();
  private readonly answerChecks = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly queue: Layer3Turn[] = [];
  /** Turns whose Stop was looked at, latest last, at most LAYER3_MAX_WAITING: an agent's miss that comes after it re-arms the turn. */
  private readonly looked = new Map<string, Layer3Turn>();
  private running = false;
  private drained: Promise<void> = Promise.resolve();
  private sourcesCheckedAt = -Infinity;

  constructor(private readonly deps: Layer3ServiceDeps) {}

  /** Turns waiting, queued or running, and hand-overs whose answer is still looked for. The idle exit counts them as queued work. */
  pendingCount(): number {
    return this.waiting.size + this.answerChecks.size + this.activeCount();
  }

  /**
   * Turns with a real miss, queued or running: what the auto-update quiet
   * check counts. A turn still waiting out its 30 to 120 s delay (most have
   * no miss) does not hold an update back; the observer's own queue holds a
   * hand-over.
   */
  activeCount(): number {
    return this.queue.length + (this.running ? 1 : 0);
  }

  private enabled(settings: Layer3Settings): boolean {
    return isTopOfMindEnabled(settings.CLAUDE_MEM_TOP_OF_MIND) && isLayer3Enabled(settings.CLAUDE_MEM_TOP_OF_MIND_LAYER3)
      && isTranscriptArchiveEnabled(settings);
  }

  private capture(input: TopOfMindLayer3Telemetry): void {
    const properties = topOfMindLayer3Properties(input);
    try { (this.deps.capture ?? (props => captureEvent('top_of_mind_layer3', props)))(properties); }
    catch (error) { logger.debug('WORKER', 'top of mind layer 3: telemetry not sent', { error: error instanceof Error ? error.message : String(error) }); }
  }

  private wrote(): void {
    try { this.deps.afterWrite?.(); }
    catch (error) { logger.debug('WORKER', 'top of mind layer 3: could not schedule the corpus', { error: error instanceof Error ? error.message : String(error) }); }
  }

  /** The miss this turn wrote, if it already exists, for a decision made before the run (off, busy). */
  private missNow(turn: Layer3Turn): TopOfMindMiss | null {
    try { return findTurnMiss(this.deps.store().db, turn.contentSessionId, turn.promptNumber); }
    catch { return null; }
  }

  /** Close every re-observation the observer has answered: learned nodes, nothing found, or lost. No observer work. */
  private harvest(): void {
    const harvest = harvestReobservations(this.deps.store(), (this.deps.now ?? Date.now)());
    for (const outcome of harvest.turnedOff) this.capture({ outcome });
    for (const outcome of harvest.outcomes) this.capture({ outcome });
    if (harvest.wrote) this.wrote();
  }

  /**
   * The deleted-sources check and the look for the observer's answers, at
   * most hourly, off the Stop's own path: a learned node whose sessions or
   * prompts were all deleted gets its `off` mark without waiting for a new
   * miss, even with layer 3 turned off. No observer work; indexed reads.
   */
  private checkSourcesHourly(): void {
    const now = (this.deps.now ?? Date.now)();
    if (now - this.sourcesCheckedAt < LAYER3_SOURCES_CHECK_MS) return;
    this.sourcesCheckedAt = now;
    setImmediate(() => {
      try {
        if (this.deps.isShuttingDown()) return;
        const off = checkLearnedSources(this.deps.store(), (this.deps.now ?? Date.now)());
        for (let n = 0; n < off; n++) this.capture({ outcome: 'turned_off_sources' });
        if (off > 0) this.wrote();
        this.harvest();
      } catch (error) {
        logger.debug('WORKER', 'top of mind layer 3: the deleted-sources check did not run', { error: error instanceof Error ? error.message : String(error) });
      }
    });
  }

  /** A turn's archive is complete: schedule one check of it. Never throws, never waits. */
  onTurnArchived(turn: Layer3Turn): void {
    try {
      if (this.deps.isShuttingDown()) return;
      this.checkSourcesHourly();
      const key = `${turn.sessionDbId}:${turn.promptNumber}`;
      if (this.waiting.has(key) || this.queue.some(queued => `${queued.sessionDbId}:${queued.promptNumber}` === key)) return;
      if (!this.enabled(this.deps.settings())) {
        if (this.missNow(turn)) this.capture({ outcome: 'skipped_disabled' });
        return;
      }
      if (this.waiting.size >= LAYER3_MAX_WAITING) {
        if (this.missNow(turn)) this.capture({ outcome: 'skipped_busy' });
        return;
      }
      this.arm(key, turn, 0);
    } catch (error) {
      logger.debug('WORKER', 'top of mind layer 3: could not schedule a turn', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** A turn whose Stop was looked at; the oldest is forgotten past LAYER3_MAX_WAITING (bounds memory). */
  private remember(key: string, turn: Layer3Turn): void {
    this.looked.delete(key);
    this.looked.set(key, turn);
    if (this.looked.size > LAYER3_MAX_WAITING) this.looked.delete(this.looked.keys().next().value!);
  }

  /**
   * An agent's miss was filed under a turn (its own top_of_mind call or an
   * empty memory search). A turn whose Stop this worker already looked at is
   * looked at again, so a miss written after that look is handed over too; a
   * turn still in progress is looked at by its own Stop. Never throws.
   */
  onAgentMiss(missTurn: { contentSessionId: string; promptNumber: number }): void {
    try {
      const turn = [...this.looked.values()].find(entry =>
        entry.contentSessionId === missTurn.contentSessionId && entry.promptNumber === missTurn.promptNumber);
      if (turn) this.onTurnArchived(turn);
    } catch (error) {
      logger.debug('WORKER', 'top of mind layer 3: could not schedule a late miss', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private arm(key: string, turn: Layer3Turn, waits: number): void {
    const timer = setTimeout(() => this.fire(key, waits), this.deps.delayMs ?? LAYER3_DELAY_MS);
    (timer as { unref?: () => void }).unref?.();
    this.waiting.set(key, { turn, timer });
  }

  private busy(sessionDbId: number): boolean {
    try { return this.deps.hasActiveOrPendingWork(sessionDbId); }
    catch { return false; }
  }

  private fire(key: string, waits: number): void {
    const entry = this.waiting.get(key);
    if (!entry) return;
    this.waiting.delete(key);
    if (this.deps.isShuttingDown()) return;
    if (this.busy(entry.turn.sessionDbId) && waits < LAYER3_MAX_WAITS) {
      this.arm(key, entry.turn, waits + 1);
      return;
    }
    this.remember(key, entry.turn);
    // Only a turn with a real miss queues; an ordinary turn ends here at the cost of one indexed read.
    if (!this.missNow(entry.turn)) return;
    if (this.queue.length >= LAYER3_MAX_PENDING) {
      this.capture({ outcome: 'skipped_busy' });
      return;
    }
    this.queue.push(entry.turn);
    this.pump();
  }

  /** After a hand-over: look for the observer's answer once the session's observer work is done. */
  private checkAnswer(sessionDbId: number, checks = 0): void {
    if (this.answerChecks.has(sessionDbId) && checks === 0) return;
    const timer = setTimeout(() => {
      this.answerChecks.delete(sessionDbId);
      if (this.deps.isShuttingDown()) return;
      if (this.busy(sessionDbId) && checks + 1 < LAYER3_MAX_ANSWER_CHECKS) { this.checkAnswer(sessionDbId, checks + 1); return; }
      try { this.harvest(); }
      catch (error) { logger.debug('WORKER', 'top of mind layer 3: the observer\'s answer was not read', { error: error instanceof Error ? error.message : String(error) }); }
    }, this.deps.delayMs ?? LAYER3_DELAY_MS);
    (timer as { unref?: () => void }).unref?.();
    this.answerChecks.set(sessionDbId, timer);
  }

  private pump(): void {
    if (this.running) return;
    this.running = true;
    this.drained = (async () => {
      try {
        while (this.queue.length > 0 && !this.deps.isShuttingDown()) await this.runOne(this.queue.shift()!);
      } finally {
        this.queue.length = 0;
        this.running = false;
      }
    })();
  }

  private async runOne(turn: Layer3Turn): Promise<void> {
    try {
      const store = this.deps.store();
      // Looked up now, not at the Stop: a slow ask can write its miss after a short turn ended.
      const misses = findTurnMisses(store.db, turn.contentSessionId, turn.promptNumber);
      if (misses.length === 0) return;
      const settings = this.deps.settings();
      if (!this.enabled(settings)) { this.capture({ outcome: 'skipped_disabled' }); return; }
      // Answers that came in since the last look first, so the node they write is in place before the next hand-over.
      this.harvest();
      for (const miss of misses) {
        if (this.deps.isShuttingDown()) return;
        // A miss already handed over (a repeated Stop of the same turn, or the same job earlier in it) is never handed over again.
        if (layer3RunListsMiss(store.db, miss.eventId)) continue;
        const startedAt = Date.now();
        const result = await runLayer3({ store, reobserve: this.deps.reobserve, now: this.deps.now }, turn, miss);
        for (const outcome of result.turnedOff) this.capture({ outcome });
        this.capture({
          outcome: result.outcome, durationMs: Date.now() - startedAt,
          evidenceEvents: result.evidenceEvents, evidenceChars: result.evidenceChars,
        });
        if (result.wrote) this.wrote();
        if (result.outcome === 'reobserved') this.checkAnswer(turn.sessionDbId);
      }
    } catch (error) {
      logger.warn('WORKER', 'top of mind layer 3: the run stopped with an error; nothing more is tried for this turn', {
        sessionId: turn.sessionDbId, promptNumber: turn.promptNumber,
      }, error instanceof Error ? error : new Error(String(error)));
    }
  }

  /** For tests: run every waiting turn now, past its wait, and resolve once the queue is empty. */
  async runNow(): Promise<void> {
    for (const [key, entry] of [...this.waiting]) {
      clearTimeout(entry.timer);
      this.waiting.delete(key);
      this.remember(key, entry.turn);
      this.queue.push(entry.turn);
    }
    this.pump();
    await this.drained;
  }

  /** For tests: look for the observer's answers now, past every wait. */
  checkAnswersNow(): void {
    for (const timer of this.answerChecks.values()) clearTimeout(timer);
    this.answerChecks.clear();
    this.harvest();
  }

  /** Resolves once the current run and its queue are done (tests). */
  idle(): Promise<void> {
    return this.drained;
  }

  /** Drop every waiting turn and answer check (worker shutdown). A run in progress finishes or is lost with the process. */
  stop(): void {
    for (const entry of this.waiting.values()) clearTimeout(entry.timer);
    this.waiting.clear();
    for (const timer of this.answerChecks.values()) clearTimeout(timer);
    this.answerChecks.clear();
    this.queue.length = 0;
    this.looked.clear();
  }
}
