/** Live observer inputs are disposable, not a durable job queue. */
export const LIVE_OBSERVER_MAX_AGE_MS = 5 * 60_000;
export const LIVE_OBSERVER_MAX_SESSION_MESSAGES = 128;
export const LIVE_OBSERVER_MAX_TOTAL_MESSAGES = 1_024;

/**
 * A restart gives accepted live work at most this fraction of the platform
 * graceful-shutdown deadline. The rest of the deadline covers teardown (HTTP,
 * generators, DB, supervisor), so the drain can never consume the whole
 * shutdown window.
 */
export const LIVE_OBSERVER_SHUTDOWN_DRAIN_FRACTION = 0.5;

/** Every way a live observer input can leave the disposable buffer unsent. */
export const OBSERVER_INPUT_LOSS_KINDS = ['expired', 'evicted_parked', 'full_buffer', 'discarded'] as const;

export type ObserverInputLossKind = typeof OBSERVER_INPUT_LOSS_KINDS[number];

export interface LiveObserverInputLossSnapshot {
  counts: Record<ObserverInputLossKind, number>;
  last: { kind: ObserverInputLossKind; at: number } | null;
}

export function totalLiveObserverLoss(snapshot: LiveObserverInputLossSnapshot): number {
  return OBSERVER_INPUT_LOSS_KINDS.reduce((sum, kind) => sum + snapshot.counts[kind], 0);
}

export function isLiveObserverEvent(kind: string): kind is 'observation' | 'file_edit' | 'summarize' {
  return kind === 'observation' || kind === 'file_edit' || kind === 'summarize';
}

export function isExpiredObserverEvent(capturedAt: number, now = Date.now()): boolean {
  return !Number.isFinite(capturedAt) || now - capturedAt >= LIVE_OBSERVER_MAX_AGE_MS;
}
