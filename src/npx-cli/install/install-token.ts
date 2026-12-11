/**
 * `npx claude-mem install --token <token>`: the web-first sign-in.
 *
 * A signed-in user on cmem.ai/connect copies a one-time install command. The
 * installer trades its token once, at POST /api/installer/token/exchange, for
 * the pairing the browser sign-in plus the typed device code would have made:
 * already bound to that account and already approved. The rest of the
 * installer then polls that pairing exactly as it polls a browser one.
 *
 * The token is a credential. It travels only in that POST body: never in a
 * URL, a log line, telemetry or settings. It lasts 15 minutes and works once,
 * which is why its appearance in shell history is acceptable.
 *
 * Without --token nothing here runs.
 */

import { relayedLine } from '../../shared/relayed-text.js';
import { CMEM_INSTALLER_OAUTH_START_URL } from '../cmem-pro-costs.js';

/** `cmi_` and 43 base64url characters (256 random bits), as cmem.ai mints them. */
const INSTALL_TOKEN = /^cmi_[A-Za-z0-9_-]{43}$/;

export function parseInstallToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return INSTALL_TOKEN.test(trimmed) ? trimmed : undefined;
}

/** Same origin as the sign-in start, so CLAUDE_MEM_PRO_ORIGIN-style overrides apply to both. */
export const INSTALL_TOKEN_EXCHANGE_URL = new URL('/api/installer/token/exchange', CMEM_INSTALLER_OAUTH_START_URL).toString();

/** Adds a Cloud Sync offer to the token pairing (the exchange runs before the setup page picks one). */
export const INSTALL_TOKEN_OFFER_URL = new URL('/api/installer/token/offer', CMEM_INSTALLER_OAUTH_START_URL).toString();

/**
 * Approves the token pairing once the person running the command said yes to the account the exchange named. The
 * exchange approves, links and delivers nothing, so a command someone else minted connects nothing until this.
 */
export const INSTALL_TOKEN_CONFIRM_URL = new URL('/api/installer/token/confirm', CMEM_INSTALLER_OAUTH_START_URL).toString();

/** Who the installer is about to connect as. */
export interface InstallerAccount {
  email: string;
  team: { id: string; name: string } | null;
}

export function parseInstallerAccount(value: unknown): InstallerAccount | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as { email?: unknown; team?: unknown };
  const email = typeof v.email === 'string' ? relayedLine(v.email) : '';
  if (!email || !email.includes('@')) return null;
  let team: InstallerAccount['team'] = null;
  if (v.team && typeof v.team === 'object') {
    const t = v.team as { id?: unknown; name?: unknown };
    const name = typeof t.name === 'string' ? relayedLine(t.name) : '';
    if (typeof t.id === 'string' && name) team = { id: t.id, name };
  }
  return { email, team };
}

/** One line naming the account, and its TeamBrain team when there is one. */
export function describeInstallerAccount(account: InstallerAccount): string {
  return account.team ? `${account.email} (TeamBrain team: ${account.team.name})` : account.email;
}

/** How the account was signed in: the one-time install command, or the browser sign-in. */
export const ACCOUNT_SIGN_IN_PATHS = ['token', 'browser'] as const;
export type AccountSignInPath = (typeof ACCOUNT_SIGN_IN_PATHS)[number];

/**
 * After any failed install-command step. True either way: the rest of the install asks for a sign-in only when the
 * memory provider it picks needs a claude-mem account (CMEM Pro or one that needs a key from cmem.ai).
 */
export const INSTALL_TOKEN_NOT_USED = "The install command could not be used; you'll be asked to sign in only if your memory provider needs an account.";

/**
 * How a sign-in wait ends, in the words of its path: the install command never used a browser or OAuth, so its
 * lines name cmem.ai instead.
 */
export const SIGN_IN_FINISH_MESSAGES: Record<AccountSignInPath, { connected: string; timedOut: string }> = {
  token: { connected: 'Account connected.', timedOut: 'Timed out waiting for cmem.ai' },
  browser: { connected: 'OAuth login complete.', timedOut: 'Browser authorization timed out' },
};

