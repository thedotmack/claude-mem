/**
 * Terminal signup and the no-card Cloud Sync trial.
 *
 * Pairing start and poll stay in commands/install.ts (startInstallerOAuthPairing,
 * pollInstallerPairingOnce, saveReadyPairing). This module only adds the agent
 * endpoints, the words for their statuses, and the pairing file those commands share.
 */
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonFileAtomic, readJsonFileWithBom } from '../../shared/atomic-json.js';
import { resolveDataDir } from '../../shared/data-dir.js';
import { SETUP_DEVICE_CODE_PATTERN } from '../../shared/setup-funnel.js';
import {
  CMEM_AGENT_CLOUD_SYNC_TRIAL_URL,
  CMEM_AGENT_SIGNUP_EMAIL_URL,
  CMEM_AGENT_SIGNUP_VERIFY_URL,
  CMEM_INSTALLER_OAUTH_START_URL,
  CMEM_PUBLIC_CLOUD_SYNC_OFFER_URL,
} from '../cmem-pro-costs.js';

const REQUEST_TIMEOUT_MS = 10_000;

/** Command results. Callers return these. They do not invent a parallel scale. */
export const AGENT_FLOW_EXIT = {
  ok: 0,
  failed: 1,
  email_suppressed: 2,
  rate_limited: 3,
  email_not_sent: 4,
  code_rejected: 5,
  pairing_unusable: 6,
  approval_required: 7,
} as const;

export type AgentFlowExit = (typeof AGENT_FLOW_EXIT)[keyof typeof AGENT_FLOW_EXIT];

export const AGENT_REQUEST_ERRORS = [
  'invalid_email',
  'rate_limited',
  'email_suppressed',
  'delivery_unknown',
  'send_failed',
  'code_invalid',
  'wrong_account',
  'unknown_pairing',
  'pairing_expired',
] as const;

export type AgentRequestError = (typeof AGENT_REQUEST_ERRORS)[number];

const SUPPRESSED_ORIGINS = ['bounce', 'complaint', 'manual'] as const;
type SuppressedOrigin = (typeof SUPPRESSED_ORIGINS)[number];

/** Words a person can read. A new error status fails the typecheck until it has a sentence. */
export const AGENT_REQUEST_ERROR_WORDS: Record<AgentRequestError, string> = {
  invalid_email: 'That email address is not valid. No message was sent.',
  rate_limited: 'cmem.ai is limiting these requests. No message was sent.',
  email_suppressed: 'cmem.ai will not email this address. It was suppressed after a bounce, a complaint, or a manual block. No message was sent.',
  delivery_unknown: 'cmem.ai could not confirm the email was sent. Do not treat a code as on its way.',
  send_failed: 'cmem.ai could not send the email. No message was sent.',
  code_invalid: 'That code is not valid.',
  wrong_account: 'That code belongs to a different account than this signup.',
  unknown_pairing: 'This installer has no matching signup. Run npx claude-mem login --email again.',
  pairing_expired: 'This signup expired. Run npx claude-mem login --email again.',
};

const ERROR_EXIT: Record<AgentRequestError, AgentFlowExit> = {
  invalid_email: AGENT_FLOW_EXIT.email_not_sent,
  rate_limited: AGENT_FLOW_EXIT.rate_limited,
  email_suppressed: AGENT_FLOW_EXIT.email_suppressed,
  delivery_unknown: AGENT_FLOW_EXIT.email_not_sent,
  send_failed: AGENT_FLOW_EXIT.email_not_sent,
  code_invalid: AGENT_FLOW_EXIT.code_rejected,
  wrong_account: AGENT_FLOW_EXIT.code_rejected,
  unknown_pairing: AGENT_FLOW_EXIT.pairing_unusable,
  pairing_expired: AGENT_FLOW_EXIT.pairing_unusable,
};

