import { afterEach, describe, expect, jest, mock, spyOn, test } from 'bun:test';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SessionMessageBuffer } from '../../src/services/worker/SessionMessageBuffer.js';
import type { PendingMessage } from '../../src/services/worker-types.js';

const counts = { expired: 0, evicted_parked: 0, full_buffer: 0, discarded: 0 };
type LossSnapshot = {
  counts: typeof counts;
  last: { kind: 'expired' | 'evicted_parked' | 'full_buffer' | 'discarded'; at: number } | null;
};

function makeManager(
  snapshot: () => LossSnapshot,
  record: ReturnType<typeof mock> = mock(() => true),
) {
  const manager = new SessionManager({} as any);
  manager.setLossLedgerRecorder(record);
  (manager as any).buffer = {
    getPendingCount: () => 0,
    getTotalDepth: () => 0,
    getInputLossSnapshot: snapshot,
    dispose: () => {},
  };
  (manager as any).sessions = new Map();
  return { manager, record };
}

afterEach(() => {
  jest.restoreAllMocks();
  mock.restore();
});

describe('SessionManager input-loss reporting', () => {
  test('reports each delta once and flushes at shutdown', async () => {
    const { manager, record } = makeManager(() => ({
      counts: { expired: 3, evicted_parked: 1, full_buffer: 2, discarded: 4 },
      last: { kind: 'discarded', at: 123 },
    }));

    (manager as any).reportInputLoss();
    await manager.shutdownAll({ drainTimeoutMs: 0 });

    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      { expired: 3, evicted_parked: 1, full_buffer: 2, discarded: 4 },
      { kind: 'discarded', at: 123 },
    );
  });

  test('does not report the same counter twice', async () => {
    const { manager, record } = makeManager(() => ({
      counts: { expired: 1, evicted_parked: 0, full_buffer: 0, discarded: 0 },
      last: { kind: 'expired', at: 1 },
    }));

    (manager as any).reportInputLoss();
    (manager as any).reportInputLoss();
    await manager.shutdownAll({ drainTimeoutMs: 0 });

    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      { expired: 1, evicted_parked: 0, full_buffer: 0, discarded: 0 },
      { kind: 'expired', at: 1 },
    );
  });

  test('keeps pending deltas when the write fails and retries them', async () => {
    const record = mock(() => true);
    record.mockImplementationOnce(() => false);
    const { manager } = makeManager(() => ({
      counts: { expired: 2, evicted_parked: 0, full_buffer: 0, discarded: 0 },
      last: { kind: 'expired', at: 1 },
    }), record);

    (manager as any).reportInputLoss();
    (manager as any).flushInputLossLedger();
    (manager as any).flushInputLossLedger();

    expect(record).toHaveBeenCalledTimes(2);
    expect(record.mock.calls[1]).toEqual([
      { expired: 2, evicted_parked: 0, full_buffer: 0, discarded: 0 },
      { kind: 'expired', at: 1 },
    ]);
  });

  test('flushes losses seen during a successful drain before deleting', async () => {
    const calls: string[] = [];
    const record = mock(() => { calls.push('record'); return true; });
    let reads = 0;
    const { manager } = makeManager(() => {
      reads++;
      return reads === 1
        ? { counts: { ...counts }, last: null }
        : { counts: { ...counts, expired: 1 }, last: { kind: 'expired', at: 1 } };
    }, record);
    (manager as any).buffer.getPendingCount = () => 1;
    (manager as any).buffer.getTotalDepth = () => 0;
    (manager as any).sessions = new Map([[1, { sessionDbId: 1 }]]);
    spyOn(manager, 'deleteSession').mockImplementation(async () => { calls.push('delete'); });

    await manager.shutdownAll({ drainTimeoutMs: 5_000 });

    expect(calls).toEqual(['record', 'delete']);
  });

  test('flushes timeout discards before a slow deleteSession', async () => {
    const buffer = new SessionMessageBuffer();
    const obs = (toolName: string, toolUseId: string): PendingMessage =>
      ({ type: 'observation', tool_name: toolName, tool_input: {}, tool_response: {}, toolUseId });
    buffer.enqueue(1, obs('Read', 'slow-delete-a'));
    buffer.enqueue(1, obs('Write', 'slow-delete-b'));

    const calls: string[] = [];
    const record = mock(() => { calls.push('record'); return true; });
    const manager = new SessionManager({} as any);
    manager.setLossLedgerRecorder(record);
    (manager as any).buffer = buffer;
    const session = { sessionDbId: 1, abortReason: undefined, abortController: new AbortController() };
    (manager as any).sessions = new Map([[1, session]]);
    spyOn(manager, 'deleteSession').mockImplementation(async () => {
      calls.push('delete-start');
      await new Promise(resolve => setTimeout(resolve, Math.max(0, 50)));
      calls.push('delete-end');
    });

    await manager.shutdownAll({ drainTimeoutMs: 10 });

    expect(calls.indexOf('record')).toBeLessThan(calls.indexOf('delete-start'));
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ discarded: 2 }),
      expect.objectContaining({ kind: 'discarded' }),
    );
    expect(buffer.getDiscardedInputCount()).toBe(2);
  });

  test('reports a real buffer expiry through the ledger recorder', () => {
    const start = 1_700_000_000_000;
    const now = jest.spyOn(Date, 'now').mockReturnValue(start);
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, { type: 'observation', tool_name: 'Read', tool_input: {}, tool_response: {} });
    now.mockReturnValue(start + 6 * 60_000);
    buffer.getPendingCount(1);

    const record = mock(() => true);
    const manager = new SessionManager({} as any);
    manager.setLossLedgerRecorder(record);
    (manager as any).buffer = buffer;
    (manager as any).sessions = new Map();
    (manager as any).reportInputLoss();
    (manager as any).flushInputLossLedger();

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ expired: 1 }),
      { kind: 'expired', at: start + 6 * 60_000 },
    );
    now.mockRestore();
  });
});
