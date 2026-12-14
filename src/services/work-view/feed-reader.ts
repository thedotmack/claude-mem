import { feedSources } from './feed-index-query.js';
export { feedSources } from './feed-index-query.js';
import { libraryPromptCoversEvent } from './library-prompt-grant.js';
import { deliveredAssetForPersonScope } from './live-feed-cause.js';
import type { Database } from 'bun:sqlite';
import { FEED_ROW_EVIDENCE_KINDS, type FeedEvidenceRef } from '../../shared/work-feed.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { syncablePromptSql, workspaceAccountSql } from '../prompt-import/transcript-origin.mjs';
import { readEvidence } from './agent-view.mjs';
import { getFeedRecord, getIndexedEvidenceHead, getPinnedEvidence, materializeFeedRecord, type FeedIndexKind, type FeedIndexOptions, type FeedIndexRecord } from './feed-index.js';
import { hasNewerDelivery } from '../sqlite/feed-index-schema.js';
import { inspectionDigest, requestTextHash } from './delivery-criteria.js';
import { REQUEST_BINDING_REASONS } from '../../shared/delivery-inspection.js';
import { canonicalJson } from '../sync/CanonicalContent.js';
import { getLegacyLibraryRecord, canReadLegacyLibrarySource, type LibrarySource } from './legacy-library.js';
import { MY_RULES_LIST } from './my-rules.mjs';
import { resolveEvidenceRef, stableEvidenceRef } from './shared-projection.mjs';
import { isSharedWorkList, sharedValueHash } from './shared-records.mjs';
import { containsPrivateMarker } from './inspection-privacy.js';
import { isFeedEvidenceRef, safeDisclosure } from './work-feed-schema.js';

export interface FeedPrincipal {
  deviceId: string;
  readerId: string;
  workspaceAccount?: string;
  excludedProjects?: string;
}

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const privateText = (s: string) => stripMemoryTags(s) !== s.trim();
function currentDisclosure(value: unknown): boolean {
  if (typeof value === 'string') return !privateText(value);
  if (Array.isArray(value)) return value.every(currentDisclosure);
  return !object(value) || Object.entries(value).every(([k,v]) => !privateText(k) && currentDisclosure(v));
}

interface RowScope { project: string | null; sessionProject: string | null; cwd: string | null; list_name?: string; }
const tables = {prompt:'user_prompts', observation:'observations', summary:'session_summaries', session:'sdk_sessions'} as const;

/** Each instance belongs to a single read transaction and the worker's authenticated owner.
 * Scopes are search metadata. Access to an entry requires every live source, including
 * the evidence behind its proposed action and any attached asset or instruction. */
export class WorkFeedReader {
  private readonly checking = new Set<string>();
  private readonly promptGrant: string;
  private readonly grants = new Map<string,boolean>();
  constructor(private readonly db: Database, private readonly principal: FeedPrincipal) {
    this.promptGrant = syncablePromptSql('p.native_prompt_id', workspaceAccountSql(db,principal.workspaceAccount));
  }

  options(kind: FeedIndexKind): FeedIndexOptions {
    return {...this.principal, kind, authorize: r => this.authorized(r), authorizeLocalSession: id => {
      const row = this.permittedRow('session',id) && readEvidence(this.db,'session',id);
      return Boolean(row && currentDisclosure(row));
    }};
  }

  get(kind: FeedIndexKind, key: string) {
    return getFeedRecord(this.db,{...this.options(kind),key});
  }

