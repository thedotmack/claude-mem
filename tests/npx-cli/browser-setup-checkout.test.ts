// Funnel Phase 8: runBrowserSetup's checkout loop against the real setup endpoints. A repeat Continue while checkout
// is open opens it again; a failed checkout is reported and the next Continue runs a new one.
import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { WorkViewRoutes } from '../../src/services/worker/http/routes/WorkViewRoutes.js';
import {
  ackSetupLoopback,
  clearSetupLoopback,
  registerSetupLoopback,
  runBrowserSetup,
  waitSetupLoopback,
} from '../../src/npx-cli/install/browser-setup.js';
import { endSetupSession, startSetupSession } from '../../src/shared/setup-state.js';

const FIXTURE_HOME = join(import.meta.dir, '..', 'fixtures', 'prompt-import', 'home');
const scratchRoot = join(import.meta.dir, '..', '..', '.scratch', 'test-runs');
mkdirSync(scratchRoot, { recursive: true });
const dir = mkdtempSync(join(scratchRoot, 'browser-setup-checkout-'));
const statePath = join(dir, 'setup-state.json');

let server: Server;
let routes: WorkViewRoutes;
let origin: string;

afterEach(async () => {
  routes.close();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  rmSync(statePath, { force: true });
  endSetupSession(statePath);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function start(port = 0) {
  // install.ts starts this session before runBrowserSetup; the checkout route reads it to know an installer is alive.
  startSetupSession(statePath);
  routes = new WorkViewRoutes({
    databasePath: join(FIXTURE_HOME, 'no-work-state.db'), reviewPath: ':memory:', pollIntervalMs: 20,
    humanCopy: null, ledgerDir: null, setupScan: null, setupStatePath: statePath, settingsPath: join(dir, 'settings.json'),
  });
  const app = express();
  app.use(express.json());
  routes.setupRoutes(app);
  await new Promise<void>(resolve => { server = app.listen(port, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  origin = `http://127.0.0.1:${address.port}`;
}

const state = async () => (await fetch(`${origin}/api/setup/state`)).json() as Promise<any>;
const page = (path: string) => fetch(`${origin}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: '{}' });
async function until(check: (current: any) => boolean): Promise<any> {
  for (;;) { const current = await state(); if (check(current)) return current; await Bun.sleep(5); }
}

describe('installer checkout loop', () => {
  it('opens the selected standalone checkout after one choice request, even if submitted twice', async () => {
    await start();
    let opens = 0;
    const setup = runBrowserSetup({
      workerBaseUrl: origin, openBrowser: () => {}, log: { info: () => {}, warn: () => {} }, pollIntervalMs: 5,
      applyChoice: async choice => {
        expect(choice.cloudSyncOffer).toBe('cloud_sync_annual');
        return 'go-awaiting-checkout';
      },
      checkout: { run: async () => { opens++; return true; }, reopen: () => { throw new Error('Unexpected reopen'); } },
    });
    await until(current => current.installer?.stage === 'waiting-for-choice');
    const confirm = () => fetch(`${origin}/api/setup/choice`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_annual', openCheckout: true }),
    });
    expect((await Promise.all([confirm(), confirm()])).map(response => response.status)).toEqual([200, 200]);
    expect((await until(current => current.checkout?.state === 'paid')).checkout.requests).toBe(1);
    expect((await page('/api/setup/complete')).status).toBe(200);
    expect((await setup).checkoutPaid).toBe(true);
    expect(opens).toBe(1);
  });

  // Retry setup sends resume, then the same choice. The restarted installer may read the state before or after that choice.
  for (const choiceFirst of [true, false]) {
    for (const left of ['waiting', 'failed'] as const) {
      it(`Retry setup opens a checkout the closed terminal left ${left}, with the choice ${choiceFirst ? 'before' : 'after'} the restarted installer`, async () => {
        await start();
        const send = async (path: string, body: object) => expect((await fetch(`${origin}${path}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body),
        })).status).toBe(200);
        const choose = () => send('/api/setup/choice', { branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_monthly', openCheckout: true });
        await send('/api/setup/installer', { stage: 'waiting-for-choice' });
        await choose();
        await send('/api/setup/installer', { stage: 'go-awaiting-checkout', checkout: left });
        endSetupSession(statePath);
        await send('/api/setup/checkout', {});
        expect(await state()).toMatchObject({ installer: { stage: 'failed' }, checkout: null });

        if (choiceFirst) await choose();
        startSetupSession(statePath);
        let opens = 0;
        const setup = runBrowserSetup({
          workerBaseUrl: origin, openBrowser: () => {}, log: { info: () => {}, warn: () => {} }, pollIntervalMs: 5, resume: true,
          applyChoice: async () => 'go-awaiting-checkout',
          checkout: { run: async () => { opens++; return true; }, reopen: () => {} },
        });
        if (!choiceFirst) { await until(current => current.installer?.stage === 'go-awaiting-checkout'); await choose(); }
        await until(current => current.checkout?.state === 'paid');
        expect((await page('/api/setup/complete')).status).toBe(200);
        expect((await setup).checkoutPaid).toBe(true);
        expect(opens).toBe(1);
      });
    }
  }

  it('opens checkout per request, reopens on a repeat while open, reports failed, then paid', async () => {
    await start();
    const events: string[] = [];
    const runs: Array<(paid: boolean) => void> = [];
    const setup = runBrowserSetup({
      workerBaseUrl: origin, openBrowser: () => {}, log: { info: () => {}, warn: () => {} }, pollIntervalMs: 5,
      applyChoice: async () => 'go-awaiting-checkout',
      checkout: {
        run: () => { events.push('run'); return new Promise<boolean>(resolve => runs.push(resolve)); },
        reopen: () => { events.push('reopen'); },
        failureReason: () => 'timed_out',
      },
    });
    await until(current => current.installer?.stage === 'waiting-for-choice');
    await fetch(`${origin}/api/setup/choice`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ branch: 'go', memoryBilling: 'hosted' }) });
    await until(current => current.installer?.stage === 'go-awaiting-checkout');

    await page('/api/setup/checkout');
    await until(current => current.checkout?.state === 'waiting');
    await page('/api/setup/checkout');
    await until(() => events.includes('reopen'));
    await until(current => current.checkout?.state === 'waiting' && current.checkout.requests === 2);
    runs.shift()!(false);
    const failed = (await until(current => current.checkout?.state === 'failed')).checkout;
    expect(failed.error).toMatch(/Continue to open it again/);
    expect(failed.failure).toBe('timed_out');
    expect((await page('/api/setup/complete')).status).toBe(409);

    await page('/api/setup/checkout');
    await until(() => runs.length === 1);
    runs.shift()!(true);
    expect((await until(current => current.checkout?.state === 'paid')).checkout.failure).toBeUndefined();
    expect((await page('/api/setup/complete')).status).toBe(200);
    const outcome = await setup;
    expect(outcome).toMatchObject({ stage: 'go-awaiting-checkout', checkoutPaid: true });
    expect(events).toEqual(['run', 'reopen', 'run']);
  });

  it('puts the pairing\'s code on the setup page while checkout waits, keeps it across a reopen, and clears it once paid or failed', async () => {
    await start();
    // Still live through the test: a reopen after a code's expiry drops it (the next test).
    const first = { userCode: 'K7QM-4XPT', expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
    const fresh = { userCode: 'CCCC-DDDD', expiresAt: null };
    const runs: Array<(paid: boolean) => void> = [];
    let code = first;
    const setup = runBrowserSetup({
      workerBaseUrl: origin, openBrowser: () => {}, log: { info: () => {}, warn: () => {} }, pollIntervalMs: 5,
      applyChoice: async () => 'go-awaiting-checkout',
      checkout: {
        run: async (showCode) => { await showCode(code); return new Promise<boolean>(resolve => runs.push(resolve)); },
        reopen: () => {},
      },
    });
    const deviceCode = async () => {
      const response = await fetch(`${origin}/api/setup/checkout/device-code`);
      return response.ok ? response.json() : response.status;
    };
    await until(current => current.installer?.stage === 'waiting-for-choice');
    await fetch(`${origin}/api/setup/choice`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ branch: 'go', memoryBilling: 'existing', openCheckout: true, cloudSyncOffer: 'cloud_sync_monthly' }) });

    await until(current => current.checkout?.state === 'waiting' && current.checkout.deviceCodeWaiting === true);
    expect(await deviceCode()).toEqual(first);
    // A repeat Continue reopens the same pairing: its waiting report still carries that code.
    await page('/api/setup/checkout');
    await until(current => current.checkout?.state === 'waiting' && current.checkout.requests === 2 && current.checkout.deviceCodeWaiting === true);
    expect(await deviceCode()).toEqual(first);
    await until(() => runs.length === 1);
    runs.shift()!(false);
    const failed = await until(current => current.checkout?.state === 'failed');
    expect(failed.checkout.deviceCodeWaiting).toBeUndefined();
    expect(await deviceCode()).toBe(404);

    // The next ask's run waits on a new pairing: the page gets that one's code, never the old one.
    code = fresh;
    await page('/api/setup/checkout');
    await until(current => current.checkout?.state === 'waiting' && current.checkout.deviceCodeWaiting === true);
    expect(await deviceCode()).toEqual(fresh);
    await until(() => runs.length === 1);
    runs.shift()!(true);
    const paid = await until(current => current.checkout?.state === 'paid');
    expect(paid.checkout.deviceCodeWaiting).toBeUndefined();
    expect(await deviceCode()).toBe(404);
    expect((await page('/api/setup/complete')).status).toBe(200);
    expect((await setup).checkoutPaid).toBe(true);
  });

  it('stops showing a code once a reopen finds it expired and no fresh pairing started', async () => {
    await start();
    const expired = { userCode: 'K7QM-4XPT', expiresAt: new Date(Date.now() - 1_000).toISOString() };
    let settle!: (paid: boolean) => void;
    const setup = runBrowserSetup({
      workerBaseUrl: origin, openBrowser: () => {}, log: { info: () => {}, warn: () => {} }, pollIntervalMs: 5,
      applyChoice: async () => 'go-awaiting-checkout',
      checkout: {
        run: async (showCode) => { await showCode(expired); return new Promise<boolean>(resolve => { settle = resolve; }); },
        // Like createPairingCheckout when cmem.ai cannot start a fresh pairing: nothing new is shown.
        reopen: () => {},
      },
    });
    const deviceCodeStatus = async () => (await fetch(`${origin}/api/setup/checkout/device-code`)).status;
    await until(current => current.installer?.stage === 'waiting-for-choice');
    await fetch(`${origin}/api/setup/choice`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ branch: 'go', memoryBilling: 'existing', openCheckout: true, cloudSyncOffer: 'cloud_sync_monthly' }) });
    await until(current => current.checkout?.state === 'waiting' && current.checkout.deviceCodeWaiting === true);
    expect(await deviceCodeStatus()).toBe(200);

    await page('/api/setup/checkout');
    const waiting = await until(current => current.checkout?.state === 'waiting' && current.checkout.requests === 2);
    expect(waiting.checkout.deviceCodeWaiting).toBeUndefined();
    expect(await deviceCodeStatus()).toBe(404);
    settle(true);
    await until(current => current.checkout?.state === 'paid');
    expect((await page('/api/setup/complete')).status).toBe(200);
    expect((await setup).checkoutPaid).toBe(true);
  });

  it('restarts the worker for Cloud Sync before the page hears it is paid, and not after a failed checkout', async () => {
    await start();
    const runs: Array<(paid: boolean) => void> = [];
    const seen: string[] = [];
    let restarted!: () => void;
    const workerBack = new Promise<void>(resolve => { restarted = resolve; });
    const setup = runBrowserSetup({
      workerBaseUrl: origin, openBrowser: () => {}, log: { info: () => {}, warn: () => {} }, pollIntervalMs: 5,
      applyChoice: async () => 'go-awaiting-checkout',
      checkout: {
        run: () => new Promise<boolean>(resolve => runs.push(resolve)),
        reopen: () => {},
        onPaid: async () => {
          const current = await state();
          seen.push(`${current.checkout.state}/${current.status}`);
          // The worker restarts here: the installer and the page lose it for a moment.
          const port = (server.address() as { port: number }).port;
          routes.close();
          await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
          setTimeout(() => { void start(port).then(restarted); }, 30);
        },
      },
    });
    await until(current => current.installer?.stage === 'waiting-for-choice');
    await fetch(`${origin}/api/setup/choice`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ branch: 'go', memoryBilling: 'existing', openCheckout: true, cloudSyncOffer: 'cloud_sync_monthly' }) });
    while (runs.length === 0) await Bun.sleep(5);
    runs.shift()!(false);
    await until(current => current.checkout?.state === 'failed');
    expect(seen).toEqual([]);

    await page('/api/setup/checkout');
    while (runs.length === 0) await Bun.sleep(5);
    runs.shift()!(true);
    await workerBack;
    expect(seen).toEqual(['waiting/pending']);
    // The restarted worker kept the setup where it was, and finishing it still ends the installer's wait.
    await until(current => current.checkout?.state === 'paid');
    expect((await page('/api/setup/complete')).status).toBe(200);
    expect((await setup).checkoutPaid).toBe(true);
    expect(seen).toHaveLength(1);
  });

  it('reports checkout.url while waiting and lets the user switch from pending Cloud Sync to Free local setup cleanly', async () => {
    await start();
    const liveUrl = 'https://cmem.ai/api/pro/trial/claim?pairing=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&product=cloud_sync&offer=cloud_sync_monthly';
    const appliedBranches: string[] = [];
    let resets = 0;
    let abortedByChoiceChange = false;
    const setup = runBrowserSetup({
      workerBaseUrl: origin, openBrowser: () => {}, log: { info: () => {}, warn: () => {} }, pollIntervalMs: 5,
      applyChoice: async choice => {
        appliedBranches.push(choice.branch);
        return choice.branch === 'home' ? 'home-ready' : 'go-awaiting-checkout';
      },
      checkout: {
        reset: () => { resets++; },
        run: async (showCode, signal) => {
          await showCode({ userCode: 'K7QM-4XPT', expiresAt: new Date(Date.now() + 600_000).toISOString() }, liveUrl);
          return await new Promise<boolean>(resolve => {
            signal?.addEventListener('abort', () => { abortedByChoiceChange = true; resolve(false); }, { once: true });
          });
        },
        reopen: () => {},
      },
    });
    await until(current => current.installer?.stage === 'waiting-for-choice');
    const goRes = await fetch(`${origin}/api/setup/choice`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_monthly', openCheckout: true }),
    });
    expect(goRes.status).toBe(200);
    const waiting = await until(current => current.checkout?.state === 'waiting' && current.checkout.deviceCodeWaiting === true);
    expect(waiting.checkout.url).toBe(liveUrl);

    // User clicks Back and switches to "This computer (Free)" while checkout is pending: no 409, old wait aborts cleanly.
    const homeRes = await fetch(`${origin}/api/setup/choice`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ branch: 'home', memoryBilling: 'existing' }),
    });
    expect(homeRes.status).toBe(200);
    const ready = await until(current => current.installer?.stage === 'home-ready');
    expect(ready.checkout).toBeNull();
    expect(abortedByChoiceChange).toBe(true);
    expect(resets).toBe(1);
    expect((await page('/api/setup/complete')).status).toBe(200);
    const outcome = await setup;
    expect(outcome).toMatchObject({ choice: { branch: 'home' }, stage: 'home-ready', checkoutPaid: false });
    expect(appliedBranches).toEqual(['go', 'home']);
  });

  it('switches from pending Monthly Cloud Sync to Annual without creating a duplicate checkout', async () => {
    await start();
    const appliedOffers: Array<string | undefined> = [];
    let runs = 0;
    let resets = 0;
    let finishAnnual!: (paid: boolean) => void;
    const setup = runBrowserSetup({
      workerBaseUrl: origin, openBrowser: () => {}, log: { info: () => {}, warn: () => {} }, pollIntervalMs: 5,
      applyChoice: async choice => {
        appliedOffers.push(choice.cloudSyncOffer);
        return 'go-awaiting-checkout';
      },
      checkout: {
        reset: () => { resets++; },
        run: async (_showCode, signal) => {
          const runIndex = ++runs;
          if (runIndex === 1) {
            return await new Promise<boolean>(resolve => {
              signal?.addEventListener('abort', () => resolve(false), { once: true });
            });
          }
          return await new Promise<boolean>(resolve => { finishAnnual = resolve; });
        },
        reopen: () => {},
      },
    });
    await until(current => current.installer?.stage === 'waiting-for-choice');
    await fetch(`${origin}/api/setup/choice`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_monthly', openCheckout: true }),
    });
    await until(() => runs === 1);

    const switched = await fetch(`${origin}/api/setup/choice`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_annual', openCheckout: true }),
    });
    expect(switched.status).toBe(200);
    await until(() => runs === 2);
    expect(resets).toBe(1);
    finishAnnual(true);
    const paid = await until(current => current.checkout?.state === 'paid');
    expect(paid.checkout.requests).toBe(1);
    expect((await page('/api/setup/complete')).status).toBe(200);
    const outcome = await setup;
    expect(outcome).toMatchObject({ choice: { branch: 'go', cloudSyncOffer: 'cloud_sync_annual' }, checkoutPaid: true });
    expect(appliedOffers).toEqual(['cloud_sync_monthly', 'cloud_sync_annual']);
    expect(runs).toBe(2);
  });

  it('registers loopback state, clears it via DELETE /api/setup/loopback on plan switch, and acks callback with 303 on paid checkout', async () => {
    await start();
    const pairingA = '11111111111111111111111111111111';
    const stateA = 'StateA_1234567890_ABCDEFGHIJKL';
    const pairingB = '22222222222222222222222222222222';
    const stateB = 'StateB_1234567890_ABCDEFGHIJKL';
    const approvalCode = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';

    let activePairingId: string | null = null;
    let deliveredCode: string | null = null;
    let attempt = 0;

    const setup = runBrowserSetup({
      workerBaseUrl: origin,
      openBrowser: () => {},
      log: { info: () => {}, warn: () => {} },
      pollIntervalMs: 5,
      applyChoice: async choice => (choice.branch === 'home' ? 'home-ready' : 'go-awaiting-checkout'),
      checkout: {
        reset: () => {
          const prior = activePairingId;
          activePairingId = null;
          void clearSetupLoopback(origin, { pairingId: prior ?? undefined });
        },
        run: async (_showCode, signal) => {
          attempt++;
          const pairingId = attempt === 1 ? pairingA : pairingB;
          const loopbackState = attempt === 1 ? stateA : stateB;
          activePairingId = pairingId;
          await registerSetupLoopback(origin, { pairingId, loopbackState });
          const delivered = await waitSetupLoopback(origin, pairingId, { timeoutMs: 2_000, signal });
          if (!delivered || signal?.aborted) return false;
          deliveredCode = delivered.code;
          return true;
        },
        reopen: () => {},
        ackLoopback: async (ok) => {
          if (activePairingId) {
            await ackSetupLoopback(origin, { pairingId: activePairingId, ok });
          }
        },
        clearLoopback: async () => {
          await clearSetupLoopback(origin);
        },
      },
    });

    await until(current => current.installer?.stage === 'waiting-for-choice');

    // Step 1: Choose Cloud Sync monthly -> registers pairingA loopback state.
    await fetch(`${origin}/api/setup/choice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_monthly', openCheckout: true }),
    });
    await until(() => attempt === 1 && activePairingId === pairingA);

    // Step 2: Switch to Cloud Sync annual -> reset() clears pairingA and registers pairingB.
    await fetch(`${origin}/api/setup/choice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_annual', openCheckout: true }),
    });
    await until(() => attempt === 2 && activePairingId === pairingB);

    // Stale callback for pairingA MUST be rejected (403 mismatch against pairingB).
    const staleCb = await fetch(
      `${origin}/api/setup/callback?code=${approvalCode}&state=${stateA}&pairing=${pairingA}`,
      { redirect: 'manual' },
    );
    expect(staleCb.status).toBe(403);

    // Live callback for pairingB completes checkout and receives 303 to finish-setup!
    const liveCbPromise = fetch(
      `${origin}/api/setup/callback?code=${approvalCode}&state=${stateB}&pairing=${pairingB}`,
      { redirect: 'manual' },
    );
    const liveCb = await liveCbPromise;
    expect(liveCb.status).toBe(303);
    expect(liveCb.headers.get('location')).toBe(`${origin}/?setup=1&step=finish-setup&connected=1`);
    expect(liveCb.headers.get('location')).not.toContain(approvalCode);
    expect(liveCb.headers.get('location')).not.toContain(stateB);
    expect(deliveredCode).toBe(approvalCode);

    await until(current => current.checkout?.state === 'paid');
    expect((await page('/api/setup/complete')).status).toBe(200);
    const outcome = await setup;
    expect(outcome.checkoutPaid).toBe(true);
  });
});
