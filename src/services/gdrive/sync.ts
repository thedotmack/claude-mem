import { createHash, randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Database } from 'bun:sqlite';
import { hostname } from 'node:os';
import { GDRIVE_ROOT_FOLDER_NAME, type GDriveState } from '../../shared/gdrive.js';
import type { MediaProvenance } from '../../shared/media-contract.js';
import { logger } from '../../utils/logger.js';
import {
  assertCanonicalDecimal,
  buildContentOperation,
  buildMutationOperation,
  parseCanonicalOperation,
  type CanonicalMutation,
  type CanonicalWireOp,
  type ContentKind,
} from '../sync/CanonicalContent.js';
import { contentKindSpecs, type KindSpec } from '../sync/CloudSync.js';
import { localPayload } from '../sync/SyncClient.js';
import { SyncApply, type SyncOp } from '../sync/SyncApply.js';
import type { CloudCallOutcome, CloudMediaDescriptor, MediaReplicaReader } from '../media/cloud.js';
import type { MediaStore, VariantMetadata } from '../media/store.js';
import type { GoogleDriveClient } from './client.js';
import { GDriveAuthError } from './oauth.js';

const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_DEBOUNCE_MS = 2_000;
const DEFAULT_POLL_INTERVAL_MS = 60_000;
const OPS_FILE_PREFIX = 'ops-';
const BATCH_SEQ_MULTIPLIER = 10_000n;

interface DriveOpBatchFile {
  version: 1;
  deviceId: string;
  batchSeq: string;
  createdAt: string;
  ops: CanonicalWireOp[];
}

interface PendingRowMeta {
  kind: ContentKind;
  originLocalId: string;
  syncRev: string;
}

interface MutationRow {
  id: string;
  op_uuid: string;
  rev: string;
  body: string;
  canonical_body: string | null;
  operation_sha256: string | null;
}

export interface GoogleDriveSyncStatus {
  enabled: boolean;
  state: GDriveState;
  deviceId: string;
  pending: number;
  lastSyncAt: number | null;
  lastPushAt: number | null;
  lastPullAt: number | null;
  lastError: string | null;
  authPaused: boolean;
}

export interface GoogleDriveSyncOptions {
  deviceId: string;
  deviceName?: string;
  accountEmail?: string;
  rootFolderId?: string;
  pollIntervalMs?: number;
  debounceMs?: number;
  batchSize?: number;
  mediaStore?: Pick<MediaStore, 'readVariant'> | null;
  mediaUploadsEnabled?: () => boolean;
  onSearchDocumentsChanged?: () => void;
  onFolderResolved?: (folderId: string) => void;
  now?: () => number;
}

function parseBatchSeqFromFilename(name: string): bigint | null {
  const match = /^ops-([0-9]+)-/.exec(name);
  if (!match) return null;
  try {
    const value = BigInt(match[1]);
    return value > 0n ? value : null;
  } catch {
    return null;
  }
}

/**
 * Per-user multi-device sync over the user's own Google Drive.
 *
 * Each device writes immutable gzipped canonical op-batch files into
 * `claude-mem/devices/<deviceId>/ops/` and applies other devices' batches via
 * `SyncApply` with per-device cursors in `sync_state` (`gdrive_cursor:<id>`).
 * Only already-saved records are transported; this service never triggers
 * observer LLM inference.
 */
export class GoogleDriveSyncService {
  private readonly deviceId: string;
  private readonly deviceName: string;
  private readonly accountEmail: string | null;
  private readonly pollIntervalMs: number;
  private readonly debounceMs: number;
  private readonly batchSize: number;
  private readonly mediaStore: Pick<MediaStore, 'readVariant'> | null;
  private readonly mediaUploadsEnabled: () => boolean;
  private readonly onSearchDocumentsChanged?: () => void;
  private readonly onFolderResolved?: (folderId: string) => void;
  private readonly now: () => number;
  private readonly contentKinds: KindSpec[];

