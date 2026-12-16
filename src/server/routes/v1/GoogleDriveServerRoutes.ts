// SPDX-License-Identifier: Apache-2.0

import { createHash, randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Application, Request, Response } from 'express';
import { z } from 'zod';
import {
  GDRIVE_MODES,
  GDRIVE_ROOT_FOLDER_NAME,
  resolveGDriveOAuthClientConfig,
  type GDriveMode,
  type GoogleDriveStatusSnapshot,
} from '../../../shared/gdrive.js';
import type { RouteHandler } from '../../../services/server/Server.js';
import { GoogleDriveClient } from '../../../services/gdrive/client.js';
import {
  buildGoogleAuthUrl,
  decryptDriveToken,
  encryptDriveToken,
  exchangeAuthCodeForTokens,
  fetchGoogleUserEmail,
  GDriveAuthError,
  generatePkcePair,
  revokeGoogleToken,
  signServerOAuthState,
  verifyServerOAuthState,
} from '../../../services/gdrive/oauth.js';
import {
  buildContentOperation,
  parseCanonicalOperation,
  type CanonicalWireOp,
} from '../../../services/sync/CanonicalContent.js';
import type { PostgresPool } from '../../../storage/postgres/pool.js';
import {
  applyRemoteMutationInPostgres,
  deleteRemoteObservationInPostgres,
  importServerDriveSnapshot,
  PostgresUserDriveRepository,
  upsertRemoteObservationIntoPostgres,
  type ServerDriveSnapshot,
  type UserDriveConnection,
} from '../../../storage/postgres/gdrive.js';
import { logger } from '../../../utils/logger.js';
import { isValidAdvertisedHost } from '../../middleware/request-auth-helpers.js';
import { requirePostgresServerAuth } from '../../middleware/postgres-auth.js';

const SERVER_BACKUP_PREFIX = 'claude-mem-server-';
const OPS_FILE_PREFIX = 'ops-';
const SERVER_PUSH_SEQ_KEY = '__server_push_seq';

export interface GoogleDriveServerRoutesOptions {
  pool: PostgresPool;
  authMode?: string;
  allowLocalDevBypass?: boolean;
  localDevTeamId?: string | null;
  /** Secret used to encrypt stored per-user refresh tokens and sign OAuth state. */
  encryptionSecret?: string;
  /** Optional OAuth client override (defaults to resolveGDriveOAuthClientConfig). */
  oauthClient?: { clientId: string; clientSecret?: string };
  fetchImpl?: typeof fetch;
}

const connectSchema = z.object({
  mode: z.enum(GDRIVE_MODES).optional(),
  redirectUri: z.string().url().optional(),
}).strict();

const modeSchema = z.object({
  mode: z.enum(GDRIVE_MODES),
}).strict();

const restoreSchema = z.object({
  fileId: z.string().min(1).max(256),
}).strict();

function resolveEncryptionSecret(explicit?: string): string {
  return (
    explicit
    ?? process.env.CLAUDE_MEM_GDRIVE_TOKEN_ENCRYPTION_KEY
    ?? process.env.BETTER_AUTH_SECRET
    ?? process.env.CLAUDE_MEM_SERVER_ENCRYPTION_KEY
    ?? ''
  ).trim();
}

function defaultCallbackUrl(req: Pick<Request, 'protocol' | 'get'>): string | null {
  const configured = (process.env.CLAUDE_MEM_PUBLIC_URL ?? '').trim();
  if (configured) return `${configured.replace(/\/+$/, '')}/api/gdrive/oauth/callback`;
  const hostHeader = req.get('host');
  const host = hostHeader === undefined ? 'localhost' : hostHeader.trim();
  if (!isValidAdvertisedHost(host)) return null;
  return `${req.protocol}://${host}/api/gdrive/oauth/callback`;
}

