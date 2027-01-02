import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import express from 'express';
import http from 'node:http';
import type { Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkViewRoutes } from '../../../../src/services/worker/http/routes/WorkViewRoutes.js';
import { FILE_ONLY_SETTING_KEYS, SECRET_SETTING_KEYS } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';
import { SetupScan } from '../../../../src/services/prompt-import/setup-scan.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';

const FIXTURE_HOME = join(import.meta.dir, '..', '..', '..', 'fixtures', 'prompt-import', 'home');
const scratchRoot = join(import.meta.dir, '..', '..', '..', '..', '.scratch', 'test-runs');
mkdirSync(scratchRoot, { recursive: true });
const dir = mkdtempSync(join(scratchRoot, 'setup-loopback-remote-'));
const statePath = join(dir, 'setup-state.json');
const settingsPath = join(dir, 'settings.json');

let server: Server;
let routes: WorkViewRoutes;
let store: SessionStore | null = null;
let port = 0;
let origin = '';
let sandboxHome = '';
const controllers: AbortController[] = [];

async function start(options: {
  setupScan?: SetupScan | null;
  loopbackAckTimeoutMs?: number;
  keepaliveIntervalMs?: number;
  pollIntervalMs?: number;
  homeDir?: string;
} = {}) {
  sandboxHome = options.homeDir ?? mkdtempSync(join(dir, 'home-'));
  routes = new WorkViewRoutes({
    databasePath: join(FIXTURE_HOME, 'no-work-state.db'),
    reviewPath: ':memory:',
    pollIntervalMs: options.pollIntervalMs ?? 50,
    keepaliveIntervalMs: options.keepaliveIntervalMs,
    loopbackAckTimeoutMs: options.loopbackAckTimeoutMs,
    humanCopy: null,
    ledgerDir: null,
    setupScan: options.setupScan ?? null,
    setupStatePath: statePath,
    settingsPath,
    remoteMcpOptions: {
      homeDir: sandboxHome,
      platform: 'darwin',
      env: {},
    },
  });
  const app = express();
  app.use(express.json());
  routes.setupRoutes(app);
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  port = address.port;
  origin = `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  while (controllers.length) controllers.pop()!.abort();
  routes.close();
  store?.close();
  store = null;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  rmSync(statePath, { force: true });
  rmSync(settingsPath, { force: true });
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Raw HTTP request so tests can send explicit Host headers (Node/Bun fetch forbids setting Host). */
function rawGet(path: string, headers: Record<string, string> = {}): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('setup loopback callback security & lifecycle', () => {
  const validPairing = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
  const validState = 'S9xK2pL4mN8qR0tV6wY3zA5bC7dE1fG9';
  const validCode = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  it('rejects secrets/codeVerifier on POST /api/setup/loopback and enforces strict Host + timing-safe state on GET /api/setup/callback', async () => {
    await start({ loopbackAckTimeoutMs: 1_000 });

    // Security invariant: worker must NEVER accept pairing secret or PKCE code_verifier.
    const withSecret = await fetch(`${origin}/api/setup/loopback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: validPairing, loopbackState: validState, secret: 'never-send-this' }),
    });
    expect(withSecret.status).toBe(400);

    const withVerifier = await fetch(`${origin}/api/setup/loopback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: validPairing, loopbackState: validState, codeVerifier: 'never-send-this' }),
    });
    expect(withVerifier.status).toBe(400);

    // No active registration -> 400 with strict CSP and no-store/no-referrer headers.
    const noReg = await rawGet(`/api/setup/callback?code=${validCode}&state=${validState}&pairing=${validPairing}`, {
      Host: `127.0.0.1:${port}`,
    });
    expect(noReg.status).toBe(400);
    expect(noReg.headers['cache-control']).toBe('no-store');
    expect(noReg.headers['referrer-policy']).toBe('no-referrer');
    expect(noReg.headers['content-security-policy']).toContain("script-src 'none'");

    // Register valid pairingId + loopbackState.
    const reg = await fetch(`${origin}/api/setup/loopback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: validPairing, loopbackState: validState }),
    });
    expect(reg.status).toBe(200);

    // Bad Host headers (DNS rebinding / localhost alias) MUST be rejected with 403.
    for (const badHost of [`localhost:${port}`, `evil.local:${port}`, `127.0.0.1:${port + 1}`, 'evil.example']) {
      const res = await rawGet(`/api/setup/callback?code=${validCode}&state=${validState}&pairing=${validPairing}`, {
        Host: badHost,
      });
      expect(res.status, `Host=${badHost}`).toBe(403);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    }

    // Wrong state or wrong pairing MUST be rejected with 403.
    const badState = await rawGet(`/api/setup/callback?code=${validCode}&state=WRONG_STATE_VALUE_1234567890&pairing=${validPairing}`, {
      Host: `127.0.0.1:${port}`,
    });
    expect(badState.status).toBe(403);

    const badPairing = await rawGet(`/api/setup/callback?code=${validCode}&state=${validState}&pairing=ffffffffffffffffffffffffffffffff`, {
      Host: `127.0.0.1:${port}`,
    });
    expect(badPairing.status).toBe(403);

    // Malformed non-64-hex code is rejected with 400.
    const badCode = await rawGet(`/api/setup/callback?code=not-64-hex&state=${validState}&pairing=${validPairing}`, {
      Host: `127.0.0.1:${port}`,
    });
    expect(badCode.status).toBe(400);

    // DELETE clears registration cleanly so subsequent callback fails with 400.
    const del = await fetch(`${origin}/api/setup/loopback`, { method: 'DELETE' });
    expect(del.status).toBe(200);
    const afterDel = await rawGet(`/api/setup/callback?code=${validCode}&state=${validState}&pairing=${validPairing}`, {
      Host: `127.0.0.1:${port}`,
    });
    expect(afterDel.status).toBe(400);
  });

  it('hands off code via /api/setup/loopback/wait, waits for ack, and returns 303 stripping code/state', async () => {
    await start({ loopbackAckTimeoutMs: 2_000 });
    await fetch(`${origin}/api/setup/loopback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: validPairing, loopbackState: validState }),
    });

    // Installer starts long-polling /api/setup/loopback/wait.
    const waitPromise = fetch(`${origin}/api/setup/loopback/wait?timeoutMs=3000`);

    // Browser hits GET /api/setup/callback with valid Host, state, pairing, code.
    const callbackPromise = rawGet(
      `/api/setup/callback?code=${encodeURIComponent(validCode)}&state=${encodeURIComponent(validState)}&pairing=${validPairing}`,
      { Host: `127.0.0.1:${port}` },
    );

    const waitRes = await waitPromise;
    expect(waitRes.status).toBe(200);
    expect(await waitRes.json()).toEqual({ pairingId: validPairing, code: validCode });

    // Installer exchanges code with Pro and acks the worker.
    const ackRes = await fetch(`${origin}/api/setup/loopback/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: validPairing, ok: true }),
    });
    expect(ackRes.status).toBe(200);

    // Callback finishes with 303 See Other stripping code and state from Location.
    const callbackRes = await callbackPromise;
    expect(callbackRes.status).toBe(303);
    expect(callbackRes.headers.location).toBe(`http://127.0.0.1:${port}/?setup=1&step=finish-setup&connected=1`);
    expect(callbackRes.headers.location).not.toContain(validCode);
    expect(callbackRes.headers.location).not.toContain(validState);
    expect(callbackRes.headers['cache-control']).toBe('no-store');
    expect(callbackRes.headers['referrer-policy']).toBe('no-referrer');
  });

  it('falls back to 303 /?setup=1 stripping code/state when installer ack times out, and /wait returns 204 when idle', async () => {
    await start({ loopbackAckTimeoutMs: 60 });

    // Idle wait returns 204 cleanly.
    const idleWait = await fetch(`${origin}/api/setup/loopback/wait?timeoutMs=100`);
    expect(idleWait.status).toBe(204);

    await fetch(`${origin}/api/setup/loopback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingId: validPairing, loopbackState: validState }),
    });

    // No installer calls /ack -> callback still returns 303 stripping code/state after timeout.
    const callbackRes = await rawGet(
      `/api/setup/callback?code=${encodeURIComponent(validCode)}&state=${encodeURIComponent(validState)}&pairing=${validPairing}`,
      { Host: `127.0.0.1:${port}` },
    );
    expect(callbackRes.status).toBe(303);
    expect(callbackRes.headers.location).toBe(`http://127.0.0.1:${port}/?setup=1`);
    expect(callbackRes.headers.location).not.toContain(validCode);
    expect(callbackRes.headers.location).not.toContain(validState);
    expect(callbackRes.headers['cache-control']).toBe('no-store');
    expect(callbackRes.headers['referrer-policy']).toBe('no-referrer');
  });
});

