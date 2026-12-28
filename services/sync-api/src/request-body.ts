/**
 * Bounded request-body read for the hub's capped routes.
 *
 * The push cap (MAX_PUSH_BODY_BYTES) and the origin-repair cap
 * (MAX_REPAIR_BODY_BYTES) used to be checked only after `await request.text()`
 * had buffered the whole body, so the deliberate 413 never bounded what a
 * request could make the single shared machine hold. A declared
 * Content-Length over the cap is refused before reading anything; a body
 * without a trusted length (chunked) is counted as it streams and cancelled as
 * soon as the count passes the cap. Forward mode already caps its stream
 * (forward.ts, capForwardRequestBody).
 */

export type BoundedTextBody =
	| { kind: "read"; text: string }
	| { kind: "too_large"; limitBytes: number };

/** A Content-Length header as a byte count, or null when absent or not digits (RFC 9110, section 8.6). */
function parseContentLength(header: string | null): number | null {
	if (header === null) return null;
	const trimmed = header.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const value = Number(trimmed);
	return Number.isSafeInteger(value) ? value : null;
}

/**
 * Read the body as UTF-8 text without buffering past `maxBytes`. Decoding
 * matches `request.text()`: a leading BOM is dropped and multibyte sequences
 * split across chunks decode the same way (TextDecoder with { stream: true }).
 */
export async function readBoundedTextBody(
	request: Request,
	maxBytes: number,
): Promise<BoundedTextBody> {
	const declaredLength = parseContentLength(request.headers.get("content-length"));
	if (declaredLength !== null && declaredLength > maxBytes) {
		// Refuse from the header alone; release whatever the server has buffered.
		await request.body?.cancel().catch(() => undefined);
		return { kind: "too_large", limitBytes: maxBytes };
	}
	if (request.body === null) return { kind: "read", text: "" };

	const reader = request.body.getReader();
	const decoder = new TextDecoder();
	const parts: string[] = [];
	let totalBytes = 0;
	for (;;) {
		const next = await reader.read();
		if (next.done) break;
		totalBytes += next.value.byteLength;
		if (totalBytes > maxBytes) {
			await reader.cancel().catch(() => undefined);
			return { kind: "too_large", limitBytes: maxBytes };
		}
		parts.push(decoder.decode(next.value, { stream: true }));
	}
	parts.push(decoder.decode());
	return { kind: "read", text: parts.join("") };
}
