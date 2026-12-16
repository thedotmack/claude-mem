import { afterEach, describe, test, expect, jest } from 'bun:test';
import { expiryFingerprint } from '../../../src/shared/observer-expiry.js';
import { logger } from '../../../src/utils/logger.js';
import { SessionMessageBuffer } from '../../../src/services/worker/SessionMessageBuffer.js';
import type { PendingMessage, PendingMessageWithId } from '../../../src/services/worker-types.js';
import { LIVE_OBSERVER_MAX_SESSION_MESSAGES, LIVE_OBSERVER_MAX_TOTAL_MESSAGES } from '../../../src/shared/observer-work-policy.js';

function obs(toolName: string, toolUseId?: string): PendingMessage {
  return { type: 'observation', tool_name: toolName, tool_input: {}, tool_response: {}, toolUseId };
}

/** Drain everything currently buffered, ending the iterator via a tiny idle timeout. */
async function drainAll(buffer: SessionMessageBuffer, sessionDbId: number): Promise<PendingMessageWithId[]> {
  const controller = new AbortController();
  const collected: PendingMessageWithId[] = [];
  for await (const msg of buffer.drain({
    sessionDbId,
    signal: controller.signal,
    idleTimeoutMs: 30,
    onIdleTimeout: () => controller.abort(),
  })) {
    collected.push(msg);
  }
  return collected;
}