/**
 * Resolve an isolated per-caller principal ID for Google Drive storage.
 * Uses authenticated `userId` when the key represents a specific user; when
 * using an API key whose actor is a shared system principal (e.g. CLI key
 * `system:server-cli`), isolates by `api-key:<apiKeyId>` so distinct keys never
 * share one Drive connection.
 */
function authenticatedDrivePrincipal(req: Request): string | null {
  const ctx = req.authContext;
  if (!ctx) return null;
  if (ctx.userId) return ctx.userId;
  if (ctx.apiKeyId) return `api-key:${ctx.apiKeyId}`;
  if (ctx.mode === 'local-dev') return 'local-dev';
  return null;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Deterministically map a Postgres UUID/text observation ID to a positive
 * 60-bit decimal string accepted by SQLite / CanonicalContent's canonical ID rules.
 */
function stableDecimalIdFromServerId(serverId: string): string {
  const hex = createHash('sha256').update(serverId, 'utf8').digest('hex').slice(0, 15);
  return (BigInt(`0x${hex}`) + 1n).toString(10);
}

/**
 * Multi-user Google Drive endpoints for server mode.
 *
 * Every user (`abc`, `bcf`, etc.) optionally links their own Google Drive under
 * their authenticated identity (`user_drive_connections.user_id`) and team/project
 * scope. Unconfigured users incur zero background activity or Drive quota use.
 */
export class GoogleDriveServerRoutes implements RouteHandler {
  private readonly repo: PostgresUserDriveRepository;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: GoogleDriveServerRoutesOptions) {
    this.repo = new PostgresUserDriveRepository(options.pool);
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private getOAuthClient() {
    if (this.options.oauthClient?.clientId) {
      return {
        clientId: this.options.oauthClient.clientId,
        clientSecret: this.options.oauthClient.clientSecret ?? '',
      };
    }
    const resolved = resolveGDriveOAuthClientConfig();
    return { clientId: resolved.clientId, clientSecret: resolved.clientSecret };
  }

  private getConfiguredSecret(): string | null {
    const configured = resolveEncryptionSecret(this.options.encryptionSecret);
    return configured || null;
  }

  private requireSecret(res: Response): string | null {
    const secret = this.getConfiguredSecret();
    if (!secret) {
      res.status(503).json({
        error: 'GoogleDriveEncryptionNotConfigured',
        message: 'Server Google Drive token encryption key is not configured.',
      });
      return null;
    }
    return secret;
  }

  private assertConnectionScope(conn: UserDriveConnection, req: Request, res: Response): boolean {
    const reqTeamId = req.authContext?.teamId ?? null;
    const reqProjectId = req.authContext?.projectId ?? null;
    if (conn.teamId && conn.teamId !== reqTeamId) {
      res.status(403).json({ error: 'Forbidden', message: 'Google Drive connection belongs to a different team.' });
      return false;
    }
    if (conn.projectId && conn.projectId !== reqProjectId) {
      res.status(403).json({ error: 'Forbidden', message: 'Google Drive connection belongs to a different project scope.' });
      return false;
    }
    return true;
  }

  private clientForUser(refreshToken: string, userId: string, secret: string): GoogleDriveClient {
    const oauth = this.getOAuthClient();
    return new GoogleDriveClient({
      clientId: oauth.clientId,
      clientSecret: oauth.clientSecret || undefined,
      refreshToken,
      fetchImpl: this.fetchImpl,
      onRefreshTokenRotated: (nextToken) => {
        void this.repo.updateConnection(userId, {
          encryptedRefreshToken: encryptDriveToken(nextToken, secret),
        }).catch(() => undefined);
      },
    });
  }

  setupRoutes(app: Application): void {
    const authRead = requirePostgresServerAuth(this.options.pool, {
      authMode: this.options.authMode,
      allowLocalDevBypass: this.options.allowLocalDevBypass,
      localDevTeamId: this.options.localDevTeamId,
      requiredScopes: ['memories:read'],
    });
    const authWrite = requirePostgresServerAuth(this.options.pool, {
      authMode: this.options.authMode,
      allowLocalDevBypass: this.options.allowLocalDevBypass,
      localDevTeamId: this.options.localDevTeamId,
      requiredScopes: ['memories:write'],
    });

    app.get('/api/gdrive/status', authRead, this.handleStatus);
    app.post('/api/gdrive/connect', authWrite, this.handleConnect);
    app.get('/api/gdrive/oauth/callback', this.handleOAuthCallback);
    app.post('/api/gdrive/disconnect', authWrite, this.handleDisconnect);
    app.post('/api/gdrive/mode', authWrite, this.handleSetMode);
    app.post('/api/gdrive/backup/run', authWrite, this.handleBackupRun);
    app.get('/api/gdrive/backup/list', authRead, this.handleBackupList);
    app.post('/api/gdrive/backup/restore', authWrite, this.handleBackupRestore);
    app.post('/api/gdrive/sync/run', authWrite, this.handleSyncRun);
  }

  private handleStatus = async (req: Request, res: Response): Promise<void> => {
    const userId = authenticatedDrivePrincipal(req);
    if (!userId) {
      res.status(403).json({ error: 'Forbidden', message: 'Authenticated user identity required' });
      return;
    }
    const oauth = this.getOAuthClient();
    const encryptionConfigured = Boolean(this.getConfiguredSecret());
    const conn = await this.repo.getConnection(userId);
    if (!conn) {
      const unconfigured: GoogleDriveStatusSnapshot & { encryptionConfigured: boolean } = {
        configured: false,
        state: 'unconfigured',
        mode: 'off',
        accountEmail: null,
        folderId: null,
        oauthClientConfigured: Boolean(oauth.clientId),
        encryptionConfigured,
        sync: {
          enabled: false,
          deviceId: `server-${userId}`,
          pending: 0,
          lastSyncAt: null,
          lastError: null,
        },
        backup: {
          enabled: false,
          lastBackupAt: null,
          remoteSnapshotCount: null,
          lastError: null,
        },
        lastError: null,
      };
      res.json(unconfigured);
      return;
    }
    if (!this.assertConnectionScope(conn, req, res)) return;
    const active = conn.mode !== 'off';
    const syncEnabled = active && (conn.mode === 'sync' || conn.mode === 'both');
    const backupEnabled = active && (conn.mode === 'backup' || conn.mode === 'both');
    const snapshot: GoogleDriveStatusSnapshot & { encryptionConfigured: boolean } = {
      configured: active,
      state: conn.state,
      mode: conn.mode,
      accountEmail: conn.googleEmail,
      folderId: conn.driveFolderId,
      oauthClientConfigured: Boolean(oauth.clientId),
      encryptionConfigured,
      sync: {
        enabled: syncEnabled,
        deviceId: `server-${userId}`,
        pending: 0,
        lastSyncAt: conn.lastSyncAtEpoch,
        lastError: conn.lastError,
      },
      backup: {
        enabled: backupEnabled,
        lastBackupAt: conn.lastBackupAtEpoch,
        remoteSnapshotCount: null,
        lastError: conn.lastError,
      },
      lastError: conn.lastError,
    };
    res.json(snapshot);
  };

  private handleConnect = async (req: Request, res: Response): Promise<void> => {
    const userId = authenticatedDrivePrincipal(req);
    if (!userId) {
      res.status(403).json({ error: 'Forbidden', message: 'Authenticated user identity required' });
      return;
    }
    const existing = await this.repo.getConnection(userId);
    if (existing && !this.assertConnectionScope(existing, req, res)) return;

    const secret = this.requireSecret(res);
    if (!secret) return;
    const oauth = this.getOAuthClient();
    if (!oauth.clientId) {
      res.status(503).json({
        error: 'GoogleOAuthNotConfigured',
        message: 'Google OAuth Client ID is not configured on this server.',
      });
      return;
    }
    const parsed = connectSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'InvalidRequest', message: 'Invalid Google Drive connect payload' });
      return;
    }
    const redirectUri = parsed.data.redirectUri ?? defaultCallbackUrl(req);
    if (!redirectUri) {
      res.status(400).json({ error: 'InvalidHost', message: 'Could not determine OAuth callback URL' });
      return;
    }
    const pkce = generatePkcePair();
    const state = signServerOAuthState({
      userId,
      teamId: req.authContext?.teamId ?? null,
      projectId: req.authContext?.projectId ?? null,
      nonce: randomUUID(),
      exp: Date.now() + 10 * 60_000,
      codeVerifier: pkce.codeVerifier,
      ...(parsed.data.mode ? { mode: parsed.data.mode } : {}),
    }, secret);

    const authUrl = buildGoogleAuthUrl({
      clientId: oauth.clientId,
      redirectUri,
      state,
      codeChallenge: pkce.codeChallenge,
    });
    res.json({ authUrl, redirectUri });
  };

  private handleOAuthCallback = async (req: Request, res: Response): Promise<void> => {
    const oauthError = typeof req.query.error === 'string' ? req.query.error : null;
    if (oauthError) {
      res.status(400).type('text/plain').send(`Google Drive authorization canceled: ${oauthError}`);
      return;
    }
    const secret = this.getConfiguredSecret();
    if (!secret) {
      res.status(503).type('text/plain').send('Server Google Drive token encryption key is not configured.');
      return;
    }
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const rawState = typeof req.query.state === 'string' ? req.query.state : '';
    const state = verifyServerOAuthState(rawState, secret);
    if (!code || !state) {
      res.status(400).type('text/plain').send('Invalid or expired Google Drive OAuth state.');
      return;
    }
    const oauth = this.getOAuthClient();
    if (!oauth.clientId) {
      res.status(503).type('text/plain').send('Google OAuth Client ID is not configured.');
      return;
    }
    const redirectUri = defaultCallbackUrl(req);
    if (!redirectUri) {
      res.status(400).type('text/plain').send('Could not resolve OAuth callback URL.');
      return;
    }

    try {
      const tokens = await exchangeAuthCodeForTokens({
        clientId: oauth.clientId,
        clientSecret: oauth.clientSecret || undefined,
        code,
        redirectUri,
        codeVerifier: state.codeVerifier,
        fetchImpl: this.fetchImpl,
      });
      if (!tokens.refreshToken) {
        res.status(400).type('text/plain').send('Google did not return a refresh token. Please remove app access and try connecting again.');
        return;
      }
      const email = await fetchGoogleUserEmail(tokens.accessToken, this.fetchImpl);
      const client = this.clientForUser(tokens.refreshToken, state.userId, secret);
      const folderId = await client.ensureFolder(GDRIVE_ROOT_FOLDER_NAME);
      await this.repo.upsertConnection({
        userId: state.userId,
        teamId: state.teamId,
        projectId: state.projectId ?? null,
        googleEmail: email,
        encryptedRefreshToken: encryptDriveToken(tokens.refreshToken, secret),
        driveFolderId: folderId,
        mode: state.mode ?? 'both',
      });
      const safeEmail = escapeHtml(email ?? 'your Google account');
      res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(
        '<!doctype html><html><body style="font-family:system-ui,sans-serif;max-width:480px;margin:64px auto;">'
        + `<h2>Google Drive connected</h2><p>Linked ${safeEmail} to your Claude-Mem profile. You can close this window.</p>`
        + '</body></html>',
      );
    } catch (error) {
      logger.warn('GDRIVE', 'Server Google Drive OAuth callback failed', { userId: state.userId },
        error instanceof Error ? error : new Error(String(error)));
      res.status(500).type('text/plain').send('Failed to link Google Drive account.');
    }
  };

  private handleDisconnect = async (req: Request, res: Response): Promise<void> => {
    const userId = authenticatedDrivePrincipal(req);
    if (!userId) {
      res.status(403).json({ error: 'Forbidden', message: 'Authenticated user identity required' });
      return;
    }
    const conn = await this.repo.getConnection(userId);
    if (conn) {
      if (!this.assertConnectionScope(conn, req, res)) return;
      const secret = this.getConfiguredSecret();
      if (secret) {
        try {
          const refreshToken = decryptDriveToken(conn.encryptedRefreshToken, secret);
          await revokeGoogleToken(refreshToken, this.fetchImpl);
        } catch {
          // Proceed with deleting local connection record even if revoke fails.
        }
      }
      await this.repo.deleteConnection(userId);
    }
    res.json({ disconnected: true });
  };

  private handleSetMode = async (req: Request, res: Response): Promise<void> => {
    const userId = authenticatedDrivePrincipal(req);
    if (!userId) {
      res.status(403).json({ error: 'Forbidden', message: 'Authenticated user identity required' });
      return;
    }
    const parsed = modeSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'InvalidRequest', message: 'mode must be one of both, sync, backup, off' });
      return;
    }
    const existing = await this.repo.getConnection(userId);
    if (!existing) {
      res.status(404).json({ error: 'NotConnected', message: 'Connect Google Drive first.' });
      return;
    }
    if (!this.assertConnectionScope(existing, req, res)) return;
    const updated = await this.repo.updateConnection(userId, { mode: parsed.data.mode });
    res.json({ mode: updated?.mode ?? parsed.data.mode });
  };

  private async resolveUserDrive(req: Request, res: Response): Promise<{
    userId: string;
    teamId: string;
    conn: UserDriveConnection;
    client: GoogleDriveClient;
    rootFolderId: string;
  } | null> {
    const userId = authenticatedDrivePrincipal(req);
    const teamId = req.authContext?.teamId;
    if (!userId || !teamId) {
      res.status(403).json({ error: 'Forbidden', message: 'Authenticated user and team scope required' });
      return null;
    }
    const secret = this.requireSecret(res);
    if (!secret) return null;

    const conn = await this.repo.getConnection(userId);
    if (!conn) {
      res.status(409).json({ error: 'NotConnected', message: 'Google Drive is not connected for this user.' });
      return null;
    }
    if (!this.assertConnectionScope(conn, req, res)) return null;

    const refreshToken = decryptDriveToken(conn.encryptedRefreshToken, secret);
    const client = this.clientForUser(refreshToken, userId, secret);
    let rootFolderId = conn.driveFolderId;
    if (!rootFolderId || !(await client.verifyFolderAccess(rootFolderId))) {
      rootFolderId = await client.ensureFolder(GDRIVE_ROOT_FOLDER_NAME);
      await this.repo.updateConnection(userId, { driveFolderId: rootFolderId });
    }
    return { userId, teamId, conn, client, rootFolderId };
  }

  private async resolveUserDriveOrRespond(req: Request, res: Response) {
    try {
      return await this.resolveUserDrive(req, res);
    } catch (error) {
      await this.recordDriveFailure(req, error);
      if (!res.headersSent) {
        res.status(error instanceof GDriveAuthError ? 401 : 502).json({
          error: error instanceof GDriveAuthError ? 'GoogleDriveAuthRequired' : 'GoogleDriveError',
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return null;
    }
  }

  private handleBackupRun = async (req: Request, res: Response): Promise<void> => {
    const resolved = await this.resolveUserDriveOrRespond(req, res);
    if (!resolved) return;

    const { userId, teamId, conn, client, rootFolderId } = resolved;
    if (conn.mode === 'off' || conn.mode === 'sync') {
      res.status(409).json({ error: 'DriveBackupDisabled', message: `Google Drive backups are disabled in mode "${conn.mode}".` });
      return;
    }

    try {
      await this.repo.updateConnection(userId, { state: 'syncing' });
      const snapshot = await this.repo.exportTeamSnapshot(teamId, req.authContext?.projectId);
      const backupsFolderId = await client.ensureFolder('server-backups', rootFolderId);
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const gz = gzipSync(Buffer.from(JSON.stringify(snapshot), 'utf8'));
      const uploaded = await client.uploadFile({
        name: `${SERVER_BACKUP_PREFIX}${teamId}-${ts}.json.gz`,
        parentId: backupsFolderId,
        mimeType: 'application/gzip',
        body: gz,
        appProperties: { userId, teamId, observationCount: String(snapshot.observations.length) },
      });
      await this.repo.updateConnection(userId, {
        state: 'connected',
        lastBackupAt: new Date(),
        lastError: null,
      });
      res.json({
        success: true,
        backup: {
          id: uploaded.id,
          name: uploaded.name,
          bytes: uploaded.size ?? gz.byteLength,
          observations: snapshot.observations.length,
        },
      });
    } catch (error) {
      await this.repo.updateConnection(userId, {
        state: error instanceof GDriveAuthError ? 'paused' : 'error',
        lastError: error instanceof Error ? error.message : String(error),
      });
      res.status(error instanceof GDriveAuthError ? 401 : 502).json({
        error: 'GoogleDriveBackupFailed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  private handleBackupList = async (req: Request, res: Response): Promise<void> => {
    const resolved = await this.resolveUserDriveOrRespond(req, res);
    if (!resolved) return;
    const { userId, client, rootFolderId } = resolved;
    try {
      const backupsFolderId = await client.ensureFolder('server-backups', rootFolderId);
      const files = await client.listFiles(backupsFolderId, { filesOnly: true, namePrefix: SERVER_BACKUP_PREFIX });
      const snapshots = files
        .map(f => ({
          id: f.id,
          name: f.name,
          deviceId: `server-${userId}`,
          bytes: f.size ?? 0,
          modifiedTime: f.modifiedTime ?? null,
        }))
        .sort((a, b) => b.name.localeCompare(a.name));
      res.json({ configured: true, snapshots });
    } catch (error) {
      await this.recordDriveFailure(req, error);
      res.status(error instanceof GDriveAuthError ? 401 : 502).json({
        error: 'GoogleDriveBackupListFailed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  private handleBackupRestore = async (req: Request, res: Response): Promise<void> => {
    const parsed = restoreSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'InvalidRequest', message: 'fileId is required' });
      return;
    }
    const resolved = await this.resolveUserDriveOrRespond(req, res);
    if (!resolved) return;
    const { teamId, client } = resolved;
    try {
      const raw = await client.downloadFile(parsed.data.fileId);
      const text = (raw[0] === 0x1f && raw[1] === 0x8b) ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
      const snapshot = JSON.parse(text) as ServerDriveSnapshot;
      const counts = await importServerDriveSnapshot(this.options.pool, teamId, snapshot, req.authContext?.projectId);
      res.json({ success: true, ...counts });
    } catch (error) {
      await this.recordDriveFailure(req, error);
      res.status(error instanceof GDriveAuthError ? 401 : 502).json({
        error: 'GoogleDriveRestoreFailed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  private handleSyncRun = async (req: Request, res: Response): Promise<void> => {
    const resolved = await this.resolveUserDriveOrRespond(req, res);
    if (!resolved) return;
    const { userId, teamId, conn, client, rootFolderId } = resolved;
    if (conn.mode === 'off' || conn.mode === 'backup') {
      res.status(409).json({ error: 'DriveSyncDisabled', message: `Google Drive sync is disabled in mode "${conn.mode}".` });
      return;
    }

    const serverDeviceId = `server-${userId}`;
    const nextCursors = { ...conn.deviceCursors };

    try {
      await this.repo.updateConnection(userId, { state: 'syncing' });
      const devicesFolderId = await client.ensureFolder('devices', rootFolderId);

      // 1. Push new/updated server observations for this user/team using monotonic
      //    sync_seq pagination so identical timestamps and backdated restores/imports
      //    never drop rows and pulled Drive records do not echo back.
      let pushed = 0;
      let cursorSeq = conn.syncCursorSeq;
      let cursorEpoch = conn.syncCursorEpoch;
      let cursorId = conn.syncCursorId;
      let nextPushSeq = BigInt(nextCursors[SERVER_PUSH_SEQ_KEY] ?? '0');

      const ownDeviceFolder = await client.ensureFolder(serverDeviceId, devicesFolderId);
      const ownOpsFolder = await client.ensureFolder('ops', ownDeviceFolder);

      for (let page = 0; page < 25; page++) {
        const freshObs = await this.repo.listObservationsAfterSeq(
          teamId,
          cursorSeq,
          req.authContext?.projectId,
          200,
        );
        if (freshObs.length === 0) break;

        const revMap = await this.repo.allocateExportedObservationRevs(
          userId,
          freshObs.map(obs => obs.id),
        );
        const nowBig = BigInt(Date.now());
        nextPushSeq = nowBig > nextPushSeq ? nowBig : nextPushSeq + 1n;
        const ops: CanonicalWireOp[] = [];
        for (const obs of freshObs) {
          cursorSeq = obs.syncSeq;
          cursorEpoch = obs.updatedAtEpoch;
          cursorId = obs.id;
          const wire = buildContentOperation({
            kind: 'observation',
            originDeviceId: serverDeviceId,
            originLocalId: stableDecimalIdFromServerId(obs.id),
            entityRev: revMap.get(obs.id) ?? '1',
            payload: {
              memory_session_id: obs.serverSessionId ?? `server-session-${obs.id}`,
              project: obs.projectName,
              text: obs.content,
              type: obs.kind || 'discovery',
              title: typeof obs.metadata.title === 'string' ? obs.metadata.title : null,
              subtitle: typeof obs.metadata.subtitle === 'string' ? obs.metadata.subtitle : null,
              facts: Array.isArray(obs.metadata.facts) ? obs.metadata.facts : [],
              narrative: obs.content,
              concepts: Array.isArray(obs.metadata.concepts) ? obs.metadata.concepts : [],
              files_read: [],
              files_modified: [],
              prompt_number: null,
              discovery_tokens: '0',
              content_hash: obs.generationKey,
              generated_by_model: null,
              agent_type: null,
              agent_id: null,
              metadata: obs.metadata,
              merged_into_project: null,
              created_at: new Date(obs.createdAtEpoch).toISOString(),
              created_at_epoch: String(obs.createdAtEpoch),
            },
          });
          ops.push(wire);
        }

        await client.uploadFile({
          name: `${OPS_FILE_PREFIX}${nextPushSeq.toString(10).padStart(14, '0')}-${randomUUID().slice(0, 8)}.json.gz`,
          parentId: ownOpsFolder,
          mimeType: 'application/gzip',
          body: gzipSync(Buffer.from(JSON.stringify({
            version: 1,
            deviceId: serverDeviceId,
            batchSeq: nextPushSeq.toString(10),
            createdAt: new Date().toISOString(),
            ops,
          }), 'utf8')),
        });
        nextCursors[SERVER_PUSH_SEQ_KEY] = nextPushSeq.toString(10);
        await this.repo.updateConnection(userId, {
          syncCursorEpoch: cursorEpoch,
          syncCursorId: cursorId,
          syncCursorSeq: cursorSeq,
          deviceCursors: nextCursors,
        });
        pushed += ops.length;
        if (freshObs.length < 200) break;
      }

      // 2. Pull observations, edits, deletions, and mutations from the user's local devices.
      const deviceFolders = await client.listFiles(devicesFolderId, { foldersOnly: true });
      let pulled = 0;
      for (const folder of deviceFolders) {
        if (folder.name === serverDeviceId) continue;
        const opsFolder = await client.findFile('ops', folder.id);
        if (!opsFolder) continue;
        const cursor = BigInt(nextCursors[folder.name] ?? '0');
        const files = await client.listFiles(opsFolder.id, { filesOnly: true, namePrefix: OPS_FILE_PREFIX });
        const ordered = files
          .map(f => ({ file: f, seq: /^ops-([0-9]+)-/.exec(f.name)?.[1] ?? null }))
          .filter((item): item is { file: typeof files[number]; seq: string } => item.seq !== null && BigInt(item.seq) > cursor)
          .sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1));
        for (const item of ordered) {
          const raw = await client.downloadFile(item.file.id);
          const jsonText = item.file.name.endsWith('.gz') || (raw[0] === 0x1f && raw[1] === 0x8b)
            ? gunzipSync(raw).toString('utf8')
            : raw.toString('utf8');
          const batch = JSON.parse(jsonText) as { ops?: CanonicalWireOp[] };
          for (const wire of batch.ops ?? []) {
            const parsed = parseCanonicalOperation(wire);
            if (parsed.kind === 'mutation') {
              if (parsed.mutation) {
                await applyRemoteMutationInPostgres(this.options.pool, {
                  teamId,
                  scopedProjectId: req.authContext?.projectId,
                  mutation: parsed.mutation,
                });
              }
              continue;
            }
            if (parsed.kind !== 'observation') continue;
            const generationKey = `gdrive:${parsed.id}`;
            if (parsed.deleted) {
              await deleteRemoteObservationInPostgres(this.options.pool, {
                teamId,
                scopedProjectId: req.authContext?.projectId,
                generationKey,
                entityRev: parsed.entity_rev,
              });
              continue;
            }
            if (!parsed.payload) continue;
            const p = parsed.payload;
            const content = String(p.narrative ?? p.text ?? p.title ?? '').trim();
            if (!content) continue;
            const changed = await upsertRemoteObservationIntoPostgres(this.options.pool, {
              teamId,
              scopedProjectId: req.authContext?.projectId,
              projectName: typeof p.project === 'string' && p.project ? p.project : 'unknown',
              generationKey,
              entityRev: parsed.entity_rev,
              kind: typeof p.type === 'string' && p.type ? p.type : 'observation',
              content,
              metadata: {
                ...(typeof p.metadata === 'object' && p.metadata !== null ? (p.metadata as Record<string, unknown>) : {}),
                ...(typeof p.title === 'string' ? { title: p.title } : {}),
                ...(typeof p.subtitle === 'string' ? { subtitle: p.subtitle } : {}),
                gdrive_origin_device: parsed.origin_device_id,
              },
              createdAtEpoch: Number(p.created_at_epoch ?? Date.now()) || Date.now(),
            });
            if (changed) pulled++;
          }
          nextCursors[folder.name] = item.seq;
          await this.repo.updateConnection(userId, { deviceCursors: nextCursors });
        }
      }

      await this.repo.updateConnection(userId, {
        state: 'connected',
        lastSyncAt: new Date(),
        lastError: null,
        syncCursorEpoch: cursorEpoch,
        syncCursorId: cursorId,
        syncCursorSeq: cursorSeq,
        deviceCursors: nextCursors,
      });
      res.json({ success: true, pushed, pulled });
    } catch (error) {
      await this.repo.updateConnection(userId, {
        state: error instanceof GDriveAuthError ? 'paused' : 'error',
        lastError: error instanceof Error ? error.message : String(error),
      });
      res.status(error instanceof GDriveAuthError ? 401 : 502).json({
        error: 'GoogleDriveSyncFailed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  private async recordDriveFailure(req: Request, error: unknown): Promise<void> {
    const userId = authenticatedDrivePrincipal(req);
    if (!userId) return;
    await this.repo.updateConnection(userId, {
      state: error instanceof GDriveAuthError ? 'paused' : 'error',
      lastError: error instanceof Error ? error.message : String(error),
    }).catch(() => undefined);
  }
}
