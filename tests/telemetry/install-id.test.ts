import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { postHogCaptureCalls, postHogExceptionCalls } from '../preload';
import { __resetTelemetryForTests, captureEvent, captureException } from '../../src/services/telemetry/telemetry';
import { captureCliEvent } from '../../src/services/telemetry/cli-telemetry';
import {
  getOrCreateAnonymousDistinctId,
  getOrCreateInstallId,
  getTelemetryConfigPath,
  installIdForEvents,
  recordTelemetryDecision,
} from '../../src/services/telemetry/consent';
import { buildInstallerOAuthStartBody, startInstallerOAuthPairing } from '../../src/npx-cli/commands/install';

/**
 * The onboarding funnel (install → sign-in → device approval → connected →
 * paid) is joined on one random install id: the CLI keeps it across runs,
 * stamps it on every event, and sends it to cmem.ai in the sign-in request
 * body when (and only when) telemetry is on.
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

  it('signs in without install_id when the data directory is read-only', async () => {
    chmodSync(directory, 0o500);
    expect(installIdForEvents()).toBeNull();
    await expect(startInstallerOAuthPairing()).resolves.toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).not.toHaveProperty('install_id');
  });

  it('reads the id once, then serves it from memory', () => {
    const first = installIdForEvents();
    expect(first).toMatch(UUID);
    unlinkSync(getTelemetryConfigPath());
    expect(installIdForEvents()).toBe(first);
    __resetTelemetryForTests();
    expect(installIdForEvents()).not.toBe(first);
  });
});

describe('install_id on error events', () => {
  it('rides on a captured exception', () => {
    const installId = getOrCreateInstallId();
    captureException(new Error('boom'));
    expect(postHogExceptionCalls).toHaveLength(1);
    expect(postHogExceptionCalls[0].additionalProperties?.install_id).toBe(installId);
  });
});
