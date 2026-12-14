import type { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import { resolveDeliverablesDir, isInsideDeliverablesDir } from '../../shared/deliverables.js';
import {
  REVIEW_STACK_CARD_KIND,
  REVIEW_STACK_IMAGE_BYTES,
  type ReviewStackCard,
  type ReviewStackImportCard,
} from '../../shared/review-stack.js';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { logger } from '../../utils/logger.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import type { DeliverableRow } from '../sqlite/deliverables.js';
import { readContainedFile, assertNoSymlinks } from '../media/files.js';
import { convertMedia, LOCAL_MAX_SOURCE_BYTES } from '../media/converter.js';
import { MediaError, MEDIA_LIMITS } from '../../shared/media-contract.js';
import { mediaCloudUploadsEnabled } from '../media/cloud.js';
import { isSharedProjectionValue, sharedProjectKey } from './shared-projection.mjs';
import {
  createSharedRecordReader,
  publishSharedRecords,
  type SharedRecordState,
  type SharedRecordReader,
} from './shared-record-store.mjs';
import { sharedRecordKey, SHARED_WORK_MAX_UPDATES } from './shared-records.mjs';
import { prepareReviewStackWrite } from './review-stack.js';
import { WorkFeedReader, type FeedPrincipal } from './feed-reader.js';
import { flushFeedIndex } from './feed-index-projector.js';
import { cardId, focusIdFor } from './review-stack-schema.js';
import { fileKind, localProductId } from './work-product.mjs';

const batchSize = 12;
const previewTypes: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};
const previewType = (path: string) => previewTypes[extname(path).toLowerCase()];
const sharedProject = '__my_work__';

/** Pin the actual bucket and verify each component before offering the existing guarded file route. */
export function safeReviewBucketPath(path: string, root = resolveDeliverablesDir()): string | null {
  if (!isInsideDeliverablesDir(path, root)) return null;
  try {
    if (!lstatSync(root).isDirectory()) return null;
    const pinnedRoot = realpathSync(root);
    const target = join(pinnedRoot, relative(root, path));
    assertNoSymlinks(pinnedRoot, target);
    return lstatSync(target).isFile() ? target : null;
  } catch {
    return null;
  }
}

