import { EventEmitter } from 'events';
import type { PendingMessage, PendingMessageWithId } from '../worker-types.js';
import { logger } from '../../utils/logger.js';
import {
  LIVE_OBSERVER_MAX_AGE_MS,
  LIVE_OBSERVER_MAX_SESSION_MESSAGES,
  LIVE_OBSERVER_MAX_TOTAL_MESSAGES,
  type LiveObserverInputLossSnapshot,
  type ObserverInputLossKind,
} from '../../shared/observer-work-policy.js';

export const IDLE_TIMEOUT_MS = 3 * 60 * 1000;

/**
 * While a drain is idle it waits in slices of at most this length, so a
 * shouldReleaseIdleSlot check (see DrainOptions) is re-evaluated at this
 * cadence instead of only after the full idle timeout (#5376).
 */
const IDLE_WAIT_SLICE_MS = 1_000;

/**
 * A full buffer drops events by design, and the drop log is the only trace
 * at the moment of loss (#7320): warn, naming which cap filled, at most once
 * per interval per binding cap so a saturated buffer cannot flood the log.
 */
const FULL_BUFFER_WARN_INTERVAL_MS = 60_000;

interface BufferedMessage {
  id: number;
  message: PendingMessage;
  claimed: boolean;
  /**
   * Set aside after its batch spent its PaidSendBudget (paid-send-budget.ts):
   * never claimed or resent again, and not counted as pending, so newer work
   * behind it keeps flowing. It stays in RAM, visible to getParkedMessages,
   * until it expires, the session ends, or a new live input needs its slot
   * under the buffer's hard caps (evicted oldest first, and counted).
   */
  parked: boolean;
  /** The `x-client-request-id` of the batch's sends, so a parked message can be traced to them. */
  parkedClientAttemptId?: string;
  enqueuedAt: number;
  bufferedAt: number;
}

function isLiveMessage(message: BufferedMessage, cutoff: number): boolean {
  return message.claimed || message.bufferedAt > cutoff;
}

export interface DrainOptions {
  sessionDbId: number;
  signal: AbortSignal;
  onIdleTimeout?: () => void;
  idleTimeoutMs?: number;
  /**
   * Checked each time an idle drain finishes a wait slice: return true to
   * end the drain early through the onIdleTimeout path. The production
   * caller passes "another session is parked waiting for a concurrency
   * slot" — an idle generator otherwise holds its slot for the full
   * IDLE_TIMEOUT_MS while parked sessions starve (#5376).
   */
  shouldReleaseIdleSlot?: () => boolean;
}

/**
 * Per-session in-RAM observation buffer. This replaces the durable
 * `pending_messages` SQLite queue (and the BullMQ engine that mirrored it).
 *
 * Why in-RAM and not durable: a buffered message is one tool-use fragment fed
 * to a stateful, non-deterministic reducer (the memory agent batches N
 * tool-uses into M observations using in-memory conversation context). The old
 * durable queue persisted the fragments but threw away the reducer state, so
 * "replaying" pending rows after a crash regenerated different/duplicate
 * observations or looped forever — that was the retry storm. The Claude Code
 * transcript JSONL is the real durable source of truth, and transcript replay
 * can support a separately specified recovery workflow. This buffer holds
 * only bounded live work: no processing state to resurrect on restart and
 * no durable backlog. If the worker dies, the buffer is gone.
 *
 * confirm()/resetClaimed() exist only as in-process control flow within a
 * single live generator pass (drop a stored batch; re-yield a batch that
 * couldn't be stored yet because the memory session id wasn't captured). They
 * never cross a process boundary.
 */
export class SessionMessageBuffer {
  private readonly buffers = new Map<number, BufferedMessage[]>();
  private readonly events = new Map<number, EventEmitter>();
  private readonly seenToolUseIds = new Map<number, Set<string>>();
  private nextId = 1;
  /** Live-input losses over this worker's lifetime, by kind. */
  private inputLossCounts: Record<ObserverInputLossKind, number> = {
    expired: 0,
    evicted_parked: 0,
    full_buffer: 0,
    discarded: 0,
  };
  /** The kind and instant of the most recent loss, not of the last flush. */
  private lastInputLoss: { kind: ObserverInputLossKind; at: number } | null = null;
  /** When each binding cap last warned about a full-buffer drop (#7320). */
  private readonly lastFullBufferWarnAtByLimit = new Map<'session' | 'total' | 'session+total', number>();