  /** Recheck the current grant and the exact accepted source for a retained
   * revision. A later withdrawal, missing source, or stale action/inspection
   * falls back to the current authorized record. */
  replay(kind:Exclude<FeedIndexKind,'feed-seen'>, ref:{key:string;revision:string|null;source_id:number|null;operation:string}):FeedIndexRecord|null {
    const current=this.get(kind,ref.key);
    if (!current || ref.operation!=='upsert' || !ref.source_id || !ref.revision || ref.revision===current.revision) return current;
    const historical=this.db.query<{writer:string;payload:string;ledgerHash:string},[string,string,string,number,string,string]>(`
      SELECT c.writer,json_extract(e.fields,'$.payload') payload,json_extract(e.fields,'$.hash') ledgerHash
      FROM work_feed_candidates c JOIN work_state_entries e ON e.id=c.source_id
      WHERE c.kind=? AND c.key=? AND c.revision=? AND c.source_id=? AND c.writer=?
        AND NOT EXISTS (SELECT 1 FROM work_feed_candidates w JOIN work_state_entries r ON r.id=w.source_id
          WHERE w.kind=c.kind AND w.key=c.key AND (length(w.revision),w.revision)>=(length(c.revision),?)
          AND json_extract(r.fields,'$.deleted')=1)`).get(kind,ref.key,ref.revision,ref.source_id,current.writer,ref.revision);
    if (!historical) return current;
    const previous={...current,...materializeFeedRecord({kind,key:ref.key,revision:ref.revision,...historical})} as FeedIndexRecord;
    if (!this.authorized(previous)) return current;
    // Attention, approved delivery and seen markers are current derived state.
    if (previous.kind==='feed-entry' && previous.value.ownerAction) return current;
    if (previous.kind==='feed-asset' && previous.value.inspection) return current;
    return previous;
  }

  originalAsk(record:FeedIndexRecord):string|undefined {
    if (record.kind!=='feed-entry') return;
    const request=record.value.request;
    if (request.kind!=='prompt' && request.kind!=='session' && request.kind!=='group') return;
    const value=this.evidence(request);
    if (!object(value)) return;
    const group=object(value.group) ? value.group : undefined;
    const ask=group && object(group.anchorAsk) ? group.anchorAsk : undefined;
    if (request.kind==='group' && ask?.source==='session-summary-request') return;
    const words=request.kind==='prompt' ? value.prompt_text : request.kind==='session' ? value.user_prompt : ask?.text;
    if (typeof words!=='string' || !words.trim() || !safeDisclosure(words) || containsPrivateMarker([words])) return;
    const text=words.trim();
    return text.length>600 ? text.slice(0,599)+'…' : text;
  }

  /** Older evidence links carry a replica-local row ID. Resolve it under the same
   * policy before allowing the established response shape to leave this worker. */
  allowsOriginalEvidence(kind: string, id: number): boolean {
    if (kind === 'tool-use') {
      const tool = this.db.query<{session_db_id:number},[number]>('SELECT session_db_id FROM tool_uses WHERE id=?').get(id);
      return !!tool && this.allowsOriginalEvidence('session',tool.session_db_id) && currentDisclosure(readEvidence(this.db,kind,id));
    }
    if (kind !== 'session' && !FEED_ROW_EVIDENCE_KINDS.some(k => k === kind)) return false;
    const stable = stableEvidenceRef(this.db,kind,id,this.principal.deviceId);
    if (!isFeedEvidenceRef(stable)) return false;
    if (stable.kind === 'work-state') {
      const rule = this.db.query<{key:string;revision:string},[number,string]>(`
        SELECT json_extract(fields,'$.rule_id') AS key, sync_rev AS revision FROM work_state_entries
        WHERE id=? AND list_name=? AND json_valid(fields)`).get(id,MY_RULES_LIST);
      if (rule) {
        const ref = {...stable,...rule,kind:'rule'};
        return isFeedEvidenceRef(ref) && this.evidence(ref,false) !== null;
      }
    }
    return this.evidence(stable,false) !== null;
  }

  /** Saved source access is independent of feed entry publication or withdrawal. */
  canReadOriginal(source: LibrarySource): boolean {
    return this.db.transaction(() => canReadLegacyLibrarySource(this.db, this.options('feed-asset'), source))();
  }

  private excluded(text: unknown): boolean {
    return typeof text === 'string' && isProjectExcluded(text,this.principal.excludedProjects ?? '');
  }

