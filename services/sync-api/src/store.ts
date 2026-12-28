/**
 * Per-user ordered sync log. Port of services/sync-hub/src/do/SyncHub.ts
 * onto Postgres: one transaction + advisory lock replaces DO single-threading.
 *
 * Writers (push, projection lease/checkpoint, reset, rename, socket accept)
 * take a per-user turn: an in-process FIFO first (waiting holds no pool
 * connection), then the advisory lock inside a short transaction. Pulls and
 * status reads take no per-user lock: they read one consistent snapshot and
 * record the device cursor with a single-row UPDATE.
 *
 * Seq is canonical decimal TEXT ordered by (length(seq), seq). Range filters
 * must be written as row comparisons on that pair so the btree
 * (user_id, length(seq), seq) can seek to them; the equivalent OR form is only
 * a post-fetch filter and walks the user's whole log (12.7s at seq 73,000 on
 * Neon, versus 2.7ms as a row comparison).
 */
import type postgres from "postgres";
import { createHash } from "node:crypto";
import {
	assertCanonicalDecimal,
	compareCanonicalDecimals,
	CONTENT_KIND_NAMES,
	decimalMin,
	incrementCanonicalDecimal,
	newEpoch,
	parseCanonicalOperation,
	type CanonicalContentBody,
	type CanonicalKind,
	type CanonicalWireOp,
} from "./canonical-content";
import {
	PROJECTION_PAGE_MAX_BYTES,
	PROJECTION_PAGE_MAX_OPS,
	ProjectionPageByteCounter,
} from "./projection-protocol";
import { AUTH_EXPIRED_CLOSE_CODE, type SocketRegistry } from "./sockets";
import { CLIENT_CLOSED_REQUEST_ERROR, UserQueue } from "./user-queue";

const MAX_PAGE = 500;

/**
 * Top of mind (docs: the shared top-of-mind contract, "Older computers never
 * see these rows"): work_state rows under this project are system lists that
 * released clients before `top-of-mind-lists` would show as to-dos.
 */
export const TOP_OF_MIND_PROJECT = "__top_of_mind__";
/** X-Sync-Capabilities value of a client that keeps top-of-mind rows out of its lists. */
export const TOP_OF_MIND_LISTS_CAPABILITY = "top-of-mind-lists";
/** `only=` value: return just the ops the holdback hides. */
export const TOP_OF_MIND_ONLY = "top-of-mind";
/** `held_back` of the stand-in change sent in place of a held-back op. */
export const TOP_OF_MIND_HELD_BACK = "top-of-mind";
/**
 * Top of mind version 2 (docs/architecture/top-of-mind.md): observations under
 * the top-of-mind project. Clients before it would store them as ordinary
 * notes and show them in search, so they reach only a client that says this.
 * 17.20.x says `top-of-mind-lists` and not this, so the two are decided apart.
 */
export const TOP_OF_MIND_OBSERVATIONS_CAPABILITY = "top-of-mind-observations";
/** `only=` value of the observation catch-up. */
export const TOP_OF_MIND_OBSERVATIONS_ONLY = "top-of-mind-observations";
/** `held_back` of the stand-in for a held-back top-of-mind observation op. */
export const TOP_OF_MIND_OBSERVATIONS_HELD_BACK = "top-of-mind-observations";
/** What this hub tells clients in GET /v1/sync/status `capabilities`: it holds top-of-mind observations back from older clients. */
export const HUB_CAPABILITIES: readonly string[] = [TOP_OF_MIND_OBSERVATIONS_CAPABILITY];

/**
 * How a pull treats top-of-mind ops: `include` (the client understands both
 * kinds), `hold-observations` (it understands the work_state lists but not
 * the observations: 17.20.x), `hold` (neither; a stand-in keeps each held op's
 * seq: from v17.17.0 a client refuses a page with a gap, and an older one sets
 * the undecodable stand-in aside), `only` (the work_state catch-up) or
 * `only-observations` (the observation catch-up): just those ops, in seq order.
 */
export type TopOfMindPull = "include" | "hold" | "hold-observations" | "only" | "only-observations";

/** True when a comma-separated X-Sync-Capabilities value names `capability`. */
export function hasSyncCapability(header: string | null, capability: string): boolean {
	return (header ?? "").split(",").some((value) => value.trim() === capability);
}

/** True when a comma-separated X-Sync-Capabilities value names `top-of-mind-lists`. */
export function hasTopOfMindListsCapability(header: string | null): boolean {
	return hasSyncCapability(header, TOP_OF_MIND_LISTS_CAPABILITY);
}

/** The pull for a request's `only` and capabilities; null when `only` names no catch-up. */
export function topOfMindPullFor(only: string | null, capabilities: string | null): TopOfMindPull | null {
	if (only === TOP_OF_MIND_ONLY) return "only";
	if (only === TOP_OF_MIND_OBSERVATIONS_ONLY) return "only-observations";
	if (only !== null) return null;
	if (!hasTopOfMindListsCapability(capabilities)) return "hold";
	return hasSyncCapability(capabilities, TOP_OF_MIND_OBSERVATIONS_CAPABILITY) ? "include" : "hold-observations";
}

/**
 * A pushed op body that may be top of mind: a work_state row under that
 * project, or a work_state tombstone (its payload is gone, so the project is
 * not in the body). The socket fan-out sends only an `advance` for these.
 */
export function mayBeTopOfMindOpBody(body: string): boolean {
	const parsed = parseOpBody(body);
	if (parsed?.kind === "observation") return parsed.deleted !== true && parsed.payload?.project === TOP_OF_MIND_PROJECT;
	return parsed?.kind === "work_state" && (parsed.deleted === true || parsed.payload?.project === TOP_OF_MIND_PROJECT);
}
const ADVANCE_MAX_OPS = 100;
const ADVANCE_MAX_FRAME_BYTES = 262_144;
export const MAX_DEVICES_PER_USER = 64;
export const DEVICE_LIMIT_ERROR = "device_limit_exceeded";
export const PROJECTION_LEASE_MS = 90_000;
/** Longest a request waits in-process for earlier same-user work before a retryable 503. */
export const DEFAULT_USER_TURN_MAX_WAIT_MS = 15_000;
const encoder = new TextEncoder();

export type PushOp = CanonicalWireOp;

export interface AckedOp {
	id: string;
	kind: CanonicalKind;
	origin_local_id: string | null;
	entity_rev: string;
	operation_sha256: string;
	seq: string;
}

export interface PushResult {
	acked: AckedOp[];
	head_seq: string;
}

export interface RepairHead {
	entity_rev: string;
	operation_sha256: string;
	seq: string;
}
export interface RepairRequest {
	repair_id: string;
	expected_epoch: string;
	expected_head: RepairHead | null;
	op: PushOp;
}
export const REPAIR_PRECONDITION_ERROR = "repair_precondition_failed";
export const REPAIR_AUTHORITY_ERROR = "repair_origin_required";
interface RepairGuard extends RepairRequest { requestDigest: string }

