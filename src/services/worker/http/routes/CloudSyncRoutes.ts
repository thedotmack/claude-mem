
import express, { Request, Response } from 'express';
import { z } from 'zod';
import { importWorkspacePrompts } from '../../../prompt-import/workspace-sync.js';
import { requireWorkViewOrigin, workViewLoopbackOnly } from './WorkViewRoutes.js';
import { planAllowsSyncSetup } from '../../../../shared/cloud-sync-plans.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { DATA_DIR, USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { join } from 'node:path';
import { workspaceSyncDestinationAccount } from '../../../sync/CloudSync.js';
import { CloudSyncAccountStatusReader } from '../../../sync/CloudSyncAccountStatusReader.js';
import type { SyncBarState } from '../../../../shared/sync-status-line.js';
import { logger } from '../../../../utils/logger.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import type { ViewerSyncService } from '../../../sync/ViewerSyncService.js';

/** Per-client rate limit for verifyConnection: brute-force guard on account-ID probing. */
const VERIFY_CONNECTION_MAX_ATTEMPTS = 30;
const VERIFY_CONNECTION_WINDOW_MS = 60 * 60 * 1000; // 1 hour

interface VerifyConnectionAttempt {
  count: number;
  firstAttempt: number;
}
const verifyConnectionAttempts = new Map<string, VerifyConnectionAttempt>();

export function verifyConnectionRateLimit(clientIp: string): { allowed: boolean; retryAfterMs?: number } {
  const now = Date.now();
  const record = verifyConnectionAttempts.get(clientIp);
  if (!record) {
    verifyConnectionAttempts.set(clientIp, { count: 1, firstAttempt: now });
    return { allowed: true };
  }
  if (now - record.firstAttempt > VERIFY_CONNECTION_WINDOW_MS) {
    verifyConnectionAttempts.set(clientIp, { count: 1, firstAttempt: now });
    return { allowed: true };
  }
  if (record.count >= VERIFY_CONNECTION_MAX_ATTEMPTS) {
    return { allowed: false, retryAfterMs: VERIFY_CONNECTION_WINDOW_MS - (now - record.firstAttempt) };
  }
  record.count++;
  return { allowed: true };
}

/**
 * Cloud sync status endpoint (cmem.ai Pro).
 *
 * Registered unconditionally: an unconfigured install (no token/user id →
 * DatabaseManager.getCloudSync() returns null) still answers 200 with
 * `{configured: false}` so callers (the /cloud-sync skill, dashboards) can
 * distinguish "not set up" from "worker down" without special-casing a 404/500.
 */
export class CloudSyncRoutes extends BaseRouteHandler {
  private importing: { workspace: string; account: string; result: ReturnType<typeof importWorkspacePrompts> } | null = null;
  private account: { key: string; reader: CloudSyncAccountStatusReader } | null = null;

  constructor(
    private dbManager: DatabaseManager,
    private viewerSync?: Pick<ViewerSyncService, 'statusWithProbe' | 'getSnapshot'>,
    private accountFile = join(DATA_DIR, 'cloud-sync-account.json'),
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/sync/status', this.handleGetStatus.bind(this));
    app.get('/api/sync/bar', workViewLoopbackOnly, this.handleGetBar);
    app.post('/api/sync/setup/verify', workViewLoopbackOnly, requireWorkViewOrigin, this.verifyConnection);
    app.post('/api/sync/setup/import-prompts', workViewLoopbackOnly, requireWorkViewOrigin, this.importPrompts);
  }

