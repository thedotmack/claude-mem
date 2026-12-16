import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { GDRIVE_MODES, GDRIVE_OAUTH_SCOPES, type GDriveMode } from '../../shared/gdrive.js';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';

const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;

export class GDriveAuthError extends Error {
  constructor(
    message: string,
    readonly code: 'invalid_grant' | 'unauthorized' | 'revoked' | 'misconfigured',
    readonly status?: number,
  ) {
    super(message);
    this.name = 'GDriveAuthError';
  }
}

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export interface BuildGoogleAuthUrlInput {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge?: string;
  scopes?: readonly string[];
  loginHint?: string;
}

/**
 * Build Google OAuth 2.0 consent URL. Uses `prompt=consent select_account` so
 * each user explicitly picks their own Google account and receives a refresh token.
 */
export function buildGoogleAuthUrl(input: BuildGoogleAuthUrlInput): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', (input.scopes ?? GDRIVE_OAUTH_SCOPES).join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent select_account');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', input.state);
  if (input.codeChallenge) {
    url.searchParams.set('code_challenge', input.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
  }
  if (input.loginHint) {
    url.searchParams.set('login_hint', input.loginHint);
  }
  return url.toString();
}

export interface GoogleTokenResponse {
  accessToken: string;
  refreshToken: string | null;
  expiresInSec: number;
  scope: string;
}

async function postTokenForm(
  params: Record<string, string>,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<GoogleTokenResponse> {
  const response = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Non-JSON error body handled below via HTTP status.
  }
  if (!response.ok) {
    const errorCode = typeof parsed.error === 'string' ? parsed.error : '';
    const desc = typeof parsed.error_description === 'string' ? parsed.error_description : `HTTP ${response.status}`;
    if (errorCode === 'invalid_grant' || errorCode === 'unauthorized_client' || response.status === 401 || response.status === 403) {
      throw new GDriveAuthError(
        `Google OAuth refused credentials (${errorCode || response.status}): ${desc}`,
        errorCode === 'invalid_grant' ? 'invalid_grant' : 'unauthorized',
        response.status,
      );
    }
    throw new Error(`Google OAuth token exchange failed (${response.status}): ${desc}`);
  }
  const accessToken = typeof parsed.access_token === 'string' ? parsed.access_token : '';
  if (!accessToken) {
    throw new Error('Google OAuth token response omitted access_token');
  }
  return {
    accessToken,
    refreshToken: typeof parsed.refresh_token === 'string' && parsed.refresh_token ? parsed.refresh_token : null,
    expiresInSec: typeof parsed.expires_in === 'number' && Number.isFinite(parsed.expires_in) ? parsed.expires_in : 3600,
    scope: typeof parsed.scope === 'string' ? parsed.scope : '',
  };
}