  constructor(private readonly onMutate?: () => void) {}

  /** Total live inputs discarded by expiry, for the worker's status output. */
  getExpiredInputCount(): number {
    return this.inputLossCounts.expired;
  }

  /** Total parked inputs evicted to make room for live ones, for the worker's status output. */
  getEvictedParkedInputCount(): number {
    return this.inputLossCounts.evicted_parked;
  }

  /** Live inputs rejected because the buffer was full over this worker's lifetime. */
  getSkippedFullBufferInputCount(): number {
    return this.inputLossCounts.full_buffer;
  }

  /** Live inputs explicitly discarded over this worker's lifetime. */
  getDiscardedInputCount(): number {
    return this.inputLossCounts.discarded;
  }

  /** The most recent loss kind and instant, or null when nothing was lost. */
  getLastInputLoss(): { kind: ObserverInputLossKind; at: number } | null {
    return this.lastInputLoss ? { ...this.lastInputLoss } : null;
  }

  /** A copy of every loss counter and the last loss, taken without a prune. */
  getInputLossSnapshot(): LiveObserverInputLossSnapshot {
    return {
      counts: { ...this.inputLossCounts },
      last: this.lastInputLoss ? { ...this.lastInputLoss } : null,
    };
  }

  hasSeenToolUse(sessionDbId: number, toolUseId: string): boolean {
    return this.seenToolUseIds.get(sessionDbId)?.has(toolUseId) ?? false;
  }

  /**
   * Append a message. Returns its id, or 0 for a duplicate/full buffer.
   * Dedup matches the old partial UNIQUE(content_session_id,
   * tool_use_id) index: only observations that carry a toolUseId are deduped,
   * and only against others in the same session for this worker's lifetime.
   */
  enqueue(sessionDbId: number, message: PendingMessage, enqueuedAt = Date.now()): number {
    this.pruneExpired();
    const toolUseId = message.toolUseId;
    if (toolUseId && this.hasSeenToolUse(sessionDbId, toolUseId)) return 0;

    // Never build a catch-up obligation. Keep in-flight paid work intact;
    // reject new work when this short-lived buffer is full. Parked messages
    // are diagnostic residue that will never be sent again, so they must not
    // block live work: otherwise a spent paid-send budget silently drops
    // every later event until the parked batch expires. The hard RAM caps
    // still count every entry, parked ones included, so parked entries give
    // up their slots (oldest first) to a live input that has room.
    const sessionLiveCount = (this.buffers.get(sessionDbId) ?? [])
      .filter(message => !message.parked).length;
    const totalLiveCount = this.liveBufferedCount();
    if (sessionLiveCount >= LIVE_OBSERVER_MAX_SESSION_MESSAGES
      || totalLiveCount >= LIVE_OBSERVER_MAX_TOTAL_MESSAGES) {
      this.warnFullBufferDrop(sessionDbId, sessionLiveCount, totalLiveCount);
      this.recordInputLoss('full_buffer', 1);
      this.onMutate?.();
      return 0;
    }
    this.evictParkedForRoom(sessionDbId);
    if (toolUseId) this.getSeen(sessionDbId).add(toolUseId);

    const id = this.nextId++;
    this.getList(sessionDbId).push({ id, message, claimed: false, parked: false, enqueuedAt, bufferedAt: Date.now() });
    this.onMutate?.();
    this.signal(sessionDbId);
    return id;
  }

