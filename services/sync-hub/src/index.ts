/**
 * Sync Hub front Worker — stateless HTTP edge in front of the per-user
 * SyncHub Durable Object (Phase 1 of the two-lane sync plan).
 *
 * Responsibilities (and ONLY these — everything durable lives in the DO):
 *   - Parse the same headers the existing CloudSync client already sends
 *     (src/services/sync/CloudSync.ts:448-466): `Authorization: Bearer`,
 *     `X-User-Id`, `X-Device-Id`.
 *   - Token verification. This happens HERE, never in the DO (anti-pattern
 *     #3: no outbound I/O of any kind from the DO). Verdicts are checked
 *     against the cmem.ai verify endpoint (TOKEN_VERIFY_URL) and positive
 *     verdicts are cached in isolate memory plus Workers KV (AUTH_CACHE).
 *     Default TTL is 15 minutes (min 60s / max 60m).
 *   - Route to `env.SYNC_HUB.getByName(userId)` and call RPC methods on the
 *     stub — non-WS data never flows through stub.fetch().
 *
 * Routes:
 *   POST /v1/sync/ops      — push a batch of ops
 *   GET  /v1/sync/changes  — cursor read (?since=<seq>&limit=<n≤500>[&only=top-of-mind])
 *   GET  /v1/sync/status   — hub status for this user
 *   GET  /v1/sync/ws       — advisory WebSocket upgrade (Phase 4): the ONE
 *                            path forwarded via stub.fetch(request). Same
 *                            authentication (canonical-userId binding) as
 *                            every other route; the socket itself carries
 *                            nothing durable — it is a downstream hint lane.
 *   POST /internal/v1/sync/metadata    — payload-free Hub state for Pro.
 *   POST /internal/v1/sync/device-name — rename an existing Hub device.
 *   POST /internal/v1/sync/reset       — wipe one user's Hub to pristine
 *                                        state (pre-launch hygiene; DEPLOY.md
 *                                        §1.6). Secret-gated like the other
 *                                        internal routes; kill-switch KV is
 *                                        deliberately untouched.
 */

import { CONTENT_KIND_NAMES } from "./canonical-content";
import { CONTROL_PLANE_PROBE_CRON, runControlPlaneProbe } from "./control-plane-probe";
import type { PushOp } from "./do/SyncHub";
import {
	DEVICE_LIMIT_ERROR,
	INVALID_OPS_PREFIX,
	PROJECTION_LEASE_MIN_REMAINING_MS,
	PROJECTION_LEASE_MS,
	PROJECTION_ERROR_PREFIX,
	SOCKET_AUTH_DEADLINE_HEADER,
	SyncHub,
	TOP_OF_MIND_ONLY,
	TOP_OF_MIND_OBSERVATIONS_ONLY,
	HUB_CAPABILITIES,
	topOfMindPullFor,
	type TopOfMindPull,
} from "./do/SyncHub";
import { readKillSwitch, SYNC_MODE_HEADER, SYNC_MODE_POLL } from "./kill-switch";
import {
	PROJECTION_FETCH_TIMEOUT_MS,
	PROJECTION_PAGE_MAX_BYTES,
	PROJECTION_PAGE_MAX_OPS,
	PROJECTION_PROTOCOL_VERSION,
	serializeProjectionRequest,
} from "./projection-protocol";
import { readBoundedTextBody } from "./request-body";
import { runWatchdog } from "./watchdog";

// The DO class must be exported from the Worker entrypoint.
export { SyncHub };

/** Cloudflare KV's minimum expirationTtl. */
export const AUTH_CACHE_TTL_MIN_SECONDS = 60;
/** Upper clamp — revocation / rotation can linger this long on a warm cache. */
export const AUTH_CACHE_TTL_MAX_SECONDS = 3_600;
/** Default positive-verdict TTL. Cuts KV rewrites vs the old 60s bound. */
export const AUTH_CACHE_TTL_DEFAULT_SECONDS = 900;

const MIN_CACHE_TTL_SECONDS = AUTH_CACHE_TTL_MIN_SECONDS;
const MAX_CACHE_TTL_SECONDS = AUTH_CACHE_TTL_MAX_SECONDS;
const DEFAULT_CACHE_TTL_SECONDS = AUTH_CACHE_TTL_DEFAULT_SECONDS;

/**
 * Batch caps for POST /v1/sync/ops, sized against live Cloudflare docs
 * (fetched 2026-07-18):
 *
 *   - workers/runtime-apis/rpc: "The maximum serialized RPC limit is 32 MiB."
 *     (33,554,432 bytes, applies to serialized RPC calls — the DO stub call
 *     carrying the ops array included.)
 *   - durable-objects/platform/limits: "Maximum string, BLOB or table row
 *     size" is "2 MB", and the page pins the platform to decimal units
 *     ("1 GB = 1,000,000,000 bytes ... not a gibibyte"), so 2 MB means
 *     2,000,000 bytes. The per-op body backstop lives in the DO
 *     (MAX_BODY_BYTES = 1,990,000 there, reserving headroom for the row's
 *     sibling columns).
 *
 * Together: a request that passes these Worker-side caps can never explode
 * later at the RPC boundary (8 MB is >4x under 32 MiB, covering any
 * serialization overhead), and a per-op body that passes DO validation can
 * never hit the SQLite row limit. Oversize requests get a deliberate 413 —
 * never a generic 500 that clients would retry forever.
 */
const MAX_OPS_PER_PUSH = 500; // mirrors the getChanges page cap
const MAX_PUSH_BODY_BYTES = 8_000_000;
const CANONICAL_DECIMAL = /^(?:0|[1-9][0-9]*)$/;
// Scheduled repair is deliberately incremental. One page is at most 100 ops or
// 4 MB, so a deeply lagging user cannot monopolize a cron request or keep the
// per-user projection lease busy while every other user waits.
const REPAIR_DRAIN_MAX_PAGES = 1;

/**
 * Poll/kill-switch request-path budget. A page is ≤100 ops, so 8 pages covers
 * one max push (500) plus the 40–200 seq lags seen when #4140 skipped drain
 * entirely. One bounded inline pass per push; remaining catch-up is client
 * retry or /internal/v1/projection/drain, never a 200 with
 * head_seq > projected_seq.
 */
export const POLL_PUSH_DRAIN_MAX_PAGES = 8;

/**
 * Pro declares a 60-second maximum duration. Abort the complete response-body
 * read at 45 seconds while the Hub holds a 90-second fencing lease:
 * Hub abort (45s) < Pro platform ceiling (60s) < Hub lease (90s).
 * getProjectionPage can hand out a page with only
 * PROJECTION_LEASE_MIN_REMAINING_MS (85s) left, so the abort must also fit inside that.
 */
if (PROJECTION_FETCH_TIMEOUT_MS >= PROJECTION_LEASE_MIN_REMAINING_MS) {
	throw new Error("projection fetch timeout must be strictly shorter than the Hub lease left on a page");
}

const encoder = new TextEncoder();

function json(status: number, data: unknown): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function errorResponse(status: number, error: string): Response {
	return json(status, { error });
}

const INVALID_TOKEN_MESSAGE =
	"This sync token is no longer valid. Reconnect at https://cmem.ai (Connect) to resume cloud sync.";
const SUBSCRIPTION_INACTIVE_MESSAGE =
	"Your CMEM Pro subscription is not active. Renew at https://cmem.ai/account to resume cloud sync.";