const SUPPRESSED_ORIGIN_WORDS: Record<SuppressedOrigin, string> = {
  bounce: 'cmem.ai will not email this address. It was suppressed after a bounce. No message was sent.',
  complaint: 'cmem.ai will not email this address. It was suppressed after a complaint. No message was sent.',
  manual: 'cmem.ai will not email this address. It was suppressed after a manual block. No message was sent.',
};

export interface AgentFlowFailure {
  ok: false;
  exitCode: AgentFlowExit;
  error: AgentRequestError | 'failed';
  message: string;
}

export interface PublicCloudSyncOffer {
  offerId: 'cloud_sync_monthly';
  product: 'cloud_sync';
  trialDays: number;
  cardRequired: false;
  amountCents: number;
  currency: 'usd';
  interval: 'month';
  /** Server-rendered price, `price_after_trial.display`. */
  display: string;
  howToCancel: string;
}

export interface AgentPairingFile {
  pairing_id: string;
  secret: string;
  user_code: string;
  authorization_url: string;
  expires_at?: number;
  email?: string;
  access_token?: string;
}

type FetchLike = typeof fetch;

function trimmed(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function isRequestError(value: string | null): value is AgentRequestError {
  return value !== null && (AGENT_REQUEST_ERRORS as readonly string[]).includes(value);
}

function isSuppressedOrigin(value: string | null): value is SuppressedOrigin {
  return value !== null && (SUPPRESSED_ORIGINS as readonly string[]).includes(value);
}

function errorWords(code: AgentRequestError, origin: string | null, retryAfter: string | null): string {
  let sentence = code === 'email_suppressed' && isSuppressedOrigin(origin)
    ? SUPPRESSED_ORIGIN_WORDS[origin]
    : AGENT_REQUEST_ERROR_WORDS[code];
  if (code === 'rate_limited' && retryAfter && /^[1-9][0-9]{0,4}$/.test(retryAfter)) {
    sentence = `${sentence} Wait ${retryAfter} seconds.`;
  }
  return sentence;
}

function failure(code: AgentRequestError, origin: string | null, retryAfter: string | null): AgentFlowFailure {
  return { ok: false, exitCode: ERROR_EXIT[code], error: code, message: errorWords(code, origin, retryAfter) };
}

function unreachable(message: string): AgentFlowFailure {
  return { ok: false, exitCode: AGENT_FLOW_EXIT.failed, error: 'failed', message };
}

async function postJson(
  url: string,
  body: Record<string, string>,
  fetchImpl: FetchLike,
  timeoutMs: number,
  headers: Record<string, string> = {},
): Promise<{ response: Response } | AgentFlowFailure> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: 'manual',
    });
    if (response.status >= 300 && response.status < 400) {
      return unreachable('cmem.ai redirected this request. Nothing was changed.');
    }
    return { response };
  } catch (error: unknown) {
    const timedOut = error instanceof Error && error.name === 'AbortError';
    return unreachable(timedOut ? 'cmem.ai did not answer in time.' : 'cmem.ai could not be reached.');
  } finally {
    clearTimeout(timer);
  }
}

async function readBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function bodyError(body: unknown): { code: string | null; origin: string | null } {
  if (!body || typeof body !== 'object') return { code: null, origin: null };
  const record = body as { error?: unknown; status?: unknown; origin?: unknown };
  return { code: trimmed(record.error) ?? trimmed(record.status), origin: trimmed(record.origin) };
}

function knownFailure(response: Response, body: unknown): AgentFlowFailure | null {
  const parsed = bodyError(body);
  if (!isRequestError(parsed.code)) return null;
  return failure(parsed.code, parsed.origin, response.headers.get('retry-after'));
}