describe('SessionMessageBuffer (in-RAM observation buffer)', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('enqueue assigns increasing ids and reports depth', () => {
    const buffer = new SessionMessageBuffer();
    const id1 = buffer.enqueue(1, obs('Read'));
    const id2 = buffer.enqueue(1, obs('Write'));
    expect(id2).toBeGreaterThan(id1);
    expect(buffer.getPendingCount(1)).toBe(2);
    expect(buffer.getTotalDepth()).toBe(2);
  });

  test('dedups observations by toolUseId within a session, but never dedups summarize/no-id', () => {
    const buffer = new SessionMessageBuffer();
    expect(buffer.enqueue(1, obs('Read', 'tool-abc'))).toBeGreaterThan(0);
    expect(buffer.enqueue(1, obs('Read', 'tool-abc'))).toBe(0); // duplicate suppressed
    expect(buffer.enqueue(1, obs('Read'))).toBeGreaterThan(0);  // no id → not deduped
    expect(buffer.enqueue(1, obs('Read'))).toBeGreaterThan(0);  // no id → not deduped
    // same toolUseId in a different session is independent
    expect(buffer.enqueue(2, obs('Read', 'tool-abc'))).toBeGreaterThan(0);
  });

  test('drain yields buffered messages in FIFO order with id + timestamp', async () => {
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, obs('Read', 'a'));
    buffer.enqueue(1, obs('Write', 'b'));
    const drained = await drainAll(buffer, 1);
    expect(drained.map(m => m.tool_name)).toEqual(['Read', 'Write']);
    expect(drained[0]._persistentId).toBeGreaterThan(0);
    expect(typeof drained[0]._originalTimestamp).toBe('number');
  });

  test('confirm removes a message; resetClaimed makes claimed messages re-drainable', async () => {
    const buffer = new SessionMessageBuffer();
    const id = buffer.enqueue(1, obs('Read', 'a'));
    buffer.enqueue(1, obs('Write', 'b'));

    // First drain claims both.
    const first = await drainAll(buffer, 1);
    expect(first.length).toBe(2);
    // Nothing confirmed yet → still buffered.
    expect(buffer.getPendingCount(1)).toBe(2);

    // Confirm one → depth drops.
    expect(buffer.confirm(id)).toBe(1);
    expect(buffer.getPendingCount(1)).toBe(1);

    // resetClaimed re-yields the remaining (claimed-but-unconfirmed) one.
    expect(buffer.resetClaimed(1)).toBe(1);
    const second = await drainAll(buffer, 1);
    expect(second.map(m => m.tool_name)).toEqual(['Write']);
  });

  test('clear empties a session; dispose forgets it', () => {
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, obs('Read', 'a'));
    buffer.enqueue(1, obs('Write', 'b'));
    expect(buffer.clear(1)).toBe(2);
    expect(buffer.getPendingCount(1)).toBe(0);
    // dispose also clears the dedup memory, so the same toolUseId can re-enter.
    buffer.enqueue(1, obs('Read', 'a'));
    buffer.dispose(1);
    expect(buffer.enqueue(1, obs('Read', 'a'))).toBeGreaterThan(0);
  });

  test('clear also resets the dedup set so a previously-seen toolUseId re-enters', () => {
    // Regression: clear() must drop seenToolUseIds like dispose() does.
    // Otherwise a clear() not followed by dispose() leaves the dedup set intact
    // and a later enqueue of a previously-seen toolUseId is silently lost (0).
    const buffer = new SessionMessageBuffer();
    expect(buffer.enqueue(1, obs('Read', 'a'))).toBeGreaterThan(0);
    expect(buffer.clear(1)).toBe(1);
    expect(buffer.enqueue(1, obs('Read', 'a'))).toBeGreaterThan(0); // not suppressed
  });

  test('parked batches do not consume per-session capacity or hide new work', async () => {
    const buffer = new SessionMessageBuffer();
    const ids: number[] = [];
    for (let i = 0; i < LIVE_OBSERVER_MAX_SESSION_MESSAGES; i++) {
      const id = buffer.enqueue(1, obs('Read', `park-${i}`));
      expect(id).toBeGreaterThan(0);
      ids.push(id);
    }
    expect(buffer.enqueue(1, obs('Read', 'over-cap'))).toBe(0);

    expect(buffer.park(1, ids, 'spent-budget')).toHaveLength(LIVE_OBSERVER_MAX_SESSION_MESSAGES);
    expect(buffer.getPendingCount(1)).toBe(0);
    expect(buffer.getTotalDepth()).toBe(0);

    const newId = buffer.enqueue(1, obs('Bash', 'after-park'));
    expect(newId).toBeGreaterThan(0);
    expect(buffer.getPendingCount(1)).toBe(1);
    const drained = await drainAll(buffer, 1);
    expect(drained.map(m => m._persistentId)).toEqual([newId]);
    // Parked ids remain visible for diagnostics and are never re-sent. The
    // session's hard cap still counts them, so the oldest one gave up its slot.
    expect(buffer.getParkedMessages(1)).toHaveLength(LIVE_OBSERVER_MAX_SESSION_MESSAGES - 1);
    expect(buffer.getEvictedParkedInputCount()).toBe(1);
  });

  test('parked batches do not consume the global live-buffer capacity', () => {
    const buffer = new SessionMessageBuffer();
    const sessions = Math.ceil(LIVE_OBSERVER_MAX_TOTAL_MESSAGES / LIVE_OBSERVER_MAX_SESSION_MESSAGES);
    for (let sessionDbId = 1; sessionDbId <= sessions; sessionDbId++) {
      for (let i = 0; i < LIVE_OBSERVER_MAX_SESSION_MESSAGES; i++) {
        expect(buffer.enqueue(sessionDbId, obs('Read'))).toBeGreaterThan(0);
      }
    }
    // At the global cap a new session is rejected.
    expect(buffer.enqueue(sessions + 1, obs('Read'))).toBe(0);

    const firstSessionIds = Array.from({ length: LIVE_OBSERVER_MAX_SESSION_MESSAGES }, (_, i) => i + 1);
    expect(buffer.park(1, firstSessionIds, 'spent-budget')).toHaveLength(LIVE_OBSERVER_MAX_SESSION_MESSAGES);
    expect(buffer.getTotalDepth()).toBe(LIVE_OBSERVER_MAX_TOTAL_MESSAGES - LIVE_OBSERVER_MAX_SESSION_MESSAGES);
    expect(buffer.enqueue(sessions + 1, obs('Bash'))).toBeGreaterThan(0);
  });

  /** Every entry held in RAM for a session, parked ones included. */
  const heldEntries = (buffer: SessionMessageBuffer, sessionDbId: number) =>
    buffer.getPendingCount(sessionDbId) + buffer.getParkedMessages(sessionDbId).length;

  test('repeated park-and-refill cycles never hold more than the hard caps, parked entries included', () => {
    const buffer = new SessionMessageBuffer();
    const sessions = LIVE_OBSERVER_MAX_TOTAL_MESSAGES / LIVE_OBSERVER_MAX_SESSION_MESSAGES + 2;
    let worstSession = 0, worstTotal = 0;
    for (let cycle = 0; cycle < 3; cycle++) {
      for (let sessionDbId = 1; sessionDbId <= sessions; sessionDbId++) {
        const ids: number[] = [];
        for (let i = 0; i < LIVE_OBSERVER_MAX_SESSION_MESSAGES; i++) {
          const id = buffer.enqueue(sessionDbId, obs('Read'));
          if (id > 0) ids.push(id);
          let total = 0;
          for (let s = 1; s <= sessions; s++) total += heldEntries(buffer, s);
          worstSession = Math.max(worstSession, heldEntries(buffer, sessionDbId));
          worstTotal = Math.max(worstTotal, total);
        }
        // Every batch spends its paid-send budget and is parked.
        buffer.park(sessionDbId, ids, `spent-${cycle}-${sessionDbId}`);
      }
    }
    expect(worstSession).toBe(LIVE_OBSERVER_MAX_SESSION_MESSAGES);
    expect(worstTotal).toBe(LIVE_OBSERVER_MAX_TOTAL_MESSAGES);
    expect(buffer.getEvictedParkedInputCount()).toBeGreaterThan(0);
  });

  test('an evicted parked entry is never yielded, and its tool id cannot be enqueued again', async () => {
    const buffer = new SessionMessageBuffer();
    const parkedIds: number[] = [];
    for (let i = 0; i < LIVE_OBSERVER_MAX_SESSION_MESSAGES; i++) parkedIds.push(buffer.enqueue(1, obs('Read', `parked-${i}`)));
    buffer.park(1, parkedIds, 'spent-budget');

    const liveIds = [buffer.enqueue(1, obs('Bash', 'live-0')), buffer.enqueue(1, obs('Bash', 'live-1'))];
    expect(liveIds.every(id => id > 0)).toBe(true);
    // The two oldest parked entries made room, and the counter says so.
    expect(buffer.getEvictedParkedInputCount()).toBe(2);
    const remainingParked = buffer.getParkedMessages(1).map(parked => parked.messageId);
    expect(remainingParked).toEqual(parkedIds.slice(2));

    const drained = await drainAll(buffer, 1);
    expect(drained.map(message => message._persistentId)).toEqual(liveIds);
    expect(buffer.getMessagesByIds(1, parkedIds.slice(0, 2))).toEqual([]);
    // Evicted entries keep their dedup ids, so a later hook cannot resend them.
    expect(buffer.enqueue(1, obs('Read', 'parked-0'))).toBe(0);
    expect(buffer.enqueue(1, obs('Read', 'parked-1'))).toBe(0);
  });

  test('evicts the oldest parked entries worker-wide when another session holds them', () => {
    const buffer = new SessionMessageBuffer();
    const sessions = LIVE_OBSERVER_MAX_TOTAL_MESSAGES / LIVE_OBSERVER_MAX_SESSION_MESSAGES;
    for (let sessionDbId = 1; sessionDbId <= sessions; sessionDbId++) {
      for (let i = 0; i < LIVE_OBSERVER_MAX_SESSION_MESSAGES; i++) buffer.enqueue(sessionDbId, obs('Read'));
    }
    const firstSessionIds = Array.from({ length: LIVE_OBSERVER_MAX_SESSION_MESSAGES }, (_, i) => i + 1);
    buffer.park(1, firstSessionIds, 'spent-budget');
    expect(buffer.getEvictedParkedInputCount()).toBe(0);

    expect(buffer.enqueue(sessions + 1, obs('Bash'))).toBeGreaterThan(0);
    expect(buffer.getEvictedParkedInputCount()).toBe(1);
    expect(buffer.getParkedMessages(1).map(parked => parked.messageId)).toEqual(firstSessionIds.slice(1));
    // With every slot live again, a new input is still rejected.
    for (let i = 1; i < LIVE_OBSERVER_MAX_SESSION_MESSAGES; i++) expect(buffer.enqueue(sessions + 1, obs('Bash'))).toBeGreaterThan(0);
    expect(buffer.getParkedMessages(1)).toHaveLength(0);
    expect(buffer.enqueue(sessions + 2, obs('Bash'))).toBe(0);
    expect(buffer.getEvictedParkedInputCount()).toBe(LIVE_OBSERVER_MAX_SESSION_MESSAGES);
  });

  test('clearUnclaimed preserves in-flight evidence and delivery identities', async () => {
    const buffer = new SessionMessageBuffer();
    const confirmedId = buffer.enqueue(1, obs('Read', 'confirmed'));
    expect(buffer.confirm(confirmedId)).toBe(1);
    const claimedId = buffer.enqueue(1, obs('Read', 'claimed'));
    buffer.enqueue(1, obs('Write', 'unsent'));
    const controller = new AbortController();
    const iterator = buffer.drain({ sessionDbId: 1, signal: controller.signal });

    expect((await iterator.next()).value?._persistentId).toBe(claimedId);
    expect(buffer.clearUnclaimed(1)).toBe(1);
    expect(buffer.getMessagesByIds(1, [claimedId])).toHaveLength(1);
    expect(buffer.enqueue(1, obs('Read', 'confirmed'))).toBe(0);
    expect(buffer.enqueue(1, obs('Read', 'claimed'))).toBe(0);
    expect(buffer.enqueue(1, obs('Write', 'unsent'))).toBe(0);
    expect(buffer.enqueue(1, obs('Write', 'fresh'))).toBeGreaterThan(0);

    controller.abort();
    await iterator.return?.(undefined);
  });

  test('drain ends via idle timeout when no work arrives', async () => {
    const buffer = new SessionMessageBuffer();
    const controller = new AbortController();
    let idleFired = false;
    const start = Date.now();
    const iterated: PendingMessageWithId[] = [];
    for await (const msg of buffer.drain({
      sessionDbId: 99,
      signal: controller.signal,
      idleTimeoutMs: 25,
      onIdleTimeout: () => { idleFired = true; controller.abort(); },
    })) {
      iterated.push(msg);
    }
    expect(idleFired).toBe(true);
    expect(iterated.length).toBe(0);
    expect(Date.now() - start).toBeGreaterThanOrEqual(20);
  });

  test('drain releases the idle slot early while slot waiters are parked (#5376)', async () => {
    jest.useFakeTimers();
    const buffer = new SessionMessageBuffer();
    const controller = new AbortController();
    let idleFired = false;
    const start = Date.now();
    const iterator = buffer.drain({
      sessionDbId: 100,
      signal: controller.signal,
      idleTimeoutMs: 6000,
      shouldReleaseIdleSlot: () => true,
      onIdleTimeout: () => { idleFired = true; controller.abort(); },
    });
    const next = iterator.next();
    jest.advanceTimersByTime(999);
    await Promise.resolve();
    expect(idleFired).toBe(false);
    jest.advanceTimersByTime(1);
    expect((await next).done).toBe(true);
    expect(idleFired).toBe(true);
    // Ended on the contention recheck (~1s slices), not the 6s idle timeout.
    expect(Date.now() - start).toBeLessThan(3000);
  });

  test('drain keeps the full idle timeout while no slot waiters are parked (#5376)', async () => {
    jest.useFakeTimers();
    const buffer = new SessionMessageBuffer();
    const controller = new AbortController();
    let idleFired = false;
    const start = Date.now();
    const iterator = buffer.drain({
      sessionDbId: 101,
      signal: controller.signal,
      idleTimeoutMs: 300,
      shouldReleaseIdleSlot: () => false,
      onIdleTimeout: () => { idleFired = true; controller.abort(); },
    });
    const next = iterator.next();
    jest.advanceTimersByTime(299);
    await Promise.resolve();
    expect(idleFired).toBe(false);
    jest.advanceTimersByTime(1);
    expect((await next).done).toBe(true);
    expect(idleFired).toBe(true);
    expect(Date.now() - start).toBeGreaterThanOrEqual(250);
  });

  test('drain starts the idle clock when the consumer returns, not when a message is claimed (#5376)', async () => {
    jest.useFakeTimers();
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(102, obs('Read', 'a'));
    const controller = new AbortController();
    let idleFiredAt: number | null = null;
    const iterator = buffer.drain({
      sessionDbId: 102,
      signal: controller.signal,
      idleTimeoutMs: 1500,
      onIdleTimeout: () => { idleFiredAt = Date.now(); },
    });
    const first = await iterator.next();
    expect(first.done).toBe(false);
    // Simulate a slow reply: the consumer holds the message for 1.2s before
    // asking for the next one.
    jest.advanceTimersByTime(1200);
    const returnedAt = Date.now();
    const second = iterator.next();
    jest.advanceTimersByTime(1000);
    await Promise.resolve();
    expect(idleFiredAt).toBeNull();
    jest.advanceTimersByTime(1000);
    expect((await second).done).toBe(true);
    expect(idleFiredAt).not.toBeNull();
    // The full 1.5s idle window runs from the consumer's return. Waits are
    // sliced at 1s, so it fires on the second slice (~2s after the return).
    // A clock stamped at claim time would already fire on the first slice
    // (~1s after the return), its 1.2s of processing having counted as idle.
    expect(idleFiredAt! - returnedAt).toBeGreaterThanOrEqual(1800);
    controller.abort();
  });

  test('peekTypes reflects buffered message types', () => {
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, obs('Read', 'a'));
    buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'done' });
    const types = buffer.peekTypes(1);
    expect(types).toEqual([
      { message_type: 'observation', tool_name: 'Read' },
      { message_type: 'summarize', tool_name: null },
    ]);
  });

  describe('expiry', () => {
    const START_MS = 1_700_000_000_000;
    // A fixed clock: bufferedAt and the cutoff both read Date.now(), so a spy
    // advances the buffer's own notion of age without real waiting.
    const startClock = () => jest.spyOn(Date, 'now').mockReturnValue(START_MS);

    test('expires an unclaimed input only after the default TTL and counts it', () => {
      const now = startClock();
      const buffer = new SessionMessageBuffer();
      buffer.enqueue(1, obs('Read', 'a'));

      now.mockReturnValue(START_MS + 4 * 60_000);
      buffer.enqueue(1, obs('Write', 'b'));
      expect(buffer.getPendingCount(1)).toBe(2);
      expect(buffer.getExpiredInputCount()).toBe(0);

      now.mockReturnValue(START_MS + 5 * 60_000 + 1);
      buffer.enqueue(1, obs('Edit', 'c'));
      // Only the first input is past its age; the write from a minute ago and
      // the one that triggered the prune stay buffered.
      expect(buffer.getPendingCount(1)).toBe(2);
      expect(buffer.getExpiredInputCount()).toBe(1);
    });

    test('reports the oldest waiting age across sessions without pruning or exposing payloads', () => {
      const now = startClock();
      const buffer = new SessionMessageBuffer();
      buffer.enqueue(1, obs('Read', 'claimed'));
      buffer.claimNextMatching(1, () => true);
      const parked = buffer.enqueue(1, obs('Read', 'parked'));
      buffer.park(1, [parked], 'attempt');
      expect(buffer.oldestUnclaimedInputAgeMs()).toBeNull();
      now.mockReturnValue(START_MS + 10_000);
      buffer.enqueue(2, obs('Read', 'pending'), START_MS - 900_000);
      expect(buffer.oldestUnclaimedInputAgeMs()).toBe(0);
      now.mockReturnValue(START_MS + 120_000);
      buffer.enqueue(1, obs('Read', 'newer'));
      expect(buffer.oldestUnclaimedInputAgeMs()).toBe(110_000);
      now.mockReturnValue(START_MS + 310_000);
      expect(buffer.oldestUnclaimedInputAgeMs()).toBe(190_000);
      expect(buffer.getExpiredInputCount()).toBe(0);
    });

    test('warns once in the last minute for unclaimed live work, measuring buffer time only', () => {
      const now = startClock();
      const warn = jest.spyOn(logger, 'warn');
      const buffer = new SessionMessageBuffer();
      buffer.enqueue(1, obs('Read', 'claimed'));
      buffer.claimNextMatching(1, () => true);
      const parked = buffer.enqueue(1, obs('Read', 'parked'));
      buffer.park(1, [parked], 'attempt');
      buffer.enqueue(1, obs('Read', 'pending'), START_MS - 900_000);
      now.mockReturnValue(START_MS + 239_999);
      expect(buffer.getTotalDepth()).toBe(2);
      expect(warn).not.toHaveBeenCalled();
      now.mockReturnValue(START_MS + 240_000);
      expect(buffer.getTotalDepth()).toBe(2);
      now.mockReturnValue(START_MS + 299_999);
      expect(buffer.getTotalDepth()).toBe(2);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('QUEUE', 'Live observer inputs approaching expiry', { atRisk: 1, windowMs: 60_000 });
      expect(buffer.getExpiredInputCount()).toBe(0);
    });

    test('logs bounded fingerprints only for identifiable expired live inputs, without replay', () => {
      const now = startClock();
      const warn = jest.spyOn(logger, 'warn');
      const buffer = new SessionMessageBuffer();
      buffer.enqueue(1, obs('Read', 'secret-claimed'));
      buffer.claimNextMatching(1, () => true);
      const parked = buffer.enqueue(1, obs('Read', 'secret-parked'));
      buffer.park(1, [parked], 'secret-attempt');
      buffer.enqueue(1, obs('secret-tool'));
      buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'secret-text' });
      const ids = Array.from({ length: 17 }, (_, i) => 'secret-id-' + i);
      for (const id of ids) buffer.enqueue(1, { ...obs('secret-tool', id), tool_response: 'secret-response' });
      expect(buffer.enqueue(1, obs('Read', ids[0]))).toBe(0);
      buffer.enqueue(2, obs('Read', ids[0]));
      now.mockReturnValue(START_MS + 300_000);
      expect(buffer.getTotalDepth()).toBe(1);
      expect(buffer.getExpiredInputCount()).toBe(21);
      expect(buffer.claimNextMatching(2, () => true)).toBeNull();
      expect(buffer.enqueue(1, obs('Read', ids[0]))).toBe(0);
      expect(warn).toHaveBeenCalledTimes(3);
      expect(warn.mock.calls[0][2]).toEqual({ skipped: 21, total: 21, parked: 1, unidentified: 2 });
      const chunks = warn.mock.calls.slice(1).map(call => String(call[2]?.fingerprints).split(':'));
      expect(chunks.map(chunk => chunk.length)).toEqual([16, 2]);
      expect(chunks.flat()).toEqual([...ids.map(id => expiryFingerprint(1, id)), expiryFingerprint(2, ids[0]!)]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
    });

    test('never expires claimed work: an in-flight paid request may finish', () => {
      const now = startClock();
      const buffer = new SessionMessageBuffer();
      buffer.enqueue(1, obs('Read', 'a'));
      expect(buffer.claimNextMatching(1, () => true)?.tool_name).toBe('Read');

      now.mockReturnValue(START_MS + 6 * 60_000);
      buffer.enqueue(1, obs('Write', 'b'));
      expect(buffer.getPendingCount(1)).toBe(2);
      expect(buffer.getExpiredInputCount()).toBe(0);
    });
  });

  test('counts a full-buffer skip separately from a duplicate', () => {
    const buffer = new SessionMessageBuffer();
    for (let i = 0; i < LIVE_OBSERVER_MAX_SESSION_MESSAGES; i++) {
      expect(buffer.enqueue(1, obs('Read', `full-${i}`))).toBeGreaterThan(0);
    }

    expect(buffer.enqueue(1, obs('Read', 'full-0'))).toBe(0);
    expect(buffer.getSkippedFullBufferInputCount()).toBe(0);

    expect(buffer.enqueue(1, obs('Read', 'over-cap'))).toBe(0);
    expect(buffer.getSkippedFullBufferInputCount()).toBe(1);
    expect(buffer.getInputLossSnapshot().last).toEqual({ kind: 'full_buffer', at: expect.any(Number) });
  });

  test('counts explicit discards and disposes as live losses', () => {
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, obs('Read', 'a'));
    buffer.enqueue(1, obs('Write', 'b'));

    expect(buffer.discardKeepingDedup(1)).toBe(2);
    expect(buffer.getDiscardedInputCount()).toBe(2);
    expect(buffer.getInputLossSnapshot().last?.kind).toBe('discarded');
  });

  test('counts a dispose after pending work as a discard', () => {
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(2, obs('Read', 'a'));
    buffer.dispose(2);

    expect(buffer.getDiscardedInputCount()).toBe(1);
  });

  test('counts clear and clearUnclaimed as discards', () => {
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, obs('Read', 'a'));
    buffer.enqueue(1, obs('Write', 'b'));
    expect(buffer.claimNextMatching(1, () => true)).toBeTruthy();

    expect(buffer.clearUnclaimed(1)).toBe(1);
    expect(buffer.getDiscardedInputCount()).toBe(1);

    expect(buffer.clear(1)).toBe(1);
    expect(buffer.getDiscardedInputCount()).toBe(2);
  });

  test('discards only unclaimed live work and leaves claimed and parked', () => {
    const buffer = new SessionMessageBuffer();
    const claimed = buffer.enqueue(1, obs('Read', 'claimed'));
    const parked = buffer.enqueue(1, obs('Write', 'parked'));
    buffer.enqueue(1, obs('Edit', 'unclaimed'));
    expect(buffer.claimNextMatching(1, message => message.toolUseId === 'claimed')).toBeTruthy();
    expect(buffer.park(1, [parked], 'spent-budget')).toHaveLength(1);

    expect(buffer.discardUnclaimedLiveKeepingDedup(1)).toBe(1);
    expect(buffer.getDiscardedInputCount()).toBe(1);
    expect(buffer.getPendingCount(1)).toBe(1);
    expect(buffer.getParkedMessages(1)).toHaveLength(1);
    expect(buffer.confirm(claimed)).toBe(1);
  });

  test('keeps the last loss kind and timestamp at the loss point', () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, obs('Read', 'a'));

    now.mockReturnValue(1_700_000_005_000);
    buffer.discardKeepingDedup(1);

    expect(buffer.getLastInputLoss()).toEqual({ kind: 'discarded', at: 1_700_000_005_000 });
    now.mockRestore();
  });
});
