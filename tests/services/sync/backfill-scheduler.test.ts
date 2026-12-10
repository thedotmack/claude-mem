import { describe, expect, test } from 'bun:test';
import {
  estimateBacklogRemaining,
  orderByBacklogRemaining,
  runBackfillSweep,
} from '../../../src/services/sync/backfill-scheduler.js';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('runBackfillSweep', () => {
  test('a slow project holds only its own slot: later small projects finish first', async () => {
    const slow = deferred<'completed'>();
    const finished: string[] = [];
    const runOne = (p: string) => (p === 'A' ? slow.promise : Promise.resolve('completed' as const))
      .then((o) => { finished.push(p); return o; });
    const sweep = runBackfillSweep(['A', 'B', 'C', 'D', 'E'], 3, runOne, () => true);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(finished).toEqual(['B', 'C', 'D', 'E']);
    slow.resolve('completed');
    const result = await sweep;
    expect(result.completed).toEqual(['B', 'C', 'D', 'E', 'A']);
    expect(result.incomplete).toEqual([]);
    expect(result.notStarted).toEqual([]);
    expect(result.stoppedEarly).toBe(false);
  });

  test('never exceeds the concurrency bound', async () => {
    let active = 0, peak = 0;
    const runOne = async () => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 1));
      active--; return 'completed' as const;
    };
    await runBackfillSweep(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 3, runOne, () => true);
    expect(peak).toBe(3);
  });

  test('concurrency is clamped to at least 1 and truncated', async () => {
    const order: string[] = [];
    const runOne = async (p: string) => { order.push(p); return 'completed' as const; };
    const r1 = await runBackfillSweep(['a', 'b', 'c'], 1, runOne, () => true);
    expect(order).toEqual(['a', 'b', 'c']);
    expect(r1.completed).toEqual(['a', 'b', 'c']);
    expect(r1.stoppedEarly).toBe(false);
    const r0 = await runBackfillSweep(['x'], 0, runOne, () => true);
    expect(r0.completed).toEqual(['x']);
    expect(r0.notStarted).toEqual([]);
    // Real truncation: 2.9 -> 2 workers (measured peak, not just the low clamp 0/1).
    let active2 = 0, peak2 = 0;
    const runTracked = async () => {
      active2++; peak2 = Math.max(peak2, active2);
      await new Promise((r) => setTimeout(r, 1));
      active2--; return 'completed' as const;
    };
    await runBackfillSweep(['a', 'b', 'c', 'd'], 2.9, runTracked, () => true);
    expect(peak2).toBe(2);
    // Length ceiling: concurrency >> items bounds workers to items.length (peak = 2, never above).
    peak2 = 0; active2 = 0;
    await runBackfillSweep(['a', 'b'], 99, runTracked, () => true);
    expect(peak2).toBe(2);
  });

  test('a rejecting project is isolated and reported via onError', async () => {
    const errors: string[] = [];
    const result = await runBackfillSweep(['ok', 'boom', 'ok2'], 2,
      async (p) => { if (p === 'boom') throw new Error('kaput'); return 'completed'; },
      () => true,
      (item, error) => errors.push(`${item}:${(error as Error).message}`));
    expect(result.completed).toEqual(['ok', 'ok2']);
    expect(result.incomplete).toEqual(['boom']);
    expect(errors).toEqual(['boom:kaput']);
  });

  test('a synchronously throwing runOne is isolated the same way', async () => {
    const errors: string[] = [];
    const runOne = ((p: string) => {
      if (p === 'boom') throw new Error('sync kaput');
      return Promise.resolve('completed' as const);
    }) as (p: string) => Promise<'completed' | 'incomplete'>;
    const result = await runBackfillSweep(['ok', 'boom'], 2, runOne, () => true,
      (item, error) => errors.push(`${item}:${(error as Error).message}`));
    expect(result.completed).toEqual(['ok']);
    expect(result.incomplete).toEqual(['boom']);
    expect(errors).toEqual(['boom:sync kaput']);
  });

  test('throwing callbacks cannot abort the sweep', async () => {
    // onError throws: the project stays incomplete, the others finish.
    const r1 = await runBackfillSweep(['boom', 'ok'], 2,
      async (p) => { if (p === 'boom') throw new Error('x'); return 'completed'; },
      () => true,
      () => { throw new Error('onError kaput'); });
    expect(r1.incomplete).toEqual(['boom']);
    expect(r1.completed).toEqual(['ok']);
    // shouldContinue throws after the first pull: clean stop, no rejection.
    let calls = 0;
    const gates = { A: deferred<'completed'>(), B: deferred<'completed'>() };
    const started: string[] = [];
    const sweep = runBackfillSweep(['A', 'B', 'C'], 2,
      (p: string) => { started.push(p); return gates[p as 'A' | 'B'].promise; },
      () => { calls++; if (calls > 2) throw new Error('guard kaput'); return true; });
    gates.A.resolve('completed'); gates.B.resolve('completed');
    const r2 = await sweep;
    expect(started).toEqual(['A', 'B']);
    expect(r2.stoppedEarly).toBe(true);
    expect(r2.notStarted).toEqual(['C']);
  });

  test('stops pulling new projects when shouldContinue flips, in-flight finish', async () => {
    let allow = true;
    const gateA = deferred<'completed'>();
    const gateB = deferred<'completed'>();
    const started: string[] = [];
    const runOne = (p: string) => {
      started.push(p);
      return p === 'A' ? gateA.promise : p === 'B' ? gateB.promise : Promise.resolve('completed' as const);
    };
    const sweep = runBackfillSweep(['A', 'B', 'C', 'D'], 2, runOne, () => allow);
    // Let the workers start and pull A and B before the flip.
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toEqual(['A', 'B']);
    allow = false;
    gateA.resolve('completed'); gateB.resolve('completed');
    const result = await sweep;
    expect(started).toEqual(['A', 'B']);
    expect(result.stoppedEarly).toBe(true);
    expect(result.notStarted).toEqual(['C', 'D']);
  });

  test('empty list resolves immediately without consulting shouldContinue', async () => {
    let consulted = false;
    const result = await runBackfillSweep([], 3, async () => 'completed' as const, () => { consulted = true; return true; });
    expect(result).toEqual({ completed: [], incomplete: [], notStarted: [], stoppedEarly: false });
    expect(consulted).toBe(false);
  });
});

