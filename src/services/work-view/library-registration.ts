import { canonicalJson } from '../sync/CanonicalContent.js';
import { createHash } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { localLibraryOutputs, type LibraryOutput, type LibraryOutputsPayload } from '../../shared/library-outputs.js';
import { libraryOutputIdentity } from '../../shared/library-output-identity.js';
import { validateLibraryRepresentation } from '../../shared/library-representation.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { SHARED_WORK_MAX_UPDATES } from './shared-records.mjs';
import { WorkFeedReader, type FeedPrincipal } from './feed-reader.js';
import { isFeedAssetTitle, isFeedEvidenceRef } from './work-feed-schema.js';
import { getLegacyLibraryRecord } from './legacy-library.js';
import { publishSharedRecords } from './shared-record-store.mjs';
import { stableEvidenceRef, isSharedProjectionValue } from './shared-projection.mjs';
import { libraryFocusGrant } from './live-feed-intent.js';
import { inspectionPrompt } from './inspection-prompt.js';
import { trustedLiveOwnerPrompt } from './live-feed-owner-prompt.js';
import { requestTextHash } from './delivery-criteria.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';

export interface LibraryPolicy {
  principal: FeedPrincipal; capture: boolean; media: boolean; share: boolean;
}
export function libraryDeviceId(store: SessionStore): string {
  return store.getLocalSyncDeviceId() || store.db.query<{device_id:string},[]>(
    'SELECT device_id FROM library_local_identity WHERE singleton=1').get()!.device_id;
}

function admitted(store: SessionStore, payload: LibraryOutputsPayload, file: LibraryOutput, policy: LibraryPolicy, live = false) {
  const session = payload.contentSessionId;
  const platform = normalizePlatformSource(payload.platformSource);
  if (!policy.capture || store.isBeforeSessionDeletion(platform,session,file.occurredAtEpoch)) return null;
  const sessionId = store.findSessionDbIdByContentSessionId(session,platform);
  if (sessionId === null) return store.isSessionDeleted(platform,session) ? null : 'awaiting';
  const event = libraryOutputIdentity(payload,file,policy.principal.deviceId).sourceEventId;
  if (store.db.query('SELECT 1 FROM library_erased_events WHERE event_digest=?').get(event)) return null;
  // Removing a prompt must never extend the preceding public turn into its time range.
  const erased = store.db.query<{at:number},[number,number]>(`SELECT created_at_epoch AS at FROM library_erased_turns
    WHERE session_db_id=? AND created_at_epoch<=? ORDER BY created_at_epoch DESC LIMIT 1`).get(sessionId,file.occurredAtEpoch);
  if (erased && !store.db.query(`SELECT 1 FROM user_prompts WHERE session_db_id=? AND created_at_epoch>? AND created_at_epoch<=?`)
    .get(sessionId,erased.at,file.occurredAtEpoch)) return null;
  const number = store.getPromptNumberFromUserPrompts(session,sessionId,file.occurredAtEpoch);
  if (!number) return 'awaiting';
  const prompt = store.db.query<{id:number; project:string},[number,number]>(`
    SELECT p.id,s.project FROM user_prompts p JOIN sdk_sessions s ON s.id=p.session_db_id
    WHERE p.session_db_id=? AND p.prompt_number=? AND length(trim(p.prompt_text))>0`).get(sessionId,number);
  if (payload.requestStartedAtEpoch !== undefined) {
    const at = payload.requestStartedAtEpoch;
    const matches = store.db.query<{id:number},[number,number]>(
      'SELECT id FROM user_prompts WHERE session_db_id=? AND created_at_epoch=? LIMIT 2').all(sessionId,at);
    if (matches.length !== 1 || matches[0].id !== prompt?.id ||
        store.db.query('SELECT 1 FROM private_prompt_turns WHERE session_db_id=? AND created_at_epoch=?').get(sessionId,at)) return null;
  }
  if (payload.requestNativeId && (!prompt || !store.db.query('SELECT 1 FROM user_prompts WHERE id=? AND native_prompt_id=?').get(prompt.id,payload.requestNativeId))) return null;
  if (!prompt) return null; // A recorded private turn has no user_prompts row.
  if (live && payload.inspectionBinding && !inspectionPrompt(store.db,prompt.id,payload.inspectionBinding)) return null;
  const reader = new WorkFeedReader(store.db,policy.principal);
  const ref = stableEvidenceRef(store.db,'prompt',prompt.id,policy.principal.deviceId);
  return isFeedEvidenceRef(ref) && reader.evidence(ref,false) ? {platform,sessionId,prompt,reader} : null;
}

