// Top of mind (docs: the shared top-of-mind contract, "Older computers never
// see these rows"): released clients pick hidden work_state lists by name and
// would show top-of-mind rows as to-dos, so the hub holds them back from a
// pull without the `top-of-mind-lists` capability, and serves only them for
// the one-time `only=top-of-mind` catch-up. Same behavior as services/sync-api
// and cmem.ai.

import { env, runInDurableObject, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
	hasTopOfMindListsCapability,
	mayBeTopOfMindOpBody,
	topOfMindPullFor,
	TOP_OF_MIND_HELD_BACK,
	TOP_OF_MIND_OBSERVATIONS_CAPABILITY,
	TOP_OF_MIND_OBSERVATIONS_HELD_BACK,
	TOP_OF_MIND_PROJECT,
	type ChangesOutcome,
	type PushOutcome,
	type SyncHub,
} from "../src/do/SyncHub";
import { observationOp, tombstoneOp, workStateOp, workStateTombstoneOp } from "./content-v2-helpers";

const base = "https://sync-hub.test";

interface Page {
	protocol_version: number;
	epoch: string;
	ops: Array<{ seq: string; body: string; operation_sha256: string; server_ts: string; held_back?: string }>;
	head_seq: string;
	more: boolean;
}

function headers(userId: string, deviceId: string, capabilities?: string): Record<string, string> {
	return {
		Authorization: `Bearer valid-for:${userId}`,
		"X-User-Id": userId,
		"X-Device-Id": deviceId,
		...(capabilities === undefined ? {} : { "X-Sync-Capabilities": capabilities }),
	};
}

function pushed(outcome: PushOutcome): void {
	if ("refused" in outcome) throw new Error(`unexpected refusal: ${outcome.error}`);
}

/** Log: seq 1 observation, 2 top-of-mind marker, 3 ordinary to-do, 4 top-of-mind event, 5 observation. */
async function seededHub(userId: string) {
	const ops = [
		await observationOp("1"),
		await workStateOp("10", TOP_OF_MIND_PROJECT, "top-of-mind:items"),
		await workStateOp("11", "/real/project", "todo"),
		await workStateOp("12", TOP_OF_MIND_PROJECT, "top-of-mind:events"),
		await observationOp("2"),
	];
	const stub = env.SYNC_HUB.getByName(userId);
	pushed(await stub.pushOps("dev-a", ops));
	return { stub, ops };
}