/**
 * Map a Pro verify rejection to the same client contract `services/sync-api`
 * emits. The plugin stops retrying on any 401/403 and shows `message`; `code`
 * tells a lapsed plan (renew) apart from a revoked/rotated token (reconnect).
 *
 * The 402 case is the reason this exists on the Hub too: the verifier answers
 * 402 Payment Required for a lapsed, cancelled or unpaid plan, and treating it
 * as a retryable outage would both hide the entitlement decision from the user
 * and leave a stale positive verdict in KV for the rest of the TTL window.
 */
async function authRejection(verifyRes: Response): Promise<Response> {
	let code: unknown = null;
	let status: unknown = null;
	try {
		const data = (await verifyRes.json()) as Record<string, unknown> | null;
		if (data && typeof data === "object") {
			code = data.code;
			status = data.status;
			if (code === undefined && data.error === "Subscription not active") code = "subscription_inactive";
		}
	} catch {
		// Non-JSON body: fall through to invalid_token.
	}
	if (code === "subscription_inactive") {
		return json(403, {
			code: "subscription_inactive",
			error: "subscription inactive",
			status: typeof status === "string" ? status : null,
			message: SUBSCRIPTION_INACTIVE_MESSAGE,
		});
	}
	return json(401, { code: "invalid_token", error: "invalid token", message: INVALID_TOKEN_MESSAGE });
}

const STORE_RETRY_AFTER_SECONDS = "5";

/**
 * When FORWARD_ORIGIN is a non-empty origin, every fetch — including
 * WebSocket upgrades — is proxied there unchanged. The Worker then touches
 * zero Durable Objects and zero KV. Empty / unset keeps the DO path.
 *
 * The target must be https://, matching `sync-api`'s `parseForwardOrigin`.
 * Plain http:// is accepted only for a loopback host, where there is no wire
 * to protect. A configured value that cannot be used is an error, not an
 * unset one: the Worker copies the incoming headers — including the internal
 * projector's Authorization — onto that request, so silently falling back to
 * the Durable Object path would split a deployment without saying so.
 */
const LOOPBACK_FORWARD_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
export function resolveForwardOrigin(raw: string | undefined | null): string | null {
	const origin = (raw ?? "").trim().replace(/\/+$/, "");
	if (origin.length === 0) return null;
	let parsed: URL;
	try {
		parsed = new URL(origin);
	} catch {
		throw new Error("FORWARD_ORIGIN is not a valid URL");
	}
	const isLoopbackHttp = parsed.protocol === "http:" && LOOPBACK_FORWARD_HOSTNAMES.has(parsed.hostname);
	if (parsed.protocol !== "https:" && !isLoopbackHttp) {
		throw new Error("FORWARD_ORIGIN must use https:// (http:// only for loopback hosts)");
	}
	return `${parsed.protocol}//${parsed.host}`;
}

export function rewriteForwardUrl(request: Request, origin: string): URL {
	const incoming = new URL(request.url);
	const target = new URL(origin);
	target.pathname = incoming.pathname;
	target.search = incoming.search;
	return target;
}

/**
 * The Pro projector endpoint that receives `Authorization: Bearer
 * <CMEM_INTERNAL_PROJECTOR_SECRET>` on every projection drain. It follows the
 * same rule as FORWARD_ORIGIN: https, or http only for a loopback host, with
 * no query, fragment or credentials. Unset or blank means projection is not
 * configured (drainProjection answers projection_not_configured); a configured
 * value that cannot be used is a configuration fault, never a URL to send the
 * internal secret to.
 */
export function resolveInternalProjectorUrl(raw: string | undefined | null): string | null {
	const trimmed = (raw ?? "").trim();
	if (trimmed.length === 0) return null;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error("INTERNAL_PROJECTOR_URL is not a valid URL");
	}
	const isLoopbackHttp = parsed.protocol === "http:" && LOOPBACK_FORWARD_HOSTNAMES.has(parsed.hostname);
	if (parsed.protocol !== "https:" && !isLoopbackHttp) {
		throw new Error("INTERNAL_PROJECTOR_URL must use https:// (http:// only for loopback hosts)");
	}
	if (parsed.search !== "" || parsed.hash !== "" || trimmed.includes("?") || trimmed.includes("#")) {
		throw new Error("INTERNAL_PROJECTOR_URL must not contain a query string or fragment");
	}
	if (parsed.username !== "" || parsed.password !== "") {
		throw new Error("INTERNAL_PROJECTOR_URL must not contain credentials");
	}
	return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

export function buildForwardRequest(request: Request, origin: string): Request {
	return new Request(rewriteForwardUrl(request, origin), request);
}

/**
 * Forward-mode fetches mirror the Bun sync API: a redirect from the forward
 * origin is returned to the caller, never followed, so a 3xx cannot move an
 * authenticated request to a host the operator did not configure.
 */
export const FORWARD_FETCH_INIT: RequestInit = { redirect: "manual" };

export function fetchForward(
	request: Request,
	origin: string,
	fetchImpl: typeof fetch = fetch,
): Promise<Response> {
	return fetchImpl(buildForwardRequest(request, origin), FORWARD_FETCH_INIT);
}

/** Unguarded DO failures used to become uncaught exceptions (quota / rows-read). */
function retryableStoreUnavailable(label: string, error: unknown): Response {
	console.error(`sync-hub ${label} failed:`, error);
	const response = json(503, { error: "sync_hub_unavailable", retryable: true });
	response.headers.set("Retry-After", STORE_RETRY_AFTER_SECONDS);
	return response;
}

interface AuthOk {
	ok: true;
	userId: string;
	deviceId: string | null;
	deviceName: string | null;
	/**
	 * Epoch ms at which the verdict backing this request expires. A fresh
	 * verdict expires with the TTL that was just cached; a cached one expires
	 * with the cache entry that authorized it — never with a newly minted TTL.
	 */
	authExpiresAtMs: number;
}

interface AuthFail {
	ok: false;
	response: Response;
}

/** Narrow I/O seam for auth failure-path tests; production uses closed defaults. */
export interface AuthDependencies {
	readCachedVerdict(cacheKey: string): Promise<string | null>;
	cacheVerifiedVerdict(cacheKey: string, ttlSeconds: number): Promise<void>;
	invalidateCachedVerdict(cacheKey: string): Promise<void>;
	verifyToken(request: Request): Promise<Response>;
	logCacheFailure(operation: "get" | "put" | "delete", error: unknown): void;
}

interface MemoryVerdict {
	/** The verdict's own expiry: the deadline a socket may be authorized for. */
	expiresAtMs: number;
	/**
	 * When this memo must fall back to KV. For a verdict this isolate verified
	 * that is its expiry; for a KV hit it is the short re-read hint, which must
	 * never shorten the verdict itself.
	 */
	refreshAtMs: number;
}

/** Per-isolate positive verdicts. Avoids a KV write on every miss this isolate can already serve. */
const verdictMemory = new Map<string, MemoryVerdict>();

/**
 * Cap on the per-isolate memo. An isolate is short-lived compared with
 * sync-api's Bun process, but a warm one that keeps serving still accumulates
 * one entry per distinct (user, token) pair, and an entry is only reclaimed
 * when the same key is read again. Eviction costs that key one more upstream
 * verification, never a refusal.
 */
export const VERDICT_MEMORY_MAX_ENTRIES = 10_000;

/** Brief memo after a KV hit so a burst does not re-read KV or extend the 15–60m window. */
const MEMORY_KV_HINT_SECONDS = 60;

function readVerdictMemory(cacheKey: string, nowMs = Date.now()): boolean {
	return readVerdictMemoryExpiry(cacheKey, nowMs) !== null;
}

/** The memoized verdict's own expiry, or null when the memo owes a KV re-read. */
function readVerdictMemoryExpiry(cacheKey: string, nowMs = Date.now()): number | null {
	const entry = verdictMemory.get(cacheKey);
	if (!entry) return null;
	if (entry.refreshAtMs <= nowMs) {
		verdictMemory.delete(cacheKey);
		return null;
	}
	return entry.expiresAtMs;
}

