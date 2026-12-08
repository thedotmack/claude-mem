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
  recordAccountLink,
  __resetTelemetryOverrideForTests,
} from '../../src/services/telemetry/consent';
import { browserTelemetryDecision, buildInstallerOAuthStartBody, saveTelemetryAnswer, startInstallerOAuthPairing } from '../../src/npx-cli/commands/install';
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
  __resetTelemetryOverrideForTests();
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
    const asked = login.indexOf('await promptTelemetryOptIn({ beforeSignIn: true })');
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThan(login.indexOf('startInstallerOAuthPairing('));
    // The end-of-install question asks only about sharing: no link question there.
    expect(INSTALL_SOURCE).toContain('if (!browserSetup && !options.update) await promptTelemetryOptIn();');
    // The update repair path passes askTelemetry: false; the other sign-ins skip it during update.
    const update = INSTALL_SOURCE.slice(INSTALL_SOURCE.indexOf('async function completeUpdateProviderSetup('));
    expect(update.slice(0, update.indexOf('\n}\n'))).toContain('requireInstallerOAuthLogin(version, { askTelemetry: false })');
    expect(INSTALL_SOURCE.match(/requireInstallerOAuthLogin\(version, \{ askTelemetry: !options\.update \}\)/g)).toHaveLength(2);
    expect(INSTALL_SOURCE).not.toMatch(/requireInstallerOAuthLogin\(version\)/);
  });

  it('treats Esc or Ctrl-C at the pre-sign-in question as no answer and continues to sign in (final rule)', async () => {
    const login = INSTALL_SOURCE.slice(INSTALL_SOURCE.indexOf('async function requireInstallerOAuthLogin('));
    const cancelled = login.slice(0, login.indexOf('const spinner'));
    expect(cancelled).toContain("=== 'cancelled'");
    expect(cancelled).toContain('cancelling it must never');
    expect(cancelled).toContain('abort an install');
    expect(cancelled).not.toContain('return null');
    expect(cancelled).not.toContain('process.exit(');
    expect(cancelled).not.toContain('p.cancel(');
    expect(login.indexOf('startInstallerOAuthPairing(')).toBeGreaterThan(cancelled.length);
    // Nothing was saved, so the sign-in that follows carries no install_id.
    delete process.env.CLAUDE_MEM_TELEMETRY;
    await startInstallerOAuthPairing();
    expect(sent[0].body).not.toHaveProperty('install_id');
    const prompt = INSTALL_SOURCE.slice(INSTALL_SOURCE.indexOf('async function promptTelemetryOptIn('));
    const body = prompt.slice(0, prompt.indexOf('\n}\n'));
    expect(body).toContain("if (p.isCancel(answer)) return 'cancelled';");
    // Asked at most once per run, marked before the answer, so a failed save never re-asks at the end.
    expect(body).toContain("if (!isInteractive || telemetryQuestionAsked) return 'skipped';");
    expect(body.indexOf('telemetryQuestionAsked = true;')).toBeLessThan(body.indexOf('await p.confirm('));
    expect(body.indexOf('telemetryQuestionAsked = true;')).toBeGreaterThan(body.indexOf("if (existing?.enabled !== undefined) return 'skipped';"));
    // Two questions: sharing (default yes), then, only before sign-in and only after a yes,
    // the link (default no). Only a yes to the second records accountLink.
    expect(body).toMatch(/message: 'Share usage data with CMEM\?',\s*initialValue: true,/);
    expect(body).toMatch(/if \(consent && opts\.beforeSignIn\) \{\s*const linkAnswer = await p\.confirm\(\{\s*message: 'Also link your install ID to your cmem\.ai account when you sign in\?',\s*initialValue: false,/);
    expect(body).toContain('link = linkAnswer === true;'); // a cancel is no link, and the install goes on
    expect(body).not.toMatch(/isCancel\(linkAnswer\)\) return/);
    expect(body).toContain("saveTelemetryAnswer(sharingForced ? (link ? { accountLink: true } : { linkDeclined: true }) : { enabled: consent, ...(link ? { accountLink: true } : {}) });");
    // DO_NOT_TRACK or CLAUDE_MEM_TELEMETRY=0 decide: never asked. CLAUDE_MEM_TELEMETRY=1 still asks the link.
    expect(body).toContain("if (source === 'DO_NOT_TRACK' || (source === 'env' && !enabled)) return 'skipped';");
    expect(body).toContain("if (sharingForced && !opts.beforeSignIn) return 'skipped';");
    // telemetry enable: the same two questions.
    const enable = readFileSync(join(import.meta.dir, '..', '..', 'src', 'npx-cli', 'commands', 'telemetry.ts'), 'utf8');
    expect(enable).toContain("message: 'Enable usage telemetry?',");
    expect(enable).toMatch(/const link = await p\.confirm\(\{\s*message: 'Also link your install ID to your cmem\.ai account when you sign in\?',\s*initialValue: false,\s*\}\);/);
  });

  it('telemetry enable: Esc at the link question enables and leaves the saved link unchanged', () => {
    const enable = readFileSync(join(import.meta.dir, '..', '..', 'src', 'npx-cli', 'commands', 'telemetry.ts'), 'utf8');
    expect(enable).toContain('const linkCancelled = p.isCancel(link);');
    expect(enable).toContain('recordTelemetryDecision(true, linkCancelled ? {} : { accountLink: link === true });');
    expect(enable).toContain("'. Linking was left unchanged'");
    // What that call does: no accountLink key keeps an earlier link.
    agreeToLink();
    recordTelemetryDecision(true, {});
    expect(linkAllowed()).toBe(true);
  });

  it('under CLAUDE_MEM_TELEMETRY=1 asks the link question once, and a default No never clears a Yes', () => {
    const prompt = INSTALL_SOURCE.slice(INSTALL_SOURCE.indexOf('async function promptTelemetryOptIn('));
    const body = prompt.slice(0, prompt.indexOf('\n}\n'));
    const skip = body.indexOf("if (sharingForced && (existing?.accountLink || existing?.linkDeclinedAt)) return 'skipped';");
    expect(skip).toBeGreaterThan(0);
    expect(skip).toBeLessThan(body.indexOf('telemetryQuestionAsked = true;'));
    // A No records that the question was answered, without a sharing decision.
    expect(saveTelemetryAnswer({ linkDeclined: true })).toBe(true);
    expect(loadTelemetryConfig()?.linkDeclinedAt).toBeTruthy();
    expect(loadTelemetryConfig()?.enabled).toBeUndefined();
    expect(linkAllowed()).toBe(false);
    // An earlier Yes survives a later default No.
    expect(saveTelemetryAnswer({ accountLink: true })).toBe(true);
    expect(saveTelemetryAnswer({ linkDeclined: true })).toBe(true);
    expect(linkAllowed()).toBe(true);
    expect(loadTelemetryConfig()?.accountLink?.version).toBe(2);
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

  const catalog = (telemetryEnabled: boolean, linkInstallId = false, telemetryLocked = false) => ({ telemetryLocked, defaults: { telemetryEnabled, linkInstallId } });
  const pick = (telemetryEnabled: boolean, linkInstallId?: boolean) => ({ telemetryEnabled, linkInstallId });
  it('always saves the sharing answer, and passes accountLink only when the link box changed', () => {
    expect(browserTelemetryDecision(pick(true, false), catalog(true))).toEqual({ enabled: true });
    expect(browserTelemetryDecision(pick(true, true), catalog(true, true))).toEqual({ enabled: true });
    expect(browserTelemetryDecision(pick(false, false), catalog(false))).toEqual({ enabled: false });
    expect(browserTelemetryDecision(pick(true, true), catalog(true))).toEqual({ enabled: true, accountLink: true });
    expect(browserTelemetryDecision(pick(true, false), catalog(false))).toEqual({ enabled: true });
    expect(browserTelemetryDecision(pick(false, true), catalog(true, true))).toEqual({ enabled: false });
    expect(browserTelemetryDecision(pick(true, false), catalog(true, true))).toEqual({ enabled: true, accountLink: false });
    expect(browserTelemetryDecision(pick(true), catalog(true, true))).toEqual({ enabled: true });
    // DO_NOT_TRACK / CI / sharing forced off: sharing and link both locked, nothing to save.
    expect(browserTelemetryDecision(pick(false, true), { telemetryLocked: true, linkLocked: true, defaults: { telemetryEnabled: false, linkInstallId: false } })).toBeNull();
    // An older installer without linkLocked: telemetryLocked locks the link too.
    expect(browserTelemetryDecision(pick(true, true), catalog(true, false, true))).toBeNull();
  });

  it('leaves the link a choice when CLAUDE_MEM_TELEMETRY=1 forces sharing on', () => {
    const forcedOn = { telemetryLocked: true, linkLocked: false, defaults: { telemetryEnabled: true, linkInstallId: false } };
    // Sharing is the environment's: not saved. The link box ticked: a link-only answer.
    expect(browserTelemetryDecision(pick(true, true), forcedOn)).toEqual({ accountLink: true });
    expect(browserTelemetryDecision(pick(true, false), forcedOn)).toBeNull();
    // Saved without writing a sharing decision the person did not make.
    expect(saveTelemetryAnswer({ accountLink: true })).toBe(true);
    expect(loadTelemetryConfig()?.enabled).toBeUndefined();
    expect(linkAllowed()).toBe(true);
    recordAccountLink(false);
    expect(linkAllowed()).toBe(false);
    // The catalog: linkLocked only by DO_NOT_TRACK, CI or sharing forced off.
    expect(INSTALL_SOURCE).toContain("const linkLocked = !!process.env.CI || consent.source === 'DO_NOT_TRACK' || (telemetryLocked && !consent.enabled);");
    const screen = readFileSync(join(import.meta.dir, '..', '..', 'src', 'ui', 'my-work', 'src', 'setup', 'screens', 'install-screen.tsx'), 'utf8');
    expect(screen).toContain('disabled={sending || (catalog.linkLocked ?? catalog.telemetryLocked) || !selection.telemetryEnabled}');
  });

  it('records, clears and keeps the link as browserTelemetryDecision says', () => {
    recordTelemetryDecision(true, { accountLink: true });
    expect(linkAllowed()).toBe(true);
    recordTelemetryDecision(true); // omitted keeps it
    expect(linkAllowed()).toBe(true);
    recordTelemetryDecision(true, { accountLink: false }); // unticked clears it
    expect(linkAllowed()).toBe(false);
    expect(loadTelemetryConfig()?.enabled).toBe(true);
  });

  it('starts sharing at the real consent and the link box unchecked without an agreed link', () => {
    expect(INSTALL_SOURCE).toContain('      telemetryEnabled: consent.enabled,\n      linkInstallId: installIdLinkAllowed(process.env, telemetryConfig),\n');
    // Telemetry on (a plain yes) but no link: sharing checked, link unchecked.
    recordTelemetryDecision(true);
    const start = catalog(true, linkAllowed());
    expect(start.defaults.linkInstallId).toBe(false);
    const ticked = browserTelemetryDecision(pick(true, true), start)!;
    recordTelemetryDecision(ticked.enabled, { accountLink: ticked.accountLink });
    expect(linkAllowed()).toBe(true);
    // Agreed before: the link box starts checked, and leaving it keeps the link.
    const kept = browserTelemetryDecision(pick(true, true), catalog(true, linkAllowed()))!;
    expect(kept).toEqual({ enabled: true });
    recordTelemetryDecision(kept.enabled, { accountLink: kept.accountLink });
    expect(linkAllowed()).toBe(true);
  });

  it('records the unchanged sharing value, so the notice and terminal question do not come back', () => {
    // The unasked default (no telemetry.json decision), browser setup left both boxes alone.
    delete process.env.CLAUDE_MEM_TELEMETRY;
    expect(loadTelemetryConfig()?.enabled).toBeUndefined();
    const choice = browserTelemetryDecision(pick(true, false), catalog(true, false))!;
    recordTelemetryDecision(choice.enabled, { accountLink: choice.accountLink });
    expect(loadTelemetryConfig()?.enabled).toBe(true); // a recorded decision: promptTelemetryOptIn skips
    expect(linkAllowed()).toBe(false); // but not a yes to the link
    expect(INSTALL_SOURCE).toContain("if (existing?.enabled !== undefined) return 'skipped';");
  });

  it('keeps telemetry off for this process when a No cannot be saved, and retries the save once', async () => {
    // Telemetry on, then the lock is held while the person answers No.
    recordTelemetryDecision(true);
    mkdirSync(`${getTelemetryConfigPath()}.lock`);
    let saved: boolean;
    try {
      saved = saveTelemetryAnswer({ enabled: false });
    } finally {
      rmSync(`${getTelemetryConfigPath()}.lock`, { recursive: true, force: true });
    }
    expect(saved).toBe(false);
    expect(loadTelemetryConfig()?.enabled).toBe(true); // the file still says yes…
    // …but this process sends nothing more, worker transport or CLI transport.
    process.env.CLAUDE_MEM_TELEMETRY = '';
    captureEvent('install_completed', { version: '1.0.0' }, { person: true });
    captureEvent('worker_started', { version: '1.0.0' });
    await captureCliEvent('install_completed', { version: '1.0.0' }, { person: true });
    expect(postHogCaptureCalls).toHaveLength(0);
    expect(sent).toHaveLength(0);
    expect(installIdForSignIn()).toBeNull();
    // A yes that fails to save sets no override: events still follow telemetry.json.
    __resetTelemetryOverrideForTests();
    mkdirSync(`${getTelemetryConfigPath()}.lock`);
    try {
      expect(saveTelemetryAnswer({ enabled: true })).toBe(false);
    } finally {
      rmSync(`${getTelemetryConfigPath()}.lock`, { recursive: true, force: true });
    }
    captureEvent('worker_started', { version: '1.0.0' });
    expect(postHogCaptureCalls).toHaveLength(1);
    expect(INSTALL_SOURCE).toContain('if (telemetryChoice) saveTelemetryAnswer(telemetryChoice);');
    // The save is tried twice, the override set before the first try.
    const helper = INSTALL_SOURCE.slice(INSTALL_SOURCE.indexOf('export function saveTelemetryAnswer('));
    const helperBody = helper.slice(0, helper.indexOf('\n}\n'));
    expect(helperBody).toContain('for (let attempt = 0; attempt < 2; attempt++)');
    expect(helperBody.indexOf('keepTelemetryOffForThisProcess()')).toBeLessThan(helperBody.indexOf('for (let attempt'));
  });

  it('is saved through browserTelemetryDecision, and a save error never fails setup', () => {
    const at = INSTALL_SOURCE.indexOf('const telemetryChoice = browserTelemetryDecision(selection, installCatalog!);');
    expect(at).toBeGreaterThan(0);
    const block = INSTALL_SOURCE.slice(at, at + 500);
    expect(block).toContain('if (telemetryChoice) saveTelemetryAnswer(telemetryChoice);');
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

  it('reads the id for stored-exception rollups without creating one', () => {
    const source = readFileSync(join(import.meta.dir, '..', '..', 'src', 'services', 'telemetry', 'telemetry.ts'), 'utf8');
    const emit = source.slice(source.indexOf('function emitStoredException('));
    const body = emit.slice(0, emit.indexOf('\n}\n'));
    expect(body).toContain('const installId = readInstallId();');
    expect(body).not.toContain('installIdProperty()');
    expect(body).not.toContain('installIdForEvents');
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
    'docs/public/installation.mdx',
    'plugin/skills/how-it-works/SKILL.md',
    'plugin/skills/how-it-works/onboarding-explainer.md',
  ];
  it('keeps the plugin copy of the onboarding explainer in step with its source', () => {
    expect(readFileSync(join(ROOT, 'plugin/skills/how-it-works/onboarding-explainer.md'), 'utf8'))
      .toBe(readFileSync(join(ROOT, 'src/services/worker/onboarding-explainer.md'), 'utf8'));
  });

  it('says the prompt is skipped only for DO_NOT_TRACK and CLAUDE_MEM_TELEMETRY=0, and =1 still asks the link', () => {
    const doc = readFileSync(join(ROOT, 'docs/public/telemetry.mdx'), 'utf8');
    expect(doc).toContain('the prompt is skipped entirely when `DO_NOT_TRACK` or `CLAUDE_MEM_TELEMETRY=0` is set');
    expect(doc).toContain('With `CLAUDE_MEM_TELEMETRY=1` sharing is already on, so only the link question is asked, once, before sign-in');
  });

  it('never calls the install-tagged telemetry anonymous', () => {
    for (const file of USER_FACING) {
      // The scan screen's "Share anonymous usage statistics…" box is a flag on the
      // hosted setup upload to cmem.ai, not this PostHog telemetry: out of scope here.
      const text = readFileSync(join(ROOT, file), 'utf8').replace(/Share anonymous usage statistics to help improve your Claude-mem\s+experience/g, '');
      expect({ file, hit: /anonymous (usage|telemetry|analytics)|anonymous \[telemetry\]/i.test(text) }).toEqual({ file, hit: false });
    }
  });

  it('says the ID is linked only with agreement, in the docs and Next Steps', () => {
    const agreed = 'sent and linked to your account only after an explicit yes to linking';
    for (const file of ['docs/public/hooks-architecture.mdx', 'docs/public/cmem-pro-headless.mdx', 'src/npx-cli/commands/install.ts']) {
      expect({ file, ok: readFileSync(join(ROOT, file), 'utf8').includes(agreed) }).toEqual({ file, ok: true });
    }
    const telemetryDoc = readFileSync(join(ROOT, 'docs/public/telemetry.mdx'), 'utf8');
    expect(telemetryDoc).toContain('except setup events (`setup_*`), which carry it only if you agreed to link it');
    expect(telemetryDoc).toContain('yes to the installer\'s separate link question ("Also link your install ID to your cmem.ai account when you sign in?", default no');
    expect(telemetryDoc).toContain('autocaptured errors carry it only once an ID exists');
    expect(telemetryDoc).toContain('linked to your account at sign-in only after an explicit yes to linking');
    // DO_NOT_TRACK / CLAUDE_MEM_TELEMETRY=0 pause the link; they don't clear it.
    expect(telemetryDoc).toContain('`DO_NOT_TRACK` and `CLAUDE_MEM_TELEMETRY=0` only pause it');
    expect(telemetryDoc).toContain('is no answer: nothing is saved, the install ID is not sent, and sign-in continues');
    expect(telemetryDoc).not.toMatch(/Turning telemetry off clears it/);
    const consentSource = readFileSync(join(ROOT, 'src/services/telemetry/consent.ts'), 'utf8');
    expect(consentSource).toContain('linked to your account at sign-in only after an explicit yes to linking');
    const telemetryCommand = readFileSync(join(ROOT, 'src/npx-cli/commands/telemetry.ts'), 'utf8');
    expect(telemetryCommand).toContain('Linking it to your cmem.ai account is a separate question below');
    expect(telemetryCommand).not.toContain('If you sign in to cmem.ai with telemetry on');
  });
});

describe('one telemetry.json read per capture', () => {
  const TELEMETRY_SOURCE = readFileSync(join(import.meta.dir, '..', '..', 'src', 'services', 'telemetry', 'telemetry.ts'), 'utf8');
  it('takes consent, install id and distinct id from a single read', () => {
    const inner = TELEMETRY_SOURCE.slice(TELEMETRY_SOURCE.indexOf('function captureEventInner('));
    const body = inner.slice(0, inner.indexOf('\n}\n'));
    expect(body.match(/loadTelemetryConfig\(\)/g)).toHaveLength(1);
    expect(body).not.toContain('hasConsent()');
    expect(body).toContain('const installId = config?.installId || installIdForEvents();');
    expect(body).toContain('config.anonymousId');
  });

  it('needs no lock or write for an install that already has its ids', () => {
    agreeToLink();
    getOrCreateAnonymousDistinctId();
    const config = loadTelemetryConfig()!;
    mkdirSync(`${getTelemetryConfigPath()}.lock`); // any lock attempt would throw and drop the event
    try {
      captureEvent('install_completed', { version: '1.0.0' }, { person: true });
      captureEvent('worker_started', { version: '1.0.0' });
    } finally {
      rmSync(`${getTelemetryConfigPath()}.lock`, { recursive: true, force: true });
    }
    expect(postHogCaptureCalls).toHaveLength(2);
    expect(postHogCaptureCalls[0].distinctId).toBe(config.installId);
    expect(postHogCaptureCalls[1].distinctId).toBe(config.anonymousId);
    for (const call of postHogCaptureCalls) expect((call.properties as Record<string, unknown>).install_id).toBe(config.installId);
  });

  it('names the sign-in call site of installIdForSignIn and the #6921 follow-up', () => {
    const consent = readFileSync(join(import.meta.dir, '..', '..', 'src', 'services', 'telemetry', 'consent.ts'), 'utf8');
    const doc = consent.slice(consent.lastIndexOf('/**', consent.indexOf('export function installIdForSignIn(')), consent.indexOf('export function installIdForSignIn('));
    expect(doc).toContain('startInstallerOAuthPairing in');
    expect(doc).toContain('src/npx-cli/commands/install.ts');
    expect(doc).toContain('#6921 should call it too, once both PRs are merged');
  });
});
