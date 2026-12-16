import { randomUUID } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import {
  GDRIVE_MODES,
  GDRIVE_ROOT_FOLDER_NAME,
  isGoogleDriveBackupEnabled,
  isGoogleDriveConfigured,
  isGoogleDriveSyncEnabled,
  parseGDriveMode,
  resolveGDriveOAuthClientConfig,
  type GoogleDriveStatusSnapshot,
} from '../../../../shared/gdrive.js';
import { USER_SETTINGS_PATH, paths } from '../../../../shared/paths.js';
import { updateSettingsDocument } from '../../../../shared/settings-document.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { logger } from '../../../../utils/logger.js';
import { GoogleDriveBackupService } from '../../../gdrive/backup.js';
import { GoogleDriveClient } from '../../../gdrive/client.js';
import {
  buildGoogleAuthUrl,
  exchangeAuthCodeForTokens,
  fetchGoogleUserEmail,
  GDriveAuthError,
  generatePkcePair,
  revokeGoogleToken,
  startLoopbackOAuthCallbackServer,
} from '../../../gdrive/oauth.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { isCloudSyncConfigured } from '../../../sync/CloudSync.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';

export interface GoogleDriveRoutesOptions {
  settingsPath?: string;
  fetchImpl?: typeof fetch;
  publicViewerUrl?: string;
}

const connectBodySchema = z.object({
  clientId: z.string().max(256).optional(),
  clientSecret: z.string().max(256).optional(),
  mode: z.enum(GDRIVE_MODES).optional(),
}).strict();

const restoreBodySchema = z.object({
  fileId: z.string().min(1).max(256),
  name: z.string().max(512).optional(),
}).strict();

export class GoogleDriveRoutes extends BaseRouteHandler {
  private readonly settingsPath: string;
  private readonly fetchImpl: typeof fetch;
  private readonly publicViewerUrl: string;
  private pendingAuth: { close: () => Promise<void>; authUrl: string } | null = null;
  private pendingAuthError: string | null = null;

  constructor(
    private readonly dbManager: DatabaseManager,
    options: GoogleDriveRoutesOptions = {},
  ) {
    super();
    this.settingsPath = options.settingsPath ?? USER_SETTINGS_PATH;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.publicViewerUrl = options.publicViewerUrl ?? '';
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/gdrive/status', this.handleStatus);
    app.post('/api/gdrive/connect', this.handleConnect);
    app.post('/api/gdrive/disconnect', this.handleDisconnect);
    app.post('/api/gdrive/sync/run', this.handleSyncRun);
    app.post('/api/gdrive/backup/run', this.handleBackupRun);
    app.get('/api/gdrive/backup/list', this.handleBackupList);
    app.post('/api/gdrive/backup/restore', this.handleBackupRestore);
  }

  private loadSettings() {
    return SettingsDefaultsManager.loadFromFile(this.settingsPath, true, { readOnly: true });
  }

  private createOnDemandClientAndBackup(): { client: GoogleDriveClient; backup: GoogleDriveBackupService } | null {
    const settings = this.loadSettings();
    const oauth = resolveGDriveOAuthClientConfig(settings);
    const refreshToken = (settings.CLAUDE_MEM_GDRIVE_REFRESH_TOKEN ?? '').trim();
    if (!oauth.clientId || !refreshToken) return null;
    const client = new GoogleDriveClient({
      clientId: oauth.clientId,
      clientSecret: oauth.clientSecret || undefined,
      refreshToken,
      fetchImpl: this.fetchImpl,
      onRefreshTokenRotated: (nextToken) => {
        updateSettingsDocument(this.settingsPath, { CLAUDE_MEM_GDRIVE_REFRESH_TOKEN: nextToken });
      },
    });
    const deviceId = this.dbManager.getSessionStore().getLocalSyncDeviceId()
      || settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID;
    const backup = new GoogleDriveBackupService(client, {
      deviceId,
      rootFolderId: settings.CLAUDE_MEM_GDRIVE_FOLDER_ID,
      onFolderResolved: (folderId) => {
        updateSettingsDocument(this.settingsPath, { CLAUDE_MEM_GDRIVE_FOLDER_ID: folderId });
      },
    });
    return { client, backup };
  }

  private handleStatus = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    if (isForeignBrowserRead(req, origin => origin === this.publicViewerUrl)) {
      res.status(403).json({ error: 'Google Drive status is only available to the worker viewer' });
      return;
    }
    const settings = this.loadSettings();
    const oauth = resolveGDriveOAuthClientConfig(settings);
    const configured = isGoogleDriveConfigured(settings);
    const syncSvc = this.dbManager.getGoogleDriveSync();
    const backupSvc = this.dbManager.getGoogleDriveBackup();
    const syncStatus = syncSvc?.status() ?? null;
    const backupStatus = backupSvc?.status() ?? null;

