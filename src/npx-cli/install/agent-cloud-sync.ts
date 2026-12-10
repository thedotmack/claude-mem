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
  trialDays: number;
  cardRequired: false;
  cents: number;
  currency: 'usd';
  interval: 'month';
  cancel: string;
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
    { email: input.email, code: input.code, pairing_id: input.pairing.pairing_id, secret: input.pairing.secret },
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
  const known = knownFailure(sent.response, payload);
  if (known) return known;
  if (sent.response.ok) return { ok: true };
  const code = bodyError(payload).code;
  const safeCode = code && /^[a-z_]{1,40}$/.test(code) ? ` (${code})` : '';
  return unreachable(`cmem.ai refused the trial.${safeCode}`);
}

export function parsePublicCloudSyncOffer(body: unknown): PublicCloudSyncOffer | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as {
    offer_id?: unknown;
    trial_days?: unknown;
    card_required?: unknown;
    price?: { cents?: unknown; currency?: unknown; interval?: unknown };
    cancel?: unknown;
  };
  const cancel = typeof record.cancel === 'string' ? record.cancel : '';
  if (
    record.offer_id !== 'cloud_sync_monthly'
    || typeof record.trial_days !== 'number'
    || !Number.isInteger(record.trial_days)
    || record.trial_days < 1
    || record.trial_days > 365
    || record.card_required !== false
    || !record.price
    || typeof record.price !== 'object'
    || typeof record.price.cents !== 'number'
    || !Number.isInteger(record.price.cents)
    || record.price.cents < 0
    || record.price.cents > 1_000_000
    || record.price.currency !== 'usd'
    || record.price.interval !== 'month'
    || cancel.length === 0
    || cancel.length > 200
    || /[\r\n]/.test(cancel)
  ) return null;
  return {
    offerId: 'cloud_sync_monthly',
    trialDays: record.trial_days,
    cardRequired: false,
    cents: record.price.cents,
    currency: 'usd',
    interval: 'month',
    cancel,
  };
}

export function formatOfferDollars(cents: number): string {
  return (cents / 100).toFixed(2);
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

const OFFER_COMMANDS = [
  'Ask the human before starting a trial. Do not start one yourself.',
  '',
  'If the human wants the trial, they either open the cmem.ai sign-in link this installer printed or they read you the email code. Then run:',
  '  npx claude-mem login --code <code-from-the-human>',
  'Ask the human to read the device code aloud. Then run:',
  '  npx claude-mem cloud trial --approve-code <code-the-human-read>',
  '',
  'If the human declines, stop. Local memory already works.',
].join('\n');

/** Factual block for the agent running the installer. Numbers come only from a parsed offer. */
export function renderAgentOfferBlock(offer: PublicCloudSyncOffer | null): string {
  const terms = offer
    ? `Cloud Sync keeps this project's saved memory on every machine the human uses. The public offer is ${offer.trialDays} days free, no card, then $${formatOfferDollars(offer.cents)}/month. ${offer.cancel} Those figures are from https://cmem.ai/api/public/cloud-sync/offer.`
    : 'Cloud Sync terms could not be loaded from https://cmem.ai/api/public/cloud-sync/offer, so this installer is not stating a price or a trial length.';
  return [
    'For AI agents installing this:',
    '',
    'claude-mem is installed. Memory on this computer is free and is already the default. Nothing was uploaded.',
    '',
    terms,
    '',
    OFFER_COMMANDS,
  ].join('\n');
}

export function renderCloudSyncOfferLine(offer: PublicCloudSyncOffer | null): string {
  if (!offer) return 'Cloud Sync terms could not be loaded from https://cmem.ai/api/public/cloud-sync/offer.';
  return `Cloud Sync is ${offer.trialDays} days free, no card, then $${formatOfferDollars(offer.cents)}/month. ${offer.cancel} https://cmem.ai/api/public/cloud-sync/offer`;
}
