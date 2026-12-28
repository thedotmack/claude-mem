import { describe, expect, it } from "bun:test";
import { loadEnv } from "../src/env";
import { handleOriginRepair, handlePushOps } from "../src/index";
import { MAX_PUSH_BODY_BYTES, MAX_REPAIR_BODY_BYTES } from "../src/limits";
import { readBoundedTextBody } from "../src/request-body";
import type { HubStore } from "../src/store";

// sync-api hub mode used to `await request.text()` and only then compare the
// encoded length with the cap (8 MB push, 520 KB repair), so an authenticated
// client could make the single shared 1 GB machine buffer an arbitrarily large
// body before the deliberate 413 came back. Forward mode already caps its
// stream (forward.ts, #6677); hub mode now stops at the same point.

const env = loadEnv({
	DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/unused",
	PORT: "0",
	HOST: "127.0.0.1",
});

/** A store that fails loudly if a refused body ever reaches it. */
function untouchableStore(): HubStore {
	return new Proxy({} as HubStore, {
		get(_target, property) {
			throw new Error(`store.${String(property)} must not be called for a refused body`);
		},
	});
}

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
		// The stream itself may pre-pull one chunk (ReadableStream high water mark); what matters is
		// that the reader never asks for a chunk and cancels the stream instead.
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
		// 50 chunks of 200,000 bytes (10 MB); the cap is 8,000,000 bytes.
		const chunks = Array.from({ length: 50 }, () => new Uint8Array(200_000));
		const request = streamedRequest(chunks, {
			onPull: () => { pulls++; },
			onCancel: () => { cancelled = true; },
		});
		expect(await readBoundedTextBody(request, 8_000_000)).toEqual({ kind: "too_large", limitBytes: 8_000_000 });
		expect(cancelled).toBe(true);
		// It stopped near the cap instead of draining all 50 chunks.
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

describe("hub push body cap", () => {
	const tooLarge = { error: `request body exceeds ${MAX_PUSH_BODY_BYTES} bytes — split the batch` };

	it("refuses an over-cap chunked push with the split-the-batch 413 without reading it whole or touching the store", async () => {
		let pulls = 0;
		let cancelled = false;
		const chunks = Array.from({ length: 50 }, () => new Uint8Array(200_000));
		const request = streamedRequest(chunks, {
			onPull: () => { pulls++; },
			onCancel: () => { cancelled = true; },
		});
		const response = await handlePushOps(request, { env, store: untouchableStore() }, "user-1", "device-1", null);
		expect(response.status).toBe(413);
		expect(await response.json()).toEqual(tooLarge);
		expect(cancelled).toBe(true);
		expect(pulls).toBeLessThanOrEqual(43);
	});

	it("refuses a push whose declared Content-Length is over the cap without reading the body", async () => {
		let pulls = 0;
		const request = streamedRequest([new Uint8Array(10)], {
			headers: { "content-length": String(MAX_PUSH_BODY_BYTES + 1) },
			onPull: () => { pulls++; },
		});
		const response = await handlePushOps(request, { env, store: untouchableStore() }, "user-1", "device-1", null);
		expect(response.status).toBe(413);
		expect(await response.json()).toEqual(tooLarge);
		expect(pulls).toBe(0);
	});

	it("still accepts a body exactly at the cap: it fails as invalid JSON (400), not as too large (413)", async () => {
		const chunks = Array.from({ length: 8 }, () => new Uint8Array(1_000_000).fill(97));
		const request = streamedRequest(chunks);
		const response = await handlePushOps(request, { env, store: untouchableStore() }, "user-1", "device-1", null);
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "request body is not valid JSON" });
	});

	it("answers the JSON 413 over real HTTP for both a fixed-length and a chunked over-cap push", async () => {
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: (request) => handlePushOps(request, { env, store: untouchableStore() }, "user-1", "device-1", null),
		});
		try {
			const url = `http://127.0.0.1:${server.port}/v1/sync/ops`;
			const fixed = await fetch(url, { method: "POST", body: new Uint8Array(MAX_PUSH_BODY_BYTES + 1).fill(97) });
			expect(fixed.status).toBe(413);
			expect(await fixed.json()).toEqual(tooLarge);

			let sent = 0;
			const chunk = new Uint8Array(1_000_000).fill(97);
			const body = new ReadableStream<Uint8Array>({
				pull(controller) {
					if (sent > MAX_PUSH_BODY_BYTES) {
						controller.close();
						return;
					}
					sent += chunk.byteLength;
					controller.enqueue(chunk);
				},
			});
			const chunked = await fetch(url, { method: "POST", body, duplex: "half", keepalive: false } as RequestInit);
			expect(chunked.status).toBe(413);
			expect(await chunked.json()).toEqual(tooLarge);
		} finally {
			server.stop(true);
		}
	});
});

describe("hub repair body cap", () => {
	const tooLarge = { error: "repair request too large" };

	it("refuses an over-cap repair body before touching the store, for preview and apply alike", async () => {
		for (const preview of [false, true]) {
			const request = new Request("http://127.0.0.1/v1/sync/repair", {
				method: "POST",
				body: new Uint8Array(MAX_REPAIR_BODY_BYTES + 1).fill(97),
			});
			const response = await handleOriginRepair(request, { env, store: untouchableStore() }, "user-1", "device-1", null, preview);
			expect(response.status).toBe(413);
			expect(await response.json()).toEqual(tooLarge);
		}
	});

	it("stops reading a chunked repair body once the cap is passed", async () => {
		let pulls = 0;
		let cancelled = false;
		// 60 chunks of 10,000 bytes (600 KB); the cap is 520,000 bytes.
		const chunks = Array.from({ length: 60 }, () => new Uint8Array(10_000));
		const request = streamedRequest(chunks, {
			onPull: () => { pulls++; },
			onCancel: () => { cancelled = true; },
		});
		const response = await handleOriginRepair(request, { env, store: untouchableStore() }, "user-1", "device-1", null, false);
		expect(response.status).toBe(413);
		expect(await response.json()).toEqual(tooLarge);
		expect(cancelled).toBe(true);
		expect(pulls).toBeLessThanOrEqual(55);
	});

	it("still accepts a body exactly at the repair cap: invalid JSON is a 400, not a 413", async () => {
		const request = new Request("http://127.0.0.1/v1/sync/repair", {
			method: "POST",
			body: new Uint8Array(MAX_REPAIR_BODY_BYTES).fill(97),
		});
		const response = await handleOriginRepair(request, { env, store: untouchableStore() }, "user-1", "device-1", null, false);
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "invalid repair JSON" });
	});
});
