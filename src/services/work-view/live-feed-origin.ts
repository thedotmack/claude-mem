import { isMediaInferenceEnabled } from '../worker/media-capability.js';
import { verifyLiveDelivery } from './verify-delivery.js';
import { LiveDeliveryReview } from './live-delivery-review.js';
import type { Database } from 'bun:sqlite';
import type { FeedEvidenceRef, FeedScopes } from '../../shared/work-feed.js';
import { getQuotaCooldown } from '../../shared/quota-cooldown.js';
import { sessionObserverProfileKey } from '../../shared/observer-account.js';
import { isObserverCaptureEnabled } from '../../shared/observer-capture.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import type { ActiveSession } from '../worker-types.js';
import type { ResponseContext } from '../worker/agents/ResponseProcessor.js';
import type { StorageResult } from '../worker/agents/types.js';
import { ClassifiedProviderError, inferenceDiscardReason, isClassified } from '../worker/provider-errors.js';
import { resolveTierAlias } from '../worker/model-aliases.js';
import { isAuthFailureObserverOutput, isAnthropicVerificationHoldObserverOutput, isQuotaLimitedObserverOutput } from '../../sdk/output-classifier.js';
import type { PaidSendBudget } from '../worker/paid-send-budget.js';
import { indexLibraryReferences } from '../sqlite/library-references.js';
import type { WorkStateFields } from '../sqlite/work-state.js';
import { isSessionStartWorkStateList } from '../context/sections/WorkStateRenderer.js';
import { isClosedWorkStateStatus } from './work-state-status.mjs';
import { WorkFeedReader, type FeedPrincipal } from './feed-reader.js';
import { readFeedFile } from './feed-file.js';
import { getIndexedEvidenceHead } from './feed-index.js';
import { isFeedAgentId, isFeedEvidenceRef, isFeedProjectId } from './work-feed-schema.js';
import { stableEvidenceRef } from './shared-projection.mjs';
import { authorRecordedFeedChange, claimLiveFeedTurn, commitLiveFeedTurn, prepareLiveFeedTurn } from './live-feed-author.js';
import { liveOwnerWhere, trustedLiveOwnerPrompt } from './live-feed-owner-prompt.js';

export type LiveFeedCompose = (prompt: string, budget: PaidSendBudget, signal: AbortSignal) => Promise<string>;
const scopesFor = (project?: string, agent?: string | null): FeedScopes => ({
  projectIds: project && isFeedProjectId(project) ? [project] : [],
  agentIds: agent && isFeedAgentId(agent) ? [agent] : [], personIds: [], focusIds: [], instructionIds: [],
});
type RecordedChange = Parameters<typeof authorRecordedFeedChange>[2];
const rowRef = (kind: 'prompt'|'work-state'|'observation'|'summary', device:string, id:number): FeedEvidenceRef =>
  ({kind, device, row:String(id)});
const object = (o: unknown): o is Record<string,unknown> => typeof o === 'object' && o !== null && !Array.isArray(o);
const clean = (v:unknown) => typeof v === 'string' ? v.trim() : '';
const failure = () => logger.warn('WORKER','Live feed development skipped; original work is saved');

/** Called solely from the origin's live write sites. It owns neither a queue nor a provider.
 * A standalone model call borrows the confirmed turn's remaining allowance and isolated context. */
export class LiveFeedOrigin {
  private readonly deliveryReview:LiveDeliveryReview;
  constructor(private db:Database, private principal:() => FeedPrincipal|null, private notify:() => void) {
    this.deliveryReview=new LiveDeliveryReview(db);
  }