function publish(db: Database, key: string, reader: WorkFeedReader, policy: LibraryPolicy) {
  if (!policy.share) return;
  // A redelivered receipt may run after an account switch. Its local capture
  // survives, but that account cannot publish or replace the submitter's asset.
  const submitter = db.query<{live_owner_id:string|null},[string]>(`SELECT p.live_owner_id
    FROM library_source_refs r JOIN library_output_details o ON o.deliverable_id=r.deliverable_id
    JOIN user_prompts p ON p.id=o.prompt_id WHERE r.asset_id=? AND o.request_hash IS NOT NULL`).get(key);
  if (submitter?.live_owner_id && submitter.live_owner_id !== policy.principal.readerId) return;
  const record = getLegacyLibraryRecord(db,{...reader.options('feed-asset'),key});
  if (record && record.writer===policy.principal.deviceId && record.value.provenance.length) {
    const current = reader.get('feed-asset',key);
    if (!record.value.requestBindingReason && current?.kind==='feed-asset' && current.value.inspection &&
        current.value.representation?.id===record.value.representation?.id) record.value.inspection=current.value.inspection;
    publishSharedRecords(db,{deviceId:policy.principal.deviceId,
    project:'__my_work__',validateValue:isSharedProjectionValue,updates:[{kind:'feed-asset',key,value:record.value}]});
  }
}

/** A receipt admits metadata only. A producer's availability or hash claim never
 * grants access to a prior blob, including a byte-identical file in another session. */
