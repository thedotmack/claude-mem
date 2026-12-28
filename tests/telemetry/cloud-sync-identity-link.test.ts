import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { postHogAliasCalls } from '../preload';
import { captureCliEvent } from '../../src/services/telemetry/cli-telemetry';
import { linkCloudSyncIdentity, __resetTelemetryForTests } from '../../src/services/telemetry/telemetry';
import {
  ACCOUNT_LINK_VERSION,
  getOrCreateAnonymousDistinctId,
  getOrCreateInstallId,
  getTelemetryConfigPath,
  installIdLinkAllowed,
  loadTelemetryConfig,
  recordTelemetryDecision,
  saveTelemetryConfig,
} from '../../src/services/telemetry/consent';
import { accountLinkStatus } from '../../src/npx-cli/commands/telemetry';
import { CloudSyncAccountStatusReader } from '../../src/services/sync/CloudSyncAccountStatusReader';

const ENV_KEYS = [
  'CLAUDE_MEM_DATA_DIR',
  'CLAUDE_MEM_TELEMETRY',
  'CLAUDE_MEM_TELEMETRY_DEBUG',
  'DO_NOT_TRACK',
];

let tempDir: string;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = mkdtempSync(join(tmpdir(), 'claude-mem-identity-link-'));
  process.env.CLAUDE_MEM_DATA_DIR = tempDir;
  process.env.CLAUDE_MEM_TELEMETRY = '1';
  delete process.env.CLAUDE_MEM_TELEMETRY_DEBUG;
  delete process.env.DO_NOT_TRACK;
  __resetTelemetryForTests();
  postHogAliasCalls.length = 0;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  rmSync(tempDir, { recursive: true, force: true });
  __resetTelemetryForTests();
});