function writeVerdictMemory(cacheKey: string, ttlSeconds: number, nowMs = Date.now()): void {
	// This isolate verified the verdict itself, so nothing in KV can undercut it
	// before it expires: the refresh point is the expiry.
	writeVerdictMemoryAt(cacheKey, nowMs + ttlSeconds * 1_000, nowMs + ttlSeconds * 1_000);
}

function writeVerdictMemoryAt(cacheKey: string, expiresAtMs: number, refreshAtMs = expiresAtMs): void {
	// Re-inserting moves the key to the end, so the FIFO eviction below drops
	// the verdict that has gone longest without a refresh.
	verdictMemory.delete(cacheKey);
	if (verdictMemory.size >= VERDICT_MEMORY_MAX_ENTRIES) {
		const oldestKey = verdictMemory.keys().next().value;
		if (oldestKey !== undefined) verdictMemory.delete(oldestKey);
	}
	verdictMemory.set(cacheKey, { expiresAtMs, refreshAtMs });
}

/**
 * A positive verdict is cached as its own expiry in epoch ms. Anything else
 * (the bare "1" older deployments wrote, or a torn value) carries no expiry,
 * so it can neither authorize a socket deadline nor be trusted as a verdict.
 */
function parseVerdictExpiryMs(raw: string | null): number | null {
	if (raw === null || !/^[1-9][0-9]*$/.test(raw)) return null;
	const value = Number(raw);
	return Number.isSafeInteger(value) ? value : null;
}

function deleteVerdictMemory(cacheKey: string): void {
	verdictMemory.delete(cacheKey);
}

/** Tests only: forget the per-isolate auth-verdict memo. */
export function __resetAuthVerdictMemoryForTests(): void {
	verdictMemory.clear();
}

/** Tests only: how many verdicts the isolate is currently holding. */
export function __verdictMemorySizeForTests(): number {
	return verdictMemory.size;
}

/** Tests only: exercise the memo's write/read paths without a KV binding. */
export { writeVerdictMemory, readVerdictMemory };

// The verify endpoint receives the caller's `Authorization: Bearer <token>`,
// so it gets the same rule as the other deployment URLs: https, or http only
// for a loopback host, with no query, fragment or credentials. A malformed
// value is a configuration fault, never a URL to send a token to.
const LOOPBACK_VERIFY_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

function tokenVerifyUrl(raw: string): string | null {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return null;
	}
	const loopbackHttp = parsed.protocol === "http:" && LOOPBACK_VERIFY_HOSTNAMES.has(parsed.hostname);
	if (parsed.protocol !== "https:" && !loopbackHttp) return null;
	if (parsed.search !== "" || parsed.hash !== "" || parsed.username !== "" || parsed.password !== "") return null;
	return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

export function defaultAuthDependencies(env: Env): AuthDependencies {
	return {
		async readCachedVerdict(cacheKey) {
			const memoExpiry = readVerdictMemoryExpiry(cacheKey);
			if (memoExpiry !== null) return String(memoExpiry);
			const stored = await env.AUTH_CACHE.get(cacheKey);
			if (stored === null) return null;
			const expiresAtMs = parseVerdictExpiryMs(stored);
			if (expiresAtMs === null) {
				// A verdict written before deadlines existed (the bare "1") has no
				// expiry to bound a socket with. Drop it and verify upstream, which
				// rewrites the key with one.
				await env.AUTH_CACHE.delete(cacheKey);
				return null;
			}
			const now = Date.now();
			if (expiresAtMs <= now) {
				await env.AUTH_CACHE.delete(cacheKey);
				return null;
			}
			// Re-read KV after at most the hint (another isolate may have revoked
			// it), but keep the verdict's own expiry as the deadline it grants.
			writeVerdictMemoryAt(
				cacheKey,
				expiresAtMs,
				Math.min(expiresAtMs, now + MEMORY_KV_HINT_SECONDS * 1_000),
			);
			return String(expiresAtMs);
		},
		async cacheVerifiedVerdict(cacheKey, ttlSeconds) {
			// A live isolate memo means a concurrent miss already verified and
			// wrote KV. Do not refresh the key — that was the 60s rewrite bill.
			if (readVerdictMemory(cacheKey)) return;
			const expiresAtMs = Date.now() + ttlSeconds * 1_000;
			writeVerdictMemoryAt(cacheKey, expiresAtMs);
			await env.AUTH_CACHE.put(cacheKey, String(expiresAtMs), { expirationTtl: ttlSeconds });
		},
		async invalidateCachedVerdict(cacheKey) {
			deleteVerdictMemory(cacheKey);
			await env.AUTH_CACHE.delete(cacheKey);
		},
		verifyToken: (request) => fetch(request),
		logCacheFailure(operation, error) {
			// Never log the cache key: it is derived from a bearer credential.
			console.warn("sync-hub auth cache unavailable:", {
				operation,
				errorName: error instanceof Error ? error.name : "unknown",
			});
		},
	};
}

