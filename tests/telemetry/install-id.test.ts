import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import { postHogCaptureCalls, postHogExceptionCalls } from '../preload';
import { __errorBeforeSendForTests, __resetTelemetryForTests, captureEvent, captureException, captureSetupEvent } from '../../src/services/telemetry/telemetry';
import { captureCliEvent } from '../../src/services/telemetry/cli-telemetry';
import {
  getOrCreateAnonymousDistinctId,
  getOrCreateInstallId,
  getTelemetryConfigPath,
  installIdForEvents,
  readInstallId,
  recordTelemetryDecision,
} from '../../src/services/telemetry/consent';
import { buildInstallerOAuthStartBody, installIdConsentGiven, startInstallerOAuthPairing } from '../../src/npx-cli/commands/install';

/**
 * The onboarding funnel (install → sign-in → device approval → connected →
 * paid) is joined on one random install id: the CLI keeps it across runs,
 * stamps it on every event, and sends it to cmem.ai in the sign-in request
 * body only after an explicit telemetry yes (never on the unasked default).
 */

const ENV_KEYS = ['CLAUDE_MEM_DATA_DIR', 'CLAUDE_MEM_TELEMETRY', 'CLAUDE_MEM_TELEMETRY_DEBUG', 'CLAUDE_MEM_TELEMETRY_IMMEDIATE', 'DO_NOT_TRACK'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const savedEnv: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
let directory: string;
let sent: Array<{ url: string; body: Record<string, unknown> }>;

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  directory = mkdtempSync(join(tmpdir(), 'cmem-install-id-'));
  process.env.CLAUDE_MEM_DATA_DIR = directory;
  process.env.CLAUDE_MEM_TELEMETRY = 'on';
  process.env.CLAUDE_MEM_TELEMETRY_IMMEDIATE = '1';
  delete process.env.DO_NOT_TRACK;
  delete process.env.CLAUDE_MEM_TELEMETRY_DEBUG;
  sent = [];
  postHogCaptureCalls.length = 0;
  postHogExceptionCalls.length = 0;
  __resetTelemetryForTests();
  // Nothing in this file may reach PostHog or cmem.ai.
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response('', { status: 503 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  try { chmodSync(directory, 0o700); } catch { /* already writable or gone */ }
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  __resetTelemetryForTests();
  rmSync(directory, { recursive: true, force: true });
});

describe('install id persistence', () => {
  it('is created once, saved in telemetry.json, and reused on every later run', () => {
    const first = getOrCreateInstallId();
    expect(first).toMatch(UUID);
    expect(getOrCreateInstallId()).toBe(first);
    const saved = JSON.parse(readFileSync(getTelemetryConfigPath(), 'utf8'));
    expect(saved.installId).toBe(first);
    // A reinstall reads the same file; an explicit consent choice keeps the id.
    recordTelemetryDecision(false);
    recordTelemetryDecision(true);
    expect(getOrCreateInstallId()).toBe(first);
    // The profile-less distinct id stays a different random id.
    expect(getOrCreateAnonymousDistinctId()).not.toBe(first);
  });
});

describe('install_id on CLI events', () => {
  it('rides on profile-less and person events alike, without changing their distinct ids', async () => {
    const installId = getOrCreateInstallId();
    const anonymousId = getOrCreateAnonymousDistinctId();
    await captureCliEvent('installer_oauth_started', { version: '1.0.0' });
    await captureCliEvent('install_completed', { version: '1.0.0' }, { person: true });

    const [started, completed] = sent.map(request => request.body);
    expect(started.event).toBe('installer_oauth_started');
    expect(started.distinct_id).toBe(anonymousId);
    expect((started.properties as Record<string, unknown>).install_id).toBe(installId);
    expect((started.properties as Record<string, unknown>).$process_person_profile).toBe(false);
    expect(completed.distinct_id).toBe(installId);
    expect((completed.properties as Record<string, unknown>).install_id).toBe(installId);
  });

  it('sends nothing when telemetry is off', async () => {
    process.env.DO_NOT_TRACK = '1';
    await captureCliEvent('installer_oauth_started', { version: '1.0.0' });
    expect(sent).toHaveLength(0);
  });

  it('is stamped on worker events too', () => {
    const installId = getOrCreateInstallId();
    captureEvent('worker_started', { version: '1.0.0' });
    expect(postHogCaptureCalls).toHaveLength(1);
    expect((postHogCaptureCalls[0].properties as Record<string, unknown>).install_id).toBe(installId);
  });
});

describe('install_id in the sign-in start request', () => {
  it('is added to the body only when it is a random UUID', () => {
    const installId = '7f3c2a10-1b2c-4d3e-8f40-5a6b7c8d9e0f';
    expect(buildInstallerOAuthStartBody('npx-installer', 'host', { installId }))
      .toEqual({ source: 'npx-installer', device_name: 'host', install_id: installId });
    expect(buildInstallerOAuthStartBody('npx-installer', 'host', { installId: 'me@example.com' }))
      .toEqual({ source: 'npx-installer', device_name: 'host' });
  });

  it('carries the persisted id with consent, in the body and never the URL, and is dropped without consent', async () => {
    const installId = getOrCreateInstallId();
    await startInstallerOAuthPairing();
    process.env.DO_NOT_TRACK = '1';
    await startInstallerOAuthPairing();
    delete process.env.DO_NOT_TRACK;
    process.env.CLAUDE_MEM_TELEMETRY = 'off';
    await startInstallerOAuthPairing();

    expect(sent).toHaveLength(3);
    expect(sent[0].body.install_id).toBe(installId);
    expect(sent[0].url).not.toContain(installId);
    expect(sent[1].body).not.toHaveProperty('install_id');
    expect(sent[2].body).not.toHaveProperty('install_id');
  });

  it('is left out on the unasked default, and sent once the person says yes', async () => {
    // Browser setup, --update and non-TTY installs never ask: telemetry is on
    // by default, but that is not a choice to link the install to an account.
    delete process.env.CLAUDE_MEM_TELEMETRY;
    expect(installIdConsentGiven()).toBe(false);
    await startInstallerOAuthPairing();
    expect(sent[0].body).not.toHaveProperty('install_id');
    recordTelemetryDecision(true); // the installer's question, or `telemetry enable`
    expect(installIdConsentGiven()).toBe(true);
    await startInstallerOAuthPairing();
    expect(sent[1].body.install_id).toBe(getOrCreateInstallId());
    recordTelemetryDecision(false);
    expect(installIdConsentGiven()).toBe(false);
  });

  it('asks the telemetry question before the installer starts its sign-in', () => {
    const source = readFileSync(join(import.meta.dir, '..', '..', 'src', 'npx-cli', 'commands', 'install.ts'), 'utf8');
    const login = source.slice(source.indexOf('async function requireInstallerOAuthLogin('));
    const asked = login.indexOf('await promptTelemetryOptIn();');
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThan(login.indexOf('startInstallerOAuthPairing('));
  });
});

describe('telemetry never fails sign-in or capture', () => {
  it('signs in without install_id while another process holds the telemetry lock', async () => {
    // No telemetry.json yet, so creating the id needs the lock; a held or stale lock throws inside.
    mkdirSync(`${getTelemetryConfigPath()}.lock`);
    expect(installIdForEvents()).toBeNull();
    await startInstallerOAuthPairing();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).not.toHaveProperty('install_id');
    expect(sent[0].body).toMatchObject({ source: 'npx-installer' });
    // The start-failed event the installer sends next never throws either. (Without a saved
    // config it cannot mint its distinct id under a held lock, so it is dropped, as before.)
    await expect(captureCliEvent('installer_oauth_start_failed', { version: '1.0.0' })).resolves.toBeUndefined();
  });

  // Root ignores directory permissions, and win32 has no POSIX mode bits.
  const canMakeReadOnly = process.platform !== 'win32' && process.getuid?.() !== 0;
  it.skipIf(!canMakeReadOnly)('signs in without install_id when the data directory is read-only', async () => {
    chmodSync(directory, 0o500);
    expect(installIdForEvents()).toBeNull();
    await expect(startInstallerOAuthPairing()).resolves.toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).not.toHaveProperty('install_id');
  });

  it('follows telemetry.json: deleting it gives a fresh id, and the property matches the distinct id', async () => {
    const first = installIdForEvents();
    expect(first).toMatch(UUID);
    unlinkSync(getTelemetryConfigPath());
    const second = installIdForEvents();
    expect(second).toMatch(UUID);
    expect(second).not.toBe(first);
    captureEvent('install_completed', { version: '1.0.0' }, { person: true });
    expect(postHogCaptureCalls[0].distinctId).toBe(second);
    expect((postHogCaptureCalls[0].properties as Record<string, unknown>).install_id).toBe(second);
    unlinkSync(getTelemetryConfigPath());
    await captureCliEvent('install_completed', { version: '1.0.0' }, { person: true });
    const cli = sent.at(-1)!.body;
    expect(cli.distinct_id).toBe(readInstallId());
    expect((cli.properties as Record<string, unknown>).install_id).toBe(cli.distinct_id);
  });
});

