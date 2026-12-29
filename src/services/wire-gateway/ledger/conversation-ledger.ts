// SPDX-License-Identifier: Apache-2.0
//
// The conversation ledger (plan Phase 10 task 5, D7.1–D7.2): one append-only
// file per conversation, `ledger/<sha256(agent‖session‖subagent)>.jsonl`,
// holding every rewrite the gateway made to it, first write wins per entry
// id. A later request reads the ledger and re-applies the same rewrites
// byte for byte, so the vendor's cache prefix stays stable across requests
// and across gateway restarts.
//
// A conversation may be rewritten only when it was born under the gateway:
// the first request the gateway saw of it held exactly one user turn and no
// assistant turn. Anything else is history the gateway never saw, and
// unknown ≠ empty (magpie LESSONS.md), so it is never rewritten. A ledger
// that cannot be read, or holds a line that does not parse, makes its
// conversation `unknown`: no rewrites, and nothing more is written to it.

import { createHash } from 'crypto';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, utimesSync } from 'fs';
import { join } from 'path';
import { WIRE_GATEWAY_DIR_MODE, WIRE_GATEWAY_FILE_MODE, wireGatewaySubdirPath } from '../../../shared/paths.js';
import { logger } from '../../../utils/logger.js';
import type { WireIdentity } from '../identity/resolve-identity.js';
import { compactionSummaryHashOf } from '../identity/user-words.js';
import type { WireRequest } from '../ir/types.js';

export const CONVERSATION_LEDGER_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const LEDGER_FILE_SUFFIX = '.jsonl';
/** Conversations whose ledger is held in memory; the oldest-opened is let go past this (it is read again when next seen). */
const CACHED_CONVERSATIONS_MAX = 4096;
/** A ledger in use has its file's time touched at most this often, so retention never takes a live conversation. */
const LEDGER_TOUCH_INTERVAL_MS = DAY_MS;

export type WireLedgerEntry =
  /** The conversation was born under the gateway. Always the first line. */
  | { type: 'born'; at: string }
  /**
   * The memory injected on the first request, or null when the fetch failed
   * (never injected later). `placement` says where it goes: the end of the
   * system prompt (none recorded: how every injection went before Endless
   * Mode's timeline), or the head of Endless Mode's timeline, the first
   * message, when Endless Mode applied to the conversation's first request.
   */
  | { type: 'injection'; text: string | null; placement?: MemoryInjectionPlacement }
  /** The hidden tool's definition as appended to `tools`, or null when it was not added. */
  | { type: 'tool'; name: string; definitionJson: string | null }
  /**
   * The durable header (the owner's rule-scoped markdown), or null text when
   * none is added: the conversation's `sequence`-th header (0 first),
   * recorded at the start of user turn `turnOrdinal`. The header in force is
   * the entry with the largest `sequence`. Positions are turn ordinals, never
   * message indexes: those shift on compaction, rewind, culls, and when a
   * stage inserts an OpenAI Chat system message.
   */
  | { type: 'header'; text: string | null; hash: string; sequence: number; turnOrdinal: number }
  /**
   * Anthropic: every thinking and redacted_thinking block is removed from the
   * assistant messages before the user message that starts turn
   * `untilTurnOrdinal` (an assistant message left empty goes whole). The one
   * applied has the largest `untilTurnOrdinal` since the latest
   * `timelineRestart`, whose `sequence` it carries as `restartSequence`.
   */
  | { type: 'thinkingCut'; untilTurnOrdinal: number; restartSequence?: number }
  /**
   * The agent compacted or rewound its conversation (the `sequence`-th time,
   * 0 first): other turns stand at the same ordinals, so the timeline starts
   * again. Timeline folds and thinking cuts written before this line no longer
   * apply; the folds a rewind kept are written again after it. `summaryHash` names
   * the summary the new history opens with; null when none was recognized.
   */
  | { type: 'timelineRestart'; sequence: number; summaryHash: string | null; at: string }
  /**
   * Endless Mode's timeline grew (the `sequence`-th time, 0 first, recorded
   * when the timeline was opened, with no rows): the conversation is folded
   * into the timeline through user turn `throughTurnOrdinal`, the whole turn
   * with its final reply when `throughCallId` is null, else through the
   * result of call `throughCallId`. `rows` are appended to the timeline's
   * end, one text block per entry. The frontier in force is the entry with
   * the largest `sequence`. `historyHash` names that history through the frontier; the opening entry
   * has none, nor do entries written before it was recorded.
   */
  | {
    type: 'timelineFold'; sequence: number; throughTurnOrdinal: number; throughCallId: string | null;
    rows: string[]; observationIds: number[]; culledTokensEst: number; historyHash?: string;
  }
  /**
   * Endless Mode's earlier layout (a block of lines per culled turn, where
   * its work was). Still parsed so old ledgers stay readable; a conversation
   * holding one is suspended for Endless Mode.
   */
  | {
    type: 'cull'; turnOrdinal: number; throughCallId: string; lines: string[]; observationIds: number[]; culledTokensEst: number;
    linesPlacement?: CullLinesPlacement;
  }
  /**
   * A tool result replaced by an observation's text (Endless Mode v1): the
   * observation it shows, or, with `coveredByCallId`, the earlier call whose
   * replacement already shows it. Still parsed so old ledgers stay readable;
   * a conversation holding one is suspended for the cull stage.
   */
  | { type: 'swap'; callId: string; replacementText: string; firstRequestAt: string; observationId: number; coveredByCallId?: string }
  /**
   * Thinking blocks are dropped from the assistant messages after
   * `boundaryMessageIndex` and before `untilMessageIndex` (Endless Mode v1,
   * Anthropic): the user turn that added the swaps, so what the model said
   * after it, with the swaps in place, keeps its thinking. Written by the v1
   * swap stage only; v2 records `thinkingCut`.
   */
  | { type: 'thinkingDrop'; boundaryMessageIndex: number; untilMessageIndex: number }
  /**
   * A stage was off for a request of this conversation after it had
   * rewritten it: that request went with the original history, so the
   * stage never rewrites this conversation again (turning it back on
   * would change history the model has since answered).
   */
  | { type: 'suspended'; stage: string; at: string };

