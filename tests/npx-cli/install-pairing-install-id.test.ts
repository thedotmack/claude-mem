import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  ACCOUNT_LINK_VERSION,
  getOrCreateInstallId,
  getTelemetryConfigPath,
  installIdForSignIn,
  installIdLinkAllowed,
  loadTelemetryConfig,
  recordTelemetryDecision,
} from '../../src/services/telemetry/consent.js';
import {
  buildInstallerOAuthStartBody,
  setInstallerSignupContext,
  startInstallerOAuthPairing,
} from '../../src/npx-cli/commands/install.js';

const ENV_KEYS = ['CLAUDE_MEM_DATA_DIR', 'CLAUDE_MEM_TELEMETRY', 'DO_NOT_TRACK'];
const savedEnv: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
let dataDir: string;
let sent: Array<{ url: string; body: Record<string, unknown> }>;

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  dataDir = mkdtempSync(join(tmpdir(), 'cmem-pairing-install-id-'));
  process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  delete process.env.CLAUDE_MEM_TELEMETRY;
  delete process.env.DO_NOT_TRACK;
  sent = [];
  setInstallerSignupContext({});
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response('', { status: 503 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  setInstallerSignupContext({});
  try { chmodSync(dataDir, 0o700); } catch { /* already writable or removed */ }
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  rmSync(dataDir, { recursive: true, force: true });
});

describe('install_id in POST /api/installer/oauth/start', () => {
  it('adds install_id to the body only for a valid v4 UUID', () => {
    const installId = '7f3c2a10-1b2c-4d3e-8f40-5a6b7c8d9e0f';
    expect(buildInstallerOAuthStartBody('npx-installer', 'host', { installId }))
      .toEqual({ source: 'npx-installer', device_name: 'host', install_id: installId });

    for (const invalid of ['', 'me@example.com', 'not-a-uuid', '7f3c2a10-1b2c-1d3e-8f40-5a6b7c8d9e0f']) {
      expect(buildInstallerOAuthStartBody('npx-installer', 'host', { installId: invalid }))
        .toEqual({ source: 'npx-installer', device_name: 'host' });
    }
  });

  it('sends persisted install_id in the body (never the URL) when account-link consent is active, and omits it on opt-out', async () => {
    recordTelemetryDecision(true, { accountLink: true });
    const installId = getOrCreateInstallId();

    await startInstallerOAuthPairing();
    process.env.DO_NOT_TRACK = '1';
    await startInstallerOAuthPairing();
    delete process.env.DO_NOT_TRACK;
    process.env.CLAUDE_MEM_TELEMETRY = 'off';
    await startInstallerOAuthPairing();
    delete process.env.CLAUDE_MEM_TELEMETRY;
    recordTelemetryDecision(false);
    await startInstallerOAuthPairing();

    expect(sent).toHaveLength(4);
    expect(sent[0].body.install_id).toBe(installId);
    expect(sent[0].url).not.toContain(installId);
    expect(sent[1].body).not.toHaveProperty('install_id');
    expect(sent[2].body).not.toHaveProperty('install_id');
    expect(sent[3].body).not.toHaveProperty('install_id');
  });

  it('omits install_id without explicit account-link consent (unasked default, env-only, plain yes, declined, or older version)', async () => {
    // 1. Unasked default (no telemetry.json) — must not create telemetry.json either.
    await startInstallerOAuthPairing();
    expect(sent[0].body).not.toHaveProperty('install_id');
    expect(existsSync(getTelemetryConfigPath())).toBe(false);

    // 2. CLAUDE_MEM_TELEMETRY=on alone is not account-link consent.
    process.env.CLAUDE_MEM_TELEMETRY = 'on';
    await startInstallerOAuthPairing();
    expect(sent[1].body).not.toHaveProperty('install_id');

    // 3. Plain telemetry opt-in without accountLink opt-in.
    recordTelemetryDecision(true);
    await startInstallerOAuthPairing();
    expect(sent[2].body).not.toHaveProperty('install_id');

    // 4. Explicit decline to account linking.
    recordTelemetryDecision(true, { accountLink: false });
    await startInstallerOAuthPairing();
    expect(sent[3].body).not.toHaveProperty('install_id');

    // 5. Older accountLink wording version (< ACCOUNT_LINK_VERSION).
    writeFileSync(getTelemetryConfigPath(), JSON.stringify({
      enabled: true,
      installId: '7f3c2a10-1b2c-4d3e-8f40-5a6b7c8d9e0f',
      decidedAt: '2026-01-01T00:00:00.000Z',
      accountLink: { version: ACCOUNT_LINK_VERSION - 1, at: '2026-01-01T00:00:00.000Z' },
    }));
    await startInstallerOAuthPairing();
    expect(sent[4].body).not.toHaveProperty('install_id');
  });

  it('carries install_id on TeamBrain join and browser setup pairings under the same consent gate', async () => {
    const flow = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    recordTelemetryDecision(true, { accountLink: true });
    const installId = getOrCreateInstallId();

    await startInstallerOAuthPairing({ source: 'teambrain_join', teamInvite: 'tb_inv_test123' });
    await startInstallerOAuthPairing({ setupFlowId: flow });

    expect(sent[0].body).toMatchObject({ source: 'teambrain_join', team_invite: 'tb_inv_test123', install_id: installId });
    expect(sent[1].body).toMatchObject({ setup_flow_id: flow, install_id: installId });
  });

  it('never throws or blocks sign-in when telemetry.json is locked or the data directory is read-only', async () => {
    recordTelemetryDecision(true, { accountLink: true });
    const existing = loadTelemetryConfig()!;

    // When installId is already persisted, a held lock does not prevent reading it.
    mkdirSync(`${getTelemetryConfigPath()}.lock`);
    expect(installIdForSignIn()).toBe(existing.installId);
    rmSync(`${getTelemetryConfigPath()}.lock`, { recursive: true, force: true });

    // When accountLink is saved without an installId yet, minting one needs the lock:
    // a held lock must return null cleanly and let pairing proceed without install_id.
    writeFileSync(getTelemetryConfigPath(), JSON.stringify({ ...existing, installId: '' }));
    expect(installIdLinkAllowed(process.env, loadTelemetryConfig())).toBe(true);
    mkdirSync(`${getTelemetryConfigPath()}.lock`);
    expect(installIdForSignIn()).toBeNull();
    await startInstallerOAuthPairing();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).not.toHaveProperty('install_id');
    rmSync(`${getTelemetryConfigPath()}.lock`, { recursive: true, force: true });

    // Read-only data dir when installId is missing must also degrade cleanly.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      chmodSync(dataDir, 0o500);
      expect(installIdForSignIn()).toBeNull();
      await startInstallerOAuthPairing();
      expect(sent).toHaveLength(2);
      expect(sent[1].body).not.toHaveProperty('install_id');
    }
  });
});
