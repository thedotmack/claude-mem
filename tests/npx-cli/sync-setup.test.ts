import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectExistingInstallation, existingAccountApprovalUrl, importSummary, runSyncCommand, syncConfigured } from '../../src/npx-cli/commands/sync-setup.js';
import { CloudSyncRoutes } from '../../src/services/worker/http/routes/CloudSyncRoutes.js';
import { clearPortCache } from '../../src/shared/worker-utils.js';
import express from 'express';
import type { Server } from 'node:http';
import { waitForInstallerPairing } from '../../src/npx-cli/commands/install.js';

it('opens existing device approval without a trial length, offer, or checkout', () => {
  const url = existingAccountApprovalUrl('https://cmem.ai/api/pro/trial/claim?pairing=abc&trial=30', 'abc');
  expect(url).toBe('https://cmem.ai/api/pro/trial/claim?pairing=abc');
});

it('reports exactly what the worker confirmed and keeps workspace data out of the terminal', () => {
  const data = { eligible: 5, queued: 2, confirmed: 2, failed: 1, skippedSources: 1, detectedAgents: ['Claude Code'], promptText: 'private text' };
  expect(importSummary(data)).toBe('5 eligible prompts. 2 confirmed synced, 2 queued, 1 failed. 1 sources could not be read.');
  expect(() => importSummary({ ...data, confirmed: -1 })).toThrow('incomplete import counts');
  expect(importSummary({ ...data, syncWaitTimedOut: true })).toContain('still sending when setup stopped waiting');
});

it('distinguishes a missing local source from an empty workspace', () => {
  const data = { eligible: 0, queued: 0, confirmed: 0, failed: 0, skippedSources: 0, detectedAgents: [] };
  expect(importSummary(data)).toContain('No supported transcript source was detected');
  expect(importSummary({ ...data, detectedAgents: ['Codex'] })).toBe('No attributable prompts in this workspace during the last 30 days.');
});

it('validates account and host options before touching the device', async () => {
  expect(await runSyncCommand(['setup', '--account', 'not-a-user-id'])).toBe(1);
  expect(await runSyncCommand(['setup', '--agent', 'unknown-agent'])).toBe(1);
  expect(await runSyncCommand(['setup', '--help'])).toBe(0);
});

