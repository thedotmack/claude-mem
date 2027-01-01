/**
 * Client-side localhost loopback + PKCE (RFC 7636 S256) helpers for Wave 2B
 * 1-click device connect.
 *
 * Security invariants:
 * - `codeVerifier` and pairing `secret` live strictly in installer RAM (never
 *   written to disk or sent to the worker).
 * - `loopbackState` is an opaque 128-bit+ CSRF correlation token registered with
 *   the local worker so `GET /api/setup/callback` rejects forged callbacks.
 * - `isValidLoopbackHost` strictly accepts `127.0.0.1:<port>` (blocks DNS
 *   rebinding against `localhost` or arbitrary hostnames).
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const LOOPBACK_PORT_MIN = 1024;
export const LOOPBACK_PORT_MAX = 65535;
export const PAIRING_ID_RE = /^[0-9a-f]{32}$/;
export const LOOPBACK_CODE_RE = /^[0-9a-f]{64}$/;
export const LOOPBACK_STATE_RE = /^[A-Za-z0-9_-]{16,64}$/;

export interface LoopbackPkceSession {
  loopbackPort: number;
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  loopbackState: string;
}

export interface LoopbackStartFields {
  loopback_port: number;
  code_challenge: string;
  code_challenge_method: 'S256';
  loopback_state: string;
}

export function computeS256Challenge(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

export function createLoopbackPkceSession(loopbackPort: number): LoopbackPkceSession {
  if (
    !Number.isInteger(loopbackPort)
    || loopbackPort < LOOPBACK_PORT_MIN
    || loopbackPort > LOOPBACK_PORT_MAX
  ) {
    throw new Error(`Invalid loopback port: ${loopbackPort}`);
  }
  // 32 random bytes -> 43 base64url chars (RFC 7636 §4.1 compliant, 256-bit entropy).
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = computeS256Challenge(codeVerifier);
  // 24 random bytes -> 32 base64url chars (192-bit CSRF nonce).
  const loopbackState = randomBytes(24).toString('base64url');

  return {
    loopbackPort,
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: 'S256',
    loopbackState,
  };
}

export function buildLoopbackStartFields(session: LoopbackPkceSession): LoopbackStartFields {
  return {
    loopback_port: session.loopbackPort,
    code_challenge: session.codeChallenge,
    code_challenge_method: 'S256',
    loopback_state: session.loopbackState,
  };
}

/**
 * Strict Host header validation for `GET /api/setup/callback` to block DNS
 * rebinding attacks. Only literal `127.0.0.1:<expectedPort>` is accepted.
 */
export function isValidLoopbackHost(hostHeader: string | undefined, expectedPort: number): boolean {
  if (!hostHeader || !Number.isInteger(expectedPort)) return false;
  return hostHeader.trim().toLowerCase() === `127.0.0.1:${expectedPort}`;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export type LoopbackCallbackValidation =
  | { ok: true; pairingId: string; code: string }
  | { ok: false; reason: 'invalid_params' | 'pairing_mismatch' | 'state_mismatch' };

export function validateLoopbackCallback(input: {
  expectedPairingId: string;
  expectedState: string;
  receivedPairingId: string | undefined;
  receivedState: string | undefined;
  receivedCode: string | undefined;
}): LoopbackCallbackValidation {
  const { expectedPairingId, expectedState, receivedPairingId, receivedState, receivedCode } = input;
  if (
    !receivedPairingId
    || !receivedState
    || !receivedCode
    || !PAIRING_ID_RE.test(receivedPairingId)
    || !LOOPBACK_STATE_RE.test(receivedState)
    || !LOOPBACK_CODE_RE.test(receivedCode)
  ) {
    return { ok: false, reason: 'invalid_params' };
  }
  if (!timingSafeStringEqual(receivedPairingId, expectedPairingId)) {
    return { ok: false, reason: 'pairing_mismatch' };
  }
  if (!timingSafeStringEqual(receivedState, expectedState)) {
    return { ok: false, reason: 'state_mismatch' };
  }
  return { ok: true, pairingId: receivedPairingId, code: receivedCode };
}

export type LoopbackExchangeOutcome =
  | { ok: true; status: 'approved' }
  | {
    ok: false;
    status:
      | 'consumed'
      | 'code_expired'
      | 'expired'
      | 'delivered'
      | 'invalid_proof'
      | 'not_authorized'
      | 'join_failed'
      | 'unknown_pairing'
      | 'rate_limited'
      | 'http_error'
      | 'network_error';
    error?: string;
    reason?: string;
  };

export async function exchangeLoopbackCode(input: {
  origin: string;
  pairingId: string;
  secret: string;
  code: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<LoopbackExchangeOutcome> {
  const fetchFn = input.fetchImpl ?? fetch;
  const endpoint = `${input.origin.replace(/\/+$/, '')}/api/pro/trial/loopback-exchange`;
  const timeoutMs = input.timeoutMs ?? 15_000;

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairing_id: input.pairingId,
        secret: input.secret,
        code: input.code,
        code_verifier: input.codeVerifier,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return {
      ok: false,
      status: 'network_error',
      error: error instanceof Error ? error.message : String(error),
    };
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = await response.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    // Non-JSON response falls through to status mapping below.
  }

  if (response.ok && body.status === 'approved') {
    return { ok: true, status: 'approved' };
  }
  if (response.status === 429) {
    return { ok: false, status: 'rate_limited', error: typeof body.error === 'string' ? body.error : undefined };
  }
  if (response.status === 404) {
    return { ok: false, status: 'unknown_pairing', error: typeof body.error === 'string' ? body.error : undefined };
  }
  const knownStatuses = new Set([
    'consumed', 'code_expired', 'expired', 'delivered', 'invalid_proof', 'not_authorized', 'join_failed',
  ]);
  if (typeof body.status === 'string' && knownStatuses.has(body.status)) {
    return {
      ok: false,
      status: body.status as Exclude<LoopbackExchangeOutcome & { ok: false }, { status: 'network_error' | 'http_error' | 'unknown_pairing' | 'rate_limited' }>['status'],
      ...(typeof body.error === 'string' ? { error: body.error } : {}),
      ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
    };
  }
  return {
    ok: false,
    status: 'http_error',
    error: typeof body.error === 'string' ? body.error : `HTTP ${response.status}`,
  };
}