  private authorized(record: FeedIndexRecord): boolean {
    if (record.kind === 'feed-seen') return false;
    const id = record.key;
    if (this.checking.has(id) || this.checking.size >= 32) return false;
    this.checking.add(id);
    try {
      if (record.kind==='feed-asset' && (record.value.requestBinding || record.value.inspection)) {
        const fact=record.value.requestBinding ?? record.value.inspection!;
        const ref=record.value.inspection?.request ?? record.value.provenance[0];
        const prompt=ref?.kind === 'prompt' && resolveEvidenceRef(this.db,ref,this.principal.deviceId);
        const row=prompt && this.db.query<{sync_rev:string;prompt_text:string},[number]>(
          'SELECT sync_rev,prompt_text FROM user_prompts WHERE id=?').get(prompt);
        // Keep the captured file visible. Wording from an old ask cannot travel
        // with the new revision, even when a remote changes a prompt in place.
        if (!row || row.sync_rev!==fact.requestRevision || requestTextHash(row.prompt_text)!==fact.requestHash) {
          delete record.value.inspection;
          delete record.value.requestBinding;
          record.value.requestBindingReason = REQUEST_BINDING_REASONS.changed;
        }
        if (record.value.producerId)
          record.value.scopes.personIds = record.value.scopes.personIds.filter(person => !!row && !record.value.requestBindingReason && person === this.principal.readerId);
      }
      if (!currentDisclosure(record.value) || record.value.scopes.projectIds.some(p => this.excluded(p))) return false;
      if (record.kind === 'feed-asset' && !this.assetSourceAllowed(record)) return false;
      if (record.kind === 'feed-entry' && record.value.definitionGrants?.some(grant => {
        const current = this.get('feed-definition',grant.id);
        return !current || current.revision !== grant.revision
          || sharedValueHash(current.kind,current.key,current.value,false) !== grant.valueHash;
      })) return false;
      for (const instruction of record.value.scopes.instructionIds) {
        if (!this.get('feed-definition',instruction)) return false;
      }
      const entry = record.kind === 'feed-entry' ? record.value : undefined;
      const deliveredAsset = entry && deliveredAssetForPersonScope(entry);
      return feedSources(record).every(ref => {
        if (!entry || ref.kind !== 'asset') return this.evidence(ref,false) !== null;
        const facts = entry.deliveryFacts?.filter(f => f.assetId === ref.key);
        const inheritsPerson = ref.key === deliveredAsset;
        if (!facts?.length && !inheritsPerson) return this.evidence(ref,false) !== null;
        const asset = this.get('feed-asset',ref.key);
        if (asset?.kind !== 'feed-asset') return false;
        if (inheritsPerson) {
          entry.scopes.personIds = entry.scopes.personIds.filter(person => asset.value.scopes.personIds.includes(person));
        }
        if (!facts?.length) return true;
        const inspection = asset.value.inspection;
        if (!inspection) return false;
        const digest = inspectionDigest(inspection);
        if (facts.some(f => f.digest !== digest)) return false;
        const request = canonicalJson(inspection.request);
        return request === canonicalJson(entry.request) && !hasNewerDelivery(this.db,request,asset.value);
      });
    } finally { this.checking.delete(id); }
  }

  private assetSourceAllowed(record: Extract<FeedIndexRecord,{kind:'feed-asset'}>): boolean {
    const {db} = this;
    // The legacy reader already checked its live source. A shared head may
    // enrich that occurrence, but it cannot override a denied local linkage.
    if (!db.query("SELECT 1 FROM work_feed_heads WHERE kind='feed-asset' AND key=?").get(record.key)) return true;
    if (!db.query('SELECT 1 FROM library_source_refs WHERE asset_id=?').get(record.key)) {
      if (record.writer !== this.principal.deviceId && !record.value.requestBinding && !record.value.inspection && !record.value.requestBindingReason)
        record.value.requestBindingReason = REQUEST_BINDING_REASONS.unavailable;
      if (record.value.producerId) {
        const [prompt] = record.value.provenance;
        if (prompt?.kind !== 'prompt') return false;
        const id = resolveEvidenceRef(db,prompt,this.principal.deviceId);
        return id !== null && libraryPromptCoversEvent(db,id,record.value.eventAt);
      }
      return record.value.provenance.length > 0;
    }
    const source = getLegacyLibraryRecord(db,{...this.options('feed-asset'),key:record.key,
      authorize:source => currentDisclosure(source.value) && feedSources(source).every(ref => this.evidence(ref,false) !== null)});
    // Old shared heads predate binding explanations. The exact local registration
    // still records whether this version was pinned to the submitted request.
    if (source?.value.requestBindingReason) {
      delete record.value.inspection;
      delete record.value.requestBinding;
      record.value.requestBindingReason = source.value.requestBindingReason;
    }
    if (source?.value.producerId) record.value.scopes.personIds = record.value.scopes.personIds.filter(person => source.value.scopes.personIds.includes(person));
    return !!source;
  }