  /**
   * Warn that a live input was dropped at a hard cap, naming which cap
   * filled (per-session, total, or both) with the current depths (#7320).
   * Rate-limited to one line per binding cap per interval, tracked per cap so
   * drops that alternate between caps cannot bypass the limit, so sustained
   * loss stays visible without one log line per dropped event. The drop itself is still counted per event
   * via recordInputLoss for the status API.
   */
  private warnFullBufferDrop(sessionDbId: number, sessionLiveCount: number, totalLiveCount: number): void {
    const sessionFull = sessionLiveCount >= LIVE_OBSERVER_MAX_SESSION_MESSAGES;
    const totalFull = totalLiveCount >= LIVE_OBSERVER_MAX_TOTAL_MESSAGES;
    const limit = sessionFull && totalFull ? 'session+total' : sessionFull ? 'session' : 'total';
    const now = Date.now();
    const lastWarnAt = this.lastFullBufferWarnAtByLimit.get(limit);
    if (lastWarnAt !== undefined && now - lastWarnAt < FULL_BUFFER_WARN_INTERVAL_MS) return;
    this.lastFullBufferWarnAtByLimit.set(limit, now);
    logger.warn('QUEUE', 'Live observer buffer full; dropping events until it drains', {
      sessionId: sessionDbId,
      limit,
      sessionBuffered: sessionLiveCount,
      totalBuffered: totalLiveCount,
      sessionCap: LIVE_OBSERVER_MAX_SESSION_MESSAGES,
      totalCap: LIVE_OBSERVER_MAX_TOTAL_MESSAGES,
    });
  }

  /** Remove a stored message by id. Returns 1 if found, 0 otherwise. */
  confirm(messageId: number): number {
    for (const list of this.buffers.values()) {
      const idx = list.findIndex(m => m.id === messageId);
      if (idx !== -1) {
        list.splice(idx, 1);
        this.onMutate?.();
        return 1;
      }
    }
    return 0;
  }

  /** Un-claim all messages for a session so the iterator re-yields them. */
  resetClaimed(sessionDbId: number): number {
    const list = this.buffers.get(sessionDbId);
    if (!list) return 0;
    let reset = 0;
    for (const m of list) {
      if (m.claimed) {
        m.claimed = false;
        reset++;
      }
    }
    if (reset > 0) {
      this.pruneExpired();
      this.onMutate?.();
      this.signal(sessionDbId);
    }
    return reset;
  }

  /**
   * Park the given messages of a session: un-claim them and never yield them
   * again. Returns the ids actually parked (already-stored ids are gone).
   */
  park(sessionDbId: number, messageIds: readonly number[], clientAttemptId: string): number[] {
    const wanted = new Set(messageIds);
    const parkedIds: number[] = [];
    for (const m of this.buffers.get(sessionDbId) ?? []) {
      if (wanted.has(m.id) && !m.parked) {
        m.parked = true;
        m.parkedClientAttemptId = clientAttemptId;
        m.claimed = false;
        parkedIds.push(m.id);
      }
    }
    if (parkedIds.length > 0) this.onMutate?.();
    return parkedIds;
  }

  getParkedMessages(sessionDbId: number): Array<{ messageId: number; clientAttemptId: string | undefined }> {
    return (this.buffers.get(sessionDbId) ?? [])
      .filter(m => m.parked)
      .map(m => ({ messageId: m.id, clientAttemptId: m.parkedClientAttemptId }));
  }

  /** Drop everything buffered for a session. */
  clear(sessionDbId: number): number {
    const live = this.getPendingCount(sessionDbId);
    const cleared = this.buffers.get(sessionDbId)?.length ?? 0;
    this.buffers.delete(sessionDbId);
    // Mirror dispose(): drop the dedup set too. Otherwise a clear() not followed
    // by dispose() leaves seenToolUseIds intact, so a later enqueue carrying a
    // previously-seen toolUseId is silently suppressed (returns 0) and lost.
    this.seenToolUseIds.delete(sessionDbId);
    this.recordInputLoss('discarded', live);
    if (cleared > 0) {
      this.onMutate?.();
    }
    return cleared;
  }