describe('orderByBacklogRemaining', () => {
  test('ascending remaining, name tie-break, input untouched', () => {
    const items = ['big', 'small-b', 'small-a'];
    const remaining = new Map([['big', 9000], ['small-b', 1], ['small-a', 1]]);
    const ordered = orderByBacklogRemaining(items, (p) => remaining.get(p)!, (p) => p);
    expect(ordered).toEqual(['small-a', 'small-b', 'big']);
    expect(items).toEqual(['big', 'small-b', 'small-a']);
  });

  test('a small project at a high id sorts before a big project at low ids (exact counts)', () => {
    // Exact counts: small = 1 row behind, big = 300, regardless of id space.
    const counts = new Map([['small', 1], ['big', 300]]);
    const ordered = orderByBacklogRemaining(['big', 'small'], (p) => counts.get(p)!, (p) => p);
    expect(ordered).toEqual(['small', 'big']);
  });
});

describe('estimateBacklogRemaining', () => {
  test('sums exact per-kind counts behind each watermark', () => {
    const total = estimateBacklogRemaining(
      { observations: 2, summaries: 5, prompts: 0 },
      (kind, wm) => ({ observations: 3, summaries: 0, prompts: 4 })[kind]);
    expect(total).toBe(7);
  });

  test('rebuildPending counts from zero, ignoring the stale watermark', () => {
    const seen: number[] = [];
    const total = estimateBacklogRemaining(
      { observations: 900, summaries: 800, prompts: 700, rebuildPending: true },
      (kind, wm) => { seen.push(wm); return 42; });
    expect(total).toBe(126);
    expect(seen).toEqual([0, 0, 0]);
  });

  test('pending ids at or below the watermark are added once, disjoint from the tail', () => {
    // watermark observations=10, counted tail = 5 (ids > 10); pending [3, 10, 12]:
    // 3 and 10 are <= wm (reprocessed), 12 is already in the counted tail.
    const total = estimateBacklogRemaining(
      { observations: 10, summaries: 0, prompts: 0, pending: { observations: [3, 10, 12] } },
      (kind) => (kind === 'observations' ? 5 : 0));
    expect(total).toBe(5 + 2);
  });

  test('pending ids below the watermark only count when their row still exists', () => {
    const seen: Array<[string, number[]]> = [];
    const total = estimateBacklogRemaining(
      { observations: 10, summaries: 5, prompts: 0, pending: { observations: [3, 10, 12], summaries: [2, 99] } },
      (kind) => (kind === 'observations' ? 5 : 0),
      (kind, ids) => { seen.push([kind, [...ids]]); return 1; });
    // observations: tail 5 + only 1 of [3, 10] still exists; summaries: tail 0 + 1 of [2] (99 > wm 5 excluded).
    expect(total).toBe(7);
    expect(seen).toEqual([['observations', [3, 10]], ['summaries', [2]]]);
  });

  test('a throwing countBehind propagates to the caller', () => {
    expect(() => estimateBacklogRemaining(
      { observations: 0, summaries: 0, prompts: 0 },
      () => { throw new Error('db gone'); })).toThrow('db gone');
  });
});