  private rowScope(kind: keyof typeof tables, id: number): RowScope | null {
    const session = kind === 'session';
    const prompt = kind === 'prompt';
    const from = session ? 'sdk_sessions s' : `${tables[kind]} r JOIN sdk_sessions s ON ${prompt
      ? 'r.session_db_id=s.id' : 'r.memory_session_id=s.memory_session_id'}`;
    // A session or an unnumbered summary can draw on any turn in that conversation.
    // A numbered source only needs its own prompt grant. SQL NULL is a refusal.
    const matchesTurn = (alias: string) => session ? '1' : `(r.prompt_number IS NULL OR ${alias}.prompt_number=r.prompt_number)`;
    const query = `SELECT ${session || prompt ? 's' : 'r'}.project, s.project AS sessionProject, s.cwd FROM ${from}
      WHERE ${session ? 's' : 'r'}.id=?
      AND NOT EXISTS (SELECT 1 FROM deleted_content_sessions d WHERE d.platform_source=s.platform_source
        AND d.content_session_id=s.content_session_id AND s.started_at_epoch<=d.deleted_at_epoch_ms)
      AND NOT EXISTS (SELECT 1 FROM deleted_memory_sessions d WHERE d.memory_session_id=s.memory_session_id)
      AND NOT EXISTS (SELECT 1 FROM private_prompt_turns t WHERE t.session_db_id=s.id AND ${matchesTurn('t')})
      AND NOT EXISTS (SELECT 1 FROM user_prompts p WHERE p.session_db_id=s.id AND ${matchesTurn('p')}
        AND (${this.promptGrant}) IS NOT TRUE)`;
    return this.db.query<RowScope,[number]>(query).get(id);
  }

  private permittedRow(kind: keyof typeof tables, id: number): boolean {
    const scope = this.rowScope(kind,id);
    return Boolean(scope && ![scope.project,scope.sessionProject,scope.cwd].some(p => this.excluded(p)));
  }

  private row(ref: Extract<FeedEvidenceRef,{device:string}> | Extract<FeedEvidenceRef,{kind:'session'}>, load: boolean): unknown {
    const kind = ref.kind === 'rule' ? 'work-state' : ref.kind;
    const id = resolveEvidenceRef(this.db,{...ref,kind},this.principal.deviceId);
    if (id === null) return null;
    if (kind === 'work-state') {
      const row = this.db.query<{project:string;list_name:string;sync_rev:string},[number]>(
        'SELECT project,list_name,sync_rev FROM work_state_entries WHERE id=?').get(id);
      if (!row || isSharedWorkList(row.list_name) || this.excluded(row.project)) return null;
      if (row.list_name === MY_RULES_LIST || ref.kind === 'rule') {
        if (ref.kind !== 'rule' || row.list_name !== MY_RULES_LIST || row.sync_rev !== ref.revision) return null;
        // The rule is append-only. A newer decision (possibly made on another
        // device) supersedes the referenced row even when both have sync_rev 1.
        const latest = this.db.query<{id:number},[string,string,string,string]>(`
          SELECT id FROM work_state_entries WHERE project=? AND list_name=?
            AND json_valid(fields) AND json_extract(fields,'$.rule_id')=?
          ORDER BY created_at_epoch DESC,coalesce(origin_device_id,?) DESC,
            coalesce(CAST(origin_local_id AS INTEGER),id) DESC LIMIT 1`)
          .get(row.project,MY_RULES_LIST,ref.key,this.principal.deviceId);
        if (latest?.id !== id) return null;
      }
    } else if (!this.permittedRow(kind,id)) return null;
    const row = readEvidence(this.db,kind,id);
    if (!row) return null;
    if (kind === 'work-state' && typeof row.fields === 'string') {
      try { row.fields = JSON.parse(row.fields); } catch { return null; }
    }
    // Response IDs remain portable even where the local joins used another row number.
    const {id: _id, session_db_id: _session, ...fields} = row;
    if (!currentDisclosure(fields)) return null;
    return load ? {...fields,kind:ref.kind} : true;
  }