export type WireLedgerEntryType = WireLedgerEntry['type'];

/**
 * Where a cull's timeline lines go:
 * - `appended-to-turn-start-message`: at the end of the user message that
 *   started the turn (its content string, or a new last block or part). How
 *   every cull went before `linesPlacement` was recorded, and how Gemini's
 *   still go (a new last part keeps contents alternating).
 * - `own-message-at-cull-point`: as a message of their own where the culled
 *   run began, so every byte the turn-start request sent stays as it was.
 */
export const CULL_LINES_PLACEMENTS = ['appended-to-turn-start-message', 'own-message-at-cull-point'] as const;
export type CullLinesPlacement = typeof CULL_LINES_PLACEMENTS[number];

export const MEMORY_INJECTION_PLACEMENTS = ['system-prompt', 'timeline'] as const;
export type MemoryInjectionPlacement = typeof MEMORY_INJECTION_PLACEMENTS[number];

/**
 * What an entry is first-write-wins by: one of each kind per conversation, a
 * header per sequence number, a thinking cut per turn, a cull per turn and
 * last call, a timeline fold per sequence number, a swap per call, a thinking
 * drop per boundary.
 */
export function ledgerEntryIdOf(entry: WireLedgerEntry): string {
  switch (entry.type) {
    case 'born':
    case 'injection':
    case 'tool':
      return entry.type;
    case 'header':
      return `header:${entry.sequence}`;
    case 'thinkingCut':
      return entry.restartSequence === undefined ? `thinkingCut:${entry.untilTurnOrdinal}` : `thinkingCut:${entry.restartSequence}:${entry.untilTurnOrdinal}`;
    case 'timelineRestart':
      return `timelineRestart:${entry.sequence}`;
    case 'cull':
      return `cull:${entry.turnOrdinal}:${entry.throughCallId}`;
    case 'timelineFold':
      return `timelineFold:${entry.sequence}`;
    case 'swap':
      return `swap:${entry.callId}`;
    case 'thinkingDrop':
      return `thinkingDrop:${entry.boundaryMessageIndex}:${entry.untilMessageIndex}`;
    case 'suspended':
      return `suspended:${entry.stage}`;
  }
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0;
}

