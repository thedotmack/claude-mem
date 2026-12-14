import type { Database } from 'bun:sqlite';
import { type FeedEvidenceRef } from '../../shared/work-feed.js';
import { canonicalJson } from '../sync/CanonicalContent.js';
import { WorkFeedReader, type FeedPrincipal } from './feed-reader.js';
import { listFeedRecords } from './feed-index.js';
import { feedRequestKey } from './feed-index-query.js';
import { isFeedEvidenceRef, safeDisclosure } from './work-feed-schema.js';
import { resolveEvidenceRef, stableEvidenceRef } from './shared-projection.mjs';
import { liveOwnerColumns, liveOwnerWhere, plausibleLiveOwnerPrompt, type OwnerTurn } from './live-feed-owner-prompt.js';
import { MY_FOCUS_LIST } from './my-focus.mjs';
import { MY_RULES_LIST } from './my-rules.mjs';
import { OWNER_GOALS_LIST } from './owner-goals.mjs';
import { isClosedWorkStateStatus } from './work-state-status.mjs';

export type Fields = Record<string, unknown>;
export type IntentItem = { role:string; text:string; refs:FeedEvidenceRef[] };
export interface StateRow { id:number; project:string; fields:string; sync_rev:string; task:string }
const decisionsSql = "list_name IN ('my-focus','my-rules','owner-goals')";
const stateOrder = 'created_at_epoch DESC,coalesce(origin_device_id,?) DESC,coalesce(CAST(origin_local_id AS INTEGER),id) DESC';
export const localRef = (db: Database, device: string, kind: string, id: number) => {
  const ref = stableEvidenceRef(db,kind,id,device);
  return isFeedEvidenceRef(ref) ? ref : null;
};

// Examine a bounded set of recently edited decisions. Resolve each task to its
// actual head, including a later revocation or an older explicit owner override.
export function currentDecisions(db:Database,device:string,list:string): StateRow[] {
  const candidates = db.query<{task:string},[string]>(`SELECT DISTINCT task FROM
    (SELECT json_extract(fields,'$.task') AS task FROM work_state_entries WHERE ${decisionsSql} AND list_name=? AND json_valid(fields)
      ORDER BY created_at_epoch DESC,id DESC LIMIT 256) WHERE task IS NOT NULL`).all(list);
  const head = db.query<StateRow,[string,string,string]>(`SELECT id,project,fields,sync_rev,json_extract(fields,'$.task') AS task
    FROM work_state_entries WHERE ${decisionsSql} AND list_name=? AND json_valid(fields) AND json_extract(fields,'$.task')=?
    ORDER BY ${stateOrder} LIMIT 1`);
  const decision = db.query<StateRow,[string,string,string]>(`SELECT id,project,fields,sync_rev,json_extract(fields,'$.task') AS task
    FROM work_state_entries WHERE ${decisionsSql} AND list_name=? AND json_valid(fields) AND json_extract(fields,'$.task')=?
      AND (json_extract(fields,'$.decided_by') IN ('owner','owner-restore') OR json_extract(fields,'$.placed_by')='owner')
    ORDER BY ${stateOrder} LIMIT 1`);
  const current:StateRow[] = [];
  for (const {task} of candidates) {
    if (list === MY_FOCUS_LIST) {
      const owner = decision.get(list,task,device);
      if (owner && JSON.parse(owner.fields).decided_by !== 'owner-restore') { current.push(owner); continue; }
    }
    const row = head.get(list,task,device);
    if (row) current.push(row);
  }
  return current;
}

export interface Direction extends OwnerTurn { ref:FeedEvidenceRef; conversation:string }
export function ownerTurns(db:Database, principal:FeedPrincipal, reader:WorkFeedReader, sessionIds?:number[]):Direction[] {
  const rows = db.query<OwnerTurn & {platform:string;conversationId:string},Array<string|number>>(`SELECT ${liveOwnerColumns},
      s.platform_source AS platform,s.content_session_id AS conversationId FROM user_prompts p
      JOIN sdk_sessions s ON s.id=p.session_db_id WHERE ${liveOwnerWhere} ${sessionIds ? 'AND p.session_db_id IN (SELECT value FROM json_each(?))' : ''}
      ORDER BY p.created_at_epoch DESC,p.id DESC LIMIT ?`).all(...(sessionIds ? [JSON.stringify(sessionIds),12] : [128]));
  const turns:Direction[] = [];
  for (const row of rows) {
    const ref = localRef(db,principal.deviceId,'prompt',row.id);
    if (ref && reader.evidence(ref,false) && plausibleLiveOwnerPrompt(row.text) && safeDisclosure(row.text)) {
      turns.push({...row,ref,conversation:JSON.stringify(['conversation',row.platform,row.conversationId])});
    }
  }
  return turns;
}