/** SHA-256 the (userId, token) pair so raw tokens never appear as KV keys. */
async function verdictCacheKey(userId: string, token: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		encoder.encode(`${userId}\n${token}`),
	);
	const bytes = Array.from(new Uint8Array(digest));
	return `verdict:${bytes.map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Extract the canonical user id from a 2xx verify response body.
 * Accepts `{userId}` or `{user_id}`; returns null when absent/unparseable.
 */
async function canonicalUserId(res: Response): Promise<string | null> {
	let data: unknown;
	try {
		data = await res.json();
	} catch {
		return null;
	}
	if (typeof data !== "object" || data === null) return null;
	const record = data as Record<string, unknown>;
	const id = record.userId ?? record.user_id;
	if (typeof id !== "string") return null;
	const trimmed = id.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function cacheTtlSeconds(env: Env): number {
	const parsed = parseBoundedPositiveInteger(env.AUTH_CACHE_TTL_SECONDS ?? "", MAX_CACHE_TTL_SECONDS);
	if (parsed === null) return DEFAULT_CACHE_TTL_SECONDS;
	return Math.min(
		MAX_CACHE_TTL_SECONDS,
		Math.max(MIN_CACHE_TTL_SECONDS, parsed),
	);
}

/** Parse only deliberately small control-plane integers, never uint64 data. */
function parseBoundedPositiveInteger(raw: string, maximum: number): number | null {
	if (!/^[1-9][0-9]*$/.test(raw)) return null;
	let value = 0;
	for (const digit of raw) {
		value = (value * 10) + (digit.charCodeAt(0) - 48);
		if (value > maximum) return maximum;
	}
	return value;
}

/**
 * Authenticate the request. Fail-closed: a missing/invalid token is 401, a
 * token that does not belong to the claimed X-User-Id is 403, and an
 * unreachable verify endpoint is 503 (never silently allowed through).
 *
 * HARD CONTRACT for the implemented verify endpoint (TOKEN_VERIFY_URL), which
 * must be deployed and canaried before this Worker is activated:
 *
 *   The endpoint MUST return, on a 2xx response, the canonical user id the
 *   token belongs to, as JSON `{userId}` or `{user_id}` (and/or answer
 *   401/403 when the token does not belong to the presented X-User-Id).
 *   This Worker compares that canonical id against the presented X-User-Id
 *   and refuses (403) on mismatch or when the id is missing. Without this
 *   binding, ANY valid subscriber token could act as ANY claimed user id —
 *   full read/write of another user's log — and a cached verdict would pin
 *   the forged pair. A verdict is therefore never cached unless it was
 *   bound to the canonical id.
 */
export async function authenticateRequest(
	request: Request,
	env: Env,
	dependencies: AuthDependencies = defaultAuthDependencies(env),
): Promise<AuthOk | AuthFail> {
	const authHeader = request.headers.get("Authorization") ?? "";
	const userId = (request.headers.get("X-User-Id") ?? "").trim();
	// Trim transport identity: "dev-a " and "dev-a" must address the same
	// logical device. Whitespace-only collapses to null (routes answer 400 for
	// missing ids). Canonical operation bodies themselves are never rewritten.
	const deviceIdTrimmed = (request.headers.get("X-Device-Id") ?? "").trim();
	const deviceId = deviceIdTrimmed.length > 0 ? deviceIdTrimmed : null;
	const deviceNameTrimmed = (request.headers.get("X-Device-Name") ?? "").trim();
	if (deviceId !== null && deviceId.length > 128) {
		return { ok: false, response: errorResponse(400, "X-Device-Id must be at most 128 characters") };
	}
	if (deviceNameTrimmed.length > 80) {
		return { ok: false, response: errorResponse(400, "X-Device-Name must be at most 80 characters") };
	}
	const deviceName = deviceNameTrimmed.length > 0 ? deviceNameTrimmed : null;

	if (!authHeader.startsWith("Bearer ")) {
		return { ok: false, response: errorResponse(401, "missing bearer token") };
	}
	const token = authHeader.slice("Bearer ".length).trim();
	if (token.length === 0) {
		return { ok: false, response: errorResponse(401, "missing bearer token") };
	}
	if (userId.length === 0) {
		return { ok: false, response: errorResponse(401, "missing X-User-Id header") };
	}

	const cacheKey = await verdictCacheKey(userId, token);
	let cached: string | null = null;
	try {
		cached = await dependencies.readCachedVerdict(cacheKey);
	} catch (error) {
		// KV is an optimization, not an authentication authority. A read outage
		// becomes a cache miss and still requires the upstream verifier to pass.
		dependencies.logCacheFailure("get", error);
	}
	if (cached !== null) {
		// Authorize for exactly as long as the cached verdict was granted: the
		// deadline is that verdict's own expiry, never a freshly minted TTL. A
		// value that is not an expiry is not a verdict, so it falls through to
		// the verifier rather than authorizing anything.
		const cachedExpiryMs = parseVerdictExpiryMs(cached);
		if (cachedExpiryMs !== null) {
			return {
				ok: true,
				userId,
				deviceId,
				deviceName,
				authExpiresAtMs: cachedExpiryMs,
			};
		}
	}

	const verifyUrl = tokenVerifyUrl(env.TOKEN_VERIFY_URL ?? "");
	if (verifyUrl === null) {
		return { ok: false, response: errorResponse(503, "TOKEN_VERIFY_URL is not a valid https endpoint") };
	}

	let verifyRes: Response;
	try {
		verifyRes = await dependencies.verifyToken(
			new Request(verifyUrl, {
				method: "GET",
				headers: {
					Authorization: `Bearer ${token}`,
					"X-User-Id": userId,
				},
			}),
		);
	} catch {
		return { ok: false, response: errorResponse(503, "token verification unreachable") };
	}

	if (verifyRes.ok) {
		// Bind the token to the claimed user before trusting anything: a 2xx
		// alone only proves the token is valid for SOMEONE.
		const canonical = await canonicalUserId(verifyRes);
		if (canonical === null) {
			return {
				ok: false,
				response: errorResponse(403, "verify response missing canonical user id"),
			};
		}
		if (canonical !== userId) {
			return {
				ok: false,
				response: errorResponse(403, "token does not belong to the presented user id"),
			};
		}
		// Cache positive verdicts only, and only after the user binding above —
		// a newly-revoked token lingers at most AUTH_CACHE_TTL (default 15m,
		// max 60m); a newly-issued token is never wrongly rejected; a forged
		// pair is never pinned.
		const cacheTtl = cacheTtlSeconds(env);
		const authExpiresAtMs = Date.now() + cacheTtl * 1_000;
		try {
			await dependencies.cacheVerifiedVerdict(cacheKey, cacheTtl);
		} catch (error) {
			// A verified request must not fail because the positive-verdict cache
			// could not be populated. The next request will verify upstream again.
			dependencies.logCacheFailure("put", error);
		}
		return { ok: true, userId, deviceId, deviceName, authExpiresAtMs };
	}
	if (verifyRes.status === 401 || verifyRes.status === 403 || verifyRes.status === 402) {
		// The only revocation signal this Worker sees: upstream rejected the
		// token. Drop a stale positive so a KV-read outage cannot pin it. A 402
		// belongs here: a lapsed plan is a terminal entitlement decision, and
		// leaving the positive cached would keep a cancelled account reading and
		// writing its log until the TTL ran out.
		try {
			await dependencies.invalidateCachedVerdict(cacheKey);
		} catch (error) {
			dependencies.logCacheFailure("delete", error);
		}
		return { ok: false, response: await authRejection(verifyRes) };
	}
	return {
		ok: false,
		response: errorResponse(503, `token verification failed (${verifyRes.status})`),
	};
}

async function handlePushOps(
	request: Request,
	env: Env,
	userId: string,
	deviceId: string,
	deviceName: string | null,
	options: {
		pollMode?: boolean;
	} = {},
): Promise<Response> {
	// Bounded read: a declared Content-Length over the cap is refused before
	// reading anything, and a chunked body stops as soon as the counted bytes
	// pass the cap. `request.text()` buffered the whole body first, so the
	// deliberate 413 below never bounded what a request could make the Worker
	// hold. Deliberate 413s (see the cap constants above): an oversize batch
	// must fail loudly and permanently here, not as a retriable-looking 500 at
	// the RPC boundary or inside the DO.
	const bounded = await readBoundedTextBody(request, MAX_PUSH_BODY_BYTES);
	if (bounded.kind === "too_large") {
		return errorResponse(
			413,
			`request body exceeds ${MAX_PUSH_BODY_BYTES} bytes — split the batch`,
		);
	}
	const raw = bounded.text;
	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		return errorResponse(400, "request body is not valid JSON");
	}
	if ((body as { protocol_version?: unknown } | null)?.protocol_version !== 2) {
		return errorResponse(400, "request body requires protocol_version: 2");
	}
	const ops = (body as { ops?: unknown } | null)?.ops;
	if (!Array.isArray(ops)) {
		return errorResponse(400, "request body must be {ops: [...]}");
	}
	if (ops.length > MAX_OPS_PER_PUSH) {
		return errorResponse(
			413,
			`too many ops in one request (${ops.length} > ${MAX_OPS_PER_PUSH}) — split the batch`,
		);
	}

	const stub = env.SYNC_HUB.getByName(userId);
	try {
		const result = await stub.pushOps(deviceId, ops as PushOp[], deviceName);
		if ("refused" in result) {
			return errorResponse(result.error === DEVICE_LIMIT_ERROR ? 409 : 400, result.error);
		}
		// Hypothesis: logging sample cut ≠ customer pain. #4140
		// skipProjectionDrain under kill-switch left head_seq ahead of
		// projected_seq and still returned 200; CloudSync rejects that
		// (head_seq <= projected_seq). 1% Workers Logs never advanced the
		// checkpoint. The cost cuts that stay: refuse WS (idle DO pin),
		// drop extra getProjectionState/heartbeat knocks inside drain.
		// Poll mode bounds the request-path drain to one inline pass — it
		// never lies with a lagged 200 and never starts a waitUntil loop.
		const projection = await drainProjection(env, userId, result.head_seq, {
			...(options.pollMode ? { maxPages: POLL_PUSH_DRAIN_MAX_PAGES } : {}),
			clientSignal: request.signal,
		});
		if (projection.ok && decimalAtLeast(projection.projectedSeq, result.head_seq)) {
			return json(200, { ...result, projected_seq: projection.projectedSeq });
		}
		if (projection.ok) {
			return json(503, {
				error: "projection_catching_up",
				durable: true,
				retryable: true,
				head_seq: result.head_seq,
				projected_seq: projection.projectedSeq,
			});
		}
		const failure = json(projection.httpStatus, {
			error: projection.error,
			durable: true,
			retryable: projection.retryable,
			head_seq: result.head_seq,
			projected_seq: projection.projectedSeq,
		});
		if (projection.retryAfterSeconds !== undefined) {
			failure.headers.set("Retry-After", String(projection.retryAfterSeconds));
		}
		return failure;
	} catch (e) {
		return mapHubError(e);
	}
}

async function handleGetChanges(
	url: URL,
	capabilities: string | null,
	env: Env,
	userId: string,
	deviceId: string,
	deviceName: string | null,
): Promise<Response> {
	const sinceRaw = url.searchParams.get("since") ?? "0";
	const limitRaw = url.searchParams.get("limit");
	const only = url.searchParams.get("only");
	if (!CANONICAL_DECIMAL.test(sinceRaw)) {
		return errorResponse(400, "since must be a canonical unsigned decimal string");
	}
	// Two capabilities, decided apart (docs/architecture/top-of-mind.md). Same as services/sync-api.
	const topOfMind: TopOfMindPull | null = topOfMindPullFor(only, capabilities);
	if (topOfMind === null) {
		return errorResponse(400, `only must be ${TOP_OF_MIND_ONLY} or ${TOP_OF_MIND_OBSERVATIONS_ONLY}`);
	}
	let limit = 500;
	if (limitRaw !== null) {
		const parsedLimit = parseBoundedPositiveInteger(limitRaw, 500);
		if (parsedLimit === null) {
			return errorResponse(400, "limit must be a positive number");
		}
		limit = parsedLimit;
	}

	const stub = env.SYNC_HUB.getByName(userId);
	try {
		// `now` stays the hub's own clock (undefined takes the default).
		const result = await stub.getChanges(deviceId, sinceRaw, limit, deviceName, undefined, topOfMind);
		if ("refused" in result) return errorResponse(409, result.error);
		return json(200, result);
	} catch (e) {
		return mapHubError(e);
	}
}

async function handleGetStatus(
	env: Env,
	userId: string,
	deviceId: string | null,
	deviceName: string | null,
): Promise<Response> {
	const stub = env.SYNC_HUB.getByName(userId);
	try {
		const result = await stub.getStatus(deviceId, deviceName);
		if ("refused" in result) return errorResponse(409, result.error);
		// `content_kinds`: the client pushes a kind only once this list names it.
		// `capabilities`: what this hub does that clients wait for (top-of-mind observations held back from older clients).
		return json(200, { ...result, content_kinds: CONTENT_KIND_NAMES, capabilities: HUB_CAPABILITIES });
	} catch (e) {
		return mapHubError(e);
	}
}

/**
 * The Authorization header is caller-controlled and gates every internal
 * route, so compare it without leaking the secret through timing. Hashing
 * both sides gives equal-length inputs, which crypto.subtle.timingSafeEqual
 * requires (it throws on a length mismatch). Same shape as sync-api's
 * hasInternalCredential, with Web Crypto because this Worker has no node:crypto.
 */
export async function hasInternalCredential(request: Request, env: Env): Promise<boolean> {
	const secret = env.CMEM_INTERNAL_PROJECTOR_SECRET ?? "";
	if (secret.length === 0) return false;
	const header = request.headers.get("Authorization");
	if (header === null) return false;
	const [provided, expected] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(header)),
		crypto.subtle.digest("SHA-256", encoder.encode(`Bearer ${secret}`)),
	]);
	return crypto.subtle.timingSafeEqual(provided, expected);
}

function exactKeys(record: Record<string, unknown>, expected: string[]): boolean {
	const keys = Object.keys(record).sort();
	return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

async function readInternalBody(request: Request): Promise<Record<string, unknown> | null> {
	let value: unknown;
	try { value = await request.json(); } catch { return null; }
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null;
}

async function handleMetadataRead(request: Request, env: Env): Promise<Response> {
	if (!(await hasInternalCredential(request, env))) return errorResponse(401, "invalid internal credential");
	const body = await readInternalBody(request);
	if (
		body === null
		|| !exactKeys(body, ["protocol_version", "user_id"])
		|| body.protocol_version !== 1
		|| typeof body.user_id !== "string"
		|| body.user_id.trim().length === 0
	) {
		return errorResponse(400, "expected exactly {protocol_version:1,user_id}");
	}
	const userId = body.user_id.trim();
	try {
		return json(200, await env.SYNC_HUB.getByName(userId).getMetadata(userId));
	} catch (error) {
		return mapHubError(error);
	}
}

/**
 * Secret-gated per-user reset (auth + body contract mirror the internal
 * metadata route exactly). The DO wipes its storage and reinitializes a
 * pristine hub; the kill switch is KV state owned by this Worker and is
 * deliberately NOT touched by a reset.
 */
async function handleHubReset(request: Request, env: Env): Promise<Response> {
	if (!(await hasInternalCredential(request, env))) return errorResponse(401, "invalid internal credential");
	const body = await readInternalBody(request);
	if (
		body === null
		|| !exactKeys(body, ["protocol_version", "user_id"])
		|| body.protocol_version !== 1
		|| typeof body.user_id !== "string"
		|| body.user_id.trim().length === 0
	) {
		return errorResponse(400, "expected exactly {protocol_version:1,user_id}");
	}
	const userId = body.user_id.trim();
	try {
		return json(200, await env.SYNC_HUB.getByName(userId).resetAllState());
	} catch (error) {
		return mapHubError(error);
	}
}

async function handleDeviceRename(request: Request, env: Env): Promise<Response> {
	if (!(await hasInternalCredential(request, env))) return errorResponse(401, "invalid internal credential");
	const body = await readInternalBody(request);
	if (
		body === null
		|| !exactKeys(body, ["device_id", "name", "protocol_version", "user_id"])
		|| body.protocol_version !== 1
		|| typeof body.user_id !== "string"
		|| typeof body.device_id !== "string"
		|| typeof body.name !== "string"
	) {
		return errorResponse(400, "expected exactly {protocol_version:1,user_id,device_id,name}");
	}
	const userId = body.user_id.trim();
	const deviceId = body.device_id.trim();
	const name = body.name.trim();
	if (userId.length === 0) return errorResponse(400, "user_id must be non-empty");
	if (deviceId.length === 0 || deviceId.length > 128) return errorResponse(400, "device_id must be 1-128 characters");
	if (name.length === 0 || name.length > 80) return errorResponse(400, "name must be 1-80 characters");
	try {
		const renamed = await env.SYNC_HUB.getByName(userId).renameDevice(deviceId, name);
		if (!renamed) return errorResponse(404, "device not found");
		return json(200, { protocol_version: 1, user_id: userId, device_id: deviceId, name });
	} catch (error) {
		return mapHubError(error);
	}
}

function mapHubError(e: unknown): Response {
	if (e instanceof Error && e.message.includes(DEVICE_LIMIT_ERROR)) {
		return errorResponse(409, DEVICE_LIMIT_ERROR);
	}
	if (e instanceof Error && e.message.includes(INVALID_OPS_PREFIX)) {
		return errorResponse(400, e.message);
	}
	if (e instanceof Error && e.message.includes(PROJECTION_ERROR_PREFIX)) {
		return errorResponse(503, e.message);
	}
	console.error("sync-hub error:", e);
	return errorResponse(500, "internal error");
}

interface DrainSuccess {
	ok: true;
	projectedSeq: string;
}

interface DrainFailure {
	ok: false;
	error: string;
	projectedSeq: string;
	httpStatus: 409 | 503;
	retryable: boolean;
	/**
	 * Whole seconds until the incumbent lease expires. Set for
	 * `projection_busy` only, the one failure whose wait the Hub knows.
	 */
	retryAfterSeconds?: number;
}

const PROJECTION_RETRY_AFTER_MAX_SECONDS = Math.ceil(PROJECTION_LEASE_MS / 1000);

/** Whole-second Retry-After for a busy lease, clamped to (0, the lease length]. */
function leaseRetryAfterSeconds(retryAfterMs: number | undefined): number {
	if (retryAfterMs === undefined || !Number.isFinite(retryAfterMs) || retryAfterMs <= 0) {
		return PROJECTION_RETRY_AFTER_MAX_SECONDS;
	}
	return Math.min(PROJECTION_RETRY_AFTER_MAX_SECONDS, Math.max(1, Math.ceil(retryAfterMs / 1000)));
}

function clientDisconnected(projectedSeq: string): DrainFailure {
	return {
		ok: false,
		error: "projection_client_disconnected",
		projectedSeq,
		httpStatus: 503,
		retryable: true,
	};
}

type DrainResult = DrainSuccess | DrainFailure;

export interface ProjectionFetchResult {
	ok: boolean;
	status: number;
	bodyText: string;
}

export type ProjectionFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * Bound both the upstream fetch and consumption of its response body. A fetch
 * that returns headers but stalls the body must not outlive the fencing lease.
 */
export async function fetchProjectionWithTimeout(
	url: string,
	requestBody: string,
	secret: string,
	timeoutMs = PROJECTION_FETCH_TIMEOUT_MS,
	fetchImpl: ProjectionFetch = fetch,
): Promise<ProjectionFetchResult> {
	if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs >= PROJECTION_LEASE_MS) {
		throw new Error("projection timeout must be a positive safe integer strictly shorter than the Hub lease");
	}
	const controller = new AbortController();
	let timeout: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<never>((_resolve, reject) => {
		timeout = setTimeout(() => {
			controller.abort("projection fetch deadline exceeded");
			reject(new Error("projection_upstream_timeout"));
		}, timeoutMs);
	});
	const request = (async (): Promise<ProjectionFetchResult> => {
		const response = await fetchImpl(url, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${secret}`,
			},
			body: requestBody,
			signal: controller.signal,
		});
		const bodyText = await response.text();
		return { ok: response.ok, status: response.status, bodyText };
	})();
	try {
		// Do not depend on the fetch implementation honoring AbortSignal. The
		// losing request may still complete upstream, which is why drainProjection
		// retains its fencing lease after this deadline rejects.
		return await Promise.race([request, deadline]);
	} finally {
		if (timeout !== undefined) clearTimeout(timeout);
	}
}