async function changes(userId: string, query: string, capabilities?: string): Promise<{ status: number; page: Page }> {
	const res = await SELF.fetch(`${base}/v1/sync/changes?${query}`, {
		headers: headers(userId, "dev-b", capabilities),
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

	it("flags work_state bodies under the top-of-mind project and work_state tombstones for the socket", async () => {
		expect(mayBeTopOfMindOpBody((await workStateOp("10", TOP_OF_MIND_PROJECT, "top-of-mind:items")).body)).toBe(true);
		expect(mayBeTopOfMindOpBody((await workStateTombstoneOp("11")).body)).toBe(true);
		expect(mayBeTopOfMindOpBody((await workStateOp("11", "/real/project", "todo")).body)).toBe(false);
		// Version 2: a top-of-mind observation is held back too (docs/architecture/top-of-mind.md).
		expect(mayBeTopOfMindOpBody((await observationOp("1", "1", "dev-a", { project: TOP_OF_MIND_PROJECT })).body)).toBe(true);
		expect(mayBeTopOfMindOpBody((await observationOp("1")).body)).toBe(false);
		expect(mayBeTopOfMindOpBody("not json")).toBe(false);
	});

	it("holds top-of-mind rows back from a client without the capability, keeping every seq", async () => {
		const userId = "user-tom-hold";
		const { ops } = await seededHub(userId);
		const { status, page } = await changes(userId, "since=0", "quarantine-unknown-kinds");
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
			expect(typeof standIn.server_ts).toBe("string");
		}
		// Nothing of a top-of-mind row leaves the hub on this page.
		expect(page.ops.some((op) => op.body.includes(TOP_OF_MIND_PROJECT))).toBe(false);
		expect(page.ops.find((op) => op.seq === "3")!.body).toBe(ops[2].body);
		expect(page.ops.find((op) => op.seq === "1")!.body).toBe(ops[0].body);
	});

	it("holds them back from a request with no capability header at all, and keeps paging intact", async () => {
		const userId = "user-tom-no-header";
		await seededHub(userId);
		const { page } = await changes(userId, "since=0");
		expect(page.ops.filter((op) => op.held_back !== undefined).map((op) => op.seq)).toEqual(["2", "4"]);

		const first = await changes(userId, "since=0&limit=2");
		expect(first.page.ops.map((op) => [op.seq, op.held_back ?? null])).toEqual([["1", null], ["2", TOP_OF_MIND_HELD_BACK]]);
		expect(first.page.more).toBe(true);
		const second = await changes(userId, "since=2&limit=2");
		expect(second.page.ops.map((op) => [op.seq, op.held_back ?? null])).toEqual([["3", null], ["4", TOP_OF_MIND_HELD_BACK]]);
		expect(second.page.more).toBe(true);
	});

	it("serves top-of-mind rows to a client with the capability", async () => {
		const userId = "user-tom-include";
		const { ops } = await seededHub(userId);
		const { page } = await changes(userId, "since=0", "quarantine-unknown-kinds,top-of-mind-lists");
		expect(page.ops.map((op) => op.body)).toEqual(ops.map((op) => op.body));
		expect(page.ops.some((op) => "held_back" in op)).toBe(false);
	});

	it("only=top-of-mind pages just those rows in seq order and leaves head and the device cursor alone", async () => {
		const userId = "user-tom-only";
		const { stub, ops } = await seededHub(userId);
		const first = await changes(userId, "since=0&limit=1&only=top-of-mind", "quarantine-unknown-kinds,top-of-mind-lists");
		expect(first.status).toBe(200);
		expect(first.page.ops.map((op) => op.seq)).toEqual(["2"]);
		expect(first.page.ops[0].body).toBe(ops[1].body);
		expect(first.page.head_seq).toBe("5");
		expect(first.page.more).toBe(true);
		const second = await changes(userId, "since=2&limit=1&only=top-of-mind", "quarantine-unknown-kinds,top-of-mind-lists");
		expect(second.page.ops.map((op) => op.seq)).toEqual(["4"]);
		expect(second.page.ops[0].body).toBe(ops[3].body);
		expect(second.page.more).toBe(false);

		// The catch-up acknowledged nothing: the device's cursor is still 0.
		await runInDurableObject(stub, (_instance: SyncHub, state) => {
			const device = state.storage.sql.exec<{ last_ack_seq: string }>(
				"SELECT last_ack_seq FROM devices WHERE device_id = ?",
				"dev-b",
			).one();
			expect(device.last_ack_seq).toBe("0");
		});
	});

	it("treats a tombstone of a top-of-mind row as top of mind, and no other tombstone", async () => {
		const userId = "user-tom-tombstone";
		const { stub } = await seededHub(userId);
		const tombstones = [await workStateTombstoneOp("10"), await workStateTombstoneOp("11")];
		pushed(await stub.pushOps("dev-a", tombstones));

		const older = await changes(userId, "since=5", "quarantine-unknown-kinds");
		expect(older.page.ops.map((op) => [op.seq, op.held_back ?? null])).toEqual([["6", TOP_OF_MIND_HELD_BACK], ["7", null]]);
		expect(older.page.ops[1].body).toBe(tombstones[1].body);

		const catchUp = await changes(userId, "since=0&only=top-of-mind", "quarantine-unknown-kinds,top-of-mind-lists");
		expect(catchUp.page.ops.map((op) => op.seq)).toEqual(["2", "4", "6"]);
		expect(catchUp.page.ops[2].body).toBe(tombstones[0].body);
	});

	it("reads O(work_state rows) for the catch-up, not the whole log", async () => {
		const stub = env.SYNC_HUB.getByName("user-tom-only-rows-read");
		const observations = await Promise.all(
			Array.from({ length: 200 }, (_, index) => observationOp(String(index + 1))),
		);
		pushed(await stub.pushOps("dev-a", [
			await workStateOp("10", TOP_OF_MIND_PROJECT, "top-of-mind:items"),
			...observations,
			await workStateOp("11", TOP_OF_MIND_PROJECT, "top-of-mind:events"),
		]));

		await runInDurableObject(stub, (instance: SyncHub, state) => {
			let rowsRead = 0;
			const sql = state.storage.sql;
			const originalExec = sql.exec.bind(sql);
			sql.exec = ((query: string, ...bindings: unknown[]) => {
				const cursor = originalExec(query, ...bindings);
				rowsRead += cursor.rowsRead;
				return cursor;
			}) as typeof sql.exec;
			try {
				const outcome: ChangesOutcome = instance.getChanges("dev-reader", "0", 500, null, Date.now(), "only");
				if ("refused" in outcome) throw new Error(outcome.error);
				expect(outcome.ops.map((op) => op.seq)).toEqual(["1", "202"]);
				expect(outcome.more).toBe(false);
				expect(rowsRead).toBeLessThan(40);
			} finally {
				sql.exec = originalExec;
			}
		});
	});

	it("refuses an unknown only= value", async () => {
		const userId = "user-tom-bad-only";
		await seededHub(userId);
		const { status } = await changes(userId, "since=0&only=everything", "top-of-mind-lists");
		expect(status).toBe(400);
	});
});