export async function exchangeAuthCodeForTokens(input: {
  clientId: string;
  clientSecret?: string;
  code: string;
  redirectUri: string;
  codeVerifier?: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleTokenResponse> {
  const params: Record<string, string> = {
    grant_type: 'authorization_code',
    client_id: input.clientId,
    code: input.code,
    redirect_uri: input.redirectUri,
  };
  if (input.clientSecret) params.client_secret = input.clientSecret;
  if (input.codeVerifier) params.code_verifier = input.codeVerifier;
  return postTokenForm(params, input.fetchImpl);
}

export async function refreshAccessToken(input: {
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleTokenResponse> {
  const params: Record<string, string> = {
    grant_type: 'refresh_token',
    client_id: input.clientId,
    refresh_token: input.refreshToken,
  };
  if (input.clientSecret) params.client_secret = input.clientSecret;
  return postTokenForm(params, input.fetchImpl);
}

export async function fetchGoogleUserEmail(
  accessToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<string | null> {
  const response = await fetchImpl(GOOGLE_USERINFO_URL, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) return null;
  const data = (await response.json().catch(() => null)) as { email?: unknown } | null;
  return typeof data?.email === 'string' && data.email.trim() ? data.email.trim() : null;
}

export async function revokeGoogleToken(
  token: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<boolean> {
  if (!token.trim()) return true;
  try {
    const response = await fetchImpl(GOOGLE_REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
    });
    return response.ok || response.status === 400;
  } catch {
    return false;
  }
}

export interface LoopbackOAuthServer {
  redirectUri: string;
  waitForCode: () => Promise<{ code: string; state: string }>;
  close: () => Promise<void>;
}

const CALLBACK_SUCCESS_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Claude-Mem Google Drive</title></head>
<body style="font-family:system-ui,sans-serif;max-width:480px;margin:64px auto;padding:0 20px;line-height:1.5;">
<h2>Google Drive connected</h2>
<p>Your personal Google Drive is now linked to Claude-Mem. You can close this window and return to Claude-Mem.</p>
</body></html>`;

const CALLBACK_ERROR_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Claude-Mem Google Drive</title></head>
<body style="font-family:system-ui,sans-serif;max-width:480px;margin:64px auto;padding:0 20px;line-height:1.5;">
<h2>Google Drive connection canceled</h2>
<p>Authorization was not completed. You can close this window and try again from Claude-Mem.</p>
</body></html>`;

/**
 * Ephemeral loopback HTTP server for installed-app OAuth 2.0 + PKCE login.
 * Binds only to 127.0.0.1 on an OS-assigned port and shuts down once one
 * matching callback arrives or the timeout expires.
 */
export async function startLoopbackOAuthCallbackServer(options: {
  expectedState: string;
  timeoutMs?: number;
}): Promise<LoopbackOAuthServer> {
  const timeoutMs = options.timeoutMs ?? 5 * 60_000;
  let resolveWait!: (value: { code: string; state: string }) => void;
  let rejectWait!: (reason: Error) => void;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const waitPromise = new Promise<{ code: string; state: string }>((resolve, reject) => {
    resolveWait = resolve;
    rejectWait = reject;
  });

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (reqUrl.pathname !== '/callback') {
      res.writeHead(404).end('Not found');
      return;
    }
    const err = reqUrl.searchParams.get('error');
    const code = reqUrl.searchParams.get('code') ?? '';
    const state = reqUrl.searchParams.get('state') ?? '';
    if (err) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(CALLBACK_ERROR_HTML);
      if (!settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        rejectWait(new Error(`Google sign-in denied: ${err}`));
      }
      return;
    }
    if (!code || state !== options.expectedState) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(CALLBACK_ERROR_HTML);
      if (!settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        rejectWait(new Error('Google OAuth callback state mismatch or missing authorization code'));
      }
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(CALLBACK_SUCCESS_HTML);
    if (!settled) {
      settled = true;
      if (timer) clearTimeout(timer);
      resolveWait({ code, state });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind loopback OAuth callback server');
  }
  const redirectUri = `http://127.0.0.1:${address.port}/callback`;

  const close = () => new Promise<void>((resolve) => {
    if (timer) clearTimeout(timer);
    timer = null;
    server.close(() => resolve());
  });

  timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      rejectWait(new Error('Google Drive login timed out waiting for browser authorization'));
      void close();
    }
  }, timeoutMs);
  timer.unref?.();

  return {
    redirectUri,
    waitForCode: async () => {
      try {
        return await waitPromise;
      } finally {
        await close();
      }
    },
    close,
  };
}

// ---------------------------------------------------------------------------
// Server-mode helpers: signed OAuth state & AES-256-GCM token encryption
// ---------------------------------------------------------------------------

function deriveKey32(secret: string, purpose: string): Buffer {
  return createHash('sha256').update(`${purpose}:${secret}`, 'utf8').digest();
}

export function encryptDriveToken(plaintext: string, secret: string): string {
  if (!secret) throw new Error('Token encryption secret is required');
  const key = deriveKey32(secret, 'claude-mem-gdrive-token-v1');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

export function decryptDriveToken(payload: string, secret: string): string {
  if (!secret) throw new Error('Token encryption secret is required');
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted Google Drive token format');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = deriveKey32(secret, 'claude-mem-gdrive-token-v1');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const plain = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]);
  return plain.toString('utf8');
}

export interface ServerOAuthStatePayload {
  userId: string;
  teamId: string | null;
  projectId?: string | null;
  nonce: string;
  exp: number;
  codeVerifier?: string;
  mode?: GDriveMode;
}

export function signServerOAuthState(payload: ServerOAuthStatePayload, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', deriveKey32(secret, 'claude-mem-gdrive-state-v1'))
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyServerOAuthState(
  token: string,
  secret: string,
  nowMs = Date.now(),
): ServerOAuthStatePayload | null {
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac('sha256', deriveKey32(secret, 'claude-mem-gdrive-state-v1'))
    .update(encoded)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<ServerOAuthStatePayload>;
    if (
      typeof parsed.userId !== 'string'
      || !parsed.userId
      || typeof parsed.nonce !== 'string'
      || typeof parsed.exp !== 'number'
      || parsed.exp < nowMs
    ) {
      return null;
    }
    const validMode = typeof parsed.mode === 'string' && (GDRIVE_MODES as readonly string[]).includes(parsed.mode)
      ? (parsed.mode as GDriveMode)
      : undefined;
    return {
      userId: parsed.userId,
      teamId: typeof parsed.teamId === 'string' ? parsed.teamId : null,
      ...(typeof parsed.projectId === 'string' ? { projectId: parsed.projectId } : {}),
      nonce: parsed.nonce,
      exp: parsed.exp,
      ...(typeof parsed.codeVerifier === 'string' ? { codeVerifier: parsed.codeVerifier } : {}),
      ...(validMode ? { mode: validMode } : {}),
    };
  } catch {
    return null;
  }
}