  /** Resolve only the current conversation's group. A conflict or revoked group
   * must not republish its context through a more permissive fallback. */
  private request(sessionId:number, promptNumber:number, principal:FeedPrincipal): {request:FeedEvidenceRef;current:FeedEvidenceRef}|null {
    const session = stableEvidenceRef(this.db,'session',sessionId,principal.deviceId);
    if (!isFeedEvidenceRef(session) || session.kind !== 'session') return null;
    const reader = new WorkFeedReader(this.db,principal);
    const byNumber = this.db.query<{id:number},[number,number]>(
      'SELECT id FROM user_prompts WHERE session_db_id=? AND prompt_number=? ORDER BY id LIMIT 1');
    const prompt = byNumber.get(sessionId,promptNumber);
    const current = prompt ? stableEvidenceRef(this.db,'prompt',prompt.id,principal.deviceId) : session;
    if (!isFeedEvidenceRef(current) || !reader.evidence(current,false)) return null;
    const groups = this.db.query<{key:string;revision:string},[string]>(`
      SELECT h.key,h.revision FROM work_feed_group_members m
      JOIN work_feed_heads h ON h.kind='group' AND h.key=m.key AND h.deleted=0 WHERE m.conversation=? LIMIT 2`).all(session.conversation);
    if (groups.length > 1) return null;
    const first = this.db.query<{id:number},[number,number]>(
      'SELECT id FROM user_prompts WHERE session_db_id=? AND prompt_number<=? ORDER BY prompt_number,id LIMIT 1').get(sessionId,promptNumber);
    const request = groups.length ? {kind:'group',...groups[0]} : first
      ? stableEvidenceRef(this.db,'prompt',first.id,principal.deviceId) : session;
    return isFeedEvidenceRef(request) && reader.evidence(request,false) ? {request,current} : null;
  }

  private recorded(make:(p:FeedPrincipal) => RecordedChange|null): void {
    try {
      const result = this.db.transaction(() => {
        const principal = this.principal();
        if (!principal) return null;
        const input = make(principal);
        return input && authorRecordedFeedChange(this.db,principal,input);
      }).immediate();
      if (result?.changed) this.notify();
    } catch { failure(); }
  }

