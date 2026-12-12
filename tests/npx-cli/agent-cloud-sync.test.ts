import { expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  AGENT_FLOW_EXIT,
  cloudSyncTrialBody,
  deleteAgentPairing,
  fetchPublicCloudSyncOffer,
  parsePublicCloudSyncOffer,
  postAgentSignupEmail,
  postAgentSignupVerify,
  postCloudSyncTrial,
  readAgentPairing,
  renderSetupSummary,
  signupVerifyBody,
  writeAgentPairing,
  type AgentPairingFile,
} from '../../src/npx-cli/install/agent-cloud-sync.js';
import { CMEM_AGENT_CLOUD_SYNC_TRIAL_URL, CMEM_AGENT_SIGNUP_EMAIL_URL } from '../../src/npx-cli/cmem-pro-costs.js';

const pairing: AgentPairingFile = {
  pairing_id: 'a'.repeat(32),
  secret: 'b'.repeat(48),
  user_code: 'ABCD-EFGH',
  authorization_url: 'https://cmem.ai/login?next=%2Fapi%2Fpro%2Ftrial%2Fclaim',
  email: 'ada@example.com',
};

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

const offer = {
  offer_id: 'cloud_sync_monthly',
  product: 'cloud_sync',
  summary: 'Sync your memories and open your work from anywhere.',
  what_it_does: ['Sync saved memory', 'Open work from another machine'],
  trial_days: 30,
  card_required: false,
  price_after_trial: { amount_cents: 1200, currency: 'usd', interval: 'month', display: '$12/month' },
  how_to_cancel: 'The trial is set to end on its own. Nothing is charged unless you choose to continue for $12/month before it ends.',
};

it('reports a sign-in code only when the server says code_sent', async () => {
  const sent = await postAgentSignupEmail({
    email: 'ada@example.com',
    pairingId: pairing.pairing_id,
    fetchImpl: async () => jsonResponse(200, { status: 'code_sent' }),
  });
  expect(sent).toEqual({ ok: true, status: 'code_sent' });
});

it('maps signup failures to honest sentences and exit codes', async () => {
  const cases: Array<{ status: number; body: unknown; headers?: Record<string, string>; exitCode: number; includes: string; excludes: string }> = [
    { status: 400, body: { error: 'invalid_email' }, exitCode: AGENT_FLOW_EXIT.email_not_sent, includes: 'not valid', excludes: 'code sent' },
    { status: 429, body: { error: 'rate_limited' }, headers: { 'retry-after': '30' }, exitCode: AGENT_FLOW_EXIT.rate_limited, includes: 'Wait 30 seconds', excludes: 'code sent' },
    { status: 409, body: { error: 'email_suppressed', origin: 'bounce' }, exitCode: AGENT_FLOW_EXIT.email_suppressed, includes: 'after a bounce', excludes: 'code sent' },
    { status: 409, body: { error: 'email_suppressed', origin: 'complaint' }, exitCode: AGENT_FLOW_EXIT.email_suppressed, includes: 'after a complaint', excludes: 'manual block' },
    { status: 503, body: { error: 'delivery_unknown' }, exitCode: AGENT_FLOW_EXIT.email_not_sent, includes: 'could not confirm', excludes: 'code sent' },
    { status: 502, body: { error: 'send_failed' }, exitCode: AGENT_FLOW_EXIT.email_not_sent, includes: 'could not send', excludes: 'code sent' },
  ];
  for (const item of cases) {
    const result = await postAgentSignupEmail({
      email: 'ada@example.com',
      fetchImpl: async () => jsonResponse(item.status, item.body, item.headers),
    });
    expect(result.ok).toBe(false);
    if (result.ok) continue;
    expect(result.exitCode).toBe(item.exitCode);
    expect(result.message).toContain(item.includes);
    expect(result.message.toLowerCase()).not.toContain(item.excludes);
  }
});