  /**
   * Drop everything buffered for a session but keep its dedup set, so neither
   * work already stored nor work just discarded can be enqueued and sent
   * again by a later hook or transcript replay (#5405).
   */
  discardKeepingDedup(sessionDbId: number): number {
    const live = this.getPendingCount(sessionDbId);
    const discarded = this.buffers.get(sessionDbId)?.length ?? 0;
    this.buffers.delete(sessionDbId);
    this.recordInputLoss('discarded', live);
    if (discarded > 0) this.onMutate?.();
    return discarded;
  }

  /**
   * Drop messages outside the request currently in flight, preserving its
   * claimed evidence and every seen tool ID. Re-enabling capture does not
   * authorize another send of a completed, parked, or discarded event.
   */
  clearUnclaimed(sessionDbId: number): number {
    if (!this.buffers.has(sessionDbId)) return 0;
    const before = this.getPendingCount(sessionDbId);
    const list = this.buffers.get(sessionDbId);
    if (!list) return 0;
    const kept = list.filter(message => message.claimed);
    const removed = list.filter(message => !message.claimed);
    const cleared = removed.length;
    if (cleared === 0) return 0;

    if (kept.length === 0) {
      this.buffers.delete(sessionDbId);
    } else {
      this.buffers.set(sessionDbId, kept);
    }
    const after = this.getPendingCount(sessionDbId);
    this.recordInputLoss('discarded', before - after);
    this.onMutate?.();
    return cleared;
  }

  /**
   * Drop only live inputs that no generator has claimed, keeping the dedup set,
   * the claimed in-flight work, and parked batches. Used on shutdown timeout so
   * the generator can still confirm or store what it already holds and
   * deleteSession can still log the parked batches.
   */
  discardUnclaimedLiveKeepingDedup(sessionDbId: number): number {
    this.pruneExpired();
    const list = this.buffers.get(sessionDbId);
    if (!list) return 0;
    const kept = list.filter(message => message.claimed || message.parked);
    const removed = list.length - kept.length;
    if (removed === 0) return 0;
    if (kept.length === 0) {
      this.buffers.delete(sessionDbId);
    } else {
      this.buffers.set(sessionDbId, kept);
    }
    this.recordInputLoss('discarded', removed);
    this.onMutate?.();
    return removed;
  }

  /** Forget a session entirely (buffer, dedup set, event emitter). */
  dispose(sessionDbId: number): void {
    const live = this.getPendingCount(sessionDbId);
    this.buffers.delete(sessionDbId);
    this.seenToolUseIds.delete(sessionDbId);
    this.events.get(sessionDbId)?.removeAllListeners();
    this.events.delete(sessionDbId);
    this.recordInputLoss('discarded', live);
    if (live > 0) this.onMutate?.();
  }

  /** Messages still to be sent: parked ones are excluded, nothing will send them. */
  getPendingCount(sessionDbId: number): number {
    this.pruneExpired();
    return (this.buffers.get(sessionDbId) ?? []).filter(m => !m.parked).length;
  }

  /** Read connection evidence without pruning or mutating live work. */
  peekPendingCount(sessionDbId: number): number {
    const cutoff = Date.now() - LIVE_OBSERVER_MAX_AGE_MS;
    return (this.buffers.get(sessionDbId) ?? [])
      .filter(message => !message.parked && isLiveMessage(message, cutoff)).length;
  }

  getTotalDepth(): number {
    this.pruneExpired();
    let total = 0;
    for (const list of this.buffers.values()) {
      total += list.filter(m => !m.parked).length;
    }
    return total;
  }

  getMessagesByIds(sessionDbId: number, messageIds: number[]): PendingMessageWithId[] {
    if (messageIds.length === 0) {
      return [];
    }

    const lookup = new Map<number, PendingMessageWithId>();
    for (const buffered of this.buffers.get(sessionDbId) ?? []) {
      lookup.set(buffered.id, {
        ...buffered.message,
        _persistentId: buffered.id,
        _originalTimestamp: buffered.enqueuedAt,
      });
    }

    const messages: PendingMessageWithId[] = [];
    for (const messageId of messageIds) {
      const message = lookup.get(messageId);
      if (message) {
        messages.push(message);
      }
    }
    return messages;
  }

