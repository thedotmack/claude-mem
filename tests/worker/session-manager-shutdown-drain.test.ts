import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SessionMessageBuffer } from '../../src/services/worker/SessionMessageBuffer.js';
import { logger } from '../../src/utils/logger.js';
import type { PendingMessage } from '../../src/services/worker-types.js';

function emptyLossSnapshot() {
  return {
    counts: { expired: 0, evicted_parked: 0, full_buffer: 0, discarded: 0 },
    last: null,
  };
}

function makeManager(depth: () => number, losses = () => emptyLossSnapshot()) {
  const calls: string[] = [];
  const manager = new SessionManager({} as any);
  (manager as any).buffer = {
    getPendingCount: () => 2,
    getTotalDepth: () => { calls.push('drain'); return depth(); },
    getInputLossSnapshot: losses,
    discardUnclaimedLiveKeepingDedup: () => { calls.push('discard'); return 2; },
    dispose: () => {},
  };
  (manager as any).sessions = new Map([[1, {
    sessionDbId: 1,
    abortReason: undefined,
    abortController: new AbortController(),
  }]]);
  const deleteSession = spyOn(manager, 'deleteSession').mockImplementation(async () => {
    calls.push('delete');
  });
  return { manager, calls, deleteSession };
}

afterEach(() => {
  mock.restore();
});