it('does not treat a 200 without code_sent as a sent email', async () => {
  const result = await postAgentSignupEmail({
    email: 'ada@example.com',
    fetchImpl: async () => jsonResponse(200, { status: 'queued' }),
  });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message.toLowerCase()).not.toContain('code sent');
});

it('stores the bearer token in the pairing file and does not return it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-pairing-'));
  const path = join(dir, 'agent-pairing.json');
  try {
    writeAgentPairing(pairing, path);
    const result = await postAgentSignupVerify({
      email: pairing.email!,
      code: '123456',
      pairing,
      pairingPath: path,
      fetchImpl: async () => jsonResponse(200, {
        status: 'authenticated',
        user_id: 'user_1',
        token_type: 'Bearer',
        access_token: 'token-secret-value',
        expires_in: 3600,
      }),
    });
    expect(result).toEqual({ ok: true, userId: 'user_1' });
    expect(JSON.stringify(result)).not.toContain('token-secret-value');
    const stored = readAgentPairing(path);
    expect(stored?.access_token).toBe('token-secret-value');
    expect(statSync(path).mode & 0o777).toBe(0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('maps verify errors without claiming the account signed in', async () => {
  const result = await postAgentSignupVerify({
    email: pairing.email!,
    code: '000000',
    pairing,
    fetchImpl: async () => jsonResponse(401, { error: 'code_invalid' }),
  });
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.exitCode).toBe(AGENT_FLOW_EXIT.code_rejected);
  expect(result.message).toBe('That code is not valid.');
  const wrong = await postAgentSignupVerify({
    email: pairing.email!,
    code: '000000',
    pairing,
    fetchImpl: async () => jsonResponse(409, { error: 'wrong_account' }),
  });
  expect(wrong.ok).toBe(false);
  if (!wrong.ok) expect(wrong.message).toContain('different account');
});

it('posts the verify body with exactly four keys', async () => {
  let seenBody = '';
  await postAgentSignupVerify({
    email: pairing.email!,
    code: '123456',
    pairing,
    fetchImpl: async (_url, init) => {
      seenBody = String(init?.body);
      return jsonResponse(401, { error: 'code_invalid' });
    },
  });
  expect(JSON.parse(seenBody)).toEqual(signupVerifyBody({
    email: pairing.email!, code: '123456', pairingId: pairing.pairing_id, secret: pairing.secret,
  }));
  expect(Object.keys(JSON.parse(seenBody))).toEqual(['email', 'code', 'pairing_id', 'secret']);
});

it('posts the trial body with exactly three keys and polls only after trial_started or an approved device', async () => {
  let seenUrl = '';
  let seenBody = '';
  let seenAuth = '';
  const started = await postCloudSyncTrial({
    accessToken: 'token-secret-value',
    pairing,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenBody = String(init?.body);
      seenAuth = new Headers(init?.headers).get('authorization') ?? '';
      return jsonResponse(200, { status: 'trial_started', checkout_url: 'https://cmem.ai/pay' });
    },
  });
  expect(started).toEqual({ ok: true });
  expect(seenUrl).toBe(CMEM_AGENT_CLOUD_SYNC_TRIAL_URL);
  expect(JSON.parse(seenBody)).toEqual(cloudSyncTrialBody(pairing));
  expect(Object.keys(JSON.parse(seenBody))).toEqual(['pairing_id', 'secret', 'user_code']);
  expect(seenAuth).toBe('Bearer token-secret-value');
  expect(JSON.stringify(started)).not.toContain('checkout');
  const approved = await postCloudSyncTrial({
    accessToken: 'token-secret-value',
    pairing,
    fetchImpl: async () => jsonResponse(409, { device: 'approved' }),
  });
  expect(approved).toEqual({ ok: true });
  const checkoutOnly = await postCloudSyncTrial({
    accessToken: 'token-secret-value',
    pairing,
    fetchImpl: async () => jsonResponse(200, { checkout_url: 'https://cmem.ai/pay' }),
  });
  expect(checkoutOnly.ok).toBe(false);
});

