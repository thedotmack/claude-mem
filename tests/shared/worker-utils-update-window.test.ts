import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// Eagerly evaluate paths.ts BEFORE any per-test env override: it freezes
// DATA_DIR at first evaluation. The preload already pinned CLAUDE_MEM_DATA_DIR
// to a per-run temp dir, so importing here keeps that stable root.
import { DATA_DIR } from '../../src/shared/paths.js';

const STATE_DIR = join(DATA_DIR, 'state');
const FAILURES_PATH = join(STATE_DIR, 'hook-failures.json');
const AUTO_UPDATE_STATE_PATH = join(DATA_DIR, 'auto-update-state.json');

/**
 * The outage latch must not fire while the updater's own attempt is applying:
 * a planned worker restart trips the "unreachable" counter in every open
 * session (#6450), and the notice told users to run `restart` while the new
 * worker was already coming up. While an attempt is in flight and fresh,
 * the counter still grows but the latch stays open; the first hook after the
 * attempt's supervisor deadline trips it if the worker is still down.
 */
function writeAutoUpdateState(attempt: Record<string, unknown> | null, extra: Record<string, unknown> = {}): void {
  writeFileSync(AUTO_UPDATE_STATE_PATH, JSON.stringify({ inFlightAttempt: attempt, ...extra }), 'utf-8');
}

function latchState(): { consecutiveFailures: number; thresholdTripped: boolean } {
  const parsed = JSON.parse(readFileSync(FAILURES_PATH, 'utf-8')) as { consecutiveFailures: number; thresholdTripped: boolean };
  return { consecutiveFailures: parsed.consecutiveFailures, thresholdTripped: parsed.thresholdTripped };
}

async function importWorkerUtilsFresh() {
  return import(`../../src/shared/worker-utils.js?worker-utils-update-window=${Date.now()}-${Math.random()}`);
}

/** Cross the default fail-loud threshold (3) as three hook processes. */
async function crossThreshold(workerUtils: any): Promise<void> {
  for (let processNumber = 1; processNumber <= 3; processNumber++) {
    workerUtils.resetWorkerUnreachableState();
    await workerUtils.recordWorkerUnreachable();
  }
}

describe('recordWorkerUnreachable — an applying update defers the latch', () => {
  const originalTelemetry = process.env.CLAUDE_MEM_TELEMETRY;

  beforeEach(() => {
    process.env.CLAUDE_MEM_TELEMETRY = '0';
    mkdirSync(STATE_DIR, { recursive: true });
    if (existsSync(FAILURES_PATH)) rmSync(FAILURES_PATH);
    if (existsSync(AUTO_UPDATE_STATE_PATH)) rmSync(AUTO_UPDATE_STATE_PATH);
  });

  afterEach(() => {
    if (existsSync(AUTO_UPDATE_STATE_PATH)) rmSync(AUTO_UPDATE_STATE_PATH);
    if (originalTelemetry === undefined) delete process.env.CLAUDE_MEM_TELEMETRY;
    else process.env.CLAUDE_MEM_TELEMETRY = originalTelemetry;
  });

  it('counts failures but does not trip the latch while the attempt is fresh', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    writeAutoUpdateState({
      targetVersion: '17.0.2', previousVersion: '17.0.1',
      startedAt: Date.now() - 1_000, supervisorPid: null, supervisorDeadlineMs: 30 * 60_000,
    });

    await crossThreshold(workerUtils);

    const state = latchState();
    expect(state.consecutiveFailures).toBe(3);
    expect(state.thresholdTripped).toBe(false);
  });

  it('trips the latch on the first hook after the attempt\u2019s supervisor deadline', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    // The attempt has run past its own recorded bound: the updater is no
    // longer the explanation, so an unreachable worker is an outage again.
    writeAutoUpdateState({
      targetVersion: '17.0.2', previousVersion: '17.0.1',
      startedAt: Date.now() - 31 * 60_000, supervisorPid: 12345, supervisorDeadlineMs: 30 * 60_000,
    });

    await crossThreshold(workerUtils);

    expect(latchState().thresholdTripped).toBe(true);
  });

  it('judges an attempt without a recorded deadline by the fallback ceiling', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    // A file written before supervisorDeadlineMs existed: fresh inside the
    // 15-minute fallback, stale past it.
    writeAutoUpdateState({
      targetVersion: '17.0.2', previousVersion: '17.0.1',
      startedAt: Date.now() - 1_000, supervisorPid: null,
    });
    workerUtils.resetWorkerUnreachableState();
    await workerUtils.recordWorkerUnreachable();
    expect(latchState().thresholdTripped).toBe(false);

    writeAutoUpdateState({
      targetVersion: '17.0.2', previousVersion: '17.0.1',
      startedAt: Date.now() - 16 * 60_000, supervisorPid: null,
    });
    workerUtils.resetWorkerUnreachableState();
    await workerUtils.recordWorkerUnreachable();
    workerUtils.resetWorkerUnreachableState();
    await workerUtils.recordWorkerUnreachable();
    expect(latchState().thresholdTripped).toBe(true);
  });

  it('behaves unchanged without an attempt, and fails toward the notice on an unreadable file', async () => {
    const workerUtils = await importWorkerUtilsFresh();
    await crossThreshold(workerUtils);
    expect(latchState().thresholdTripped).toBe(true);

    if (existsSync(FAILURES_PATH)) rmSync(FAILURES_PATH);
    writeFileSync(AUTO_UPDATE_STATE_PATH, '{not json', 'utf-8');
    await crossThreshold(workerUtils);
    expect(latchState().thresholdTripped).toBe(true);
  });
});