/** The entry a ledger line holds, or null when the line is not one (a corrupt ledger). */
function ledgerEntryFromLine(line: string): WireLedgerEntry | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  switch (record.type) {
    case 'born':
      return isString(record.at) ? { type: 'born', at: record.at } : null;
    case 'injection':
      if (!(isString(record.text) || record.text === null)) return null;
      if (record.placement === undefined) return { type: 'injection', text: record.text as string | null };
      return MEMORY_INJECTION_PLACEMENTS.includes(record.placement as MemoryInjectionPlacement)
        ? { type: 'injection', text: record.text as string | null, placement: record.placement as MemoryInjectionPlacement }
        : null;
    case 'timelineFold':
      // One observation id per observation row; the prompt and reply rows have none.
      return isNonNegativeInteger(record.sequence) && isNonNegativeInteger(record.throughTurnOrdinal)
        && (record.throughCallId === null || (isString(record.throughCallId) && record.throughCallId !== ''))
        && Array.isArray(record.rows) && record.rows.every(isString)
        && Array.isArray(record.observationIds) && record.observationIds.every(isNonNegativeInteger)
        && isNonNegativeInteger(record.culledTokensEst)
        && (record.historyHash === undefined || isString(record.historyHash))
        ? {
          type: 'timelineFold', sequence: record.sequence, throughTurnOrdinal: record.throughTurnOrdinal,
          throughCallId: record.throughCallId as string | null, rows: record.rows as string[],
          observationIds: record.observationIds as number[], culledTokensEst: record.culledTokensEst,
          ...(record.historyHash === undefined ? {} : { historyHash: record.historyHash as string }),
        }
        : null;
    case 'tool':
      return isString(record.name) && (isString(record.definitionJson) || record.definitionJson === null)
        ? { type: 'tool', name: record.name, definitionJson: record.definitionJson as string | null }
        : null;
    case 'header':
      return (isString(record.text) || record.text === null) && isString(record.hash)
        && isNonNegativeInteger(record.sequence) && isNonNegativeInteger(record.turnOrdinal)
        ? { type: 'header', text: record.text as string | null, hash: record.hash, sequence: record.sequence, turnOrdinal: record.turnOrdinal }
        : null;
    case 'thinkingCut':
      if (!isNonNegativeInteger(record.untilTurnOrdinal)) return null;
      if (record.restartSequence === undefined) return { type: 'thinkingCut', untilTurnOrdinal: record.untilTurnOrdinal };
      return isNonNegativeInteger(record.restartSequence)
        ? { type: 'thinkingCut', untilTurnOrdinal: record.untilTurnOrdinal, restartSequence: record.restartSequence }
        : null;
    case 'timelineRestart':
      return isNonNegativeInteger(record.sequence) && (isString(record.summaryHash) || record.summaryHash === null) && isString(record.at)
        ? { type: 'timelineRestart', sequence: record.sequence, summaryHash: record.summaryHash as string | null, at: record.at }
        : null;
    case 'cull':
      // One line per observation.
      return isNonNegativeInteger(record.turnOrdinal) && isString(record.throughCallId) && record.throughCallId !== ''
        && Array.isArray(record.lines) && record.lines.every(isString)
        && Array.isArray(record.observationIds) && record.observationIds.every(isNonNegativeInteger)
        && record.lines.length === record.observationIds.length
        && isNonNegativeInteger(record.culledTokensEst)
        && (record.linesPlacement === undefined || CULL_LINES_PLACEMENTS.includes(record.linesPlacement as CullLinesPlacement))
        ? {
          type: 'cull', turnOrdinal: record.turnOrdinal, throughCallId: record.throughCallId,
          lines: record.lines as string[], observationIds: record.observationIds as number[], culledTokensEst: record.culledTokensEst,
          ...(record.linesPlacement === undefined ? {} : { linesPlacement: record.linesPlacement as CullLinesPlacement }),
        }
        : null;
    case 'swap': {
      if (!isString(record.callId) || !isString(record.replacementText) || !isString(record.firstRequestAt)
        || !Number.isInteger(record.observationId)) return null;
      const swap: WireLedgerEntry = {
        type: 'swap', callId: record.callId, replacementText: record.replacementText, firstRequestAt: record.firstRequestAt, observationId: record.observationId as number,
      };
      if (record.coveredByCallId === undefined) return swap;
      return isString(record.coveredByCallId) ? { ...swap, coveredByCallId: record.coveredByCallId } : null;
    }
    case 'thinkingDrop':
      return isNonNegativeInteger(record.boundaryMessageIndex) && isNonNegativeInteger(record.untilMessageIndex)
        ? { type: 'thinkingDrop', boundaryMessageIndex: record.boundaryMessageIndex, untilMessageIndex: record.untilMessageIndex }
        : null;
    case 'suspended':
      return isString(record.stage) && isString(record.at) ? { type: 'suspended', stage: record.stage, at: record.at } : null;
    default:
      return null;
  }
}

