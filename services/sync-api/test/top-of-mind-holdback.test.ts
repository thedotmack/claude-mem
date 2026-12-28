// Top of mind (docs: the shared top-of-mind contract, "Older computers never
// see these rows"): released clients pick hidden work_state lists by name and
// would show top-of-mind rows as to-dos, so the hub holds them back from a
// pull without the `top-of-mind-lists` capability, and serves only them for
// the one-time `only=top-of-mind` catch-up. Same behavior as cmem.ai.

import { afterAll, describe, expect, it } from "bun:test";
import {
	hasTopOfMindListsCapability, mayBeTopOfMindOpBody, topOfMindPullFor, TOP_OF_MIND_HELD_BACK, TOP_OF_MIND_OBSERVATIONS_CAPABILITY,
	TOP_OF_MIND_OBSERVATIONS_HELD_BACK, TOP_OF_MIND_PROJECT,
} from "../src/store";
import { authHeaders, observationOp, pushRequest, stopTrackedApps, tombstoneOp, trackedApp, uniqueUser, waitUntil, workStateOp } from "./helpers";

afterAll(stopTrackedApps);

interface Page {
	protocol_version: number;
	epoch: string;
	ops: Array<{ seq: string; body: string; operation_sha256: string; server_ts: string; held_back?: string }>;
	head_seq: string;
	more: boolean;
}

/** Log: seq 1 observation, 2 top-of-mind marker, 3 ordinary to-do, 4 top-of-mind event, 5 observation. */
async function seededHub() {
	const started = await trackedApp();
	const userId = uniqueUser();
	const ops = [
		await observationOp("1"),
		await workStateOp("10", TOP_OF_MIND_PROJECT, "top-of-mind:items"),
		await workStateOp("11", "/real/project", "todo"),
		await workStateOp("12", TOP_OF_MIND_PROJECT, "top-of-mind:events"),
		await observationOp("2"),
	];
	const push = await pushRequest(started.app, userId, "dev-a", ops);
	expect(push.status).toBe(200);
	return { ...started, userId, ops };
}

async function changes(url: string, userId: string, query: string, capabilities?: string): Promise<{ status: number; page: Page }> {
	const res = await fetch(`${url}/v1/sync/changes?${query}`, {
		headers: { ...authHeaders(userId, "dev-b"), ...(capabilities === undefined ? {} : { "X-Sync-Capabilities": capabilities }) },
	});
	return { status: res.status, page: await res.json() as Page };
}