export interface HubRefusal {
	refused: true;
	error: string;
}

export type PushOutcome = PushResult | HubRefusal;

export interface ChangeOp {
	seq: string;
	body: string;
	operation_sha256: string;
	server_ts: string;
	/** Only on the stand-in for a held-back top-of-mind op (TOP_OF_MIND_HELD_BACK or TOP_OF_MIND_OBSERVATIONS_HELD_BACK). */
	held_back?: string;
}

export interface ChangesResult {
	protocol_version: 2;
	epoch: string;
	ops: ChangeOp[];
	head_seq: string;
	more: boolean;
}

export type ChangesOutcome = ChangesResult | HubRefusal;

export interface StatusResult {
	protocol_version: 2;
	epoch: string;
	head_seq: string;
	projected_seq: string;
	op_count: number;
	device_count: number;
	content_kinds: readonly string[];
	/** What this hub does that clients wait for (HUB_CAPABILITIES). */
	capabilities: readonly string[];
}

export interface DeviceMetadata {
	device_id: string;
	name: string | null;
	last_seen_at: string | null;
	last_seen_epoch_ms: string | null;
	last_ack_seq: string;
	cursor_lag_ops: string;
	connection_state: "connected" | "disconnected";
}

export interface HubMetadata {
	protocol_version: 1;
	user_id: string;
	epoch: string;
	head_seq: string;
	projected_seq: string;
	projection_lag_ops: string;
	sync_health: "healthy" | "projector_lagging";
	devices: DeviceMetadata[];
}

export interface ProjectionLease {
	acquired: boolean;
	lease_token?: string;
	epoch: string;
	head_seq: string;
	projected_seq: string;
	target_seq: string;
	/** Busy answers only: ms until the incumbent lease expires. */
	retry_after_ms?: number;
}

export interface ProjectionPage {
	protocol_version: 1;
	epoch: string;
	from_seq_exclusive: string;
	through_seq: string;
	target_seq: string;
	ops: ChangeOp[];
}

export interface ProjectionState {
	protocol_version: 1;
	epoch: string;
	head_seq: string;
	projected_seq: string;
}

export interface ResetResult {
	protocol_version: 1;
	epoch: string;
	head_seq: string;
}

export const INVALID_OPS_PREFIX = "invalid_ops:";
export const PROJECTION_ERROR_PREFIX = "projection_error:";

function invalid(message: string): Error {
	return new Error(`${INVALID_OPS_PREFIX} ${message}`);
}

function projectionError(message: string): Error {
	return new Error(`${PROJECTION_ERROR_PREFIX} ${message}`);
}

function deviceLimitError(): Error {
	return new Error(DEVICE_LIMIT_ERROR);
}

function isDeviceLimitError(error: unknown): boolean {
	return error instanceof Error && error.message === DEVICE_LIMIT_ERROR;
}

interface ValidatedOp {
	body: CanonicalContentBody;
	serialized: string;
	operationSha256: string;
}

interface HeadRow {
	entity_rev: string;
	operation_sha256: string;
	seq: string;
}

/** An op a push appends to the log (and, if it is the entity's last op in the batch, its new head). */
interface InsertedOp {
	body: CanonicalContentBody;
	serialized: string;
	operationSha256: string;
	seq: string;
}

interface UserRow {
	epoch: string;
	head_seq: string;
	projected_seq: string;
	projection_lease_token: string | null;
	projection_lease_expires_at: string | null;
}

function toChange(row: {
	seq: string;
	body: string;
	operation_sha256: string;
	server_ts: string;
}): ChangeOp {
	return {
		seq: String(row.seq),
		body: row.body,
		operation_sha256: row.operation_sha256,
		server_ts: String(row.server_ts),
	};
}

/** The parts of a stored canonical body the top-of-mind holdback reads. */
function parseOpBody(body: string): { kind?: unknown; deleted?: unknown; id?: unknown; payload?: { project?: unknown } | null } | null {
	try {
		const parsed = JSON.parse(body) as unknown;
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as never : null;
	} catch {
		return null;
	}
}

/** A page row, with whether it is top of mind (a tombstone counts when its entity was). */
/** Which holdback a row falls under: the work_state lists, the observations, or neither. */
type TopOfMindRowKind = "lists" | "observations";
type ChangeRow = ChangeOp & { top_of_mind: TopOfMindRowKind | null };

/** True when this pull replaces the row with a stand-in. */
function isHeld(row: ChangeRow, topOfMind: TopOfMindPull): boolean {
	if (topOfMind === "hold") return row.top_of_mind !== null;
	if (topOfMind === "hold-observations") return row.top_of_mind === "observations";
	return false;
}

function changesPage(
	epoch: string,
	headSeq: string,
	rows: ChangeRow[],
	limit: number,
	topOfMind: TopOfMindPull = "include",
): ChangesResult {
	const more = rows.length > limit;
	const page = more ? rows.slice(0, limit) : rows;
	return {
		protocol_version: 2 as const,
		epoch,
		// Same seqs, head and `more` either way, so the cursor moves as usual.
		ops: page.map((row) => isHeld(row, topOfMind) ? heldBack(row) : toChange(row)),
		head_seq: headSeq,
		more,
	};
}

/** The stand-in for a held-back op: its seq, and nothing a client can decode. Each holdback has its own value. */
function heldBack(row: { seq: string; server_ts: string; top_of_mind: TopOfMindRowKind | null }): ChangeOp {
	const value = row.top_of_mind === "observations" ? TOP_OF_MIND_OBSERVATIONS_HELD_BACK : TOP_OF_MIND_HELD_BACK;
	return { seq: String(row.seq), body: "", operation_sha256: "", server_ts: String(row.server_ts), held_back: value };
}

type Tx = postgres.TransactionSql;
/** A query target that is either the pool or an open transaction. */
type Db = postgres.ISql;

export class HubStore {
	private readonly userQueue = new UserQueue();

	constructor(
		private readonly sql: postgres.Sql,
		private readonly sockets: SocketRegistry,
		private readonly userTurnMaxWaitMs = DEFAULT_USER_TURN_MAX_WAIT_MS,
	) {}