describe('POST /api/setup/remote-agents, token redaction & TeamBrain guard', () => {
  const secretMcpToken = 'cm_pro_mcp_read_only_secret_9876543210';

  it('redacts CLAUDE_MEM_CLOUD_SYNC_MCP_TOKEN from /api/settings and /api/setup/state, writes configs locally, and returns receipts without leaking token', async () => {
    expect(FILE_ONLY_SETTING_KEYS.has('CLAUDE_MEM_CLOUD_SYNC_MCP_TOKEN')).toBe(true);
    expect(SECRET_SETTING_KEYS.has('CLAUDE_MEM_CLOUD_SYNC_MCP_TOKEN')).toBe(true);

    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_PRO_PLAN: 'cloud_sync',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'cm_pro_sync_secret_xyz',
      CLAUDE_MEM_CLOUD_SYNC_MCP_TOKEN: secretMcpToken,
    }, null, 2));

    await start();

    // GET /api/setup/state exposes only boolean hasMcpToken, NEVER the token value.
    const stateRes = await fetch(`${origin}/api/setup/state`);
    const stateRaw = await stateRes.text();
    expect(stateRaw).not.toContain(secretMcpToken);
    const parsedState = JSON.parse(stateRaw);
    expect(parsedState.hasMcpToken).toBe(true);
    expect(parsedState.teambrainSeat).toBeUndefined();

    // Cross-origin POST /api/setup/remote-agents is refused with 403.
    const badOrigin = await fetch(`${origin}/api/setup/remote-agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ agents: ['cursor'] }),
    });
    expect(badOrigin.status).toBe(403);

    // Same-origin POST writes Cursor + Claude Code configs in sandboxHome with 0600 permissions.
    const connectRes = await fetch(`${origin}/api/setup/remote-agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ agents: ['cursor', 'claude-code'] }),
    });
    expect(connectRes.status).toBe(200);
    const connectText = await connectRes.text();
    // Response receipts MUST NEVER contain the token.
    expect(connectText).not.toContain(secretMcpToken);
    const { results } = JSON.parse(connectText) as { results: Array<{ id: string; status: string; path?: string }> };
    expect(results.map(r => [r.id, r.status])).toEqual([
      ['cursor', 'connected'],
      ['claude-code', 'connected'],
    ]);

    const cursorConfigPath = join(sandboxHome, '.cursor', 'mcp.json');
    expect(existsSync(cursorConfigPath)).toBe(true);
    const cursorConfig = JSON.parse(readFileSync(cursorConfigPath, 'utf8'));
    expect(cursorConfig.mcpServers.cmem).toEqual({
      url: 'https://cmem.ai/api/mcp',
      headers: { Authorization: `Bearer ${secretMcpToken}` },
    });
    expect(statSync(cursorConfigPath).mode & 0o777).toBe(0o600);

    // Idempotent second call returns 'updated'.
    const secondRes = await fetch(`${origin}/api/setup/remote-agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ agents: ['cursor'] }),
    });
    const secondBody = await secondRes.json() as { results: Array<{ id: string; status: string }> };
    expect(secondBody.results).toEqual([expect.objectContaining({ id: 'cursor', status: 'updated' })]);
  });

  it('blocks unauthenticated remote MCP config writes for TeamBrain seat-only accounts even if a stale token exists', async () => {
    writeFileSync(settingsPath, JSON.stringify({
      CLAUDE_MEM_PRO_PLAN: 'teambrain_seat',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'cm_pro_seat_sync_token',
      CLAUDE_MEM_CLOUD_SYNC_MCP_TOKEN: secretMcpToken,
    }, null, 2));

    await start();

    const stateRes = await fetch(`${origin}/api/setup/state`);
    const stateRaw = await stateRes.text();
    expect(stateRaw).not.toContain(secretMcpToken);
    const parsedState = JSON.parse(stateRaw);
    expect(parsedState.teambrainSeat).toBe(true);
    expect(parsedState.hasMcpToken).toBeUndefined();

    const res = await fetch(`${origin}/api/setup/remote-agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ agents: ['cursor', 'claude-code'] }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { results: Array<{ id: string; status: string }> };
    expect(body.results.map(r => [r.id, r.status])).toEqual([
      ['cursor', 'needs_oauth'],
      ['claude-code', 'needs_oauth'],
    ]);
    // Zero files written for TeamBrain seat accounts.
    expect(existsSync(join(sandboxHome, '.cursor', 'mcp.json'))).toBe(false);
    expect(existsSync(join(sandboxHome, '.claude.json'))).toBe(false);
  });
});