/** A captured file must be named in the unit its size rounds into, never "1024 KiB" beside "1.0 MiB". */
function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const kib = Math.round(bytes / 1024);
  if (kib < 1024) return `${kib} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function fileCard(key: string, row: DeliverableRow): ReviewStackImportCard {
  // A title or project supplied by a hook may itself be an absolute path. Sync only the captured file's name.
  const name =
    basename(row.source_path.replace(/\\/g, '/'))
      .replace(/[\u0000-\u001f\u007f]/gu, ' ')
      .trim() || 'File';
  const extension = extname(name).slice(1);
  const format = /^[a-z0-9]{1,8}$/i.test(extension) ? extension.toUpperCase() : 'saved';
  const kind = fileKind(row.bucket_path) || (/^(md|txt|rst|markdown)$/i.test(extension) ? 'document' : 'file');
  const size = fileSize(row.bytes);
  const words =
    basename(name, extname(name))
      .split(/[\s_.-]+/u)
      .filter(Boolean)
      .slice(0, 3)
      .join(' ')
      .slice(0, 70)
      .trim() || 'captured';
  const focus = sharedProjectKey(row.project)?.slice(0, 64).trim() || 'My Work';
  const visibleName = stripMemoryTags(name) || 'Captured file';
  const title =
    visibleName === name && stripMemoryTags(words) === words ? `Review ${words} ${kind}` : `Review captured ${kind}`;
  return {
    key,
    title,
    focus: stripMemoryTags(focus).slice(0, 64).trim() || 'My Work',
    what: `This ${format} ${kind} is ${size} and ready for your review.`,
    context: row.declared
      ? 'Your agent attached this file as a deliverable during the session.'
      : 'Your agent created this file outside the source tree during the session.',
    excerpt: visibleName.slice(0, 255),
  };
}

const readers = new WeakMap<Database, { deviceId: string; reader: SharedRecordReader }>();

function stackReader(db: Database, deviceId: string): SharedRecordReader {
  const existing = readers.get(db);
  if (existing?.deviceId === deviceId) return existing.reader;
  const reader = createSharedRecordReader(db, {
    deviceId,
    reviewStack: 'metadata', excludeFeed: true,
    validateValue: isSharedProjectionValue,
  });
  readers.set(db, { deviceId, reader });
  return reader;
}

function cardUpdates(card: ReviewStackImportCard, at: number, state: SharedRecordState) {
  // prepareReviewStackWrite validates and discloses the exact same wire values as a manual import.
  // The local mapping is the transactional receipt for an automatic capture.
  return prepareReviewStackWrite([], 'import', { cards: [card] }, randomUUID(), at, { redactText: stripMemoryTags })
    .updates.filter((update) => update.kind !== 'stack-receipt')
    .map((update) => ({
      ...update,
      expectedHash: state.records.get(sharedRecordKey(update.kind, update.key))?.hash ?? null,
    }));
}

function retainedPreview(store: SessionStore, row: DeliverableRow): string | undefined {
  // Only reuse the same session’s native attachment when its bytes match and its upload policy admits it.
  const match = store.db
    .query<{ id: string }, [string, string, string]>(
      `
    SELECT a.id FROM sdk_sessions s JOIN media_events e ON e.session_db_id=s.id
      JOIN media_event_refs r ON r.event_key=e.event_key JOIN media_attachments a ON a.id=r.attachment_id
    WHERE s.platform_source=? AND s.content_session_id=? AND e.state='retained'
      AND a.state='ready' AND a.origin='native' AND a.upload_state IN ('pending', 'uploaded')
      AND json_extract(a.provenance,'$.source_sha256')=? LIMIT 1`,
    )
    .get(row.platform_source, row.content_session_id, row.sha256);
  if (match && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(match.id)) {
    return `https://cmem.ai/api/work-view/media/${match.id}/llm`;
  }
}

/** Publish fresh source-owned cards in one shared batch, retaining any preexisting user import or tombstone. */
export function publishAutomaticFileCards(
  db: Database,
  deviceId: string,
  inputs: Array<{ card: ReviewStackImportCard; at: number }>,
): { changed: number; keys: string[] } {
  if (!inputs.length) return { changed: 0, keys: [] };
  const reader = stackReader(db, deviceId);
  const state = reader();
  // A prior explicit import or tombstone with this key belongs to its writer. Never claim it for deletion.
  const fresh = inputs.filter(
    ({ card }) =>
      stripMemoryTags(card.key) === card.key &&
      !state.records.has(sharedRecordKey(REVIEW_STACK_CARD_KIND, cardId(card.key))),
  );
  const updates = fresh.flatMap(({ card, at }) => cardUpdates(card, at, state));
  const { changed } = publishSharedRecords(db, {
    deviceId,
    project: sharedProject,
    updates,
    reader,
    readState: state,
    validateValue: isSharedProjectionValue,
  });
  return { changed, keys: fresh.map(({ card }) => card.key) };
}

/** Caller owns the SQLite transaction that recorded these copies. Already admitted rows require just an indexed lookup. */
export function admitDeliverableReviews(store: SessionStore, ids: number[], settings: SettingsDefaults): number {
  const db = store.db;
  const deviceId = store.getLocalSyncDeviceId();
  if (!deviceId) return 0;
  const accepted: Array<{ id: number; card: ReviewStackImportCard; at: number; needsPreview: boolean }> = [];
  for (const id of new Set(ids)) {
    if (db.query('SELECT 1 FROM deliverable_review_files WHERE deliverable_id=?').get(id)) continue;
    const row = store.getDeliverable(id);
    if (!row || !safeReviewBucketPath(row.bucket_path)) continue;
    const productId = localProductId({ kind: 'deliverable', device: deviceId, row: id });
    if (!productId) continue;
    const card = fileCard('auto-file:' + productId, row);
    const image = previewType(row.bucket_path);
    if (image && mediaCloudUploadsEnabled(settings)) {
      const preview = retainedPreview(store, row);
      if (preview) card.preview = preview;
    }
    accepted.push({ id, card, at: row.created_at_epoch, needsPreview: Boolean(image && !card.preview) });
  }
  const { changed, keys } = publishAutomaticFileCards(db, deviceId, accepted);
  const owned = new Set(keys);
  for (const { id, card, needsPreview } of accepted) {
    if (!owned.has(card.key)) continue;
    db.query('INSERT INTO deliverable_review_files (deliverable_id,card_key,preview_due) VALUES (?,?,?)').run(
      id,
      card.key,
      needsPreview ? 0 : null,
    );
  }
  return changed;
}