// Top of mind version 2 (docs/architecture/top-of-mind.md): top-of-mind observations are held back
// from any pull without `top-of-mind-observations`, decided apart from the lists. Same as sync-api.
describe("top-of-mind observation holdback", () => {
	const LISTS = "quarantine-unknown-kinds,top-of-mind-lists";
	const BOTH = "quarantine-unknown-kinds,top-of-mind-lists,top-of-mind-observations";

	/** Log: 1 observation, 2 top-of-mind marker, 3 top-of-mind observation, 4 ordinary observation. */
	async function seeded(userId: string) {
		const ops = [
			await observationOp("1"),
			await workStateOp("10", TOP_OF_MIND_PROJECT, "top-of-mind:items"),
			await observationOp("3", "1", "dev-a", { project: TOP_OF_MIND_PROJECT, type: "top_of_mind" }),
			await observationOp("4"),
		];
		const stub = env.SYNC_HUB.getByName(userId);
		pushed(await stub.pushOps("dev-a", ops));
		return { stub, ops };
	}

	it("decides the pull from both capabilities", () => {
		expect(topOfMindPullFor(null, BOTH)).toBe("include");
		expect(topOfMindPullFor(null, LISTS)).toBe("hold-observations");
		expect(topOfMindPullFor(null, null)).toBe("hold");
		expect(topOfMindPullFor("top-of-mind-observations", BOTH)).toBe("only-observations");
		expect(topOfMindPullFor("everything", BOTH)).toBeNull();
	});

	it("gives a 17.20.x client the lists and a stand-in for the observation", async () => {
		const userId = "user-tom-obs-lists";
		const { ops } = await seeded(userId);
		const { page } = await changes(userId, "since=0", LISTS);
		expect(page.ops.map((op) => [op.seq, op.held_back ?? null])).toEqual([
			["1", null], ["2", null], ["3", TOP_OF_MIND_OBSERVATIONS_HELD_BACK], ["4", null],
		]);
		expect(page.ops[1].body).toBe(ops[1].body);
		expect(page.ops[2].body).toBe("");
	});

	it("gives both kinds to a client with both, and a stand-in of each kind to a client with neither", async () => {
		const userId = "user-tom-obs-both";
		const { ops } = await seeded(userId);
		const both = await changes(userId, "since=0", BOTH);
		expect(both.page.ops.map((op) => op.body)).toEqual(ops.map((op) => op.body));
		const neither = await changes(userId, "since=0", "quarantine-unknown-kinds");
		expect(neither.page.ops.map((op) => [op.seq, op.held_back ?? null])).toEqual([
			["1", null], ["2", TOP_OF_MIND_HELD_BACK], ["3", TOP_OF_MIND_OBSERVATIONS_HELD_BACK], ["4", null],
		]);
	});

	it("holds a tombstone of a top-of-mind observation, and pages each catch-up apart", async () => {
		const userId = "user-tom-obs-tombstone";
		const { stub } = await seeded(userId);
		pushed(await stub.pushOps("dev-a", [await tombstoneOp("3", "2"), await tombstoneOp("4", "2")]));
		const { page } = await changes(userId, "since=4", LISTS);
		expect(page.ops.map((op) => [op.seq, op.held_back ?? null])).toEqual([["5", TOP_OF_MIND_OBSERVATIONS_HELD_BACK], ["6", null]]);
		const lists = await changes(userId, "since=0&only=top-of-mind", BOTH);
		expect(lists.page.ops.map((op) => op.seq)).toEqual(["2"]);
		const observations = await changes(userId, "since=0&only=top-of-mind-observations", BOTH);
		expect(observations.status).toBe(200);
		expect(observations.page.ops.map((op) => op.seq)).toEqual(["3", "5"]);
	});

	it("lists the capability in its status record", async () => {
		const res = await SELF.fetch(`${base}/v1/sync/status`, { headers: headers("user-tom-obs-status", "dev-b") });
		const status = await res.json() as { capabilities?: string[] };
		expect(status.capabilities).toEqual([TOP_OF_MIND_OBSERVATIONS_CAPABILITY]);
	});
});