export interface ProjectionDrainDependencies {
	/** Test seam only; production always uses the 45-second constant. */
	fetchTimeoutMs?: number;
	/** Test seam for network-failure classification; production uses global fetch. */
	fetchImpl?: ProjectionFetch;
	/** Test seam for deterministic Durable Object lease timestamps. */
	now?: () => number;
	/** Optional page budget. Omitted client-triggered drains still reach target. */
	maxPages?: number;
	/**
	 * The inbound request's signal; it aborts when the client stops waiting.
	 * Checked only before the lease is taken and between pages, where no
	 * upstream request can still be in flight, so a departed client never
	 * shortens the fence around an ambiguous in-flight projection.
	 */
	clientSignal?: AbortSignal;
}

function projectionNow(dependencies: ProjectionDrainDependencies): number | undefined {
	return dependencies.now?.();
}

/**
 * Drain one user's authoritative Hub checkpoint through targetSeq. The DO
 * only leases/pages/CAS-advances; all outbound I/O remains in this Worker.
 *
 * RPC budget (deliberate): one getProjectionState, one acquire, then per page
 * getProjectionPage + advanceProjectionCheckpoint. acquire already returns
 * projected_seq, getProjectionPage keeps at least 85s on the 90s lease, and
 * advance returns the new checkpoint — extra getProjectionState /
 * heartbeatProjectionLease round-trips were waking SQLite DOs for no
 * fencing value.
 */
