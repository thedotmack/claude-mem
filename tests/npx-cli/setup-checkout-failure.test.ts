// Why a setup checkout failed reaches setup telemetry as a closed reason, never as the message on screen.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { lastCheckoutFailureReason, waitForInstallerPairing, type InstallerOAuthPairing } from '../../src/npx-cli/commands/install';
import { parseSetupEvent, SETUP_CHECKOUT_FAILURES } from '../../src/shared/setup-funnel';
import { createSetupTracker } from '../../src/ui/my-work/src/setup/setup-telemetry.ts';

const realFetch = globalThis.fetch;
const telemetry = process.env.CLAUDE_MEM_TELEMETRY;
beforeEach(() => { process.env.CLAUDE_MEM_TELEMETRY = '0'; });
afterEach(() => {
  globalThis.fetch = realFetch;
  if (telemetry === undefined) delete process.env.CLAUDE_MEM_TELEMETRY; else process.env.CLAUDE_MEM_TELEMETRY = telemetry;
});

const pairing = (expiresAt = Date.now() + 60_000): InstallerOAuthPairing => ({
  pairingId: 'a'.repeat(32), secret: 's', userCode: 'ABCD-2345', authorizationUrl: 'https://cmem.ai/login',
  checkoutUrl: 'https://cmem.ai/api/pro/trial/claim', pollIntervalMs: 1, expiresAt,
});
const answer = (status: number, body: unknown = {}) => { globalThis.fetch = (async () => Response.json(body, { status })) as unknown as typeof fetch; };

describe('why a setup checkout failed', () => {
  it('names each way the wait for cmem.ai ends', async () => {
    answer(410);
    expect(await waitForInstallerPairing(pairing(), 'enrollment', 'test')).toBeNull();
    expect(lastCheckoutFailureReason()).toBe('pairing_expired');

    answer(503);
    expect(await waitForInstallerPairing(pairing(), 'enrollment', 'test')).toBeNull();
    expect(lastCheckoutFailureReason()).toBe('cmem_unreachable');

    expect(await waitForInstallerPairing(pairing(Date.now() - 1), 'enrollment', 'test')).toBeNull();
    expect(lastCheckoutFailureReason()).toBe('timed_out');

    answer(202, { stage: 'awaiting_approval' });
    const waiting = waitForInstallerPairing(pairing(), 'enrollment', 'test');
    process.emit('SIGINT');
    expect(await waiting).toBeNull();
    expect(lastCheckoutFailureReason()).toBe('cancelled');
  });

  it('keeps waiting through a dropped connection once cmem.ai has answered', async () => {
    const replies = [() => Response.json({ stage: 'awaiting_approval' }, { status: 202 }), ...Array(5).fill(() => { throw new TypeError('fetch failed'); }),
      () => Response.json({ status: 'ready', user_id: 'u', setup_token: 't', hub_url: 'https://hub.cmem.ai', plan: 'cloud_sync' })];
    globalThis.fetch = (async () => replies.shift()!()) as unknown as typeof fetch;
    expect((await waitForInstallerPairing(pairing(), 'enrollment', 'test'))?.kind).toBe('ready');
    expect(replies).toHaveLength(0);
    expect(lastCheckoutFailureReason()).toBeNull();
  });

  it('remembers across sign-in and setup that cmem.ai has answered for this code', async () => {
    const shared = pairing();
    answer(200, { status: 'authenticated', user_id: 'u' });
    expect((await waitForInstallerPairing(shared, 'login', 'test'))?.kind).toBe('authenticated');
    const replies = [...Array(5).fill(() => { throw new TypeError('fetch failed'); }),
      () => Response.json({ status: 'ready', user_id: 'u', setup_token: 't', hub_url: 'https://hub.cmem.ai', plan: 'cloud_sync' })];
    globalThis.fetch = (async () => replies.shift()!()) as unknown as typeof fetch;
    expect((await waitForInstallerPairing(shared, 'enrollment', 'test'))?.kind).toBe('ready');
  });

  it('a connection still lost when the code expires is named as the reason', async () => {
    let asked = 0;
    globalThis.fetch = (async () => asked++ ? Response.json({}, { status: 503 }) : Response.json({ stage: 'awaiting_approval' }, { status: 202 })) as unknown as typeof fetch;
    expect(await waitForInstallerPairing(pairing(Date.now() + 2_000), 'enrollment', 'test')).toBeNull();
    expect(asked).toBeGreaterThan(4);
    expect(lastCheckoutFailureReason()).toBe('cmem_unreachable');
  });

  it('a connected computer clears the last reason, and sign-in never sets one', async () => {
    answer(200, { status: 'ready', user_id: 'u', setup_token: 't', hub_url: 'https://hub.cmem.ai', plan: 'cloud_sync' });
    expect((await waitForInstallerPairing(pairing(), 'enrollment', 'test'))?.kind).toBe('ready');
    expect(lastCheckoutFailureReason()).toBeNull();
    answer(410);
    await waitForInstallerPairing(pairing(), 'login', 'test');
    expect(lastCheckoutFailureReason()).toBeNull();
  });

  it('is sent with the checkout error, and only a listed reason on that error is accepted', async () => {
    const sent: unknown[] = [];
    const tracker = createSetupTracker(async event => { sent.push(event); });
    tracker.start({ setup_flow_id: randomUUID(), already_pro: false });
    tracker.view('checkout', { branch: 'go', branch_confirmed: true });
    tracker.error('checkout_failed', 'timed_out');
    await tracker.flush();
    const error = sent.at(-1) as Record<string, unknown>;
    expect(error).toMatchObject({ event: 'setup_step_error', error_code: 'checkout_failed', checkout_failure: 'timed_out' });
    for (const reason of SETUP_CHECKOUT_FAILURES) expect(parseSetupEvent({ ...error, checkout_failure: reason })).not.toBeNull();
    expect(parseSetupEvent({ ...error, checkout_failure: 'cmem.ai is not responding.' })).toBeNull();
    expect(parseSetupEvent({ ...error, error_code: 'import_failed' })).toBeNull();
    const { checkout_failure: _, ...older } = error;
    expect(parseSetupEvent(older)).not.toBeNull();
  });
});
