import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { cmemProOrigin } from '../../shared/cmem-gateway.js';
import { parseCloudSyncAccountStatus, type CloudSyncAccountStatus } from '../../shared/sync-status-line.js';
import { linkCloudSyncIdentity } from '../telemetry/telemetry.js';
import { logger } from '../../utils/logger.js';

/** How often the status bar's account answer is read from cmem.ai. */
export const ACCOUNT_STATUS_REFRESH_MS = 15 * 60_000;
const ACCOUNT_STATUS_TIMEOUT_MS = 8_000;

interface Saved { userId: string; fetchedAt: number; status: CloudSyncAccountStatus }

/**
 * Reads cmem.ai's answer about this install's Cloud Sync account (trial or paid,
 * card saved, memories and computers) with the sync token the worker already
 * holds, at most every 15 minutes, and keeps the last answer in memory and in
 * a file so a restarted worker still has one for the next SessionStart.
 *
 * Never blocks a caller: `current()` returns what it has and starts a refresh
 * in the background when the answer is old. Only for the cmem.ai hub: a
 * self-hosted TeamBrain hub has no cmem.ai account.
 */
export class CloudSyncAccountStatusReader {
  private saved: Saved | null = null;
  private loadedFile = false;
  private refreshing: Promise<void> | null = null;
  private lastAttemptAt: number | null = null;

  constructor(private readonly options: {
    token: string;
    userId: string;
    filePath: string;
    origin?: string;
    fetchImpl?: typeof fetch;
    now?: () => number;
    refreshMs?: number;
    onAccountVerified?: (userId: string) => void;
  }) {}

  private now(): number { return this.options.now?.() ?? Date.now(); }

  private loadFile(): void {
    if (this.loadedFile) return;
    this.loadedFile = true;
    try {
      const raw = JSON.parse(readFileSync(this.options.filePath, 'utf8')) as Partial<Saved>;
      const status = parseCloudSyncAccountStatus(raw.status);
      if (status && raw.userId === this.options.userId && typeof raw.fetchedAt === 'number') {
        this.saved = { userId: raw.userId, fetchedAt: raw.fetchedAt, status };
      }
    } catch { /* No file yet, or an unreadable one: read it fresh. */ }
  }

  /** The last answer for this account, or null; starts a refresh when it is old. */
  current(): CloudSyncAccountStatus | null {
    this.loadFile();
    const now = this.now();
    const refreshMs = this.options.refreshMs ?? ACCOUNT_STATUS_REFRESH_MS;
    const fresh = this.saved !== null && now >= this.saved.fetchedAt && now - this.saved.fetchedAt < refreshMs;
    const triedRecently = this.lastAttemptAt !== null && now >= this.lastAttemptAt && now - this.lastAttemptAt < refreshMs;
    if (!fresh && !triedRecently) void this.refresh();
    return this.saved?.status ?? null;
  }

  /** One read from cmem.ai; concurrent callers share it. */
  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.lastAttemptAt = this.now();
    this.refreshing = this.read().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async read(): Promise<void> {
    const origin = (this.options.origin ?? cmemProOrigin()).replace(/\/+$/, '');
    try {
      const response = await (this.options.fetchImpl ?? fetch)(`${origin}/api/cloud-sync/status`, {
        method: 'GET',
        redirect: 'error',
        headers: { Authorization: `Bearer ${this.options.token}`, 'X-CMEM-User-Id': this.options.userId },
        signal: AbortSignal.timeout(ACCOUNT_STATUS_TIMEOUT_MS),
      });
      if (response.status === 401) {
        // The token is no longer one cmem.ai knows: an old answer would mislead, here or after a restart.
        this.saved = null;
        try { rmSync(this.options.filePath, { force: true }); } catch { /* Read again on the next refresh. */ }
        return;
      }
      if (!response.ok) {
        logger.debug('CLOUD_SYNC', 'Account status not read', { status: response.status });
        return;
      }
      const status = parseCloudSyncAccountStatus(await response.json());
      if (!status) {
        logger.debug('CLOUD_SYNC', 'Account status answer not understood');
        return;
      }
      this.saved = { userId: this.options.userId, fetchedAt: this.now(), status };
      this.writeFile(this.saved);
      (this.options.onAccountVerified ?? linkCloudSyncIdentity)(this.options.userId);
    } catch (error) {
      logger.debug('CLOUD_SYNC', 'Account status read failed', { error: error instanceof Error ? error.name : 'unknown' });
    }
  }

  private writeFile(saved: Saved): void {
    const temp = `${this.options.filePath}.${randomUUID()}.tmp`;
    try {
      mkdirSync(dirname(this.options.filePath), { recursive: true, mode: 0o700 });
      writeFileSync(temp, JSON.stringify(saved) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temp, this.options.filePath);
    } catch (error) {
      try { rmSync(temp, { force: true }); } catch { /* A temp file is never read. */ }
      logger.debug('CLOUD_SYNC', 'Account status not saved', { error: error instanceof Error ? error.message : 'unknown' });
    }
  }
}
