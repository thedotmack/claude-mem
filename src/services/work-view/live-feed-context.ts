import type { Database } from 'bun:sqlite';
import { WORK_FEED_SCOPE_KEYS, type FeedDefinition, type FeedEvidenceRef, type FeedScopes } from '../../shared/work-feed.js';
import { getIndexedEvidenceHead, listFeedRecords } from './feed-index.js';
import { encodeFeedCursor, feedRequestKey } from './feed-index-query.js';
import { feedSources, WorkFeedReader, type FeedPrincipal } from './feed-reader.js';
import { resolveEvidenceRef } from './shared-projection.mjs';
import { MY_RULES_LIST, buildRules } from './my-rules.mjs';
import { selectStandingRules, selectMatchingRules } from '../context/RulesContextRenderer.js';
import { allowedDecision, currentDecisions, directionStrength, groundedGoals, localRef, ownerTurns, permittedFocus,
  safeWords, type Direction, type Fields, type IntentItem } from './live-feed-intent.js';
import { isFeedAgentId, isFeedEvidenceRef } from './work-feed-schema.js';
import { canonicalJson } from '../sync/CanonicalContent.js';
import { liveOwnerWhere, trustedLiveOwnerPrompt } from './live-feed-owner-prompt.js';

type Input = {request:FeedEvidenceRef; scopes:FeedScopes; evidence:readonly FeedEvidenceRef[]};
export interface LiveFeedDefinition {id:string; instruction:string; revision:string; related:IntentItem[]}
export interface LiveFeedContext {items:IntentItem[]; observations:IntentItem[]; definitions:LiveFeedDefinition[]; scopes:FeedScopes; priority:number; lastDefinition?:string}
export interface ObservationBoundary { at:number; throughId:number; currentRows:readonly number[]; kind:'observation'|'summary'; row:string }

function requestObservations(db:Database, reader:WorkFeedReader, device:string, input:Input, members:number[]|undefined,
  boundary:ObservationBoundary):IntentItem[] {
  const {request,scopes} = input;
  const table = boundary.kind === 'summary' ? 'session_summaries' : 'observations';
  const cause = db.query<{session:number;number:number|null},[string]>(`SELECT s.id AS session,r.prompt_number AS number
    FROM ${table} r JOIN sdk_sessions s ON s.memory_session_id=r.memory_session_id WHERE r.id=? AND r.origin_device_id IS NULL`).get(boundary.row);
  if (!cause) return [];
  let sessions = [cause.session];
  if (request.kind === 'group') {
    if (!members?.includes(cause.session)) return [];
    sessions = [cause.session,...members.filter(id=>id!==cause.session).sort((a,b)=>a-b)].slice(0,4);
  } else if (request.kind === 'prompt') {
    // An ungrouped conversation keeps its first prompt as the feed key. The
    // origin also supplies the current prompt under its own evidence grant.
    const prompts = input.evidence.filter(ref=>ref.kind==='prompt');
    if (prompts.length>1) return [];
    const current = resolveEvidenceRef(db,prompts[0] ?? request,device);
    const anchor = resolveEvidenceRef(db,request,device);
    if (!current || !anchor || !db.query(`SELECT 1 FROM user_prompts p WHERE p.id=? AND p.session_db_id=? AND p.prompt_number=?
      AND (p.id=? OR ?=(SELECT id FROM user_prompts a WHERE a.session_db_id=p.session_db_id AND a.prompt_number<=p.prompt_number
        ORDER BY a.prompt_number,a.id LIMIT 1))
      AND NOT EXISTS (SELECT 1 FROM user_prompts q WHERE q.session_db_id=p.session_db_id AND q.prompt_number=p.prompt_number AND q.id<>p.id)`)
      .get(current,cause.session,cause.number,anchor,anchor)) return [];
  } else if (request.kind !== 'session' || cause.number !== null || sessionFor(db,device,request)!==cause.session) return [];

  // SQLite's memory_session_id index also orders its rows by local ID. Take
  // the recent window before filtering, so long or entirely denied histories
  // cannot force a scan. Each of at most four group members costs 24 rows.
  const recent = db.query<{id:number;created_at_epoch:number;prompt_number:number|null;origin_device_id:string|null;project:string;agent_id:string|null},[number,number]>(`
    SELECT id,created_at_epoch,prompt_number,origin_device_id,project,agent_id FROM observations
    WHERE memory_session_id=(SELECT memory_session_id FROM sdk_sessions WHERE id=?) AND id<=?
    ORDER BY id DESC LIMIT 24`);
  const rows = sessions.flatMap(id=>recent.all(id,boundary.throughId)).sort((a,b)=>b.created_at_epoch-a.created_at_epoch || b.id-a.id);
  const observations:IntentItem[] = [];
  const agents = scopes.agentIds.length ? scopes.agentIds : [''];
  // A deduplicated or merged row can predate this commit and also be part of it.
  const currentRows = new Set(boundary.currentRows);
  for (const row of rows) {
    if (currentRows.has(row.id) || row.created_at_epoch>boundary.at || row.origin_device_id!==null || !scopes.projectIds.includes(row.project)
      || !agents.includes(row.agent_id || '') || (request.kind!=='group' && row.prompt_number!==cause.number)) continue;
    const ref:FeedEvidenceRef = {kind:'observation',device,row:String(row.id)};
    const record = reader.evidence(ref) as {title?:string;subtitle?:string;narrative?:string}|null;
    if (!record) continue;
    const text = safeWords(record.title,record.subtitle,record.narrative);
    if (text) observations.push({role:'Earlier saved observation',text,refs:[ref]});
    if (observations.length===4) break;
  }
  return observations;
}

