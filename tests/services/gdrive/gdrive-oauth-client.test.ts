import { describe, it, expect } from 'bun:test';
import {
  buildGoogleAuthUrl,
  decryptDriveToken,
  encryptDriveToken,
  GDriveAuthError,
  generatePkcePair,
  signServerOAuthState,
  startLoopbackOAuthCallbackServer,
  verifyServerOAuthState,
} from '../../../src/services/gdrive/oauth.js';
import { GoogleDriveClient } from '../../../src/services/gdrive/client.js';
import { GDRIVE_OAUTH_SCOPES, resolveGDriveOAuthClientConfig } from '../../../src/shared/gdrive.js';

describe('Google Drive OAuth & REST client', () => {
  it('builds OAuth URL with PKCE, drive.file scope, and account chooser', () => {
    const pkce = generatePkcePair();
    const url = new URL(buildGoogleAuthUrl({
      clientId: 'test-client-id.apps.googleusercontent.com',
      redirectUri: 'http://127.0.0.1:43210/callback',
      state: 'state-123',
      codeChallenge: pkce.codeChallenge,
    }));

    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('client_id')).toBe('test-client-id.apps.googleusercontent.com');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:43210/callback');
    expect(url.searchParams.get('code_challenge')).toBe(pkce.codeChallenge);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('prompt')).toBe('consent select_account');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('scope')).toBe(GDRIVE_OAUTH_SCOPES.join(' '));
  });

  it('loopback OAuth server accepts matching state and rejects mismatched state', async () => {
    const server1 = await startLoopbackOAuthCallbackServer({ expectedState: 'good-state', timeoutMs: 5000 });
    const wait1 = server1.waitForCode();
    const res1 = await fetch(`${server1.redirectUri}?code=auth-code-1&state=good-state`);
    expect(res1.status).toBe(200);
    expect(await wait1).toEqual({ code: 'auth-code-1', state: 'good-state' });

    const server2 = await startLoopbackOAuthCallbackServer({ expectedState: 'good-state', timeoutMs: 5000 });
    const wait2 = server2.waitForCode();
    const res2 = await fetch(`${server2.redirectUri}?code=auth-code-2&state=evil-state`);
    expect(res2.status).toBe(400);
    await expect(wait2).rejects.toThrow(/state mismatch/i);
  });

  it('encrypts/decrypts refresh tokens and verifies signed server OAuth state', () => {
    const secret = 'server-test-secret-0123456789';
    const encrypted = encryptDriveToken('1//refresh-token-abc', secret);
    expect(encrypted).not.toContain('refresh-token-abc');
    expect(decryptDriveToken(encrypted, secret)).toBe('1//refresh-token-abc');
    expect(() => decryptDriveToken(`${encrypted}tamper`, secret)).toThrow();

    const now = 1_700_000_000_000;
    const state = signServerOAuthState({
      userId: 'user-abc',
      teamId: 'team-abc',
      nonce: 'nonce-1',
      exp: now + 60_000,
    }, secret);
    expect(verifyServerOAuthState(state, secret, now)).toMatchObject({
      userId: 'user-abc',
      teamId: 'team-abc',
    });
    expect(verifyServerOAuthState(state, secret, now + 120_000)).toBeNull();
    expect(verifyServerOAuthState(`${state}x`, secret, now)).toBeNull();
  });

  it('retries once after 401 token refresh and throws GDriveAuthError on invalid_grant', async () => {
    let tokenCalls = 0;
    let folderCalls = 0;
    const client = new GoogleDriveClient({
      clientId: 'cid',
      refreshToken: 'rt-1',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.startsWith('https://oauth2.googleapis.com/token')) {
          tokenCalls++;
          return new Response(JSON.stringify({
            access_token: `at-${tokenCalls}`,
            expires_in: 3600,
          }), { status: 200 });
        }
        folderCalls++;
        if (folderCalls === 1) {
          return new Response('expired', { status: 401 });
        }
        return new Response(JSON.stringify({ files: [{ id: 'folder-1', name: 'claude-mem' }] }), { status: 200 });
      },
    });

    const folderId = await client.ensureFolder('claude-mem');
    expect(folderId).toBe('folder-1');
    expect(tokenCalls).toBe(2);
    expect(folderCalls).toBe(2);

    const revokedClient = new GoogleDriveClient({
      clientId: 'cid',
      refreshToken: 'rt-revoked',
      fetchImpl: async () => new Response(JSON.stringify({
        error: 'invalid_grant',
        error_description: 'Token has been expired or revoked.',
      }), { status: 400 }),
    });

    await expect(revokedClient.ensureFolder('claude-mem')).rejects.toBeInstanceOf(GDriveAuthError);
  });

  it('supports resumable upload for payloads > 4 MiB and multipart upload for small files', async () => {
    const requests: Array<{ url: string; method: string }> = [];
    const client = new GoogleDriveClient({
      clientId: 'cid',
      refreshToken: 'rt-1',
      fetchImpl: async (input, init) => {
        const url = String(input);
        requests.push({ url, method: init?.method ?? 'GET' });
        if (url.startsWith('https://oauth2.googleapis.com/token')) {
          return new Response(JSON.stringify({ access_token: 'at-1', expires_in: 3600 }), { status: 200 });
        }
        if (url.includes('uploadType=resumable')) {
          return new Response('', {
            status: 200,
            headers: { Location: 'https://www.googleapis.com/upload/drive/v3/session/xyz' },
          });
        }
        if (url.includes('/upload/drive/v3/session/xyz')) {
          return new Response(JSON.stringify({ id: 'large-1', name: 'big.db.gz', size: '5242880' }), { status: 200 });
        }
        return new Response(JSON.stringify({ id: 'small-1', name: 'small.json', size: '12' }), { status: 200 });
      },
    });

    const small = await client.uploadFile({
      name: 'small.json',
      parentId: 'root',
      mimeType: 'application/json',
      body: '{"ok":true}',
    });
    expect(small.id).toBe('small-1');
    expect(requests.some(r => r.url.includes('uploadType=multipart'))).toBe(true);

    const largeBuf = Buffer.alloc(5 * 1024 * 1024, 0x41);
    const large = await client.uploadFile({
      name: 'big.db.gz',
      parentId: 'root',
      mimeType: 'application/gzip',
      body: largeBuf,
    });
    expect(large.id).toBe('large-1');
    expect(requests.some(r => r.url.includes('uploadType=resumable'))).toBe(true);
    expect(requests.some(r => r.url.includes('/session/xyz') && r.method === 'PUT')).toBe(true);
  });

  it('prefers user OAuth client override over app env credentials', () => {
    const fromApp = resolveGDriveOAuthClientConfig(undefined, {
      CLAUDE_MEM_GDRIVE_APP_CLIENT_ID: 'app-id',
      CLAUDE_MEM_GDRIVE_APP_CLIENT_SECRET: 'app-secret',
    });
    expect(fromApp).toEqual({ clientId: 'app-id', clientSecret: 'app-secret', source: 'app' });

    const fromUser = resolveGDriveOAuthClientConfig({
      CLAUDE_MEM_GDRIVE_CLIENT_ID: 'user-id',
      CLAUDE_MEM_GDRIVE_CLIENT_SECRET: 'user-secret',
    }, {
      CLAUDE_MEM_GDRIVE_APP_CLIENT_ID: 'app-id',
      CLAUDE_MEM_GDRIVE_APP_CLIENT_SECRET: 'app-secret',
    });
    expect(fromUser).toEqual({ clientId: 'user-id', clientSecret: 'user-secret', source: 'user' });
  });
});