export async function drainProjection(
	env: Env,
	userId: string,
	targetSeq: string,
	dependencies: ProjectionDrainDependencies = {},
): Promise<DrainResult> {
	if (
		dependencies.maxPages !== undefined
		&& (!Number.isSafeInteger(dependencies.maxPages) || dependencies.maxPages < 1)
	) {
		throw new Error("projection maxPages must be a positive safe integer");
	}
	const stub = env.SYNC_HUB.getByName(userId);
	let state: Awaited<ReturnType<typeof stub.getProjectionState>>;
	try {
		state = await stub.getProjectionState();
	} catch (error) {
		console.error("sync-hub projection drain: getProjectionState failed:", error);
		return {
			ok: false,
			error: "sync_hub_unavailable",
			projectedSeq: "0",
			httpStatus: 503,
			retryable: true,
		};
	}
	if (decimalAtLeast(state.projected_seq, targetSeq)) {
		return { ok: true, projectedSeq: state.projected_seq };
	}
	if (!env.INTERNAL_PROJECTOR_URL || !env.CMEM_INTERNAL_PROJECTOR_SECRET) {
		return {
			ok: false,
			error: "projection_not_configured",
			projectedSeq: state.projected_seq,
			httpStatus: 503,
			retryable: true,
		};
	}
	if (dependencies.clientSignal?.aborted) {
		// Nobody is waiting and nothing is leased yet: taking a lease for a
		// departed client would only make the next push answer projection_busy.
		return clientDisconnected(state.projected_seq);
	}
	const acquiredAt = projectionNow(dependencies);
	const lease = acquiredAt === undefined
		? await stub.acquireProjectionLease(targetSeq)
		: await stub.acquireProjectionLease(targetSeq, acquiredAt);
	// acquire already returns the authoritative checkpoint. A predecessor may
	// have finished between the initial read and this RPC — use that snapshot
	// instead of another getProjectionState round-trip.
	if (decimalAtLeast(lease.projected_seq, targetSeq)) {
		if (lease.acquired && lease.lease_token) {
			await stub.releaseProjectionLease(lease.lease_token);
		}
		return { ok: true, projectedSeq: lease.projected_seq };
	}
	if (!lease.acquired || !lease.lease_token) {
		return {
			ok: false,
			error: "projection_busy",
			projectedSeq: lease.projected_seq,
			httpStatus: 503,
			retryable: true,
			retryAfterSeconds: leaseRetryAfterSeconds(lease.retry_after_ms),
		};
	}

	const token = lease.lease_token;
	// The lease is kept past this drain only while a sent request's outcome is
	// unknown (set false just before each fetch). Until the first fetch nothing
	// is in flight, so a local terminal failure (an empty or oversize page, a
	// thrown store error, a departed client) hands the lease straight to the
	// next push instead of answering projection_busy for the full lease.
	let releaseLeaseEarly = true;
	let projectedPages = 0;
	let projectedSeq = lease.projected_seq;
	try {
		for (;;) {
			if (decimalAtLeast(projectedSeq, targetSeq)) {
				releaseLeaseEarly = true;
				return { ok: true, projectedSeq };
			}
			if (dependencies.clientSignal?.aborted) {
				// Between pages the previous page either checkpointed or never
				// started, so nothing upstream can still be applying. Pages already
				// checkpointed stay; the lease goes straight to the next push.
				return clientDisconnected(projectedSeq);
			}
			const pageAt = projectionNow(dependencies);
			const page = pageAt === undefined
				? await stub.getProjectionPage(
					token,
					targetSeq,
					userId,
					PROJECTION_PAGE_MAX_OPS,
					PROJECTION_PAGE_MAX_BYTES,
				)
				: await stub.getProjectionPage(
					token,
					targetSeq,
					userId,
					PROJECTION_PAGE_MAX_OPS,
					PROJECTION_PAGE_MAX_BYTES,
					pageAt,
				);
			if (page.ops.length === 0) {
				return {
					ok: false,
					error: "projection_page_empty",
					projectedSeq,
					httpStatus: 503,
					retryable: true,
				};
			}
			const requestBody = serializeProjectionRequest({
				userId,
				epoch: page.epoch,
				fromSeqExclusive: page.from_seq_exclusive,
				throughSeq: page.through_seq,
				ops: page.ops,
			});
			if (encoder.encode(requestBody).length > PROJECTION_PAGE_MAX_BYTES) {
				return {
					ok: false,
					error: "projection_page_too_large",
					projectedSeq,
					httpStatus: 503,
					retryable: true,
				};
			}
			// getProjectionPage hands out every page with at least 85s left on the
			// 90s fencing lease. A second heartbeat RPC here was waking the SQLite
			// DO again for no extra fencing: Hub abort (45s) is strictly inside that.
			// From this point until a deterministic response/checkpoint outcome,
			// the upstream may still be applying the request even if our fetch
			// rejects. Never let a successor overlap that ambiguous predecessor.
			releaseLeaseEarly = false;
			let response: ProjectionFetchResult;
			try {
				response = await fetchProjectionWithTimeout(
					env.INTERNAL_PROJECTOR_URL,
					requestBody,
					env.CMEM_INTERNAL_PROJECTOR_SECRET,
					dependencies.fetchTimeoutMs,
					dependencies.fetchImpl,
				);
			} catch (error) {
				if (error instanceof Error && error.message === "projection_upstream_timeout") {
					return {
						ok: false,
						error: error.message,
						projectedSeq,
						httpStatus: 503,
						retryable: true,
					};
				}
				return {
					ok: false,
					error: "projection_upstream_unreachable",
					projectedSeq,
					httpStatus: 503,
					retryable: true,
				};
			}
			if (!response.ok) {
				if (response.status === 409) {
					// Pro's deterministic rejection is a complete, nonretryable
					// outcome. No request remains capable of mutating the projection.
					releaseLeaseEarly = true;
					return {
						ok: false,
						error: "projection_upstream_409",
						projectedSeq,
						httpStatus: 409,
						retryable: false,
					};
				}
				return {
					ok: false,
					error: `projection_upstream_${response.status}`,
					projectedSeq,
					httpStatus: 503,
					retryable: true,
				};
			}
			let projected: unknown;
			try { projected = JSON.parse(response.bodyText); } catch {
				return {
					ok: false,
					error: "projection_response_not_json",
					projectedSeq,
					httpStatus: 503,
					retryable: true,
				};
			}
			const result = projected as Record<string, unknown>;
			if (
				result.protocol_version !== PROJECTION_PROTOCOL_VERSION
				|| result.epoch !== page.epoch
				|| result.projected_through_seq !== page.through_seq
			) {
				return {
					ok: false,
					error: "projection_response_mismatch",
					projectedSeq,
					httpStatus: 503,
					retryable: true,
				};
			}
			const checkpointAt = projectionNow(dependencies);
			state = checkpointAt === undefined
				? await stub.advanceProjectionCheckpoint(
					token,
					page.epoch,
					page.from_seq_exclusive,
					page.through_seq,
				)
				: await stub.advanceProjectionCheckpoint(
					token,
					page.epoch,
					page.from_seq_exclusive,
					page.through_seq,
					checkpointAt,
				);
			projectedSeq = state.projected_seq;
			releaseLeaseEarly = true;
			projectedPages++;
			if (
				dependencies.maxPages !== undefined
				&& projectedPages >= dependencies.maxPages
				&& !decimalAtLeast(projectedSeq, targetSeq)
			) {
				return { ok: true, projectedSeq };
			}
		}
	} catch (error) {
		let checkpoint = projectedSeq;
		try {
			checkpoint = (await stub.getProjectionState()).projected_seq;
		} catch (stateError) {
			console.error("sync-hub projection drain: checkpoint read failed:", stateError);
		}
		return {
			ok: false,
			error: error instanceof Error ? error.message : "projection_failed",
			projectedSeq: checkpoint,
			httpStatus: 503,
			retryable: true,
		};
	} finally {
		if (releaseLeaseEarly) await stub.releaseProjectionLease(token);
	}
}