describe('install_id on setup funnel events', () => {
  it('rides on setup events', () => {
    const installId = getOrCreateInstallId();
    captureSetupEvent({ event: 'setup_step_viewed', event_id: randomUUID(), setup_flow_id: randomUUID(), already_pro: false,
      setup_funnel_version: 1, visit_id: randomUUID(), step: 'scan', branch: 'go', branch_confirmed: false, occurred_at: Date.now() });
    expect(postHogCaptureCalls).toHaveLength(1);
    expect((postHogCaptureCalls[0].properties as Record<string, unknown>).install_id).toBe(installId);
  });
});

describe('install_id on error events', () => {
  const autocaptured = () => ({ event: '$exception', properties: { $exception_type: 'Error', $exception_message: `auto ${randomUUID()}` } });

  it('rides on an autocaptured exception, read without creating an id', () => {
    const before = __errorBeforeSendForTests(autocaptured()) as { properties: Record<string, unknown> };
    expect(before.properties).not.toHaveProperty('install_id');
    expect(existsSync(getTelemetryConfigPath())).toBe(false);
    const installId = getOrCreateInstallId();
    const after = __errorBeforeSendForTests(autocaptured()) as { properties: Record<string, unknown> };
    expect(after.properties.install_id).toBe(installId);
  });

  it('drops an autocaptured exception after the person opts out, and creates no id', () => {
    process.env.CLAUDE_MEM_TELEMETRY = 'off';
    expect(__errorBeforeSendForTests(autocaptured())).toBeNull();
    expect(existsSync(getTelemetryConfigPath())).toBe(false);
  });

  it('rides on a captured exception', () => {
    const installId = getOrCreateInstallId();
    captureException(new Error('boom'));
    expect(postHogExceptionCalls).toHaveLength(1);
    expect(postHogExceptionCalls[0].additionalProperties?.install_id).toBe(installId);
  });
});
