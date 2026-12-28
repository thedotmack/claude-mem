/**
 * Per-user ordered SyncHub log. The Durable Object performs no outbound I/O:
 * the stateless Worker owns authentication and Turbopuffer projection calls.
 */
import { DurableObject } from "cloudflare:workers";
import {
	assertCanonicalDecimal,
	compareCanonicalDecimals,
	decimalAtLeast,
	decimalMin,
	incrementCanonicalDecimal,
	newEpoch,
	parseCanonicalOperation,
	type CanonicalContentBody,
	type CanonicalKind,
	type CanonicalWireOp,
} from "../canonical-content";
import {
	PROJECTION_PAGE_MAX_BYTES,
	PROJECTION_PAGE_MAX_OPS,
	ProjectionPageByteCounter,
} from "../projection-protocol";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PAGE = 500;
const ADVANCE_MAX_OPS = 100;
const ADVANCE_MAX_FRAME_BYTES = 262_144;
export const MAX_DEVICES_PER_USER = 64;
export const DEVICE_LIMIT_ERROR = "device_limit_exceeded";
/** 45s Hub abort < 60s Pro platform ceiling < 90s fencing lease. */
export const PROJECTION_LEASE_MS = 90_000;
/**
 * A lease renewal is skipped while at least this much lease remains. A page
 * within 5s of the last acquire or renewal then skips a billed row write,
 * and every page still goes out with at least 85s left.
 */
export const PROJECTION_LEASE_MIN_REMAINING_MS = PROJECTION_LEASE_MS - 5_000;
/**
 * How stale devices.last_seen may get before a pull, push, status call or
 * WebSocket connect refreshes it. Every SQL row write is billed, and clients
 * call these all day, so a device row is written only when something changed
 * or last_seen is this old. Readers of devices.last_seen (getMetadata) can
 * therefore see a value up to this much older than the device's last request.
 */
export const LAST_SEEN_REFRESH_MS = 5 * 60_000;
/**
 * Close code for an advisory socket whose cached auth verdict has lapsed.
 * 4401 mirrors HTTP 401 in the application close-code range; clients already
 * reconnect on any close, and reconnecting re-authenticates.
 */
export const AUTH_EXPIRED_CLOSE_CODE = 4401;
/** Worker → DO header carrying the socket's auth deadline (epoch ms). */
export const SOCKET_AUTH_DEADLINE_HEADER = "X-Sync-Auth-Expires-At";
const encoder = new TextEncoder();

/**
 * Top of mind (docs: the shared top-of-mind contract, "Older computers never
 * see these rows"): work_state rows under this project are system lists that
 * released clients before `top-of-mind-lists` would show as to-dos.
 * Same holdback as services/sync-api and cmem.ai.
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
 * the top-of-mind project reach only a client that says this; 17.20.x says
 * `top-of-mind-lists` and not this, so the two are decided apart. Same as
 * services/sync-api.
 */
export const TOP_OF_MIND_OBSERVATIONS_CAPABILITY = "top-of-mind-observations";
/** `only=` value of the observation catch-up. */
export const TOP_OF_MIND_OBSERVATIONS_ONLY = "top-of-mind-observations";
/** `held_back` of the stand-in for a held-back top-of-mind observation op. */
export const TOP_OF_MIND_OBSERVATIONS_HELD_BACK = "top-of-mind-observations";
/** What this hub tells clients in GET /v1/sync/status `capabilities`. */
export const HUB_CAPABILITIES: readonly string[] = [TOP_OF_MIND_OBSERVATIONS_CAPABILITY];

/**
 * How a pull treats top-of-mind ops: `include` (both kinds understood),
 * `hold-observations` (the lists, not the observations: 17.20.x), `hold`
 * (neither; a stand-in keeps each held op's seq: from v17.17.0 a client
 * refuses a page with a gap, and an older one sets the undecodable stand-in
 * aside), `only` (the work_state catch-up) or `only-observations` (the
 * observation catch-up): just those ops, in seq order.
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

/** The parts of a stored canonical body the top-of-mind holdback reads. */
function parseOpBody(body: string): { kind?: unknown; deleted?: unknown; id?: unknown; payload?: { project?: unknown } | null } | null {
	try {
		const parsed = JSON.parse(body) as unknown;
		return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as never : null;
	} catch {
		return null;
	}
}

/**
 * A stored op body that may be top of mind: a work_state row under that
 * project, or a work_state tombstone (its payload is gone, so the project is
 * not in the body). The socket fan-out sends only an `advance` for these.
 */
export function mayBeTopOfMindOpBody(body: string): boolean {
	const parsed = parseOpBody(body);
	if (parsed?.kind === "observation") return parsed.deleted !== true && parsed.payload?.project === TOP_OF_MIND_PROJECT;
	return parsed?.kind === "work_state" && (parsed.deleted === true || parsed.payload?.project === TOP_OF_MIND_PROJECT);
}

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
}

export type StatusOutcome = StatusResult | HubRefusal;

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

