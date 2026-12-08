import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { loadEnv, parseForwardOrigin } from "../src/env";
import { capForwardRequestBody, startForwardProxy, type ForwardProxyApp } from "../src/forward";
import { startSyncApi } from "../src/index";

interface CapturedUpstreamRequest {
	method: string;
	pathname: string;
	search: string;
	headers: Headers;
	bodyByteLength: number;
	bodySha256: string;
	receivedChunkedOrStreamed: boolean;
}

const FUNCTION_PATH_PREFIX = "/functions/v1/cmem-sync";

let upstream: ReturnType<typeof Bun.serve>;
let capturedUpstreamRequests: CapturedUpstreamRequest[] = [];
let proxy: ForwardProxyApp;

function startProxy(forwardOrigin: string): ForwardProxyApp {
	return startForwardProxy(loadEnv({ FORWARD_ORIGIN: forwardOrigin, PORT: "0", HOST: "127.0.0.1" }));
}

beforeAll(() => {
	upstream = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			const wireBytes = new Uint8Array(await request.arrayBuffer());
			const bytes = request.headers.get("content-encoding") === "gzip" ? Bun.gunzipSync(wireBytes) : wireBytes;
			capturedUpstreamRequests.push({
				method: request.method,
				pathname: url.pathname,
				search: url.search,
				headers: request.headers,
				bodyByteLength: bytes.byteLength,
				bodySha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
				receivedChunkedOrStreamed: request.headers.get("transfer-encoding") === "chunked",
			});
			if (url.pathname.endsWith("/v1/sync/status")) {
				return new Response(JSON.stringify({ ok: true, path: url.pathname }), {
					status: 200,
					headers: {
						"Content-Type": "application/json",
						"X-Sync-Mode": "poll",
						"Cache-Control": "no-store",
						"X-Upstream-Marker": "kept",
						Connection: "keep-alive",
					},
				});
			}
			if (url.pathname.endsWith("/v1/sync/ops") || url.pathname.endsWith("/v1/sync/history/ops")) {
				return new Response(JSON.stringify({ error: "sync_hub_busy", retryable: true }), {
					status: 503,
					headers: { "Content-Type": "application/json", "Retry-After": "7", "X-Sync-Mode": "poll" },
				});
			}
			return new Response("unexpected", { status: 418 });
		},
	});
	proxy = startProxy(`http://127.0.0.1:${upstream.port}${FUNCTION_PATH_PREFIX}/`);
});

afterAll(async () => {
	await proxy.stop();
	upstream.stop(true);
});

describe("sync listener port", () => {
	it("requires a complete decimal port instead of silently binding its numeric prefix", () => {
		const port = (PORT: string) => loadEnv({ FORWARD_ORIGIN: "https://example.com", PORT }).PORT;
		for (const raw of ["8080oops", "0.5", "1e3", "", "65536"]) {
			expect(() => port(raw)).toThrow(/PORT/);
		}
		expect(port("0")).toBe(0);
		expect(port(" 65535 ")).toBe(65535);
	});
});

describe("forward mode: env validation", () => {
	it("does not require DATABASE_URL when FORWARD_ORIGIN is set", () => {
		const env = loadEnv({ FORWARD_ORIGIN: "https://example.supabase.co/functions/v1/cmem-sync/" });
		expect(env.FORWARD_ORIGIN).toBe("https://example.supabase.co/functions/v1/cmem-sync");
		expect(env.DATABASE_URL).toBe("");
	});

	it("still requires DATABASE_URL in hub mode", () => {
		expect(() => loadEnv({})).toThrow(/DATABASE_URL is required/);
		expect(loadEnv({ DATABASE_URL: "postgres://x" }).FORWARD_ORIGIN).toBeNull();
		expect(loadEnv({ DATABASE_URL: "postgres://x", FORWARD_ORIGIN: "  " }).FORWARD_ORIGIN).toBeNull();
	});

	it("rejects non-https, query, fragment, credentials and garbage", () => {
		expect(() => parseForwardOrigin("http://example.com/fn")).toThrow(/https/);
		expect(() => parseForwardOrigin("ftp://example.com")).toThrow(/https/);
		expect(() => parseForwardOrigin("https://example.com/fn?x=1")).toThrow(/query/);
		expect(() => parseForwardOrigin("https://example.com/fn?")).toThrow(/query/);
		expect(() => parseForwardOrigin("https://example.com/fn#frag")).toThrow(/fragment/);
		expect(() => parseForwardOrigin("https://u:p@example.com/fn")).toThrow(/credentials/);
		expect(() => parseForwardOrigin("not a url")).toThrow(/not a valid URL/);
	});

	it("allows http:// only for loopback hosts", () => {
		expect(parseForwardOrigin("http://127.0.0.1:54321/functions/v1/cmem-sync"))
			.toBe("http://127.0.0.1:54321/functions/v1/cmem-sync");
		expect(parseForwardOrigin("http://localhost:54321")).toBe("http://localhost:54321");
		expect(() => parseForwardOrigin("http://10.0.0.5:54321")).toThrow(/https/);
	});

	it("startSyncApi refuses to open Postgres in forward mode", async () => {
		const env = loadEnv({ FORWARD_ORIGIN: "https://example.com/fn" });
		await expect(startSyncApi(env)).rejects.toThrow(/FORWARD_ORIGIN is set/);
	});
});