	/**
	 * Serialized per-user write transaction. Waiting for the user's turn
	 * happens in-process (no pool connection held); the advisory lock is then
	 * normally free and guards against other processes. Rejects with
	 * SYNC_HUB_BUSY_ERROR after userTurnMaxWaitMs, or CLIENT_CLOSED_REQUEST_ERROR
	 * when `signal` aborts before the turn starts.
	 *
	 * `fn` must only await queries on `tx`. Never await HTTP or other slow work
	 * inside it: that holds the user's lock, and if
	 * idle_in_transaction_session_timeout ends the session meanwhile, the next
	 * `tx` query makes postgres.js write to the closed socket and crash the process.
	 */
	private async withUserLock<T>(
		userId: string,
		fn: (tx: Tx) => Promise<T>,
		signal?: AbortSignal,
	): Promise<T> {
		return this.userQueue.run(userId, { maxWaitMs: this.userTurnMaxWaitMs, signal }, () =>
			this.sql.begin(async (tx) => {
				await tx`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))`;
				await this.ensureUser(tx, userId);
				return fn(tx);
			}));
	}

	private async ensureUser(db: Db, userId: string): Promise<void> {
		const epoch = newEpoch();
		await db`
			INSERT INTO sync_users (user_id, epoch, head_seq, projected_seq)
			VALUES (${userId}, ${epoch}, '0', '0')
			ON CONFLICT (user_id) DO NOTHING
		`;
	}

	private async loadUser(tx: Tx, userId: string): Promise<UserRow> {
		const rows = await tx<UserRow[]>`
			SELECT epoch, head_seq, projected_seq, projection_lease_token, projection_lease_expires_at
			FROM sync_users
			WHERE user_id = ${userId}
			FOR UPDATE
		`;
		const row = rows[0];
		if (!row) throw new Error(`sync-hub invariant: missing user ${userId}`);
		return row;
	}

	async resetAllState(userId: string): Promise<ResetResult> {
		this.sockets.closeUser(userId, "sync-hub reset");
		return this.withUserLock(userId, async (tx) => {
			// Deleting a whole log (600k ops for the largest user) legitimately
			// outlasts the pool's statement_timeout; reset is a deliberate admin
			// action, so it alone may hold the user's turn that long.
			await tx`SET LOCAL statement_timeout = 0`;
			await tx`DELETE FROM sync_ops WHERE user_id = ${userId}`;
			await tx`DELETE FROM sync_entity_heads WHERE user_id = ${userId}`;
			await tx`DELETE FROM sync_devices WHERE user_id = ${userId}`;
			const epoch = newEpoch();
			await tx`
				UPDATE sync_users
				SET epoch = ${epoch},
				    head_seq = '0',
				    projected_seq = '0',
				    projection_lease_token = NULL,
				    projection_lease_expires_at = NULL,
				    updated_at = now()
				WHERE user_id = ${userId}
			`;
			return { protocol_version: 1 as const, epoch, head_seq: "0" };
		});
	}

	async acceptWebSocket(
		userId: string,
		deviceId: string,
		deviceName: string | null,
		signal?: AbortSignal,
	): Promise<HubRefusal | { ok: true }> {
		try {
			await this.withUserLock(userId, async (tx) => {
				this.assertDeviceId(deviceId);
				await this.touchDevice(tx, userId, deviceId, normalizeDeviceName(deviceName));
			}, signal);
			return { ok: true };
		} catch (error) {
			if (isDeviceLimitError(error)) return { refused: true, error: DEVICE_LIMIT_ERROR };
			if (error instanceof Error && error.message.startsWith(INVALID_OPS_PREFIX)) {
				return { refused: true, error: error.message };
			}
			throw error;
		}
	}

	fanOutCommitted(
		userId: string,
		originDeviceId: string,
		headBefore: string,
		epoch: string,
		head: string,
		ops: ChangeOp[],
	): void {
		try {
			const sockets = this.sockets.forUser(userId);
			if (sockets.length === 0) return;
			if (ops.length === 0) return;
			let frame: string;
			// Every socket client predates top of mind (current clients use
			// Supabase Realtime), so a batch that may carry a top-of-mind row goes
			// out as `advance` only: the pull holds the row back for them.
			const holdBack = ops.some((op) => mayBeTopOfMindOpBody(op.body));
			const bodyLen = ops.reduce((sum, op) => sum + encoder.encode(op.body).length, 0);
			if (holdBack || ops.length > ADVANCE_MAX_OPS || bodyLen > ADVANCE_MAX_FRAME_BYTES) {
				frame = JSON.stringify({ type: "advance", epoch, head_seq: head });
			} else {
				frame = JSON.stringify({ type: "op", epoch, ops });
				if (encoder.encode(frame).length > ADVANCE_MAX_FRAME_BYTES) {
					frame = JSON.stringify({ type: "advance", epoch, head_seq: head });
				}
			}
			const now = Date.now();
			for (const socket of sockets) {
				if (socket.authExpiresAtMs <= now) {
					// Never feed committed content to a socket whose verdict has
					// lapsed: close it so the client re-handshakes and re-authenticates.
					try { socket.close(AUTH_EXPIRED_CLOSE_CODE, "auth expired"); } catch { /* drop */ }
					continue;
				}
				if (socket.deviceId === originDeviceId) continue;
				try { socket.send(frame); } catch { /* drop */ }
			}
		} catch (error) {
			console.error("sync-hub fan-out failed (advisory; push unaffected):", error);
		}
	}

