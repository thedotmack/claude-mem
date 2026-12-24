import { env, evictDurableObject, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AUTH_EXPIRED_CLOSE_CODE,
	DEVICE_LIMIT_ERROR,
	MAX_DEVICES_PER_USER,
	SOCKET_AUTH_DEADLINE_HEADER,
	type ChangesOutcome,
	type ChangesResult,
	type PushOutcome,
	type PushResult,
	TOP_OF_MIND_PROJECT,
	type SyncHub,
} from "../src/do/SyncHub";
import { observationOp, workStateOp, workStateTombstoneOp } from "./content-v2-helpers";

const base = "https://sync-hub.test";

interface OpFrame {
	type: "op";
	epoch: string;
	ops: Array<{
		seq: string;
		body: string;
		operation_sha256: string;
		server_ts: string;
	}>;
}

interface AdvanceFrame {
	type: "advance";
	epoch: string;
	head_seq: string;
}

function headers(userId: string, deviceId: string): Record<string, string> {
	return {
		Authorization: `Bearer valid-for:${userId}`,
		"X-User-Id": userId,
		"X-Device-Id": deviceId,
	};
}

function ok(outcome: PushOutcome): PushResult {
	if ("refused" in outcome) throw new Error(`unexpected refusal: ${outcome.error}`);
	return outcome;
}

function changes(outcome: ChangesOutcome): ChangesResult {
	if ("refused" in outcome) throw new Error(`unexpected refusal: ${outcome.error}`);
	return outcome;
}

interface Connected {
	ws: WebSocket;
	messages: string[];
}

