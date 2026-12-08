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

/** What a person who signed in with the wrong account does next, in the words of the path they used. */
export const SWITCH_ACCOUNT_HELP: Record<AccountSignInPath, string> = {
  token: 'Nothing was connected. To use a different account, sign out at https://cmem.ai, sign in with the right one, '
    + 'and copy a new install command from https://cmem.ai/connect.',
  browser: 'Nothing was connected. To use a different account, sign out at https://cmem.ai, '
    + 'then run this command again and sign in with the right one.',
};

export type InstallTokenFailure = 'refused' | 'http_error' | 'network' | 'timeout' | 'bad_body';

export type InstallTokenExchange =
  | { ok: true; body: Record<string, unknown>; account: InstallerAccount }
  | { ok: false; failure: InstallTokenFailure; message: string };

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
    let body: unknown = null;
    try {
      body = await response.json();
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
    }
    const said = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined;
    const serverMessage = typeof said === 'string' ? relayedLine(said).split(input.token).join('') : '';
    if (!response.ok) {
      if (response.status === 404) {
        return { ok: false, failure: 'http_error', message: 'cmem.ai does not accept install commands right now.' };
      }
      const refused = response.status === 401 || response.status === 409 || response.status === 410;
      return {
        ok: false,
        failure: refused ? 'refused' : 'http_error',
        message: serverMessage || (refused
          ? 'cmem.ai did not accept this install command. Copy a fresh one from https://cmem.ai/connect.'
          : `cmem.ai answered HTTP ${response.status}.`),
      };
    }
    const account = body && typeof body === 'object' ? parseInstallerAccount((body as { account?: unknown }).account) : null;
    if (!account) return { ok: false, failure: 'bad_body', message: 'cmem.ai sent an answer this installer does not understand. Update claude-mem and retry.' };
    return { ok: true, body: body as Record<string, unknown>, account };
  } catch (error: unknown) {
    const timedOut = error instanceof Error && error.name === 'AbortError';
    return {
      ok: false,
      failure: timedOut ? 'timeout' : 'network',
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