export async function postAgentSignupEmail(input: {
  email: string;
  pairingId?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<{ ok: true; status: 'code_sent' } | AgentFlowFailure> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const body: Record<string, string> = { email: input.email };
  if (input.pairingId) body.pairing_id = input.pairingId;
  const sent = await postJson(CMEM_AGENT_SIGNUP_EMAIL_URL, body, fetchImpl, input.timeoutMs ?? REQUEST_TIMEOUT_MS);
  if (!('response' in sent)) return sent;
  const payload = await readBody(sent.response);
  const known = knownFailure(sent.response, payload);
  if (known) return known;
  const status = payload && typeof payload === 'object' ? trimmed((payload as { status?: unknown }).status) : null;
  if (sent.response.status === 200 && status === 'code_sent') return { ok: true, status: 'code_sent' };
  return unreachable('cmem.ai did not accept this request.');
}

/** One @, no whitespace, at most the RFC 5321 path length. The server still makes the final call. */
export function acceptableAgentEmail(email: string): boolean {
  const value = email.trim();
  if (value.length < 3 || value.length > 254 || /\s/.test(value)) return false;
  const at = value.indexOf('@');
  return at > 0 && at === value.lastIndexOf('@') && at < value.length - 1;
}

export function agentPairingPath(): string {
  return join(resolveDataDir(), 'agent-pairing.json');
}

function validPairing(value: unknown): AgentPairingFile | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const pairingId = trimmed(record.pairing_id);
  const secret = trimmed(record.secret);
  const userCode = trimmed(record.user_code);
  const authorizationUrl = trimmed(record.authorization_url);
  if (!pairingId || !/^[0-9a-f]{32}$/.test(pairingId)) return null;
  if (!secret || !/^[0-9a-f]{48}$/.test(secret)) return null;
  if (!userCode || !SETUP_DEVICE_CODE_PATTERN.test(userCode)) return null;
  if (!authorizationUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(authorizationUrl);
  } catch {
    return null;
  }
  const expectedOrigin = new URL(CMEM_INSTALLER_OAUTH_START_URL).origin;
  if (parsed.origin !== expectedOrigin || parsed.pathname !== '/login' || parsed.username || parsed.password) return null;
  const file: AgentPairingFile = {
    pairing_id: pairingId,
    secret,
    user_code: userCode,
    authorization_url: parsed.toString(),
  };
  if (typeof record.expires_at === 'number' && Number.isFinite(record.expires_at)) file.expires_at = record.expires_at;
  const email = trimmed(record.email);
  if (email && email.length <= 254 && !/\s/.test(email)) file.email = email;
  const accessToken = trimmed(record.access_token);
  if (accessToken && !/\s/.test(accessToken)) file.access_token = accessToken;
  return file;
}

export function readAgentPairing(path: string = agentPairingPath()): AgentPairingFile | null {
  try {
    return validPairing(readJsonFileWithBom<unknown>(path));
  } catch {
    return null;
  }
}

export function writeAgentPairing(file: AgentPairingFile, path: string = agentPairingPath()): void {
  const stored = validPairing(file);
  if (!stored) throw new Error('Refusing to store a pairing that failed its checks.');
  writeJsonFileAtomic(path, stored, { mode: 0o600 });
}