describe("forward mode: push body cap", () => {
	it("aborts the stream once the forwarded body passes the cap", async () => {
		const guard = { overflowed: false };
		const source = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(6));
				controller.enqueue(new Uint8Array(6));
				controller.close();
			},
		});

		const reader = capForwardRequestBody(source, 8, guard).getReader();
		const first = await reader.read();
		expect(first.value?.byteLength).toBe(6);
		await expect(reader.read()).rejects.toThrow(/exceeds 8 bytes/);
		expect(guard.overflowed).toBe(true);
	});
});

describe("forward mode: proxy", () => {
	it("serves /health locally with mode forward", async () => {
		const before = capturedUpstreamRequests.length;
		const res = await fetch(`${proxy.url}/health`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, mode: "forward" });
		expect(capturedUpstreamRequests.length).toBe(before);
	});

	it("forwards method, path, query and the allowed headers; returns status, body and headers", async () => {
		capturedUpstreamRequests = [];
		const res = await fetch(`${proxy.url}/v1/sync/status?since=12&limit=3`, {
			headers: {
				Authorization: "Bearer cm_pro_token",
				"X-User-Id": "user-1",
				"X-Device-Id": "device-1",
				"X-Device-Name": "laptop",
				"X-Sync-Capabilities": "quarantine-unknown-kinds",
				Accept: "application/json",
				Cookie: "must-not-forward=1",
				"X-Random-Header": "must-not-forward",
			},
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, path: `${FUNCTION_PATH_PREFIX}/v1/sync/status` });
		expect(res.headers.get("X-Sync-Mode")).toBe("poll");
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		expect(res.headers.get("X-Upstream-Marker")).toBe("kept");
		expect(res.headers.get("Content-Type")).toBe("application/json");

		expect(capturedUpstreamRequests).toHaveLength(1);
		const seen = capturedUpstreamRequests[0];
		expect(seen.method).toBe("GET");
		expect(seen.pathname).toBe(`${FUNCTION_PATH_PREFIX}/v1/sync/status`);
		expect(seen.search).toBe("?since=12&limit=3");
		expect(seen.headers.get("Authorization")).toBe("Bearer cm_pro_token");
		expect(seen.headers.get("X-User-Id")).toBe("user-1");
		expect(seen.headers.get("X-Device-Id")).toBe("device-1");
		expect(seen.headers.get("X-Device-Name")).toBe("laptop");
		expect(seen.headers.get("X-Sync-Capabilities")).toBe("quarantine-unknown-kinds");
		expect(seen.headers.get("Accept")).toBe("application/json");
		expect(seen.headers.get("Cookie")).toBeNull();
		expect(seen.headers.get("X-Random-Header")).toBeNull();
	});

	it("gzips a large plain push body on the way up and passes upstream errors + Retry-After back", async () => {
		capturedUpstreamRequests = [];
		const chunkBytes = new TextEncoder().encode("a".repeat(1_000_000));
		const chunkCount = 6;
		const hasher = new Bun.CryptoHasher("sha256");
		for (let i = 0; i < chunkCount; i++) hasher.update(chunkBytes);
		const expectedSha = hasher.digest("hex");
		let sent = 0;
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (sent === chunkCount) { controller.close(); return; }
				sent++;
				controller.enqueue(chunkBytes);
			},
		});
		const res = await fetch(`${proxy.url}/v1/sync/ops`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Authorization: "Bearer t", "X-Device-Id": "d" },
			body,
			duplex: "half",
		});
		expect(res.status).toBe(503);
		expect(res.headers.get("Retry-After")).toBe("7");
		expect(res.headers.get("X-Sync-Mode")).toBe("poll");
		expect(await res.json()).toEqual({ error: "sync_hub_busy", retryable: true });

		expect(capturedUpstreamRequests).toHaveLength(1);
		const seen = capturedUpstreamRequests[0];
		expect(seen.method).toBe("POST");
		expect(seen.headers.get("Content-Type")).toBe("application/json");
		expect(seen.headers.get("Content-Encoding")).toBe("gzip");
		expect(seen.bodyByteLength).toBe(chunkBytes.byteLength * chunkCount);
		expect(seen.bodySha256).toBe(expectedSha);
		// The proxy re-streams the body (chunked) rather than buffering it to a Content-Length.
		expect(seen.receivedChunkedOrStreamed).toBe(true);
	});

	it("passes a push body the client already gzipped through untouched", async () => {
		capturedUpstreamRequests = [];
		const plain = JSON.stringify({ protocol_version: 2, ops: [] });
		const res = await fetch(`${proxy.url}/v1/sync/ops`, {
			method: "POST",
			headers: { "Content-Type": "application/json", "Content-Encoding": "gzip", Authorization: "Bearer t" },
			body: Bun.gzipSync(plain),
		});
		expect(res.status).toBe(503);
		expect(capturedUpstreamRequests).toHaveLength(1);
		const seen = capturedUpstreamRequests[0];
		expect(seen.headers.get("Content-Encoding")).toBe("gzip");
		expect(seen.bodySha256).toBe(new Bun.CryptoHasher("sha256").update(plain).digest("hex"));
	});

	it("gzips history pushes, preserves the request identity, and leaves history checks uncompressed", async () => {
		capturedUpstreamRequests = [];
		const push = JSON.stringify({ protocol_version: 2, expected_epoch: "17", ops: [] });
		const headers = { "Content-Type": "application/json", Authorization: "Bearer t", "X-Device-Id": "d" };
		const res = await fetch(`${proxy.url}/v1/sync/history/ops`, { method: "POST", headers, body: push });
		expect(res.status).toBe(503);
		expect(capturedUpstreamRequests[0].pathname).toBe(`${FUNCTION_PATH_PREFIX}/v1/sync/history/ops`);
		expect(capturedUpstreamRequests[0].headers.get("Content-Encoding")).toBe("gzip");
		expect(capturedUpstreamRequests[0].headers.get("Authorization")).toBe("Bearer t");
		expect(capturedUpstreamRequests[0].bodySha256).toBe(new Bun.CryptoHasher("sha256").update(push).digest("hex"));
		const check = JSON.stringify({ expected_epoch: "17", items: [] });
		await fetch(`${proxy.url}/v1/sync/history/check`, { method: "POST", headers, body: check });
		expect(capturedUpstreamRequests[1].pathname).toBe(`${FUNCTION_PATH_PREFIX}/v1/sync/history/check`);
		expect(capturedUpstreamRequests[1].headers.get("Content-Encoding")).toBeNull();
		expect(capturedUpstreamRequests[1].bodySha256).toBe(new Bun.CryptoHasher("sha256").update(check).digest("hex"));
	});

	it("rejects oversized history pushes before forwarding", async () => {
		const before = capturedUpstreamRequests.length;
		const res = await fetch(`${proxy.url}/v1/sync/history/ops`, {
			method: "POST", body: "a".repeat(8_000_001),
			headers: { "Content-Type": "application/json" },
		});
		expect(res.status).toBe(413);
		expect(capturedUpstreamRequests.length).toBe(before);
	});

	it("answers the legacy WebSocket route with 410 websocket_retired", async () => {
		const before = capturedUpstreamRequests.length;
		const res = await fetch(`${proxy.url}/v1/sync/ws`, {
			headers: { Upgrade: "websocket", Connection: "Upgrade", Authorization: "Bearer t" },
		});
		expect(res.status).toBe(410);
		expect(await res.json()).toEqual({ error: "websocket_retired" });
		expect(capturedUpstreamRequests.length).toBe(before);
	});

	it("answers /internal/v1/* with 410", async () => {
		for (const path of ["/internal/v1/sync/metadata", "/internal/v1/projection/drain", "/internal/v1/sync/reset"]) {
			const res = await fetch(`${proxy.url}${path}`, { method: "POST", body: "{}" });
			expect(res.status).toBe(410);
			expect(await res.json()).toEqual({ error: "internal_route_retired" });
		}
	});

	it("404s anything outside /v1/sync/*", async () => {
		const res = await fetch(`${proxy.url}/v2/anything`);
		expect(res.status).toBe(404);
	});

	it("returns 503 sync_hub_unavailable + Retry-After: 5 when the upstream is unreachable", async () => {
		const dead = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
		const deadPort = dead.port;
		dead.stop(true);
		const orphanProxy = startProxy(`http://127.0.0.1:${deadPort}${FUNCTION_PATH_PREFIX}`);
		try {
			const res = await fetch(`${orphanProxy.url}/v1/sync/status`, { headers: { Authorization: "Bearer t" } });
			expect(res.status).toBe(503);
			expect(res.headers.get("Retry-After")).toBe("5");
			expect(await res.json()).toEqual({ error: "sync_hub_unavailable", retryable: true });
		} finally {
			await orphanProxy.stop();
		}
	});
});
