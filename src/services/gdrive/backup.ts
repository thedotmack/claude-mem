import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { DB_PATH, paths } from '../../shared/paths.js';
import { GDRIVE_ROOT_FOLDER_NAME, type GDriveState } from '../../shared/gdrive.js';
import { logger } from '../../utils/logger.js';
import { runSqliteFileJob } from '../backup/sqlite-file-job.js';
import { stagePendingRestore } from '../backup/snapshot-files.js';
import { LATEST_SCHEMA_VERSION } from '../sqlite/connection.js';
import type { GoogleDriveClient } from './client.js';
import { GDriveAuthError } from './oauth.js';

const DEFAULT_INITIAL_DELAY_MS = 5 * 60_000;
const DEFAULT_INTERVAL_MS = 24 * 3_600_000;
const DEFAULT_RETAIN_COUNT = 7;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const SNAPSHOT_NAME_RE = /^claude-mem-.*\.db(?:\.gz)?$/;

export interface RemoteBackupEntry {
  id: string;
  name: string;
  deviceId: string;
  bytes: number;
  modifiedTime: string | null;
}

export interface GoogleDriveBackupStatus {
  enabled: boolean;
  state: GDriveState;
  lastBackupAt: number | null;
  lastBackupBytes: number | null;
  remoteSnapshotCount: number | null;
  nextRunAt: number | null;
  lastError: string | null;
}

export interface GoogleDriveBackupOptions {
  dbPath?: string;
  backupsDir?: string;
  pendingRestorePath?: string;
  rootFolderId?: string;
  deviceId: string;
  intervalHours?: number;
  retainCount?: number;
  initialDelayMs?: number;
  onFolderResolved?: (folderId: string) => void;
  now?: () => number;
}

/**
 * Automatic & on-demand SQLite snapshot backups to the user's personal
 * Google Drive (`claude-mem/backups/<deviceId>/`).
 */
export class GoogleDriveBackupService {
  private readonly dbPath: string;
  private readonly backupsDir: string;
  private readonly pendingRestorePath: string;
  private readonly deviceId: string;
  private readonly intervalMs: number;
  private readonly retainCount: number;
  private readonly initialDelayMs: number;
  private readonly onFolderResolved?: (folderId: string) => void;
  private readonly now: () => number;