function decimalAtLeast(left: string, right: string): boolean {
	if (!CANONICAL_DECIMAL.test(left) || !CANONICAL_DECIMAL.test(right)) return false;
	if (left.length !== right.length) return left.length > right.length;
	return left >= right;
}

async function handleRepairDrain(request: Request, env: Env): Promise<Response> {
	if (!(await hasInternalCredential(request, env))) {
		return errorResponse(401, "invalid internal projector credential");
	}
	let body: unknown;
	try { body = await request.json(); } catch { return errorResponse(400, "request body is not JSON"); }
	const record = body as Record<string, unknown> | null;
	if (record?.protocol_version !== 1 || typeof record.user_id !== "string" || record.user_id.length === 0) {
		return errorResponse(400, "expected {protocol_version:1,user_id,through_seq?}");
	}
	const stub = env.SYNC_HUB.getByName(record.user_id);
	let state: Awaited<ReturnType<typeof stub.getProjectionState>>;
	try {
		state = await stub.getProjectionState();
	} catch (error) {
		return retryableStoreUnavailable("repair drain", error);
	}
	const target = record.through_seq === undefined ? state.head_seq : record.through_seq;
	if (typeof target !== "string" || !CANONICAL_DECIMAL.test(target)) {
		return errorResponse(400, "through_seq must be a canonical unsigned decimal string");
	}
	if (decimalAtLeast(target, state.head_seq) && target !== state.head_seq) {
		return errorResponse(400, "through_seq exceeds Hub head_seq");
	}
	let drained: DrainResult;
	let finalState: Awaited<ReturnType<typeof stub.getProjectionState>>;
	try {
		drained = await drainProjection(env, record.user_id, target, {
			maxPages: REPAIR_DRAIN_MAX_PAGES,
		});
		finalState = await stub.getProjectionState();
	} catch (error) {
		return retryableStoreUnavailable("repair drain", error);
	}
	if (!drained.ok) {
		return json(drained.httpStatus, {
			error: drained.error,
			durable: true,
			retryable: drained.retryable,
			epoch: finalState.epoch,
			head_seq: finalState.head_seq,
			projected_through_seq: finalState.projected_seq,
		});
	}
	// A bounded repair that checkpointed one page is successful progress, but it
	// is not a completed request until the original target has been reached.
	// HTTP 202 preserves the existing JSON schema while giving the Pro caller an
	// explicit continuation signal. Explicit through_seq callers are complete
	// once their requested target is reached even if newer ops arrived meanwhile.
	const complete = decimalAtLeast(finalState.projected_seq, target);
	return json(complete ? 200 : 202, {
		protocol_version: 1,
		user_id: record.user_id,
		epoch: finalState.epoch,
		head_seq: finalState.head_seq,
		projected_through_seq: finalState.projected_seq,
	});
}

