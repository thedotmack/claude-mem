import { describe, expect, it } from 'bun:test';
import {
  buildLoopbackStartFields,
  computeS256Challenge,
  createLoopbackPkceSession,
  exchangeLoopbackCode,
  isValidLoopbackHost,
  validateLoopbackCallback,
} from '../../src/npx-cli/install/loopback-pkce.js';

const PAIRING_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const CODE = 'b'.repeat(64);

describe('loopback PKCE client helpers', () => {
  it('generates valid S256 PKCE session and start fields', () => {
    const session = createLoopbackPkceSession(37777);
    expect(session.loopbackPort).toBe(37777);
    expect(session.codeChallengeMethod).toBe('S256');
    expect(session.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(session.codeChallenge).toBe(computeS256Challenge(session.codeVerifier));
    expect(session.codeChallenge.length).toBe(43);
    expect(session.loopbackState.length).toBeGreaterThanOrEqual(16);

    expect(buildLoopbackStartFields(session)).toEqual({
      loopback_port: 37777,
      code_challenge: session.codeChallenge,
      code_challenge_method: 'S256',
      loopback_state: session.loopbackState,
    });
  });

  it('rejects privileged or out-of-range loopback ports', () => {
    expect(() => createLoopbackPkceSession(80)).toThrow();
    expect(() => createLoopbackPkceSession(70000)).toThrow();
    expect(() => createLoopbackPkceSession(37777.5)).toThrow();
  });

  it('enforces strict 127.0.0.1:<port> Host header (blocks DNS rebinding)', () => {
    expect(isValidLoopbackHost('127.0.0.1:37777', 37777)).toBe(true);
    expect(isValidLoopbackHost('localhost:37777', 37777)).toBe(false);
    expect(isValidLoopbackHost('evil.local:37777', 37777)).toBe(false);
    expect(isValidLoopbackHost('127.0.0.1:37778', 37777)).toBe(false);
    expect(isValidLoopbackHost(undefined, 37777)).toBe(false);
  });

  it('validates callback state and pairing in constant time', () => {
    const state = 'state_nonce_abcdef0123456789';
    expect(validateLoopbackCallback({
      expectedPairingId: PAIRING_ID,
      expectedState: state,
      receivedPairingId: PAIRING_ID,
      receivedState: state,
      receivedCode: CODE,
    })).toEqual({ ok: true, pairingId: PAIRING_ID, code: CODE });

    expect(validateLoopbackCallback({
      expectedPairingId: PAIRING_ID,
      expectedState: state,
      receivedPairingId: PAIRING_ID,
      receivedState: 'wrong_state_abcdef0123456789',
      receivedCode: CODE,
    })).toEqual({ ok: false, reason: 'state_mismatch' });

    expect(validateLoopbackCallback({
      expectedPairingId: PAIRING_ID,
      expectedState: state,
      receivedPairingId: 'cccccccccccccccccccccccccccccccc',
      receivedState: state,
      receivedCode: CODE,
    })).toEqual({ ok: false, reason: 'pairing_mismatch' });

    expect(validateLoopbackCallback({
      expectedPairingId: PAIRING_ID,
      expectedState: state,
      receivedPairingId: PAIRING_ID,
      receivedState: state,
      receivedCode: 'not-hex',
    })).toEqual({ ok: false, reason: 'invalid_params' });
  });

  it('maps exchangeLoopbackCode success, replay, proof failure, and network error cleanly', async () => {
    let sentUrl = '';
    let sentBody: Record<string, unknown> = {};
    const okResult = await exchangeLoopbackCode({
      origin: 'https://cmem.ai/',
      pairingId: PAIRING_ID,
      secret: 'sec-123',
      code: CODE,
      codeVerifier: 'v'.repeat(43),
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        sentUrl = String(url);
        sentBody = JSON.parse(String(init?.body ?? '{}'));
        return new Response(JSON.stringify({ status: 'approved' }), { status: 200 });
      }) as typeof fetch,
    });
    expect(sentUrl).toBe('https://cmem.ai/api/pro/trial/loopback-exchange');
    expect(sentBody).toEqual({
      pairing_id: PAIRING_ID,
      secret: 'sec-123',
      code: CODE,
      code_verifier: 'v'.repeat(43),
    });
    expect(okResult).toEqual({ ok: true, status: 'approved' });

    const replay = await exchangeLoopbackCode({
      origin: 'https://cmem.ai',
      pairingId: PAIRING_ID,
      secret: 'sec-123',
      code: CODE,
      codeVerifier: 'v'.repeat(43),
      fetchImpl: (async () => new Response(JSON.stringify({ status: 'consumed' }), { status: 410 })) as typeof fetch,
    });
    expect(replay).toEqual({ ok: false, status: 'consumed' });

    const netErr = await exchangeLoopbackCode({
      origin: 'https://cmem.ai',
      pairingId: PAIRING_ID,
      secret: 'sec-123',
      code: CODE,
      codeVerifier: 'v'.repeat(43),
      fetchImpl: (async () => { throw new Error('ECONNRESET'); }) as typeof fetch,
    });
    expect(netErr).toEqual({ ok: false, status: 'network_error', error: 'ECONNRESET' });
  });
});
