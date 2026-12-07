import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  DRAIN_POLL_MS,
  LIVE_OBSERVER_SHUTDOWN_DRAIN_FRACTION,
  drainLiveObserverWork,
  liveObserverDrainTimeoutMs,
} from '../../../src/services/worker/live-observer-drain.js';

function fakeClock() {
  let nowMs = 0;
  return {
    now: () => nowMs,
    sleep: async (ms: number) => { nowMs += ms; },
  };
}

describe('drainLiveObserverWork', () => {
  test('returns immediately when the queue is empty', async () => {
    const clock = fakeClock();
    const result = await drainLiveObserverWork({
      getPendingDepth: () => 0,
      timeoutMs: 8_000,
      pollMs: DRAIN_POLL_MS,
      now: clock.now,
      sleep: clock.sleep,
    });

    expect(result).toEqual({ drained: true, pendingCount: 0, waitedMs: 0 });
  });

  test('polls until the queue drains', async () => {
    const clock = fakeClock();
    const depths = [2, 1, 0];
    const result = await drainLiveObserverWork({
      getPendingDepth: () => depths.shift() ?? 0,
      timeoutMs: 8_000,
      pollMs: DRAIN_POLL_MS,
      now: clock.now,
      sleep: clock.sleep,
    });

    expect(result).toEqual({ drained: true, pendingCount: 0, waitedMs: 500 });
  });

  test('returns the last read count at the timeout', async () => {
    const clock = fakeClock();
    const result = await drainLiveObserverWork({
      getPendingDepth: () => 2,
      timeoutMs: 1_000,
      pollMs: DRAIN_POLL_MS,
      now: clock.now,
      sleep: clock.sleep,
    });

    expect(result).toEqual({ drained: false, pendingCount: 2, waitedMs: 1_000 });
  });

  test('a non-positive timeout reads once and does not sleep', async () => {
    const clock = fakeClock();
    let sleeps = 0;
    const result = await drainLiveObserverWork({
      getPendingDepth: () => 3,
      timeoutMs: 0,
      pollMs: DRAIN_POLL_MS,
      now: clock.now,
      sleep: async (ms: number) => { sleeps = Math.min(sleeps + 1, 10_000); await clock.sleep(ms); },
    });

    expect(result).toEqual({ drained: false, pendingCount: 3, waitedMs: 0 });
    expect(sleeps).toBe(0);
  });
});

describe('liveObserverDrainTimeoutMs', () => {
  test('gives a restart half of the platform deadline and leaves the rest for teardown', () => {
    expect(LIVE_OBSERVER_SHUTDOWN_DRAIN_FRACTION).toBe(0.5);
    expect(liveObserverDrainTimeoutMs('restart', 10_000)).toBe(5_000);
    expect(liveObserverDrainTimeoutMs('restart', 20_000)).toBe(10_000);
    expect(liveObserverDrainTimeoutMs('restart', 1_000)).toBe(500);
  });

  test('stop, signal and idle never drain', () => {
    for (const reason of ['stop', 'signal', 'idle'] as const) {
      expect(liveObserverDrainTimeoutMs(reason, 10_000)).toBe(0);
    }
  });

  test('the worker passes the shutdown reason through this budget to shutdownAll', () => {
    // WorkerService.shutdown builds its dependencies inline, so check the wiring in its source:
    // a stop, signal or idle shutdown must reach shutdownAll with a zero drain.
    const source = readFileSync(join(import.meta.dir, '../../../src/services/worker-service.ts'), 'utf8');
    expect(source).toMatch(/shutdownAll\(\{\s*drainTimeoutMs: liveObserverDrainTimeoutMs\(reason, gracefulDeadlineMs\),\s*\}\)/);
  });
});
