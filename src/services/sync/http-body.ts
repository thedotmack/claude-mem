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
 * One pull page of `/v1/sync/changes` as JSON. A page is 500 ops, a few KB
 * each, so this is far past any legal response while still refusing a body that
 * would cost the worker hundreds of megabytes.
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