describe('SessionManager.shutdownAll — live observer drain', () => {
  test('drains pending live work before deleting sessions', async () => {
    const { manager, calls } = makeManager(() => 0);
    await manager.shutdownAll({ drainTimeoutMs: 8_000 });
    expect(calls).toEqual(['drain', 'delete']);
  });

  test('does not drain when the timeout is zero', async () => {
    const { manager, calls } = makeManager(() => 2);
    await manager.shutdownAll({ drainTimeoutMs: 0 });
    expect(calls).toEqual(['delete']);
  });

  test('warns about the timeout and still deletes', async () => {
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    const { manager, calls } = makeManager(() => 1);

    await manager.shutdownAll({ drainTimeoutMs: 10 });

    expect(calls).toEqual(['drain', 'discard', 'delete']);
    expect(warn).toHaveBeenCalledWith(
      'SESSION',
      'Live observer drain timed out before shutdown; remaining unclaimed inputs will be discarded',
      expect.objectContaining({ pendingCount: 1 }),
    );
  });

  test('a timeout aborts the generator and counts the remaining unclaimed inputs before deletion', async () => {
    const buffer = new SessionMessageBuffer();
    const obs = (toolName: string, toolUseId: string): PendingMessage =>
      ({ type: 'observation', tool_name: toolName, tool_input: {}, tool_response: {}, toolUseId });
    buffer.enqueue(1, obs('Read', 'timeout-a'));
    buffer.enqueue(1, obs('Write', 'timeout-b'));

    const manager = new SessionManager({} as any);
    (manager as any).buffer = buffer;
    const session = { sessionDbId: 1, abortReason: undefined, abortController: new AbortController() };
    (manager as any).sessions = new Map([[1, session]]);
    let discardedAtDelete = -1;
    const deleteSession = spyOn(manager, 'deleteSession').mockImplementation(async () => {
      discardedAtDelete = buffer.getDiscardedInputCount();
    });

    await manager.shutdownAll({ drainTimeoutMs: 10 });

    expect(session.abortController.signal.aborted).toBe(true);
    expect(deleteSession).toHaveBeenCalledTimes(1);
    expect(discardedAtDelete).toBe(2);
    expect(buffer.getDiscardedInputCount()).toBe(2);
  });

  test('a request confirmed before the timeout is not counted as discarded', async () => {
    const buffer = new SessionMessageBuffer();
    const obs = (toolName: string, toolUseId: string): PendingMessage =>
      ({ type: 'observation', tool_name: toolName, tool_input: {}, tool_response: {}, toolUseId });
    const first = buffer.enqueue(1, obs('Read', 'early-confirm-a'));
    buffer.enqueue(1, obs('Write', 'timeout-b'));
    buffer.confirm(first);

    const manager = new SessionManager({} as any);
    (manager as any).buffer = buffer;
    (manager as any).sessions = new Map([[1, {
      sessionDbId: 1,
      abortReason: undefined,
      abortController: new AbortController(),
    }]]);
    spyOn(manager, 'deleteSession').mockImplementation(async () => {});

    await manager.shutdownAll({ drainTimeoutMs: 10 });

    expect(buffer.getDiscardedInputCount()).toBe(1);
  });

  test('a timeout leaves claimed in-flight work and parked batches for deleteSession', async () => {
    const buffer = new SessionMessageBuffer();
    const obs = (toolName: string, toolUseId: string): PendingMessage =>
      ({ type: 'observation', tool_name: toolName, tool_input: {}, tool_response: {}, toolUseId });
    const claimed = buffer.enqueue(1, obs('Read', 'claimed'));
    const parked = buffer.enqueue(1, obs('Write', 'parked'));
    buffer.enqueue(1, obs('Edit', 'unclaimed'));
    expect(buffer.claimNextMatching(1, message => message.toolUseId === 'claimed')).toBeTruthy();
    expect(buffer.park(1, [parked], 'spent-budget')).toHaveLength(1);

    const manager = new SessionManager({} as any);
    (manager as any).buffer = buffer;
    (manager as any).sessions = new Map([[1, {
      sessionDbId: 1,
      abortReason: undefined,
      abortController: new AbortController(),
    }]]);
    spyOn(manager, 'deleteSession').mockImplementation(async () => {});

    await manager.shutdownAll({ drainTimeoutMs: 10 });

    expect(buffer.getDiscardedInputCount()).toBe(1);
    expect(buffer.getPendingCount(1)).toBe(1);
    expect(buffer.getParkedMessages(1)).toHaveLength(1);
    expect(buffer.confirm(claimed)).toBe(1);
  });

  test('a throwing queue probe does not block deletion', async () => {
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    const manager = new SessionManager({} as any);
    (manager as any).buffer = {
      getPendingCount: () => 2,
      getTotalDepth: () => { throw new Error('queue unreadable'); },
      getInputLossSnapshot: () => emptyLossSnapshot(),
      discardUnclaimedLiveKeepingDedup: () => 2,
      dispose: () => {},
    };
    (manager as any).sessions = new Map([[1, {
      sessionDbId: 1,
      abortReason: undefined,
      abortController: new AbortController(),
    }]]);
    const deleteSession = spyOn(manager, 'deleteSession').mockImplementation(async () => {});

    await manager.shutdownAll({ drainTimeoutMs: 8_000 });

    expect(deleteSession).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
  });

  test('a real buffer confirms work before deletion', async () => {
    const buffer = new SessionMessageBuffer();
    const obs = (toolName: string, toolUseId: string): PendingMessage =>
      ({ type: 'observation', tool_name: toolName, tool_input: {}, tool_response: {}, toolUseId });
    const ids = [1, 2, 3, 4, 5].map(i => buffer.enqueue(1, obs('Read', `confirm-${i}`)));

    const manager = new SessionManager({} as any);
    (manager as any).buffer = buffer;
    (manager as any).sessions = new Map([[1, {
      sessionDbId: 1,
      abortReason: undefined,
      abortController: new AbortController(),
    }]]);
    let pendingAtDelete = -1;
    const deleteSession = spyOn(manager, 'deleteSession').mockImplementation(async () => {
      pendingAtDelete = buffer.getPendingCount(1);
    });

    const shutdown = manager.shutdownAll({ drainTimeoutMs: 2_000 });
    queueMicrotask(() => { for (const id of ids) buffer.confirm(id); });
    await shutdown;

    expect(deleteSession).toHaveBeenCalledTimes(1);
    expect(pendingAtDelete).toBe(0);
  });

  test('logs losses during a drain instead of claiming confirmation', async () => {
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    let calls = 0;
    const losses = () => {
      const first = calls === 0;
      calls = Math.min(calls + 1, 10);
      return first
        ? emptyLossSnapshot()
        : { counts: { expired: 2, evicted_parked: 0, full_buffer: 0, discarded: 0 }, last: { kind: 'expired', at: 1 } };
    };
    const { manager } = makeManager(() => 0, losses);

    await manager.shutdownAll({ drainTimeoutMs: 8_000 });

    expect(warn).toHaveBeenCalledWith(
      'SESSION',
      'Live observer drain emptied the queue with input losses; see observer-loss.json',
      expect.objectContaining({ lostDuringDrain: 2 }),
    );
  });
});
