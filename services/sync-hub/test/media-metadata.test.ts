import { describe, expect, it } from "vitest";
import {
	canonicalJson,
	parseCanonicalOperation,
	sha256Base64Url,
	stableDocumentId,
	wrapCanonicalBody,
	type CanonicalContentBody,
	type CanonicalWireOp,
} from "../src/canonical-content";

// Phase 5 (image-aware observations): bounded metadata.cmem_media_v1 in the
// sync-hub validator, the same rule services/sync-api enforces. Forwarding
// stays exact; only the namespace is checked.

const ATTACHMENT_ONE = "3f8a1c2e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
const ATTACHMENT_TWO = "9b8a7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";

function mediaMetadata(manifest: unknown): Record<string, unknown> {
	return { cmem_media_v1: manifest, other_namespace: { keep: ["me", 1, true] } };
}

const VALID_MANIFEST = {
	version: 1,
	attachments: [
		{ id: ATTACHMENT_ONE, label: "event1_image1", inspection: "inspected" },
		{ id: ATTACHMENT_TWO, label: "event1_image1", inspection: "uninspected" },
	],
	overflow: false,
};

/** Builds a wire op WITHOUT validation, as a buggy or hostile client could. */
async function unvalidatedObservationOp(originLocalId: string, payloadOverrides: Record<string, unknown>): Promise<CanonicalWireOp> {
	const payload = {
		created_at: "2026-07-20T12:34:56.789Z",
		created_at_epoch: "1784550896789",
		memory_session_id: "memory-test",
		project: "/test/project",
		type: "discovery",
		...payloadOverrides,
	};
	const body: CanonicalContentBody = {
		body_schema_version: 1,
		deleted: false,
		deleted_at: null,
		entity_rev: "1",
		id: await stableDocumentId("observation", "dev-a", originLocalId),
		kind: "observation",
		mutation: null,
		origin_device_id: "dev-a",
		origin_local_id: originLocalId,
		payload,
		payload_schema_version: 2,
		payload_sha256: await sha256Base64Url(canonicalJson(payload)),
	};
	const serialized = canonicalJson(body);
	return { body: serialized, operation_sha256: await sha256Base64Url(serialized) };
}

const INVALID_MANIFESTS: Array<[string, unknown]> = [
	["unknown manifest key", { ...VALID_MANIFEST, ready: true }],
	["uppercase id", { version: 1, attachments: [{ id: ATTACHMENT_ONE.toUpperCase(), label: "event1_image1", inspection: "uninspected" }] }],
	["bad inspection", { version: 1, attachments: [{ id: ATTACHMENT_ONE, label: "event1_image1", inspection: "ready" }] }],
	["non-boolean overflow", { ...VALID_MANIFEST, overflow: "yes" }],
	["null manifest", null],
	["path label", { version: 1, attachments: [{ id: ATTACHMENT_ONE, label: "/etc/passwd", inspection: "uninspected" }] }],
];

describe("metadata.cmem_media_v1 validator (sync-hub)", () => {
	it("passes metadata without the namespace unchanged", async () => {
		const op = await unvalidatedObservationOp("1", { metadata: { other_namespace: { anything: { nested: [1] } } } });
		expect((await parseCanonicalOperation(op)).serialized).toBe(op.body);
	});

	it("round-trips a valid manifest unchanged", async () => {
		const op = await unvalidatedObservationOp("2", { metadata: mediaMetadata(VALID_MANIFEST) });
		expect((await parseCanonicalOperation(op)).serialized).toBe(op.body);
	});

	for (const [name, manifest] of INVALID_MANIFESTS) {
		it(`fails closed on ${name}`, async () => {
			const op = await unvalidatedObservationOp("1", { metadata: mediaMetadata(manifest) });
			await expect(parseCanonicalOperation(op)).rejects.toThrow(/cmem_media_v1 is invalid/);
		});
	}

	it("rejects an invalid manifest at wrapCanonicalBody too", async () => {
		const body = JSON.parse((await unvalidatedObservationOp("5", { metadata: mediaMetadata(INVALID_MANIFESTS[0][1]) })).body) as CanonicalContentBody;
		await expect(wrapCanonicalBody(body)).rejects.toThrow(/cmem_media_v1 is invalid/);
	});

	it("still rejects an unknown top-level payload field", async () => {
		const op = await unvalidatedObservationOp("1", { attachments: [ATTACHMENT_ONE] });
		await expect(parseCanonicalOperation(op)).rejects.toThrow(/unknown field attachments/);
	});
});
