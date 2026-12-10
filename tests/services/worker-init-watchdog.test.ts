import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { WorkerService } from '../../src/services/worker-service.js';
import { logger } from '../../src/utils/logger.js';

// The init watchdog (#6908): one warn a minute while background init has not
// settled, naming the boot phase and the elapsed time, so a wedged init leaves
// a diagnosable log instead of a worker that serves /health and /api/ready
// pings forever while every /api route answers the gate's 503. Diagnostics
// only: the watchdog never fails or restarts the worker.

let warns: ReturnType<typeof spyOn>;

beforeEach(() => {
  warns = spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  mock.restore();
});

describe('Background init watchdog', () => {
  it('warns with the boot phase while init runs, and stops on its own once init settles', async () => {
    const worker: any = new WorkerService();
    worker.startInitWatchdog(10);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(warns).toHaveBeenCalled();
    expect(warns.mock.calls[0][0]).toBe('WORKER');
    expect(warns.mock.calls[0][1]).toBe('Background initialization still running');
    expect(warns.mock.calls[0][2]).toMatchObject({ phase: 'starting' });
    expect(warns.mock.calls.at(-1)[2].elapsedMs).toBeGreaterThan(0);

    // Settled init (here: the flag directly; initializeBackground's finally
    // calls the same stop) ends the warnings and clears the timer without
    // waiting for another tick.
    worker.initializationCompleteFlag = true;
    const warnsAtSettle = warns.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(warns.mock.calls.length).toBe(warnsAtSettle);
    expect(worker.initWatchdogTimer).toBeNull();
  });

  it('restarts cleanly: a second start replaces the first timer instead of doubling the warnings', async () => {
    const worker: any = new WorkerService();
    worker.startInitWatchdog(10);
    worker.startInitWatchdog(10);
    await new Promise(resolve => setTimeout(resolve, 40));
    // One warn per tick, not two — the first timer was stopped by the restart.
    const tickCount = warns.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(warns.mock.calls.length).toBeLessThanOrEqual(tickCount + 2);
    worker.stopInitWatchdog();
    expect(worker.initWatchdogTimer).toBeNull();
  });
});