  private verifyConnection = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    const clientIp = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const limit = verifyConnectionRateLimit(clientIp);
    if (!limit.allowed) {
      res.status(429).json({
        error: 'Too many requests',
        message: 'verifyConnection rate limit exceeded. Try again later.',
        ...(limit.retryAfterMs !== undefined ? { retryAfterMs: limit.retryAfterMs } : {}),
      });
      return;
    }
    const input = z.object({ expectedAccount: z.string().uuid() }).strict().safeParse(req.body);
    if (!input.success) {
      this.badRequest(res, 'The approved Cloud Sync account ID is required.');
      return;
    }
    const sync = this.dbManager.getCloudSync();
    if (!sync) {
      res.json({ configured: false });
      return;
    }
    if (sync.workspaceSyncAccount() !== input.data.expectedAccount) {
      res.status(409).json({ error: 'The active connection does not match this account.' });
      return;
    }
    // Probe precisely the owner-checked instance. A restart during this check
    // must not be mistaken for an invitation to pair again.
    const status = await sync.statusWithHubProbe();
    if (!status.configured || this.dbManager.getCloudSync() !== sync) {
      res.status(409).json({ error: 'The active connection changed. Check your account and retry.' });
      return;
    }
    res.json({ configured: true, hub: { reachable: status.hub?.reachable === true } });
  });

  private importPrompts = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    const input = z.object({ workspace: z.string().min(1).max(4096), expectedAccount: z.string().uuid() }).strict().safeParse(req.body);
    if (!input.success) {
      this.badRequest(res, 'An absolute workspace path and the approved Cloud Sync account ID are required.');
      return;
    }
    const sync = this.dbManager.getCloudSync();
    const plan = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true }).CLAUDE_MEM_PRO_PLAN;
    if (!sync || !planAllowsSyncSetup(plan)) {
      res.status(409).json({ error: 'Pair this device with a personal Cloud Sync account first.' });
      return;
    }
    const { workspace, expectedAccount } = input.data;
    if (this.importing && (this.importing.workspace !== workspace || this.importing.account !== expectedAccount)) {
      res.status(409).json({ error: 'Another workspace is importing. Retry after it finishes.' });
      return;
    }
    const result = this.importing?.result ?? importWorkspacePrompts(workspace, expectedAccount, this.dbManager.getSessionStore(), sync);
    this.importing = { workspace, account: expectedAccount, result };
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json(await result);
    } finally {
      if (this.importing?.result === result) this.importing = null;
    }
  });

  /** The reader for the configured cmem.ai account, or null for no sync or a self-hosted hub. */
  private accountReader(): CloudSyncAccountStatusReader | null {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
    const token = settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN?.trim() ?? '';
    const userId = settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID?.trim() ?? '';
    if (!token || !userId || !workspaceSyncDestinationAccount(settings.CLAUDE_MEM_CLOUD_SYNC_HUB_URL ?? '', userId)) return null;
    const key = `${userId}\n${token}`;
    if (this.account?.key !== key) this.account = { key, reader: new CloudSyncAccountStatusReader({ token, userId, filePath: this.accountFile }) };
    return this.account.reader;
  }

  /**
   * What the SessionStart status line needs, from memory only: this computer's sync
   * state and cmem.ai's last account answer. Never waits on the network. No browser
   * page may read it (the account answer can hold a signed add-a-card link).
   */
  private handleGetBar = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.get('origin') || req.get('sec-fetch-site')) {
      res.status(403).json({ error: 'The sync status bar is for claude-mem hooks on this computer.' });
      return;
    }
    if (!this.dbManager.getCloudSync()) {
      // Settings may name an account the worker has not started syncing yet: still say what cmem.ai said.
      res.json({ local: null, account: this.accountReader()?.current() ?? null } satisfies SyncBarState);
      return;
    }
    const snapshot = this.viewerSync?.getSnapshot();
    const times = [snapshot?.upload.lastSuccessAt ?? null, snapshot?.download?.lastSuccessAt ?? null].filter((at): at is number => at !== null);
    const body: SyncBarState = {
      local: snapshot ? {
        configured: snapshot.configured, state: snapshot.state, pending: snapshot.upload.pending,
        stuck: (snapshot.completeness?.pushQuarantine ?? 0) + (snapshot.completeness?.pullQuarantine ?? 0),
        lastSyncAt: times.length ? Math.max(...times) : null,
      } : null,
      account: this.accountReader()?.current() ?? null,
    };
    res.json(body);
  });

  private handleGetStatus = this.wrapHandler(async (_req: Request, res: Response): Promise<void> => {
    const cloudSync = this.dbManager.getCloudSync();
    if (!cloudSync) {
      logger.debug('CLOUD_SYNC', 'Status requested but cloud sync is not configured');
      res.json({ configured: false });
      return;
    }
    // Always performs an authenticated, read-only SyncHub status GET. An
    // empty local queue alone is not evidence that the connection works.
    res.setHeader('Cache-Control', 'no-store');
    res.json(this.viewerSync ? await this.viewerSync.statusWithProbe() : await cloudSync.statusWithHubProbe());
  });
}
