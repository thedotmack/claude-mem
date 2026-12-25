import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { postHogAliasCalls } from '../preload';
import { linkCloudSyncIdentity, __resetTelemetryForTests } from '../../src/services/telemetry/telemetry';
import {
  getOrCreateAnonymousDistinctId,
  getOrCreateInstallId,
  getTelemetryConfigPath,
  loadTelemetryConfig,
} from '../../src/services/telemetry/consent';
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

describe('Cloud Sync PostHog identity linking', () => {
  const userA = '11111111-2222-4333-8444-555555555555';
  const userB = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  it('aliases installId onto the Cloud Sync user UUID once and leaves anonymousId untouched', () => {
    const installId = getOrCreateInstallId();
    const anonId = getOrCreateAnonymousDistinctId();
    expect(anonId).not.toBe(installId);

    expect(linkCloudSyncIdentity(userA.toUpperCase())).toBe(true);
    expect(postHogAliasCalls).toEqual([{ distinctId: userA, alias: installId }]);
    expect(loadTelemetryConfig()?.linkedCloudSyncUserId).toBe(userA);

    // Repeated calls for the same account are no-ops.
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls.length).toBe(1);

    // Switching to another valid account links the new account once.
    expect(linkCloudSyncIdentity(userB)).toBe(true);
    expect(postHogAliasCalls.length).toBe(2);
    expect(postHogAliasCalls[1]).toEqual({ distinctId: userB, alias: installId });
    expect(loadTelemetryConfig()?.linkedCloudSyncUserId).toBe(userB);
  });

  it('rejects non-UUID values (never accepts emails or arbitrary strings)', () => {
    expect(linkCloudSyncIdentity('user@example.com')).toBe(false);
    expect(linkCloudSyncIdentity('')).toBe(false);
    expect(linkCloudSyncIdentity('not-a-uuid')).toBe(false);
    expect(postHogAliasCalls.length).toBe(0);
  });

  it('respects telemetry opt-out (CLAUDE_MEM_TELEMETRY=0 and DO_NOT_TRACK=1) without touching disk or PostHog', () => {
    process.env.CLAUDE_MEM_TELEMETRY = '0';
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls.length).toBe(0);
    expect(existsSync(getTelemetryConfigPath())).toBe(false);

    delete process.env.CLAUDE_MEM_TELEMETRY;
    process.env.DO_NOT_TRACK = '1';
    expect(linkCloudSyncIdentity(userA)).toBe(false);
    expect(postHogAliasCalls.length).toBe(0);
    expect(existsSync(getTelemetryConfigPath())).toBe(false);
  });

  it('CloudSyncAccountStatusReader links identity on verified 200 response only (not 401 or 500)', async () => {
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

    await makeReader(401, { error: 'unauthorized' }).refresh();
    expect(postHogAliasCalls.length).toBe(0);

    await makeReader(500, { error: 'boom' }).refresh();
    expect(postHogAliasCalls.length).toBe(0);

    await makeReader(200, {
      version: 1,
      plan: 'trial',
      trial: { endsAt: '2026-12-31T00:00:00.000Z', cardSaved: false, addCardUrl: 'https://cmem.ai/go-annual' },
      memories: 4210,
      devices: 1,
      lastSyncAt: '2026-12-24T12:00:00.000Z',
      actionUrl: 'https://cmem.ai/go-annual',
    }).refresh();

    expect(postHogAliasCalls.length).toBe(1);
    expect(postHogAliasCalls[0].distinctId).toBe(userA);
    expect(postHogAliasCalls[0].alias).toBe(getOrCreateInstallId());
  });
});
