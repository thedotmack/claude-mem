import { afterAll, afterEach, describe, expect, it, spyOn } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import * as fs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { logger } from '../../../../src/utils/logger.js';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { defaultAutoRefresh, WorkViewRoutes } from '../../../../src/services/worker/http/routes/WorkViewRoutes.js';
import { SetupScan } from '../../../../src/services/prompt-import/setup-scan.js';
import { SETUP_DSH_PROFILE_MAX_CHARACTERS, SETUP_INSTALL_NOTE_MAX_CHARACTERS, type SetupInstallCatalog } from '../../../../src/shared/setup-install.js';

const FIXTURE_HOME = join(import.meta.dir, '..', '..', '..', 'fixtures', 'prompt-import', 'home');
// Project-local scratch (gitignored), never the system temp folder.
const scratchRoot = join(import.meta.dir, '..', '..', '..', '..', '.scratch', 'test-runs');
mkdirSync(scratchRoot, { recursive: true });
const dir = mkdtempSync(join(scratchRoot, 'setup-state-routes-'));
const statePath = join(dir, 'setup-state.json');
const sessionPath = join(dir, 'setup-session.json');
const settingsPath = join(dir, 'settings.json');

let server: Server;
let routes: WorkViewRoutes;
let origin: string;

async function start(autoRefresh: unknown = null, resumeSetup: () => Promise<void> = async () => {}, setupScan: SetupScan | null = null,
  databasePath = join(FIXTURE_HOME, 'no-work-state.db'), ledgerDir: string | null = null) {
  routes = new WorkViewRoutes({
    databasePath, reviewPath: ':memory:', pollIntervalMs: 20,
    humanCopy: null, ledgerDir, setupScan, setupStatePath: statePath, settingsPath, autoRefresh: autoRefresh as never, resumeSetup,
  });
  const app = express();
  app.use(express.json());
  routes.setupRoutes(app);
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  origin = `http://127.0.0.1:${address.port}`;
}

