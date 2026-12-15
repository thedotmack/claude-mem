import { afterAll, describe, expect, it } from "bun:test";
import type { AuthDependencies } from "../src/auth";
import { AUTH_EXPIRED_CLOSE_CODE } from "../src/sockets";
import { authHeaders, observationOp, pushRequest, trackedApp, uniqueUser, waitUntil, stopTrackedApps } from "./helpers";

afterAll(stopTrackedApps);

describe("advisory WebSocket", () => {
	it("announces committed heads from another hub process and limits them to the subscribed account", async () => {
		const { app: writer } = await trackedApp();
		const { app: viewer } = await trackedApp();
		const owner = uniqueUser(), other = uniqueUser();
		const ws = new WebSocket(viewer.url.replace(/^http/, "ws") + "/v1/sync/ws", {
			headers: { ...authHeaders(owner, "viewer"), "X-Sync-Feed-Transport": "committed-v1" },
		});
		const frames: Array<{type: string; capability?: string; epoch?: string; head_seq?: string}> = [];
		ws.onmessage = ({data}) => { frames.push(JSON.parse(String(data))); };
		try {
			await waitUntil(async () => frames.length > 0, "LISTEN ready");
			expect(frames.shift()).toEqual({type:"ready", capability:"committed-v1"});
			const first = await observationOp("1");
			expect((await pushRequest(writer, other, "dev-a", [first])).status).toBe(200);
			expect((await pushRequest(writer, owner, "dev-a", [first])).status).toBe(200);
			await waitUntil(async () => frames.length > 0, "cross-instance commit");
			expect(frames).toHaveLength(1);
			expect(frames[0]).toMatchObject({type:"advance",head_seq:"1"});

			const page = await fetch(viewer.url + "/v1/sync/changes?since=0", {headers:authHeaders(owner, "viewer")});
			expect((await page.json() as {ops: unknown[]}).ops).toMatchObject([{...first, seq:"1"}]);
			const reset = await writer.store.resetAllState(owner);
			await waitUntil(async () => frames.length > 1, "cross-instance epoch reset");
			expect(frames[1]).toEqual({type:"advance",epoch:reset.epoch,head_seq:"0"});
		} finally { ws.close(); }
	});

	it("closes a socket whose verdict lapsed instead of feeding it committed ops", async () => {
		const { app } = await trackedApp();
		const userId = uniqueUser();
		const wsUrl = app.url.replace(/^http/, "ws") + "/v1/sync/ws";

		const replica = new WebSocket(wsUrl, {
			headers: { ...authHeaders(userId, "dev-b"), Upgrade: "websocket" },
		});
		const frames: string[] = [];
		replica.addEventListener("message", (event) => frames.push(String(event.data)));
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("ws open timed out")), 5_000);
			replica.addEventListener("open", () => {
				clearTimeout(timer);
				resolve();
			});
			replica.addEventListener("error", () => reject(new Error("ws failed")));
		});
		const closedCode = new Promise<number>((resolve) => {
			replica.addEventListener("close", (event) => resolve(event.code));
		});
		await waitUntil(async () => app.sockets.forUser(userId).length === 1, "socket registration");

		// Expire the verdict the way time would, then push from another device:
		// the fan-out must close this socket (4401) instead of feeding it.
		app.sockets.forUser(userId)[0].authExpiresAtMs = Date.now() - 1;
		const op = await observationOp("1", "1", "dev-a");
		const push = await fetch(`${app.url}/v1/sync/ops`, {
			method: "POST",
			headers: { ...authHeaders(userId, "dev-a"), "Content-Type": "application/json" },
			body: JSON.stringify({ protocol_version: 2, ops: [op] }),
		});
		expect(push.status).toBe(200);
		expect(await closedCode).toBe(AUTH_EXPIRED_CLOSE_CODE);
		expect(frames).toHaveLength(0);
	});

	it("closes a quiet socket at its verdict's deadline without any fan-out", async () => {
		// A cached verdict with ~150ms left: no upstream verify, and no push is
		// made below, so only the socket's own deadline timer can close it.
		const auth: AuthDependencies = {
			async readCachedVerdict() { return String(Date.now() + 150); },
			async cacheVerifiedVerdict() {},
			async invalidateCachedVerdict() {},
			async verifyToken() { throw new Error("a cached verdict must not be re-verified"); },
			logCacheFailure() {},
		};
		const { app } = await trackedApp(undefined, auth);
		const userId = uniqueUser();
		const wsUrl = app.url.replace(/^http/, "ws") + "/v1/sync/ws";

		const replica = new WebSocket(wsUrl, {
			headers: { ...authHeaders(userId, "dev-b"), Upgrade: "websocket" },
		});
		const frames: string[] = [];
		replica.addEventListener("message", (event) => frames.push(String(event.data)));
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("ws open timed out")), 5_000);
			replica.addEventListener("open", () => {
				clearTimeout(timer);
				resolve();
			});
			replica.addEventListener("error", () => reject(new Error("ws failed")));
		});
		const closedCode = new Promise<number>((resolve) => {
			replica.addEventListener("close", (event) => resolve(event.code));
		});

		expect(await closedCode).toBe(AUTH_EXPIRED_CLOSE_CODE);
		expect(frames).toHaveLength(0);
	});
});
