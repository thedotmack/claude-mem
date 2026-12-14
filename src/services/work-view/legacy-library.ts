import { trustedLiveOwnerPrompt } from './live-feed-owner-prompt.js';
import { libraryPromptCoversEvent } from './library-prompt-grant.js';
import { REQUEST_BINDING_REASONS } from '../../shared/delivery-inspection.js';
import { requestTextHash } from './delivery-criteria.js';
import { isMediaErrorCode } from '../../shared/media-contract.js';
import { libraryFailureReason } from '../../shared/library-outputs.js';
import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { extname } from 'node:path';
import { FEED_ASSET_TYPES, type FeedAsset, type FeedAssetType } from '../../shared/work-feed.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { indexLibraryReferences } from '../sqlite/library-references.js';
import { stableEvidenceRef } from './shared-projection.mjs';
import { isFeedEvidenceRef, isWorkFeedValue, isFeedAssetTitle, isFeedProjectId, isFeedAgentId, WORK_FEED_MAX_EVIDENCE } from './work-feed-schema.js';
import { decodeFeedCursor, encodeFeedCursor, feedRecordTime, type FeedFilters, type FeedIndexRecord, type FeedIndexOptions, type FeedPage } from './feed-index-query.js';

type AssetRecord = Extract<FeedIndexRecord, { kind: 'feed-asset' }>;
interface SourceRef {
  asset_id: string; origin: string; source_event: string; output_slot: string; version: string; event_at: number;
  deliverable_id: number | null; attachment_id: string | null;
}

