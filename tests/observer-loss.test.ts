import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  EMPTY_OBSERVER_LOSS,
  readObserverLoss,
  recordObserverInputLoss,
  recordObserverInputLosses,
  recordSkippedHandoffLoss,
  toObserverLossStatus,
} from '../src/shared/observer-loss.js';

let dataDir: string;
let lossPath: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'claude-mem-observer-loss-'));
  lossPath = join(dataDir, 'observer-loss.json');
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

describe('observer-loss ledger', () => {
  it('persists cumulative totals across reads and simulates a restart', () => {
    recordObserverInputLoss('expired', 3, lossPath);
    expect(readObserverLoss(lossPath)!.expiredObserverInputsTotal).toBe(3);

    recordObserverInputLosses({ expired: 1 }, { kind: 'expired', at: 123 }, lossPath);
    expect(readObserverLoss(lossPath)!.expiredObserverInputsTotal).toBe(4);
  });

  it('adds every kind without resetting the others', () => {
    recordObserverInputLosses({
      expired: 3,
      evicted_parked: 1,
      full_buffer: 2,
      discarded: 4,
    }, { kind: 'discarded', at: 999 }, lossPath);

    const state = readObserverLoss(lossPath)!;
    expect(state.expiredObserverInputsTotal).toBe(3);
    expect(state.evictedParkedObserverInputsTotal).toBe(1);
    expect(state.skippedFullBufferObserverInputsTotal).toBe(2);
    expect(state.discardedObserverInputsTotal).toBe(4);
    expect(state.lastInputLossKind).toBe('discarded');
    expect(state.lastInputLossAt).toBe(999);
  });

  it('uses the loss timestamp provided by the buffer, not the flush time', () => {
    recordObserverInputLosses({ full_buffer: 1 }, { kind: 'full_buffer', at: 1_700_000_000_123 }, lossPath);
    expect(readObserverLoss(lossPath)!.lastInputLossAt).toBe(1_700_000_000_123);
  });

  it('counts skipped hook handoffs alongside the worker-side totals', () => {
    recordObserverInputLosses({ expired: 2 }, { kind: 'expired', at: 1_700_000_000_123 }, lossPath);
    expect(recordSkippedHandoffLoss(1_700_000_000_456, lossPath)).toBe(true);
    expect(recordSkippedHandoffLoss(1_700_000_000_789, lossPath)).toBe(true);

    const state = readObserverLoss(lossPath)!;
    expect(state.expiredObserverInputsTotal).toBe(2);
    expect(state.skippedHandoffObserverInputsTotal).toBe(2);
    expect(state.lastInputLossAt).toBe(1_700_000_000_789);
    expect(state.lastInputLossKind).toBe('handoff_skipped');
  });

  it('reads a persisted handoff_skipped last loss kind', () => {
    writeFileSync(lossPath, JSON.stringify({
      skippedHandoffObserverInputsTotal: 5,
      lastInputLossKind: 'handoff_skipped',
      lastInputLossAt: 42,
    }));
    const state = readObserverLoss(lossPath)!;
    expect(state.skippedHandoffObserverInputsTotal).toBe(5);
    expect(state.lastInputLossKind).toBe('handoff_skipped');
    expect(state.lastInputLossAt).toBe(42);
  });

  it('keeps the handoff total when a buffer delta is recorded later', () => {
    recordSkippedHandoffLoss(1_700_000_000_000, lossPath);
    recordObserverInputLoss('discarded', 1, lossPath);

    const state = readObserverLoss(lossPath)!;
    expect(state.skippedHandoffObserverInputsTotal).toBe(1);
    expect(state.discardedObserverInputsTotal).toBe(1);
    expect(state.lastInputLossKind).toBe('discarded');
  });

  it('keeps a newer hook skip as the last loss when an older worker loss is saved after it', () => {
    // The worker saves losses up to a second late with their original times.
    recordSkippedHandoffLoss(1_700_000_002_000, lossPath);
    recordObserverInputLosses({ expired: 1 }, { kind: 'expired', at: 1_700_000_001_000 }, lossPath);

    const state = readObserverLoss(lossPath)!;
    expect(state.expiredObserverInputsTotal).toBe(1);
    expect(state.skippedHandoffObserverInputsTotal).toBe(1);
    expect(state.lastInputLossAt).toBe(1_700_000_002_000);
    expect(state.lastInputLossKind).toBe('handoff_skipped');
  });

  it('keeps a newer worker loss as the last loss when an older hook skip is counted after it', () => {
    recordObserverInputLosses({ discarded: 1 }, { kind: 'discarded', at: 1_700_000_002_000 }, lossPath);
    recordSkippedHandoffLoss(1_700_000_001_000, lossPath);

    const state = readObserverLoss(lossPath)!;
    expect(state.skippedHandoffObserverInputsTotal).toBe(1);
    expect(state.lastInputLossAt).toBe(1_700_000_002_000);
    expect(state.lastInputLossKind).toBe('discarded');
  });

  it('does not wait past its budget or write unlocked when another process holds the ledger lock', () => {
    recordObserverInputLoss('expired', 3, lossPath);
    writeFileSync(`${lossPath}.lock`, '99999');

    const startedAt = Date.now();
    expect(recordSkippedHandoffLoss(Date.now(), lossPath, 50)).toBe(false);
    // The worker-side writer would wait up to 2 s here.
    expect(Date.now() - startedAt).toBeLessThan(1_000);

    const state = readObserverLoss(lossPath)!;
    expect(state.expiredObserverInputsTotal).toBe(3);
    expect(state.skippedHandoffObserverInputsTotal).toBe(0);
    expect(state.lastInputLossKind).toBe('expired');
  });

  it('reads a missing or corrupt file as null and projects zero totals', () => {
    expect(readObserverLoss(lossPath)).toBeNull();
    expect(toObserverLossStatus(null)).toEqual(EMPTY_OBSERVER_LOSS);
  });

  it('overwrites a corrupt loss file without touching the health ledger', () => {
    writeFileSync(lossPath, '{not json');
    expect(recordObserverInputLoss('expired', 1, lossPath)).toBe(true);
    expect(readObserverLoss(lossPath)!.expiredObserverInputsTotal).toBe(1);
  });

  it('ignores non-numeric totals and an unknown last kind', () => {
    writeFileSync(lossPath, JSON.stringify({
      expiredObserverInputsTotal: '3',
      evictedParkedObserverInputsTotal: -1,
      skippedFullBufferObserverInputsTotal: null,
      discardedObserverInputsTotal: 2,
      skippedHandoffObserverInputsTotal: 'many',
      lastInputLossKind: 'bogus',
      lastInputLossAt: 'now',
    }));

    const state = readObserverLoss(lossPath)!;
    expect(state.expiredObserverInputsTotal).toBe(0);
    expect(state.evictedParkedObserverInputsTotal).toBe(0);
    expect(state.skippedFullBufferObserverInputsTotal).toBe(0);
    expect(state.discardedObserverInputsTotal).toBe(2);
    expect(state.skippedHandoffObserverInputsTotal).toBe(0);
    expect(state.lastInputLossKind).toBeNull();
    expect(state.lastInputLossAt).toBeNull();
  });

  it('treats a non-object JSON document as corrupt', () => {
    for (const body of ['[]', '"x"', 'null']) {
      writeFileSync(lossPath, body);
      expect(readObserverLoss(lossPath)).toBeNull();
    }
  });

  it('serializes two writers without losing an increment', async () => {
    const moduleUrl = new URL('../src/shared/observer-loss.ts', import.meta.url).href;
    const script = `import { recordObserverInputLoss } from ${JSON.stringify(moduleUrl)}; for (let i = 0; i < 5; i++) recordObserverInputLoss('expired', 1, ${JSON.stringify(lossPath)});`;
    const run = () => Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'inherit' }).exited;
    const exits = await Promise.all([run(), run()]);

    expect(exits).toEqual([0, 0]);
    expect(readObserverLoss(lossPath)!.expiredObserverInputsTotal).toBe(10);
  });

  it('returns false and keeps the process alive when the file cannot be written', () => {
    const blocker = join(dataDir, 'not-a-directory');
    writeFileSync(blocker, 'x');
    expect(recordObserverInputLoss('expired', 1, join(blocker, 'observer-loss.json'))).toBe(false);
  });

  it('leaves no temporary file behind after an atomic write', () => {
    recordObserverInputLoss('expired', 1, lossPath);
    expect(readdirSync(dataDir).filter(name => name.includes('.tmp'))).toEqual([]);
    expect(JSON.parse(readFileSync(lossPath, 'utf-8')).expiredObserverInputsTotal).toBe(1);
  });
});