  private nestedGrants(value: unknown): boolean {
    if (Array.isArray(value)) return value.every(item => this.nestedGrants(item));
    if (!object(value)) return true;
    if (isFeedEvidenceRef(value)) return this.evidence(value,false) !== null;
    return Object.entries(value).every(([key,item]) =>
      ['identity','sourceIdentity','urlRef','fileUrlRef'].includes(key)
        ? isFeedEvidenceRef(item) && this.evidence(item,false) !== null : this.nestedGrants(item));
  }

  evidence(ref: FeedEvidenceRef, load = true): unknown {
    if (load) return this.readEvidenceRef(ref,true);
    const key = canonicalJson(ref);
    if (this.grants.has(key)) return this.grants.get(key) ? true : null;
    const allowed = this.readEvidenceRef(ref,false) !== null;
    // An entire list can be inaccessible. Keep request-local memoization bounded
    // even when selecting a page walks a large number of denied entries.
    if (this.grants.size >= 2048) this.grants.clear();
    this.grants.set(key,allowed);
    return allowed ? true : null;
  }

  private readEvidenceRef(ref: FeedEvidenceRef, load: boolean): unknown {
    if (ref.kind === 'asset') return this.get('feed-asset',ref.key);
    if (ref.kind !== 'group' && ref.kind !== 'progress') return this.row(ref,load);
    const id = ref.kind + '/' + ref.key;
    if (this.checking.has(id) || this.checking.size >= 32) return null;
    this.checking.add(id);
    try {
      const head = getIndexedEvidenceHead(this.db,this.principal.deviceId,ref.kind,ref.key);
      if (!head) return null;
      let value = head.value;
      const pin = 'valueHash' in ref ? ref.valueHash : undefined;
      const allowed = (record:unknown) => ref.kind === 'group'
        ? this.groupAllowed(record) : this.progressAllowed(ref.key,record);
      if (head.revision !== ref.revision) {
        if (!pin || !allowed(head.value)) return null;
        value = getPinnedEvidence(this.db,ref.kind,ref.key,ref.revision,pin);
      } else if (pin && head.valueHash !== pin) return null;
      if (!object(value) || !allowed(value)) return null;
      if (ref.kind === 'group') return load ? value : true;
      if (ref.facet === 'milestone') return Array.isArray(value.milestones) ? value.milestones[ref.index] ?? null : null;
      if (ref.facet === 'outcome') return value.outcome ?? null;
      return load ? value : true;
    } finally { this.checking.delete(id); }
  }

  private groupAllowed(value:unknown): boolean {
    if (!object(value) || !currentDisclosure(value) || !this.nestedGrants(value)) return false;
    const group = value.group;
    if (!object(group) || this.excluded(group.projectRoot)) return false;
    const conversations = new Set(Array.isArray(value.members) ? value.members : []);
    if (object(value.suggestions)) for (const key of Object.keys(value.suggestions)) conversations.add(key);
    if (Array.isArray(group.links)) for (const link of group.links) {
      if (object(link) && Array.isArray(link.conversations)) for (const key of link.conversations) conversations.add(key);
    }
    return conversations.size > 0 && [...conversations].every(conversation =>
      typeof conversation === 'string' && this.evidence({kind:'session',conversation},false) !== null);
  }

  private progressAllowed(key:string, value:unknown): boolean {
    if (!object(value) || !currentDisclosure(value) || !this.nestedGrants(value)) return false;
    const group = getIndexedEvidenceHead(this.db,this.principal.deviceId,'group',key);
    return !!group && this.evidence({kind:'group',key,revision:group.revision},false) !== null
      && (!Array.isArray(value.reviewedConversations) || value.reviewedConversations.every(conversation =>
        typeof conversation === 'string' && this.evidence({kind:'session',conversation},false) !== null));
  }
}