describe('sync connect', () => {
  const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const ready = {
    kind: 'ready' as const, userId: owner, hubUrl: 'https://sync.cmem.ai', setupToken: 'fixture-token',
    memory: null, plan: 'cloud_sync' as const, trialEndsAt: null, team: null, teambrainUrl: null,
  };
  let dir: string;
  const savedEnv = { ...process.env };
  const settingsKeys = Object.keys(savedEnv).filter(key => /^CLAUDE_MEM_(CLOUD_SYNC_|WORKER_|RUNTIME|DATA_DIR)/.test(key));
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sync-connect-'));
    for (const key of settingsKeys) delete process.env[key];
    process.env.CLAUDE_MEM_DATA_DIR = dir;
  });
  afterEach(() => {
    delete process.env.CLAUDE_MEM_DATA_DIR;
    delete process.env.CLAUDE_MEM_WORKER_PORT;
    delete process.env.CLAUDE_MEM_CLOUD_SYNC_USER_ID;
    delete process.env.CLAUDE_MEM_CLOUD_SYNC_TOKEN;
    for (const key of settingsKeys) process.env[key] = savedEnv[key];
    rmSync(dir, { recursive: true, force: true });
    mock.restore();
  });
  function fixture(initial: object = {}) {
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify(initial));
    const approve = mock(async () => ready);
    const restart = mock(async () => true);
    const verify = mock(async () => restart.mock.calls.length > 0);
    const start = mock(async () => true);
    return { settingsPath, start, verify, approve, restart };
  }

  it('rejects missing, invalid, ambiguous and import-only parameters', async () => {
    spyOn(console, 'error').mockImplementation(() => {});
    for (const args of [[], ['--account', 'bad'], ['--account', owner, '--account', other],
      ['--account', owner, '--agent', 'codex-cli'], ['--account', owner, 'setup']]) {
      expect(await runSyncCommand(['connect', ...args])).toBe(1);
    }
  });

  it('discloses scope before approval, preserves the provider and verifies the saved connection', async () => {
    const original = { env: { CLAUDE_MEM_PROVIDER: 'claude', OTHER: 'kept' }, sibling: true };
    const deps = fixture(original);
    const screen = spyOn(console, 'log').mockImplementation(() => {});
    deps.approve.mockImplementation(async () => {
      expect(screen.mock.calls.flat().join(' ')).toContain('including queued records');
      return ready;
    });
    await connectExistingInstallation(owner, deps);
    expect(deps.verify.mock.calls).toEqual([[owner], [owner]]);
    expect(deps.approve.mock.calls).toEqual([[owner, 'sync_connect']]);
    expect(deps.restart).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(deps.settingsPath, 'utf8'))).toEqual({
      ...original, env: {
        ...original.env, CLAUDE_MEM_CLOUD_SYNC_TOKEN: ready.setupToken, CLAUDE_MEM_CLOUD_SYNC_USER_ID: owner,
        CLAUDE_MEM_CLOUD_SYNC_HUB_URL: ready.hubUrl, CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: '',
        CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: expect.any(String), CLAUDE_MEM_PRO_PLAN: 'cloud_sync',
      },
    });
    if (process.platform !== 'win32') expect(statSync(deps.settingsPath).mode & 0o777).toBe(0o600);
    expect(screen.mock.calls.flat().join(' ')).not.toContain(ready.setupToken);
    expect(screen.mock.calls.flat().join(' ')).not.toContain(owner);
    expect(screen.mock.calls.flat().join(' ')).toContain('return to your Cloud Sync page');
  });

  it('keeps records made before leaving a seat out of a different account, and only then', async () => {
    const before = Date.now();
    const switched = fixture({ CLAUDE_MEM_CLOUD_SYNC_USER_ID: '', CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID: other });
    await connectExistingInstallation(owner, switched);
    const saved = JSON.parse(readFileSync(switched.settingsPath, 'utf8'));
    expect(Number(saved.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH)).toBeGreaterThanOrEqual(before);
    expect(saved.CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID).toBe('');

    const returned = fixture({ CLAUDE_MEM_CLOUD_SYNC_USER_ID: '', CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID: owner });
    await connectExistingInstallation(owner, returned);
    const same = JSON.parse(readFileSync(returned.settingsPath, 'utf8'));
    expect(same.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH).toBeUndefined();
    expect(same.CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID).toBe('');
  });

  it('checks an existing connection without another approval, write or restart', async () => {
    const deps = fixture({ CLAUDE_MEM_CLOUD_SYNC_USER_ID: owner, CLAUDE_MEM_CLOUD_SYNC_TOKEN: ready.setupToken });
    const original = readFileSync(deps.settingsPath, 'utf8');
    deps.verify.mockResolvedValue(true);
    const screen = spyOn(console, 'log').mockImplementation(() => {});
    await connectExistingInstallation(owner, deps);
    const text = screen.mock.calls.flat().join(' ');
    expect(text).toContain('already connected');
    expect(text).not.toContain(ready.setupToken);
    expect(text).not.toContain(owner);
    expect(deps.approve).not.toHaveBeenCalled();
    expect(deps.restart).not.toHaveBeenCalled();
    expect(readFileSync(deps.settingsPath, 'utf8')).toBe(original);
  });

  it('keeps a known same-owner device through incomplete approval, retry and restart', async () => {
    const existing = {
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: 'existing-device', CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'Work laptop',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: owner,
    };
    const deps = fixture(existing);
    deps.restart.mockResolvedValue(false);
    await expect(connectExistingInstallation(owner, deps)).rejects.toThrow('Restart');
    const saved = readFileSync(deps.settingsPath, 'utf8');
    expect(JSON.parse(saved)).toMatchObject({ ...existing, CLAUDE_MEM_CLOUD_SYNC_TOKEN: ready.setupToken });
    deps.verify.mockResolvedValue(false);
    await expect(connectExistingInstallation(owner, deps)).rejects.toThrow('Existing sync settings');
    deps.verify.mockResolvedValue(true);
    await connectExistingInstallation(owner, deps);
    expect(deps.approve).toHaveBeenCalledTimes(1);
    expect(deps.restart).toHaveBeenCalledTimes(1);
    expect(readFileSync(deps.settingsPath, 'utf8')).toBe(saved);
  });

  it('stops before approval for conflicting settings, overrides or an unverified worker', async () => {
    for (const initial of [
      { CLAUDE_MEM_CLOUD_SYNC_USER_ID: other }, { CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://custom.example' },
      { CLAUDE_MEM_WORKER_URL: 'https://remote.example' }, { CLAUDE_MEM_WORKER_HOST: '192.0.2.1' },
    ]) {
      const deps = fixture(initial);
      await expect(connectExistingInstallation(owner, deps)).rejects.toThrow();
      expect(deps.start).not.toHaveBeenCalled();
      expect(readFileSync(deps.settingsPath, 'utf8')).toBe(JSON.stringify(initial));
    }
    const deps = fixture();
    process.env.CLAUDE_MEM_CLOUD_SYNC_USER_ID = other;
    await expect(connectExistingInstallation(owner, deps)).rejects.toThrow('different');
    process.env.CLAUDE_MEM_CLOUD_SYNC_USER_ID = owner;
    process.env.CLAUDE_MEM_CLOUD_SYNC_TOKEN = 'override';
    await expect(connectExistingInstallation(owner, deps)).rejects.toThrow('Existing sync settings');
    deps.verify.mockRejectedValue(new Error('worker mismatch'));
    await expect(connectExistingInstallation(owner, deps)).rejects.toThrow('worker mismatch');
    expect(deps.approve).not.toHaveBeenCalled();
    expect(readFileSync(deps.settingsPath, 'utf8')).toBe('{}');
  });

  it('refuses stale approvals and does not replace a connection made while the browser was open', async () => {
    for (const change of [{ userId: other }, { hubUrl: 'https://other.example' }, { plan: 'none' as const }]) {
      const deps = fixture();
      await expect(connectExistingInstallation(owner, { ...deps, approve: async () => ({ ...ready, ...change }) })).rejects.toThrow();
      expect(readFileSync(deps.settingsPath, 'utf8')).toBe('{}');
      expect(deps.restart).not.toHaveBeenCalled();
    }
    const deps = fixture();
    const different = JSON.stringify({ CLAUDE_MEM_CLOUD_SYNC_USER_ID: other });
    deps.approve.mockImplementation(async () => {
      writeFileSync(deps.settingsPath, different);
      return ready;
    });
    await expect(connectExistingInstallation(owner, deps)).rejects.toThrow('different');
    expect(readFileSync(deps.settingsPath, 'utf8')).toBe(different);
    expect(existsSync(deps.settingsPath + '.sync-connect.lock')).toBe(false);
    expect(deps.restart).not.toHaveBeenCalled();
  });

  it('cannot replace a concurrent approval between the final read and write', async () => {
    const deps = fixture();
    const lock = deps.settingsPath + '.sync-connect.lock';
    deps.approve.mockImplementationOnce(async () => {
      // A different command already checked the same unpaired settings.
      mkdirSync(lock);
      return ready;
    });
    await expect(connectExistingInstallation(owner, deps)).rejects.toThrow('Another Cloud Sync connection');
    expect(readFileSync(deps.settingsPath, 'utf8')).toBe('{}');
    expect(deps.restart).not.toHaveBeenCalled();
    expect(existsSync(lock)).toBe(true);
    rmSync(lock, { recursive: true });
    await connectExistingInstallation(owner, deps);
    expect(existsSync(lock)).toBe(false);
    expect(deps.restart).toHaveBeenCalledTimes(1);
  });

  it('pins the selected profile and worker through start, approval and restart', async () => {
    const deps = fixture({ CLAUDE_MEM_WORKER_PORT: '41000' });
    deps.start.mockImplementation(async () => {
      process.env.CLAUDE_MEM_WORKER_PORT = '41001';
      return true;
    });
    await expect(connectExistingInstallation(owner, deps)).rejects.toThrow('address changed');
    expect(deps.verify).not.toHaveBeenCalled();

    const redirected = fixture();
    redirected.approve.mockImplementation(async () => {
      process.env.CLAUDE_MEM_DATA_DIR = join(dir, 'other');
      return ready;
    });
    await expect(connectExistingInstallation(owner, redirected)).rejects.toThrow('local Claude-Mem worker');
    expect(redirected.restart).not.toHaveBeenCalled();
    expect(readFileSync(redirected.settingsPath, 'utf8')).toBe('{}');
    process.env.CLAUDE_MEM_DATA_DIR = dir;

    const moved = fixture();
    moved.restart.mockImplementation(async () => {
      process.env.CLAUDE_MEM_WORKER_PORT = '41002';
      return true;
    });
    await expect(connectExistingInstallation(owner, moved)).rejects.toThrow('address changed');
    expect(moved.verify).toHaveBeenCalledTimes(1);
  });

  it('handles expired codes without recommending installation or silently accepting a legacy plan', async () => {
    const pairing = {
      pairingId: 'fixture', secret: 'fixture-secret', userCode: 'ABCD-1234', authorizationUrl: 'https://cmem.ai/login',
      checkoutUrl: 'https://cmem.ai/api/pro/trial/claim', pollIntervalMs: 1, expiresAt: Date.now() + 5000,
    };
    const fetch = spyOn(globalThis, 'fetch');
    fetch.mockResolvedValueOnce(Response.json({}, { status: 410 }));
    expect(await waitForInstallerPairing(pairing, 'sync_connect', 'test')).toBeNull();
    fetch.mockResolvedValueOnce(Response.json({ status: 'ready', user_id: owner, setup_token: ready.setupToken, hub_url: ready.hubUrl }));
    expect(await waitForInstallerPairing(pairing, 'sync_connect', 'test')).toMatchObject({ kind: 'ready', plan: 'none' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('syncConfigured — canonical https://sync.cmem.ai verify path', () => {
  const accountUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const otherUuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  let server: Server;
  let port: number;
  let mockCloudSync: {
    workspaceSyncAccount: () => string | null;
    statusWithHubProbe: () => Promise<{ configured: boolean; hub?: { reachable: boolean } }>;
  } | null = null;
  const savedPort = process.env.CLAUDE_MEM_WORKER_PORT;
  const savedHost = process.env.CLAUDE_MEM_WORKER_HOST;

  beforeEach(async () => {
    mockCloudSync = null;
    const app = express();
    app.use(express.json());
    new CloudSyncRoutes({
      getCloudSync: () => mockCloudSync,
    } as never).setupRoutes(app);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', () => resolve()));
    port = (server.address() as { port: number }).port;
    process.env.CLAUDE_MEM_WORKER_PORT = String(port);
    process.env.CLAUDE_MEM_WORKER_HOST = '127.0.0.1';
    clearPortCache();
  });

  afterEach(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (savedPort === undefined) delete process.env.CLAUDE_MEM_WORKER_PORT;
    else process.env.CLAUDE_MEM_WORKER_PORT = savedPort;
    if (savedHost === undefined) delete process.env.CLAUDE_MEM_WORKER_HOST;
    else process.env.CLAUDE_MEM_WORKER_HOST = savedHost;
    clearPortCache();
  });

  it('rejects non-UUID expectedAccount with HTTP 400 from CloudSyncRoutes', async () => {
    await expect(syncConfigured('not-a-uuid')).rejects.toThrow('HTTP 400');
  });

  it('returns false when worker has no Cloud Sync configured yet', async () => {
    mockCloudSync = null;
    expect(await syncConfigured(accountUuid)).toBe(false);
  });

  it('returns true when configured account matches and SyncHub probe succeeds', async () => {
    mockCloudSync = {
      workspaceSyncAccount: () => accountUuid,
      statusWithHubProbe: async () => ({ configured: true, hub: { reachable: true } }),
    };
    expect(await syncConfigured(accountUuid)).toBe(true);
  });

  it('throws when SyncHub probe reports unreachable', async () => {
    mockCloudSync = {
      workspaceSyncAccount: () => accountUuid,
      statusWithHubProbe: async () => ({ configured: true, hub: { reachable: false } }),
    };
    await expect(syncConfigured(accountUuid)).rejects.toThrow('could not reach its authenticated SyncHub');
  });

  it('throws conflict error on HTTP 409 when worker syncs a different account', async () => {
    mockCloudSync = {
      workspaceSyncAccount: () => otherUuid,
      statusWithHubProbe: async () => ({ configured: true, hub: { reachable: true } }),
    };
    await expect(syncConfigured(accountUuid)).rejects.toThrow('connected to a different account');
  });

  it('recommends updating worker when /api/sync/setup/verify returns 404 on an older worker', async () => {
    const oldApp = express();
    const oldServer = oldApp.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => oldServer.once('listening', () => resolve()));
    try {
      process.env.CLAUDE_MEM_WORKER_PORT = String((oldServer.address() as { port: number }).port);
      clearPortCache();
      await expect(syncConfigured(accountUuid)).rejects.toThrow('npx claude-mem@latest update');
    } finally {
      await new Promise<void>(resolve => oldServer.close(() => resolve()));
    }
  });
});
