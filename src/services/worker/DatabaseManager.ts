
import { Database } from 'bun:sqlite';
import { SessionStore } from '../sqlite/SessionStore.js';
import { SessionSearch } from '../sqlite/SessionSearch.js';
import { openGuardedSqliteDatabase } from '../sqlite/connection.js';
import { createMeaningSearchIndex, type MeaningSearchIndex } from '../vector/VectorIndexer.js';
import { CloudSync, isCloudSyncConfigured } from '../sync/CloudSync.js';
import { BackupManager, type BackupSettingKeys } from '../backup/BackupManager.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, DB_PATH, DATA_DIR, ensurePrivateDir } from '../../shared/paths.js';
import { MediaStore } from '../media/store.js';
import { MediaCloudClient, MediaCloudReplicaResolver, MediaCloudSync, mediaCloudUploadsEnabled } from '../media/cloud.js';
import { cmemProOrigin } from '../../shared/cmem-gateway.js';
import { MediaError } from '../../shared/media-contract.js';
import { logger } from '../../utils/logger.js';
import { clearSyncHealth, defaultSyncHealthFilePath } from '../../shared/sync-health.js';
import { purgeUndrainableSyncOutbox } from '../sync/outbox-purge.js';
import { purgeLinkedToolUses } from '../sqlite/tool-uses.js';
import { parseRetentionDays } from '../../shared/retention-days.js';
import type { DBSession } from '../worker-types.js';
import { ensureLocalDeviceIdentity } from '../sync/local-device-identity.js';
import { SyncRecoveryReader } from '../sync/SyncRecoveryReader.js';
import { initializeConflictRecoverySchema, SyncConflictRecovery } from '../sync/SyncConflictRecovery.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import {
  isGoogleDriveBackupEnabled,
  isGoogleDriveSyncEnabled,
  parseGDriveSyncIntervalMs,
  resolveGDriveOAuthClientConfig,
} from '../../shared/gdrive.js';
import { GoogleDriveClient } from '../gdrive/client.js';
import { GoogleDriveBackupService } from '../gdrive/backup.js';
import { GoogleDriveSyncService } from '../gdrive/sync.js';

export class DatabaseManager {
  private db: Database | null = null;
  private sessionStore: SessionStore | null = null;
  private sessionSearch: SessionSearch | null = null;
  private meaningSearch: MeaningSearchIndex | null = null;
  private cloudSync: CloudSync | null = null;
  private syncRecoveryReader: SyncRecoveryReader | null = null;
  private syncConflictRecovery: SyncConflictRecovery | null = null;
  private backupManager: BackupManager | null = null;
  private mediaStore: MediaStore | null = null;
  private mediaCleanupTimer: ReturnType<typeof setInterval> | null = null;
  private mediaCloudSync: MediaCloudSync | null = null;
  private mediaCloudClient: MediaCloudClient | null = null;
  private mediaReplicaResolver: MediaCloudReplicaResolver | null = null;
  private googleDriveClient: GoogleDriveClient | null = null;
  private googleDriveSync: GoogleDriveSyncService | null = null;
  private googleDriveBackup: GoogleDriveBackupService | null = null;

  private rawSearchEnabled = false;
  private searchIndexAbort = new AbortController();

  async initializeSearchIndexes(): Promise<void> {
    const signal = this.searchIndexAbort.signal;
    await Promise.all([
      this.sessionSearch?.configureToolUseIndex(this.rawSearchEnabled, signal),
      this.sessionSearch?.initializeMemorySubstringIndexes(signal),
    ]);
  }

