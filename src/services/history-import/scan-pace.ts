/** Work this long, then rest. One live handoff has a short default budget
 * (LIVE_OBSERVER_HANDOFF_TIMEOUT_MS) and needs several turns of the event loop, so each turn
 * has to be far shorter than that. */
const WORK_MS = 10;
/** The rest matches the work, so live capture gets half the thread. It is capped because the
 * time since the last rest can include a model call, which already left the thread free. */
const MAX_REST_MS = 50;

/** Paces a history scan on the worker's main thread. Await the result between small steps. */
export function scanPace(): () => Promise<void> {
  let startedAt = performance.now();
  return async () => {
    const worked = performance.now() - startedAt;
    if (worked < WORK_MS) return;
    await new Promise<void>(resolve => setTimeout(resolve, Math.min(worked, MAX_REST_MS)));
    startedAt = performance.now();
  };
}