describe("top-of-mind holdback", () => {
	it("reads the capability from a comma-separated header", () => {
		expect(hasTopOfMindListsCapability("quarantine-unknown-kinds,top-of-mind-lists")).toBe(true);
		expect(hasTopOfMindListsCapability(" top-of-mind-lists ")).toBe(true);
		expect(hasTopOfMindListsCapability("quarantine-unknown-kinds")).toBe(false);
		expect(hasTopOfMindListsCapability("top-of-mind-lists-v2")).toBe(false);
		expect(hasTopOfMindListsCapability(null)).toBe(false);
	});

	it("holds top-of-mind rows back from a client without the capability, keeping every seq", async () => {
		const { app, userId, ops } = await seededHub();
		const { status, page } = await changes(app.url, userId, "since=0", "quarantine-unknown-kinds");
		expect(status).toBe(200);
		// Same seqs, head and `more`: the client's contiguity check passes and its cursor moves past them.
		expect(page.ops.map((op) => op.seq)).toEqual(["1", "2", "3", "4", "5"]);
		expect(page.head_seq).toBe("5");
		expect(page.more).toBe(false);
		expect(page.ops.filter((op) => op.held_back === TOP_OF_MIND_HELD_BACK).map((op) => op.seq)).toEqual(["2", "4"]);
		for (const seq of ["2", "4"]) {
			const standIn = page.ops.find((op) => op.seq === seq)!;
			expect(standIn.body).toBe("");
			expect(standIn.operation_sha256).toBe("");
		}
		// Nothing of a top-of-mind row leaves the hub on this page.
		expect(page.ops.some((op) => op.body.includes(TOP_OF_MIND_PROJECT))).toBe(false);
		expect(page.ops.find((op) => op.seq === "3")!.body).toBe(ops[2].body);
		expect(page.ops.find((op) => op.seq === "1")!.body).toBe(ops[0].body);
	});

	it("holds them back from a request with no capability header at all", async () => {
		const { app, userId } = await seededHub();
		const { page } = await changes(app.url, userId, "since=0");
		expect(page.ops.filter((op) => op.held_back !== undefined).map((op) => op.seq)).toEqual(["2", "4"]);
	});

	it("serves top-of-mind rows to a client with the capability", async () => {
		const { app, userId, ops } = await seededHub();
		const { page } = await changes(app.url, userId, "since=0", "quarantine-unknown-kinds,top-of-mind-lists");
		expect(page.ops.map((op) => op.body)).toEqual(ops.map((op) => op.body));
		expect(page.ops.some((op) => "held_back" in op)).toBe(false);
	});

	it("only=top-of-mind pages just those rows in seq order and leaves head and the device cursor alone", async () => {
		const { app, userId, ops } = await seededHub();
		const first = await changes(app.url, userId, "since=0&limit=1&only=top-of-mind", "quarantine-unknown-kinds,top-of-mind-lists");
		expect(first.status).toBe(200);
		expect(first.page.ops.map((op) => op.seq)).toEqual(["2"]);
		expect(first.page.ops[0].body).toBe(ops[1].body);
		expect(first.page.head_seq).toBe("5");
		expect(first.page.more).toBe(true);
		const second = await changes(app.url, userId, "since=2&limit=1&only=top-of-mind", "quarantine-unknown-kinds,top-of-mind-lists");
		expect(second.page.ops.map((op) => op.seq)).toEqual(["4"]);
		expect(second.page.ops[0].body).toBe(ops[3].body);
		expect(second.page.more).toBe(false);

		// The catch-up acknowledged nothing: the device's cursor is still 0.
		const status = await fetch(`${app.url}/v1/sync/status`, { headers: authHeaders(userId, "dev-b") });
		const devices = await app.sql<{ last_ack_seq: string }[]>`
			SELECT last_ack_seq FROM sync_devices WHERE user_id = ${userId} AND device_id = 'dev-b'
		`;
		expect(status.status).toBe(200);
		expect(devices.map((row) => row.last_ack_seq)).toEqual(["0"]);
	});

	it("treats a tombstone of a top-of-mind row as top of mind, and no other tombstone", async () => {
		const { app, userId } = await seededHub();
		const tombstones = [await tombstoneOp("work_state", "10"), await tombstoneOp("work_state", "11")];
		expect((await pushRequest(app, userId, "dev-a", tombstones)).status).toBe(200);

		const older = await changes(app.url, userId, "since=5", "quarantine-unknown-kinds");
		expect(older.page.ops.map((op) => [op.seq, op.held_back ?? null])).toEqual([["6", TOP_OF_MIND_HELD_BACK], ["7", null]]);
		expect(older.page.ops[1].body).toBe(tombstones[1].body);

		const catchUp = await changes(app.url, userId, "since=0&only=top-of-mind", "quarantine-unknown-kinds,top-of-mind-lists");
		expect(catchUp.page.ops.map((op) => op.seq)).toEqual(["2", "4", "6"]);
		expect(catchUp.page.ops[2].body).toBe(tombstones[0].body);
	});

	it("sends a socket only `advance` for a push that carries a top-of-mind row", async () => {
		const { app } = await trackedApp();
		const userId = uniqueUser();
		const replica = new WebSocket(app.url.replace(/^http/, "ws") + "/v1/sync/ws", {
			headers: { ...authHeaders(userId, "dev-b"), Upgrade: "websocket" },
		});
		const frames: Array<{ type: string; ops?: unknown[] }> = [];
		replica.addEventListener("message", (event) => frames.push(JSON.parse(String(event.data))));
		await new Promise<void>((resolve, reject) => {
			replica.addEventListener("open", () => resolve());
			replica.addEventListener("error", () => reject(new Error("ws failed")));
		});
		await waitUntil(async () => app.sockets.forUser(userId).length === 1, "socket registration");

		expect((await pushRequest(app, userId, "dev-a", [await observationOp("1")])).status).toBe(200);
		await waitUntil(async () => frames.length === 1, "plain op frame");
		expect(frames[0].type).toBe("op");

		const marker = await workStateOp("10", TOP_OF_MIND_PROJECT, "top-of-mind:items");
		expect((await pushRequest(app, userId, "dev-a", [marker])).status).toBe(200);
		await waitUntil(async () => frames.length === 2, "top-of-mind frame");
		expect(frames[1]).toMatchObject({ type: "advance", head_seq: "2" });
		expect(JSON.stringify(frames[1])).not.toContain(TOP_OF_MIND_PROJECT);
		replica.close();
	});

	it("refuses an unknown only= value", async () => {
		const { app, userId } = await seededHub();
		const { status } = await changes(app.url, userId, "since=0&only=everything", "top-of-mind-lists");
		expect(status).toBe(400);
	});
});