/**
 * born: rewrites allowed. not_born: the gateway first saw it mid-way, so
 * never. unknown: its ledger could not be read, so never.
 */
export type WireConversationStatus = 'born' | 'not_born' | 'unknown';

/** What a rewrite stage sees of its conversation's ledger. */
export interface WireConversationLedgerView {
  readonly conversationKey: string;
  readonly status: WireConversationStatus;
  /** The entry with this id (ledgerEntryIdOf), when there is one. */
  get(entryId: string): WireLedgerEntry | undefined;
  /** Every entry, in the order written. */
  entries(): WireLedgerEntry[];
  /**
   * Record `entry` unless its id is already there; returns the entry that
   * wins (the earlier one when there was one). Written to disk before it is
   * returned. Throws on a conversation that is not born, and when the
   * write fails (the stage then fails open).
   */
  record(entry: WireLedgerEntry): WireLedgerEntry;
}

/**
 * A request is born-shaped when it holds exactly one user turn and no
 * assistant turn, or when it continues from the agent's compaction summary:
 * an agent named only by its first words (OpenClaw, Hermes) gets a new session
 * id when compaction replaces them, and that history is all the model has.
 */
export function requestStartsConversation(request: WireRequest, userTurnOrdinal: number): boolean {
  return (userTurnOrdinal === 1 && request.messages.every(message => message.role !== 'assistant'))
    || compactionSummaryHashOf(request) !== null;
}

type TimelineRestartEntry = Extract<WireLedgerEntry, { type: 'timelineRestart' }>;

/** The latest timelineRestart, when the conversation has had one. */
export function latestTimelineRestart(ledger: Pick<WireConversationLedgerView, 'entries'>): TimelineRestartEntry | undefined {
  return ledger.entries().filter((entry): entry is TimelineRestartEntry => entry.type === 'timelineRestart').at(-1);
}

/** Only the conversation's own requests have a ledger: a helper's or a compaction's body is another conversation. */
export function identityHasConversationLedger(identity: Pick<WireIdentity, 'kind'>): boolean {
  return identity.kind === 'turn' || identity.kind === 'subagent';
}

export function conversationKeyOf(identity: Pick<WireIdentity, 'agentId' | 'sessionId' | 'subagent'>): string {
  return createHash('sha256')
    .update(`${identity.agentId}\u0000${identity.sessionId}\u0000${identity.subagent ?? ''}`)
    .digest('hex');
}

interface CachedConversation {
  status: WireConversationStatus;
  entriesById: Map<string, WireLedgerEntry>;
  entriesInOrder: WireLedgerEntry[];
  /** Whether a file exists for it (a not_born conversation has none). */
  hasFile: boolean;
  lastTouchedAt: number;
}

export interface WireConversationLedgerOptions {
  /** Defaults to <DATA_DIR>/wire-gateway/ledger. */
  directory?: string;
  retentionDays?: number;
  now?: () => number;
}

export class WireConversationLedger {
  private readonly directory: string;
  private readonly retentionDays: number;
  private readonly now: () => number;
  private readonly cachedConversations = new Map<string, CachedConversation>();
  /** Conversations openExisting found no ledger for (open forgets them: it may write one). */
  private readonly conversationsWithoutLedger = new Set<string>();

  constructor(options: WireConversationLedgerOptions = {}) {
    this.directory = options.directory ?? wireGatewaySubdirPath('ledger');
    this.retentionDays = options.retentionDays ?? CONVERSATION_LEDGER_RETENTION_DAYS;
    this.now = options.now ?? Date.now;
  }