async function connect(userId: string, deviceId: string): Promise<Connected> {
	const response = await SELF.fetch(`${base}/v1/sync/ws`, {
		headers: { ...headers(userId, deviceId), Upgrade: "websocket" },
	});
	expect(response.status).toBe(101);
	const ws = response.webSocket!;
	const messages: string[] = [];
	ws.accept();
	ws.addEventListener("message", (event) => {
		messages.push(String(event.data));
	});
	return { ws, messages };
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
	const deadline = Date.now() + 3_000;
	while (Date.now() < deadline) {
		if (condition()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error(`timed out waiting for ${what}`);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe("upgrade and auth", () => {
	it("upgrades an authenticated request and auto-responds to ping", async () => {
		const { ws, messages } = await connect("user-ws-upgrade", "dev-a");
		ws.send("ping");
		await waitFor(() => messages.includes("pong"), "pong");
		ws.close();
	});

	it("rejects missing credentials and non-upgrade requests", async () => {
		const unauthenticated = await SELF.fetch(`${base}/v1/sync/ws`, { headers: { Upgrade: "websocket" } });
		expect(unauthenticated.status).toBe(401);
		const notUpgrade = await SELF.fetch(`${base}/v1/sync/ws`, { headers: headers("user-ws-426", "dev-a") });
		expect(notUpgrade.status).toBe(426);
	});

	it("rejects a 65th WebSocket device but still upgrades an existing device", async () => {
		const user = "user-ws-device-cap";
		for (let index = 0; index < MAX_DEVICES_PER_USER; index++) {
			const response = await SELF.fetch(`${base}/v1/sync/changes?since=0`, {
				headers: headers(user, `dev-${index}`),
			});
			expect(response.status).toBe(200);
		}
		const rejected = await SELF.fetch(`${base}/v1/sync/ws`, {
			headers: { ...headers(user, "dev-new"), Upgrade: "websocket" },
		});
		expect(rejected.status).toBe(409);
		expect(await rejected.json()).toEqual({ error: DEVICE_LIMIT_ERROR });

		const existing = await connect(user, "dev-0");
		existing.ws.close();
	});
});

describe("canonical advisory fan-out", () => {
	it("sends canonical committed ops to replicas and excludes the origin device", async () => {
		const user = "user-ws-fanout-v2";
		const origin = await connect(user, "dev-a");
		const replica = await connect(user, "dev-b");
		const ops = [await observationOp("1"), await observationOp("2")];
		const response = await SELF.fetch(`${base}/v1/sync/ops`, {
			method: "POST",
			headers: { ...headers(user, "dev-a"), "Content-Type": "application/json" },
			body: JSON.stringify({ protocol_version: 2, ops }),
		});
		expect(response.status).toBe(200);
		const acked = (await response.json() as { acked: Array<{ seq: string }> }).acked;
		await waitFor(() => replica.messages.length === 1, "replica op frame");
		const frame = JSON.parse(replica.messages[0]) as OpFrame;
		expect(frame.type).toBe("op");
		expect(frame.ops.map((op) => op.seq)).toEqual(acked.map((item) => item.seq));
		expect(frame.ops.map((op) => JSON.parse(op.body).origin_local_id)).toEqual(["1", "2"]);
		expect(frame.ops.every((op) => typeof op.operation_sha256 === "string")).toBe(true);
		expect(frame.ops.every((op) => typeof op.server_ts === "string")).toBe(true);
		await settle();
		expect(origin.messages).toHaveLength(0);
		origin.ws.close();
		replica.ws.close();
	});

	it("falls back to advance for more than 100 ops", async () => {
		const user = "user-ws-advance-count-v2";
		const replica = await connect(user, "dev-b");
		const ops = await Promise.all(Array.from({ length: 101 }, (_, index) => observationOp(String(index + 1))));
		const result = ok(await env.SYNC_HUB.getByName(user).pushOps("dev-a", ops));
		await waitFor(() => replica.messages.length === 1, "advance frame");
		const frame = JSON.parse(replica.messages[0]) as AdvanceFrame;
		expect(frame).toMatchObject({ type: "advance", head_seq: result.head_seq });
		replica.ws.close();
	});

	it("falls back to advance when valid canonical bodies exceed the frame byte budget", async () => {
		const user = "user-ws-advance-bytes-v2";
		const replica = await connect(user, "dev-b");
		const ops = await Promise.all([
			observationOp("1", "1", "dev-a", { text: "x".repeat(140_000) }),
			observationOp("2", "1", "dev-a", { text: "y".repeat(140_000) }),
		]);
		const result = ok(await env.SYNC_HUB.getByName(user).pushOps("dev-a", ops));
		await waitFor(() => replica.messages.length === 1, "byte-budget advance frame");
		expect(JSON.parse(replica.messages[0])).toMatchObject({ type: "advance", head_seq: result.head_seq });
		replica.ws.close();
	});

	it("sends only `advance` for a push that carries a top-of-mind row or a work_state tombstone", async () => {
		const user = "user-ws-top-of-mind";
		const replica = await connect(user, "dev-b");
		const stub = env.SYNC_HUB.getByName(user);

		ok(await stub.pushOps("dev-a", [await observationOp("1")]));
		await waitFor(() => replica.messages.length === 1, "plain op frame");
		expect((JSON.parse(replica.messages[0]) as OpFrame).type).toBe("op");

		const marker = ok(await stub.pushOps("dev-a", [await workStateOp("10", TOP_OF_MIND_PROJECT, "top-of-mind:items")]));
		await waitFor(() => replica.messages.length === 2, "top-of-mind frame");
		expect(JSON.parse(replica.messages[1])).toMatchObject({ type: "advance", head_seq: marker.head_seq });
		expect(replica.messages[1]).not.toContain(TOP_OF_MIND_PROJECT);

		// A tombstone carries no project, so it may be top of mind: advance only.
		const tombstone = ok(await stub.pushOps("dev-a", [await workStateTombstoneOp("10")]));
		await waitFor(() => replica.messages.length === 3, "tombstone frame");
		expect(JSON.parse(replica.messages[2])).toEqual({ type: "advance", epoch: expect.any(String), head_seq: tombstone.head_seq });

		// An ordinary to-do still goes out as an op frame.
		ok(await stub.pushOps("dev-a", [await workStateOp("11", "/real/project", "todo")]));
		await waitFor(() => replica.messages.length === 4, "to-do op frame");
		expect((JSON.parse(replica.messages[3]) as OpFrame).type).toBe("op");
		replica.ws.close();
	});

	it("does not fan out a pure replay", async () => {
		const user = "user-ws-replay-v2";
		const stub = env.SYNC_HUB.getByName(user);
		const op = await observationOp("1");
		ok(await stub.pushOps("dev-a", [op]));
		const replica = await connect(user, "dev-b");
		ok(await stub.pushOps("dev-a", [op]));
		await settle();
		expect(replica.messages).toHaveLength(0);
		replica.ws.close();
	});

	it("survives hibernation and a closed socket cannot fail durable push", async () => {
		const user = "user-ws-hibernate-v2";
		const replica = await connect(user, "dev-b");
		const stub = env.SYNC_HUB.getByName(user);
		await evictDurableObject(stub, { webSockets: "hibernate" });
		ok(await stub.pushOps("dev-a", [await observationOp("1")]));
		await waitFor(() => replica.messages.length === 1, "post-hibernation frame");
		replica.ws.close();
		const result = ok(await stub.pushOps("dev-a", [await observationOp("2")]));
		expect(result.acked).toHaveLength(1);
		expect(changes(await stub.getChanges("dev-c", "0", 500)).ops).toHaveLength(2);
	});
});

describe("socket auth deadline", () => {
	beforeEach(() => {
		// Only Date is mocked: real WebSocket events and storage I/O still run.
		// Keep native alarms beyond the test timeout so only the explicit
		// runDurableObjectAlarm calls can expire these sockets.
		vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("refuses an upgrade without a deadline", async () => {
		const user = "user-ws-no-deadline";
		const stub = env.SYNC_HUB.getByName(user);
		const response = await stub.fetch(new Request(`${base}/v1/sync/ws`, {
			headers: { ...headers(user, "dev-b"), Upgrade: "websocket" },
		}));
		expect(response.status).toBe(400);
	});

	it("closes a socket whose verdict lapsed instead of feeding it committed ops", async () => {
		const user = "user-ws-auth-deadline";
		const stub = env.SYNC_HUB.getByName(user);
		const deadline = Date.now() + 60;
		const response = await stub.fetch(new Request(`${base}/v1/sync/ws`, {
			headers: {
				...headers(user, "dev-b"),
				Upgrade: "websocket",
				[SOCKET_AUTH_DEADLINE_HEADER]: String(deadline),
			},
		}));
		expect(response.status).toBe(101);
		await runInDurableObject(stub, (_instance: SyncHub, state) => state.storage.deleteAlarm());
		const ws = response.webSocket!;
		const messages: string[] = [];
		ws.accept();
		ws.addEventListener("message", (event) => messages.push(String(event.data)));
		const closedCode = new Promise<number>((resolve) => {
			ws.addEventListener("close", (event) => resolve(event.code));
		});

		// At the deadline the socket must be closed as unauthorized (4401), and
		// the fan-out that follows must not hand it the committed op.
		vi.setSystemTime(deadline);
		const result = ok(await stub.pushOps("dev-a", [await observationOp("1")]));
		expect(result.acked).toHaveLength(1);
		expect(await closedCode).toBe(AUTH_EXPIRED_CLOSE_CODE);
		await settle();
		expect(messages).toHaveLength(0);
	});

	it("closes a quiet socket at its deadline through the alarm, without a push", async () => {
		const user = "user-ws-auth-alarm";
		const stub = env.SYNC_HUB.getByName(user);
		const deadline = Date.now() + 200;
		const response = await stub.fetch(new Request(`${base}/v1/sync/ws`, {
			headers: {
				...headers(user, "dev-b"),
				Upgrade: "websocket",
				[SOCKET_AUTH_DEADLINE_HEADER]: String(deadline),
			},
		}));
		expect(response.status).toBe(101);
		expect(await runInDurableObject(stub, (_instance: SyncHub, state) => state.storage.getAlarm())).toBe(deadline);
		const ws = response.webSocket!;
		const messages: string[] = [];
		ws.accept();
		ws.addEventListener("message", (event) => messages.push(String(event.data)));
		const closedCode = new Promise<number>((resolve) => {
			ws.addEventListener("close", (event) => resolve(event.code));
		});

		// Nothing is pushed: the log stays quiet, so only the alarm can close it.
		vi.setSystemTime(deadline);
		expect(await runDurableObjectAlarm(stub)).toBe(true);
		expect(await closedCode).toBe(AUTH_EXPIRED_CLOSE_CODE);
		expect(messages).toHaveLength(0);
	});

	it("re-arms the alarm to the earliest remaining socket deadline", async () => {
		const user = "user-ws-auth-alarm-rearm";
		const stub = env.SYNC_HUB.getByName(user);
		const open = async (deviceId: string, deadline: number): Promise<WebSocket> => {
			const response = await stub.fetch(new Request(`${base}/v1/sync/ws`, {
				headers: {
					...headers(user, deviceId),
					Upgrade: "websocket",
					[SOCKET_AUTH_DEADLINE_HEADER]: String(deadline),
				},
			}));
			expect(response.status).toBe(101);
			const ws = response.webSocket!;
			ws.accept();
			ws.addEventListener("message", () => {});
			return ws;
		};
		const closed = (ws: WebSocket): Promise<number> =>
			new Promise((resolve) => ws.addEventListener("close", (event) => resolve(event.code)));

		const earlyDeadline = Date.now() + 200;
		const lateDeadline = earlyDeadline + 900;
		const early = await open("dev-early", earlyDeadline);
		const late = await open("dev-late", lateDeadline);
		expect(await runInDurableObject(stub, (_instance: SyncHub, state) => state.storage.getAlarm())).toBe(earlyDeadline);
		const earlyClosed = closed(early);
		const lateClosed = closed(late);
		let lateClosedEarly = false;
		void lateClosed.then(() => { lateClosedEarly = true; });

		vi.setSystemTime(earlyDeadline - 1);
		expect(await runDurableObjectAlarm(stub)).toBe(true);
		expect(await runInDurableObject(stub, (_instance: SyncHub, state) => state.storage.getAlarm())).toBe(earlyDeadline);
		expect(early.readyState).toBe(WebSocket.OPEN);
		expect(late.readyState).toBe(WebSocket.OPEN);

		vi.setSystemTime(earlyDeadline);
		expect(await runDurableObjectAlarm(stub)).toBe(true);
		expect(await earlyClosed).toBe(AUTH_EXPIRED_CLOSE_CODE);
		expect(await runInDurableObject(stub, (_instance: SyncHub, state) => state.storage.getAlarm())).toBe(lateDeadline);
		// The still-valid socket survives, and the alarm was re-armed for it: a
		// second run only exists because the handler scheduled the later deadline.
		expect(lateClosedEarly).toBe(false);
		vi.setSystemTime(lateDeadline);
		expect(await runDurableObjectAlarm(stub)).toBe(true);
		expect(await lateClosed).toBe(AUTH_EXPIRED_CLOSE_CODE);
	});
});