	async pushOps(
		userId: string,
		deviceId: string,
		ops: PushOp[],
		deviceName: string | null = null,
		signal?: AbortSignal,
		repair?: RepairGuard,
	): Promise<PushOutcome> {
		let rows: ValidatedOp[];
		try {
			if (typeof deviceId !== "string" || deviceId.length === 0) throw invalid("deviceId must be non-empty");
			if (!Array.isArray(ops)) throw invalid("ops must be an array");
			rows = await Promise.all(ops.map(async (op, index) => {
				try {
					const parsed = await parseCanonicalOperation(op);
					if (parsed.body.origin_device_id !== deviceId) {
						throw new Error("origin_device_id does not match authenticated X-Device-Id");
					}
					return parsed;
				} catch (error) {
					throw invalid(`ops[${index}] ${error instanceof Error ? error.message : String(error)}`);
				}
			}));
		} catch (error) {
			if (error instanceof Error && error.message.startsWith(INVALID_OPS_PREFIX)) {
				return { refused: true, error: error.message };
			}
			if (isDeviceLimitError(error)) return { refused: true, error: DEVICE_LIMIT_ERROR };
			throw error;
		}

		const now = Date.now();
		const nowDecimal = String(now);
		let headBefore = "0";
		let headAfter = "0";
		let epoch = "0";
		const newOps: ChangeOp[] = [];
		const acked: AckedOp[] = [];
		try {
			await this.withUserLock(userId, async (tx) => {
				const user = await this.loadUser(tx, userId);
				headBefore = user.head_seq;
				epoch = user.epoch;
				if (repair) {
					const receipts = await tx<{ request_digest: string; entity_id: string; entity_rev: string; operation_sha256: string; seq: string; epoch: string }[]>`
						SELECT request_digest, entity_id, entity_rev, operation_sha256, seq, epoch FROM sync_repair_receipts
						WHERE user_id = ${userId} AND repair_id = ${repair.repair_id}`;
					const receipt = receipts[0];
					if (receipt) {
						if (receipt.request_digest !== repair.requestDigest) throw invalid(REPAIR_PRECONDITION_ERROR);
						// Receipt remains evidence after an epoch change, but an old log's
						// ack must never be claimed as applied in the new epoch.
						if (receipt.epoch !== user.epoch) throw invalid(REPAIR_PRECONDITION_ERROR);
						const body = rows[0]!.body;
						acked.push({ id: receipt.entity_id, kind: body.kind, origin_local_id: body.origin_local_id,
							entity_rev: receipt.entity_rev, operation_sha256: receipt.operation_sha256, seq: receipt.seq });
						headAfter = user.head_seq;
						return;
					}
					if (user.epoch !== repair.expected_epoch) throw invalid(REPAIR_PRECONDITION_ERROR);
				}
				await this.touchDevice(tx, userId, deviceId, normalizeDeviceName(deviceName), now);
				// One lookup and three set-based writes per push, instead of three
				// round trips per op while holding the user's lock. The loop below
				// keeps the old per-op semantics: each op sees the heads written by
				// earlier ops in the same batch, and any refusal rolls back all of it.
				const heads = await this.loadEntityHeads(tx, userId, rows);
				if (repair) {
					const actual = heads.get(rows[0]!.body.id) ?? null;
					const expected = repair.expected_head;
					if ((actual === null) !== (expected === null) || (actual && expected &&
						(actual.entity_rev !== expected.entity_rev || actual.operation_sha256 !== expected.operation_sha256 || actual.seq !== expected.seq))
						|| (actual && compareCanonicalDecimals(rows[0]!.body.entity_rev, actual.entity_rev) <= 0)) throw invalid(REPAIR_PRECONDITION_ERROR);
				}
				const inserted: InsertedOp[] = [];
				const finalHeads = new Map<string, InsertedOp>();
				let head = user.head_seq;
				for (const row of rows) {
					const body = row.body;
					const existing = heads.get(body.id);
					if (existing) {
						const order = compareCanonicalDecimals(body.entity_rev, existing.entity_rev);
						if (order < 0) throw invalid(`stale_revision:${body.id}:${body.entity_rev}<${existing.entity_rev}`);
						if (order === 0) {
							if (row.operationSha256 !== existing.operation_sha256) {
								throw invalid(`revision_hash_conflict:${body.id}:${body.entity_rev}`);
							}
							acked.push({
								id: body.id,
								kind: body.kind,
								origin_local_id: body.origin_local_id,
								entity_rev: body.entity_rev,
								operation_sha256: existing.operation_sha256,
								seq: String(existing.seq),
							});
							continue;
						}
					}

					const seq = incrementCanonicalDecimal(head);
					const op: InsertedOp = { body, serialized: row.serialized, operationSha256: row.operationSha256, seq };
					inserted.push(op);
					finalHeads.set(body.id, op);
					heads.set(body.id, { entity_rev: body.entity_rev, operation_sha256: row.operationSha256, seq });
					head = seq;
					newOps.push({
						seq,
						body: row.serialized,
						operation_sha256: row.operationSha256,
						server_ts: nowDecimal,
					});
					acked.push({
						id: body.id,
						kind: body.kind,
						origin_local_id: body.origin_local_id,
						entity_rev: body.entity_rev,
						operation_sha256: row.operationSha256,
						seq,
					});
				}
				headAfter = head;
				if (inserted.length > 0) {
					await this.insertOps(tx, userId, inserted, nowDecimal);
					await this.upsertEntityHeads(tx, userId, [...finalHeads.values()]);
					await tx`
						UPDATE sync_users
						SET head_seq = ${head}, updated_at = now()
						WHERE user_id = ${userId}
					`;
				}
				if (repair) {
					const ack = acked[0]!;
					await tx`INSERT INTO sync_repair_receipts
						(user_id, repair_id, request_digest, entity_id, entity_rev, operation_sha256, seq, epoch, expected_head)
						VALUES (${userId}, ${repair.repair_id}, ${repair.requestDigest}, ${ack.id}, ${ack.entity_rev},
						${ack.operation_sha256}, ${ack.seq}, ${user.epoch}, ${JSON.stringify(repair.expected_head)}::jsonb)`;
				}
			}, signal);
		} catch (error) {
			if (error instanceof Error && error.message.startsWith(INVALID_OPS_PREFIX)) {
				return { refused: true, error: error.message };
			}
			if (isDeviceLimitError(error)) return { refused: true, error: DEVICE_LIMIT_ERROR };
			throw error;
		}

		this.fanOutCommitted(userId, deviceId, headBefore, epoch, headAfter, newOps);
		return { acked, head_seq: headAfter };
	}

	/** A true read-only snapshot: no device touch, cursor update or user creation. */
	async getRepairHead(userId: string, deviceId: string, entityId: string) {
		if (typeof entityId !== "string" || entityId.length > 200) throw invalid("invalid repair entity");
		return this.sql.begin("isolation level repeatable read read only", async (tx) => {
			const [user] = await tx<{ epoch: string; head_seq: string; projected_seq: string }[]>`
				SELECT epoch, head_seq, projected_seq FROM sync_users WHERE user_id = ${userId}`;
			if (!user) throw invalid("repair requires an existing sync account");
			const [row] = await tx<(RepairHead & { body: string; origin_device_id: string })[]>`
				SELECT h.entity_rev, h.operation_sha256, h.seq, o.body, h.origin_device_id
				FROM sync_entity_heads h JOIN sync_ops o ON o.user_id = h.user_id AND o.seq = h.seq
				WHERE h.user_id = ${userId} AND h.entity_id = ${entityId}`;
			if (row && row.origin_device_id !== deviceId) throw invalid(REPAIR_AUTHORITY_ERROR);
			return { protocol_version: 1 as const, capability: "origin-repair-v1" as const, ...user,
				entity_id: entityId, head: row ? { entity_rev: row.entity_rev, operation_sha256: row.operation_sha256, seq: row.seq } : null,
				op: row ? { body: row.body, operation_sha256: row.operation_sha256 } : null };
		});
	}