export function safeWords(...parts:unknown[]):string {
  return parts.filter((p):p is string => typeof p === 'string' && !!p.trim() && safeDisclosure(p))
    .join(' ').replace(/\s+/g,' ').trim().slice(0,480);
}

export function allowedDecision(db:Database, principal:FeedPrincipal, reader:WorkFeedReader, row:StateRow, list:string) {
  const fields:Fields = JSON.parse(row.fields);
  const stable = localRef(db,principal.deviceId,'work-state',row.id);
  if (!stable || !('device' in stable)) return null;
  const ref = list === MY_RULES_LIST ? {...stable,kind:'rule',key:fields.rule_id,revision:row.sync_rev} : stable;
  return isFeedEvidenceRef(ref) && reader.evidence(ref,false) ? {fields,ref} : null;
}

export function permittedFocus(db:Database, principal:FeedPrincipal, reader:WorkFeedReader) {
  const areas = new Map<string,{name:string;goal:string;rank:number|null;ref:FeedEvidenceRef}>();
  const placements = new Map<string,{area:string;ref:FeedEvidenceRef}>();
  for (const row of currentDecisions(db,principal.deviceId,MY_FOCUS_LIST)) {
    const decision = allowedDecision(db,principal,reader,row,MY_FOCUS_LIST);
    if (!decision) continue;
    const {fields:f,ref} = decision;
    if (typeof f.focus_area_id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(f.focus_area_id)) continue;
    if (row.task.startsWith('Placement: ') && typeof f.anchor_conversation_key === 'string') {
      placements.set(f.anchor_conversation_key,{area:f.focus_area_id,ref});
    } else if (row.task.startsWith('Focus area: ') && ['kept','suggested'].includes(String(f.status)) && !f.merged_into) {
      areas.set(f.focus_area_id,{name:safeWords(f.name),goal:safeWords(f.goal),
        rank:f.decided_by === 'owner' && typeof f.owner_rank === 'number' && Number.isSafeInteger(f.owner_rank) && f.owner_rank>0 ? f.owner_rank : null,ref});
    }
  }
  return {areas,placements};
}

export function groundedGoals(db:Database,principal:FeedPrincipal,reader:WorkFeedReader,turns:Direction[]) {
  const goals:{focus:string|undefined;item:IntentItem;conversations:string[]}[] = [];
  for (const row of currentDecisions(db,principal.deviceId,OWNER_GOALS_LIST)) {
    const decision = allowedDecision(db,principal,reader,row,OWNER_GOALS_LIST);
    if (!decision) continue;
    const {fields:f,ref} = decision;
    if (isClosedWorkStateStatus(f.status) || !['ask','open-ask','focus-area','priority'].includes(String(f.goal_kind))
      || typeof f.evidence !== 'string') continue;
    const lines = f.evidence.split('\n');
    if (!lines.length || lines.length > 8) continue;
    const sources:Direction[] = [];
    for (const line of lines) {
      const match = /^(\d{4}-\d\d-\d\d \d\d:\d\d) \| (.+)$/.exec(line);
      if (!match) break;
      const minute = Date.parse(match[1].replace(' ','T'));
      const candidates = turns.filter(turn => Math.floor(turn.at/60000) === minute/60000
        && turn.text.replace(/\s+/g,' ').includes(match[2].replace(/…$/u,'')));
      if (candidates.length !== 1) break;
      sources.push(candidates[0]);
    }
    if (sources.length !== lines.length) continue;
    const text = safeWords(f.title,f.goal,lines[0]);
    if (text) goals.push({focus:typeof f.focus_area_id === 'string' ? f.focus_area_id : undefined,
      item:{role:'Open owner goal',text,refs:[ref,...sources.map(t => t.ref)]},conversations:sources.map(t=>t.conversation)});
  }
  return goals;
}