function applies(definition:FeedDefinition, scopes:FeedScopes) {
  return WORK_FEED_SCOPE_KEYS.every(key => !definition.scopes[key].length || definition.scopes[key].some(id => scopes[key].includes(id)));
}

function relatedWork(db:Database,principal:FeedPrincipal,reader:WorkFeedReader,scopes:FeedScopes,definition:FeedDefinition,input:Input) {
  if (!scopes.projectIds.length) return [];
  const page = listFeedRecords(db,{...reader.options('feed-entry'),limit:24,candidateLimit:64,filters:{project:scopes.projectIds}});
  const items:IntentItem[] = [];
  for (const record of page.items) {
    if (record.kind !== 'feed-entry') continue;
    const other = record.value;
    if (other.purpose !== 'general' || other.scopes.instructionIds.length || other.definitionGrants?.length
      || !applies(definition,other.scopes) || feedRequestKey(other.request) === feedRequestKey(input.request)) continue;
    // The same reader must have every source, in both directions. Original
    // evidence stays attached so losing access on either side withdraws a finding.
    if (other.scopes.projectIds.length !== scopes.projectIds.length
      || other.scopes.personIds.length !== scopes.personIds.length || !other.scopes.personIds.every(id=>scopes.personIds.includes(id))) continue;
    const refs = feedSources(record);
    if (refs.length > 8) continue;
    const text = safeWords(other.headline,other.body);
    if (text) items.push({role:other.authorId ? 'Related work by '+other.authorId : 'Related work',text,refs});
    if (items.length >= 2) break;
  }
  if (items.length<2 && scopes.projectIds.length===1 && !scopes.personIds.length && !definition.scopes.focusIds.length
    && !definition.scopes.personIds.length && !definition.scopes.instructionIds.length) {
    const rows = db.query<{id:number;agent_id:string|null},[string]>(`SELECT id,agent_id FROM observations
      WHERE project=? COLLATE NOCASE AND agent_id IS NOT NULL ORDER BY created_at_epoch DESC LIMIT 24`).all(scopes.projectIds[0]);
    const used = new Set(items.flatMap(i=>i.refs.map(canonicalJson)));
    for (const row of rows) {
      if (!row.agent_id || !isFeedAgentId(row.agent_id) || scopes.agentIds.includes(row.agent_id)
        || !applies(definition,{...scopes,agentIds:[row.agent_id]})) continue;
      const ref = localRef(db,principal.deviceId,'observation',row.id);
      if (!ref || used.has(canonicalJson(ref))) continue;
      const value = reader.evidence(ref) as {title?:string;narrative?:string;project?:string}|null;
      if (value?.project !== scopes.projectIds[0]) continue;
      const text = safeWords(value.title,value.narrative);
      if (text) items.push({role:'Related work by '+row.agent_id,text,refs:[ref]});
      if (items.length===2) break;
    }
  }
  return items;
}

function sessionFor(db:Database,device:string,ref:FeedEvidenceRef):number|null {
  if (ref.kind === 'session') return resolveEvidenceRef(db,ref,device);
  if (ref.kind !== 'prompt' && ref.kind !== 'observation' && ref.kind !== 'summary') return null;
  const id = resolveEvidenceRef(db,ref,device);
  if (!id) return null;
  if (ref.kind === 'prompt') return db.query<{id:number},[number]>('SELECT session_db_id AS id FROM user_prompts WHERE id=?').get(id)?.id ?? null;
  const table = ref.kind === 'observation' ? 'observations' : 'session_summaries';
  return db.query<{id:number},[number]>(`SELECT s.id FROM sdk_sessions s JOIN ${table} r ON r.memory_session_id=s.memory_session_id WHERE r.id=?`).get(id)?.id ?? null;
}