  private filePathOf(conversationKey: string): string {
    return join(this.directory, `${conversationKey}${LEDGER_FILE_SUFFIX}`);
  }

  /**
   * The ledger of the conversation `identity` names, as `request` finds it:
   * a conversation seen for the first time is born when `request` starts it
   * (and its born line is written now). Null for requests that have no
   * conversation ledger (helpers, compaction).
   */
  open(identity: Pick<WireIdentity, 'agentId' | 'sessionId' | 'subagent' | 'kind' | 'userTurnOrdinal'>, request: WireRequest): WireConversationLedgerView | null {
    if (!identityHasConversationLedger(identity)) return null;
    const conversationKey = conversationKeyOf(identity);
    this.conversationsWithoutLedger.delete(conversationKey);
    let conversation = this.cachedConversations.get(conversationKey);
    if (!conversation) {
      conversation = this.readConversation(conversationKey) ?? this.firstSight(conversationKey, request, identity.userTurnOrdinal);
      this.remember(conversationKey, conversation);
    } else {
      this.touchIfDue(conversationKey, conversation);
    }
    return this.viewOf(conversationKey, conversation);
  }

  /**
   * The ledger of a conversation already seen or already on disk, without
   * judging or creating anything: for a stage that is off and only needs
   * to know what was done before. Null when there is none.
   */
  openExisting(identity: Pick<WireIdentity, 'agentId' | 'sessionId' | 'subagent' | 'kind'>): WireConversationLedgerView | null {
    if (!identityHasConversationLedger(identity)) return null;
    const conversationKey = conversationKeyOf(identity);
    let conversation = this.cachedConversations.get(conversationKey);
    if (!conversation) {
      if (this.conversationsWithoutLedger.has(conversationKey)) return null;
      const read = this.readConversation(conversationKey);
      if (!read) {
        if (this.conversationsWithoutLedger.size >= CACHED_CONVERSATIONS_MAX) this.conversationsWithoutLedger.clear();
        this.conversationsWithoutLedger.add(conversationKey);
        return null;
      }
      conversation = read;
      this.remember(conversationKey, conversation);
    }
    return this.viewOf(conversationKey, conversation);
  }

  /**
   * What a compaction request may read of the conversation it summarizes: its
   * existing ledger, read-only. The summary is the agent's side call, so it
   * changes nothing; it goes with the history the model has been answering.
   */
  openForCompaction(identity: Pick<WireIdentity, 'agentId' | 'sessionId' | 'subagent' | 'kind'>): WireConversationLedgerView | null {
    if (identity.kind !== 'compaction') return null;
    const view = this.openExisting({ ...identity, kind: 'turn' });
    if (!view) return null;
    return {
      conversationKey: view.conversationKey,
      status: view.status,
      get: view.get,
      entries: view.entries,
      record: () => { throw new Error('a compaction request records nothing in its conversation\'s ledger'); },
    };
  }