export function directionStrength(turns:Direction[], now:number):number {
  const latest = turns[0];
  if (!latest) return 0;
  const objective = (s:string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const repetitions = turns.filter(t => objective(t.text) === objective(latest.text)).length;
  const ageDays = Math.max(0,Math.floor((now-latest.at)/86_400_000));
  return Math.max(0,32-ageDays) + Math.min(repetitions,8)*4
    + (/\b(urgent|today|before release|blocking|blocked|deadline)\b/i.test(latest.text) ? 12 : 0);
}

export function forYouSignals(db:Database,principal:FeedPrincipal,reader:WorkFeedReader,now:number) {
  const turns = ownerTurns(db,principal,reader);
  // Shared prompt payloads intentionally omit hook-specific author fields. A
  // receiving replica can use the source only after a permitted entry from
  // that same origin attests the exact revision. Silent turns stay local.
  const unique = new Set(turns.map(turn=>canonicalJson(turn.ref)));
  for (const entry of listFeedRecords(db,{...reader.options('feed-entry'),limit:64,candidateLimit:128}).items) {
    if (entry.kind!=='feed-entry' || entry.writer===principal.deviceId) continue;
    for (const proof of entry.value.ownerDirections ?? []) {
      const ref = proof.source, key = canonicalJson(ref);
      if (ref.device!==entry.writer || unique.has(key) || !reader.evidence(ref,false)) continue;
      const id = resolveEvidenceRef(db,ref,principal.deviceId);
      if (!id) continue;
      const row = db.query<OwnerTurn & {platform:string;conversationId:string},[number,string]>(`SELECT ${liveOwnerColumns},
        s.platform_source AS platform,s.content_session_id AS conversationId FROM user_prompts p
        JOIN sdk_sessions s ON s.id=p.session_db_id WHERE p.id=? AND p.sync_rev=?`).get(id,proof.revision);
      if (!row || !plausibleLiveOwnerPrompt(row.text) || !safeDisclosure(row.text)) continue;
      unique.add(key);
      turns.push({...row,ref,conversation:JSON.stringify(['conversation',row.platform,row.conversationId])});
    }
  }
  // Tie-break on the origin identity, not row allocation on this replica.
  turns.sort((a,b)=>b.at-a.at || canonicalJson(b.ref).localeCompare(canonicalJson(a.ref),'en'));

  turns.splice(128);
  const bySession = new Map<string,Direction[]>();
  for (const turn of turns) {
    const previous = bySession.get(turn.conversation) ?? [];
    previous.push(turn);
    bySession.set(turn.conversation,previous);
  }
  const {areas,placements} = permittedFocus(db,principal,reader);
  const goals = groundedGoals(db,principal,reader,turns);
  const manual = [...new Set([...areas.values()].flatMap(area => area.rank === null ? [] : [area.rank]))].sort((a,b)=>a-b);
  const focusWeights = new Map([...areas].map(([id,area]) => [id,area.rank === null ? 0 : (manual.length-manual.indexOf(area.rank))*1000]));
  const requests = new Map<string,number>();
  const authorized = new Set<string>();
  for (const conversation of new Set([...bySession.keys(),...placements.keys()])) {
    const sessionRef = {kind:'session' as const,conversation};
    if (!isFeedEvidenceRef(sessionRef) || !reader.evidence(sessionRef,false)) continue;
    authorized.add(conversation);
    const group = bySession.get(conversation) ?? [];
    const area = placements.get(conversation)?.area;
    const weight = directionStrength(group,now) + (goals.some(g=>g.conversations.includes(conversation)) ? 24 : 0)
      + (area ? focusWeights.get(area) ?? 0 : 0);
    for (const key of [canonicalJson(sessionRef),...group.map(t=>canonicalJson(t.ref))]) requests.set(key,weight);
  }
  // A request can span several conversations and its key need not be the
  // hash of this turn's conversation. Resolve current, unambiguous memberships.
  const members = db.query<{key:string;revision:string;conversation:string},[string]>(`SELECT m.key,h.revision,m.conversation
    FROM work_feed_group_members m JOIN work_feed_heads h ON h.kind='group' AND h.key=m.key AND h.deleted=0
    WHERE m.conversation IN (SELECT value FROM json_each(?)) AND NOT EXISTS
      (SELECT 1 FROM work_feed_group_members other WHERE other.conversation=m.conversation AND other.key<>m.key)`).all(JSON.stringify([...authorized]));
  const groups = new Map<string,{revision:string;conversations:Set<string>}>();
  for (const {key,revision,conversation} of members) {
    const group = groups.get(key) ?? {revision,conversations:new Set<string>()};
    group.conversations.add(conversation);
    groups.set(key,group);
  }
  for (const [key,{revision,conversations}] of groups) {
    const ref = {kind:'group' as const,key,revision};
    if (!reader.evidence(ref,false)) continue;
    const groupedTurns = turns.filter(turn=>conversations.has(turn.conversation));
    const openGoal = goals.some(goal=>goal.conversations.some(conversation=>conversations.has(conversation)));
    const rank = Math.max(0,...[...conversations].map(c=>focusWeights.get(placements.get(c)?.area ?? '') ?? 0));
    requests.set(feedRequestKey(ref),directionStrength(groupedTurns,now) + (openGoal ? 24 : 0) + rank);
  }
  return {requests:Object.fromEntries(requests),focus:Object.fromEntries(focusWeights)};
}
