import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as prompts from '@clack/prompts';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  captureInstallCompleted, promptTelemetryOptIn, setInstallerSignupContext, startInstallerOAuthPairing,
} from '../../src/npx-cli/commands/install.js';
import { captureCliEvent } from '../../src/services/telemetry/cli-telemetry.js';
import {
  ACCOUNT_LINK_VERSION, claimCloudSyncAlias, consentedInstallId, loadTelemetryConfig, recordTelemetryDecision, saveTelemetryConfig,
} from '../../src/services/telemetry/consent.js';

const keys = ['CLAUDE_MEM_DATA_DIR', 'CLAUDE_MEM_TELEMETRY', 'CLAUDE_MEM_TELEMETRY_DEBUG', 'DO_NOT_TRACK'];
const saved: NodeJS.ProcessEnv = {};
const scratch = join(import.meta.dir, '../../.scratch/test-runs');
const setupFlowId = '11111111-2222-4333-8444-555555555555';
let dataDir: string;
let realFetch: typeof fetch;
let requests: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }>;

beforeEach(() => {
  for (const key of keys) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  mkdirSync(scratch, { recursive: true });
  dataDir = mkdtempSync(join(scratch, 'install-account-link-'));
  process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  setInstallerSignupContext({ installState: 'fresh' });
  requests = [];
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    requests.push({ url: String(url), init, body: JSON.parse(String(init.body)) });
    return new Response('{}', { status: 503 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  setInstallerSignupContext({});
  for (const key of keys) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(dataDir, { recursive: true, force: true });
});

describe('installer account-link consent on the wire', () => {
  it('uses the same opted-in UUID for terminal, browser and completion, separate from intent credentials', async () => {
    recordTelemetryDecision(true, { accountLink: true });
    const id = loadTelemetryConfig()!.installId;
    const credentials = { install_id: '1'.repeat(32), intent_token: '2'.repeat(64) };
    writeFileSync(join(dataDir, 'intent-install.json'), JSON.stringify(credentials));

    await startInstallerOAuthPairing();
    await startInstallerOAuthPairing({ setupFlowId, cloudSyncOffer: 'cloud_sync_monthly' });
    // The worker can reserve the verified account after sign-in, before completion.
    expect(claimCloudSyncAlias(id, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')).toBe(true);
    await captureInstallCompleted({ install_id: setupFlowId, is_update: false });

    const [terminal, browser, completion] = requests;
    for (const start of [terminal, browser]) {
      expect(start.url).toBe('https://cmem.ai/api/installer/oauth/start');
      expect(start.init.redirect).toBe('error');
      expect(start.init.headers).toMatchObject({ 'X-Intent-Install-Id': credentials.install_id });
      expect(start.body).toMatchObject({ install_state: 'fresh', install_id: id });
      expect(JSON.stringify(start.body)).not.toContain(credentials.intent_token);
    }
    expect(browser.body).toMatchObject({ setup_flow_id: setupFlowId, cloud_sync_offer: 'cloud_sync_monthly' });
    expect(completion.body).toMatchObject({
      event: 'install_completed', distinct_id: id, properties: { install_id: id, is_update: false },
    });
    expect(completion.body.properties).not.toHaveProperty('$set.install_id');
    await startInstallerOAuthPairing();
    expect(requests[3].body).not.toHaveProperty('install_id');
  });

  it('does not create an ID on sign-in or infer account consent from ordinary analytics', async () => {
    await startInstallerOAuthPairing({ setupFlowId });
    expect(requests[0].body.setup_flow_id).toBe(setupFlowId);
    expect(loadTelemetryConfig()).toBeNull();
    recordTelemetryDecision(true);
    await startInstallerOAuthPairing();
    await captureInstallCompleted({ install_id: setupFlowId });
    const config = loadTelemetryConfig()!;
    saveTelemetryConfig({ ...config, accountLink: { version: 1, at: config.decidedAt } });
    await startInstallerOAuthPairing();
    await captureInstallCompleted({});
    recordTelemetryDecision(true, { accountLink: false });
    await startInstallerOAuthPairing();
    for (const { body } of requests) expect(body.properties ?? body).not.toHaveProperty('install_id');
  });

  it('honors DNT, telemetry overrides, debug mode and revocation during setup', async () => {
    recordTelemetryDecision(true, { accountLink: true });
    for (const [key, value] of [['DO_NOT_TRACK', '1'], ['CLAUDE_MEM_TELEMETRY', 'off'], ['CLAUDE_MEM_TELEMETRY_DEBUG', '1']]) {
      process.env[key] = value;
      await startInstallerOAuthPairing();
      delete process.env[key];
    }
    await startInstallerOAuthPairing();
    expect(requests[3].body.install_id).toBe(loadTelemetryConfig()!.installId);
    recordTelemetryDecision(true, { accountLink: false });
    await captureInstallCompleted({});
    expect(requests[4].body.properties).not.toHaveProperty('install_id');
    recordTelemetryDecision(false);
    await startInstallerOAuthPairing();
    await captureInstallCompleted({});
    expect(requests).toHaveLength(6);
    for (const i of [0, 1, 2, 5]) expect(requests[i].body).not.toHaveProperty('install_id');
  });

  it('rejects malformed IDs and keeps unrelated commands, events and anonymous traffic out', async () => {
    recordTelemetryDecision(true, { accountLink: true });
    const config = loadTelemetryConfig()!;
    await startInstallerOAuthPairing({ source: 'teambrain_join', teamInvite: 'invite' });
    setInstallerSignupContext({});
    await startInstallerOAuthPairing();
    await captureCliEvent('install_failed', { install_id: setupFlowId }, { person: true });
    await captureCliEvent('install_completed', { install_id: setupFlowId });
    expect(requests[3].body.distinct_id).not.toBe(config.installId);
    setInstallerSignupContext({ installState: 'update' });
    saveTelemetryConfig({ ...config, anonymousId: config.installId });
    await startInstallerOAuthPairing();
    await captureInstallCompleted({});
    saveTelemetryConfig({ ...config, installId: 'bad-id' });
    await startInstallerOAuthPairing();
    await captureInstallCompleted({});
    for (const { body } of requests) expect(body.properties ?? body).not.toHaveProperty('install_id');
  });

  it('emits install_id for deferred browser setups (npx-installer-deferred) when accountLink is opted in', async () => {
    recordTelemetryDecision(true, { accountLink: true });
    const id = loadTelemetryConfig()!.installId;
    await startInstallerOAuthPairing({ source: 'npx-installer-deferred', setupFlowId });
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toMatchObject({ source: 'npx-installer-deferred', install_id: id, setup_flow_id: setupFlowId });
  });

  it('persists explicit accountLink opt-in or decline from the interactive CLI telemetry prompt', async () => {
    const answers = [true, true];
    const confirmSpy = spyOn(prompts, 'confirm').mockImplementation((async () => answers.shift()) as typeof prompts.confirm);
    const msgSpy = spyOn(prompts.log, 'message').mockImplementation(() => {});
    const okSpy = spyOn(prompts.log, 'success').mockImplementation(() => {});
    const prevCi = process.env.CI;
    delete process.env.CI;
    try {
      await promptTelemetryOptIn(true);
      const optedIn = loadTelemetryConfig();
      expect(optedIn?.enabled).toBe(true);
      expect(optedIn?.accountLink?.version).toBe(ACCOUNT_LINK_VERSION);
      expect(consentedInstallId(process.env, optedIn)).toBe(optedIn?.installId);

      // Fresh data dir: opt into telemetry, decline account linking.
      rmSync(join(dataDir, 'telemetry.json'), { force: true });
      answers.push(true, false);
      await promptTelemetryOptIn(true);
      const declined = loadTelemetryConfig();
      expect(declined?.enabled).toBe(true);
      expect(declined?.accountLink).toBeUndefined();
      expect(declined?.linkDeclinedAt).toBeTruthy();
      expect(consentedInstallId(process.env, declined)).toBeUndefined();
    } finally {
      confirmSpy.mockRestore();
      msgSpy.mockRestore();
      okSpy.mockRestore();
      if (prevCi !== undefined) process.env.CI = prevCi;
    }
  });
});