interface HeadRow extends Record<string, string | number> {
	entity_rev: string;
	operation_sha256: string;
	deleted: number;
	seq: string;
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

/** The stand-in for a held-back op: its seq, and nothing a client can decode. Each holdback has its own value. */
function heldBack(row: { seq: string; server_ts: string }, value: string): ChangeOp {
	return { seq: String(row.seq), body: "", operation_sha256: "", server_ts: String(row.server_ts), held_back: value };
}

/** A type, not an interface: `sql.exec<T>` needs the implicit index signature. */
type PageRow = {
	rowid: number;
	seq: string;
	body: string;
	operation_sha256: string;
	server_ts: string;
};

/**
 * Hibernation-safe per-socket state. `auth_expires_at_ms` is the expiry of the
 * cached verdict that authorized the upgrade; a socket past it may no longer
 * receive committed content.
 */
interface SocketAttachment {
	device_id: string;
	auth_expires_at_ms: number;
}

function readSocketAttachment(socket: WebSocket): Record<string, unknown> | null {
	try {
		const attachment = socket.deserializeAttachment() as Record<string, unknown> | null;
		return typeof attachment === "object" && attachment !== null ? attachment : null;
	} catch {
		return null;
	}
}

function socketAuthDeadlineMs(socket: WebSocket): number | null {
	const expiresAt = readSocketAttachment(socket)?.auth_expires_at_ms;
	return typeof expiresAt === "number" && Number.isSafeInteger(expiresAt) ? expiresAt : null;
}

/** Parse the Worker-supplied deadline; anything malformed is refused, never guessed. */
function parseAuthDeadlineHeader(raw: string | null): number | null {
	if (raw === null || !/^[1-9][0-9]*$/.test(raw)) return null;
	const value = Number(raw);
	return Number.isSafeInteger(value) ? value : null;
}

export class SyncHub extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
		ctx.blockConcurrencyWhile(() => this.initializePristineState());
	}

	/**
	 * Idempotent schema + pristine-state bootstrap, shared by the constructor
	 * (cold start) and resetAllState() (post-wipe). Existing state is never
	 * overwritten: tables are IF NOT EXISTS, meta defaults are DO NOTHING, and
	 * the daily no-op alarm is scheduled only when none is pending.
	 */
	private async initializePristineState(): Promise<void> {
		const storage = this.ctx.storage;
		storage.sql.exec(
			`CREATE TABLE IF NOT EXISTS canonical_ops (
				seq                 TEXT PRIMARY KEY,
				entity_id           TEXT NOT NULL,
				kind                TEXT NOT NULL,
				origin_device_id    TEXT NOT NULL,
				origin_local_id     TEXT,
				entity_rev          TEXT NOT NULL,
				operation_sha256    TEXT NOT NULL,
				body                TEXT NOT NULL,
				deleted             INTEGER NOT NULL CHECK (deleted IN (0, 1)),
				server_ts           TEXT NOT NULL
			);
			CREATE UNIQUE INDEX IF NOT EXISTS canonical_ops_entity_rev
				ON canonical_ops(entity_id, entity_rev);
			-- Top-of-mind catch-up (only=top-of-mind) reads work_state rows in
			-- rowid order without scanning observations and prompts. Partial, so
			-- only work_state inserts write an index row.
			CREATE INDEX IF NOT EXISTS canonical_ops_work_state
				ON canonical_ops(kind) WHERE kind = 'work_state';
			CREATE TABLE IF NOT EXISTS entity_heads (
				entity_id           TEXT PRIMARY KEY,
				kind                TEXT NOT NULL,
				origin_device_id    TEXT NOT NULL,
				origin_local_id     TEXT,
				entity_rev          TEXT NOT NULL,
				operation_sha256    TEXT NOT NULL,
				deleted             INTEGER NOT NULL CHECK (deleted IN (0, 1)),
				seq                 TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS devices (
				device_id           TEXT PRIMARY KEY,
				name                TEXT,
				last_ack_seq        TEXT NOT NULL DEFAULT '0',
				last_seen           INTEGER
			);
			CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);`,
		);
		const defaults: Array<[string, string]> = [
			["epoch", newEpoch()],
			["head_seq", "0"],
			["projected_seq", "0"],
		];
		for (const [key, value] of defaults) {
			storage.sql.exec(
				"INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO NOTHING",
				key,
				value,
			);
		}
		const scheduled = await storage.getAlarm();
		if (scheduled === null) await storage.setAlarm(Date.now() + DAY_MS);
	}

	/**
	 * Wipe ALL durable state for this user and reinitialize a pristine hub —
	 * fresh random epoch, empty log/heads/devices, projection checkpoint "0".
	 * Reached only via the secret-gated internal route in ../index.ts
	 * (POST /internal/v1/sync/reset); no public route can invoke it. Like every
	 * other method here, it performs zero outbound I/O — in particular the
	 * kill switch lives in Workers KV owned by the stateless Worker and is
	 * deliberately untouched by a reset.
	 *
	 * Re-initialization is EAGER (inside the same blockConcurrencyWhile as the
	 * wipe) rather than lazy via the constructor path: the constructor only
	 * runs on a cold start, but this very in-memory instance keeps serving
	 * RPCs after the reset — deferring re-init would leave every subsequent
	 * call (headSeq(), pushOps, ...) reading missing tables until the object
	 * happened to be evicted. Eager re-init restores the exact constructor
	 * invariants before any other event can interleave.
	 */
	async resetAllState(): Promise<ResetResult> {
		await this.ctx.blockConcurrencyWhile(async () => {
			// Advisory sockets reference device rows this wipe deletes; close
			// them so clients re-handshake against the pristine hub. (Hints
			// only — HTTP remains authoritative, so this loses nothing.)
			for (const ws of this.ctx.getWebSockets()) {
				try { ws.close(1000, "sync-hub reset"); } catch {}
			}
			// deleteAll() clears SQL tables and KV state but never the alarm —
			// delete it explicitly so re-init schedules a fresh one.
			await this.ctx.storage.deleteAlarm();
			await this.ctx.storage.deleteAll();
			await this.initializePristineState();
		});
		return { protocol_version: 1, epoch: this.meta("epoch"), head_seq: this.headSeq() };
	}

	// ---------------------------------------------------------------------
	// Advisory WebSocket. Frames are hints only; HTTP remains authoritative.
	// ---------------------------------------------------------------------

	async fetch(request: Request): Promise<Response> {
		if (request.headers.get("Upgrade") !== "websocket") {
			return new Response("SyncHub expected Upgrade: websocket", { status: 426 });
		}
		const authExpiresAtMs = parseAuthDeadlineHeader(
			request.headers.get(SOCKET_AUTH_DEADLINE_HEADER),
		);
		if (authExpiresAtMs === null) {
			// No deadline means no way to stop feeding the socket after its token
			// lapses, so refuse the upgrade instead of accepting an unbounded one.
			return new Response(`missing ${SOCKET_AUTH_DEADLINE_HEADER} header`, { status: 400 });
		}
		const deviceId = (request.headers.get("X-Device-Id") ?? "").trim();
		if (deviceId.length === 0) return new Response("missing X-Device-Id header", { status: 400 });
		const deviceName = normalizeDeviceName(request.headers.get("X-Device-Name"));
		try {
			this.touchDevice(deviceId, deviceName);
		} catch (error) {
			if (isDeviceLimitError(error)) {
				return new Response(JSON.stringify({ error: DEVICE_LIMIT_ERROR }), {
					status: 409,
					headers: { "Content-Type": "application/json" },
				});
			}
			throw error;
		}
		const [client, server] = Object.values(new WebSocketPair());
		this.ctx.acceptWebSocket(server);
		const attachment: SocketAttachment = { device_id: deviceId, auth_expires_at_ms: authExpiresAtMs };
		server.serializeAttachment(attachment);
		// A hibernated socket cannot hold a timer, so the alarm is the only way to
		// close it while the log is quiet. Move the daily no-op earlier when this
		// socket lapses first.
		const scheduled = await this.ctx.storage.getAlarm();
		if (scheduled === null || authExpiresAtMs < scheduled) {
			await this.ctx.storage.setAlarm(authExpiresAtMs);
		}
		return new Response(null, { status: 101, webSocket: client });
	}

	webSocketMessage(_ws: WebSocket, _message: ArrayBuffer | string): void {}
	webSocketClose(_ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): void {}
	webSocketError(_ws: WebSocket, _error: unknown): void {}

	private fanOutCommitted(originDeviceId: string, headBefore: string): void {
		try {
			const sockets = this.ctx.getWebSockets();
			if (sockets.length === 0) return;
			const sql = this.ctx.storage.sql;
			const after = this.rowidAfterCursor(headBefore);
			const stats = sql.exec<{ n: number; body_len: number }>(
				`SELECT COUNT(*) AS n,
				        COALESCE(SUM(LENGTH(CAST(body AS BLOB))), 0) AS body_len
				 FROM canonical_ops
				 WHERE rowid > ?`,
				after,
			).one();
			if (stats.n === 0) return;
			const epoch = this.meta("epoch");
			const head = this.headSeq();
			let frame: string;
			if (stats.n > ADVANCE_MAX_OPS || stats.body_len > ADVANCE_MAX_FRAME_BYTES) {
				frame = JSON.stringify({ type: "advance", epoch, head_seq: head });
			} else {
				const rows = sql.exec<{
					seq: string;
					body: string;
					operation_sha256: string;
					server_ts: string;
				}>(
					`SELECT seq, body, operation_sha256, server_ts
					 FROM canonical_ops
					 WHERE rowid > ?
					 ORDER BY rowid`,
					after,
				).toArray();
				frame = JSON.stringify({ type: "op", epoch, ops: rows.map(toChange) });
				// Socket clients don't say what they understand, so a batch that
				// may carry a top-of-mind row goes out as `advance` only: the pull
				// holds the row back from a client without top-of-mind-lists.
				if (
					rows.some((row) => mayBeTopOfMindOpBody(row.body))
					|| encoder.encode(frame).length > ADVANCE_MAX_FRAME_BYTES
				) {
					frame = JSON.stringify({ type: "advance", epoch, head_seq: head });
				}
			}
			const now = Date.now();
			for (const ws of sockets) {
				let attachment: Record<string, unknown> | null = null;
				try {
					attachment = ws.deserializeAttachment() as Record<string, unknown> | null;
				} catch {}
				const deadline = attachment?.auth_expires_at_ms;
				if (typeof deadline !== "number" || !Number.isSafeInteger(deadline) || deadline <= now) {
					// Never feed committed content to a socket whose verdict has
					// lapsed (or which predates deadlines): close it so the client
					// re-handshakes and re-authenticates instead.
					try { ws.close(AUTH_EXPIRED_CLOSE_CODE, "auth expired"); } catch {}
					continue;
				}
				if (attachment?.device_id === originDeviceId) continue;
				try { ws.send(frame); } catch {}
			}
		} catch (error) {
			console.error("sync-hub fan-out failed (advisory; push unaffected):", error);
		}
	}

	// ---------------------------------------------------------------------
	// Canonical append path and client cursor reads.
	// ---------------------------------------------------------------------

	async pushOps(deviceId: string, ops: PushOp[], deviceName: string | null = null): Promise<PushOutcome> {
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

		const sql = this.ctx.storage.sql;
		const now = Date.now();
		const nowDecimal = String(now);
		const headBefore = this.headSeq();
		const acked: AckedOp[] = [];
		try {
			this.ctx.storage.transactionSync(() => {
				this.touchDevice(deviceId, normalizeDeviceName(deviceName), now);
				for (const row of rows) {
					const body = row.body;
					const head = sql.exec<HeadRow>(
						`SELECT entity_rev, operation_sha256, deleted, CAST(seq AS TEXT) AS seq
						 FROM entity_heads WHERE entity_id = ?`,
						body.id,
					).toArray()[0];
					if (head) {
						const order = compareCanonicalDecimals(body.entity_rev, head.entity_rev);
						if (order < 0) throw invalid(`stale_revision:${body.id}:${body.entity_rev}<${head.entity_rev}`);
						if (order === 0) {
							if (row.operationSha256 !== head.operation_sha256) {
								throw invalid(`revision_hash_conflict:${body.id}:${body.entity_rev}`);
							}
							acked.push({
								id: body.id,
								kind: body.kind,
								origin_local_id: body.origin_local_id,
								entity_rev: body.entity_rev,
								operation_sha256: head.operation_sha256,
								seq: String(head.seq),
							});
							continue;
						}
					}

					const seq = incrementCanonicalDecimal(this.headSeq());
					sql.exec(
						`INSERT INTO canonical_ops
						 (seq, entity_id, kind, origin_device_id, origin_local_id, entity_rev,
						  operation_sha256, body, deleted, server_ts)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
						seq,
						body.id,
						body.kind,
						body.origin_device_id,
						body.origin_local_id,
						body.entity_rev,
						row.operationSha256,
						row.serialized,
						body.deleted ? 1 : 0,
						nowDecimal,
					);
					sql.exec(
						`INSERT INTO entity_heads
						 (entity_id, kind, origin_device_id, origin_local_id, entity_rev,
						  operation_sha256, deleted, seq)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
						 ON CONFLICT(entity_id) DO UPDATE SET
						  kind=excluded.kind, origin_device_id=excluded.origin_device_id,
						  origin_local_id=excluded.origin_local_id, entity_rev=excluded.entity_rev,
						  operation_sha256=excluded.operation_sha256, deleted=excluded.deleted,
						  seq=excluded.seq`,
						body.id,
						body.kind,
						body.origin_device_id,
						body.origin_local_id,
						body.entity_rev,
						row.operationSha256,
						body.deleted ? 1 : 0,
						seq,
					);
					this.setMeta("head_seq", seq);
					acked.push({
						id: body.id,
						kind: body.kind,
						origin_local_id: body.origin_local_id,
						entity_rev: body.entity_rev,
						operation_sha256: row.operationSha256,
						seq,
					});
				}
			});
		} catch (error) {
			if (error instanceof Error && error.message.startsWith(INVALID_OPS_PREFIX)) {
				return { refused: true, error: error.message };
			}
			if (isDeviceLimitError(error)) return { refused: true, error: DEVICE_LIMIT_ERROR };
			throw error;
		}

		this.fanOutCommitted(deviceId, headBefore);
		return { acked, head_seq: this.headSeq() };
	}

	getChanges(
		deviceId: string,
		sinceSeq: string,
		limit = MAX_PAGE,
		deviceName: string | null = null,
		now = Date.now(),
		topOfMind: TopOfMindPull = "include",
	): ChangesOutcome {
		if (typeof deviceId !== "string" || deviceId.length === 0) throw invalid("deviceId must be non-empty");
		const since = assertCanonicalDecimal(sinceSeq);
		const lim = Number.isFinite(limit) ? Math.min(MAX_PAGE, Math.max(1, Math.floor(limit))) : MAX_PAGE;
		const head = this.headSeq();
		// The catch-up reads below the device's cursor and never acknowledges anything.
		const catchUp = topOfMind === "only" || topOfMind === "only-observations";
		const acknowledged = catchUp ? "0" : decimalMin(since, head);
		const sql = this.ctx.storage.sql;
		try {
			this.ctx.storage.transactionSync(() => {
				this.recordPull(deviceId, normalizeDeviceName(deviceName), acknowledged, now);
			});
		} catch (error) {
			if (isDeviceLimitError(error)) return { refused: true, error: DEVICE_LIMIT_ERROR };
			throw error;
		}
		const after = this.rowidAfterCursor(since);
		if (catchUp) {
			const found = this.selectTopOfMindRows(after, lim + 1, topOfMind === "only" ? "work_state" : "observation");
			const more = found.length > lim;
			return {
				protocol_version: 2,
				epoch: this.meta("epoch"),
				ops: (more ? found.slice(0, lim) : found).map(toChange),
				head_seq: head,
				more,
			};
		}
		const rows = sql.exec<PageRow>(
			`SELECT rowid, seq, body, operation_sha256, server_ts
			 FROM canonical_ops
			 WHERE rowid > ?
			 ORDER BY rowid LIMIT ?`,
			after,
			lim,
		).toArray();
		// Same seqs, head and `more` either way, so the cursor moves as usual.
		const held = topOfMind === "hold" || topOfMind === "hold-observations"
			? this.topOfMindSeqs(rows, topOfMind === "hold" ? ["work_state", "observation"] : ["observation"])
			: new Map<string, string>();
		const ops = rows.map((row) => {
			const value = held.get(String(row.seq));
			return value === undefined ? toChange(row) : heldBack(row, value);
		});
		const lastRowid = rows.length > 0 ? Number(rows[rows.length - 1].rowid) : after;
		const more = sql.exec<{ n: number }>(
			`SELECT EXISTS(SELECT 1 FROM canonical_ops WHERE rowid > ?) AS n`,
			lastRowid,
		).one().n === 1;
		return {
			protocol_version: 2,
			epoch: this.meta("epoch"),
			ops,
			head_seq: head,
			more,
		};
	}

	/**
	 * A one-time catch-up page: top-of-mind rows of one kind after `after`, in
	 * seq order. A row of that kind under the top-of-mind project, or a
	 * tombstone of an entity that was one. For work_state the outer read walks
	 * the partial canonical_ops_work_state index (kind, rowid); `+p.kind` keeps
	 * the tombstone check on the entity_id index.
	 */
	private selectTopOfMindRows(after: number, limit: number, kind: "work_state" | "observation"): PageRow[] {
		// The kind is written into the SQL, not bound: SQLite uses a partial index
		// (WHERE kind = 'work_state') only when the query names the same literal.
		const kindSql = kind === "work_state" ? "'work_state'" : "'observation'";
		return this.ctx.storage.sql.exec<PageRow>(
			`SELECT o.rowid AS rowid, o.seq AS seq, o.body AS body,
			        o.operation_sha256 AS operation_sha256, o.server_ts AS server_ts
			 FROM canonical_ops AS o
			 WHERE o.rowid > ?
			   AND o.kind = ${kindSql}
			   AND (
			     (o.deleted = 0 AND json_extract(o.body, '$.payload.project') = ?)
			     OR (o.deleted = 1 AND EXISTS (
			       SELECT 1 FROM canonical_ops AS p
			       WHERE p.entity_id = o.entity_id AND p.deleted = 0
			         AND +p.kind = ${kindSql} AND json_extract(p.body, '$.payload.project') = ?
			     ))
			   )
			 ORDER BY o.rowid LIMIT ?`,
			after,
			TOP_OF_MIND_PROJECT,
			TOP_OF_MIND_PROJECT,
			limit,
		).toArray();
	}

	/**
	 * The page rows the holdback replaces, by seq, each with its stand-in value:
	 * rows of a held kind under the top-of-mind project, and tombstones of
	 * entities that were. The tombstone lookup runs only for a page that has
	 * tombstones of a held kind.
	 */
	private topOfMindSeqs(rows: PageRow[], heldKinds: readonly string[]): Map<string, string> {
		const flagged = rows.map((row) => ({ row, body: parseOpBody(row.body) }));
		const tombstones = [...new Set(flagged
			.filter(({ body }) => heldKinds.includes(String(body?.kind)) && body?.deleted === true && typeof body.id === "string")
			.map(({ body }) => body!.id as string))];
		const topOfMindEntities = new Set<string>();
		if (tombstones.length > 0) {
			// One bound array, not one parameter per id (SQLite in a Durable
			// Object takes at most 100 bound parameters). `+kind` keeps the
			// lookup on the entity_id index.
			const found = this.ctx.storage.sql.exec<{ entity_id: string }>(
				`SELECT DISTINCT entity_id FROM canonical_ops
				 WHERE entity_id IN (SELECT value FROM json_each(?)) AND deleted = 0
				   AND +kind IN (SELECT value FROM json_each(?)) AND json_extract(body, '$.payload.project') = ?`,
				JSON.stringify(tombstones),
				JSON.stringify(heldKinds),
				TOP_OF_MIND_PROJECT,
			).toArray();
			for (const { entity_id } of found) topOfMindEntities.add(String(entity_id));
		}
		const seqs = new Map<string, string>();
		for (const { row, body } of flagged) {
			const kind = String(body?.kind);
			if (!heldKinds.includes(kind)) continue;
			const topOfMind = body!.deleted === true
				? typeof body!.id === "string" && topOfMindEntities.has(body!.id)
				: body!.payload?.project === TOP_OF_MIND_PROJECT;
			if (topOfMind) seqs.set(String(row.seq), kind === "observation" ? TOP_OF_MIND_OBSERVATIONS_HELD_BACK : TOP_OF_MIND_HELD_BACK);
		}
		return seqs;
	}

	getStatus(deviceId: string | null = null, deviceName: string | null = null): StatusOutcome {
		// Status is an authenticated read/probe, not device admission. A known
		// device may refresh its display metadata, but an arbitrary X-Device-Id
		// must not consume one of the account's 64 durable device slots.
		if (deviceId !== null) this.touchExistingDevice(deviceId, normalizeDeviceName(deviceName));
		const sql = this.ctx.storage.sql;
		return {
			protocol_version: 2,
			epoch: this.meta("epoch"),
			head_seq: this.headSeq(),
			projected_seq: this.projectedSeq(),
			// Append-only log, seq increments from 0 with no gaps or deletes.
			// head_seq is the row count; COUNT(*) would scan every op.
			op_count: Number(this.headSeq()),
			device_count: sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM devices").one().n,
		};
	}

	getMetadata(userId: string): HubMetadata {
		if (typeof userId !== "string" || userId.length === 0) throw invalid("user_id must be non-empty");
		const head = this.headSeq();
		const projected = this.projectedSeq();
		const connected = new Set<string>();
		const now = Date.now();
		for (const socket of this.ctx.getWebSockets()) {
			const attachment = readSocketAttachment(socket);
			const deadline = attachment?.auth_expires_at_ms;
			if (typeof attachment?.device_id !== "string") continue;
			// A socket past its verdict is no longer a live reader.
			if (typeof deadline !== "number" || deadline <= now) continue;
			connected.add(attachment.device_id);
		}
		const devices = this.ctx.storage.sql.exec<{
			device_id: string;
			name: string | null;
			last_ack_seq: string;
			last_seen: number | null;
		}>(
			`SELECT device_id, name, last_ack_seq, last_seen
			 FROM devices
			 ORDER BY last_seen IS NULL, last_seen DESC, device_id
			 LIMIT ${MAX_DEVICES_PER_USER}`,
		).toArray().map((row) => {
			const lastSeen = row.last_seen === null ? null : String(row.last_seen);
			return {
				device_id: row.device_id,
				name: row.name,
				last_seen_at: row.last_seen === null ? null : new Date(row.last_seen).toISOString(),
				last_seen_epoch_ms: lastSeen,
				last_ack_seq: row.last_ack_seq,
				cursor_lag_ops: decimalLag(head, row.last_ack_seq),
				connection_state: connected.has(row.device_id) ? "connected" as const : "disconnected" as const,
			};
		});
		return {
			protocol_version: 1,
			user_id: userId,
			epoch: this.meta("epoch"),
			head_seq: head,
			projected_seq: projected,
			projection_lag_ops: decimalLag(head, projected),
			sync_health: head === projected ? "healthy" : "projector_lagging",
			devices,
		};
	}

	renameDevice(deviceId: string, name: string): boolean {
		const normalizedId = deviceId.trim();
		const normalizedName = normalizeDeviceName(name);
		if (normalizedId.length === 0 || normalizedId.length > 128) throw invalid("device_id must be 1-128 characters");
		if (normalizedName === null) throw invalid("name must be 1-80 characters");
		return this.ctx.storage.sql.exec(
			"UPDATE devices SET name = ? WHERE device_id = ?",
			normalizedName,
			normalizedId,
		).rowsWritten > 0;
	}

	// ---------------------------------------------------------------------
	// Authoritative projection checkpoint and short per-user lease.
	// ---------------------------------------------------------------------

	acquireProjectionLease(targetSeq: string, now = Date.now()): ProjectionLease {
		const target = assertCanonicalDecimal(targetSeq);
		const head = this.headSeq();
		if (compareCanonicalDecimals(target, head) > 0) throw projectionError("target_seq exceeds head_seq");
		const projected = this.projectedSeq();
		const existingToken = this.metaOptional("projection_lease_token");
		const nowValue = this.leaseNow(now);
		const existingExpiry = this.metaOptional("projection_lease_expires_at");
		if (existingToken && existingExpiry && compareCanonicalDecimals(existingExpiry, nowValue) > 0) {
			return {
				acquired: false,
				epoch: this.meta("epoch"),
				head_seq: head,
				projected_seq: projected,
				target_seq: target,
				retry_after_ms: Number(BigInt(existingExpiry) - BigInt(nowValue)),
			};
		}
		const token = crypto.randomUUID();
		this.ctx.storage.transactionSync(() => {
			this.setMeta("projection_lease_token", token);
			this.setMeta("projection_lease_expires_at", this.leaseExpiry(nowValue));
		});
		return {
			acquired: true,
			lease_token: token,
			epoch: this.meta("epoch"),
			head_seq: head,
			projected_seq: projected,
			target_seq: target,
		};
	}

	getProjectionPage(
		leaseToken: string,
		targetSeq: string,
		userId: string,
		maxOps = PROJECTION_PAGE_MAX_OPS,
		maxBytes = PROJECTION_PAGE_MAX_BYTES,
		now = Date.now(),
	): ProjectionPage {
		this.assertLease(leaseToken, now);
		if (typeof userId !== "string" || userId.length === 0) throw projectionError("user_id must be non-empty");
		const target = assertCanonicalDecimal(targetSeq);
		const projected = this.projectedSeq();
		const epoch = this.meta("epoch");
		if (compareCanonicalDecimals(target, this.headSeq()) > 0) throw projectionError("target_seq exceeds head_seq");
		const limit = Math.min(PROJECTION_PAGE_MAX_OPS, Math.max(1, Math.floor(maxOps)));
		const byteLimit = Math.min(PROJECTION_PAGE_MAX_BYTES, Math.max(1, Math.floor(maxBytes)));
		const after = this.rowidAfterCursor(projected);
		const through = this.rowidThrough(target);
		const rows = through === null || through <= after
			? []
			: this.ctx.storage.sql.exec<{
				seq: string;
				body: string;
				operation_sha256: string;
				server_ts: string;
			}>(
				`SELECT seq, body, operation_sha256, server_ts
				 FROM canonical_ops
				 WHERE rowid > ? AND rowid <= ?
				 ORDER BY rowid LIMIT ?`,
				after,
				through,
				limit,
			).toArray();
		const ops: ChangeOp[] = [];
		const pageBytes = new ProjectionPageByteCounter({
			userId,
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
		this.renewProjectionLease(leaseToken, now);
		return {
			protocol_version: 1,
			epoch,
			from_seq_exclusive: projected,
			through_seq: ops.length > 0 ? ops[ops.length - 1].seq : projected,
			target_seq: target,
			ops,
		};
	}

	heartbeatProjectionLease(leaseToken: string, now = Date.now()): ProjectionState {
		this.assertLease(leaseToken, now);
		this.renewProjectionLease(leaseToken, now);
		return this.getProjectionState();
	}

	advanceProjectionCheckpoint(
		leaseToken: string,
		epoch: string,
		fromSeqExclusive: string,
		throughSeq: string,
		now = Date.now(),
	): ProjectionState {
		this.ctx.storage.transactionSync(() => {
			// Token check and checkpoint compare-and-set are fenced in the same
			// synchronous transaction. A timed-out predecessor can never replay
			// after a successor has acquired a fresh token.
			this.assertLease(leaseToken, now);
			if (epoch !== this.meta("epoch")) throw projectionError("epoch mismatch");
			const expected = assertCanonicalDecimal(fromSeqExclusive);
			const through = assertCanonicalDecimal(throughSeq);
			const current = this.projectedSeq();
			if (current !== expected) throw projectionError("checkpoint compare-and-set mismatch");
			if (compareCanonicalDecimals(through, current) < 0 || compareCanonicalDecimals(through, this.headSeq()) > 0) {
				throw projectionError("invalid projected through_seq");
			}
			// No lease extension here: the next getProjectionPage renews when
			// needed, and a drain that ends releases the lease right after.
			this.setMeta("projected_seq", through);
		});
		return this.getProjectionState();
	}

	/**
	 * Expire the lease in place instead of deleting its two meta rows. A delete
	 * and the next acquire's re-insert each cost billed index writes, but two
	 * updates do not. The released token still fails assertLease, as expired.
	 */
	releaseProjectionLease(leaseToken: string): void {
		if (this.metaOptional("projection_lease_token") !== leaseToken) return;
		this.setMeta("projection_lease_expires_at", "0");
	}

	getProjectionState(): ProjectionState {
		return {
			protocol_version: 1,
			epoch: this.meta("epoch"),
			head_seq: this.headSeq(),
			projected_seq: this.projectedSeq(),
		};
	}

	/** Returns the lease expiry, which renewProjectionLease uses to skip a fresh lease. */
	private assertLease(token: string, now: number): string {
		if (typeof token !== "string" || token.length === 0 || this.metaOptional("projection_lease_token") !== token) {
			throw projectionError("projection lease is not held");
		}
		const expires = this.metaOptional("projection_lease_expires_at");
		if (!expires || compareCanonicalDecimals(expires, this.leaseNow(now)) <= 0) {
			throw projectionError("projection lease expired");
		}
		return expires;
	}

	private renewProjectionLease(token: string, now: number): void {
		this.ctx.storage.transactionSync(() => {
			const expires = this.assertLease(token, now);
			if (Number(expires) - now >= PROJECTION_LEASE_MIN_REMAINING_MS) return;
			this.setMeta("projection_lease_expires_at", this.leaseExpiry(this.leaseNow(now)));
		});
	}

	private leaseNow(now: number): string {
		if (!Number.isSafeInteger(now) || now < 0) throw projectionError("lease clock must be a safe millisecond integer");
		return String(now);
	}

	private leaseExpiry(now: string): string {
		return (BigInt(assertCanonicalDecimal(now)) + BigInt(PROJECTION_LEASE_MS)).toString(10);
	}

	// ---------------------------------------------------------------------
	// Launch safety: physical log compaction is intentionally disabled.
	// ---------------------------------------------------------------------

	async alarm(): Promise<void> {
		// A cursor-0 device has no snapshot/reset bootstrap yet, so every
		// canonical operation remains replayable. Keep the alarm surface for
		// deployed-object compatibility, but deliberately delete zero rows.
		//
		// The same alarm closes sockets whose auth verdict lapsed while the log
		// was quiet: a hibernated DO cannot hold a timer, so the alarm is re-armed
		// to the earliest pending deadline (or the daily no-op, whichever is
		// sooner).
		const now = Date.now();
		let next = now + DAY_MS;
		for (const ws of this.ctx.getWebSockets()) {
			const deadline = socketAuthDeadlineMs(ws);
			if (deadline === null) {
				// A socket that predates deadlines cannot be bounded; drop it.
				try { ws.close(AUTH_EXPIRED_CLOSE_CODE, "auth expired"); } catch {}
				continue;
			}
			if (deadline <= now) {
				try { ws.close(AUTH_EXPIRED_CLOSE_CODE, "auth expired"); } catch {}
			} else if (deadline < next) {
				next = deadline;
			}
		}
		await this.ctx.storage.setAlarm(next);
	}

	private headSeq(): string { return this.meta("head_seq"); }
	private projectedSeq(): string { return this.meta("projected_seq"); }

	/**
	 * Ops are appended in seq order (incrementCanonicalDecimal(head) on the
	 * only INSERT path; replays do not insert; rows are never deleted except
	 * by reset/deleteAll). SQLite rowid is therefore monotonic with seq, and
	 * `WHERE rowid > ? ORDER BY rowid` uses the existing clustered key — no
	 * new column, index, or backfill.
	 *
	 * `SELECT rowid WHERE seq = ?` uses the existing TEXT PK. A missing
	 * cursor (since=0, or a jumped head with no matching row) falls back to
	 * an O(log N) rowid walk, never a full-table scan or bulk write.
	 */
	private rowidOfSeq(seq: string): number | null {
		const row = this.ctx.storage.sql.exec<{ rowid: number }>(
			"SELECT rowid FROM canonical_ops WHERE seq = ?",
			seq,
		).toArray()[0];
		return row === undefined ? null : Number(row.rowid);
	}

	/** Exclusive lower bound: rows with `rowid >` this are strictly after cursor. */
	private rowidAfterCursor(cursor: string): number {
		if (cursor === "0") return 0;
		const exact = this.rowidOfSeq(cursor);
		if (exact !== null) return exact;
		const firstAfter = this.firstRowidWithSeqAfter(cursor);
		if (firstAfter !== null) return firstAfter - 1;
		const last = this.ctx.storage.sql.exec<{ rowid: number }>(
			"SELECT rowid FROM canonical_ops ORDER BY rowid DESC LIMIT 1",
		).toArray()[0];
		return last === undefined ? 0 : Number(last.rowid);
	}

	/** Inclusive upper bound: last row whose seq is <= target. */
	private rowidThrough(target: string): number | null {
		const exact = this.rowidOfSeq(target);
		if (exact !== null) return exact;
		const firstAfter = this.firstRowidWithSeqAfter(target);
		if (firstAfter === null) {
			const last = this.ctx.storage.sql.exec<{ rowid: number }>(
				"SELECT rowid FROM canonical_ops ORDER BY rowid DESC LIMIT 1",
			).toArray()[0];
			return last === undefined ? null : Number(last.rowid);
		}
		const prev = this.ctx.storage.sql.exec<{ rowid: number }>(
			"SELECT rowid FROM canonical_ops WHERE rowid < ? ORDER BY rowid DESC LIMIT 1",
			firstAfter,
		).toArray()[0];
		return prev === undefined ? null : Number(prev.rowid);
	}

	private firstRowidWithSeqAfter(cursor: string): number | null {
		const first = this.ctx.storage.sql.exec<{ rowid: number }>(
			"SELECT rowid FROM canonical_ops ORDER BY rowid LIMIT 1",
		).toArray()[0];
		if (first === undefined) return null;
		const last = this.ctx.storage.sql.exec<{ rowid: number }>(
			"SELECT rowid FROM canonical_ops ORDER BY rowid DESC LIMIT 1",
		).one();
		let lo = Number(first.rowid);
		let hi = Number(last.rowid);
		let found: number | null = null;
		while (lo <= hi) {
			const mid = lo + Math.floor((hi - lo) / 2);
			const row = this.ctx.storage.sql.exec<{ rowid: number; seq: string }>(
				"SELECT rowid, seq FROM canonical_ops WHERE rowid >= ? ORDER BY rowid LIMIT 1",
				mid,
			).toArray()[0];
			if (row === undefined) {
				hi = mid - 1;
				continue;
			}
			const rowid = Number(row.rowid);
			if (compareCanonicalDecimals(String(row.seq), cursor) > 0) {
				found = rowid;
				hi = rowid - 1;
			} else {
				lo = rowid + 1;
			}
		}
		return found;
	}

	private touchDevice(deviceId: string, name: string | null, now = Date.now()): void {
		const normalizedId = this.normalizeDeviceId(deviceId);
		if (this.deviceTouchIsRedundant(normalizedId, name, now)) return;
		const result = this.ctx.storage.sql.exec(
			`INSERT INTO devices (device_id, name, last_seen)
			 SELECT ?, ?, ?
			 WHERE EXISTS (SELECT 1 FROM devices WHERE device_id = ?)
			    OR (SELECT COUNT(*) FROM devices) < ?
			 ON CONFLICT(device_id) DO UPDATE SET
			 name=COALESCE(devices.name, excluded.name),
			 last_seen=excluded.last_seen`,
			normalizedId,
			name,
			now,
			normalizedId,
			MAX_DEVICES_PER_USER,
		);
		if (result.rowsWritten === 0) throw deviceLimitError();
	}

	/**
	 * Pull bookkeeping: register a new device, or update a known one only when
	 * its name is still unset, its ack cursor advances, or last_seen is older
	 * than LAST_SEEN_REFRESH_MS. An idle poll therefore writes no rows.
	 */
	private recordPull(deviceId: string, name: string | null, acknowledged: string, now: number): void {
		const normalizedId = this.normalizeDeviceId(deviceId);
		const sql = this.ctx.storage.sql;
		let row = sql.exec<{ name: string | null; last_ack_seq: string; last_seen: number | null }>(
			"SELECT name, last_ack_seq, last_seen FROM devices WHERE device_id = ?",
			normalizedId,
		).toArray()[0];
		if (!row) {
			// touchDevice enforces the device limit. The new row starts at the column defaults.
			this.touchDevice(normalizedId, name, now);
			row = { name, last_ack_seq: "0", last_seen: now };
		}
		const nextName = row.name ?? name;
		const nextAck = compareCanonicalDecimals(acknowledged, row.last_ack_seq) > 0 ? acknowledged : row.last_ack_seq;
		if (nextName === row.name && nextAck === row.last_ack_seq && !lastSeenStale(row.last_seen, now)) return;
		sql.exec(
			"UPDATE devices SET name = ?, last_ack_seq = ?, last_seen = ? WHERE device_id = ?",
			nextName,
			nextAck,
			now,
			normalizedId,
		);
	}

	/**
	 * True when a touch would change nothing worth a billed write: the device
	 * exists, its name needs no fill, and last_seen is still fresh.
	 */
	private deviceTouchIsRedundant(normalizedId: string, name: string | null, now: number): boolean {
		const row = this.ctx.storage.sql.exec<{ name: string | null; last_seen: number | null }>(
			"SELECT name, last_seen FROM devices WHERE device_id = ?",
			normalizedId,
		).toArray()[0];
		if (!row) return false;
		const needsNameFill = row.name === null && name !== null;
		return !needsNameFill && !lastSeenStale(row.last_seen, now);
	}

	private touchExistingDevice(deviceId: string, name: string | null, now = Date.now()): void {
		const normalizedId = this.normalizeDeviceId(deviceId);
		if (this.deviceTouchIsRedundant(normalizedId, name, now)) return;
		this.ctx.storage.sql.exec(
			`UPDATE devices
			 SET name = COALESCE(name, ?), last_seen = ?
			 WHERE device_id = ?`,
			name,
			now,
			normalizedId,
		);
	}

	private normalizeDeviceId(deviceId: string): string {
		const normalizedId = deviceId.trim();
		if (normalizedId.length === 0 || normalizedId.length > 128) {
			throw invalid("deviceId must be 1-128 characters");
		}
		return normalizedId;
	}

	private meta(key: string): string {
		const row = this.ctx.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", key).toArray()[0];
		if (!row) throw new Error(`sync-hub invariant: missing meta ${key}`);
		return row.v;
	}

	private metaOptional(key: string): string | null {
		return this.ctx.storage.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", key).toArray()[0]?.v ?? null;
	}

	private setMeta(key: string, value: string): void {
		this.ctx.storage.sql.exec(
			"INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
			key,
			value,
		);
	}
}

function lastSeenStale(lastSeen: number | null, now: number): boolean {
	return lastSeen === null || now - lastSeen >= LAST_SEEN_REFRESH_MS;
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
