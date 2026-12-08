import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'fs';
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
  installIdForSignIn,
  installIdLinkAllowed,
  loadTelemetryConfig,
  readInstallId,
  recordTelemetryDecision,
} from '../../src/services/telemetry/consent';
import { browserTelemetryDecision, buildInstallerOAuthStartBody, startInstallerOAuthPairing } from '../../src/npx-cli/commands/install';
import { accountLinkStatus } from '../../src/npx-cli/commands/telemetry';

const INSTALL_SOURCE = readFileSync(join(import.meta.dir, '..', '..', 'src', 'npx-cli', 'commands', 'install.ts'), 'utf8');
/** The person said yes to the wording that names the account link. */
const agreeToLink = () => recordTelemetryDecision(true, { accountLink: true });
const linkAllowed = () => installIdLinkAllowed(process.env, loadTelemetryConfig());
/** Link consent saved, but no install id yet, so making one needs the lock and a write. */
const agreeToLinkWithoutId = () => {
  agreeToLink();
  const config = loadTelemetryConfig()!;
  writeFileSync(getTelemetryConfigPath(), JSON.stringify({ ...config, installId: '' }));
  expect(linkAllowed()).toBe(true);
};

/**
 * The onboarding funnel (install → sign-in → device approval → connected →
 * paid) is joined on one random install id: the CLI keeps it across runs,
 * stamps it on every event, and sends it to cmem.ai in the sign-in request
 * body only with account-link consent: telemetry.json `accountLink` v2+,
 * recorded only by a yes to wording that names the link.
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
    agreeToLink();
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

  it('is left out on the unasked default, and sent once the person agrees to the link', async () => {
    // Browser setup, --update and non-TTY installs never ask: telemetry is on
    // by default, but that is not a choice to link the install to an account.
    delete process.env.CLAUDE_MEM_TELEMETRY;
    expect(linkAllowed()).toBe(false);
    await startInstallerOAuthPairing();
    expect(sent[0].body).not.toHaveProperty('install_id');
    agreeToLink(); // the pre-sign-in question, `telemetry enable`, or the checkbox turned on
    expect(loadTelemetryConfig()?.accountLink?.version).toBe(2);
    expect(linkAllowed()).toBe(true);
    await startInstallerOAuthPairing();
    expect(sent[1].body.install_id).toBe(getOrCreateInstallId());
    // Turning telemetry off clears the link; turning it back on must agree again.
    recordTelemetryDecision(false);
    expect(loadTelemetryConfig()?.accountLink).toBeUndefined();
    recordTelemetryDecision(true);
    expect(linkAllowed()).toBe(false);
  });

  it('never counts the environment variable alone, or a plain yes, as account-link consent', async () => {
    process.env.CLAUDE_MEM_TELEMETRY = 'on';
    expect(linkAllowed()).toBe(false);
    recordTelemetryDecision(true);
    expect(linkAllowed()).toBe(false);
    await startInstallerOAuthPairing();
    expect(sent[0].body).not.toHaveProperty('install_id');
    // DO_NOT_TRACK still wins over a recorded link.
    agreeToLink();
    process.env.DO_NOT_TRACK = '1';
    expect(linkAllowed()).toBe(false);
  });

  it('treats a yes saved under older wording as no link', async () => {
    // telemetry.json from a release before the account-link wording.
    mkdirSync(directory, { recursive: true });
    writeFileSync(getTelemetryConfigPath(), JSON.stringify({ enabled: true, installId: '7f3c2a10-1b2c-4d3e-8f40-5a6b7c8d9e0f', decidedAt: '2026-01-01T00:00:00.000Z' }));
    delete process.env.CLAUDE_MEM_TELEMETRY;
    await startInstallerOAuthPairing();
    expect(sent[0].body).not.toHaveProperty('install_id');
    expect(installIdLinkAllowed(process.env, loadTelemetryConfig())).toBe(false);
    // Version 1 is not enough either.
    writeFileSync(getTelemetryConfigPath(), JSON.stringify({ enabled: true, installId: '7f3c2a10-1b2c-4d3e-8f40-5a6b7c8d9e0f', decidedAt: '', accountLink: { version: 1, at: '2026-01-01' } }));
    expect(linkAllowed()).toBe(false);
  });

  it('installIdForSignIn (for every sign-in body, incl. the token exchange) follows the same rule', () => {
    expect(installIdForSignIn()).toBeNull();
    agreeToLink();
    expect(installIdForSignIn()).toBe(getOrCreateInstallId());
    process.env.CLAUDE_MEM_TELEMETRY = 'off';
    expect(installIdForSignIn()).toBeNull();
    process.env.CLAUDE_MEM_TELEMETRY = 'on';
    mkdirSync(`${getTelemetryConfigPath()}.lock`);
    unlinkSync(getTelemetryConfigPath());
    expect(installIdForSignIn()).toBeNull(); // never throws
    rmSync(`${getTelemetryConfigPath()}.lock`, { recursive: true, force: true });
    expect(INSTALL_SOURCE).toContain('installId: installIdForSignIn() ?? undefined,');
  });

  it('keeps the account link when other writers update telemetry.json', () => {
    agreeToLink();
    getOrCreateAnonymousDistinctId();
    expect(loadTelemetryConfig()?.accountLink?.version).toBe(2);
    expect(linkAllowed()).toBe(true);
  });

  it('asks the telemetry question before the installer starts its sign-in, and not during update', () => {
    const login = INSTALL_SOURCE.slice(INSTALL_SOURCE.indexOf('async function requireInstallerOAuthLogin('));
    const asked = login.indexOf('await promptTelemetryOptIn()');
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThan(login.indexOf('startInstallerOAuthPairing('));
    // Both questions (before sign-in and at the end) name the link, so either yes records it.
    expect(INSTALL_SOURCE).toContain('recordTelemetryDecision(consent === true, { accountLink: consent === true });');
    expect(INSTALL_SOURCE).not.toContain('beforeSignIn');
    expect(INSTALL_SOURCE).toContain('if (!browserSetup && !options.update) await promptTelemetryOptIn();');
    // The update repair path passes askTelemetry: false; the other sign-ins skip it during update.
    const update = INSTALL_SOURCE.slice(INSTALL_SOURCE.indexOf('async function completeUpdateProviderSetup('));
    expect(update.slice(0, update.indexOf('\n}\n'))).toContain('requireInstallerOAuthLogin(version, { askTelemetry: false })');
    expect(INSTALL_SOURCE.match(/requireInstallerOAuthLogin\(version, \{ askTelemetry: !options\.update \}\)/g)).toHaveLength(2);
    expect(INSTALL_SOURCE).not.toMatch(/requireInstallerOAuthLogin\(version\)/);
  });

  it('treats Ctrl-C at the pre-sign-in question as no decision and goes on to sign in, and never fails on a save error', () => {
    const login = INSTALL_SOURCE.slice(INSTALL_SOURCE.indexOf('async function requireInstallerOAuthLogin('));
    const cancelled = login.slice(0, login.indexOf('const spinner'));
    expect(cancelled).toContain("=== 'cancelled'");
    expect(cancelled).not.toContain('p.cancel(');
    expect(cancelled).not.toContain('process.exit(');
    expect(login.indexOf('startInstallerOAuthPairing(')).toBeGreaterThan(cancelled.length);
    const prompt = INSTALL_SOURCE.slice(INSTALL_SOURCE.indexOf('async function promptTelemetryOptIn('));
    const body = prompt.slice(0, prompt.indexOf('\n}\n'));
    expect(body).toContain("if (p.isCancel(consent)) return 'cancelled';");
    expect(body).toMatch(/try \{\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*recordTelemetryDecision\(/);
    expect(body).toMatch(/catch \(error\) \{[\s\S]*log\.warn\(`Could not save your telemetry choice/);
  });
});

describe('the browser setup telemetry checkbox', () => {
  it('sits above the startInstallerOAuthPairing doc comment, which stays attached to it', () => {
    const decision = INSTALL_SOURCE.indexOf('export function browserTelemetryDecision(');
    const doc = INSTALL_SOURCE.indexOf(' * Starts an OAuth pairing.');
    expect(decision).toBeGreaterThan(0);
    expect(decision).toBeLessThan(doc);
    expect(INSTALL_SOURCE.slice(doc)).toMatch(/^ \* Starts an OAuth pairing\.[\s\S]*?\*\/\nexport async function startInstallerOAuthPairing\(/);
    expect(INSTALL_SOURCE).not.toContain('installIdConsentGiven');
  });

  const catalog = (telemetryEnabled: boolean, telemetryLocked = false) => ({ telemetryLocked, defaults: { telemetryEnabled } });
  it('is a decision only when the person changed it, and records the link only when turned on', () => {
    expect(browserTelemetryDecision(true, catalog(true))).toBeNull(); // left at the default: no decision, no link
    expect(browserTelemetryDecision(false, catalog(false))).toBeNull();
    expect(browserTelemetryDecision(true, catalog(false))).toEqual({ enabled: true, accountLink: true });
    expect(browserTelemetryDecision(false, catalog(true))).toEqual({ enabled: false, accountLink: false });
    expect(browserTelemetryDecision(false, catalog(true, true))).toBeNull(); // locked by DO_NOT_TRACK / env / CI
  });

  it('starts unchecked without an agreed account link, so ticking it is the explicit yes', () => {
    const at = INSTALL_SOURCE.indexOf('telemetryEnabled: telemetryLocked ? consent.enabled : installIdLinkAllowed(process.env, telemetryConfig),');
    expect(at).toBeGreaterThan(0);
    expect(INSTALL_SOURCE).not.toContain('telemetryEnabled: consent.enabled,');
    // Telemetry on by default (or a plain yes) but no link: the box starts unchecked.
    recordTelemetryDecision(true);
    const unchecked = catalog(linkAllowed());
    expect(unchecked.defaults.telemetryEnabled).toBe(false);
    const ticked = browserTelemetryDecision(true, unchecked)!;
    expect(ticked).toEqual({ enabled: true, accountLink: true });
    recordTelemetryDecision(ticked.enabled, { accountLink: ticked.accountLink });
    expect(linkAllowed()).toBe(true);
    // Agreed before: it starts checked, and leaving it is no new decision.
    expect(browserTelemetryDecision(true, catalog(linkAllowed()))).toBeNull();
  });

  it('is saved through browserTelemetryDecision, and a save error never fails setup', () => {
    const at = INSTALL_SOURCE.indexOf('const telemetryChoice = browserTelemetryDecision(selection.telemetryEnabled, installCatalog!);');
    expect(at).toBeGreaterThan(0);
    const block = INSTALL_SOURCE.slice(at, at + 500);
    expect(block).toMatch(/try \{\s*recordTelemetryDecision\(telemetryChoice\.enabled, \{ accountLink: telemetryChoice\.accountLink \}\);\s*\} catch/);
    expect(INSTALL_SOURCE).not.toContain('recordTelemetryDecision(selection.telemetryEnabled)');
  });
});

describe('telemetry never fails sign-in or capture', () => {
  it('signs in without install_id while another process holds the telemetry lock', async () => {
    // Link consent is given, so the null below comes from the lock error, not
    // the consent check. There is no id yet, so making one needs the lock.
    agreeToLinkWithoutId();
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
    agreeToLinkWithoutId(); // consent given: the null comes from the failed write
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
  // cmem.ai aliases setup_flow_id to the account at sign-in, so install_id on a
  // setup event would link the install: only with account-link consent.
  const setupEvent = () => captureSetupEvent({ event: 'setup_step_viewed', event_id: randomUUID(), setup_flow_id: randomUUID(), already_pro: false,
    setup_funnel_version: 1, visit_id: randomUUID(), step: 'scan', branch: 'go', branch_confirmed: false, occurred_at: Date.now() });

  it('is left off without account-link consent; the setup event itself is still sent', () => {
    getOrCreateInstallId();
    setupEvent();
    expect(postHogCaptureCalls).toHaveLength(1);
    expect(postHogCaptureCalls[0].properties).not.toHaveProperty('install_id');
    expect((postHogCaptureCalls[0].properties as Record<string, unknown>).setup_flow_id).toMatch(UUID);
  });

  it('rides on setup events with account-link consent', () => {
    agreeToLink();
    const installId = getOrCreateInstallId();
    setupEvent();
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

describe('telemetry status: account link line', () => {
  it('names DO_NOT_TRACK or CLAUDE_MEM_TELEMETRY when that is why linking is off', () => {
    agreeToLink();
    expect(accountLinkStatus(process.env, loadTelemetryConfig())).toMatch(/^allowed/);
    const config = loadTelemetryConfig();
    expect(accountLinkStatus({ DO_NOT_TRACK: '1' }, config)).toContain('DO_NOT_TRACK is set');
    expect(accountLinkStatus({ CLAUDE_MEM_TELEMETRY: 'off' }, config)).toContain('CLAUDE_MEM_TELEMETRY turns telemetry off');
    for (const env of [{ DO_NOT_TRACK: '1' }, { CLAUDE_MEM_TELEMETRY: 'off' }]) {
      expect(accountLinkStatus(env, config)).not.toContain('telemetry enable');
    }
    // Otherwise, agreeing is what is missing.
    recordTelemetryDecision(true);
    recordTelemetryDecision(false);
    expect(accountLinkStatus({}, loadTelemetryConfig())).toContain('run telemetry enable to agree');
  });
});

describe('telemetry wording', () => {
  const ROOT = join(import.meta.dir, '..', '..');
  const USER_FACING = [
    'src/npx-cli/index.ts',
    'src/npx-cli/commands/telemetry.ts',
    'src/services/worker/onboarding-explainer.md',
    'README.md',
    'docs/public/telemetry.mdx',
    'docs/public/usage/my-work.mdx',
  ];
  it('never calls the install-tagged telemetry anonymous', () => {
    for (const file of USER_FACING) {
      // The scan screen's "Share anonymous usage statistics…" box is a flag on the
      // hosted setup upload to cmem.ai, not this PostHog telemetry: out of scope here.
      const text = readFileSync(join(ROOT, file), 'utf8').replace(/Share anonymous usage statistics to help improve your Claude-mem\s+experience/g, '');
      expect({ file, hit: /anonymous (usage|telemetry|analytics)|anonymous \[telemetry\]/i.test(text) }).toEqual({ file, hit: false });
    }
  });

  it('says the ID is linked only with agreement, in the docs and Next Steps', () => {
    const agreed = 'linked to your account only if you agreed to link it';
    for (const file of ['docs/public/hooks-architecture.mdx', 'docs/public/cmem-pro-headless.mdx', 'src/npx-cli/commands/install.ts']) {
      expect({ file, ok: readFileSync(join(ROOT, file), 'utf8').includes(agreed) }).toEqual({ file, ok: true });
    }
    const telemetryDoc = readFileSync(join(ROOT, 'docs/public/telemetry.mdx'), 'utf8');
    expect(telemetryDoc).toContain('except setup events (`setup_*`), which carry it only if you agreed to link it');
    expect(telemetryDoc).toContain('or at the end of the install; both name the link');
  });
});