  async observerCommit(session:ActiveSession, context:ResponseContext, result:StorageResult,
    budget:PaidSendBudget, hostCwd?:string): Promise<void> {
    try {
      if (session.isTransientRecovery || session.fixedPaidSendBudget || !session.currentProvider
          || !budget.hasRemainingPaidSend() || budget.spentPaidSends !== 1 || session.abortController.signal.aborted) return;
      const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
      const copyProvider = settings.CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER.trim().toLowerCase();
      if ((copyProvider && copyProvider !== session.currentProvider) || !isObserverCaptureEnabled(settings) || getQuotaCooldown(session.currentProvider, {
        sessionModel:session.observerModel, sessionProvider:session.observerProvider, hostCwd, claudeProfile:sessionObserverProfileKey(session),
      })) return;
      const override = settings.CLAUDE_MEM_WORK_VIEW_COPY_MODEL.trim();
      const model = resolveTierAlias(override, settings).trim();
      if (override && (!model || model.startsWith('$TIER:'))) return;
      const compose = context.selectFeedComposer?.(model);
      if (!compose) return;
      const principal = this.principal();
      if (!principal) return;
      const liveInspection=this.deliveryReview.get(session.sessionDbId,context.promptNumber);
      if (liveInspection && isMediaInferenceEnabled()) {
        const signal=AbortSignal.any([session.abortController.signal,AbortSignal.timeout(30_000)]);
        await liveInspection.take(async prompt=>{
          if (signal.aborted || !budget.hasRemainingPaidSend() || !isMediaInferenceEnabled() ||
              !isObserverCaptureEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)) ||
              this.principal()?.readerId!==principal.readerId || getQuotaCooldown(session.currentProvider!,{
                sessionModel:session.observerModel,sessionProvider:session.observerProvider,hostCwd,claudeProfile:sessionObserverProfileKey(session),
              })) return '';
          const response=await compose(prompt,budget,signal);
          if (!response.trimStart().startsWith('{')) {
            if (isAuthFailureObserverOutput(response) || isAnthropicVerificationHoldObserverOutput(response))
              throw new ClassifiedProviderError('Inspection provider refused its credential',{kind:'auth_invalid',cause:null});
            if (isQuotaLimitedObserverOutput(response))
              throw new ClassifiedProviderError('Inspection provider refused the allowance',{kind:'quota_exhausted',cause:null});
          }
          return signal.aborted ? '' : response;
        });
        if (!budget.hasRemainingPaidSend()) return;
      }
      const fresh:FeedEvidenceRef[] = [];
      // Only newly inserted, non-merged observations can occasion a decision. Read-only
      // exploration and routine discoveries wait for the next actual checkpoint.
      for (const id of result.insertedObservationIds ?? []) {
        const observation = this.db.query<{type:string;files_modified:string|null},[number]>(
          'SELECT type,files_modified FROM observations WHERE id=? AND origin_device_id IS NULL').get(id);
        if (observation && (['bugfix','decision','feature','refactor','change'].includes(observation.type)
            || JSON.parse(observation.files_modified || '[]').length)) fresh.push(rowRef('observation',principal.deviceId,id));
      }
      if (result.summaryId) fresh.push(rowRef('summary',principal.deviceId,result.summaryId));
      if (!fresh.length) return;
      const ask = this.request(session.sessionDbId,context.promptNumber,principal);
      if (!ask) return;
      const turn = prepareLiveFeedTurn(this.db,principal,{request:ask.request,scopes:scopesFor(context.project, context.pendingAgentId),
        evidence:[ask.current],fresh,
        ...(result.priorObservationId!==undefined ? {observationHistory:{throughId:result.priorObservationId,currentRows:result.observationIds}} : {}),
        ...(context.pendingAgentId && isFeedAgentId(context.pendingAgentId) ? {authorId:context.pendingAgentId} : {})});
      if (!turn || !claimLiveFeedTurn(this.db,principal,turn,this.notify)) return;
      const signal = AbortSignal.any([session.abortController.signal,AbortSignal.timeout(30_000)]);
      const response = await compose(turn.prompt,budget,signal);
      // An authored update may itself report a fixed 401 or quota error. Only
      // a provider refusal outside the expected answer envelope stops capture.
      if (!/^\s*(?:<feed_updates>|\{\s*"(?:token|entries)"\s*:)/u.test(response)) {
        if (isAuthFailureObserverOutput(response) || isAnthropicVerificationHoldObserverOutput(response))
          throw new ClassifiedProviderError('Feed provider refused its credential',{kind:'auth_invalid',cause:null});
        if (isQuotaLimitedObserverOutput(response))
          throw new ClassifiedProviderError('Feed provider refused the allowance',{kind:'quota_exhausted',cause:null});
      }
      const current = this.principal();
      if (signal.aborted || !current || !response) return;
      const stored = commitLiveFeedTurn(this.db,current,turn,response,{evidence:fresh,createdAt:result.createdAtEpoch});
      if (stored.changed) this.notify();
    } catch (error) {
      const discard = isClassified(error) && inferenceDiscardReason(error);
      if (discard) {
        // The primary turn already committed and released its claim. The ordinary
        // generator exit discards subsequent buffered inputs on this credential.
        session.abortReason = discard;
        session.abortController.abort();
        throw error;
      }
      failure();
    }
  }

  ownerDirection(rowId:number): void {
    this.recorded(principal => {
      const prompt = trustedLiveOwnerPrompt(this.db,rowId);
      if (!prompt) return null;
      const session = this.db.query<{project:string},[number]>('SELECT project FROM sdk_sessions WHERE id=?').get(prompt.sessionId);
      if (!session) return null;
      const previous = this.db.query<{id:number},[number,number]>(
        `SELECT p.id FROM user_prompts p WHERE p.session_db_id=? AND p.id<? AND ${liveOwnerWhere} ORDER BY p.id DESC LIMIT 1`).get(prompt.sessionId,rowId);
      const prior = previous && trustedLiveOwnerPrompt(this.db,previous.id);
      if (!prior || clean(prior.text) === clean(prompt.text)) return null;
      const number = this.db.query<{prompt_number:number},[number]>('SELECT prompt_number FROM user_prompts WHERE id=?').get(rowId);
      const ask = number && this.request(prompt.sessionId,number.prompt_number,principal);
      if (!ask) return null;
      const source = rowRef('prompt',principal.deviceId,rowId);
      // Only a human's explicit change of direction has deterministic wording.
      // Other new asks still inform the scoped decision on the next fresh checkpoint.
      if (!/\b(?:instead|prioriti[sz]e|focus on|switch to|change (?:the )?(?:plan|priority|direction)|stop (?:working on|doing)|first priority)\b/i.test(prompt.text)) return null;
      return {request:ask.request,evidence:[source,rowRef('prompt',principal.deviceId,prior.id)],scopes:{...scopesFor(session.project),personIds:[principal.readerId]},authorId:principal.readerId,createdAt:prompt.at,
        headline:'The owner changed the requested work',body:prompt.text,continuation:source};
    });
  }

  workState(rowId:number): void {
    this.recorded(principal => {
      const entry = this.db.query<{project:string;list_name:string;fields:string;created_at_epoch:number},[number]>(
        'SELECT project,list_name,fields,created_at_epoch FROM work_state_entries WHERE id=? AND origin_device_id IS NULL').get(rowId);
      if (!entry || !isSessionStartWorkStateList(entry.list_name)) return null;
      const fields = JSON.parse(entry.fields) as WorkStateFields;
      const task = clean(fields.task), status = clean(fields.status);
      if (!task || !status) return null;
      const matching = `FROM work_state_entries WHERE project=? AND list_name=? AND id<?
        AND json_extract(fields,'$.task')=?`;
      const prior = this.db.query<{id:number;status:string},[string,string,number,string]>(
        `SELECT id,json_extract(fields,'$.status') AS status ${matching}
         AND json_type(fields,'$.status')='text' ORDER BY created_at_epoch DESC,id DESC LIMIT 1`).get(entry.project,entry.list_name,rowId,task);
      if (prior?.status.toLowerCase() === status.toLowerCase() || (!prior && !isClosedWorkStateStatus(status) && status.toLowerCase() !== 'blocked')) return null;
      const original = this.db.query<{id:number},[string,string,number,string]>(
        `SELECT id ${matching} ORDER BY created_at_epoch,id LIMIT 1`).get(entry.project,entry.list_name,rowId,task);
      const request = stableEvidenceRef(this.db,'work-state',original?.id ?? rowId,principal.deviceId);
      if (!isFeedEvidenceRef(request)) return null;
      const source = rowRef('work-state',principal.deviceId,rowId);
      const previous = prior && stableEvidenceRef(this.db,'work-state',prior.id,principal.deviceId);
      if (prior && !isFeedEvidenceRef(previous)) return null;
      return {request,evidence:[source,...(isFeedEvidenceRef(previous) ? [previous] : [])],scopes:scopesFor(entry.project),createdAt:entry.created_at_epoch,
        headline:task,body:prior ? `The recorded status changed from ${prior.status} to ${status}.` : `The recorded status is ${status}.`,continuation:source};
    });
  }

  progressReview(key:string,revision:string): void {
    this.recorded(principal => {
      const head = getIndexedEvidenceHead(this.db,principal.deviceId,'progress',key);
      const group = getIndexedEvidenceHead(this.db,principal.deviceId,'group',key);
      if (!head || head.writer !== principal.deviceId || head.revision !== revision || !object(head.value) || !group) return null;
      const review = head.value;
      if (!Array.isArray(review.evidence) || !review.evidence.length) return null;
      const source = {kind:'progress' as const,key,revision,valueHash:head.valueHash};
      const request:FeedEvidenceRef = {kind:'group',key,revision:group.revision};
      const reader = new WorkFeedReader(this.db,principal);
      if (!reader.evidence(source,false) || !reader.evidence(request,false)) return null;
      const move = object(review.ownerMove) ? clean(review.ownerMove.what) : '';
      const since = object(review.ownerMove) ? clean(review.ownerMove.since) : '';
      const details = object(group.value) && object(group.value.group) ? group.value.group : {};
      const title = clean(details.title);
      const createdAt = Date.parse(clean(review.checkedAt));
      if (!Number.isFinite(createdAt)) return null;
      return {request,evidence:[source],createdAt,scopes:scopesFor(clean(details.projectRoot)),headline:title || 'Request review',
        body:move ? `The owner’s decision is needed${since ? ' since ' + since.slice(0,10) : ''}. ${move}` : clean(review.summary),
        ...(move ? {ownerAction:{text:move,evidence:[source]}} : {resolvesAttention:true}),continuation:request};
    });
  }

  /** Only the original verified binary upload invokes this. Metadata redelivery,
   * spool drains, content reads and sync apply never emit a development. */
  async completedLibraryOutput(id:number,bytes?:Buffer):Promise<void> {
    try {
      if (await verifyLiveDelivery(this.db,this.principal,id,bytes,this.deliveryReview.inspect)) { this.notify(); return; }
    } catch { failure(); return; }
    if (bytes) this.verifiedLibraryOutput(id);
  }
  verifiedLibraryOutput(id:number): void {
    this.recorded(principal => {
      const link = this.db.query<{asset_id:string;sessionId:number;number:number},[number,string]>(`
        SELECT r.asset_id,p.session_db_id AS sessionId,p.prompt_number AS number
        FROM library_output_details o JOIN library_source_refs r ON r.deliverable_id=o.deliverable_id
        JOIN user_prompts p ON p.id=o.prompt_id WHERE o.deliverable_id=? AND o.stored_hash IS NOT NULL
        AND (p.live_owner_id IS NULL OR p.live_owner_id=?)
        AND NOT EXISTS (SELECT 1 FROM library_output_details sibling WHERE sibling.prompt_id=o.prompt_id
          AND sibling.deliverable_id<>o.deliverable_id AND sibling.stored_hash IS NOT NULL)`).get(id,principal.readerId);
      if (!link) return null;
      const asset = new WorkFeedReader(this.db,principal).get('feed-asset',link.asset_id);
      const ask = this.request(link.sessionId,link.number,principal);
      if (asset?.kind!=='feed-asset' || !ask) return null;
      const source:FeedEvidenceRef = {kind:'asset',key:asset.key};
      return {request:ask.request,evidence:[source,ask.current],scopes:asset.value.scopes,createdAt:asset.value.eventAt,
        ...(asset.value.scopes.agentIds.length===1 ? {authorId:asset.value.scopes.agentIds[0]} : {}),
        headline:asset.value.title,body:'A verified viewing copy is available in the Library.',continuation:source};
    });
  }

  async verifiedDeliverable(id:number): Promise<void> {
    try {
      const principal = this.principal();
      if (!principal) return;
      const file = this.db.query<{path:string;hash:string;size:number},[number]>(
        'SELECT bucket_path AS path, sha256 AS hash, bytes AS size FROM deliverables WHERE id=? AND unavailable_reason IS NULL AND bucket_path IS NOT NULL').get(id);
      if (!file) return;
      const reader = new WorkFeedReader(this.db,principal);
      if (!reader.canReadOriginal({deliverableId:id})) return;
      const checked = await readFeedFile(file);
      if (!checked) return;
      checked.release();
      this.recorded(current => {
        if (principal.readerId !== current.readerId || current.deviceId !== principal.deviceId) return null;
        indexLibraryReferences(this.db,current.deviceId);
        const link = this.db.query<{asset_id:string;sessionId:number;number:number},[number,string,number,string]>(`
          SELECT r.asset_id,s.id AS sessionId,
          (SELECT p.prompt_number FROM user_prompts p WHERE p.session_db_id=s.id AND p.created_at_epoch<=d.occurred_at_epoch
           ORDER BY p.prompt_number DESC LIMIT 1) AS number FROM deliverables d
          JOIN library_source_refs r ON r.deliverable_id=d.id JOIN sdk_sessions s ON s.content_session_id=d.content_session_id
          AND s.platform_source=d.platform_source WHERE d.id=? AND d.sha256=? AND d.bytes=? AND d.bucket_path=? AND d.unavailable_reason IS NULL`).get(id,file.hash,file.size,file.path);
        if (!link?.asset_id || !link.number) return null;
        const asset = new WorkFeedReader(this.db,current).get('feed-asset',link.asset_id);
        if (asset?.kind !== 'feed-asset') return null;
        const ask = this.request(link.sessionId,link.number,current);
        const source:FeedEvidenceRef = {kind:'asset',key:link.asset_id};
        if (!ask) return null;
        const shared = this.db.query("SELECT 1 FROM work_feed_heads WHERE kind='feed-asset' AND key=?").get(asset.key);
        const verifiedAsset = !shared && asset.value.provenance.length ? {...asset.value,provenance:[...asset.value.provenance,ask.current]} : undefined;
        return {request:ask.request,evidence:[source,ask.current],scopes:asset.value.scopes,createdAt:asset.value.eventAt,
          ...(asset.value.scopes.agentIds.length === 1 ? {authorId:asset.value.scopes.agentIds[0]} : {}),
          ...(verifiedAsset ? {verifiedAsset} : {}),headline:asset.value.title,
          body:'A verified copy of this file is available on the source device.',continuation:source};
      });
    } catch { failure(); }
  }
}