async function stop() {
  routes.close();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
afterEach(async () => {
  await stop();
  rmSync(statePath, { force: true });
  rmSync(sessionPath, { force: true });
  rmSync(settingsPath, { force: true });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const state = async () => (await fetch(`${origin}/api/setup/state`)).json();
const catalog: SetupInstallCatalog = {
  agents: [{ id: 'codex-cli', label: 'Codex CLI', hint: 'native hooks', detected: true }],
  skills: [{ id: 'mem-search', label: 'Memory search', description: 'Recall earlier work', required: true }, { id: 'make-plan', label: 'Make plan', description: 'Plan work' }],
  defaults: { agents: ['codex-cli'], skills: ['mem-search', 'make-plan'], installClaudeCode: false, disableAutoMemory: false, telemetryEnabled: false },
  reinstall: false,
};
function post(path: string, body: unknown, headers: Record<string, string> = { 'Content-Type': 'application/json', Origin: origin }) {
  return fetch(`${origin}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

describe('setup state endpoints', () => {
  it('does not start local paid refresh while deferred onboarding has no live installer', async () => {
    await start();
    await post('/api/setup/install/installer', { status: 'waiting', catalog });
    const refresh = defaultAutoRefresh(dir, settingsPath, statePath, () => false, () => '', () => ({ placed: 0, focusAreaIds: [] }));
    try {
      expect((refresh as unknown as { enabled: () => boolean }).enabled()).toBe(false);
      expect(await refresh.runNow({ reason: 'manual' })).toBe('setup-running');
      expect((routes as unknown as { setupIsActive: () => boolean }).setupIsActive()).toBe(true);
      await post('/api/setup/install', catalog.defaults);
      await post('/api/setup/install/installer', { status: 'ready' });
      await post('/api/setup/choice', { branch: 'home', memoryBilling: 'existing' });
      await post('/api/setup/installer', { stage: 'home-ready' });
      await post('/api/setup/complete', {});
      expect((refresh as unknown as { enabled: () => boolean }).enabled()).toBe(true);
    } finally { refresh.close(); }
  });

  it('accepts only offered agents and skills, then reports installation before storage or completion', async () => {
    await start();
    expect((await post('/api/setup/install', catalog.defaults)).status).toBe(409);
    expect((await post('/api/setup/install/installer', { status: 'waiting', catalog })).status).toBe(200);
    expect((await post('/api/setup/choice', { branch: 'home', memoryBilling: 'existing' })).status).toBe(409);
    expect((await post('/api/setup/complete', {})).status).toBe(409);
    expect((await post('/api/setup/install', { ...catalog.defaults, agents: ['unknown'] })).status).toBe(400);
    expect((await post('/api/setup/install', { ...catalog.defaults, agents: ['codex-cli', 'codex-cli'] })).status).toBe(400);
    expect((await post('/api/setup/install', { ...catalog.defaults, skills: [] })).status).toBe(400);
    expect((await post('/api/setup/install', { ...catalog.defaults, skills: ['mem-search'], email: 'test@example.com', note: 'Optional signup' })).status).toBe(200);
    expect((await state()).install).toMatchObject({ status: 'installing', selection: { skills: ['mem-search'] } });
    expect((await post('/api/setup/install', catalog.defaults)).status).toBe(409);
    expect((await post('/api/setup/install/installer', { status: 'ready' })).status).toBe(200);
    expect((await state()).install.selection.email).toBeUndefined();
    expect((await state()).install.selection.note).toBeUndefined();
    expect((await post('/api/setup/choice', { branch: 'home', memoryBilling: 'existing' })).status).toBe(200);
    expect((await post('/api/setup/complete', { tools: ['codex-cli'] })).status).toBe(409);
    await post('/api/setup/installer', { stage: 'failed', error: 'Provider unavailable' });
    expect((await post('/api/setup/complete', { tools: ['codex-cli'] })).status).toBe(409);
    await post('/api/setup/installer', { stage: 'home-ready' });
    expect((await post('/api/setup/complete', { tools: ['codex-cli'] })).status).toBe(200);
  });

  it('requires the selected provider and paid checkout to finish On The Go setup', async () => {
    await start();
    await post('/api/setup/choice', { branch: 'go', memoryBilling: 'hosted' });
    for (const stage of ['waiting-for-choice', 'failed', 'home-ready', 'go-awaiting-checkout']) {
      await post('/api/setup/installer', { stage });
      // waiting-for-choice resets the choice, so submit it again when needed.
      if (!(await state()).choice) await post('/api/setup/choice', { branch: 'go', memoryBilling: 'hosted' });
      expect((await post('/api/setup/complete', {})).status).toBe(409);
    }
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'paid' });
    expect((await post('/api/setup/complete', {})).status).toBe(200);
  });

  it('never serves the signup email or note, and keeps them on disk for a retry until the install is ready', async () => {
    await start();
    const frames: string[] = [];
    (routes as unknown as { broadcast: (event: string, value: unknown) => void }).broadcast = (event, value) => {
      if (event === 'setup-state') frames.push(JSON.stringify(value));
    };
    const signup = { email: 'person@example.com', note: 'private note' };
    const onDisk = () => JSON.parse(readFileSync(statePath, 'utf8')).install.selection;
    const served = async () => JSON.stringify(await state());
    await post('/api/setup/install/installer', { status: 'waiting', catalog: { ...catalog, signupSaved: true } });
    expect((await state()).install.catalog.signupSaved).toBe(true);
    expect((await post('/api/setup/install', { ...catalog.defaults, ...signup })).status).toBe(200);
    // installing: the installer reads the file; the page and every event frame see only that one exists.
    expect(onDisk()).toMatchObject(signup);
    expect((await state()).install.selection.emailProvided).toBe(true);
    for (const body of [await served(), ...frames]) {
      expect(body).not.toContain(signup.email);
      expect(body).not.toContain(signup.note);
    }
    // failed: still on disk, so the explicit retry can use it without the page ever holding it.
    await post('/api/setup/install/installer', { status: 'failed', error: 'Could not write configuration' });
    expect(onDisk()).toMatchObject(signup);
    expect(await served()).not.toContain(signup.email);
    expect((await post('/api/setup/install', { ...catalog.defaults, emailProvided: true })).status).toBe(200);
    expect(onDisk()).toMatchObject(signup);
    expect(onDisk().emailProvided).toBeUndefined();
    // ready: the signup was applied, so it leaves the file too.
    await post('/api/setup/install/installer', { status: 'ready' });
    expect(onDisk().email).toBeUndefined();
    expect(onDisk().note).toBeUndefined();
    for (const body of [await served(), ...frames]) expect(body).not.toContain(signup.email);
  });

  it('records a stopped installer instead of a checkout request no installer can read, so the page offers Retry setup', async () => {
    await start();
    const frames: Array<{ installer: { stage: string; error: string | null } | null; checkout: { state: string } | null }> = [];
    (routes as unknown as { broadcast: (event: string, value: unknown) => void }).broadcast = (event, value) => {
      if (event === 'setup-state') frames.push(value as never);
    };
    await post('/api/setup/installer', { stage: 'waiting-for-choice' });
    await post('/api/setup/choice', { branch: 'go', memoryBilling: 'existing' });
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout' });
    // The person closed the terminal: its session marker names a process that no longer runs (or is gone entirely).
    for (const closedTerminal of [() => writeFileSync(sessionPath, JSON.stringify({ pid: 2 ** 22 + 12345 })), () => rmSync(sessionPath, { force: true })]) {
      await post('/api/setup/installer', { stage: 'go-awaiting-checkout' });
      closedTerminal();
      frames.length = 0;
      const response = await post('/api/setup/checkout', {});
      expect(response.status).toBe(200);
      const answered = await response.json();
      expect(answered.installer).toMatchObject({ stage: 'failed', error: expect.stringContaining('no longer running') });
      // Nothing was asked of an installer that is not there.
      expect(answered.checkout).toBeNull();
      expect(JSON.parse(readFileSync(statePath, 'utf8')).checkout).toBeNull();
      // The open page hears it at once, without a reload.
      expect(frames.at(-1)?.installer?.stage).toBe('failed');
    }
    // A live installer is unchanged: the press is saved for it to read.
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout' });
    writeFileSync(sessionPath, JSON.stringify({ pid: process.pid }));
    const live = await (await post('/api/setup/checkout', {})).json();
    expect(live.installer.stage).toBe('go-awaiting-checkout');
    expect(live.checkout).toMatchObject({ state: 'requested', requests: 1 });
  });

  it('stores the waiting checkout\'s device code, serves it only to the setup page\'s own origin, and clears it when the checkout ends', async () => {
    await start();
    // The installer that reports these stages holds a live session; the page's checkout press reads it.
    writeFileSync(sessionPath, JSON.stringify({ pid: process.pid }));
    const frames: string[] = [];
    (routes as unknown as { broadcast: (event: string, value: unknown) => void }).broadcast = (event, value) => {
      if (event === 'setup-state') frames.push(JSON.stringify(value));
    };
    const deviceCode = { userCode: 'K7QM-4XPT', expiresAt: '2026-11-26T12:30:00.000Z' };
    const waiting = (body: Record<string, unknown> = {}) => post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'waiting', ...body });
    const read = (headers: Record<string, string> = {}) => fetch(`${origin}/api/setup/checkout/device-code`, { headers });
    const onDisk = () => JSON.parse(readFileSync(statePath, 'utf8')).checkout;
    await post('/api/setup/choice', { branch: 'go', memoryBilling: 'existing' });
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout' });

    // Only cmem.ai's shape: XXXX-XXXX from its alphabet (no I, L, O, U, 0 or 1), upper case, nothing more.
    for (const userCode of ['k7qm-4xpt', 'K7QM4XPT', 'K7QM-4XPI', 'K7QM-4XP0', 'K7QM-4XPU', 'K7QM-4XPTT', ' K7QM-4XPT', '']) {
      expect((await waiting({ deviceCode: { ...deviceCode, userCode } })).status).toBe(400);
    }
    expect((await waiting({ deviceCode: { ...deviceCode, expiresAt: 'in 30 minutes' } })).status).toBe(400);
    expect((await waiting({ deviceCode: { ...deviceCode, checkoutUrl: 'https://cmem.ai/api/pro/trial/claim' } })).status).toBe(400);
    // checkoutUrl must be https:// on the configured cmem origin and only reported while waiting.
    const validCheckoutUrl = 'https://cmem.ai/api/pro/trial/claim?pairing=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&product=cloud_sync&offer=cloud_sync_monthly';
    for (const badUrl of [
      'http://cmem.ai/api/pro/trial/claim',
      'https://evil.example/api/pro/trial/claim',
      'https://cmem.ai.evil/api/pro/trial/claim',
      'https://user:pass@cmem.ai/api/pro/trial/claim',
      'https://cmem.ai/api/pro/trial/claim#frag',
      'javascript:alert(1)',
    ]) {
      expect((await waiting({ checkoutUrl: badUrl })).status).toBe(400);
    }
    expect((await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'paid', checkoutUrl: validCheckoutUrl })).status).toBe(400);
    // A code belongs to a waiting checkout only.
    expect((await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'paid', deviceCode })).status).toBe(400);
    expect((await post('/api/setup/installer', { stage: 'go-awaiting-checkout', deviceCode })).status).toBe(400);
    expect((await read()).status).toBe(404);

    expect((await waiting({ deviceCode, checkoutUrl: validCheckoutUrl })).status).toBe(200);
    expect(onDisk().deviceCode).toEqual(deviceCode);
    expect(onDisk().url).toBe(validCheckoutUrl);
    const served = await state();
    expect(served.checkout).toMatchObject({ state: 'waiting', deviceCodeWaiting: true, url: validCheckoutUrl });
    // The served state and every event frame say only that a code waits: any localhost page can read those.
    for (const body of [JSON.stringify(served), ...frames]) expect(body).not.toContain(deviceCode.userCode);
    expect(await (await read()).json()).toEqual(deviceCode);
    expect((await read({ Origin: origin })).status).toBe(200);
    for (const headers of [{ Origin: 'http://127.0.0.1:1' }, { Origin: 'https://evil.example' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'X-Forwarded-For': '203.0.113.9' }]) {
      expect((await read(headers)).status).toBe(403);
    }
    expect(await (await read({ Origin: 'https://evil.example' })).json()).toEqual({ error: 'The device code is available only from the local setup page.' });

    // A waiting report without a code (a new run, before it knows its pairing) shows none.
    expect((await waiting()).status).toBe(200);
    expect((await state()).checkout.deviceCodeWaiting).toBeUndefined();
    expect((await state()).checkout.url).toBeUndefined();
    expect((await read()).status).toBe(404);
    const liveCode = { userCode: 'CCCC-DDDD', expiresAt: new Date(Date.now() + 600_000).toISOString() };
    await waiting({ deviceCode: liveCode, checkoutUrl: validCheckoutUrl });
    expect(await (await read()).json()).toEqual(liveCode);

    // Reopen (POST /api/setup/checkout) preserves a live (unexpired) deviceCode and url so the code never vanishes!
    const reopened = await post('/api/setup/checkout', {});
    expect(reopened.status).toBe(200);
    expect(await reopened.json()).toMatchObject({ checkout: { state: 'requested', deviceCodeWaiting: true, url: validCheckoutUrl } });
    expect(onDisk().deviceCode).toEqual(liveCode);
    expect(onDisk().url).toBe(validCheckoutUrl);
    expect(await (await read()).json()).toEqual(liveCode);

    // Reopen after expiry clears the dead deviceCode and url so a fresh pairing can replace it.
    await waiting({ deviceCode: { userCode: 'EEEE-FFFF', expiresAt: new Date(Date.now() - 1_000).toISOString() }, checkoutUrl: validCheckoutUrl });
    expect((await post('/api/setup/checkout', {})).status).toBe(200);
    expect(onDisk().deviceCode).toBeUndefined();
    expect(onDisk().url).toBeUndefined();
    expect((await read()).status).toBe(404);

    // Failed and paid each clear the code and url.
    await waiting({ deviceCode, checkoutUrl: validCheckoutUrl });
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'failed', error: 'Checkout did not finish.' });
    expect(onDisk().deviceCode).toBeUndefined();
    expect(onDisk().url).toBeUndefined();
    expect((await read()).status).toBe(404);
    // The closed reason goes only with a failed checkout, and the next report drops it.
    expect((await waiting({ checkoutFailure: 'timed_out' })).status).toBe(400);
    expect((await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'failed', checkoutFailure: 'cmem.ai is down' })).status).toBe(400);
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'failed', checkoutFailure: 'timed_out' });
    expect((await state()).checkout.failure).toBe('timed_out');
    await waiting({ deviceCode, checkoutUrl: validCheckoutUrl });
    expect((await state()).checkout.failure).toBeUndefined();
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'paid' });
    expect(onDisk()).toMatchObject({ state: 'paid' });
    expect(onDisk().deviceCode).toBeUndefined();
    expect(onDisk().url).toBeUndefined();
    expect((await state()).checkout.deviceCodeWaiting).toBeUndefined();
    expect((await read()).status).toBe(404);
  });

  it('takes a DeepSeek Harness profile up to the one limit the setup page uses too', async () => {
    await start();
    await post('/api/setup/install/installer', { status: 'waiting', catalog });
    expect((await post('/api/setup/install', { ...catalog.defaults, dshProfile: 'p'.repeat(SETUP_DSH_PROFILE_MAX_CHARACTERS + 1) })).status).toBe(400);
    expect((await post('/api/setup/install', { ...catalog.defaults, dshProfile: 'p'.repeat(SETUP_DSH_PROFILE_MAX_CHARACTERS) })).status).toBe(200);
    expect((await state()).install.selection.dshProfile).toHaveLength(SETUP_DSH_PROFILE_MAX_CHARACTERS);
  });

  it('takes a signup note up to the one limit the setup page uses too', async () => {
    await start();
    await post('/api/setup/install/installer', { status: 'waiting', catalog });
    const withNote = (length: number) => ({ ...catalog.defaults, email: 'person@example.com', note: 'n'.repeat(length) });
    expect((await post('/api/setup/install', withNote(SETUP_INSTALL_NOTE_MAX_CHARACTERS + 1))).status).toBe(400);
    expect((await post('/api/setup/install', withNote(SETUP_INSTALL_NOTE_MAX_CHARACTERS))).status).toBe(200);
    // The note is kept for the installer only (the state view never serves it), at its full length.
    expect(JSON.parse(readFileSync(statePath, 'utf8')).install.selection.note).toHaveLength(SETUP_INSTALL_NOTE_MAX_CHARACTERS);
  });

  it('a retry that unticks the email drops the stored one', async () => {
    await start();
    await post('/api/setup/install/installer', { status: 'waiting', catalog });
    await post('/api/setup/install', { ...catalog.defaults, email: 'person@example.com' });
    await post('/api/setup/install/installer', { status: 'failed', error: 'x' });
    expect((await post('/api/setup/install', catalog.defaults)).status).toBe(200);
    expect(JSON.parse(readFileSync(statePath, 'utf8')).install.selection.email).toBeUndefined();
  });

  it('keeps failed installation reviewable and requires an explicit retry', async () => {
    await start();
    expect((await post('/api/setup/install/installer', { status: 'waiting' })).status).toBe(400);
    expect((await post('/api/setup/install/installer', { status: 'ready' })).status).toBe(409);
    await post('/api/setup/install/installer', { status: 'waiting', catalog });
    await post('/api/setup/install', catalog.defaults);
    await post('/api/setup/install/installer', { status: 'failed', error: 'Could not write configuration' });
    expect((await state()).install).toMatchObject({ status: 'failed', error: 'Could not write configuration' });
    expect((await post('/api/setup/install/installer', { status: 'ready' })).status).toBe(409);
    expect((await post('/api/setup/install', catalog.defaults)).status).toBe(200);
    expect((await post('/api/setup/install/installer', { status: 'ready' })).status).toBe(200);
    await post('/api/setup/install/installer', { status: 'waiting', catalog });
    expect((await state()).install.selection).toBeNull();
  });

  it('resumes deferred onboarding only on a local explicit request', async () => {
    let resumes = 0;
    await start(null, async () => { resumes++; });
    expect((await post('/api/setup/resume', {})).status).toBe(409);
    expect(resumes).toBe(0);
    await post('/api/setup/install/installer', { status: 'waiting', catalog });
    const foreign = { 'Content-Type': 'application/json', Origin: 'https://evil.example' };
    expect((await post('/api/setup/resume', {}, foreign)).status).toBe(403);
    expect((await post('/api/setup/install', catalog.defaults, foreign)).status).toBe(403);
    expect((await post('/api/setup/install/installer', { status: 'ready' }, foreign)).status).toBe(403);
    expect(resumes).toBe(0);
    expect((await post('/api/setup/resume', {})).status).toBe(202);
    expect(resumes).toBe(1);
  });

  it('honors externally controlled telemetry and disabled email signup', async () => {
    await start();
    await post('/api/setup/install/installer', { status: 'waiting', catalog: { ...catalog, telemetryLocked: true, emailEnabled: false } });
    expect((await post('/api/setup/install', { ...catalog.defaults, telemetryEnabled: true })).status).toBe(400);
    expect((await post('/api/setup/install', { ...catalog.defaults, telemetryAccountLink: true })).status).toBe(400);
    expect((await post('/api/setup/install', { ...catalog.defaults, email: 'test@example.com' })).status).toBe(400);
    expect((await post('/api/setup/install', catalog.defaults)).status).toBe(200);
  });

  it('starts a manual refresh through the origin-guarded endpoint', async () => {
    const reasons: string[] = [];
    await start({ start() {}, close() {}, status: () => null, async runNow({ reason }: { reason: string }) { reasons.push(reason); return 'running'; } });
    const response = await post('/api/work-view/refresh', {});
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ state: 'running' });
    expect(reasons).toEqual(['manual']);
  });

  it('answers at once while a manual refresh runs, without waiting for it to end', async () => {
    const worker = { busy: false, start() {}, close() {}, status: () => null, runNow() { worker.busy = true; return new Promise(() => {}); } };
    await start(worker);
    const response = await post('/api/work-view/refresh', {});
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ state: 'running' });
  });

  it('says when a manual refresh found nothing due', async () => {
    await start({ start() {}, close() {}, status: () => null, async runNow() { return 'idle'; } });
    const response = await post('/api/work-view/refresh', {});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: 'idle' });
  });

  it('refuses a manual refresh while setup runs', async () => {
    await start({ start() {}, close() {}, status: () => null, async runNow() { return 'setup-running'; } });
    const response = await post('/api/work-view/refresh', {});
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Refresh is unavailable until setup finishes.' });
  });

  it('a manual refresh spends nothing during setup, even with scheduled refresh off', async () => {
    await start();
    let scanning = true;
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH: 'false' }));
    const refresh = defaultAutoRefresh(dir, settingsPath, statePath, () => scanning, () => '', () => ({ placed: 0, focusAreaIds: [] }));
    expect(await refresh.runNow({ reason: 'manual' })).toBe('setup-running');
    scanning = false;
    writeFileSync(sessionPath, JSON.stringify({ pid: process.pid }));
    await post('/api/setup/installer', { stage: 'waiting-for-choice' });
    expect(await refresh.runNow({ reason: 'manual' })).toBe('setup-running');
    refresh.close();
  });

  it('refuses a manual refresh request from a different origin', async () => {
    await start({ start() {}, close() {}, status: () => null, async runNow() { throw new Error('must not run'); } });
    const response = await post('/api/work-view/refresh', {}, { 'Content-Type': 'application/json', Origin: 'https://evil.example' });
    expect(response.status).toBe(403);
  });

  it('reports when manual refresh is unavailable on this worker', async () => {
    await start();
    const response = await post('/api/work-view/refresh', {});
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Refresh is unavailable on this worker.' });
  });

  it('start pending on a machine that never finished setup, with nothing pre-selected', async () => {
    await start();
    expect(await state()).toEqual({ status: 'pending', choice: null, installer: null, checkout: null, tools: null, completedAt: null, alreadyPro: false, hostedObserver: false, history: { projects: 0, sessions: 0, observations: 0 }, memorySynced: false, historyImport: null, backgroundWorkRunning: [] });
    expect(existsSync(statePath)).toBe(false);
  });

  it('pauses local auto refresh only for active setup, preserving non-GUI installs and completed setup', async () => {
    await start();
    let scanning = false;
    const refresh = defaultAutoRefresh(dir, settingsPath, statePath, () => scanning, () => '', () => ({ placed: 0, focusAreaIds: [] }));
    const enabled = () => (refresh as unknown as { enabled: () => boolean }).enabled();
    expect(enabled()).toBe(true); // Non-GUI installs do not write a funnel marker.
    scanning = true;
    expect(enabled()).toBe(false);
    scanning = false;
    writeFileSync(sessionPath, JSON.stringify({ pid: process.pid }));
    await post('/api/setup/installer', { stage: 'waiting-for-choice' });
    expect(enabled()).toBe(false);
    await post('/api/setup/choice', { branch: 'home', memoryBilling: 'existing' });
    await post('/api/setup/installer', { stage: 'home-ready' });
    await post('/api/setup/complete', {});
    expect(enabled()).toBe(true);
    refresh.close();
  });

  it('resumes local refresh after an interrupted installer without discarding saved setup progress', async () => {
    const saved = { status: 'pending', choice: { branch: 'home', memoryBilling: 'existing', chosenAt: 'earlier' } };
    writeFileSync(statePath, JSON.stringify(saved));
    writeFileSync(sessionPath, JSON.stringify({ pid: 2 ** 22 + 12345 }));
    await start();
    const refresh = defaultAutoRefresh(dir, settingsPath, statePath, () => false, () => '', () => ({ placed: 0, focusAreaIds: [] }));
    try {
      expect((refresh as unknown as { enabled: () => boolean }).enabled()).toBe(true);
      expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual(saved);
    } finally {
      refresh.close();
    }
  });

  it('resumes after normal session removal and surfaces a corrupt session marker', async () => {
    await start();
    const refresh = defaultAutoRefresh(dir, settingsPath, statePath, () => false, () => '', () => ({ placed: 0, focusAreaIds: [] }));
    const enabled = () => (refresh as unknown as { enabled: () => boolean }).enabled();
    try {
      writeFileSync(sessionPath, JSON.stringify({ pid: process.pid }));
      expect(enabled()).toBe(false);
      rmSync(sessionPath);
      expect(enabled()).toBe(true);
      writeFileSync(sessionPath, '{broken');
      expect(enabled).toThrow();
    } finally {
      refresh.close();
    }
  });

  it('keeps local work paused until an active scan ends after the installer exits', async () => {
    await start();
    const testRoutes = routes as unknown as { setupScan: unknown; setupIsActive: () => boolean };
    let phase = 'reading';
    testRoutes.setupScan = { state: () => ({ phase }) };
    for (phase of ['reading', 'checking', 'saving', 'organizing', 'uploading']) expect(testRoutes.setupIsActive()).toBe(true);
    // A closed tab leaves the scan waiting for an answer forever, so waiting must not hold local work paused.
    for (phase of ['idle', 'done', 'failed', 'awaiting-consent']) expect(testRoutes.setupIsActive()).toBe(false);
  });

  it('keeps local work paused without an error while the machine has no free file descriptors, and reads again on every tick', async () => {
    await start();
    writeFileSync(statePath, JSON.stringify({ status: 'pending' }));
    const testRoutes = routes as unknown as { setupIsActive: () => boolean };
    let code = 'EMFILE';
    const read = spyOn(fs, 'readFileSync').mockImplementation(() => { throw Object.assign(new Error(`${code}: too many open files`), { code }); });
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    const exhaustionWarnings = () => warn.mock.calls.filter(([, message]) => String(message).includes('no file descriptors are free')).length;
    try {
      expect(testRoutes.setupIsActive()).toBe(true);
      expect(testRoutes.setupIsActive()).toBe(true);
      expect(read).toHaveBeenCalledTimes(2);
      code = 'ENFILE';
      expect(testRoutes.setupIsActive()).toBe(true);
      expect(read).toHaveBeenCalledTimes(3);
      expect(exhaustionWarnings()).toBe(1);
      code = 'EACCES';
      expect(() => testRoutes.setupIsActive()).toThrow('EACCES');
      read.mockRestore();
      expect(testRoutes.setupIsActive()).toBe(false);
      // A new episode after a successful read warns again.
      code = 'EMFILE';
      const readAgain = spyOn(fs, 'readFileSync').mockImplementation(() => { throw Object.assign(new Error(`${code}: too many open files`), { code }); });
      try {
        expect(testRoutes.setupIsActive()).toBe(true);
        expect(exhaustionWarnings()).toBe(2);
      } finally {
        readAgain.mockRestore();
      }
    } finally {
      read.mockRestore();
      warn.mockRestore();
    }
  });

  it('report a setup scan as extraction in every phase until it ends, the upload question included (the installer holds any restart for it)', async () => {
    await start();
    // A scan in a given phase, set the way the setupIsActive test above sets one.
    const testRoutes = routes as unknown as { setupScan: unknown };
    let phase = 'reading';
    testRoutes.setupScan = { state: () => ({ phase }) };
    for (phase of ['reading', 'checking', 'saving', 'organizing', 'awaiting-consent', 'uploading']) expect((await state()).backgroundWorkRunning).toEqual(['extraction']);
    for (phase of ['idle', 'done', 'failed']) expect((await state()).backgroundWorkRunning).toEqual([]);
  });

  it('report a live extraction run as background work (the installer holds any restart for it), not one a restart cut off', async () => {
    let status: Record<string, unknown> | null = { state: 'running', pid: process.pid };
    await start({ status: () => status, start() {}, close() {}, async runNow() { return 'idle'; } });
    expect((await state()).backgroundWorkRunning).toEqual(['extraction']);
    // A 'running' record left by a worker process that is gone.
    status = { state: 'running', pid: 2 ** 22 + 12345 };
    expect((await state()).backgroundWorkRunning).toEqual([]);
    // PID 1 belongs to another user (signal 0 gives EPERM), so its run is live. Windows has no PID 1.
    if (process.platform !== 'win32') {
      status = { state: 'running', pid: 1 };
      expect((await state()).backgroundWorkRunning).toEqual(['extraction']);
    }
    status = { state: 'ok', pid: process.pid };
    expect((await state()).backgroundWorkRunning).toEqual([]);
  });

  it('report no extraction run, and still answer, when refresh.json cannot be read', async () => {
    await start({ status: () => { throw new SyntaxError('JSON Parse error: Unrecognized token'); }, start() {}, close() {}, async runNow() { return 'idle'; } });
    const response = await fetch(`${origin}/api/setup/state`);
    expect(response.status).toBe(200);
    expect((await response.json()).backgroundWorkRunning).toEqual([]);
  });

  it('fail the setup state request when refresh.json cannot be opened for a reason other than unreadable bytes', async () => {
    await start({ status: () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); }, start() {}, close() {}, async runNow() { return 'idle'; } });
    const response = await fetch(`${origin}/api/setup/state`);
    expect(response.status).toBe(500);
  });

  it('report an existing CMEM Pro configuration so On The Go is pre-selected', async () => {
    writeFileSync(settingsPath, JSON.stringify({ env: {
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'token', CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user', CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://hub.example',
    } }));
    await start();
    expect((await state()).alreadyPro).toBe(true);
    // Cloud Sync alone is not hosted memory writing: Work View may still offer that.
    expect((await state()).hostedObserver).toBe(false);
  });

  it('report an observer that already writes memories on cmem.ai, so Work View does not offer hosted writing again', async () => {
    writeFileSync(settingsPath, JSON.stringify({ env: {
      CLAUDE_MEM_PROVIDER: 'openrouter', CLAUDE_MEM_OPENROUTER_API_KEY: 'cm_pro_fixture', CLAUDE_MEM_OPENROUTER_BASE_URL: 'https://cmem.ai/api/inference/v1',
    } }));
    await start();
    expect(await state()).toMatchObject({ alreadyPro: true, hostedObserver: true });
  });

  it('accept only well-formed choices from the viewer page', async () => {
    await start();
    expect((await post('/api/setup/choice', { branch: 'home', memoryBilling: 'existing' }, { 'Content-Type': 'application/json', Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post('/api/setup/choice', { branch: 'away', memoryBilling: 'hosted' })).status).toBe(400);
    expect((await post('/api/setup/choice', { branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'free' })).status).toBe(400);
    expect((await post('/api/setup/choice', { branch: 'home', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_monthly' })).status).toBe(400);
    expect((await post('/api/setup/choice', { branch: 'go', memoryBilling: 'hosted', cloudSyncOffer: 'cloud_sync_monthly' })).status).toBe(400);
    expect((await state()).choice).toBeNull();
  });

  it('defaults own-provider Cloud Sync to monthly, allows switching plans while unpaid, and locks once paid', async () => {
    await start();
    writeFileSync(sessionPath, JSON.stringify({ pid: process.pid }));
    await post('/api/setup/installer', { stage: 'waiting-for-choice' });
    expect((await post('/api/setup/choice', { branch: 'go', memoryBilling: 'existing' })).status).toBe(200);
    expect((await state()).choice).toMatchObject({ branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_monthly' });
    const annual = { branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_annual' };
    expect((await post('/api/setup/choice', annual)).status).toBe(200);
    expect(JSON.parse(readFileSync(statePath, 'utf8')).choice).toMatchObject(annual);
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout' });
    expect((await post('/api/setup/choice', annual)).status).toBe(200);
    // While unpaid, switching back to monthly or local succeeds and resets installer stage cleanly.
    expect((await post('/api/setup/choice', { ...annual, cloudSyncOffer: 'cloud_sync_monthly' })).status).toBe(200);
    expect((await state()).installer.stage).toBe('waiting-for-choice');
    expect((await post('/api/setup/choice', annual)).status).toBe(200);
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout' });
    expect((await post('/api/setup/checkout', {})).status).toBe(200);
    expect((await post('/api/setup/complete', {})).status).toBe(409);
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'paid' });
    // Once paid, the plan is locked and different choices are refused with 409.
    expect((await post('/api/setup/choice', { ...annual, cloudSyncOffer: 'cloud_sync_monthly' })).status).toBe(409);
    expect((await post('/api/setup/choice', { branch: 'go', memoryBilling: 'existing' })).status).toBe(409);
    expect((await post('/api/setup/choice', { branch: 'go', memoryBilling: 'hosted' })).status).toBe(409);
    expect((await post('/api/setup/complete', {})).status).toBe(200);
  });

  it('retains explicit Work View sharing on a new standalone choice and locks it once paid', async () => {
    await start();
    expect((await post('/api/setup/choice', { branch: 'home', memoryBilling: 'existing', shareWorkView: true })).status).toBe(400);
    expect((await post('/api/setup/choice', { branch: 'go', memoryBilling: 'hosted', shareWorkView: true })).status).toBe(400);
    const plan = { branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_monthly', openCheckout: true };
    const selected = await post('/api/setup/choice', { ...plan, shareWorkView: true });
    expect(selected.status).toBe(200);
    expect((await selected.json()).choice.shareWorkView).toBe(true);
    // While unpaid, switching plans is allowed; once paid, changing shareWorkView or plan is refused with 409.
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'paid' });
    expect((await post('/api/setup/choice', plan)).status).toBe(409);
  });

  it('saves a direct checkout once, allows switching plans cleanly before payment, and locks once paid', async () => {
    await start();
    const annual = { branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_annual', openCheckout: true };
    await post('/api/setup/installer', { stage: 'waiting-for-choice' });
    const first = await (await post('/api/setup/choice', annual)).json();
    expect(first.checkout).toMatchObject({ state: 'requested', requests: 1 });
    expect(first.choice.cloudSyncOffer).toBe('cloud_sync_annual');
    // Re-submitting the exact same plan does not create a duplicate checkout request.
    expect((await (await post('/api/setup/choice', annual)).json()).checkout).toEqual(first.checkout);
    // Switching to monthly or local while unpaid succeeds without 409 and clears/replaces pending checkout.
    const switchedMonthly = await post('/api/setup/choice', { ...annual, cloudSyncOffer: 'cloud_sync_monthly' });
    expect(switchedMonthly.status).toBe(200);
    expect((await switchedMonthly.json()).checkout).toMatchObject({ state: 'requested', requests: 1 });
    const switchedHome = await post('/api/setup/choice', { branch: 'home', memoryBilling: 'existing' });
    expect(switchedHome.status).toBe(200);
    expect((await switchedHome.json()).checkout).toBeNull();
    // Switch back to annual, pay, and verify locked.
    const backAnnual = await (await post('/api/setup/choice', annual)).json();
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout' });
    expect((await state()).checkout).toEqual(backAnnual.checkout);
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'paid' });
    expect((await (await post('/api/setup/choice', annual)).json()).checkout.state).toBe('paid');
    expect((await state()).checkout.requests).toBe(1);
    expect((await post('/api/setup/choice', { branch: 'home', memoryBilling: 'existing' })).status).toBe(409);
  });

  it('saves the Cloud choice without the scan\'s usage or prompts', async () => {
    const scan = new SetupScan({ getStore: () => { throw new Error('A saved choice must not start a scan'); } });
    const idle = scan.state();
    spyOn(scan, 'state').mockReturnValue({
      ...idle, done: true, phase: 'done',
      recentPrompts: [{ agent: 'codex', at: '2026-11-23T18:00:00Z', text: 'Original private prompt' }],
      usage: { agents: [], windowDays: 30, windowStart: '2026-10-24', totalTokens: 12345, observations: 0, coverage: 'partial', persona: null, efficiencyPercent: null },
    });
    await start(null, undefined, scan);
    const plan = { branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_monthly', openCheckout: true };
    const saved = (await (await post('/api/setup/choice', plan)).json()).choice;
    expect(Object.keys(saved).sort()).toEqual(['branch', 'chosenAt', 'cloudSyncOffer', 'memoryBilling']);
    expect(readFileSync(statePath, 'utf8')).not.toContain('Original private prompt');
    expect(readFileSync(statePath, 'utf8')).not.toContain('12345');
  });

  it('keeps a saved hosted choice as the legacy bundle, without silently adding a Cloud offer, and locks once paid', async () => {
    await start();
    await post('/api/setup/choice', { branch: 'go', memoryBilling: 'hosted' });
    expect((await state()).choice.cloudSyncOffer).toBeUndefined();
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout' });
    expect((await post('/api/setup/choice', { branch: 'go', memoryBilling: 'hosted' })).status).toBe(200);
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'paid' });
    expect((await post('/api/setup/choice', { branch: 'go', memoryBilling: 'existing' })).status).toBe(409);
  });

  it('record the choice, lock it once the installer applied it, and finish setup once', async () => {
    await start();
    expect((await post('/api/setup/complete', {})).status).toBe(409);

    expect((await post('/api/setup/installer', { stage: 'waiting-for-choice' })).status).toBe(200);
    const chosen = await post('/api/setup/choice', { branch: 'go', memoryBilling: 'hosted' });
    expect(chosen.status).toBe(200);
    expect((await chosen.json()).choice).toMatchObject({ branch: 'go', memoryBilling: 'hosted' });
    // Before the installer acts, the person can still change their mind.
    expect((await post('/api/setup/choice', { branch: 'home', memoryBilling: 'existing' })).status).toBe(200);

    expect((await post('/api/setup/installer', { stage: 'home-ready' })).status).toBe(200);
    expect((await post('/api/setup/choice', { branch: 'go', memoryBilling: 'hosted' })).status).toBe(409);
    expect((await post('/api/setup/choice', { branch: 'home', memoryBilling: 'existing' })).status).toBe(200);

    const completed = await post('/api/setup/complete', {});
    expect(completed.status).toBe(200);
    expect(await completed.json()).toMatchObject({ status: 'complete', choice: { branch: 'home' }, installer: { stage: 'home-ready' } });
    expect(JSON.parse(readFileSync(statePath, 'utf8')).status).toBe('complete');
    expect((await post('/api/setup/choice', { branch: 'go', memoryBilling: 'hosted' })).status).toBe(409);
  });

  it('clear an interrupted run\'s choice when a new installer starts waiting', async () => {
    await start();
    await post('/api/setup/installer', { stage: 'waiting-for-choice' });
    await post('/api/setup/choice', { branch: 'go', memoryBilling: 'hosted' });
    await post('/api/setup/installer', { stage: 'failed', error: 'cmem.ai unreachable' });
    expect((await state()).installer).toMatchObject({ stage: 'failed', error: 'cmem.ai unreachable' });
    await post('/api/setup/installer', { stage: 'waiting-for-choice' });
    expect((await state()).choice).toBeNull();
  });

  it('push every change on the work view event stream', async () => {
    await start();
    const controller = new AbortController();
    const response = await fetch(`${origin}/api/work-view/events`, { signal: controller.signal });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    // Whole blocks only: a read can end partway through one.
    const setupStates = () => buffer.split('\n\n').slice(0, -1).filter(block => block.startsWith('event: setup-state\n')).map(block => JSON.parse(block.split('\ndata: ')[1]));
    // A stream's first view is read off the HTTP thread, so wait for it before changing anything.
    while (!setupStates().length) buffer += decoder.decode((await reader.read()).value, { stream: true });
    await post('/api/setup/installer', { stage: 'waiting-for-choice' });
    while (!setupStates().some(view => view.installer?.stage === 'waiting-for-choice')) buffer += decoder.decode((await reader.read()).value, { stream: true });
    controller.abort();
    expect(setupStates()[0].installer).toBeNull();
    expect(setupStates().at(-1).installer.stage).toBe('waiting-for-choice');
  });

  it('send the current setup state on every new event stream, so a reconnect sees a checkout paid while it was away', async () => {
    await start();
    await post('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: 'paid' });
    const controller = new AbortController();
    const reader = (await fetch(`${origin}/api/work-view/events`, { signal: controller.signal })).body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (!buffer.includes('event: setup-state\n') || !buffer.slice(buffer.indexOf('event: setup-state\n')).includes('\n\n')) buffer += decoder.decode((await reader.read()).value, { stream: true });
    controller.abort();
    const block = buffer.slice(buffer.indexOf('event: setup-state\n')).split('\n\n')[0];
    expect(JSON.parse(block.split('\ndata: ')[1]).checkout.state).toBe('paid');
  });

  it('import history only on On The Go, and only with a history import on the worker', async () => {
    await start();
    expect((await post('/api/setup/import', {})).status).toBe(503);
  });
});

describe('the first synced memory in the setup state', () => {
  // The columns the setup view reads (readHistoryCounts, ownMemorySynced) and the v47 launch ledger, as SessionStore
  // creates them; SessionStore itself is not loaded here.
  function memoryDatabase(): string {
    const path = join(dir, `memory-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    const db = new Database(path);
    for (const table of ['observations', 'session_summaries']) {
      db.run(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT, memory_session_id TEXT,
        synced_at INTEGER, origin_device_id TEXT, sync_rev TEXT NOT NULL DEFAULT '1')`);
    }
    db.run('CREATE TABLE sync_launch_exclusions (kind TEXT NOT NULL, origin_local_id TEXT NOT NULL, through_rev TEXT NOT NULL, PRIMARY KEY (kind, origin_local_id))');
    // The pre-launch corpus: stamped by v47 without a hub acknowledgement, and recorded in the ledger.
    db.run("INSERT INTO observations (project, memory_session_id, synced_at) VALUES ('p', 'm', 1790000000000)");
    db.run("INSERT INTO sync_launch_exclusions (kind, origin_local_id, through_rev) VALUES ('observation', '1', '1')");
    db.close();
    return path;
  }

  it('reports a hub acknowledgement from the database, so it survives a worker restart', async () => {
    const path = memoryDatabase();
    await start(null, undefined, null, path);
    expect((await state()).memorySynced).toBe(false);
    const db = new Database(path);
    db.run("INSERT INTO observations (project, memory_session_id, synced_at) VALUES ('p', 'm', 1790000060000)");
    db.close();
    expect(await state()).toMatchObject({ memorySynced: true, history: { observations: 2 } });
    // A new worker has no in-memory acknowledgement counts; the database still says so.
    await stop();
    await start(null, undefined, null, path);
    expect((await state()).memorySynced).toBe(true);
  });
});

describe("the funnel's work list", () => {
  it('drops a conversation key it cannot read instead of failing the whole snapshot', async () => {
    const ledgerDir = mkdtempSync(join(scratchRoot, 'setup-work-keys-'));
    const databasePath = join(ledgerDir, 'work.db');
    const store = new SessionStore(databasePath);
    store.db.prepare('INSERT INTO sdk_sessions (content_session_id, project, platform_source, started_at, started_at_epoch) VALUES (?,?,?,?,?)')
      .run('sess-1', 'home', 'claude-code', '2026-01-01T00:00:00.000Z', 1_780_000_000_000);
    const sessionDbId = (store.db.query('SELECT id FROM sdk_sessions').get() as { id: number }).id;
    store.db.prepare('INSERT INTO user_prompts (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch) VALUES (?,?,?,?,?,?)')
      .run(sessionDbId, 'sess-1', 1, 'ask', '2026-01-01T00:01:00.000Z', 1_780_000_060_000);
    store.close();
    // The groups file is read as JSON with no shape check, and a shared member
    // arrives from another device, so a key that is not a conversation key can
    // reach the funnel. It names no conversation; the rest of the list is kept.
    const key = JSON.stringify(['conversation', 'claude-code', 'sess-1']);
    writeFileSync(join(ledgerDir, 'request-groups.json'), JSON.stringify({
      version: 1, updatedAt: null, ignored: {},
      conversations: { [key]: 'g_000000000001', 'not a conversation key': 'g_000000000001' },
      groups: { g_000000000001: { title: 'Ship the funnel', anchor: key } },
    }));
    await start(null, undefined, null, databasePath, ledgerDir);
    const response = await fetch(`${origin}/api/work-view`);
    expect(response.status).toBe(200);
    expect((await response.json()).setup.work).toEqual([{
      groupId: 'g_000000000001', title: 'Ship the funnel', platform: 'claude-code',
      lastActiveAt: new Date(1_780_000_060_000).toISOString(), progressPercent: null,
    }]);
    rmSync(ledgerDir, { recursive: true, force: true });
  });
});
