import type { WorkerShutdownReason } from '../worker-shutdown.js';
import { LIVE_OBSERVER_SHUTDOWN_DRAIN_FRACTION } from '../../shared/observer-work-policy.js';

export { LIVE_OBSERVER_SHUTDOWN_DRAIN_FRACTION };

/** How often the drain re-reads the queue depth while work remains: 4 times a second, and each read is a RAM read. */
export const DRAIN_POLL_MS = 250;

export interface LiveObserverDrainOptions {
  /** Reads the number of live (sendable) buffered inputs. */
  getPendingDepth: () => number;
  /** Hard budget for the whole drain, in milliseconds. */
  timeoutMs: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface LiveObserverDrainResult {
  /** True when the last read saw an empty queue. */
  drained: boolean;
  /** The last queue depth read. */
  pendingCount: number;
  waitedMs: number;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));

/**
 * Wait, bounded by `timeoutMs`, for the live observer buffer to empty.
 *
 * Reads the depth once immediately, then re-reads after each poll while work
 * remains. The deadline is checked before every re-read, so the wait never
 * exceeds the budget. A non-positive timeout reads once and does not sleep.
 */
export async function drainLiveObserverWork(
  options: LiveObserverDrainOptions,
): Promise<LiveObserverDrainResult> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const pollMs = Math.max(1, options.pollMs ?? DRAIN_POLL_MS);
  const startedAt = now();
  let pendingCount = options.getPendingDepth();

  while (pendingCount > 0 && options.timeoutMs > 0) {
    const elapsed = now() - startedAt;
    if (elapsed >= options.timeoutMs) break;
    await sleep(Math.min(pollMs, options.timeoutMs - elapsed));
    if (now() - startedAt >= options.timeoutMs) break;
    pendingCount = options.getPendingDepth();
  }

  return { drained: pendingCount === 0, pendingCount, waitedMs: now() - startedAt };
}

/** Restart-only drain budget: half of the platform graceful-shutdown deadline. */
export function liveObserverDrainTimeoutMs(
  reason: WorkerShutdownReason,
  gracefulDeadlineMs: number,
): number {
  return reason === 'restart'
    ? Math.max(0, Math.floor(gracefulDeadlineMs * LIVE_OBSERVER_SHUTDOWN_DRAIN_FRACTION))
    : 0;
}