  peekTypes(sessionDbId: number): Array<{ message_type: string; tool_name: string | null }> {
    this.pruneExpired();
    return (this.buffers.get(sessionDbId) ?? []).filter(m => !m.parked).map(m => ({
      message_type: m.message.type,
      tool_name: m.message.tool_name ?? null
    }));
  }

  /**
   * Drain buffered messages as they arrive. Yields one unclaimed message at a
   * time; when the buffer is empty it waits on the per-session event emitter
   * until a new message is enqueued, the abort signal fires, or the idle
   * timeout elapses (which triggers onIdleTimeout and ends the iterator so the
   * SDK subprocess is killed).
   */
  async *drain(options: DrainOptions): AsyncIterableIterator<PendingMessageWithId> {
    const { sessionDbId, signal, onIdleTimeout, idleTimeoutMs = IDLE_TIMEOUT_MS } = options;
    let lastActivityTime = Date.now();

    while (!signal.aborted) {
      const claimed = this.claimNext(sessionDbId);
      if (claimed) {
        yield {
          ...claimed.message,
          _persistentId: claimed.id,
          _originalTimestamp: claimed.enqueuedAt
        };
        // The idle clock starts when the consumer comes back for the next
        // message, so the time it spends answering this one does not eat
        // into the idle window.
        lastActivityTime = Date.now();
        continue;
      }

      const received = await this.waitForMessage(sessionDbId, signal, Math.min(idleTimeoutMs, IDLE_WAIT_SLICE_MS));
      if (!received && !signal.aborted) {
        const idleDuration = Date.now() - lastActivityTime;
        if (idleDuration >= idleTimeoutMs) {
          logger.info('SESSION', 'Idle timeout reached, triggering abort to kill subprocess', {
            sessionDbId,
            idleDurationMs: idleDuration,
            thresholdMs: idleTimeoutMs
          });
          onIdleTimeout?.();
          return;
        }
        if (options.shouldReleaseIdleSlot?.()) {
          logger.info('SESSION', 'Releasing idle slot early: other sessions are waiting for a slot', {
            sessionDbId,
            idleDurationMs: idleDuration,
            thresholdMs: idleTimeoutMs
          });
          onIdleTimeout?.();
          return;
        }
      } else {
        lastActivityTime = Date.now();
      }
    }
  }

  /**
   * Claim the oldest waiting message the predicate accepts, never waiting for
   * more. A rejected message is a barrier and ends the search, unless
   * `mayPassOver` says the claim can leave it waiting and look behind it.
   */
  claimNextMatching(
    sessionDbId: number,
    accepts: (message: PendingMessageWithId) => boolean,
    mayPassOver: (message: PendingMessageWithId) => boolean = () => false,
  ): PendingMessageWithId | null {
    this.pruneExpired();
    for (const next of this.buffers.get(sessionDbId) ?? []) {
      if (next.claimed || next.parked) continue;
      const message = { ...next.message, _persistentId: next.id, _originalTimestamp: next.enqueuedAt };
      if (accepts(message)) {
        next.claimed = true;
        this.onMutate?.();
        return message;
      }
      if (!mayPassOver(message)) return null;
    }
    return null;
  }

  private claimNext(sessionDbId: number): BufferedMessage | null {
    this.pruneExpired();
    const list = this.buffers.get(sessionDbId);
    if (!list) return null;
    const next = list.find(m => !m.claimed && !m.parked);
    if (!next) return null;
    next.claimed = true;
    this.onMutate?.();
    return next;
  }