describe('SSE independent keepalive and idempotent scan consent', () => {
  it('emits : keepalive SSE comments independently of snapshot polling', async () => {
    await start({ pollIntervalMs: 60_000, keepaliveIntervalMs: 30 });
    const controller = new AbortController();
    controllers.push(controller);
    const response = await fetch(`${origin}/api/work-view/events`, { signal: controller.signal });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';
    const deadline = Date.now() + 2_000;
    while (!seen.includes(': keepalive\n\n') && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += decoder.decode(value, { stream: true });
    }
    controller.abort();
    expect(seen).toContain(': keepalive\n\n');
  });

  it('handles duplicate POST /api/setup/scan/consent idempotently without 409 and never fails when upload is declined', async () => {
    store = new SessionStore(':memory:');
    const setupScan = new SetupScan({
      getStore: () => store!,
      now: () => Date.parse('2026-10-10T00:00:00.000Z'),
      progressIntervalMs: 0,
      scanOptions: { homeDirectory: FIXTURE_HOME, resolveProject: () => 'fixture' },
    });
    setupScan.setExtractor(async () => {
      throw new Error('Transient local extractor failure');
    });
    await start({ setupScan });

    expect((await fetch(`${origin}/api/setup/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: '{}',
    })).status).toBe(202);
    await setupScan.finished();
    expect(setupScan.state().phase).toBe('awaiting-consent');

    // Declining upload MUST finish cleanly even if extractor throws.
    const first = await fetch(`${origin}/api/setup/scan/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ upload: false }),
    });
    expect(first.status).toBe(200);
    expect((await first.json()).phase).toBe('done');

    // Duplicate click / stale SSE retry MUST return 200 idempotently, never 409.
    const second = await fetch(`${origin}/api/setup/scan/consent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ upload: false }),
    });
    expect(second.status).toBe(200);
    expect((await second.json()).phase).toBe('done');
  });
});
