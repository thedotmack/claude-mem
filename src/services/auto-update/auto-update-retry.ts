/**
 * The transient retry policy for the promoted-release fetch.
 *
 * Bun and Node expose the same network failure differently, and the promoted
 * file must be read again when the network is still associating after resume,
 * without turning a broken network into an hourly poll. This policy is the one
 * place that decides which failure is transient and how long the bounded
 * streak waits; auto-update-check.ts only applies it.
 *
 * connection-errors.ts answers a different question: it deliberately rejects
 * Bun's generic "Unable to connect" when no code names the cause, while this
 * policy must accept the getaddrinfo/connect text when a runtime exposes no
 * code. The walk below is local and bounded.
 */

/**
 * The three retries after a transient promoted-file fetch failure, in ms.
 * Wi-Fi association was observed 4 to 10 seconds after resume on the host that
 * reported this, so 1 minute catches the first window; 5 and 15 minutes cover
 * a slower DHCP/DNS handshake. Three attempts cap the extra network traffic at
 * four reads in 21 minutes before the daily check takes over.
 */
export const AUTO_UPDATE_TRANSIENT_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;

export interface AutoUpdateRetryPlan {
  retryAt: number | null;
  retryCount: number;
}

const TRANSIENT_NETWORK_ERROR_CODES: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'ECONNREFUSED',
]);

/**
 * The same codes appear in the message when a runtime exposes no `code` field
 * (Bun's observed wake failure). The prefix is required: a JSON-parse error
 * quotes the body and can contain "ENOTFOUND" without being a network failure.
 */
const TRANSIENT_NETWORK_ERROR_PATTERN = /\b(?:getaddrinfo|connect)\s+(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|ECONNREFUSED)\b/;

/** Bound the walk: a fetch error nests at most a cause plus AggregateError members; a cycle or a hostile object stops here. */
const MAX_ERROR_CHAIN_NODES = 8;

/** The largest delay bounds both the remaining delay and a stored time; a larger value is a clock step or a corrupt file, never a longer wait. */
const LARGEST_RETRY_DELAY_MS = AUTO_UPDATE_TRANSIENT_RETRY_DELAYS_MS[AUTO_UPDATE_TRANSIENT_RETRY_DELAYS_MS.length - 1];

/**
 * True for a resolver or immediate-unreachable failure that a network which is
 * still associating can produce. A connect timeout is deliberately excluded:
 * it proves the host was reachable but did not answer. A SyntaxError is skipped
 * because JSON.parse quotes the response body in its message.
 */
export function isTransientNetworkFailure(error: unknown): boolean {
  const pending: unknown[] = [error];
  let visited = 0;
  while (pending.length > 0 && visited < MAX_ERROR_CHAIN_NODES) {
    const current = pending.shift();
    visited = visited + 1;
    if (current === null || typeof current !== 'object') continue;
    if (current instanceof SyntaxError) continue;
    const record = current as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown };
    if (typeof record.code === 'string' && TRANSIENT_NETWORK_ERROR_CODES.has(record.code)) return true;
    if (typeof record.message === 'string' && TRANSIENT_NETWORK_ERROR_PATTERN.test(record.message)) return true;
    if (record.cause !== undefined) pending.push(record.cause);
    if (Array.isArray(record.errors)) pending.push(...record.errors);
  }
  return false;
}

/** The next retry in the current streak, or the reset that ends it after the third retry. */
export function planTransientRetry(now: number, retryCount: number): AutoUpdateRetryPlan {
  if (retryCount >= AUTO_UPDATE_TRANSIENT_RETRY_DELAYS_MS.length) return { retryAt: null, retryCount: 0 };
  return { retryAt: now + AUTO_UPDATE_TRANSIENT_RETRY_DELAYS_MS[retryCount], retryCount: retryCount + 1 };
}

/** The delay to arm for a pending retry, capped so a clock moved back cannot stretch it. */
export function remainingRetryDelayMs(retryAt: number, now: number): number {
  return Math.min(Math.max(0, retryAt - now), LARGEST_RETRY_DELAY_MS);
}

/**
 * The stored time to honour: a value further ahead than the largest delay is
 * clamped, not discarded. A clock moved back after a transient failure leaves
 * exactly such a value, and clearing it would lose a real retry; a corrupt
 * year-3000 value still gets one bounded attempt instead of a poll.
 */
export function clampRetryAt(retryAt: number, now: number): number {
  return Math.min(retryAt, now + LARGEST_RETRY_DELAY_MS);
}
