
import { Database } from 'bun:sqlite';
import { SessionStore } from '../sqlite/SessionStore.js';
import { SessionSearch } from '../sqlite/SessionSearch.js';
import { openGuardedSqliteDatabase } from '../sqlite/connection.js';
import { createMeaningSearchIndex, type MeaningSearchIndex } from '../vector/VectorIndexer.js';
import { CloudSync, isCloudSyncConfigured, reconcileSyncAccountBoundary } from '../sync/CloudSync.js';
import { parseUploadAfterEpochMs } from '../sync/SyncQueueEvidence.js';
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
  private mediaReplicaResolver: MediaCloudReplicaResolver | null = null;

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

    // The launch schema is SyncHub-native. SessionStore marks any pre-launch
    // local corpus as a nonqueued baseline once; only subsequent writes enter
    // the canonical v2 outbox.
    this.sessionStore = new SessionStore(this.db, {
      syncOpsEnabled: cloudSyncConfigured,
      onSearchDocumentSaved: () => this.meaningSearch?.indexer.noteDocumentsChanged(),
    });
    this.sessionSearch = new SessionSearch(this.db);
    this.mediaStore = new MediaStore(this.db, DATA_DIR);
    if (cloudSyncConfigured) {
      reconcileSyncAccountBoundary(this.db, {
        userId: settings.CLAUDE_MEM_CLOUD_SYNC_USER_ID,
        uploadAfterEpochMs: parseUploadAfterEpochMs(settings.CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH),
        detectUserChange: true,
      });
    }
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
    } else {
      // Sync is off: no banner for a feature not in use, and no queue that
      // nothing will ever drain (#4228).
      clearSyncHealth();
      purgeUndrainableSyncOutbox(this.db);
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

    this.meaningSearch = createMeaningSearchIndex(this.db, settings.CLAUDE_MEM_SEARCH_BY_MEANING, undefined, settings, DATA_DIR);
    logger.info('DB', 'Database initialized (shared connection)');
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