it('stops when the trial route says a card is not allowed', async () => {
  const result = await postCloudSyncTrial({
    accessToken: 'token-secret-value',
    pairing,
    fetchImpl: async () => jsonResponse(409, { error: 'card_not_allowed' }),
  });
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.exitCode).toBe(AGENT_FLOW_EXIT.failed);
    expect(result.message).toContain('not started');
    expect(result.message).toContain('card');
    expect(result.message).not.toContain('http');
    expect(result.message).not.toContain('checkout');
  }
});

it('parses the public offer and refuses shapes that would invent terms', () => {
  expect(parsePublicCloudSyncOffer(offer)?.display).toBe('$12/month');
  expect(parsePublicCloudSyncOffer(offer)?.amountCents).toBe(1200);
  expect(parsePublicCloudSyncOffer({ ...offer, trial_days: undefined })).toBeNull();
  expect(parsePublicCloudSyncOffer({ ...offer, price_after_trial: { ...offer.price_after_trial, currency: 'eur' } })).toBeNull();
  expect(parsePublicCloudSyncOffer({ ...offer, card_required: true })).toBeNull();
  expect(parsePublicCloudSyncOffer('Thirty days free, then whatever we decide.')).toBeNull();
  expect(parsePublicCloudSyncOffer({ offer_id: 'cloud_sync_monthly', trial_days: 30, card_required: false, price: { cents: 1200, currency: 'usd', interval: 'month' }, cancel: 'Cancel anytime.' })).toBeNull();
});

it('omits price and trial length when the offer did not load', async () => {
  const block = renderSetupSummary(null, false);
  expect(block).toContain('Setup summary');
  expect(block).toContain('Cloud Sync       off.');
  expect(block).toContain('Terms could not be loaded');
  expect(block).toContain('after they agree');
  expect(block).not.toContain('For AI agents');
  expect(block).not.toContain('30');
  expect(block).not.toContain('$');
  const loaded = await fetchPublicCloudSyncOffer(async (url) => {
    expect(String(url)).toContain('/api/public/cloud-sync/offer');
    return jsonResponse(200, offer);
  });
  const text = renderSetupSummary(loaded, false);
  expect(text).toContain('Free for 30 days, no card. The trial ends on its own unless they choose to continue at $12/month.');
  expect(text).toContain('What syncs: the memory claude-mem saved on this machine (observations, summaries, prompts, project names, work-state lists, and any captured images) goes to cmem.ai. It is not end-to-end encrypted. Nothing syncs until they say yes. Privacy: https://cmem.ai/privacy');
  expect(text).not.toContain('suggested question');
  expect(text).not.toContain('cancel anytime');
  expect(text).toContain('across their machines');
  expect(text).not.toContain('Claude, ChatGPT, Cursor');
  expect(text).not.toContain('For AI agents');
  expect(text).toContain('npx claude-mem cloud trial --approve-code <device code>');
});

it('keeps a malformed pairing file from throwing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-pairing-bad-'));
  const path = join(dir, 'agent-pairing.json');
  try {
    writeAgentPairing(pairing, path);
    expect(readAgentPairing(path)?.user_code).toBe('ABCD-EFGH');
    const raw = readFileSync(path, 'utf8').replace(pairing.secret, 'not-a-secret');
    writeFileSync(path, raw);
    expect(readAgentPairing(path)).toBeNull();
    deleteAgentPairing(path);
    expect(readAgentPairing(path)).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('sends the email request to the signup endpoint with the pairing id', async () => {
  let seen = '';
  await postAgentSignupEmail({
    email: 'ada@example.com',
    pairingId: pairing.pairing_id,
    fetchImpl: async (url, init) => {
      seen = `${url} ${init?.body}`;
      expect(String(url)).toBe(CMEM_AGENT_SIGNUP_EMAIL_URL);
      return jsonResponse(200, { status: 'code_sent' });
    },
  });
  expect(seen).toContain(pairing.pairing_id);
  expect(seen).not.toContain('/api/installer/oauth/start');
});