describe('Cloud Sync PostHog identity linking (explicit opt-in)', () => {
  const userA = '11111111-2222-4333-8444-555555555555';
  const userB = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  it('does NOT link when no accountLink answer was recorded (unasked default or plain yes)', () => {
    // Unasked default (no telemetry.json at all)
    expect(installIdLinkAllowed(process.env, loadTelemetryConfig())).toBe(false);
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls.length).toBe(0);
    expect(existsSync(getTelemetryConfigPath())).toBe(false);

    // Plain telemetry opt-in without accountLink opt-in
    recordTelemetryDecision(true);
    expect(installIdLinkAllowed(process.env, loadTelemetryConfig())).toBe(false);
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls.length).toBe(0);

    // Older accountLink version (< ACCOUNT_LINK_VERSION) does not qualify
    saveTelemetryConfig({
      enabled: true,
      installId: getOrCreateInstallId(),
      decidedAt: new Date().toISOString(),
      accountLink: { version: ACCOUNT_LINK_VERSION - 1, at: new Date().toISOString() },
    });
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls.length).toBe(0);
  });

  it('does NOT link when the user said No, and clearing consent removes accountLink', () => {
    recordTelemetryDecision(true, { accountLink: false });
    expect(loadTelemetryConfig()?.accountLink).toBeUndefined();
    expect(loadTelemetryConfig()?.linkDeclinedAt).toBeTruthy();
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls.length).toBe(0);
    expect(accountLinkStatus(process.env, loadTelemetryConfig())).toContain('not linked');

    // Opting in and then disabling telemetry clears accountLink
    recordTelemetryDecision(true, { accountLink: true });
    expect(loadTelemetryConfig()?.accountLink?.version).toBe(ACCOUNT_LINK_VERSION);
    recordTelemetryDecision(false);
    expect(loadTelemetryConfig()?.accountLink).toBeUndefined();
    expect(linkCloudSyncIdentity(userA)).toBe(false);
  });

  it('aliases installId onto the Cloud Sync user UUID once when opted in, leaving anonymousId untouched', () => {
    recordTelemetryDecision(true, { accountLink: true });
    const installId = getOrCreateInstallId();
    const anonId = getOrCreateAnonymousDistinctId();
    expect(anonId).not.toBe(installId);
    expect(accountLinkStatus(process.env, loadTelemetryConfig())).toContain('allowed');

    expect(linkCloudSyncIdentity(userA.toUpperCase())).toBe(true);
    expect(postHogAliasCalls).toEqual([{ distinctId: userA, alias: installId }]);
    expect(loadTelemetryConfig()?.linkedCloudSyncUserId).toBe(userA);

    // Repeated calls for the same account are no-ops.
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls.length).toBe(1);

    // A shared machine must never move the same install history to another account.
    expect(linkCloudSyncIdentity(userB)).toBe(false);
    recordTelemetryDecision(false);
    recordTelemetryDecision(true, { accountLink: true });
    expect(linkCloudSyncIdentity(userB)).toBe(false);
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls).toEqual([{ distinctId: userA, alias: installId }]);
    expect(loadTelemetryConfig()?.linkedCloudSyncUserId).toBe(userA);
  });

  it('queues no alias when a concurrent consent change owns the lock', () => {
    recordTelemetryDecision(true, { accountLink: true });
    const lock = getTelemetryConfigPath() + '.lock';
    mkdirSync(lock);
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls).toHaveLength(0);
    expect(loadTelemetryConfig()?.linkedCloudSyncUserId).toBeUndefined();
    rmSync(lock, { recursive: true });
    recordTelemetryDecision(true, { accountLink: false });
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls).toHaveLength(0);
  });

  it('keeps the installer OS on the lifecycle ID and requires separate account consent to link it', async () => {
    recordTelemetryDecision(true);
    const calls: unknown[] = [];
    const original = globalThis.fetch;
    try {
      globalThis.fetch = (async (_url, init) => {
        calls.push(JSON.parse(String(init?.body)));
        return new Response(null, { status: 204 });
      }) as typeof fetch;
      await captureCliEvent('install_completed', { is_update: false }, { person: true });
    } finally {
      globalThis.fetch = original;
    }
    const installId = getOrCreateInstallId();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      event: 'install_completed', distinct_id: installId, properties: { os: process.platform, is_update: false },
    });
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls).toHaveLength(0);
    recordTelemetryDecision(true, { accountLink: true });
    expect(linkCloudSyncIdentity(userA)).toBe(true);
    expect(postHogAliasCalls).toEqual([{ distinctId: userA, alias: installId }]);
  });

  it('debug mode prints without recording linkedCloudSyncUserId so a later normal run still sends the alias', () => {
    recordTelemetryDecision(true, { accountLink: true });
    const installId = getOrCreateInstallId();

    process.env.CLAUDE_MEM_TELEMETRY_DEBUG = '1';
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls.length).toBe(0);
    expect(loadTelemetryConfig()?.linkedCloudSyncUserId).toBeUndefined();

    delete process.env.CLAUDE_MEM_TELEMETRY_DEBUG;
    expect(linkCloudSyncIdentity(userA)).toBe(true);
    expect(postHogAliasCalls).toEqual([{ distinctId: userA, alias: installId }]);
    expect(loadTelemetryConfig()?.linkedCloudSyncUserId).toBe(userA);
  });

  it('rejects non-UUID values and respects DO_NOT_TRACK / CLAUDE_MEM_TELEMETRY=0 even when opted in', () => {
    recordTelemetryDecision(true, { accountLink: true });
    expect(linkCloudSyncIdentity('user@example.com')).toBe(false);
    expect(linkCloudSyncIdentity('')).toBe(false);
    expect(linkCloudSyncIdentity('not-a-uuid')).toBe(false);
    expect(postHogAliasCalls.length).toBe(0);

    process.env.CLAUDE_MEM_TELEMETRY = '0';
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls.length).toBe(0);

    delete process.env.CLAUDE_MEM_TELEMETRY;
    process.env.DO_NOT_TRACK = '1';
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls.length).toBe(0);
  });

  it('CloudSyncAccountStatusReader links identity only when opted in AND on verified 200 response', async () => {
    const filePath = join(tempDir, 'cloud-sync-account.json');
    const makeReader = (status: number, body: unknown) => new CloudSyncAccountStatusReader({
      token: 'cm_pro_test',
      userId: userA,
      filePath,
      origin: 'https://cmem.ai',
      fetchImpl: async () => new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    const okBody = {
      version: 1,
      plan: 'trial',
      trial: { endsAt: '2026-12-31T00:00:00.000Z', cardSaved: false, addCardUrl: 'https://cmem.ai/go-annual' },
      memories: 4210,
      devices: 1,
      lastSyncAt: '2026-12-24T12:00:00.000Z',
      actionUrl: 'https://cmem.ai/go-annual',
    };

    // Without accountLink opt-in, even 200 OK does not alias
    await makeReader(200, okBody).refresh();
    expect(postHogAliasCalls.length).toBe(0);

    // With accountLink opt-in, 401 and 500 still do not alias
    recordTelemetryDecision(true, { accountLink: true });
    await makeReader(401, { error: 'unauthorized' }).refresh();
    await makeReader(500, { error: 'boom' }).refresh();
    expect(postHogAliasCalls.length).toBe(0);

    // Verified 200 OK aliases once
    await makeReader(200, okBody).refresh();
    expect(postHogAliasCalls.length).toBe(1);
    expect(postHogAliasCalls[0]).toEqual({ distinctId: userA, alias: getOrCreateInstallId() });
  });
});