  private rootFolderId: string | null;
  private destinationKey: string | null;
  private devicesFolderId: string | null = null;
  private ownOpsFolderId: string | null = null;
  private mediaFolderId: string | null = null;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private stopped = false;
  private syncingPromise: Promise<void> | null = null;
  private syncAgainRequested = false;
  private highestPublishedBatchSeq: bigint | null = null;

  private state: GDriveState = 'connected';
  private lastSyncAt: number | null = null;
  private lastPushAt: number | null = null;
  private lastPullAt: number | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly db: Database,
    private readonly client: GoogleDriveClient,
    options: GoogleDriveSyncOptions,
  ) {
    if (!options.deviceId) throw new Error('GoogleDriveSyncService requires a non-empty deviceId');
    this.deviceId = options.deviceId;
    this.deviceName = (options.deviceName ?? hostname()).slice(0, 80);
    this.accountEmail = options.accountEmail?.trim().toLowerCase() || null;
    this.rootFolderId = options.rootFolderId?.trim() || null;
    this.destinationKey = this.computeDestinationKey(this.accountEmail, this.rootFolderId);
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.mediaStore = options.mediaStore ?? null;
    this.mediaUploadsEnabled = options.mediaUploadsEnabled ?? (() => false);
    this.onSearchDocumentsChanged = options.onSearchDocumentsChanged;
    this.onFolderResolved = options.onFolderResolved;
    this.now = options.now ?? Date.now;
    this.contentKinds = contentKindSpecs();
    this.ensureDestinationLedgerTable();
  }

  private computeDestinationKey(email: string | null, folderId: string | null): string | null {
    if (!folderId && !email) return null;
    if (email && folderId) return `${email}:${folderId}`;
    return folderId ? `folder:${folderId}` : `email:${email}`;
  }

  private ensureDestinationLedgerTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS gdrive_destination_state (
        destination_key TEXT NOT NULL,
        kind TEXT NOT NULL,
        local_id TEXT NOT NULL,
        synced_rev TEXT NOT NULL,
        PRIMARY KEY (destination_key, kind, local_id)
      )
    `);
  }

  private buildDriveSelectSql(spec: KindSpec): string {
    const alias = spec.kind === 'prompt' ? 'up.' : '';
    const notSentClause = `NOT EXISTS (SELECT 1 FROM gdrive_destination_state ds WHERE ds.destination_key = ? AND ds.kind = ? AND ds.local_id = CAST(${alias}id AS TEXT) AND ds.synced_rev = CAST(${alias}sync_rev AS TEXT))`;
    return spec.selectSql.replace(/\b(?:up\.)?synced_at IS NULL\b/, notSentClause);
  }

  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    void this.syncNow().catch(() => undefined);
    this.schedulePoll(this.pollIntervalMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  notify(): void {
    if (this.stopped || this.state === 'paused') return;
    if (this.syncingPromise) {
      this.syncAgainRequested = true;
      return;
    }
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow().catch(() => undefined);
    }, this.debounceMs);
    this.debounceTimer.unref?.();
  }

  status(): GoogleDriveSyncStatus {
    return {
      enabled: true,
      state: this.state,
      deviceId: this.deviceId,
      pending: this.countPending(),
      lastSyncAt: this.lastSyncAt,
      lastPushAt: this.lastPushAt,
      lastPullAt: this.lastPullAt,
      lastError: this.lastError,
      authPaused: this.state === 'paused',
    };
  }

  private activeDestinationKey(): string {
    return this.destinationKey ?? 'unassigned';
  }

  private countPending(): number {
    const destKey = this.activeDestinationKey();
    let total = 0;
    for (const spec of this.contentKinds) {
      const selectSql = this.buildDriveSelectSql(spec).replace(/\s+ORDER BY\s+(?:up\.)?id\s+LIMIT\s+\?\s*$/i, '');
      const params = spec.kind === 'work_state' ? [destKey, spec.kind, 1] : [destKey, spec.kind];
      const row = this.db.prepare(`SELECT COUNT(*) AS n FROM (${selectSql})`).get(...params) as { n: number } | null;
      total += row?.n ?? 0;
    }
    const mut = this.db.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get() as { n: number } | null;
    return total + (mut?.n ?? 0);
  }

  async syncNow(): Promise<{ pushedOps: number; pulledOps: number; uploadedMedia: number }> {
    if (this.stopped) return { pushedOps: 0, pulledOps: 0, uploadedMedia: 0 };
    if (this.syncingPromise) {
      await this.syncingPromise;
      return { pushedOps: 0, pulledOps: 0, uploadedMedia: 0 };
    }
    let summary = { pushedOps: 0, pulledOps: 0, uploadedMedia: 0 };
    const run = (async () => {
      this.state = 'syncing';
      try {
        do {
          this.syncAgainRequested = false;
          const pushed = await this.pushPendingBatches();
          const pulled = await this.pullRemoteDevices();
          const media = await this.pushPendingMedia();
          summary.pushedOps += pushed;
          summary.pulledOps += pulled;
          summary.uploadedMedia += media;
        } while (this.syncAgainRequested && !this.stopped);

        if (!this.stopped) {
          this.lastSyncAt = this.now();
          this.lastError = null;
          this.state = 'connected';
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.lastError = message;
        this.state = error instanceof GDriveAuthError ? 'paused' : 'error';
        logger.warn('GDRIVE', 'Google Drive sync cycle failed', {
          deviceId: this.deviceId,
          authPaused: this.state === 'paused',
        }, error instanceof Error ? error : new Error(message));
        throw error;
      }
    })();

    this.syncingPromise = run;
    try {
      await run;
      return summary;
    } finally {
      if (this.syncingPromise === run) this.syncingPromise = null;
    }
  }

  private async ensureFolders(): Promise<{ rootId: string; devicesId: string; ownOpsId: string }> {
    if (this.rootFolderId) {
      const existing = await this.client.verifyFolderAccess(this.rootFolderId);
      if (!existing) this.rootFolderId = null;
    }
    if (!this.rootFolderId) {
      this.rootFolderId = await this.client.ensureFolder(GDRIVE_ROOT_FOLDER_NAME);
      this.onFolderResolved?.(this.rootFolderId);
    }
    this.destinationKey = this.computeDestinationKey(this.accountEmail, this.rootFolderId);
    if (!this.devicesFolderId) {
      this.devicesFolderId = await this.client.ensureFolder('devices', this.rootFolderId);
    }
    if (!this.ownOpsFolderId) {
      const ownDeviceFolderId = await this.client.ensureFolder(this.deviceId, this.devicesFolderId);
      const manifest = await this.client.findFile('device.json', ownDeviceFolderId);
      if (!manifest) {
        await this.client.uploadFile({
          name: 'device.json',
          parentId: ownDeviceFolderId,
          mimeType: 'application/json',
          body: JSON.stringify({
            deviceId: this.deviceId,
            deviceName: this.deviceName,
            createdAt: new Date(this.now()).toISOString(),
          }),
        });
      }
      this.ownOpsFolderId = await this.client.ensureFolder('ops', ownDeviceFolderId);
    }
    return {
      rootId: this.rootFolderId,
      devicesId: this.devicesFolderId,
      ownOpsId: this.ownOpsFolderId,
    };
  }

  /**
   * Resolve the next monotonic batch sequence for this device, advancing past
   * both local `sync_state` and any already-published files on Drive so
   * restoring an older snapshot or retrying an interrupted upload never
   * reuses a consumed batch number.
   */
  private batchSeqStateKey(destKey: string): string {
    return `gdrive_push_batch_seq:${destKey}`;
  }

  private async nextPushBatchSeq(ownOpsId: string, destKey: string): Promise<bigint> {
    if (this.highestPublishedBatchSeq === null) {
      const seqKey = this.batchSeqStateKey(destKey);
      const row = this.db.prepare(`SELECT v FROM sync_state WHERE k = ?`).get(seqKey) as { v: string } | undefined;
      let floor = row ? BigInt(assertCanonicalDecimal(row.v)) : 0n;
      const remoteFiles = await this.client.listFiles(ownOpsId, { filesOnly: true, namePrefix: OPS_FILE_PREFIX });
      for (const file of remoteFiles) {
        const remoteSeq = parseBatchSeqFromFilename(file.name);
        if (remoteSeq !== null && remoteSeq > floor) floor = remoteSeq;
      }
      this.highestPublishedBatchSeq = floor;
    }
    const next = this.highestPublishedBatchSeq + 1n;
    this.highestPublishedBatchSeq = next;
    return next;
  }

  private async pushPendingBatches(): Promise<number> {
    const { ownOpsId } = await this.ensureFolders();
    const destKey = this.activeDestinationKey();
    let totalPushed = 0;
    while (!this.stopped) {
      const ops: CanonicalWireOp[] = [];
      const stampedRows: PendingRowMeta[] = [];
      const ackedMutationIds: string[] = [];

      const mutations = this.db.prepare(`
        SELECT CAST(id AS TEXT) AS id, op_uuid, CAST(rev AS TEXT) AS rev,
               body, canonical_body, operation_sha256
        FROM sync_outbox ORDER BY id LIMIT ?
      `).all(this.batchSize) as MutationRow[];

      for (const row of mutations) {
        try {
          if (row.canonical_body && row.operation_sha256) {
            const wire = { body: row.canonical_body, operation_sha256: row.operation_sha256 };
            parseCanonicalOperation(wire);
            ops.push(wire);
          } else {
            const parsed = JSON.parse(row.body) as CanonicalMutation & { target?: Record<string, unknown> };
            if (parsed.op === 'set_prompt_session' && parsed.target && parsed.target.origin_device_id == null) {
              parsed.target.origin_device_id = this.deviceId;
            }
            const wire = buildMutationOperation({
              originDeviceId: this.deviceId,
              mutationId: row.op_uuid,
              entityRev: row.rev,
              mutation: parsed,
            });
            ops.push(wire);
          }
          ackedMutationIds.push(row.id);
        } catch (error) {
          logger.warn('GDRIVE', 'Skipped invalid sync_outbox mutation during Drive push', { mutationId: row.id },
            error instanceof Error ? error : new Error(String(error)));
          ackedMutationIds.push(row.id);
        }
      }

      const remainingBudget = Math.max(1, this.batchSize - ops.length);
      for (const spec of this.contentKinds) {
        if (ops.length >= this.batchSize) break;
        const limit = Math.max(1, remainingBudget - (ops.length - mutations.length));
        const selectSql = this.buildDriveSelectSql(spec);
        const rows = this.db.prepare(selectSql).all(
          ...(spec.kind === 'work_state' ? [destKey, spec.kind, 1, limit] : [destKey, spec.kind, limit]),
        ) as Array<{ id: string; sync_rev: string } & Record<string, unknown>>;
        for (const row of rows) {
          const id = assertCanonicalDecimal(row.id);
          const rev = assertCanonicalDecimal(row.sync_rev, { positive: true });
          try {
            const wire = buildContentOperation({
              kind: spec.kind,
              originDeviceId: this.deviceId,
              originLocalId: id,
              entityRev: rev,
              payload: spec.toBody(row),
            });
            ops.push(wire);
            stampedRows.push({ kind: spec.kind, originLocalId: id, syncRev: rev });
          } catch (error) {
            logger.warn('GDRIVE', 'Marked unserializable row as excluded from Drive push', {
              kind: spec.kind,
              originLocalId: id,
            }, error instanceof Error ? error : new Error(String(error)));
            this.db.prepare(`
              INSERT INTO gdrive_destination_state (destination_key, kind, local_id, synced_rev)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(destination_key, kind, local_id) DO UPDATE SET synced_rev = excluded.synced_rev
            `).run(destKey, spec.kind, id, rev);
          }
        }
      }

      if (ops.length === 0) break;
      if (this.stopped) break;

      const batchSeq = await this.nextPushBatchSeq(ownOpsId, destKey);
      const batchDoc: DriveOpBatchFile = {
        version: 1,
        deviceId: this.deviceId,
        batchSeq: batchSeq.toString(10),
        createdAt: new Date(this.now()).toISOString(),
        ops,
      };
      const fileName = `${OPS_FILE_PREFIX}${batchSeq.toString(10).padStart(10, '0')}-${randomUUID().slice(0, 8)}.json.gz`;
      await this.client.uploadFile({
        name: fileName,
        parentId: ownOpsId,
        mimeType: 'application/gzip',
        body: gzipSync(Buffer.from(JSON.stringify(batchDoc), 'utf8')),
        appProperties: {
          deviceId: this.deviceId,
          batchSeq: batchSeq.toString(10),
          opCount: String(ops.length),
        },
      });
      if (this.stopped) break;

      const stampNow = this.now();
      const seqKey = this.batchSeqStateKey(destKey);
      this.db.transaction(() => {
        this.db.prepare(`
          INSERT INTO sync_state (k, v) VALUES (?, ?)
          ON CONFLICT(k) DO UPDATE SET v = excluded.v
        `).run(seqKey, batchSeq.toString(10));
        for (const id of ackedMutationIds) {
          this.db.prepare('DELETE FROM sync_outbox WHERE id = ?').run(id);
        }
        const upsertDest = this.db.prepare(`
          INSERT INTO gdrive_destination_state (destination_key, kind, local_id, synced_rev)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(destination_key, kind, local_id) DO UPDATE SET synced_rev = excluded.synced_rev
        `);
        for (const item of stampedRows) {
          upsertDest.run(destKey, item.kind, item.originLocalId, item.syncRev);
        }
      }).immediate();

      totalPushed += ops.length;
      this.lastPushAt = stampNow;
    }
    return totalPushed;
  }

  private async pullRemoteDevices(): Promise<number> {
    const { devicesId } = await this.ensureFolders();
    const destKey = this.activeDestinationKey();
    const deviceFolders = await this.client.listFiles(devicesId, { foldersOnly: true });
    let totalPulled = 0;

    for (const deviceFolder of deviceFolders) {
      if (this.stopped) break;
      const remoteDeviceId = deviceFolder.name;
      if (!remoteDeviceId || remoteDeviceId === this.deviceId) continue;

      const opsFolder = await this.client.findFile('ops', deviceFolder.id);
      if (!opsFolder) continue;

      const cursorKey = `gdrive_cursor:${destKey}:${remoteDeviceId}`;
      const syncApply = new SyncApply(this.db, {
        deviceId: this.deviceId,
        cursorKey,
        onSearchDocumentsChanged: this.onSearchDocumentsChanged,
        now: this.now,
      });
      const currentOpCursor = BigInt(syncApply.getCursor());
      const currentBatchFloor = currentOpCursor / BATCH_SEQ_MULTIPLIER;

      const files = await this.client.listFiles(opsFolder.id, { filesOnly: true, namePrefix: OPS_FILE_PREFIX });
      const pendingFiles = files
        .map(file => ({ file, batchSeq: parseBatchSeqFromFilename(file.name) }))
        .filter((entry): entry is { file: typeof files[number]; batchSeq: bigint } =>
          entry.batchSeq !== null && entry.batchSeq > currentBatchFloor,
        )
        .sort((a, b) => (a.batchSeq < b.batchSeq ? -1 : a.batchSeq > b.batchSeq ? 1 : 0));

      for (const { file, batchSeq } of pendingFiles) {
        if (this.stopped) break;
        const raw = await this.client.downloadFile(file.id);
        const jsonText = file.name.endsWith('.gz') || (raw[0] === 0x1f && raw[1] === 0x8b)
          ? gunzipSync(raw).toString('utf8')
          : raw.toString('utf8');
        const batch = JSON.parse(jsonText) as Partial<DriveOpBatchFile>;
        if (!Array.isArray(batch.ops)) continue;

        const syncOps: SyncOp[] = batch.ops.map((wireOp, index) => {
          const parsed = parseCanonicalOperation(wireOp);
          const seq = (batchSeq * BATCH_SEQ_MULTIPLIER + BigInt(index + 1)).toString(10);
          return {
            seq,
            kind: parsed.kind,
            origin_device: parsed.origin_device_id,
            origin_id: parsed.origin_local_id ?? parsed.id.slice('mutation:'.length),
            rev: parsed.entity_rev,
            body: JSON.stringify(parsed.kind === 'mutation' ? parsed.mutation : localPayload(parsed.payload)),
            server_ts: Date.parse(batch.createdAt ?? '') || this.now(),
            entity_id: parsed.id,
            entity_rev: parsed.entity_rev,
            operation_sha256: wireOp.operation_sha256,
            deleted: parsed.deleted,
            deleted_at: parsed.deleted_at,
          };
        });

        const applied = syncApply.applyOps(syncOps, { requireContiguous: false });
        totalPulled += applied.applied;
        this.lastPullAt = this.now();
      }
    }
    return totalPulled;
  }

  createMediaReplicaReader(): MediaReplicaReader {
    return {
      describe: async (attachmentId: string): Promise<CloudCallOutcome<CloudMediaDescriptor>> => {
        try {
          const mediaRoot = await this.ensureMediaFolder();
          const itemFolder = await this.client.findFile(attachmentId, mediaRoot);
          if (!itemFolder) return { kind: 'retry', code: 'media_not_ready' };
          const manifestFile = await this.client.findFile('manifest.json', itemFolder.id);
          if (!manifestFile) return { kind: 'retry', code: 'media_not_ready' };
          const raw = await this.client.downloadFile(manifestFile.id);
          const parsed = JSON.parse(raw.toString('utf8')) as {
            id?: unknown;
            recipe?: unknown;
            encoder?: unknown;
            encoderVersion?: unknown;
            viewer?: VariantMetadata | null;
            llm?: VariantMetadata | null;
          };
          const viewer = parsed.viewer ?? null;
          const llm = parsed.llm ?? null;
          const encoder = typeof parsed.encoder === 'string'
            ? parsed.encoder
            : typeof parsed.encoderVersion === 'string'
              ? parsed.encoderVersion
              : '';
          if (parsed.id !== attachmentId || typeof parsed.recipe !== 'string' || !encoder || !viewer || !llm) {
            return { kind: 'final', code: 'invalid_manifest' };
          }
          return {
            kind: 'ok',
            value: {
              id: attachmentId,
              state: 'ready',
              recipe: parsed.recipe as MediaProvenance['recipe'],
              encoder,
              viewer,
              llm,
            },
          };
        } catch (error) {
          if (error instanceof GDriveAuthError) return { kind: 'pause', code: 'unauthorized_owner', delayMs: 3_600_000 };
          return { kind: 'retry', code: 'storage_unavailable' };
        }
      },
      readVariant: async (
        attachmentId: string,
        variant: 'viewer' | 'llm',
        expected: VariantMetadata,
      ): Promise<CloudCallOutcome<Buffer>> => {
        try {
          const mediaRoot = await this.ensureMediaFolder();
          const itemFolder = await this.client.findFile(attachmentId, mediaRoot);
          if (!itemFolder) return { kind: 'retry', code: 'media_not_ready' };
          const primaryName = `${variant}.webp`;
          const variantFile = (await this.client.findFile(primaryName, itemFolder.id))
            ?? (variant === 'viewer' ? await this.client.findFile('canonical.webp', itemFolder.id) : null);
          if (!variantFile) return { kind: 'retry', code: 'media_not_ready' };
          const bytes = await this.client.downloadFile(variantFile.id);
          if (bytes.length !== expected.byteLength || createHash('sha256').update(bytes).digest('hex') !== expected.sha256) {
            return { kind: 'final', code: 'checksum_mismatch' };
          }
          return { kind: 'ok', value: bytes };
        } catch (error) {
          if (error instanceof GDriveAuthError) return { kind: 'pause', code: 'unauthorized_owner', delayMs: 3_600_000 };
          return { kind: 'retry', code: 'storage_unavailable' };
        }
      },
    };
  }

  private async ensureMediaFolder(): Promise<string> {
    const { rootId } = await this.ensureFolders();
    if (!this.mediaFolderId) {
      this.mediaFolderId = await this.client.ensureFolder('media', rootId);
    }
    return this.mediaFolderId;
  }

  private async pushPendingMedia(): Promise<number> {
    if (!this.mediaStore || !this.mediaUploadsEnabled()) return 0;
    const mediaFolderId = await this.ensureMediaFolder();
    const mediaKeyPrefix = `gdrive_media:${this.activeDestinationKey()}:`;
    const rows = this.db.prepare(`
      SELECT ma.id, ma.recipe, ma.encoder_version, ma.variants
      FROM media_attachments ma
      WHERE ma.state = 'ready' AND ma.origin = 'native'
        AND NOT EXISTS (
          SELECT 1 FROM sync_state ss WHERE ss.k = ? || ma.id
        )
      LIMIT 16
    `).all(mediaKeyPrefix) as Array<{ id: string; recipe: string; encoder_version: string | null; variants: string | null }>;
    if (rows.length === 0) return 0;

    let uploaded = 0;
    for (const row of rows) {
      if (this.stopped) break;
      try {
        const parsedVariants = row.variants
          ? (JSON.parse(row.variants) as { viewer?: VariantMetadata; llm?: VariantMetadata })
          : {};
        if (!parsedVariants.viewer || !parsedVariants.llm || !row.encoder_version) continue;

        const viewerBytes = await this.mediaStore.readVariant(row.id, 'viewer');
        const llmBytes = await this.mediaStore.readVariant(row.id, 'llm');
        const folderId = await this.client.ensureFolder(row.id, mediaFolderId);
        await this.client.uploadFile({
          name: 'viewer.webp',
          parentId: folderId,
          mimeType: 'image/webp',
          body: viewerBytes,
        });
        await this.client.uploadFile({
          name: 'llm.webp',
          parentId: folderId,
          mimeType: 'image/webp',
          body: llmBytes,
        });
        await this.client.uploadFile({
          name: 'manifest.json',
          parentId: folderId,
          mimeType: 'application/json',
          body: JSON.stringify({
            version: 1,
            id: row.id,
            recipe: row.recipe,
            encoder: row.encoder_version,
            viewer: parsedVariants.viewer,
            llm: parsedVariants.llm,
          }),
        });
        this.db.prepare(`
          INSERT INTO sync_state (k, v) VALUES (?, ?)
          ON CONFLICT(k) DO UPDATE SET v = excluded.v
        `).run(`${mediaKeyPrefix}${row.id}`, String(this.now()));
        uploaded++;
      } catch (error) {
        logger.warn('GDRIVE', 'Media upload to Google Drive skipped', { attachmentId: row.id },
          error instanceof Error ? error : new Error(String(error)));
      }
    }
    return uploaded;
  }

  private schedulePoll(delayMs: number): void {
    if (this.stopped || this.state === 'paused') return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.pollTick();
    }, delayMs);
    this.pollTimer.unref?.();
  }

  private async pollTick(): Promise<void> {
    if (this.stopped) return;
    if (this.state !== 'paused') {
      try {
        await this.syncNow();
      } catch {
        // Error state already recorded in syncNow()
      }
    }
    if (!this.stopped && this.state !== 'paused') {
      this.schedulePoll(this.pollIntervalMs);
    }
  }
}