  /**
   * Make room for one live input under the hard caps (per session and
   * worker-wide, parked entries included) by evicting parked entries, oldest
   * first. Only called once the live counts are under their caps, so enough
   * parked entries always exist. Evicted entries keep their dedup ids, so
   * they can never be enqueued and sent again; the eviction is counted and
   * logged, never silent.
   */
  private evictParkedForRoom(sessionDbId: number): void {
    const evicted = new Set<BufferedMessage>();
    const sessionList = this.buffers.get(sessionDbId) ?? [];
    const sessionParked = sessionList.filter(message => message.parked);
    for (let index = 0; sessionList.length - evicted.size >= LIVE_OBSERVER_MAX_SESSION_MESSAGES; index++) {
      evicted.add(sessionParked[index]);
    }
    let total = 0;
    for (const list of this.buffers.values()) total += list.length;
    if (total - evicted.size >= LIVE_OBSERVER_MAX_TOTAL_MESSAGES) {
      const parked: BufferedMessage[] = [];
      for (const list of this.buffers.values()) {
        for (const message of list) if (message.parked && !evicted.has(message)) parked.push(message);
      }
      parked.sort((a, b) => a.id - b.id);
      for (let index = 0; total - evicted.size >= LIVE_OBSERVER_MAX_TOTAL_MESSAGES; index++) evicted.add(parked[index]);
    }
    if (evicted.size === 0) return;
    for (const [id, list] of this.buffers) {
      const kept = list.filter(message => !evicted.has(message));
      if (kept.length !== list.length) this.buffers.set(id, kept);
    }
    this.recordInputLoss('evicted_parked', evicted.size);
    logger.warn('QUEUE', 'Evicted parked observer inputs to make room for live input; they were never resent', {
      sessionId: sessionDbId,
      evicted: evicted.size,
      total: this.inputLossCounts.evicted_parked,
    });
    this.onMutate?.();
  }

  /** Live (sendable) messages only; parked batches are never sent again. */
  private liveBufferedCount(): number {
    let total = 0;
    for (const list of this.buffers.values()) {
      for (const message of list) {
        if (!message.parked) total++;
      }
    }
    return total;
  }

  /** Expire only unsent work. A paid request already in flight may finish. */
  private pruneExpired(): void {
    const cutoff = Date.now() - LIVE_OBSERVER_MAX_AGE_MS;
    let skipped = 0;
    for (const [sessionDbId, list] of this.buffers) {
      const live = list.filter(message => isLiveMessage(message, cutoff));
      skipped += list.length - live.length;
      if (live.length !== list.length) this.buffers.set(sessionDbId, live);
    }
    if (skipped > 0) {
      // No replay is scheduled: the input is gone, so the only thing this can
      // still do is make the loss visible (#6391).
      this.recordInputLoss('expired', skipped);
      logger.warn('QUEUE', 'Skipped expired live observer inputs; no replay scheduled', {
        skipped,
        total: this.inputLossCounts.expired,
      });
      this.onMutate?.();
    }
  }

  private recordInputLoss(kind: ObserverInputLossKind, count: number): void {
    if (count <= 0) return;
    this.inputLossCounts[kind] += count;
    this.lastInputLoss = { kind, at: Date.now() };
  }

  private waitForMessage(sessionDbId: number, signal: AbortSignal, timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const events = this.getEvents(sessionDbId);
      let timeoutId: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId);
        }
        events.off('message', onMessage);
        signal.removeEventListener('abort', onAbort);
      };

      const onMessage = () => {
        cleanup();
        resolve(true);
      };
      const onAbort = () => {
        cleanup();
        resolve(false);
      };
      const onTimeout = () => {
        cleanup();
        resolve(false);
      };

      events.once('message', onMessage);
      signal.addEventListener('abort', onAbort, { once: true });
      timeoutId = setTimeout(onTimeout, timeoutMs);
    });
  }

  private getList(sessionDbId: number): BufferedMessage[] {
    let list = this.buffers.get(sessionDbId);
    if (!list) {
      list = [];
      this.buffers.set(sessionDbId, list);
    }
    return list;
  }

  private getSeen(sessionDbId: number): Set<string> {
    let seen = this.seenToolUseIds.get(sessionDbId);
    if (!seen) {
      seen = new Set<string>();
      this.seenToolUseIds.set(sessionDbId, seen);
    }
    return seen;
  }

  private getEvents(sessionDbId: number): EventEmitter {
    let events = this.events.get(sessionDbId);
    if (!events) {
      events = new EventEmitter();
      this.events.set(sessionDbId, events);
    }
    return events;
  }

  private signal(sessionDbId: number): void {
    this.events.get(sessionDbId)?.emit('message');
  }
}
