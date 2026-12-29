/** One live transport attempt. This module is safe for native host bundles. */

/** Default live-handoff window on POSIX, where hook start-up and connect fit in 250 ms. */
const POSIX_LIVE_OBSERVER_HANDOFF_TIMEOUT_MS = 250;
/** Windows hook start-up and worker connect can exceed 250 ms, so use the measured safe window. */
const WINDOWS_LIVE_OBSERVER_HANDOFF_TIMEOUT_MS = 1000;

/** Default time a hook waits for one live handoff before reading an override. */
export function defaultLiveObserverHandoffTimeoutMs(
  platform: NodeJS.Platform = process.platform,
): number {
  return platform === 'win32'
    ? WINDOWS_LIVE_OBSERVER_HANDOFF_TIMEOUT_MS
    : POSIX_LIVE_OBSERVER_HANDOFF_TIMEOUT_MS;
}

export const LIVE_OBSERVER_HANDOFF_TIMEOUT_MS = defaultLiveObserverHandoffTimeoutMs();

export async function deliverLiveObserverHandoff(
  request: (timeoutMs: number) => Promise<Response>,
  timeoutMs: number = LIVE_OBSERVER_HANDOFF_TIMEOUT_MS,
): Promise<void> {
  const response = await request(timeoutMs);
  await response.body?.cancel();
  if (!response.ok) throw new Error(`Live observer handoff returned ${response.status}`);
}
