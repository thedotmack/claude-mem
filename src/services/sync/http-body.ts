import { MAX_ERROR_BODY_BYTES, readCappedBodyText, readCappedErrorBody } from '../../shared/capped-error-body.js';

/**
 * What the sync client reads from the hub, with a bound on each side.
 *
 * Both reads were unbounded: `res.json()` and `res.text()` buffer whatever the
 * remote origin sends, and the hub is the one origin in these flows that the
 * user does not control. The shared capped readers already exist for the
 * provider and auto-update paths; sync is the caller that was missing.
 */

/**
 * The most the client buffers from one successful hub response.
 *
 * A typical pull page is 500 ops of a few KB each, well under this. It is not
 * the largest legal page: the hub limits a page by op count, not bytes, and one
 * op body may be 256,000 bytes, so 500 of them pass 128 MB before JSON
 * escaping. SyncClient therefore treats a page over this cap as too many ops
 * and asks again for half as many. One op always fits: its body is JSON text,
 * which at most doubles when it is escaped into the page.
 */
export const MAX_SYNC_RESPONSE_BYTES = 32 * 1024 * 1024;

/** The head of a failed response's body, for the error a caller throws. */
export const MAX_SYNC_ERROR_BODY_BYTES = MAX_ERROR_BODY_BYTES;

/**
 * Parse a JSON response, refusing anything past the cap.
 *
 * A truncated document must never be parsed, which is why this reads the body
 * itself instead of letting `response.json()` buffer it first.
 */
export async function readSyncJson<T>(response: Response, maxBytes = MAX_SYNC_RESPONSE_BYTES): Promise<T> {
  return JSON.parse(await readCappedBodyText(response, maxBytes)) as T;
}

/**
 * Read at most the head of a failed response's body, then cancel the rest.
 * Callers classify on the first few hundred characters; none of them needs the
 * whole body a proxy or gateway decided to return.
 */
export function readSyncErrorBody(response: Response, maxBytes = MAX_SYNC_ERROR_BODY_BYTES): Promise<string> {
  return readCappedErrorBody(response, maxBytes);
}