function selectedRules(db:Database,principal:FeedPrincipal,reader:WorkFeedReader,scopes:FeedScopes,turns:Direction[]) {
  const refs = new Map<string,FeedEvidenceRef>();
  const tasks:{fields:Fields;name:string;latestEntryId:number}[] = [];
  for (const row of currentDecisions(db,principal.deviceId,MY_RULES_LIST)) {
    const decision = allowedDecision(db,principal,reader,row,MY_RULES_LIST);
    if (!decision || typeof decision.fields.rule_id !== 'string') continue;
    tasks.push({name:row.task,latestEntryId:row.id,fields:decision.fields});
    refs.set(decision.fields.rule_id,decision.ref);
  }
  const {rules} = buildRules({lists:[{name:MY_RULES_LIST,tasks}]},null,{includeHints:false});
  const options = {projects:scopes.projectIds};
  return [...new Set([...selectStandingRules(rules,options),...selectMatchingRules(rules,turns[0]?.text ?? '',options)])]
    .slice(0,3).map(rule => ({role:'My Rules',text:safeWords(rule.when,rule.then),refs:[refs.get(rule.ruleId)!]}));
}

export function selectLiveFeedContext(db:Database,principal:FeedPrincipal,input:Input,
  selection?: {after?:string;purpose?:string;before?:ObservationBoundary}):LiveFeedContext|null {
  const select = ():LiveFeedContext|null => {
    const reader = new WorkFeedReader(db,principal);
    const primary = [input.request,...input.evidence];
    if (primary.length > 49 || primary.some(ref=>!isFeedEvidenceRef(ref) || reader.evidence(ref,false) === null)) return null;
    const scopes:FeedScopes = {...input.scopes,focusIds:[...input.scopes.focusIds]};
    const items:IntentItem[] = [];
    let sessionId:number|null = null;
    let memberSessions:number[]|undefined;
    let memberConversations:string[] = [];
    const groupRef = primary.find(ref=>ref.kind === 'group');
    if (groupRef?.kind === 'group') {
      const current = getIndexedEvidenceHead(db,principal.deviceId,'group',groupRef.key);
      if (!current || current.revision!==groupRef.revision) return null;
      const group = reader.evidence(groupRef) as {group:{anchor:string}};
      const members = db.query<{id:number;conversation:string},[string]>(`SELECT s.id,m.conversation
        FROM work_feed_group_members m JOIN sdk_sessions s ON s.platform_source=json_extract(m.conversation,'$[1]')
        AND s.content_session_id=json_extract(m.conversation,'$[2]') WHERE m.key=? AND NOT EXISTS
        (SELECT 1 FROM work_feed_group_members other WHERE other.conversation=m.conversation AND other.key<>m.key)`).all(groupRef.key);
      memberSessions = members.map(member=>member.id);
      memberConversations = members.map(member=>member.conversation);
      const anchor:FeedEvidenceRef = {kind:'session',conversation:group.group.anchor};
      if (!memberConversations.includes(anchor.conversation)) return null;
      if (isFeedEvidenceRef(anchor)) sessionId = sessionFor(db,principal.deviceId,anchor);
      const progress = getIndexedEvidenceHead(db,principal.deviceId,'progress',groupRef.key);
      if (progress) {
        const ref = {kind:'progress' as const,key:groupRef.key,revision:progress.revision};
        const value = reader.evidence(ref) as {summary?:string;ownerMove?:{what:string;since:string}}|null;
        if (value) {
          items.push({role:'Previous progress review',text:safeWords(value.summary),refs:[ref]});
          if (value.ownerMove?.since) items.push({role:'Unresolved owner decision since '+value.ownerMove.since,
            text:safeWords(value.ownerMove.what),refs:[ref]});
        }
      }
    }
    for (const ref of primary) sessionId ??= sessionFor(db,principal.deviceId,ref);
    const turns = sessionId ? ownerTurns(db,principal,reader,memberSessions ?? [sessionId]) : [];
    const anchor = sessionId ? localRef(db,principal.deviceId,'session',sessionId) : null;
    if (sessionId) {
      const first = db.query<{id:number},[number]>(`SELECT p.id FROM user_prompts p WHERE ${liveOwnerWhere}
        AND p.session_db_id=? ORDER BY p.created_at_epoch,p.id LIMIT 1`).get(sessionId);
      const earlier = first && trustedLiveOwnerPrompt(db,first.id) && localRef(db,principal.deviceId,'prompt',first.id);
      if (earlier) {
        const prior = reader.evidence(earlier) as {prompt_text?:string}|null;
        if (prior?.prompt_text) items.push({role:'Original owner ask',text:safeWords(prior.prompt_text),refs:[earlier]});
      }
    }
    for (const turn of turns.slice(0,3)) items.push({role:'Owner direction on '+new Date(turn.at).toISOString(),text:safeWords(turn.text),refs:[turn.ref]});
    const {areas,placements} = permittedFocus(db,principal,reader);
    if (!groupRef && anchor?.kind === 'session') memberConversations=[anchor.conversation];
    const placementsByArea = new Map<string,FeedEvidenceRef[]>();
    for (const conversation of memberConversations) {
      const placement = placements.get(conversation);
      if (!placement || !areas.has(placement.area)) continue;
      const refs = placementsByArea.get(placement.area) ?? [];
      refs.push(placement.ref);
      placementsByArea.set(placement.area,refs);
      if (scopes.focusIds.length<64 && !scopes.focusIds.includes(placement.area)) scopes.focusIds.push(placement.area);
    }
    for (const id of scopes.focusIds) {
      const area = areas.get(id);
      if (area) items.push({role:area.rank === null ? 'Saved focus' : 'Owner focus rank '+area.rank,text:safeWords(area.name,area.goal),
        refs:[area.ref,...(placementsByArea.get(id)?.slice(0,1) ?? [])]});
    }
    for (const goal of groundedGoals(db,principal,reader,turns)) items.push(goal.item);
    items.push(...selectedRules(db,principal,reader,scopes,turns));

    // Count the serialized identities too. The writer reserves the remaining
    // half of its single human-copy input for the cause and prior publication.
    const granted = new Set<string>();
    let chars = 0;
    const fits = (item:IntentItem) => {
      const refs = new Set([...granted,...item.refs.map(canonicalJson)]);
      const size = JSON.stringify(item).length;
      if (!item.text || refs.size>26 || chars+size>8600) return false;
      for (const key of refs) granted.add(key);
      chars+=size;
      return true;
    };
    const selected = items.filter(fits);
    const definitions:LiveFeedDefinition[] = [];
    let lastCandidate:string|undefined;
    const options = {...reader.options('feed-definition'),candidateLimit:32,matchingScopes:scopes};
    const page = (after?:string) => listFeedRecords(db,{...options,limit:1,
      before:after ? encodeFeedCursor(0,after) : undefined,visitCandidate:key=>{lastCandidate=key;}}).items;
    let candidates;
    if (!selection) {
      candidates = listFeedRecords(db,{...options,limit:4}).items;
    } else if (selection.purpose) {
      const record = selection.purpose === 'general' ? null : reader.get('feed-definition',selection.purpose);
      candidates = record?.kind === 'feed-definition' && applies(record.value,scopes) ? [record] : [];
    } else {
      candidates = page(selection.after);
      if (selection.after && !lastCandidate) candidates = page();
    }
    // listFeedRecords checks one extra visible item for pagination. A selected
    // record owns the position. With an entirely denied page, skip what was
    // examined on the next independently admitted cause.
    const lastDefinition = candidates[0]?.key ?? lastCandidate;
    for (const record of candidates) {
      if (record.kind !== 'feed-definition') continue;
      const definition:LiveFeedDefinition = {id:record.key,revision:record.revision,instruction:record.value.instruction,related:[]};
      const size = JSON.stringify(definition).length;
      if (chars+size>8600) continue;
      chars+=size;
      definition.related = relatedWork(db,principal,reader,scopes,record.value,input).filter(fits);
      definitions.push(definition);
      if (definitions.length===4) break;
    }
    // Saved observations can inform this independently admitted cause. Optional
    // background uses only the capacity left by owner intent and custom work.
    const observations = selection?.before
      ? requestObservations(db,reader,principal.deviceId,input,memberSessions,selection.before).filter(fits)
      : [];
    return {items:selected,observations,definitions,scopes,priority:directionStrength(turns,Date.now()),lastDefinition};
  };
  return db.inTransaction ? select() : db.transaction(select)();
}
