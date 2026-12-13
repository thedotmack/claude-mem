import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  EMPTY_OBSERVER_LOSS,
  readObserverLoss,
  recordObserverInputLoss,
  recordObserverInputLosses,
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
      lastInputLossKind: 'bogus',
      lastInputLossAt: 'now',
    }));

    const state = readObserverLoss(lossPath)!;
    expect(state.expiredObserverInputsTotal).toBe(0);
    expect(state.evictedParkedObserverInputsTotal).toBe(0);
    expect(state.skippedFullBufferObserverInputsTotal).toBe(0);
    expect(state.discardedObserverInputsTotal).toBe(2);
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