// Top of mind version 2 (docs/architecture/top-of-mind.md): top-of-mind observations are held
// back from any pull without `top-of-mind-observations`, decided apart from the work_state lists,
// so a 17.20.x client (lists, not observations) gets the lists and never the observations.
describe("top-of-mind observation holdback", () => {
	const LISTS = "quarantine-unknown-kinds,top-of-mind-lists";
	const BOTH = "quarantine-unknown-kinds,top-of-mind-lists,top-of-mind-observations";

	/** Log: 1 observation, 2 top-of-mind marker, 3 top-of-mind observation, 4 ordinary observation. */
	async function seeded() {
		const started = await trackedApp();
		const userId = uniqueUser();
		const ops = [
			await observationOp("1"),
			await workStateOp("10", TOP_OF_MIND_PROJECT, "top-of-mind:items"),
			await observationOp("3", "1", "dev-a", { project: TOP_OF_MIND_PROJECT, type: "top_of_mind" }),
			await observationOp("4"),
		];
		expect((await pushRequest(started.app, userId, "dev-a", ops)).status).toBe(200);
		return { ...started, userId, ops };
	}

	it("decides the pull from both capabilities", () => {
		expect(topOfMindPullFor(null, BOTH)).toBe("include");
		expect(topOfMindPullFor(null, LISTS)).toBe("hold-observations");
		expect(topOfMindPullFor(null, "quarantine-unknown-kinds")).toBe("hold");
		expect(topOfMindPullFor(null, null)).toBe("hold");
		expect(topOfMindPullFor("top-of-mind", null)).toBe("only");
		expect(topOfMindPullFor("top-of-mind-observations", BOTH)).toBe("only-observations");
		expect(topOfMindPullFor("everything", BOTH)).toBeNull();
	});

	it("gives a 17.20.x client the lists and a stand-in for the observation", async () => {
		const { app, userId, ops } = await seeded();
		const { page } = await changes(app.url, userId, "since=0", LISTS);
		expect(page.ops.map((op) => [op.seq, op.held_back ?? null])).toEqual([
			["1", null], ["2", null], ["3", TOP_OF_MIND_OBSERVATIONS_HELD_BACK], ["4", null],
		]);
		expect(page.ops[1].body).toBe(ops[1].body);
		expect(page.ops[2].body).toBe("");
		expect(page.ops[2].operation_sha256).toBe("");
		expect(page.ops.some((op) => op.body.includes('"top_of_mind"'))).toBe(false);
	});

	it("gives a client with both capabilities everything", async () => {
		const { app, userId, ops } = await seeded();
		const { page } = await changes(app.url, userId, "since=0", BOTH);
		expect(page.ops.map((op) => op.body)).toEqual(ops.map((op) => op.body));
		expect(page.ops.some((op) => "held_back" in op)).toBe(false);
	});

	it("gives a client with neither a stand-in for each, each with its own value", async () => {
		const { app, userId } = await seeded();
		const { page } = await changes(app.url, userId, "since=0", "quarantine-unknown-kinds");
		expect(page.ops.map((op) => [op.seq, op.held_back ?? null])).toEqual([
			["1", null], ["2", TOP_OF_MIND_HELD_BACK], ["3", TOP_OF_MIND_OBSERVATIONS_HELD_BACK], ["4", null],
		]);
	});

	it("holds an observation tombstone of a top-of-mind observation, and no other observation tombstone", async () => {
		const { app, userId } = await seeded();
		const tombstones = [await tombstoneOp("observation", "3"), await tombstoneOp("observation", "4")];
		expect((await pushRequest(app, userId, "dev-a", tombstones)).status).toBe(200);
		const { page } = await changes(app.url, userId, "since=4", LISTS);
		expect(page.ops.map((op) => [op.seq, op.held_back ?? null])).toEqual([["5", TOP_OF_MIND_OBSERVATIONS_HELD_BACK], ["6", null]]);
		expect(page.ops[1].body).toBe(tombstones[1].body);
		const catchUp = await changes(app.url, userId, "since=0&only=top-of-mind-observations", BOTH);
		expect(catchUp.page.ops.map((op) => op.seq)).toEqual(["3", "5"]);
	});

	it("keeps only=top-of-mind to work_state rows and pages only=top-of-mind-observations in seq order without acknowledging", async () => {
		const { app, userId, ops } = await seeded();
		const lists = await changes(app.url, userId, "since=0&only=top-of-mind", BOTH);
		expect(lists.page.ops.map((op) => op.seq)).toEqual(["2"]);
		const observations = await changes(app.url, userId, "since=0&only=top-of-mind-observations", BOTH);
		expect(observations.status).toBe(200);
		expect(observations.page.ops.map((op) => op.seq)).toEqual(["3"]);
		expect(observations.page.ops[0].body).toBe(ops[2].body);
		expect(observations.page.head_seq).toBe("4");
		const devices = await app.sql<{ last_ack_seq: string }[]>`
			SELECT last_ack_seq FROM sync_devices WHERE user_id = ${userId} AND device_id = 'dev-b'
		`;
		expect(devices.map((row) => row.last_ack_seq)).toEqual(["0"]);
	});

	it("lists the capability in its status record", async () => {
		const { app } = await trackedApp();
		const res = await fetch(`${app.url}/v1/sync/status`, { headers: authHeaders(uniqueUser(), "dev-b") });
		const status = await res.json() as { capabilities?: string[] };
		expect(status.capabilities).toEqual([TOP_OF_MIND_OBSERVATIONS_CAPABILITY]);
	});

	it("sends a socket only `advance` for a push of a top-of-mind observation", () => {
		expect(mayBeTopOfMindOpBody(JSON.stringify({ kind: "observation", deleted: false, payload: { project: TOP_OF_MIND_PROJECT } }))).toBe(true);
		expect(mayBeTopOfMindOpBody(JSON.stringify({ kind: "observation", deleted: false, payload: { project: "/real" } }))).toBe(false);
		expect(mayBeTopOfMindOpBody(JSON.stringify({ kind: "observation", deleted: true, payload: null }))).toBe(false);
	});
});