export default {
	async fetch(request, env, _ctx): Promise<Response> {
		let forwardOrigin: string | null;
		try {
			forwardOrigin = resolveForwardOrigin(env.FORWARD_ORIGIN);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error("sync-hub forward mode is misconfigured:", message);
			return errorResponse(500, `sync_hub_misconfigured: ${message}`);
		}
		if (forwardOrigin !== null) {
			return fetchForward(request, forwardOrigin);
		}

		try {
			resolveInternalProjectorUrl(env.INTERNAL_PROJECTOR_URL);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error("sync-hub projection is misconfigured:", message);
			return errorResponse(500, `sync_hub_misconfigured: ${message}`);
		}

		const url = new URL(request.url);
		const { pathname } = url;
		if (pathname === "/internal/v1/projection/drain") {
			if (request.method !== "POST") return errorResponse(405, "use POST");
			return handleRepairDrain(request, env);
		}
		if (pathname === "/internal/v1/sync/metadata") {
			if (request.method !== "POST") return errorResponse(405, "use POST");
			return handleMetadataRead(request, env);
		}
		if (pathname === "/internal/v1/sync/device-name") {
			if (request.method !== "POST") return errorResponse(405, "use POST");
			return handleDeviceRename(request, env);
		}
		if (pathname === "/internal/v1/sync/reset") {
			if (request.method !== "POST") return errorResponse(405, "use POST");
			return handleHubReset(request, env);
		}

		if (
			pathname !== "/v1/sync/ops" &&
			pathname !== "/v1/sync/changes" &&
			pathname !== "/v1/sync/status" &&
			pathname !== "/v1/sync/ws"
		) {
			return errorResponse(404, "not found");
		}

		// Kill switch (plan Phase 5 task 2): one KV read per request, through
		// the per-isolate cache (KILL_SWITCH_CACHE_MS). Tripped ⇒ WS upgrades
		// refused below and every HTTP sync response is stamped
		// `X-Sync-Mode: poll` — the pushes and pulls themselves KEEP WORKING,
		// including the push-path projection drain that satisfies
		// head_seq <= projected_seq (poll mode degrades socket latency, never
		// correctness). Read BEFORE authenticate so auth-FAILURE responses
		// are stamped too: incidents correlate, and a tripped switch during a
		// degraded verify upstream (everything 401/503ing) must still tell
		// clients "poll" — an unstamped error response must never read as
		// "switch cleared".
		const killSwitch = await readKillSwitch(env);

		const auth = await authenticateRequest(request, env);
		if (!auth.ok) {
			if (killSwitch.tripped) {
				auth.response.headers.set(SYNC_MODE_HEADER, SYNC_MODE_POLL);
			}
			return auth.response;
		}

		if (pathname === "/v1/sync/ws") {
			// Advisory WebSocket upgrade (plan Phase 4 task 1) — the ONE path
			// that reaches the DO via stub.fetch(). Shape copied from the
			// hibernation example (Phase 0.1 WS row): Upgrade-header check in
			// front, 426 otherwise; the DO re-checks and performs the accept.
			if (request.method !== "GET") return errorResponse(405, "use GET");
			if (!auth.deviceId) return errorResponse(400, "missing X-Device-Id header");
			const upgradeHeader = request.headers.get("Upgrade");
			if (!upgradeHeader || upgradeHeader !== "websocket") {
				return errorResponse(426, "expected Upgrade: websocket");
			}
			if (killSwitch.tripped) {
				// Refused HERE, before the DO is ever woken: the whole point of
				// the switch is un-pinning DOs. 503 + a JSON body clients
				// recognize ({mode: "poll"}); clients suppress reconnects until
				// the header disappears from their HTTP responses.
				const refusal = json(503, {
					error: "sync websocket disabled — hub is in poll mode",
					mode: SYNC_MODE_POLL,
				});
				refusal.headers.set(SYNC_MODE_HEADER, SYNC_MODE_POLL);
				return refusal;
			}
			const stub = env.SYNC_HUB.getByName(auth.userId);
			// The socket must stop receiving content when the verdict that
			// authorized it lapses, so hand the DO the deadline (the verdict's own
			// expiry) with the upgrade it accepts.
			const upgradeRequest = new Request(request);
			upgradeRequest.headers.set(SOCKET_AUTH_DEADLINE_HEADER, String(auth.authExpiresAtMs));
			try {
				return await stub.fetch(upgradeRequest);
			} catch (error) {
				return retryableStoreUnavailable("websocket upgrade", error);
			}
		}

		// All non-WS routes funnel through one point so the poll-mode header
		// rides EVERY HTTP sync response (success and error alike) while the
		// switch is tripped — the header is the clients' only mode signal.
		const response = await (async (): Promise<Response> => {
			if (pathname === "/v1/sync/ops") {
				if (request.method !== "POST") return errorResponse(405, "use POST");
				if (!auth.deviceId) return errorResponse(400, "missing X-Device-Id header");
				return handlePushOps(request, env, auth.userId, auth.deviceId, auth.deviceName, {
					pollMode: killSwitch.tripped,
				});
			}

			if (pathname === "/v1/sync/changes") {
				if (request.method !== "GET") return errorResponse(405, "use GET");
				if (!auth.deviceId) return errorResponse(400, "missing X-Device-Id header");
				return handleGetChanges(url, request.headers.get("X-Sync-Capabilities"), env, auth.userId, auth.deviceId, auth.deviceName);
			}

			// /v1/sync/status
			if (request.method !== "GET") return errorResponse(405, "use GET");
			return handleGetStatus(env, auth.userId, auth.deviceId, auth.deviceName);
		})();
		if (killSwitch.tripped) {
			response.headers.set(SYNC_MODE_HEADER, SYNC_MODE_POLL);
		}
		return response;
	},

	/**
	 * Scheduled entrypoint — TWO crons (wrangler.jsonc), dispatched on
	 * event.cron. Both live in the stateless Worker — the DO stays I/O-free —
	 * and both are anchored to controller.scheduledTime (not Date.now()) so a
	 * delayed invocation still measures the window it was scheduled for.
	 *
	 *   every-5-minutes (CONTROL_PLANE_PROBE_CRON) — control-plane uptime
	 *     probe (launch Phase 5 task 4, src/control-plane-probe.ts): is
	 *     cmem.ai's DB-backed verify endpoint still rejecting a bogus token
	 *     with 401/403 + JSON? Pages Discord with anti-flap KV state when it
	 *     is not.
	 *   "7 * * * *" (and any unrecognized cron) — hourly watchdog (plan
	 *     Phase 5 task 1, src/watchdog.ts). A persisting breach re-alerts on
	 *     every hourly run — intended (silence would hide an ongoing
	 *     incident).
	 *
	 * Both runners never throw by contract; the probe is ADDITIONALLY wrapped
	 * in the one permitted top-level try/catch (mirroring how the watchdog
	 * isolates itself) so even a probe implementation bug cannot escape the
	 * scheduled handler — and can never affect the sync routes either way.
	 */
	async scheduled(controller, env, _ctx): Promise<void> {
		// Forward mode: the hub lives at FORWARD_ORIGIN, so the watchdog and
		// control-plane probe have nothing to guard here. Touch zero DO / KV.
		if (resolveForwardOrigin(env.FORWARD_ORIGIN) !== null) return;
		if (controller.cron === CONTROL_PLANE_PROBE_CRON) {
			try {
				const result = await runControlPlaneProbe(env, {
					now: () => controller.scheduledTime,
				});
				console.log("sync-hub control-plane probe:", JSON.stringify(result));
			} catch (e) {
				console.error("sync-hub control-plane probe crashed:", e);
			}
			return;
		}
		const result = await runWatchdog(env, { now: () => controller.scheduledTime });
		console.log("sync-hub watchdog:", JSON.stringify(result));
	},
} satisfies ExportedHandler<Env>;