/** The sign-in path a pairing came from: a preApproved pairing is the install command's. */
export function signInPathOf(pairing: { preApproved?: true }): AccountSignInPath {
  return pairing.preApproved ? 'token' : 'browser';
}

/** What a person who signed in with the wrong account does next, in the words of the path they used. */
export const SWITCH_ACCOUNT_HELP: Record<AccountSignInPath, string> = {
  token: 'Nothing was connected. To use a different account, sign out at https://cmem.ai, sign in with the right one, '
    + 'and copy a new install command from https://cmem.ai/connect.',
  // The browser sign-in already linked this computer's install to that account on cmem.ai (that cannot be undone
  // from here), so this says so instead of claiming nothing was connected.
  browser: 'Nothing was saved on this computer, but the browser sign-in already linked it to that account on cmem.ai. '
    + 'To use a different account, sign out at https://cmem.ai, then run this command again and sign in with the right one. '
    + 'If cmem.ai then says this computer is linked to another account, email support@cmem.ai to unlink it.',
};

/** Shortest piece of the token treated as the token when a cut leaves only part of it. */
const TOKEN_PIECE_MIN_CHARS = 8;

/**
 * The server's words as one bounded plain line (relayedLine), with the token taken out. The token is removed from
 * the raw text first, so the length cap cannot cut it into a piece that no longer matches, and again after cleaning
 * (dropped control or format characters can join a split token back up). A piece of the token (8 or more characters
 * from its start) left at the end of the line, where the cap cuts, is removed too.
 */
export function relayedWithoutToken(text: string, token: string): string {
  let line = relayedLine(text.split(token).join('')).split(token).join('').replace(/ {2,}/g, ' ').trim();
  const ellipsis = line.endsWith('…') ? '…' : '';
  const body = ellipsis ? line.slice(0, -1) : line;
  for (let n = Math.min(token.length - 1, body.length); n >= TOKEN_PIECE_MIN_CHARS; n--) {
    if (body.endsWith(token.slice(0, n))) {
      line = `${body.slice(0, -n).trimEnd()}${ellipsis}`;
      break;
    }
  }
  return line;
}

/**
 * A body that is not JSON reads as null, but a timeout while the body streams is a timeout: the abort is rethrown so
 * the caller's catch reports it as one.
 */
function rethrowAbort(error: unknown): null {
  if (error instanceof Error && error.name === 'AbortError') throw error;
  return null;
}

export type InstallTokenExchange =
  | { ok: true; body: Record<string, unknown>; account: InstallerAccount }
  | { ok: false; message: string };

/**
 * POST the token. Never throws. Messages are the server's own words when it
 * sent them (bounded to one plain line), else a fixed sentence; neither can
 * contain the token, which is never echoed.
 */
export async function exchangeInstallToken(input: {
  token: string;
  deviceName: string;
  /**
   * The same install facts the sign-in start sends (install_state, usage_summary, setup_flow_id, and a Cloud Sync
   * offer with its contract when one is known), so a token pairing is stored and reported like a browser one.
   */
  fields?: Record<string, unknown>;
  headers?: Record<string, string>;
  timeoutMs?: number;
  url?: string;
}): Promise<InstallTokenExchange> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 15_000);
  try {
    const response = await fetch(input.url ?? INSTALL_TOKEN_EXCHANGE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...input.headers },
      body: JSON.stringify({ ...input.fields, token: input.token, device_name: input.deviceName }),
      signal: controller.signal,
    });
    const body: unknown = await response.json().catch(rethrowAbort);
    const said = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined;
    const serverMessage = typeof said === 'string' ? relayedWithoutToken(said, input.token) : '';
    if (!response.ok) {
      if (response.status === 404) {
        return { ok: false, message: 'cmem.ai does not accept install commands right now.' };
      }
      const refused = response.status === 401 || response.status === 409 || response.status === 410;
      return {
        ok: false,
        message: serverMessage || (refused
          ? 'cmem.ai did not accept this install command. Copy a fresh one from https://cmem.ai/connect.'
          : `cmem.ai answered HTTP ${response.status}.`),
      };
    }
    const account = body && typeof body === 'object' ? parseInstallerAccount((body as { account?: unknown }).account) : null;
    if (!account) return { ok: false, message: 'cmem.ai sent an answer this installer does not understand. Update claude-mem and retry.' };
    return { ok: true, body: body as Record<string, unknown>, account };
  } catch (error: unknown) {
    const timedOut = error instanceof Error && error.name === 'AbortError';
    return {
      ok: false,
      message: timedOut ? 'cmem.ai did not answer in time.' : 'Could not reach cmem.ai.',
    };
  } finally {
    clearTimeout(timer);
  }
}