  async initialize(startupBackups?: Readonly<Pick<SettingsDefaults, keyof BackupSettingKeys | 'CLAUDE_MEM_BACKUP_ENABLED'>>): Promise<void> {
    // The runtime hands this manager an already-open database, so the SessionStore and SessionSearch
    // constructors never take their path-based branch here. Tighten the directory that is about to
    // hold the database, its WAL files and the settings before anything opens it.
    ensurePrivateDir(DATA_DIR);
    // Guard before pragmas: journal_mode = WAL persistently rewrites the file,
    // so a database whose schema is newer than this binary's chain must be
    // refused before the shared open touches it (#3609 step 2).
    this.db = openGuardedSqliteDatabase(DB_PATH);

    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    this.rawSearchEnabled = settings.CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED === 'true';
    // Shared local work has an origin before credentials exist. Later cloud
    // configuration reuses this identity rather than orphaning its records.
    settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID = ensureLocalDeviceIdentity(this.db, USER_SETTINGS_PATH, settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID);

    // Cloud sync is active iff token, user id, and Hub URL are all non-empty
    // (CloudSync.isConfigured's exact predicate). Evaluated once here and
    // shared with SessionStore: sync_outbox rows are only ever deleted by
    // CloudSync's ack path, so an install without a CloudSync must not
    // produce mutation ops either — they would accumulate forever.
    const cloudSyncConfigured = isCloudSyncConfigured(settings);
    // Avoid dual-sync conflict on synced_at / sync_outbox when cmem.ai Cloud Sync is active;
    // Drive backup still runs independently if configured.
    const googleDriveSyncConfigured = !cloudSyncConfigured && isGoogleDriveSyncEnabled(settings);

    // The launch schema is SyncHub-native. SessionStore marks any pre-launch
    // local corpus as a nonqueued baseline once; only subsequent writes enter
    // the canonical v2 outbox.
    this.sessionStore = new SessionStore(this.db, {
      syncOpsEnabled: cloudSyncConfigured || googleDriveSyncConfigured,
      onSearchDocumentSaved: () => this.meaningSearch?.indexer.noteDocumentsChanged(),
    });
    this.sessionSearch = new SessionSearch(this.db);
    this.mediaStore = new MediaStore(this.db, DATA_DIR);
    const reconcileMedia = () => {
      // Cleanup rows stay durable on failure and are retried next interval.
      // Only the bounded code is logged: storage errors can contain paths.
      try { this.mediaStore?.reconcile(); }
      catch (error) {
        logger.warn('DB', 'Media cleanup remains pending', {
          code: error instanceof MediaError ? error.code : 'storage_unavailable',
        });
      }
    };
    reconcileMedia();
    this.mediaCleanupTimer = setInterval(reconcileMedia, 30_000);
    this.mediaCleanupTimer.unref?.();

    // Media upload/deletion runs beside, never inside, native text sync.
    // Queued cloud deletions drain whenever sync credentials exist; uploads
    // additionally require CLAUDE_MEM_MEDIA_CAPTURE_ENABLED.
    const mediaCloudClient = cloudSyncConfigured
      ? new MediaCloudClient({ baseUrl: cmemProOrigin(), token: settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN })
      : null;
    this.mediaCloudClient = mediaCloudClient;
    this.mediaReplicaResolver = new MediaCloudReplicaResolver(this.mediaStore, mediaCloudClient);
    if (mediaCloudClient) {
      this.mediaCloudSync = new MediaCloudSync(this.db, this.mediaStore, mediaCloudClient, {
        // Read fresh each drain (every 30 s): the "Keep images" switch saves
        // to settings.json and must take effect without a restart.
        uploadsEnabled: () => mediaCloudUploadsEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)),
      });
      this.mediaCloudSync.start();
    }


    // Inactive installs get null so the write-site `getCloudSync()?.notify()`
    // nudges are free no-ops.
    if (cloudSyncConfigured) {
      this.cloudSync = new CloudSync(this.db, settings, { healthFilePath: defaultSyncHealthFilePath() });
      const deviceId = this.cloudSync.status().deviceId;
      this.syncRecoveryReader = new SyncRecoveryReader(DB_PATH, deviceId, () => this.cloudSync!.recoveryFlags());
      initializeConflictRecoverySchema(this.db);
      // Repair POSTs carry the token, so they get only the hub URL CloudSync
      // validated; a refused URL leaves repair unavailable, not pointed at it.
      const hubUrl = this.cloudSync.requestHubUrl();
      if (hubUrl) {
        this.syncConflictRecovery = new SyncConflictRecovery(this.db, {
          deviceId, userId: settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID,
          hubUrl, authToken: settings.CLAUDE_MEM_CLOUD_SYNC_TOKEN,
          readEvidence: (kind, originLocalId) => this.syncRecoveryReader!.conflictEvidence(kind, originLocalId),
          listEvidence: limit => this.syncRecoveryReader!.conflicts(limit),
        });
      }
    } else if (!googleDriveSyncConfigured) {
      // Sync is off: no banner for a feature not in use, and no queue that
      // nothing will ever drain (#4228).
      clearSyncHealth();
      purgeUndrainableSyncOutbox(this.db);
    } else {
      clearSyncHealth();
    }
    // Work-state reads fold native rows as this device's writes (the order
    // other devices and cmem.ai use), under the id CloudSync resolved.
    this.sessionStore.setLocalSyncDeviceId(this.cloudSync?.status().deviceId ?? settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID);

    purgeLinkedToolUses(this.db, parseRetentionDays(settings.CLAUDE_MEM_TOOL_USES_RETENTION_DAYS));

    // Automatic local snapshots are opt-in. Disabled installs get null so the
    // lifecycle `getBackupManager()?.start()` call is a free no-op.
    const backupSettings = startupBackups ?? settings;
    if (backupSettings.CLAUDE_MEM_BACKUP_ENABLED === 'true') {
      this.backupManager = new BackupManager(backupSettings);
    }

    this.meaningSearch = createMeaningSearchIndex(this.db, settings.CLAUDE_MEM_SEARCH_BY_MEANING, undefined, settings);
    this.configureGoogleDrive(settings);
    logger.info('DB', 'Database initialized (shared connection)');
  }

  private configureGoogleDrive(settings: SettingsDefaults): void {
    this.googleDriveSync?.stop();
    this.googleDriveSync = null;
    this.googleDriveBackup?.stop();
    this.googleDriveBackup = null;
    this.googleDriveClient = null;

    if (!this.db) return;
    const cloudSyncActive = isCloudSyncConfigured(settings);
    const oauthClient = resolveGDriveOAuthClientConfig(settings);
    const refreshToken = (settings.CLAUDE_MEM_GDRIVE_REFRESH_TOKEN ?? '').trim();
    const hasCreds = Boolean(oauthClient.clientId && refreshToken);
    const wantSync = !cloudSyncActive && hasCreds && isGoogleDriveSyncEnabled(settings);
    const wantBackup = hasCreds && isGoogleDriveBackupEnabled(settings);

    // Keep SessionStore outbox capture synchronized dynamically so connecting
    // or disconnecting Google Drive takes effect without a worker restart.
    this.sessionStore?.setSyncOpsEnabled(cloudSyncActive || wantSync);
    this.mediaReplicaResolver?.setClient(this.mediaCloudClient);

    if (!wantSync && !wantBackup) return;

    this.googleDriveClient = new GoogleDriveClient({
      clientId: oauthClient.clientId,
      clientSecret: oauthClient.clientSecret || undefined,
      refreshToken,
      onRefreshTokenRotated: (nextToken) => {
        updateSettingsDocument(USER_SETTINGS_PATH, { CLAUDE_MEM_GDRIVE_REFRESH_TOKEN: nextToken });
      },
    });
    const deviceId = this.sessionStore?.getLocalSyncDeviceId() ?? settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID;
    const persistFolderId = (folderId: string) => {
      updateSettingsDocument(USER_SETTINGS_PATH, { CLAUDE_MEM_GDRIVE_FOLDER_ID: folderId });
    };

    if (wantSync) {
      this.googleDriveSync = new GoogleDriveSyncService(this.db, this.googleDriveClient, {
        deviceId,
        deviceName: settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME,
        accountEmail: settings.CLAUDE_MEM_GDRIVE_ACCOUNT_EMAIL,
        rootFolderId: settings.CLAUDE_MEM_GDRIVE_FOLDER_ID,
        pollIntervalMs: parseGDriveSyncIntervalMs(settings.CLAUDE_MEM_GDRIVE_SYNC_INTERVAL_SEC),
        mediaStore: this.mediaStore,
        mediaUploadsEnabled: () => SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_MEDIA_CAPTURE_ENABLED === 'true',
        onSearchDocumentsChanged: () => this.meaningSearch?.indexer.noteDocumentsChanged(),
        onFolderResolved: persistFolderId,
      });
      this.mediaReplicaResolver?.setClient(this.mediaCloudClient ?? this.googleDriveSync.createMediaReplicaReader());
    }
    if (wantBackup) {
      const hours = Number.parseFloat(settings.CLAUDE_MEM_BACKUP_INTERVAL_HOURS || '24');
      const retain = Number.parseInt(settings.CLAUDE_MEM_BACKUP_RETAIN_COUNT || '7', 10);
      this.googleDriveBackup = new GoogleDriveBackupService(this.googleDriveClient, {
        deviceId,
        rootFolderId: settings.CLAUDE_MEM_GDRIVE_FOLDER_ID,
        intervalHours: Number.isFinite(hours) && hours > 0 ? hours : 24,
        retainCount: Number.isFinite(retain) && retain > 0 ? retain : 7,
        onFolderResolved: persistFolderId,
      });
    }
  }

  reloadGoogleDrive(startImmediately = true): void {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    this.configureGoogleDrive(settings);
    if (startImmediately) {
      this.googleDriveSync?.start();
      this.googleDriveBackup?.start();
    }
  }

  /**
   * Record the active Drive account/folder and clear prior destination state
   * only when reusing the exact same folder ID under a different Google email
   * (distinct folder IDs already have isolated keys in gdrive_destination_state
   * and sync_state, leaving Cloud Sync's synced_at untouched).
   */
  resetGoogleDriveSyncDestination(email: string, folderId: string): boolean {
    if (!this.db) return false;
    const nextEmail = email.trim().toLowerCase();
    const nextFolder = folderId.trim();
    const readState = (k: string): string => {
      const row = this.db!.prepare('SELECT v FROM sync_state WHERE k = ?').get(k) as { v: string } | undefined;
      return (row?.v ?? '').trim();
    };
    const prevEmail = readState('gdrive_last_account_email').toLowerCase();
    const prevFolder = readState('gdrive_last_folder_id');
    const changed = (prevEmail !== '' && nextEmail !== '' && prevEmail !== nextEmail)
      || (prevFolder !== '' && nextFolder !== '' && prevFolder !== nextFolder);

    this.db.transaction(() => {
      if (changed && nextFolder && prevFolder === nextFolder) {
        const destKey = `folder:${nextFolder}`;
        this.db!.exec(`
          CREATE TABLE IF NOT EXISTS gdrive_destination_state (
            destination_key TEXT NOT NULL,
            kind TEXT NOT NULL,
            local_id TEXT NOT NULL,
            synced_rev TEXT NOT NULL,
            PRIMARY KEY (destination_key, kind, local_id)
          )
        `);
        this.db!.prepare(`DELETE FROM gdrive_destination_state WHERE destination_key = ?`).run(destKey);
        this.db!.prepare(
          `DELETE FROM sync_state WHERE k LIKE ? OR k LIKE ? OR k = ?`,
        ).run(`gdrive_cursor:${destKey}:%`, `gdrive_media:${destKey}:%`, `gdrive_push_batch_seq:${destKey}`);
      }
      const upsert = this.db!.prepare(
        `INSERT INTO sync_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
      );
      upsert.run('gdrive_last_account_email', nextEmail);
      upsert.run('gdrive_last_folder_id', nextFolder);
    }).immediate();

    return changed;
  }

  async close(): Promise<void> {
    await this.stopMeaningSearch();
    // Stop any index build in flight, then arm a fresh signal: a busy init
    // retry (db-init-retry.ts) calls initialize() again on this manager.
    this.searchIndexAbort.abort();
    this.searchIndexAbort = new AbortController();
    if (this.mediaCleanupTimer) clearInterval(this.mediaCleanupTimer);
    this.mediaCleanupTimer = null;
    this.mediaCloudSync?.stop();
    this.mediaCloudSync = null;
    this.mediaReplicaResolver = null;
    this.mediaStore = null;

    this.cloudSync?.stop();
    this.cloudSync = null;
    this.googleDriveSync?.stop();
    this.googleDriveSync = null;
    this.googleDriveBackup?.stop();
    this.googleDriveBackup = null;
    this.googleDriveClient = null;
    this.syncRecoveryReader?.close();
    this.syncRecoveryReader = null;
    this.syncConflictRecovery = null;

    await this.backupManager?.stop();
    this.backupManager = null;

    // The store prepares hot-path statements on this shared connection. Bun
    // keeps the connection and the database file alive until they are
    // finalized, so drain the cache before the close below.
    this.sessionStore?.finalizeCachedStatements();
    this.sessionStore = null;
    this.sessionSearch = null;

    if (this.db) {
      this.db.close();
      this.db = null;
    }
    logger.info('DB', 'Database closed');
  }

  getSessionStore(): SessionStore {
    if (!this.sessionStore) {
      throw new Error('Database not initialized');
    }
    return this.sessionStore;
  }

  getMediaStore(): MediaStore {
    if (!this.mediaStore) throw new Error('Database not initialized');
    return this.mediaStore;
  }

  /** Lazy second-device media resolution for viewer reads (no-op for native media). */
  getMediaReplicaResolver(): MediaCloudReplicaResolver {
    if (!this.mediaReplicaResolver) throw new Error('Database not initialized');
    return this.mediaReplicaResolver;
  }

  getSessionSearch(): SessionSearch {
    if (!this.sessionSearch) {
      throw new Error('Database not initialized');
    }
    return this.sessionSearch;
  }

  getMeaningSearch(): MeaningSearchIndex | null {
    return this.meaningSearch;
  }

  async stopMeaningSearch(): Promise<void> {
    const search = this.meaningSearch;
    this.meaningSearch = null;
    if (!search) return;
    const stopped = search.indexer.stop();
    try {
      await search.embeddings.dispose();
    } catch (error) {
      logger.error('SEARCH', 'Could not terminate the embedding host', {}, error as Error);
    } finally {
      await stopped;
    }
  }

  getCloudSync(): CloudSync | null {
    return this.cloudSync;
  }

  getGoogleDriveSync(): GoogleDriveSyncService | null {
    return this.googleDriveSync;
  }

  getGoogleDriveBackup(): GoogleDriveBackupService | null {
    return this.googleDriveBackup;
  }

  notifySync(): void {
    this.cloudSync?.notify();
    this.googleDriveSync?.notify();
  }

  getSyncRecoveryReader(): SyncRecoveryReader | null { return this.syncRecoveryReader; }
  getSyncConflictRecovery(): SyncConflictRecovery | null { return this.syncConflictRecovery; }

  getBackupManager(): BackupManager | null {
    return this.backupManager;
  }

  getConnection(): Database {
    if (!this.db) {
      throw new Error('Database not initialized');
    }
    return this.db;
  }

  getSessionById(sessionDbId: number): {
    id: number;
    content_session_id: string;
    memory_session_id: string | null;
    project: string;
    platform_source: string;
    user_prompt: string;
    custom_title: string | null;
    status: string;
    observed_model: string | null;
    observed_billing: string | null;
  } {
    const session = this.getSessionStore().getSessionById(sessionDbId);
    if (!session) {
      throw new Error(`Session ${sessionDbId} not found`);
    }
    return session;
  }

}