	async repairContent(userId: string, deviceId: string, request: RepairRequest, deviceName: string | null = null, signal?: AbortSignal): Promise<PushOutcome> {
		try {
			if (!request || !/^[a-zA-Z0-9_-]{20,80}$/.test(request.repair_id) || typeof request.expected_epoch !== "string") throw invalid("invalid repair request");
			assertCanonicalDecimal(request.expected_epoch, true);
			const parsed = await parseCanonicalOperation(request.op);
			if (parsed.body.kind === "mutation" || parsed.body.origin_device_id !== deviceId) throw invalid(REPAIR_AUTHORITY_ERROR);
			if (request.expected_head !== null) {
				const h = request.expected_head;
				if (!h || typeof h !== "object" || Array.isArray(h) || Object.keys(h).sort().join(",") !== "entity_rev,operation_sha256,seq") throw invalid("invalid expected repair head");
				assertCanonicalDecimal(h.entity_rev, true); assertCanonicalDecimal(h.seq, true);
				if (!/^[A-Za-z0-9_-]{43}$/.test(h.operation_sha256)) throw invalid("invalid expected repair head");
				if (compareCanonicalDecimals(parsed.body.entity_rev, h.entity_rev) <= 0) throw invalid(REPAIR_PRECONDITION_ERROR);
			}
			const requestDigest = createHash("sha256").update(JSON.stringify([request.expected_epoch, request.expected_head, request.op])).digest("base64url");
			return this.pushOps(userId, deviceId, [request.op], deviceName, signal, { ...request, requestDigest });
		} catch (error) {
			if (error instanceof Error && error.message.startsWith(INVALID_OPS_PREFIX)) return { refused: true, error: error.message };
			// A malformed canonical wrapper is a client refusal, never an error
			// log containing supplied content or a retryable server failure.
			return { refused: true, error: `${INVALID_OPS_PREFIX} invalid repair request` };
		}
	}

	/**
	 * Pull one page. Lock-free on the hot path: the page and head come from one
	 * REPEATABLE READ snapshot (never a mix of epochs or a page past head), and
	 * the device cursor is a single-row UPDATE guarded by that snapshot's epoch.
	 * Only a device's first pull (64-device cap), a user's first contact, or a
	 * reset racing the cursor write takes the per-user lock.
	 */
	async getChanges(
		userId: string,
		deviceId: string,
		sinceSeq: string,
		limit = MAX_PAGE,
		deviceName: string | null = null,
		signal?: AbortSignal,
		topOfMind: TopOfMindPull = "include",
	): Promise<ChangesOutcome> {
		if (typeof deviceId !== "string" || deviceId.length === 0) throw invalid("deviceId must be non-empty");
		const since = assertCanonicalDecimal(sinceSeq);
		// The catch-up reads below the device's cursor and never acknowledges anything.
		const acknowledge = (headSeq: string): string =>
			topOfMind === "only" || topOfMind === "only-observations" ? "0" : decimalMin(since, headSeq);
		const lim = Number.isFinite(limit) ? Math.min(MAX_PAGE, Math.max(1, Math.floor(limit))) : MAX_PAGE;
		const normalizedId = this.normalizeDeviceId(deviceId);
		const name = normalizeDeviceName(deviceName);
		throwIfClientClosed(signal);
		const snapshot = await this.sql.begin("isolation level repeatable read read only", async (tx) => {
			const users = await tx<{ epoch: string; head_seq: string }[]>`
				SELECT epoch, head_seq FROM sync_users WHERE user_id = ${userId}
			`;
			const user = users[0];
			if (!user) return null;
			return { user, rows: await this.selectChangesPage(tx, userId, since, lim, topOfMind) };
		});
		if (snapshot !== null) {
			const acknowledged = acknowledge(snapshot.user.head_seq);
			if (await this.advanceDeviceCursor(this.sql, userId, normalizedId, name, acknowledged, snapshot.user.epoch)) {
				return changesPage(snapshot.user.epoch, snapshot.user.head_seq, snapshot.rows, lim, topOfMind);
			}
		}
		try {
			return await this.withUserLock(userId, async (tx) => {
				const user = await this.loadUser(tx, userId);
				await this.touchDevice(tx, userId, normalizedId, name);
				const acknowledged = acknowledge(user.head_seq);
				await this.advanceDeviceCursor(tx, userId, normalizedId, name, acknowledged, user.epoch);
				const rows = await this.selectChangesPage(tx, userId, since, lim, topOfMind);
				return changesPage(user.epoch, user.head_seq, rows, lim, topOfMind);
			}, signal);
		} catch (error) {
			if (isDeviceLimitError(error)) return { refused: true, error: DEVICE_LIMIT_ERROR };
			throw error;
		}
	}

	/**
	 * One page after `since`, each row flagged with the holdback it falls under:
	 * `lists` for a work_state row under the top-of-mind project or a
	 * work_state tombstone of an entity that was one; `observations` for an
	 * observation under that project or an observation tombstone of an entity
	 * that was one. `only` and `only-observations` keep just those rows (the
	 * catch-ups); the holds need the flags.
	 */
	private async selectChangesPage(db: Db, userId: string, since: string, limit: number, topOfMind: TopOfMindPull): Promise<ChangeRow[]> {
		if (topOfMind === "only") {
			return db<ChangeRow[]>`
				SELECT o.seq, o.body, o.operation_sha256, o.server_ts, 'lists'::text AS top_of_mind
				FROM sync_ops AS o
				WHERE o.user_id = ${userId}
				  AND (length(o.seq), o.seq) > (length(${since}), ${since})
				  AND o.kind = 'work_state'
				  AND (
				    (o.deleted = 0 AND (o.body::jsonb -> 'payload' ->> 'project') = ${TOP_OF_MIND_PROJECT})
				    OR (o.deleted = 1 AND EXISTS (
				      SELECT 1 FROM sync_ops AS p
				      WHERE p.user_id = o.user_id AND p.entity_id = o.entity_id AND p.deleted = 0
				        AND p.kind = 'work_state' AND (p.body::jsonb -> 'payload' ->> 'project') = ${TOP_OF_MIND_PROJECT}
				    ))
				  )
				ORDER BY length(o.seq), o.seq
				LIMIT ${limit + 1}
			`;
		}
		if (topOfMind === "only-observations") {
			return db<ChangeRow[]>`
				SELECT o.seq, o.body, o.operation_sha256, o.server_ts, 'observations'::text AS top_of_mind
				FROM sync_ops AS o
				WHERE o.user_id = ${userId}
				  AND (length(o.seq), o.seq) > (length(${since}), ${since})
				  AND o.kind = 'observation'
				  AND (
				    (o.deleted = 0 AND (o.body::jsonb -> 'payload' ->> 'project') = ${TOP_OF_MIND_PROJECT})
				    OR (o.deleted = 1 AND EXISTS (
				      SELECT 1 FROM sync_ops AS p
				      WHERE p.user_id = o.user_id AND p.entity_id = o.entity_id AND p.deleted = 0
				        AND p.kind = 'observation' AND (p.body::jsonb -> 'payload' ->> 'project') = ${TOP_OF_MIND_PROJECT}
				    ))
				  )
				ORDER BY length(o.seq), o.seq
				LIMIT ${limit + 1}
			`;
		}
		const rows = await db<ChangeOp[]>`
			SELECT seq, body, operation_sha256, server_ts
			FROM sync_ops
			WHERE user_id = ${userId}
			  AND (length(seq), seq) > (length(${since}), ${since})
			ORDER BY length(seq), seq
			LIMIT ${limit + 1}
		`;
		if (topOfMind === "include") return rows.map((row) => ({ ...row, top_of_mind: null }));
		// Only the kinds this pull holds need their tombstones looked up.
		const heldKinds = topOfMind === "hold" ? ["work_state", "observation"] : ["observation"];
		const flagged = rows.map((row) => ({ row, body: parseOpBody(row.body) }));
		const tombstones = [...new Set(flagged
			.filter(({ body }) => heldKinds.includes(String(body?.kind)) && body?.deleted === true && typeof body.id === "string")
			.map(({ body }) => body!.id as string))];
		const topOfMindEntities = new Set<string>();
		if (tombstones.length > 0) {
			const found = await db<{ entity_id: string }[]>`
				SELECT DISTINCT entity_id FROM sync_ops
				WHERE user_id = ${userId} AND entity_id = ANY(${tombstones}::text[]) AND deleted = 0
				  AND kind = ANY(${heldKinds}::text[]) AND (body::jsonb -> 'payload' ->> 'project') = ${TOP_OF_MIND_PROJECT}
			`;
			for (const { entity_id } of found) topOfMindEntities.add(entity_id);
		}
		return flagged.map(({ row, body }) => {
			const kind = body?.kind;
			const topOfMindRow = (kind === "work_state" || kind === "observation") && (body!.deleted === true
				? typeof body!.id === "string" && topOfMindEntities.has(body!.id)
				: body!.payload?.project === TOP_OF_MIND_PROJECT);
			return { ...row, top_of_mind: topOfMindRow ? (kind === "observation" ? "observations" : "lists") : null };
		});
	}