/** The choices the account check offers, in the order it shows them. */
export const ACCOUNT_DECISIONS = ['connect', 'switch', 'cancel'] as const;
export type AccountDecision = (typeof ACCOUNT_DECISIONS)[number];

/** The words for each choice the account check offers. */
export const ACCOUNT_DECISION_LABELS: Record<AccountDecision, string> = {
  connect: 'Yes, connect this account',
  switch: 'No, sign in with a different account in the browser',
  cancel: 'No, stop the install',
};

export type InstallTokenOffer =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; message: string };

/**
 * POST the pairing id and secret with the Cloud Sync offer the setup page picked, so the token pairing can take that
 * checkout instead of a second browser sign-in. Never throws. The secret travels only in this POST body; the answer
 * (its checkout URL) is checked by the caller exactly as a sign-in start's is.
 */
export async function addInstallTokenOffer(input: {
  pairingId: string;
  secret: string;
  offer: string;
  contract: number;
  setupFlowId?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  url?: string;
}): Promise<InstallTokenOffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 15_000);
  try {
    const response = await fetch(input.url ?? INSTALL_TOKEN_OFFER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...input.headers },
      body: JSON.stringify({
        pairing_id: input.pairingId,
        secret: input.secret,
        cloud_sync_offer: input.offer,
        cloud_sync_contract: input.contract,
        ...(input.setupFlowId ? { setup_flow_id: input.setupFlowId } : {}),
      }),
      signal: controller.signal,
    });
    const body: unknown = await response.json().catch(rethrowAbort);
    if (!response.ok || !body || typeof body !== 'object') {
      return { ok: false, message: response.status === 404 ? 'cmem.ai does not take a Cloud Sync choice for install commands yet.' : `cmem.ai answered HTTP ${response.status}.` };
    }
    return { ok: true, body: body as Record<string, unknown> };
  } catch (error: unknown) {
    return { ok: false, message: error instanceof Error && error.name === 'AbortError' ? 'cmem.ai did not answer in time.' : 'Could not reach cmem.ai.' };
  } finally {
    clearTimeout(timer);
  }
}

/** Why a confirm did not go through, in the words the installer prints (one definition per outcome). */
export const INSTALL_TOKEN_CONFIRM_FAILURES = ['wrong_account', 'account_mismatch', 'not_available', 'account_closed', 'unavailable', 'network', 'timeout'] as const;
export type InstallTokenConfirmFailure = (typeof INSTALL_TOKEN_CONFIRM_FAILURES)[number];
export const INSTALL_TOKEN_CONFIRM_MESSAGES: Record<InstallTokenConfirmFailure, string> = {
  wrong_account: 'This computer is already linked to a different claude-mem account, so nothing was connected.',
  account_mismatch: 'cmem.ai says --account is not the account this install command belongs to, so nothing was connected.',
  not_available: 'This install command can no longer be confirmed.',
  account_closed: 'This account is closed or being deleted, so nothing was connected.',
  unavailable: 'cmem.ai could not confirm the account right now.',
  network: 'Could not reach cmem.ai to confirm the account.',
  timeout: 'cmem.ai did not answer in time to confirm the account.',
};

/** `body`: cmem.ai's answer, which carries the browser links (authorization_url, checkout_url) the exchange withholds. */
export type InstallTokenConfirm =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; message: string };

/** How the account was confirmed: the person answered the question, or `--account` named it (cmem.ai records which). */
export const INSTALL_TOKEN_CONFIRMED_BY = ['interactive', 'flag'] as const;
export type InstallTokenConfirmedBy = (typeof INSTALL_TOKEN_CONFIRMED_BY)[number];

