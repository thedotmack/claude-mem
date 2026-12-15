import type { Database } from 'bun:sqlite';
import type { FeedAsset, FeedEntry, FeedEvidenceRef } from '../../src/shared/work-feed.js';
import { workFeedAssetId, workFeedEntryId } from '../../src/services/work-view/shared-records.mjs';

export const writer = 'device-a';
export const project = 'work';
export const owner = 'owner-a';
export const scopes = {projectIds:[project],agentIds:['codex'],personIds:[],focusIds:[],instructionIds:[]};
export const prompt = {kind:'prompt',device:writer,row:'7'} as const;
export const observation = {kind:'observation',device:writer,row:'8'} as const;
const summary = {kind:'summary',device:writer,row:'9'} as const;
const work = {kind:'work-state',device:writer,row:'10'} as const;
export const groupId = 'g_0123456789ab';
const progress = {kind:'progress',key:groupId,revision:'1'} as const;
export const rule = {kind:'rule',device:writer,row:'11',key:'own_0123456789ab',revision:'1'} as const;
export const session = {kind:'session',conversation:JSON.stringify(['conversation','codex','abc'])} as const;

export function evidenceRows(db:Database,offset=0) {
  const origin = offset ? writer : null;
  const atOrigin = (id:number) => offset ? String(id) : null;
  db.query(`INSERT INTO sdk_sessions(id,platform_source,content_session_id,memory_session_id,project,cwd,user_prompt,custom_title,started_at,started_at_epoch)
    VALUES(?,'codex','abc','mem','work','/home/me/work','Prepare report','Report planning conversation','now',1)`).run(1+offset);
  db.query(`INSERT INTO user_prompts(id,session_db_id,content_session_id,prompt_number,prompt_text,created_at,created_at_epoch,origin_device_id,origin_local_id)
    VALUES(?,?,'abc',1,'Prepare report','now',2,?,?)`).run(7+offset,1+offset,origin,atOrigin(7));
  db.query(`INSERT INTO observations(id,memory_session_id,project,type,title,prompt_number,created_at,created_at_epoch,origin_device_id,origin_local_id)
    VALUES(?,'mem','work','feature','A result',1,'now',3,?,?)`).run(8+offset,origin,atOrigin(8));
  db.query(`INSERT INTO session_summaries(id,memory_session_id,project,request,completed,prompt_number,created_at,created_at_epoch,origin_device_id,origin_local_id)
    VALUES(?,'mem','work','Prepare report','Wrote a report',1,'now',4,?,?)`).run(9+offset,origin,atOrigin(9));
  const insert = db.query(`INSERT INTO work_state_entries(id,project,list_name,fields,created_at,created_at_epoch,origin_device_id,origin_local_id)
    VALUES(?,'work',?,?,'now',5,?,?)`);
  insert.run(10+offset,'tasks',JSON.stringify({task:'Review report'}),origin,atOrigin(10));
  insert.run(11+offset,'my-rules',JSON.stringify({task:'Rule: '+rule.key,rule_id:rule.key,then:'Verify sources'}),origin,atOrigin(11));
}

export const entry = (cause:string,patch:Partial<FeedEntry> = {}): FeedEntry => ({
  id:workFeedEntryId(writer,cause,patch.purpose ?? 'general'),originDeviceId:writer,cause,purpose:'general',createdAt:10,
  headline:'Report ready',body:'The requested report is ready.',request:prompt,evidence:[observation],assetIds:[],scopes,...patch,
});
export const putEntry = (e:FeedEntry) => ({kind:'feed-entry',key:e.id,value:e});

export function linkedEvidenceFixture() {
  const group = {kind:'group', key:groupId, revision:'1'} as const;
  const supporting = workFeedAssetId(writer,'written','appendix','1');
  const id = workFeedAssetId(writer,'written','report','1');
  const refs: FeedEvidenceRef[] = [
    prompt, observation, summary, session, work, rule, group, progress,
    {...progress,facet:'milestone',index:0}, {...progress,facet:'outcome'},
  ];
  const appendix: FeedAsset = {
    id:supporting, originDeviceId:writer, sourceEventId:'written', outputSlot:'appendix', version:'1',
    title:'Source appendix', assetType:'pdf', eventAt:9, availability:'origin-only',
    provenance:[prompt], inspectionRefs:[], scopes,
  };
  const asset: FeedAsset = {
    ...appendix, id, outputSlot:'report', title:'Final report', provenance:refs.slice(0,4),
    inspectionRefs:[...refs.slice(4),{kind:'asset',key:supporting}],
  };
  const report = entry('report',{evidence:refs, assetIds:[supporting]});
  const records = [
    {kind:'group',key:groupId,value:{group:{title:'Report group',anchor:session.conversation},members:[session.conversation]}},
    {kind:'progress',key:groupId,value:{groupId,state:'shipped',percent:100,summary:'Reviewed the report',
      milestones:[{text:'Review complete'}],outcome:{landed:{text:'Report is ready'}}}},
    ...[appendix,asset].map(value => ({kind:'feed-asset',key:value.id,value})),
    putEntry(report),
  ];
  return {report, asset, appendix, records};
}

// Expected saved content, independently specified for the Feed and Library readers.
export const reportSources = [
  ['Original request','Prepare report'], ['Observation','A result'], ['Session summary','Wrote a report'],
  ['Conversation','Report planning conversation'], ['Work list','Review report'], ['Rule','Verify sources'],
  ['Request group','Report group'], ['Progress review','Reviewed the report'], ['Milestone','Review complete'],
  ['Outcome','Report is ready'], ['Deliverable','Source appendix'],
] as const;