export function registerLibraryOutputs(store: SessionStore, payload: LibraryOutputsPayload, policy: LibraryPolicy, live = false) {
  const db = store.db;
  const result = {registered:0,awaiting:false};
  if (!localLibraryOutputs.safeParse(payload).success) return result;
  return db.transaction(() => {
    let focusGrant: string | null | undefined;
    for (const file of payload.files) {
      const grant = admitted(store,payload,file,policy,live);
      if (grant === 'awaiting') { result.awaiting=true; continue; }
      if (!grant) continue;
      const identity = libraryOutputIdentity(payload,file,policy.principal.deviceId);
      const title = isFeedAssetTitle(file.name) && stripMemoryTags(file.name)===file.name ? file.name : 'Captured file';
      const status = file.representation || file.availability==='available' ? 'unresolved' : file.availability;
      const at = Date.now();
      db.query(`INSERT INTO deliverables (platform_source,content_session_id,source_event_id,output_slot,asset_version,
          project,agent_id,title,kind,source_path,sha256,unavailable_reason,declared,occurred_at_epoch,created_at,created_at_epoch)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(grant.platform,payload.contentSessionId,
          identity.sourceEventId,identity.outputSlot,identity.version,grant.prompt.project,payload.agentId ?? null,title,file.assetType,
          file.sourcePath ?? null,file.contentHash ?? null,status,Number(file.declared),file.occurredAtEpoch,new Date(at).toISOString(),at);
      const existing=db.query<{id:number;sha256:string|null;occurred_at_epoch:number;title:string},[string,string,string,string,string]>(`
        SELECT id,sha256,occurred_at_epoch,title FROM deliverables WHERE platform_source=? AND content_session_id=?
        AND source_event_id=? AND output_slot=? AND asset_version=?`).get(grant.platform,payload.contentSessionId,
          identity.sourceEventId,identity.outputSlot,identity.version)!;
      if (existing.sha256 && file.contentHash && existing.sha256 !== file.contentHash) continue;
      const owner = (payload.requestNativeId || payload.requestStartedAtEpoch) && (trustedLiveOwnerPrompt(db,grant.prompt.id)
        ?? (payload.inspectionBinding && inspectionPrompt(db,grant.prompt.id,payload.inspectionBinding)));
      const pin = owner && db.query<{sync_rev:string;native_prompt_hash:string|null},[number]>(
        'SELECT sync_rev,native_prompt_hash FROM user_prompts WHERE id=?').get(owner.id);
      const digest = owner ? requestTextHash(owner.text) : null;
      const bound = existing.title===title && existing.occurred_at_epoch===file.occurredAtEpoch && pin && pin.sync_rev==='1' && (!pin.native_prompt_hash || pin.native_prompt_hash===digest);
      const manifest = file.representation ? canonicalJson(file.representation) : null;
      if (focusGrant === undefined) {
        const focus = libraryFocusGrant(db,policy.principal,grant.reader,grant.sessionId);
        focusGrant = focus ? canonicalJson(focus) : null;
      }
      db.query(`INSERT INTO library_output_details (deliverable_id,prompt_id,producer,signal,published_url,failure_code,manifest,request_revision,request_hash,focus_grant)
        VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(deliverable_id) DO UPDATE SET
          published_url=coalesce(library_output_details.published_url,excluded.published_url),
          manifest=coalesce(library_output_details.manifest,excluded.manifest),
          request_revision=coalesce(library_output_details.request_revision,
            CASE WHEN ? AND library_output_details.stored_hash IS NULL THEN excluded.request_revision END),
          request_hash=coalesce(library_output_details.request_hash,
            CASE WHEN ? AND library_output_details.stored_hash IS NULL THEN excluded.request_hash END),
          failure_code=coalesce(excluded.failure_code,library_output_details.failure_code)
        WHERE library_output_details.prompt_id=excluded.prompt_id
          AND library_output_details.producer=excluded.producer AND library_output_details.signal IS excluded.signal
          AND (excluded.manifest IS NULL OR library_output_details.manifest IS NULL OR library_output_details.manifest=excluded.manifest)`).run(existing.id,grant.prompt.id,payload.originDeviceId,
          file.signal ?? null,file.publishedUrl ?? null,file.failureCode ?? null,manifest,bound ? pin.sync_rev : null,bound ? digest : null,focusGrant,Number(live),Number(live));
      const details = db.query<{prompt_id:number;stored_hash:string|null;manifest:string|null},[number]>(
        'SELECT prompt_id,stored_hash,manifest FROM library_output_details WHERE deliverable_id=?').get(existing.id)!;
      if (details.prompt_id !== grant.prompt.id || (manifest && details.manifest !== manifest)) continue;
      db.query(`UPDATE deliverables SET source_path=coalesce(source_path,?),sha256=coalesce(sha256,?),
        unavailable_reason=CASE WHEN ? IS NOT NULL THEN NULL WHEN ? IS NULL THEN unavailable_reason ELSE ? END
        WHERE id=?`).run(file.sourcePath ?? null,file.contentHash ?? null,details.stored_hash,file.failureCode ?? null,status,existing.id);
      db.query(`UPDATE library_source_refs SET asset_id=?,origin=?,source_event=?,output_slot=?,version=?,event_at=?
        WHERE deliverable_id=? AND asset_id IS NULL`).run(identity.id,identity.originDeviceId,identity.sourceEventId,
          identity.outputSlot,identity.version,existing.occurred_at_epoch,existing.id);
      const saved = db.query<{asset_id:string},[number]>('SELECT asset_id FROM library_source_refs WHERE deliverable_id=?').get(existing.id)!;
      publish(db,saved.asset_id,grant.reader,policy);
      result.registered++;
    }
    return result;
  }).immediate();
}

/** A second caller may know the public file identity and timestamp. Only the
 * producer holding the submit receipt can complete that pinned inspection. */
export function acceptsLiveInspectionProof(store: SessionStore, id: number, binding?: string): boolean {
  const request = store.db.query<{prompt_id:number},[number]>(`SELECT o.prompt_id
    FROM library_output_details o JOIN library_inspection_requests i ON i.prompt_id=o.prompt_id
    WHERE o.deliverable_id=? AND o.request_hash IS NOT NULL`).get(id);
  return !request || (!!binding && !!inspectionPrompt(store.db,request.prompt_id,binding));
}

export function libraryUploadTarget(store: SessionStore,payload: LibraryOutputsPayload,policy: LibraryPolicy) {
  const file = payload.files[0];
  if (!policy.media || payload.files.length !== 1 || !file.representation || file.representation.sha256===file.contentHash) return null;
  const grant = admitted(store,payload,file,policy,true);
  if (!grant || grant === 'awaiting') return null;
  const identity = libraryOutputIdentity(payload,file,policy.principal.deviceId);
  const row = store.db.query<{id:number;asset_id:string;stored_hash:string|null;manifest:string},[string,string,string,string,string,number,string]>(`
    SELECT d.id,r.asset_id,o.stored_hash,o.manifest FROM library_source_refs r JOIN deliverables d ON d.id=r.deliverable_id
    JOIN library_output_details o ON o.deliverable_id=d.id WHERE d.platform_source=? AND d.content_session_id=?
    AND d.source_event_id=? AND d.output_slot=? AND d.asset_version=? AND o.prompt_id=? AND d.sha256=?`)
    .get(grant.platform,payload.contentSessionId,identity.sourceEventId,identity.outputSlot,identity.version,grant.prompt.id,file.contentHash ?? '');
  if (!row || row.manifest !== canonicalJson(file.representation) || !grant.reader.get('feed-asset',row.asset_id)
      || !acceptsLiveInspectionProof(store,row.id,payload.inspectionBinding)) return null;
  return {row,key:row.asset_id,reader:grant.reader,manifest:file.representation};
}

export function attachLibraryRepresentation(store: SessionStore,payload: LibraryOutputsPayload,bytes:Buffer,policy: LibraryPolicy) {
  return store.db.transaction(() => {
    const target = libraryUploadTarget(store,payload,policy);
    if (!target || bytes.length !== target.manifest.bytes || createHash('sha256').update(bytes).digest('hex') !== target.manifest.sha256
        || !validateLibraryRepresentation(bytes,target.manifest)) return null;
    if (target.row.stored_hash) return {id:target.row.id,inserted:false};
    store.db.query('INSERT OR IGNORE INTO library_representations (sha256,content) VALUES(?,?)').run(target.manifest.sha256,bytes);
    store.db.query('UPDATE library_output_details SET stored_hash=?,failure_code=NULL WHERE deliverable_id=?')
      .run(target.manifest.sha256,target.row.id);
    store.db.query('UPDATE deliverables SET unavailable_reason=NULL WHERE id=?').run(target.row.id);
    publish(store.db,target.key,target.reader,policy);
    return {id:target.row.id,inserted:true};
  }).immediate();
}

/** Run with the originating prompt deletion. Readers on a replica also require
 * that same prompt, so either the evidence tombstone or asset tombstone closes access. */
export function withdrawLibraryPrompt(store:SessionStore, promptId:string) {
  const deviceId = store.getLocalSyncDeviceId();
  if (!deviceId) return;
  const rows = store.db.query<{key:string},[string,string]>(`SELECT h.key FROM library_output_details o
    JOIN library_source_refs r ON r.deliverable_id=o.deliverable_id JOIN work_feed_heads h ON h.key=r.asset_id
    WHERE o.prompt_id=? AND h.kind='feed-asset' AND h.writer=? AND h.deleted=0`).all(promptId,deviceId);
  for (let i=0;i<rows.length;i+=SHARED_WORK_MAX_UPDATES) publishSharedRecords(store.db,{deviceId,project:'__my_work__',
    validateValue:isSharedProjectionValue,updates:rows.slice(i,i+SHARED_WORK_MAX_UPDATES).map(({key}) => ({kind:'feed-asset',key,deleted:true}))});
}