	/**
	 * Touch a registered device and raise its cursor monotonically, only if the
	 * user is still on `epoch`. False when the device is not registered or a
	 * reset changed the epoch; the caller then takes the locked path.
	 */
	private async advanceDeviceCursor(
		db: Db,
		userId: string,
		deviceId: string,
		name: string | null,
		acknowledged: string,
		epoch: string,
		now = Date.now(),
	): Promise<boolean> {
		const result = await db`
			UPDATE sync_devices AS d
			SET last_seen = ${now},
			    name = COALESCE(d.name, ${name}),
			    last_ack_seq = CASE
			      WHEN (length(d.last_ack_seq), d.last_ack_seq) >= (length(${acknowledged}), ${acknowledged})
			        THEN d.last_ack_seq
			      ELSE ${acknowledged}
			    END
			FROM sync_users AS u
			WHERE d.user_id = ${userId} AND d.device_id = ${deviceId}
			  AND u.user_id = d.user_id AND u.epoch = ${epoch}
		`;
		return result.count > 0;
	}

	/** Lock-free: one statement reads a consistent row; first contact creates the user. */
	async getStatus(
		userId: string,
		deviceId: string | null = null,
		deviceName: string | null = null,
		signal?: AbortSignal,
	): Promise<StatusResult> {
		throwIfClientClosed(signal);
		if (deviceId !== null) {
			await this.touchExistingDevice(this.sql, userId, deviceId, normalizeDeviceName(deviceName));
		}
		const readStatus = async () => (await this.sql<{
			epoch: string;
			head_seq: string;
			projected_seq: string;
			device_count: number;
		}[]>`
			SELECT u.epoch, u.head_seq, u.projected_seq,
			       (SELECT COUNT(*)::int FROM sync_devices AS d WHERE d.user_id = u.user_id) AS device_count
			FROM sync_users AS u
			WHERE u.user_id = ${userId}
		`)[0];
		let status = await readStatus();
		if (!status) {
			await this.ensureUser(this.sql, userId);
			status = await readStatus();
		}
		if (!status) throw new Error(`sync-hub invariant: missing user ${userId}`);
		return {
			protocol_version: 2 as const,
			epoch: status.epoch,
			head_seq: status.head_seq,
			projected_seq: status.projected_seq,
			op_count: Number(status.head_seq),
			device_count: status.device_count,
			content_kinds: CONTENT_KIND_NAMES,
			capabilities: HUB_CAPABILITIES,
		};
	}

	async getMetadata(userId: string): Promise<HubMetadata> {
		if (typeof userId !== "string" || userId.length === 0) throw invalid("user_id must be non-empty");
		return this.withUserLock(userId, async (tx) => {
			const user = await this.loadUser(tx, userId);
			const connected = this.sockets.connectedDeviceIds(userId);
			const rows = await tx<{
				device_id: string;
				name: string | null;
				last_ack_seq: string;
				last_seen: string | number | null;
			}[]>`
				SELECT device_id, name, last_ack_seq, last_seen
				FROM sync_devices
				WHERE user_id = ${userId}
				ORDER BY last_seen IS NULL, last_seen DESC, device_id
				LIMIT ${MAX_DEVICES_PER_USER}
			`;
			const devices = rows.map((row) => {
				const lastSeen = row.last_seen === null || row.last_seen === undefined ? null : String(row.last_seen);
				return {
					device_id: row.device_id,
					name: row.name,
					last_seen_at: lastSeen === null ? null : new Date(Number(lastSeen)).toISOString(),
					last_seen_epoch_ms: lastSeen,
					last_ack_seq: row.last_ack_seq,
					cursor_lag_ops: decimalLag(user.head_seq, row.last_ack_seq),
					connection_state: connected.has(row.device_id) ? "connected" as const : "disconnected" as const,
				};
			});
			return {
				protocol_version: 1 as const,
				user_id: userId,
				epoch: user.epoch,
				head_seq: user.head_seq,
				projected_seq: user.projected_seq,
				projection_lag_ops: decimalLag(user.head_seq, user.projected_seq),
				sync_health: user.head_seq === user.projected_seq ? "healthy" : "projector_lagging",
				devices,
			};
		});
	}

	async renameDevice(userId: string, deviceId: string, name: string): Promise<boolean> {
		const normalizedId = deviceId.trim();
		const normalizedName = normalizeDeviceName(name);
		if (normalizedId.length === 0 || normalizedId.length > 128) throw invalid("device_id must be 1-128 characters");
		if (normalizedName === null) throw invalid("name must be 1-80 characters");
		return this.withUserLock(userId, async (tx) => {
			const result = await tx`
				UPDATE sync_devices SET name = ${normalizedName}
				WHERE user_id = ${userId} AND device_id = ${normalizedId}
			`;
			return result.count > 0;
		});
	}

