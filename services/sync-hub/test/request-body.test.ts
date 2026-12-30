import { describe, expect, it } from "vitest";
import { readBoundedTextBody } from "../src/request-body";

// The push handler used to `await request.text()` and only then compare the
// encoded length with the cap (8 MB), so an authenticated client could make
// the Worker isolate hold an arbitrarily large body before the deliberate 413
// came back. The sync-api hub fixed the same thing in its own request-body.ts;
// the Worker copy now stops at the same point.

interface StreamedRequestOptions {
	headers?: Record<string, string>;
	onPull?: () => void;
	onCancel?: () => void;
}

function streamedRequest(chunks: Uint8Array[], options: StreamedRequestOptions = {}): Request {
	let index = 0;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			options.onPull?.();
			if (index >= chunks.length) {
				controller.close();
				return;
			}
			controller.enqueue(chunks[index]);
			index++;
		},
		cancel() {
			options.onCancel?.();
		},
	});
	return new Request("http://127.0.0.1/v1/sync/ops", {
		method: "POST",
		headers: options.headers,
		body,
		duplex: "half",
	} as RequestInit);
}

const encoder = new TextEncoder();

describe("readBoundedTextBody", () => {
	it("decodes the body the way request.text() does, including a split multibyte sequence and a BOM", async () => {
		const text = "{\"message\":\"héllo 😀\"}";
		const whole = encoder.encode(text);
		// Split the 4-byte emoji across two chunks.
		const emojiStart = whole.indexOf(0xf0);
		const chunks = [whole.slice(0, emojiStart + 2), whole.slice(emojiStart + 2)];
		const result = await readBoundedTextBody(streamedRequest(chunks), 1_000);
		expect(result).toEqual({ kind: "read", text });

		const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...whole]);
		const bomResult = await readBoundedTextBody(streamedRequest([withBom.slice(0, 2), withBom.slice(2)]), 1_000);
		expect(bomResult).toEqual({ kind: "read", text });
	});

	it("counts bytes, not characters: a body whose encoded size passes the limit is too large", async () => {
		// "ééé" is 3 characters but 6 UTF-8 bytes.
		const result = await readBoundedTextBody(streamedRequest([encoder.encode("ééé")]), 4);
		expect(result).toEqual({ kind: "too_large", limitBytes: 4 });
	});

	it("accepts a body exactly at the limit and refuses one byte more", async () => {
		const atLimit = encoder.encode("12345678");
		expect(await readBoundedTextBody(streamedRequest([atLimit]), 8)).toEqual({ kind: "read", text: "12345678" });
		const overLimit = encoder.encode("123456789");
		expect(await readBoundedTextBody(streamedRequest([overLimit]), 8)).toEqual({ kind: "too_large", limitBytes: 8 });
	});

	it("refuses a declared Content-Length over the limit without reading from the stream", async () => {
		let pulls = 0;
		let cancelled = false;
		const request = streamedRequest([new Uint8Array(4), new Uint8Array(4)], {
			headers: { "content-length": "9" },
			onPull: () => { pulls++; },
			onCancel: () => { cancelled = true; },
		});
		expect(await readBoundedTextBody(request, 8)).toEqual({ kind: "too_large", limitBytes: 8 });
		expect(cancelled).toBe(true);
		expect(pulls).toBeLessThanOrEqual(1);
	});

	it("stops reading a chunked body once the counted bytes pass the limit", async () => {
		let pulls = 0;
		let cancelled = false;
		const chunks = Array.from({ length: 50 }, () => new Uint8Array(200_000));
		const request = streamedRequest(chunks, {
			onPull: () => { pulls++; },
			onCancel: () => { cancelled = true; },
		});
		expect(await readBoundedTextBody(request, 8_000_000)).toEqual({ kind: "too_large", limitBytes: 8_000_000 });
		expect(cancelled).toBe(true);
		expect(pulls).toBeLessThanOrEqual(43);
	});

	it("trusts the counted bytes when the declared length understates the body", async () => {
		const chunks = Array.from({ length: 3 }, () => new Uint8Array(4));
		const request = streamedRequest(chunks, { headers: { "content-length": "1" } });
		expect(await readBoundedTextBody(request, 8)).toEqual({ kind: "too_large", limitBytes: 8 });
	});

	it("ignores a malformed Content-Length and counts the stream instead", async () => {
		for (const header of ["abc", "-1", "1e3"]) {
			const request = streamedRequest([new Uint8Array(9)], { headers: { "content-length": header } });
			expect(await readBoundedTextBody(request, 8)).toEqual({ kind: "too_large", limitBytes: 8 });
		}
		const small = streamedRequest([encoder.encode("ok")], { headers: { "content-length": "1e3" } });
		expect(await readBoundedTextBody(small, 8)).toEqual({ kind: "read", text: "ok" });
	});

	it("reads a request without a body as empty text", async () => {
		const request = new Request("http://127.0.0.1/v1/sync/ops", { method: "GET" });
		expect(await readBoundedTextBody(request, 8)).toEqual({ kind: "read", text: "" });
	});
});