/** Whether `--account` names the account the exchange reported (trimmed, any case). */
export function installAccountMatches(named: string | undefined, account: InstallerAccount): boolean {
  return Boolean(named?.trim()) && named!.trim().toLowerCase() === account.email.trim().toLowerCase();
}

/**
 * How the account is confirmed: a matching `--account` confirms as 'flag' (no question); a terminal asks ('ask', then
 * 'interactive'); a run that cannot ask refuses, because the `--account` is missing or names another account.
 */
export function installTokenConfirmStep(named: string | undefined, account: InstallerAccount, interactive: boolean):
  Extract<InstallTokenConfirmedBy, 'flag'> | 'ask' | NonInteractiveAccountRefusal {
  if (installAccountMatches(named, account)) return 'flag';
  if (interactive) return 'ask';
  return named?.trim() ? 'mismatch' : 'missing';
}

/** Why a run that cannot ask did not connect (one definition per case). */
export const NON_INTERACTIVE_ACCOUNT_REFUSALS = ['missing', 'mismatch'] as const;
export type NonInteractiveAccountRefusal = (typeof NON_INTERACTIVE_ACCOUNT_REFUSALS)[number];
export const NON_INTERACTIVE_ACCOUNT_HELP: Record<NonInteractiveAccountRefusal, (shown: string, email: string) => string> = {
  missing: (shown, email) => `This install command is for ${shown}. Nothing was connected: a run that cannot ask needs `
    + `--account to say whose command it is. If it is yours, copy a new command from https://cmem.ai/connect (it includes `
    + `--account ${email}), or run this command in a terminal to answer the question.`,
  mismatch: (shown, email) => `This install command is for ${shown}, not the --account given. Nothing was connected. `
    + `If ${email} is your account, copy a new command from https://cmem.ai/connect and run it with --account ${email}, `
    + 'or run it in a terminal to answer the question.',
};

/**
 * Before a second (browser) sign-in in a run whose install command already linked this computer to `shown`: the
 * browser must sign in with that same account.
 */
export function installTokenLinkedHelp(shown: string): string {
  return `This computer is already linked to ${shown} by your install command. Sign in with that same account in the browser; another account will be refused.`;
}

/**
 * POST the pairing id and secret (and the same install credential headers as the exchange) after the yes. Never
 * throws. Only this approves the pairing on cmem.ai; nothing is delivered to the poll before it.
 */
export async function confirmInstallToken(input: {
  pairingId: string;
  secret: string;
  confirmedBy: InstallTokenConfirmedBy;
  /** The install facts (install_state, usage_summary): cmem.ai records them only at the confirm. */
  fields?: Record<string, unknown>;
  /** With 'flag': the `--account` given, which cmem.ai checks against the pairing's account. */
  account?: string;
  setupFlowId?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  url?: string;
}): Promise<InstallTokenConfirm> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 15_000);
  const failed = (failure: InstallTokenConfirmFailure): InstallTokenConfirm => ({ ok: false, message: INSTALL_TOKEN_CONFIRM_MESSAGES[failure] });
  try {
    const response = await fetch(input.url ?? INSTALL_TOKEN_CONFIRM_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...input.headers },
      body: JSON.stringify({
        ...input.fields,
        pairing_id: input.pairingId,
        secret: input.secret,
        confirmed_by: input.confirmedBy,
        ...(input.confirmedBy === 'flag' && input.account ? { account: input.account } : {}),
        ...(input.setupFlowId ? { setup_flow_id: input.setupFlowId } : {}),
      }),
      signal: controller.signal,
    });
    const body: unknown = await response.json().catch(rethrowAbort);
    const fields = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    if (response.ok && fields.status === 'approved') return { ok: true, body: fields };
    if (response.status === 409 && fields.reason === 'wrong_account') return failed('wrong_account');
    if (response.status === 409 && fields.reason === 'account_mismatch') return failed('account_mismatch');
    if (response.status === 409) return failed('not_available');
    if (response.status === 410) return failed('account_closed');
    return failed('unavailable');
  } catch (error: unknown) {
    return failed(error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }
}