  /** Delete ledgers untouched for longer than the retention. Returns how many went. */
  pruneExpired(): number {
    let names: string[];
    try {
      names = readdirSync(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    const oldestKeptMs = this.now() - this.retentionDays * DAY_MS;
    let deleted = 0;
    for (const name of names) {
      if (!name.endsWith(LEDGER_FILE_SUFFIX)) continue;
      const filePath = join(this.directory, name);
      try {
        if (statSync(filePath).mtimeMs >= oldestKeptMs) continue;
        unlinkSync(filePath);
        this.cachedConversations.delete(name.slice(0, -LEDGER_FILE_SUFFIX.length));
        deleted++;
      } catch (error) {
        logger.warn('WIRE', 'Could not prune a conversation ledger', { name, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return deleted;
  }

  /** The conversation from its file; null when it has none. A file that cannot be read or parsed is `unknown`. */
  private readConversation(conversationKey: string): CachedConversation | null {
    let text: string;
    try {
      text = readFileSync(this.filePathOf(conversationKey), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      logger.warn('WIRE', 'A conversation ledger could not be read; the conversation is never rewritten', {
        conversationKey, error: error instanceof Error ? error.message : String(error),
      });
      return this.unknownConversation();
    }
    const conversation: CachedConversation = { status: 'born', entriesById: new Map(), entriesInOrder: [], hasFile: true, lastTouchedAt: 0 };
    const lines = text.split('\n');
    // A file always ends in a line feed; the empty string after it is not a line.
    if (lines[lines.length - 1] === '') lines.pop();
    for (const line of lines) {
      const entry = ledgerEntryFromLine(line);
      if (!entry) {
        logger.warn('WIRE', 'A conversation ledger has a line that does not parse; the conversation is never rewritten', { conversationKey });
        return this.unknownConversation();
      }
      const entryId = ledgerEntryIdOf(entry);
      if (conversation.entriesById.has(entryId)) continue; // first write wins
      conversation.entriesById.set(entryId, entry);
      conversation.entriesInOrder.push(entry);
    }
    if (conversation.entriesInOrder[0]?.type !== 'born') {
      logger.warn('WIRE', 'A conversation ledger does not begin with its birth; the conversation is never rewritten', { conversationKey });
      return this.unknownConversation();
    }
    this.touchIfDue(conversationKey, conversation);
    return conversation;
  }

  private unknownConversation(): CachedConversation {
    return { status: 'unknown', entriesById: new Map(), entriesInOrder: [], hasFile: true, lastTouchedAt: this.now() };
  }

  /** The first request the gateway sees of a conversation decides whether it was born here. */
  private firstSight(conversationKey: string, request: WireRequest, userTurnOrdinal: number): CachedConversation {
    if (!requestStartsConversation(request, userTurnOrdinal)) {
      return { status: 'not_born', entriesById: new Map(), entriesInOrder: [], hasFile: false, lastTouchedAt: this.now() };
    }
    const conversation: CachedConversation = { status: 'born', entriesById: new Map(), entriesInOrder: [], hasFile: false, lastTouchedAt: this.now() };
    try {
      this.append(conversationKey, conversation, { type: 'born', at: new Date(this.now()).toISOString() });
    } catch (error) {
      logger.warn('WIRE', 'Could not write a conversation ledger; the conversation is never rewritten', {
        conversationKey, error: error instanceof Error ? error.message : String(error),
      });
      return this.unknownConversation();
    }
    return conversation;
  }

  private append(conversationKey: string, conversation: CachedConversation, entry: WireLedgerEntry): void {
    mkdirSync(this.directory, { recursive: true, mode: WIRE_GATEWAY_DIR_MODE });
    appendFileSync(this.filePathOf(conversationKey), `${JSON.stringify(entry)}\n`, { mode: WIRE_GATEWAY_FILE_MODE });
    conversation.hasFile = true;
    conversation.lastTouchedAt = this.now();
    conversation.entriesById.set(ledgerEntryIdOf(entry), entry);
    conversation.entriesInOrder.push(entry);
  }

  private touchIfDue(conversationKey: string, conversation: CachedConversation): void {
    if (!conversation.hasFile || conversation.status !== 'born' || this.now() - conversation.lastTouchedAt < LEDGER_TOUCH_INTERVAL_MS) return;
    conversation.lastTouchedAt = this.now();
    try {
      const nowDate = new Date(this.now());
      utimesSync(this.filePathOf(conversationKey), nowDate, nowDate);
    } catch (error) {
      logger.debug('WIRE', 'Could not touch a conversation ledger', { conversationKey, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private remember(conversationKey: string, conversation: CachedConversation): void {
    if (this.cachedConversations.size >= CACHED_CONVERSATIONS_MAX) {
      const oldestKey = this.cachedConversations.keys().next().value;
      if (oldestKey !== undefined) this.cachedConversations.delete(oldestKey);
    }
    this.cachedConversations.set(conversationKey, conversation);
  }

  private viewOf(conversationKey: string, conversation: CachedConversation): WireConversationLedgerView {
    return {
      conversationKey,
      status: conversation.status,
      get: entryId => conversation.entriesById.get(entryId),
      entries: () => [...conversation.entriesInOrder],
      record: entry => {
        if (conversation.status !== 'born') {
          throw new Error(`conversation ${conversationKey} is ${conversation.status}; only a conversation born under the gateway is rewritten`);
        }
        const existing = conversation.entriesById.get(ledgerEntryIdOf(entry));
        if (existing) return existing;
        this.append(conversationKey, conversation, entry);
        return entry;
      },
    };
  }
}