    const state = !configured
      ? 'unconfigured'
      : syncStatus?.state === 'paused' || backupStatus?.state === 'paused'
        ? 'paused'
        : syncStatus?.state === 'syncing' || backupStatus?.state === 'syncing'
          ? 'syncing'
          : syncStatus?.state === 'error' || backupStatus?.state === 'error'
            ? 'error'
            : 'connected';

    const snapshot: GoogleDriveStatusSnapshot & { connecting: boolean; connectError: string | null } = {
      configured,
      state,
      mode: parseGDriveMode(settings.CLAUDE_MEM_GDRIVE_MODE),
      accountEmail: settings.CLAUDE_MEM_GDRIVE_ACCOUNT_EMAIL?.trim() || null,
      folderId: settings.CLAUDE_MEM_GDRIVE_FOLDER_ID?.trim() || null,
      oauthClientConfigured: Boolean(oauth.clientId),
      sync: {
        enabled: isGoogleDriveSyncEnabled(settings),
        deviceId: syncStatus?.deviceId ?? (settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID || null),
        pending: syncStatus?.pending ?? 0,
        lastSyncAt: syncStatus?.lastSyncAt ?? null,
        lastError: syncStatus?.lastError ?? null,
      },
      backup: {
        enabled: isGoogleDriveBackupEnabled(settings),
        lastBackupAt: backupStatus?.lastBackupAt ?? null,
        remoteSnapshotCount: backupStatus?.remoteSnapshotCount ?? null,
        lastError: backupStatus?.lastError ?? null,
      },
      lastError: syncStatus?.lastError ?? backupStatus?.lastError ?? this.pendingAuthError,
      connecting: this.pendingAuth !== null,
      connectError: this.pendingAuthError,
    };
    res.json(snapshot);
  });

  private handleConnect = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Google Drive connect from a foreign localhost origin is not allowed' });
      return;
    }
    const parsed = connectBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      this.badRequest(res, 'Invalid Google Drive connect request');
      return;
    }

    if (parsed.data.clientId !== undefined || parsed.data.clientSecret !== undefined || parsed.data.mode !== undefined) {
      const patch: Record<string, string> = {};
      if (parsed.data.clientId !== undefined) patch.CLAUDE_MEM_GDRIVE_CLIENT_ID = parsed.data.clientId.trim();
      if (parsed.data.clientSecret !== undefined) patch.CLAUDE_MEM_GDRIVE_CLIENT_SECRET = parsed.data.clientSecret.trim();
      if (parsed.data.mode !== undefined) patch.CLAUDE_MEM_GDRIVE_MODE = parsed.data.mode;
      updateSettingsDocument(this.settingsPath, patch);
    }

    const settings = this.loadSettings();
    const oauth = resolveGDriveOAuthClientConfig(settings);
    if (!oauth.clientId) {
      res.status(400).json({
        error: 'No Google OAuth Client ID is configured. Provide a Google OAuth Client ID or set CLAUDE_MEM_GDRIVE_CLIENT_ID.',
      });
      return;
    }

    if (this.pendingAuth) {
      await this.pendingAuth.close().catch(() => undefined);
      this.pendingAuth = null;
    }
    this.pendingAuthError = null;

    const oauthState = randomUUID();
    const pkce = generatePkcePair();
    const callbackServer = await startLoopbackOAuthCallbackServer({ expectedState: oauthState });
    const authUrl = buildGoogleAuthUrl({
      clientId: oauth.clientId,
      redirectUri: callbackServer.redirectUri,
      state: oauthState,
      codeChallenge: pkce.codeChallenge,
    });

    const activePending = { close: callbackServer.close, authUrl };
    this.pendingAuth = activePending;

    void callbackServer.waitForCode().then(async ({ code }) => {
      const tokens = await exchangeAuthCodeForTokens({
        clientId: oauth.clientId,
        clientSecret: oauth.clientSecret || undefined,
        code,
        redirectUri: callbackServer.redirectUri,
        codeVerifier: pkce.codeVerifier,
        fetchImpl: this.fetchImpl,
      });
      if (!tokens.refreshToken) {
        throw new Error('Google did not issue a refresh token. Revoke app access in your Google Account and reconnect.');
      }
      const email = await fetchGoogleUserEmail(tokens.accessToken, this.fetchImpl);
      const client = new GoogleDriveClient({
        clientId: oauth.clientId,
        clientSecret: oauth.clientSecret || undefined,
        refreshToken: tokens.refreshToken,
        fetchImpl: this.fetchImpl,
      });
      const folderId = await client.ensureFolder(GDRIVE_ROOT_FOLDER_NAME);
      const currentSettings = this.loadSettings();
      const currentMode = parseGDriveMode(currentSettings.CLAUDE_MEM_GDRIVE_MODE);
      const saved = updateSettingsDocument(this.settingsPath, {
        CLAUDE_MEM_GDRIVE_ENABLED: 'true',
        CLAUDE_MEM_GDRIVE_MODE: currentMode === 'off' ? 'both' : currentMode,
        CLAUDE_MEM_GDRIVE_REFRESH_TOKEN: tokens.refreshToken,
        CLAUDE_MEM_GDRIVE_ACCOUNT_EMAIL: email ?? '',
        CLAUDE_MEM_GDRIVE_FOLDER_ID: folderId,
      });
      if (saved.status === 'refused') {
        throw new Error('Could not persist Google Drive credentials to settings.json');
      }
      this.dbManager.resetGoogleDriveSyncDestination(email ?? '', folderId, !isCloudSyncConfigured(currentSettings));
      this.dbManager.reloadGoogleDrive(true);
      logger.info('GDRIVE', 'Google Drive connected for user', { email: email ?? 'unknown', folderId });
    }).catch((error: unknown) => {
      this.pendingAuthError = error instanceof Error ? error.message : String(error);
      logger.warn('GDRIVE', 'Google Drive OAuth login did not finish', {},
        error instanceof Error ? error : new Error(String(error)));
    }).finally(() => {
      if (this.pendingAuth === activePending) this.pendingAuth = null;
    });

    res.setHeader('Cache-Control', 'no-store');
    res.json({ authUrl, redirectUri: callbackServer.redirectUri });
  });

  private handleDisconnect = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Google Drive disconnect from a foreign localhost origin is not allowed' });
      return;
    }
    if (this.pendingAuth) {
      await this.pendingAuth.close().catch(() => undefined);
      this.pendingAuth = null;
    }
    this.pendingAuthError = null;

    const settings = this.loadSettings();
    const refreshToken = (settings.CLAUDE_MEM_GDRIVE_REFRESH_TOKEN ?? '').trim();
    if (refreshToken) {
      await revokeGoogleToken(refreshToken, this.fetchImpl);
    }
    updateSettingsDocument(this.settingsPath, {
      CLAUDE_MEM_GDRIVE_ENABLED: 'false',
      CLAUDE_MEM_GDRIVE_REFRESH_TOKEN: '',
      CLAUDE_MEM_GDRIVE_ACCOUNT_EMAIL: '',
      CLAUDE_MEM_GDRIVE_FOLDER_ID: '',
    });
    this.dbManager.reloadGoogleDrive(false);
    res.json({ disconnected: true });
  });

  private handleSyncRun = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Google Drive sync from a foreign localhost origin is not allowed' });
      return;
    }
    const syncSvc = this.dbManager.getGoogleDriveSync();
    if (!syncSvc) {
      res.status(409).json({ error: 'Google Drive multi-device sync is not active on this installation.' });
      return;
    }
    try {
      const result = await syncSvc.syncNow();
      res.json({ success: true, ...result });
    } catch (error) {
      res.status(error instanceof GDriveAuthError ? 401 : 502).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  private handleBackupRun = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Google Drive backup from a foreign localhost origin is not allowed' });
      return;
    }
    const mode = parseGDriveMode(this.loadSettings().CLAUDE_MEM_GDRIVE_MODE);
    if (mode === 'off' || mode === 'sync') {
      res.status(409).json({ error: `Google Drive backups are disabled in mode "${mode}".` });
      return;
    }
    const backupSvc = this.dbManager.getGoogleDriveBackup() ?? this.createOnDemandClientAndBackup()?.backup ?? null;
    if (!backupSvc) {
      res.status(409).json({ error: 'Connect your Google Drive account first.' });
      return;
    }
    try {
      const snapshot = await backupSvc.runNow();
      if (!snapshot) {
        res.status(409).json({ error: 'A Google Drive backup is already running.' });
        return;
      }
      res.json({ success: true, snapshot });
    } catch (error) {
      res.status(error instanceof GDriveAuthError ? 401 : 502).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  private handleBackupList = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignBrowserRead(req, origin => origin === this.publicViewerUrl)) {
      res.status(403).json({ error: 'Google Drive backup listing is only available to the worker viewer' });
      return;
    }
    const backupSvc = this.dbManager.getGoogleDriveBackup() ?? this.createOnDemandClientAndBackup()?.backup ?? null;
    if (!backupSvc) {
      res.json({ configured: false, snapshots: [] });
      return;
    }
    try {
      const snapshots = await backupSvc.listRemoteBackups();
      res.json({ configured: true, snapshots });
    } catch (error) {
      res.status(error instanceof GDriveAuthError ? 401 : 502).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  private handleBackupRestore = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Google Drive restore from a foreign localhost origin is not allowed' });
      return;
    }
    const parsed = restoreBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      this.badRequest(res, 'fileId is required');
      return;
    }
    const backupSvc = this.dbManager.getGoogleDriveBackup() ?? this.createOnDemandClientAndBackup()?.backup ?? null;
    if (!backupSvc) {
      res.status(409).json({ error: 'Connect your Google Drive account first.' });
      return;
    }
    try {
      const staged = await backupSvc.stageRestoreFromDrive(parsed.data.fileId, parsed.data.name);
      res.json({
        success: true,
        staged,
        backupsDir: paths.backups(),
        message: 'Snapshot verified and staged. Restart the worker to apply the restore.',
      });
    } catch (error) {
      res.status(error instanceof GDriveAuthError ? 401 : 502).json({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