  private rootFolderId: string | null;
  private backupsFolderId: string | null = null;
  private deviceBackupsFolderId: string | null = null;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private stopped = false;
  private running = false;
  private state: GDriveState = 'connected';
  private lastBackupAt: number | null = null;
  private lastBackupBytes: number | null = null;
  private remoteSnapshotCount: number | null = null;
  private nextRunAt: number | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly client: GoogleDriveClient,
    options: GoogleDriveBackupOptions,
  ) {
    this.dbPath = options.dbPath ?? DB_PATH;
    this.backupsDir = options.backupsDir ?? paths.backups();
    this.pendingRestorePath = options.pendingRestorePath ?? paths.pendingRestore();
    this.rootFolderId = options.rootFolderId?.trim() || null;
    this.deviceId = options.deviceId;
    const hours = Number.isFinite(options.intervalHours) && (options.intervalHours ?? 0) > 0
      ? Math.max(options.intervalHours!, 1)
      : 24;
    this.intervalMs = hours * 3_600_000;
    this.retainCount = Number.isFinite(options.retainCount) && (options.retainCount ?? 0) > 0
      ? Math.round(options.retainCount!)
      : DEFAULT_RETAIN_COUNT;
    this.initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    this.onFolderResolved = options.onFolderResolved;
    this.now = options.now ?? Date.now;
  }

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.schedule(this.initialDelayMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextRunAt = null;
  }

  status(): GoogleDriveBackupStatus {
    return {
      enabled: true,
      state: this.state,
      lastBackupAt: this.lastBackupAt,
      lastBackupBytes: this.lastBackupBytes,
      remoteSnapshotCount: this.remoteSnapshotCount,
      nextRunAt: this.nextRunAt,
      lastError: this.lastError,
    };
  }

  private async ensureFolders(): Promise<{ rootId: string; backupsId: string; deviceFolderId: string }> {
    if (this.rootFolderId) {
      const existing = await this.client.verifyFolderAccess(this.rootFolderId);
      if (!existing) this.rootFolderId = null;
    }
    if (!this.rootFolderId) {
      this.rootFolderId = await this.client.ensureFolder(GDRIVE_ROOT_FOLDER_NAME);
      this.onFolderResolved?.(this.rootFolderId);
    }
    if (!this.backupsFolderId) {
      this.backupsFolderId = await this.client.ensureFolder('backups', this.rootFolderId);
    }
    if (!this.deviceBackupsFolderId) {
      this.deviceBackupsFolderId = await this.client.ensureFolder(this.deviceId, this.backupsFolderId);
    }
    return {
      rootId: this.rootFolderId,
      backupsId: this.backupsFolderId,
      deviceFolderId: this.deviceBackupsFolderId,
    };
  }

  async runNow(): Promise<RemoteBackupEntry | null> {
    if (this.stopped) throw new Error('Google Drive backup service stopped');
    if (this.running) return null;
    this.running = true;
    this.state = 'syncing';
    const createdAt = this.now();
    const ts = new Date(createdAt).toISOString().replace(/[:.]/g, '-');
    mkdirSync(this.backupsDir, { recursive: true });
    const tempSnapshot = join(this.backupsDir, `.gdrive-snapshot-${ts}.db.partial`);

    try {
      await runSqliteFileJob({ kind: 'snapshot', source: this.dbPath, target: tempSnapshot });
      const rawBytes = readFileSync(tempSnapshot);
      const gzBytes = gzipSync(rawBytes);

      const { deviceFolderId } = await this.ensureFolders();
      const uploaded = await this.client.uploadFile({
        name: `claude-mem-${ts}.db.gz`,
        parentId: deviceFolderId,
        mimeType: 'application/gzip',
        body: gzBytes,
        appProperties: {
          deviceId: this.deviceId,
          schemaVersion: String(LATEST_SCHEMA_VERSION),
          uncompressedBytes: String(rawBytes.byteLength),
        },
      });

      const remoteList = await this.client.listFiles(deviceFolderId, { filesOnly: true });
      const snapshots = remoteList
        .filter(item => SNAPSHOT_NAME_RE.test(item.name))
        .sort((a, b) => b.name.localeCompare(a.name));
      const excess = snapshots.slice(this.retainCount);
      for (const oldFile of excess) {
        await this.client.deleteFile(oldFile.id);
      }

      this.lastBackupAt = createdAt;
      this.lastBackupBytes = uploaded.size ?? gzBytes.byteLength;
      this.remoteSnapshotCount = snapshots.length - excess.length;
      this.lastError = null;
      this.state = 'connected';
      logger.info('GDRIVE', 'Uploaded snapshot backup to Google Drive', {
        fileId: uploaded.id,
        name: uploaded.name,
        bytes: this.lastBackupBytes,
      });
      return {
        id: uploaded.id,
        name: uploaded.name,
        deviceId: this.deviceId,
        bytes: this.lastBackupBytes,
        modifiedTime: uploaded.modifiedTime ?? null,
      };
    } catch (error) {
      this.recordError(error);
      throw error;
    } finally {
      this.running = false;
      for (const leftover of [tempSnapshot, `${tempSnapshot}-wal`, `${tempSnapshot}-shm`, `${tempSnapshot}-journal`]) {
        if (existsSync(leftover)) unlinkSync(leftover);
      }
    }
  }

  async listRemoteBackups(): Promise<RemoteBackupEntry[]> {
    try {
      const { backupsId } = await this.ensureFolders();
      const deviceFolders = await this.client.listFiles(backupsId, { foldersOnly: true });
      const entries: RemoteBackupEntry[] = [];
      for (const folder of deviceFolders) {
        const files = await this.client.listFiles(folder.id, { filesOnly: true });
        for (const file of files) {
          if (!SNAPSHOT_NAME_RE.test(file.name)) continue;
          entries.push({
            id: file.id,
            name: file.name,
            deviceId: folder.name,
            bytes: file.size ?? 0,
            modifiedTime: file.modifiedTime ?? null,
          });
        }
      }
      entries.sort((a, b) => b.name.localeCompare(a.name));
      this.remoteSnapshotCount = entries.length;
      return entries;
    } catch (error) {
      this.recordError(error);
      throw error;
    }
  }

  /**
   * Download a snapshot from the user's Google Drive, verify SQLite schema and
   * quick_check in a child process, and stage it for atomic swap on next boot.
   */
  async stageRestoreFromDrive(fileId: string, displayName?: string): Promise<{ snapshot: string; bytes: number }> {
    try {
      const downloaded = await this.client.downloadFile(fileId);
      const isGzip = (displayName ?? '').endsWith('.gz') || (downloaded[0] === 0x1f && downloaded[1] === 0x8b);
      const dbBytes = isGzip ? gunzipSync(downloaded) : downloaded;

      mkdirSync(this.backupsDir, { recursive: true });
      const ts = new Date(this.now()).toISOString().replace(/[:.]/g, '-');
      const finalPath = join(this.backupsDir, `claude-mem-gdrive-${ts}.db`);
      const partialPath = `${finalPath}.partial`;
      writeFileSync(partialPath, dbBytes, { mode: 0o600 });
      try {
        await runSqliteFileJob({
          kind: 'standalone',
          target: partialPath,
          maxSchemaVersion: LATEST_SCHEMA_VERSION,
        });
        renameSync(partialPath, finalPath);
      } catch (error) {
        for (const leftover of [partialPath, `${partialPath}-wal`, `${partialPath}-shm`, `${partialPath}-journal`]) {
          if (existsSync(leftover)) unlinkSync(leftover);
        }
        throw error;
      }
      const snapshotName = basename(finalPath);
      stagePendingRestore(snapshotName, this.pendingRestorePath);
      return { snapshot: snapshotName, bytes: statSync(finalPath).size };
    } catch (error) {
      this.recordError(error);
      throw error;
    }
  }

  private recordError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.lastError = message;
    this.state = error instanceof GDriveAuthError ? 'paused' : 'error';
  }

  private schedule(delayMs: number): void {
    if (this.stopped || this.state === 'paused') return;
    if (this.timer) clearTimeout(this.timer);
    const dueAt = this.now() + delayMs;
    this.nextRunAt = dueAt;
    this.armTimer(dueAt);
  }

  private armTimer(dueAt: number): void {
    const delayMs = Math.max(0, dueAt - this.now());
    const wait = Math.min(delayMs, MAX_TIMER_DELAY_MS);
    const timer = setTimeout(() => {
      this.timer = null;
      if (delayMs > wait) {
        this.armTimer(dueAt);
        return;
      }
      void this.tick();
    }, wait);
    timer.unref?.();
    this.timer = timer;
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    if (this.state !== 'paused') {
      try {
        await this.runNow();
      } catch (error) {
        logger.warn('GDRIVE', 'Scheduled Google Drive backup failed', {}, error instanceof Error ? error : new Error(String(error)));
      }
    }
    if (!this.stopped && this.state !== 'paused') {
      this.schedule(this.intervalMs);
    }
  }
}