	async acquireProjectionLease(userId: string, targetSeq: string, now = Date.now()): Promise<ProjectionLease> {
		const target = assertCanonicalDecimal(targetSeq);
		return this.withUserLock(userId, async (tx) => {
			const user = await this.loadUser(tx, userId);
			if (compareCanonicalDecimals(target, user.head_seq) > 0) throw projectionError("target_seq exceeds head_seq");
			const nowValue = this.leaseNow(now);
			if (
				user.projection_lease_token
				&& user.projection_lease_expires_at
				&& compareCanonicalDecimals(user.projection_lease_expires_at, nowValue) > 0
			) {
				return {
					acquired: false,
					epoch: user.epoch,
					head_seq: user.head_seq,
					projected_seq: user.projected_seq,
					target_seq: target,
					retry_after_ms: Number(BigInt(user.projection_lease_expires_at) - BigInt(nowValue)),
				};
			}
			const token = crypto.randomUUID();
			await tx`
				UPDATE sync_users
				SET projection_lease_token = ${token},
				    projection_lease_expires_at = ${this.leaseExpiry(nowValue)},
				    updated_at = now()
				WHERE user_id = ${userId}
			`;
			return {
				acquired: true,
				lease_token: token,
				epoch: user.epoch,
				head_seq: user.head_seq,
				projected_seq: user.projected_seq,
				target_seq: target,
			};
		});
	}

	async getProjectionPage(
		userId: string,
		leaseToken: string,
		targetSeq: string,
		projectionUserId: string,
		maxOps = PROJECTION_PAGE_MAX_OPS,
		maxBytes = PROJECTION_PAGE_MAX_BYTES,
		now = Date.now(),
	): Promise<ProjectionPage> {
		if (typeof projectionUserId !== "string" || projectionUserId.length === 0) {
			throw projectionError("user_id must be non-empty");
		}
		const target = assertCanonicalDecimal(targetSeq);
		const limit = Math.min(PROJECTION_PAGE_MAX_OPS, Math.max(1, Math.floor(maxOps)));
		const byteLimit = Math.min(PROJECTION_PAGE_MAX_BYTES, Math.max(1, Math.floor(maxBytes)));
		return this.withUserLock(userId, async (tx) => {
			const user = await this.assertLease(tx, userId, leaseToken, now);
			if (compareCanonicalDecimals(target, user.head_seq) > 0) throw projectionError("target_seq exceeds head_seq");
			const projected = user.projected_seq;
			const epoch = user.epoch;
			const rows = await tx<ChangeOp[]>`
				SELECT seq, body, operation_sha256, server_ts
				FROM sync_ops
				WHERE user_id = ${userId}
				  AND (length(seq), seq) > (length(${projected}), ${projected})
				  AND (length(seq), seq) <= (length(${target}), ${target})
				ORDER BY length(seq), seq
				LIMIT ${limit}
			`;
			const ops: ChangeOp[] = [];
			const pageBytes = new ProjectionPageByteCounter({
				userId: projectionUserId,
				epoch,
				fromSeqExclusive: projected,
			});
			for (const row of rows) {
				const op = toChange(row);
				if (pageBytes.add(op) > byteLimit) {
					if (ops.length === 0) throw projectionError("one operation exceeds projection request byte budget");
					break;
				}
				ops.push(op);
			}
			if (ops.length === 0 && compareCanonicalDecimals(projected, target) < 0) {
				throw projectionError("unprojected log gap");
			}
			await this.renewProjectionLease(tx, userId, leaseToken, now);
			return {
				protocol_version: 1 as const,
				epoch,
				from_seq_exclusive: projected,
				through_seq: ops.length > 0 ? ops[ops.length - 1].seq : projected,
				target_seq: target,
				ops,
			};
		});
	}

	async heartbeatProjectionLease(userId: string, leaseToken: string, now = Date.now()): Promise<ProjectionState> {
		return this.withUserLock(userId, async (tx) => {
			await this.assertLease(tx, userId, leaseToken, now);
			await this.renewProjectionLease(tx, userId, leaseToken, now);
			return this.projectionStateFrom(await this.loadUser(tx, userId));
		});
	}

	async advanceProjectionCheckpoint(
		userId: string,
		leaseToken: string,
		epoch: string,
		fromSeqExclusive: string,
		throughSeq: string,
		now = Date.now(),
	): Promise<ProjectionState> {
		return this.withUserLock(userId, async (tx) => {
			const user = await this.assertLease(tx, userId, leaseToken, now);
			if (epoch !== user.epoch) throw projectionError("epoch mismatch");
			const expected = assertCanonicalDecimal(fromSeqExclusive);
			const through = assertCanonicalDecimal(throughSeq);
			const current = user.projected_seq;
			if (current !== expected) throw projectionError("checkpoint compare-and-set mismatch");
			if (compareCanonicalDecimals(through, current) < 0 || compareCanonicalDecimals(through, user.head_seq) > 0) {
				throw projectionError("invalid projected through_seq");
			}
			await tx`
				UPDATE sync_users
				SET projected_seq = ${through},
				    projection_lease_expires_at = ${this.leaseExpiry(this.leaseNow(now))},
				    updated_at = now()
				WHERE user_id = ${userId}
			`;
			return this.projectionStateFrom({ ...user, projected_seq: through });
		});
	}

	async releaseProjectionLease(userId: string, leaseToken: string): Promise<void> {
		await this.withUserLock(userId, async (tx) => {
			const user = await this.loadUser(tx, userId);
			if (user.projection_lease_token !== leaseToken) return;
			await tx`
				UPDATE sync_users
				SET projection_lease_token = NULL,
				    projection_lease_expires_at = NULL,
				    updated_at = now()
				WHERE user_id = ${userId}
			`;
		});
	}

	/** Lock-free read of the checkpoint; first contact creates the user. */
	async getProjectionState(userId: string): Promise<ProjectionState> {
		const readState = async () => (await this.sql<{ epoch: string; head_seq: string; projected_seq: string }[]>`
			SELECT epoch, head_seq, projected_seq FROM sync_users WHERE user_id = ${userId}
		`)[0];
		let state = await readState();
		if (!state) {
			await this.ensureUser(this.sql, userId);
			state = await readState();
		}
		if (!state) throw new Error(`sync-hub invariant: missing user ${userId}`);
		return { protocol_version: 1, epoch: state.epoch, head_seq: state.head_seq, projected_seq: state.projected_seq };
	}

	private projectionStateFrom(user: UserRow): ProjectionState {
		return {
			protocol_version: 1,
			epoch: user.epoch,
			head_seq: user.head_seq,
			projected_seq: user.projected_seq,
		};
	}

	private async assertLease(tx: Tx, userId: string, token: string, now: number): Promise<UserRow> {
		const user = await this.loadUser(tx, userId);
		if (typeof token !== "string" || token.length === 0 || user.projection_lease_token !== token) {
			throw projectionError("projection lease is not held");
		}
		if (!user.projection_lease_expires_at || compareCanonicalDecimals(user.projection_lease_expires_at, this.leaseNow(now)) <= 0) {
			throw projectionError("projection lease expired");
		}
		return user;
	}