function sourceIndexReady(db: Database, deviceId: string): boolean {
  if (!deviceId || !db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_source_refs'").get()) return false;
  indexLibraryReferences(db,deviceId);
  return true;
}

function baseValue(row: SourceRef): FeedAsset {
  return {
    id: row.asset_id, originDeviceId: row.origin, sourceEventId: row.source_event, outputSlot: row.output_slot,
    version: row.version, eventAt: row.event_at, title: 'Captured file', assetType: 'other', availability: 'origin-only',
    provenance: [], inspectionRefs: [], scopes: { projectIds: [], agentIds: [], focusIds: [], instructionIds: [], personIds: [] },
  };
}

function classify(kind: string, source: string | null): FeedAssetType {
  if (extname(source ?? '').toLowerCase() === '.pdf') return 'pdf';
  if (kind === 'deck') return 'slides';
  if (kind === 'page') return 'web';
  return FEED_ASSET_TYPES.find(type => type === kind) ?? 'other';
}

// No file access. The bucket row says which device captured the bytes. Its
// existing detail route checks the actual file again when someone opens it.
function deliverable(db: Database, row: SourceRef, options: FeedIndexOptions): FeedAsset | null {
  const file = db.query<{
    title: string; kind: string; source_path: string | null; sha256: string | null;
    project: string; agent_id: string | null; unavailable_reason: FeedAsset['availability'] | null; sessionId: number | null; cwd: string | null; prompt: string | null;
  },[number]>(`SELECT d.title,d.kind,d.source_path,d.sha256,d.project,d.agent_id,d.unavailable_reason,s.id AS sessionId,s.cwd,
      (SELECT u.prompt_text FROM user_prompts u WHERE u.session_db_id=s.id AND u.created_at_epoch<=d.occurred_at_epoch
       ORDER BY u.prompt_number DESC LIMIT 1) AS prompt
    FROM deliverables d LEFT JOIN sdk_sessions s ON s.platform_source=d.platform_source AND s.content_session_id=d.content_session_id
    WHERE d.id=? AND NOT EXISTS (SELECT 1 FROM deleted_content_sessions x
      WHERE x.platform_source=d.platform_source AND x.content_session_id=d.content_session_id AND d.occurred_at_epoch<=x.deleted_at_epoch_ms)
    AND NOT EXISTS (SELECT 1 FROM private_prompt_turns p WHERE p.session_db_id=s.id AND p.created_at_epoch<=d.occurred_at_epoch
      AND p.prompt_number>=coalesce((SELECT max(u.prompt_number) FROM user_prompts u WHERE u.session_db_id=s.id
        AND u.created_at_epoch<=d.occurred_at_epoch),0))`).get(row.deliverable_id!);
  if (!file || excluded(file.project, file.cwd, options) || (file.prompt !== null && !stripMemoryTags(file.prompt))) return null;
  const value = baseValue(row);
  // Even user-supplied titles may be source locators. Keep the generic name
  // for path-shaped titles rather than passing components through to replicas.
  if (isFeedAssetTitle(file.title) && !/[\\/]/u.test(file.title) && stripMemoryTags(file.title) === file.title)
    value.title = file.title.trim() || value.title;
  value.assetType = classify(file.kind,file.source_path);
  value.availability = file.unavailable_reason ?? 'origin-only';
  if (value.availability === 'failed') value.failureReason = 'The source could not retain this file.';
  if (file.sha256 && /^[0-9a-f]{64}$/.test(file.sha256)) value.contentHash = file.sha256;
  addScope(value, file.project, file.agent_id);
  const registration = db.query<{prompt_id:number;producer:string;signal:FeedAsset['captureSignal'];failure_code:string|null;
    stored_hash:string|null;recipe:string|null;request_hash:string|null;request_revision:string|null;sync_rev:string|null;
    focus_grant:string|null;live_owner_id:string|null},[number]>(
    `SELECT prompt_id,producer,signal,failure_code,stored_hash,request_hash,request_revision,p.sync_rev,o.focus_grant,p.live_owner_id,
      json_extract(manifest,'$.recipe') AS recipe FROM library_output_details o LEFT JOIN user_prompts p ON p.id=o.prompt_id
      WHERE o.deliverable_id=?`).get(row.deliverable_id!);
  if (!registration?.request_hash || !registration.request_revision) value.requestBindingReason = REQUEST_BINDING_REASONS.missing;
  else if (registration.request_revision !== registration.sync_rev || file.prompt === null || registration.request_hash !== requestTextHash(file.prompt))
    value.requestBindingReason = REQUEST_BINDING_REASONS.changed;
  else value.requestBinding = {requestRevision:registration.request_revision, requestHash:registration.request_hash};
  if (registration) {
    // Imported or delayed prompt boundaries can arrive after the receipt.
    // A read must still resolve the same public request that registered it.
    if (file.sessionId === null || !libraryPromptCoversEvent(db,registration.prompt_id,row.event_at,file.sessionId)) return null;
    const ref = stableEvidenceRef(db,'prompt',registration.prompt_id,options.deviceId);
    if (!isFeedEvidenceRef(ref)) return null;
    value.provenance.push(ref);
    if (!value.requestBindingReason && registration.live_owner_id && registration.live_owner_id === options.readerId
        && isFeedAgentId(registration.live_owner_id)
        && trustedLiveOwnerPrompt(db,registration.prompt_id)) value.scopes.personIds.push(registration.live_owner_id);
    if (registration.focus_grant) {
      const focus = JSON.parse(registration.focus_grant) as {id:string; evidence:FeedAsset['provenance']};
      value.scopes.focusIds.push(focus.id);
      value.provenance.push(...focus.evidence);
    }
    value.producerId = registration.producer;
    if (registration.signal) value.captureSignal = registration.signal;
    if (registration.stored_hash && registration.recipe) {
      value.availability = 'origin-only';
      value.representation = {id:registration.stored_hash,recipe:registration.recipe};
    } else if (isMediaErrorCode(registration.failure_code)) value.failureReason = libraryFailureReason(registration.failure_code);
    else if (value.availability === 'unresolved') value.failureReason = 'The receiver has no verified viewing representation.';
  } else if (file.sessionId !== null) {
    const ref = stableEvidenceRef(db,'session',file.sessionId,options.deviceId);
    if (isFeedEvidenceRef(ref)) value.provenance.push(ref);
    else if (!options.authorizeLocalSession?.(file.sessionId)) return null;
  }
  return value;
}

function excluded(project: string, cwd: string | null, options: FeedIndexOptions): boolean {
  const patterns = options.excludedProjects;
  return Boolean(patterns && (isProjectExcluded(project, patterns) || (cwd && isProjectExcluded(cwd, patterns))));
}

function addScope(value: FeedAsset, project: string, agentId: string | null): void {
  if (isFeedProjectId(project) && !value.scopes.projectIds.includes(project)) value.scopes.projectIds.push(project);
  if (agentId && isFeedAgentId(agentId) && !value.scopes.agentIds.includes(agentId)) value.scopes.agentIds.push(agentId);
}

function observationMedia(db: Database, row: SourceRef, options: FeedIndexOptions): AssetRecord | null {
  const media = db.query<{ state: string; recipe: string; origin: string; upload_state: string; failure_code: string | null },[string]>(
    'SELECT state,recipe,origin,upload_state,failure_code FROM media_attachments WHERE id=? AND state<>\'deleted\'').get(row.attachment_id!);
  if (!media) return null;
  const value = baseValue(row);
  value.title = 'Observation image';
  value.assetType = 'image';
  value.availability = media.state === 'ready' ? (media.origin === 'native' && media.upload_state !== 'uploaded' ? 'origin-only' : 'available')
    : media.state === 'failed' && !(media.origin === 'replica' && media.failure_code === null) ? 'failed' : 'unresolved';
  if (value.availability === 'failed') value.failureReason = 'The image conversion failed on the source device.';
  if (media.state === 'ready') value.representation = { id:row.attachment_id!,recipe:media.recipe };
  const sources = db.prepare<{ id: number; project: string; agent_id: string | null; inspection: string; cwd: string | null },[string]>(`
    SELECT o.id,o.project,o.agent_id,l.inspection,s.cwd FROM observation_media_links l
    JOIN observations o ON o.id=l.observation_id LEFT JOIN sdk_sessions s ON s.memory_session_id=o.memory_session_id
    WHERE l.attachment_id=? ORDER BY l.observation_id`);
  // A reused representation can have more links than fit the bounded wire
  // contract. Check *every* source grant. Return the first bounded set of
  // evidence without suppressing that version or exposing further sources.
  let first: AssetRecord | null = null;
  let chunk = structuredClone(value);
  try {
    for (const source of sources.iterate(row.attachment_id!)) {
      if (excluded(source.project, source.cwd, options)) return null;
      const ref = stableEvidenceRef(db, 'observation', source.id, options.deviceId);
      if (!isFeedEvidenceRef(ref)) return null;
      chunk.provenance.push(ref);
      if (source.inspection === 'inspected') chunk.inspectionRefs.push(ref);
      addScope(chunk, source.project, source.agent_id);
      if (chunk.provenance.length === WORK_FEED_MAX_EVIDENCE) {
        const allowed = authorizedValue(row, chunk, options);
        if (!allowed) return null;
        first ??= allowed;
        chunk = structuredClone(value);
      }
    }
  } finally { sources.finalize(); }
  const eventRoots = db.query<{prompt_id:number;project:string;cwd:string|null},[string]>(`
    SELECT e.library_prompt_id AS prompt_id,s.project,s.cwd FROM media_event_refs m JOIN media_events e ON e.event_key=m.event_key
    JOIN sdk_sessions s ON s.id=e.session_db_id WHERE m.attachment_id=? AND e.state='retained' AND e.library_prompt_id IS NOT NULL`);
  for (const event of eventRoots.iterate(row.attachment_id!)) {
    if (excluded(event.project,event.cwd,options)) return null;
    const ref=stableEvidenceRef(db,'prompt',event.prompt_id,options.deviceId);
    if (!isFeedEvidenceRef(ref)) return null;
    const rooted=structuredClone(value);
    rooted.provenance.push(ref);
    addScope(rooted,event.project,null);
    const allowed=authorizedValue(row,rooted,options);
    if (!allowed) return null;
    if (!first && !chunk.provenance.length) first=allowed;
  }
  if (chunk.provenance.length) {
    const allowed = authorizedValue(row, chunk, options);
    if (!allowed) return null;
    first ??= allowed;
  }
  return first;
}

function authorizedValue(row: SourceRef, value: FeedAsset | null, options: FeedIndexOptions): AssetRecord | null {
  if (!value || !isWorkFeedValue('feed-asset', row.asset_id, value, false, row.origin)) return null;
  const record: AssetRecord = { kind: 'feed-asset', key: row.asset_id, writer: row.origin, revision: '1', value };
  return options.authorize(record) ? record : null;
}

function authorized(db: Database, row: SourceRef, options: FeedIndexOptions): AssetRecord | null {
  return row.attachment_id === null
    ? authorizedValue(row, deliverable(db, row, options), options)
    : observationMedia(db, row, options);
}

export function matchesFeedFilters(db: Database, record: FeedIndexRecord, f: FeedFilters, attachmentId?: string | null): boolean {
  const at = feedRecordTime(record);
  if (record.kind === 'feed-seen' || (f.since !== undefined && at < f.since) || (f.until !== undefined && at > f.until)) return false;
  const scopes = record.value.scopes;
  if (f.hasScope && !scopes[f.hasScope].length) return false;
  const types = [f.type ?? []].flat();
  if (types.length && (record.kind !== 'feed-asset' || !types.includes(record.value.assetType))) return false;
  for (const dimension of ['project','agent','focus','person','instruction'] as const) {
    for (const id of [f[dimension] ?? []].flat()) {
      if (scopes[`${dimension}Ids`].includes(id)) continue;
      // The wire response has bounded evidence. Every attachment link already
      // passed authorization, so search the authoritative joins for later scopes.
      if (record.kind !== 'feed-asset') return false;
      if (attachmentId === undefined) {
        // Only the legacy projection can have authorized attachment links beyond its wire cap.
        attachmentId = db.query<{attachment_id:string|null},[string]>(`
          SELECT r.attachment_id FROM library_source_refs r WHERE r.asset_id=? AND NOT EXISTS
            (SELECT 1 FROM work_feed_heads h WHERE h.kind='feed-asset' AND h.key=r.asset_id)`).get(record.key)?.attachment_id;
      }
      if (!attachmentId) return false;
      const column = dimension === 'project' && isFeedProjectId(id) ? 'project'
        : dimension === 'agent' && isFeedAgentId(id) ? 'agent_id' : null;
      if (!column || !db.query(`SELECT 1 FROM observation_media_links l JOIN observations o ON o.id=l.observation_id
        WHERE l.attachment_id=? AND o.${column}=? LIMIT 1`).get(attachmentId,id)) return false;
    }
  }
  return true;
}

export function getLegacyLibraryRecord(db: Database, options: FeedIndexOptions & {key:string}): AssetRecord | null {
  if (options.kind !== 'feed-asset' || !sourceIndexReady(db,options.deviceId)) return null;
  const row = db.query<SourceRef,[string]>('SELECT * FROM library_source_refs WHERE asset_id=?').get(options.key);
  return row ? authorized(db,row,options) : null;
}

export function listLegacyLibraryRecords(db: Database, options: FeedIndexOptions): FeedPage {
  const limit = options.limit ?? 40;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Invalid Library page size');
  const items: AssetRecord[] = [];
  const before = decodeFeedCursor(options.before);
  if (options.kind !== 'feed-asset' || !sourceIndexReady(db,options.deviceId)) return {items,nextCursor:null};
  const where = ['asset_id IS NOT NULL'], params: SQLQueryBindings[] = [];
  if (options.filters?.id) { where.push('asset_id=?'); params.push(options.filters.id); }
  if (before) { where.push('(event_at,asset_id)<(?,?)'); params.push(before.atEpoch,before.key); }
  if (options.filters?.since !== undefined) { where.push('event_at>=?'); params.push(options.filters.since); }
  if (options.filters?.until !== undefined) { where.push('event_at<=?'); params.push(options.filters.until); }
  const select = db.prepare<SourceRef,SQLQueryBindings[]>(`
    SELECT * FROM library_source_refs WHERE ${where.join(' AND ')} ORDER BY event_at DESC, asset_id DESC`);
  try {
    for (const row of select.iterate(...params)) {
      const item = authorized(db,row,options);
      if (!item || !matchesFeedFilters(db,item,options.filters ?? {},row.attachment_id)) continue;
      if (items.length === limit) {
        const last = items[items.length - 1];
        return {items,nextCursor:encodeFeedCursor(last.value.eventAt,last.key)};
      }
      items.push(item);
    }
  } finally { select.finalize(); }
  return {items,nextCursor:null};
}

export type LibrarySource = { deliverableId: number } | { attachmentId: string };

/** Legacy byte endpoints read the original source under its current grant.
 * A source without a catalog link retains its own existing route policy. */
export function canReadLegacyLibrarySource(db: Database, options: FeedIndexOptions, source: LibrarySource): boolean {
  const by = 'attachmentId' in source ? 'attachment_id' : 'deliverable_id';
  const id = 'attachmentId' in source ? source.attachmentId : source.deliverableId;
  const lookup = db.query<SourceRef, [number | string]>(`SELECT * FROM library_source_refs WHERE ${by}=?`);
  let row = lookup.get(id);
  if (!row) return true;
  if (!row.asset_id) {
    indexLibraryReferences(db, options.deviceId);
    row = lookup.get(id);
  }
  return Boolean(row?.asset_id && authorized(db, row, options));
}

/** After checking the authoritative shared head, the byte/detail route must
 * also authorize the live local linkage in the same database snapshot. */
export function getLegacyLibrarySource(db: Database, options: FeedIndexOptions & {key: string}):
  LibrarySource | null {
  if (!getLegacyLibraryRecord(db, options)) return null;
  const row = db.query<SourceRef, [string]>('SELECT * FROM library_source_refs WHERE asset_id=?').get(options.key);
  if (row?.attachment_id) return { attachmentId: row.attachment_id };
  return row?.deliverable_id ? { deliverableId: row.deliverable_id } : null;
}
