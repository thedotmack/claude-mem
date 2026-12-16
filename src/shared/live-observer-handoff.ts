/** One live transport attempt. This module is safe for native host bundles. */
export const LIVE_OBSERVER_HANDOFF_TIMEOUT_MS = 250;

/** The worker answered the handoff and refused it; resending the same event cannot help. */
export class LiveObserverHandoffRejectedError extends Error {
  constructor(readonly status: number) {
    super(`Live observer handoff returned ${status}`);
    this.name = 'LiveObserverHandoffRejectedError';
  }
}

export async function deliverLiveObserverHandoff(
  request: (timeoutMs: number) => Promise<Response>,
  timeoutMs: number = LIVE_OBSERVER_HANDOFF_TIMEOUT_MS,
): Promise<void> {
  const response = await request(timeoutMs);
  await response.body?.cancel();
  if (!response.ok) throw new LiveObserverHandoffRejectedError(response.status);
}