	private async renewProjectionLease(tx: Tx, userId: string, token: string, now: number): Promise<void> {
		await this.assertLease(tx, userId, token, now);
		await tx`
			UPDATE sync_users
			SET projection_lease_expires_at = ${this.leaseExpiry(this.leaseNow(now))},
			    updated_at = now()
			WHERE user_id = ${userId}
		`;
	}

	private leaseNow(now: number): string {
		if (!Number.isSafeInteger(now) || now < 0) throw projectionError("lease clock must be a safe millisecond integer");
		return String(now);
	}

	private leaseExpiry(now: string): string {
		return (BigInt(assertCanonicalDecimal(now)) + BigInt(PROJECTION_LEASE_MS)).toString(10);
	}

	private async touchDevice(
		tx: Tx,
		userId: string,
		deviceId: string,
		name: string | null,
		now = Date.now(),
	): Promise<void> {
		const normalizedId = this.normalizeDeviceId(deviceId);
		const result = await tx`
			INSERT INTO sync_devices (user_id, device_id, name, last_seen)
			SELECT ${userId}, ${normalizedId}, ${name}, ${now}
			WHERE EXISTS (
				SELECT 1 FROM sync_devices WHERE user_id = ${userId} AND device_id = ${normalizedId}
			) OR (SELECT COUNT(*) FROM sync_devices WHERE user_id = ${userId}) < ${MAX_DEVICES_PER_USER}
			ON CONFLICT (user_id, device_id) DO UPDATE SET
			 name = COALESCE(sync_devices.name, EXCLUDED.name),
			 last_seen = EXCLUDED.last_seen
		`;
		if (result.count === 0) throw deviceLimitError();
	}

	private async touchExistingDevice(
		db: Db,
		userId: string,
		deviceId: string,
		name: string | null,
		now = Date.now(),
	): Promise<void> {
		const normalizedId = this.normalizeDeviceId(deviceId);
		await db`
			UPDATE sync_devices
			SET name = COALESCE(name, ${name}), last_seen = ${now}
			WHERE user_id = ${userId} AND device_id = ${normalizedId}
		`;
	}

	private async loadEntityHeads(tx: Tx, userId: string, rows: ValidatedOp[]): Promise<Map<string, HeadRow>> {
		const heads = new Map<string, HeadRow>();
		if (rows.length === 0) return heads;
		const entityIds = [...new Set(rows.map((row) => row.body.id))];
		const found = await tx<(HeadRow & { entity_id: string })[]>`
			SELECT entity_id, entity_rev, operation_sha256, seq
			FROM sync_entity_heads
			WHERE user_id = ${userId} AND entity_id = ANY(${entityIds}::text[])
		`;
		for (const head of found) heads.set(head.entity_id, head);
		return heads;
	}

	private async insertOps(tx: Tx, userId: string, ops: InsertedOp[], serverTs: string): Promise<void> {
		await tx`
			INSERT INTO sync_ops
			 (user_id, seq, entity_id, kind, origin_device_id, origin_local_id, entity_rev,
			  operation_sha256, body, deleted, server_ts)
			SELECT ${userId}, op.seq, op.entity_id, op.kind, op.origin_device_id, op.origin_local_id,
			       op.entity_rev, op.operation_sha256, op.body, op.deleted, ${serverTs}
			FROM unnest(
			  ${ops.map((op) => op.seq)}::text[],
			  ${ops.map((op) => op.body.id)}::text[],
			  ${ops.map((op) => op.body.kind)}::text[],
			  ${ops.map((op) => op.body.origin_device_id)}::text[],
			  ${ops.map((op) => op.body.origin_local_id)}::text[],
			  ${ops.map((op) => op.body.entity_rev)}::text[],
			  ${ops.map((op) => op.operationSha256)}::text[],
			  ${ops.map((op) => op.serialized)}::text[],
			  ${ops.map((op) => (op.body.deleted ? 1 : 0))}::int[]
			) AS op(seq, entity_id, kind, origin_device_id, origin_local_id, entity_rev,
			        operation_sha256, body, deleted)
		`;
	}

	/** `heads` holds each entity at most once (ON CONFLICT cannot touch a row twice). */
	private async upsertEntityHeads(tx: Tx, userId: string, heads: InsertedOp[]): Promise<void> {
		await tx`
			INSERT INTO sync_entity_heads
			 (user_id, entity_id, kind, origin_device_id, origin_local_id, entity_rev,
			  operation_sha256, deleted, seq)
			SELECT ${userId}, head.entity_id, head.kind, head.origin_device_id, head.origin_local_id,
			       head.entity_rev, head.operation_sha256, head.deleted, head.seq
			FROM unnest(
			  ${heads.map((head) => head.body.id)}::text[],
			  ${heads.map((head) => head.body.kind)}::text[],
			  ${heads.map((head) => head.body.origin_device_id)}::text[],
			  ${heads.map((head) => head.body.origin_local_id)}::text[],
			  ${heads.map((head) => head.body.entity_rev)}::text[],
			  ${heads.map((head) => head.operationSha256)}::text[],
			  ${heads.map((head) => (head.body.deleted ? 1 : 0))}::int[],
			  ${heads.map((head) => head.seq)}::text[]
			) AS head(entity_id, kind, origin_device_id, origin_local_id, entity_rev,
			          operation_sha256, deleted, seq)
			ON CONFLICT (user_id, entity_id) DO UPDATE SET
			 kind = EXCLUDED.kind,
			 origin_device_id = EXCLUDED.origin_device_id,
			 origin_local_id = EXCLUDED.origin_local_id,
			 entity_rev = EXCLUDED.entity_rev,
			 operation_sha256 = EXCLUDED.operation_sha256,
			 deleted = EXCLUDED.deleted,
			 seq = EXCLUDED.seq
		`;
	}

	private normalizeDeviceId(deviceId: string): string {
		const normalizedId = deviceId.trim();
		if (normalizedId.length === 0 || normalizedId.length > 128) {
			throw invalid("deviceId must be 1-128 characters");
		}
		return normalizedId;
	}

	private assertDeviceId(deviceId: string): string {
		return this.normalizeDeviceId(deviceId);
	}
}

function throwIfClientClosed(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw new Error(CLIENT_CLOSED_REQUEST_ERROR);
}

function normalizeDeviceName(value: string | null): string | null {
	if (value === null) return null;
	const normalized = value.trim();
	if (normalized.length === 0) return null;
	if (normalized.length > 80) throw invalid("device name must be at most 80 characters");
	return normalized;
}

function decimalLag(head: string, cursor: string): string {
	const canonicalHead = assertCanonicalDecimal(head);
	const canonicalCursor = assertCanonicalDecimal(cursor);
	if (compareCanonicalDecimals(canonicalCursor, canonicalHead) >= 0) return "0";
	return (BigInt(canonicalHead) - BigInt(canonicalCursor)).toString(10);
}