function eligible(store: SessionStore, row: DeliverableRow, settings: SettingsDefaults) {
  if (store.isBeforeSessionDeletion(row.platform_source, row.content_session_id, row.occurred_at_epoch)) return false;
  const sessionId = store.findSessionDbIdByContentSessionId(row.content_session_id, row.platform_source);
  const { recordedFolder } = store.getRecordedFolderForConversation(row.platform_source, row.content_session_id);
  if (isProjectExcluded(recordedFolder ?? row.project, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) return false;
  if (sessionId === null) return true; // The original capture already passed the turn's privacy check.
  const number = store.getPromptNumberFromUserPrompts(row.content_session_id, sessionId, row.occurred_at_epoch);
  const prompt = store.getUserPrompt(row.content_session_id, number, sessionId);
  return prompt === null || Boolean(stripMemoryTags(prompt).trim());
}

/** A durable cursor bounds migration work across busy workers and restarts. Never runs inference. */
export function backfillDeliverableReviews(store: SessionStore, settings: SettingsDefaults) {
  return store.db
    .transaction(() => {
      const rows = store.db
        .query<DeliverableRow, [number]>(
          `SELECT * FROM deliverables
      WHERE bucket_path IS NOT NULL AND id > COALESCE((SELECT last_id FROM deliverable_review_backfill WHERE singleton=1),0)
      ORDER BY id LIMIT ?`,
        )
        .all(batchSize);
      if (!rows.length) return { more: false, changed: 0 };
      const changed = admitDeliverableReviews(
        store,
        rows.filter((row) => eligible(store, row, settings)).map((row) => row.id),
        settings,
      );
      store.db
        .query(
          'INSERT INTO deliverable_review_backfill VALUES (1,?) ON CONFLICT(singleton) DO UPDATE SET last_id=excluded.last_id',
        )
        .run(rows[rows.length - 1].id);
      return { more: rows.length === batchSize, changed };
    })
    .immediate();
}

/**
 * A Library representation is already an immutable, reviewable version. Let the deck's
 * existing automatic-card reducer store actions by its portable ID. Copying its
 * title or pixels into independent stack rows would bypass prompt revocation.
 */
export function libraryReviewCards(db: Database, principal: FeedPrincipal): ReviewStackCard[] {
  return db.transaction(() => {
    flushFeedIndex(db,principal.deviceId);
    const reader = new WorkFeedReader(db,principal);
    const candidates = db.query<{key:string;localHash:string|null;mime:string|null},[]>(`
      WITH eligible(key) AS (
        SELECT r.asset_id FROM library_output_details o JOIN library_source_refs r ON r.deliverable_id=o.deliverable_id
        WHERE o.stored_hash IS NOT NULL
        UNION
        SELECT h.key FROM work_feed_heads h JOIN work_state_entries s ON s.id=h.source_id
        WHERE h.kind='feed-asset' AND h.deleted=0 AND json_type(json_extract(s.fields,'$.payload'),'$.producerId')='text'
          AND json_type(json_extract(s.fields,'$.payload'),'$.representation')='object'
      )
      SELECT e.key,o.stored_hash AS localHash,json_extract(o.manifest,'$.mimeType') AS mime FROM eligible e
      LEFT JOIN library_source_refs r ON r.asset_id=e.key LEFT JOIN library_output_details o ON o.deliverable_id=r.deliverable_id`);
    const cards: ReviewStackCard[] = [];
    for (const candidate of candidates.iterate()) {
      const item = reader.get('feed-asset',candidate.key);
      if (item?.kind!=='feed-asset' || !item.value.producerId || !item.value.representation) continue;
      const key = 'auto-file:' + item.key;
      const focus = item.value.scopes.projectIds[0] ?? 'My Work';
      const localSource = candidate.localHash===item.value.representation.id
        ? '/api/work-view/feed/assets/'+item.key+'/content?revision='+item.revision : undefined;
      cards.push({id:cardId(key),key,title:item.value.title,focus,focusId:focusIdFor(focus),
        what:'A verified viewing copy is ready for review.',context:'Captured during this request.',
        createdAt:item.value.eventAt,...(localSource && {localSource}),
        ...(localSource && candidate.mime==='image/webp' && {localPreview:localSource})});
    }
    return cards;
  })();
}

export function decorateLocalDeliverableCards(db: Database, cards: ReviewStackCard[]): ReviewStackCard[] {
  return cards.map((card) => {
    if (!card.key.startsWith('auto-file:local_')) return card;
    const row = db
      .query<{ id: number; bucket_path: string; source_path: string }, [string]>(
        `SELECT d.id,d.bucket_path,d.source_path FROM deliverable_review_files f
      JOIN deliverables d ON d.id=f.deliverable_id WHERE f.card_key=?`,
      )
      .get(card.key);
    if (!row) return card;
    // A request can already have contributed a projected URL. Rebuild links from the verified
    // bucket row so redaction, size and file availability apply to both paths.
    const { localSource: _source, localPreview: _preview, ...withoutLocalLinks } = card;
    if (!safeReviewBucketPath(row.bucket_path)) return withoutLocalLinks;
    const filename = basename(row.bucket_path);
    const originalName = basename(row.source_path.replace(/\\/g, '/'));
    if (stripMemoryTags(filename) !== filename || stripMemoryTags(originalName) !== originalName)
      return withoutLocalLinks;
    const localSource = '/api/deliverables/' + row.id + '/' + encodeURIComponent(filename);
    const raster =
      (previewType(filename) || extname(filename).toLowerCase() === '.gif') &&
      (lstatSync(row.bucket_path, { throwIfNoEntry: false })?.size ?? Infinity) <= MEDIA_LIMITS.maxCanonicalBytes;
    return { ...withoutLocalLinks, localSource, ...(raster && { localPreview: localSource }) };
  });
}

/** Session erasure commits portable tombstones before the bucket rows are removed. */
export function eraseDeliverableReviews(store: SessionStore, platform: string, session: string): void {
  const db = store.db,
    deviceId = store.getLocalSyncDeviceId();
  const rows = db
    .query<{ card_key: string }, [string, string, string, string]>(
      `SELECT f.card_key FROM deliverable_review_files f
    JOIN deliverables d ON d.id=f.deliverable_id WHERE d.platform_source=? AND d.content_session_id=?
    UNION SELECT card_key FROM remote_deliverable_reviews WHERE platform_source=? AND content_session_id=?`,
    )
    .all(platform, session, platform, session);
  if (!rows.length || !deviceId) return;
  const ids = new Set(rows.map((row) => cardId(row.card_key)));
  const updates = [...stackReader(db, deviceId)().records.values()]
    .filter(
      (record) =>
        !record.deleted &&
        ((record.kind === 'stack-card' && ids.has(record.key)) ||
          (record.kind === 'stack-part' && ids.has(record.key.split(':', 1)[0]))),
    )
    .map(({ kind, key, hash }) => ({ kind, key, expectedHash: hash, deleted: true }));
  for (let i = 0; i < updates.length; i += SHARED_WORK_MAX_UPDATES) {
    publishSharedRecords(db, {
      deviceId,
      project: sharedProject,
      validateValue: isSharedProjectionValue,
      updates: updates.slice(i, i + SHARED_WORK_MAX_UPDATES),
    });
  }
  db.query(
    `DELETE FROM deliverable_review_files WHERE deliverable_id IN
    (SELECT id FROM deliverables WHERE platform_source=? AND content_session_id=?)`,
  ).run(platform, session);
  db.query('DELETE FROM remote_deliverable_reviews WHERE platform_source=? AND content_session_id=?').run(
    platform,
    session,
  );
}

/** Add one preview without holding a SQLite lock while decoding an image. */
export async function addNextDeliverablePreview(
  store: SessionStore,
  getSettings: () => SettingsDefaults,
  stopped = () => false,
) {
  if (getSettings().CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS !== 'true') return { more: false, changed: 0 };
  const row = store.db
    .query<DeliverableRow & { card_key: string }, [number]>(
      `SELECT d.*, f.card_key FROM deliverable_review_files f
    JOIN deliverables d ON d.id=f.deliverable_id WHERE f.preview_due <= ? ORDER BY f.preview_due,f.deliverable_id LIMIT 1`,
    )
    .get(Date.now());
  if (!row) return { more: false, changed: 0 };
  const mark = (due: number | null) =>
    store.db.query('UPDATE deliverable_review_files SET preview_due=? WHERE deliverable_id=?').run(due, row.id);
  const root = resolveDeliverablesDir(),
    file = safeReviewBucketPath(row.bucket_path, root);
  if (!file || !eligible(store, row, getSettings())) {
    mark(null);
    return { more: true, changed: 0 };
  }
  let data: string;
  try {
    const bytes = readContainedFile(realpathSync(root), file, LOCAL_MAX_SOURCE_BYTES);
    if (createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
      mark(null);
      return { more: true, changed: 0 };
    }
    const converted = await convertMedia(bytes, previewType(file), 'screenshot-v1', {
      maxDimension: 800,
      maxBytes: REVIEW_STACK_IMAGE_BYTES,
    });
    data = 'data:image/webp;base64,' + converted.llm.bytes.toString('base64');
  } catch (error) {
    if (stopped()) return { more: false, changed: 0 };
    // Unsupported files remain useful cards. A temporarily unavailable native decoder gets another chance.
    const transient =
      error instanceof MediaError &&
      ['decoder_unavailable', 'conversion_busy', 'conversion_timeout', 'storage_unavailable'].includes(error.code);
    mark(transient ? Date.now() + 60 * 60_000 : null);
    return { more: true, changed: 0 };
  }
  if (stopped() || getSettings().CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS !== 'true') return { more: false, changed: 0 };
  return store.db
    .transaction(() => {
      if (!store.getDeliverable(row.id) || !eligible(store, row, getSettings())) {
        mark(null);
        return { more: true, changed: 0 };
      }
      const deviceId = store.getLocalSyncDeviceId();
      const reader = stackReader(store.db, deviceId);
      const state = reader();
      const head = state.records.get(sharedRecordKey(REVIEW_STACK_CARD_KIND, cardId(row.card_key)));
      if (!head || head.deleted) {
        mark(null);
        return { more: true, changed: 0 };
      }
      const card = { ...fileCard(row.card_key, row), imageData: data };
      const updates = cardUpdates(card, row.created_at_epoch, state);
      const { changed } = publishSharedRecords(store.db, {
        deviceId,
        project: sharedProject,
        updates,
        reader,
        readState: state,
        validateValue: isSharedProjectionValue,
      });
      mark(null);
      return { more: true, changed };
    })
    .immediate();
}

/** Yield after every bounded batch; the stop callback cancels pending work before closing the worker database. */
export function startDeliverableReviewMaintenance(
  store: SessionStore,
  settings: () => SettingsDefaults,
  notify: () => void,
): () => void {
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;
  async function run() {
    let more = false;
    try {
      const batch = backfillDeliverableReviews(store, settings());
      if (batch.changed) notify();
      more = batch.more;
      const preview = await addNextDeliverablePreview(store, settings, () => closed);
      if (!closed && preview.changed) notify();
      more ||= preview.more;
    } catch (error) {
      if (!closed)
        logger.warn(
          'WORKER',
          'Captured review files will be checked again.',
          {},
          error instanceof Error ? error : undefined,
        );
    }
    if (!closed) schedule(more ? 100 : 30_000);
  }
  function schedule(delay: number) {
    timer = setTimeout(() => {
      void run();
    }, delay);
    timer.unref?.();
  }
  schedule(100);
  return () => {
    closed = true;
    clearTimeout(timer);
  };
}