export function deleteAgentPairing(path: string = agentPairingPath()): void {
  try {
    unlinkSync(path);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function postAgentSignupVerify(input: {
  email: string;
  code: string;
  pairing: AgentPairingFile;
  pairingPath?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<{ ok: true; userId: string } | AgentFlowFailure> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const sent = await postJson(
    CMEM_AGENT_SIGNUP_VERIFY_URL,
    signupVerifyBody({ email: input.email, code: input.code, pairingId: input.pairing.pairing_id, secret: input.pairing.secret }),
    fetchImpl,
    input.timeoutMs ?? REQUEST_TIMEOUT_MS,
  );
  if (!('response' in sent)) return sent;
  const payload = await readBody(sent.response);
  const known = knownFailure(sent.response, payload);
  if (known) return known;
  if (!sent.response.ok || !payload || typeof payload !== 'object') {
    return unreachable('cmem.ai did not accept this code.');
  }
  const record = payload as { status?: unknown; user_id?: unknown; token_type?: unknown; access_token?: unknown };
  const userId = trimmed(record.user_id);
  const accessToken = trimmed(record.access_token);
  if (record.status !== 'authenticated' || record.token_type !== 'Bearer' || !userId || !accessToken || /\s/.test(accessToken)) {
    return unreachable('cmem.ai did not accept this code.');
  }
  writeAgentPairing({ ...input.pairing, email: input.email, access_token: accessToken }, input.pairingPath);
  return { ok: true, userId };
}

/** The verify POST body. Exactly these four keys, in this order. */
export function signupVerifyBody(input: { email: string; code: string; pairingId: string; secret: string }): {
  email: string;
  code: string;
  pairing_id: string;
  secret: string;
} {
  return { email: input.email, code: input.code, pairing_id: input.pairingId, secret: input.secret };
}

/** The trial POST body. Exactly these three keys, in this order. */
export function cloudSyncTrialBody(pairing: { pairing_id: string; secret: string; user_code: string }): {
  pairing_id: string;
  secret: string;
  user_code: string;
} {
  return { pairing_id: pairing.pairing_id, secret: pairing.secret, user_code: pairing.user_code };
}

export async function postCloudSyncTrial(input: {
  accessToken: string;
  pairing: { pairing_id: string; secret: string; user_code: string };
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<{ ok: true } | AgentFlowFailure> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const sent = await postJson(
    CMEM_AGENT_CLOUD_SYNC_TRIAL_URL,
    cloudSyncTrialBody(input.pairing),
    fetchImpl,
    input.timeoutMs ?? REQUEST_TIMEOUT_MS,
    { Authorization: `Bearer ${input.accessToken}` },
  );
  if (!('response' in sent)) return sent;
  const payload = await readBody(sent.response);
  const code = bodyError(payload).code;
  // A card is never part of this trial. Stop. Do not poll and do not open a checkout.
  if (sent.response.status === 409 && code === 'card_not_allowed') {
    return unreachable('cmem.ai will not start this trial with a card. The trial was not started.');
  }
  const device = payload && typeof payload === 'object' ? trimmed((payload as { device?: unknown }).device) : null;
  const status = payload && typeof payload === 'object' ? trimmed((payload as { status?: unknown }).status) : null;
  // 200 trial_started and 409 device approved both mean the poll can collect the setup token.
  if ((sent.response.status === 200 && status === 'trial_started') || (sent.response.status === 409 && device === 'approved')) {
    return { ok: true };
  }
  const known = knownFailure(sent.response, payload);
  if (known) return known;
  const safeCode = code && /^[a-z_]{1,40}$/.test(code) ? ` (${code})` : '';
  return unreachable(`cmem.ai refused the trial.${safeCode}`);
}

function offerLine(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\r\n]+/g, ' ').replace(/ +/g, ' ').trim();
  if (!text || text.length > max) return null;
  return text;
}

/** Extra keys are ignored. The price string is `price_after_trial.display`, not a number this client formats. */
export function parsePublicCloudSyncOffer(body: unknown): PublicCloudSyncOffer | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as {
    offer_id?: unknown;
    product?: unknown;
    trial_days?: unknown;
    card_required?: unknown;
    price_after_trial?: { amount_cents?: unknown; currency?: unknown; interval?: unknown; display?: unknown };
    how_to_cancel?: unknown;
  };
  const price = record.price_after_trial;
  const display = price && typeof price === 'object' ? offerLine(price.display, 40) : null;
  const howToCancel = offerLine(record.how_to_cancel, 2000);
  if (
    record.offer_id !== 'cloud_sync_monthly'
    || record.product !== 'cloud_sync'
    || typeof record.trial_days !== 'number'
    || !Number.isInteger(record.trial_days)
    || record.trial_days < 1
    || record.trial_days > 365
    || record.card_required !== false
    || !price
    || typeof price !== 'object'
    || typeof price.amount_cents !== 'number'
    || !Number.isInteger(price.amount_cents)
    || price.amount_cents < 0
    || price.amount_cents > 1_000_000
    || price.currency !== 'usd'
    || price.interval !== 'month'
    || !display
    || !howToCancel
  ) return null;
  return {
    offerId: 'cloud_sync_monthly',
    product: 'cloud_sync',
    trialDays: record.trial_days,
    cardRequired: false,
    amountCents: price.amount_cents,
    currency: 'usd',
    interval: 'month',
    display,
    howToCancel,
  };
}

export async function fetchPublicCloudSyncOffer(fetchImpl: FetchLike = fetch, timeoutMs = REQUEST_TIMEOUT_MS): Promise<PublicCloudSyncOffer | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(CMEM_PUBLIC_CLOUD_SYNC_OFFER_URL, { signal: controller.signal, redirect: 'manual' });
    if (!response.ok) return null;
    return parsePublicCloudSyncOffer(await response.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export const SETUP_SUMMARY_COMMANDS = [
  'npx claude-mem login --code <email code>',
  'npx claude-mem cloud trial --approve-code <device code>',
] as const;

export const CLOUD_SYNC_PRIVACY_URL = 'https://cmem.ai/privacy';
export const CLOUD_SYNC_PRIVACY_SUMMARY_URL = 'https://cmem.ai/api/public/privacy';

/**
 * What a Cloud Sync upload sends. Text rows are observations, session summaries,
 * and prompts (CloudSync content kinds). Each of those carries a project name.
 * Work-state lists upload when the hub accepts that kind. Captured images are
 * optional WebP copies on the same hub (media/cloud.ts), only while capture is on.
 * The hub stores them without end-to-end encryption.
 */
export const CLOUD_SYNC_DATA_LINE = 'What syncs: the memory claude-mem saved on this machine (observations, summaries, prompts, project names, work-state lists, and any captured images) goes to cmem.ai. It is not end-to-end encrypted. Nothing syncs until they say yes. Privacy: ' + CLOUD_SYNC_PRIVACY_URL;

/**
 * Status table after the memory briefing. Cloud Sync is a setting with one choice.
 * Price text is the server's `display`. A missing offer does not invent a price.
 */
export function renderSetupSummary(offer: PublicCloudSyncOffer | null, cloudSyncOn: boolean): string {
  const lines = [
    'Setup summary',
    '  Memory storage   local, this machine only',
  ];
  if (cloudSyncOn) {
    lines.push('  Cloud Sync       on. Saved memory syncs across their machines.');
    return lines.join('\n');
  }
  const detail = offer
    ? `Free for ${offer.trialDays} days, no card. The trial ends on its own unless they choose to continue at ${offer.display}.`
    : 'Terms could not be loaded, so this installer is not stating a price or a trial length.';
  lines.push(
    '  Cloud Sync       off. One choice for the user: keep memory local, or sync',
    `                   it across their machines. ${detail}`,
    `                   ${CLOUD_SYNC_DATA_LINE}`,
    `                   To turn on after they agree:  ${SETUP_SUMMARY_COMMANDS[0]}, then ${SETUP_SUMMARY_COMMANDS[1]}`,
  );
  return lines.join('\n');
}

function syncPrivacyFields(): { data_synced: string; privacy_url: string; privacy_summary_url: string } {
  return {
    data_synced: CLOUD_SYNC_DATA_LINE,
    privacy_url: CLOUD_SYNC_PRIVACY_URL,
    privacy_summary_url: CLOUD_SYNC_PRIVACY_SUMMARY_URL,
  };
}

export function setupSummaryEvent(offer: PublicCloudSyncOffer | null, cloudSyncOn: boolean): {
  event: 'setup_summary';
  cloud_sync: Record<string, unknown>;
} {
  if (cloudSyncOn) return { event: 'setup_summary', cloud_sync: { status: 'on', ...syncPrivacyFields() } };
  const commands = [...SETUP_SUMMARY_COMMANDS];
  if (!offer) return { event: 'setup_summary', cloud_sync: { status: 'off', terms_loaded: false, commands, ...syncPrivacyFields() } };
  return {
    event: 'setup_summary',
    cloud_sync: {
      status: 'off',
      offer_id: offer.offerId,
      trial_days: offer.trialDays,
      display: offer.display,
      card_required: false,
      ends_automatically: true,
      commands,
      ...syncPrivacyFields(),
    },
  };
}
