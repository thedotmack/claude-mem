import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFeedIndexSchema } from '../../../src/services/sqlite/feed-index-schema.js';
import { feedRequestKey } from '../../../src/services/work-view/feed-index-query.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { selectLiveFeedContext } from '../../../src/services/work-view/live-feed-context.js';
import { authorRecordedFeedChange, prepareLiveFeedTurn } from '../../../src/services/work-view/live-feed-author.js';
import { forYouSignals } from '../../../src/services/work-view/live-feed-intent.js';
import { WorkFeedReader } from '../../../src/services/work-view/feed-reader.js';
import { listFeedRecords } from '../../../src/services/work-view/feed-index.js';
import { workFeedEntryId, workFeedDefinitionId } from '../../../src/services/work-view/shared-records.mjs';
import { isSharedProjectionValue } from '../../../src/services/work-view/shared-projection.mjs';
import { publishSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { nativeClaudeOwnerTurn } from '../../../src/cli/live-owner-submit.js';
import type { FeedEvidenceRef, FeedScopes } from '../../../src/shared/work-feed.js';

const principal = {deviceId:'deviceA',readerId:'ownerA'};
const scopes:FeedScopes = {projectIds:['checkout'],agentIds:['coder'],focusIds:[],instructionIds:[],personIds:[]};
const at = new Date(2026,11,12,11,15).getTime();
const cleanups:(()=>void)[] = [];
afterEach(()=>{ for (const close of cleanups.splice(0)) close(); });
const prompt = (row:number) => ({kind:'prompt' as const,device:principal.deviceId,row:String(row)});
const conversation = (session:number) => JSON.stringify(['conversation','claude','session'+session]);

function fixture() {
  const db = new Database(':memory:');
  cleanups.push(()=>db.close());
  const store = new SessionStore(db);
  for (const id of [1,2,3]) db.query(`INSERT INTO sdk_sessions(id,platform_source,content_session_id,memory_session_id,project,started_at,started_at_epoch)
    VALUES(?,'claude',?,?,?,'now',1)`).run(id,'session'+id,'memory'+id,id===3 ? 'hidden' : 'checkout');
  let clock = at;
  const turn = (session:number,text:string,owner=true,native:string|null=null,agent='') =>
    store.saveUserPrompt('session'+session,store.getPromptNumberFromUserPrompts('session'+session,session)+1,text,session,native ?? undefined,undefined,++clock,agent,owner);
  const state = (list:string,fields:Record<string,unknown>) => Number(db.query(`INSERT INTO work_state_entries(project,list_name,fields,created_at,created_at_epoch)
    VALUES('home',?,?,'now',?)`).run(list,JSON.stringify(fields),++clock).lastInsertRowid);
  const publish = (kind:string,key:string,value:unknown) => publishSharedRecords(db,{deviceId:principal.deviceId,project:'feed',
    validateValue:isSharedProjectionValue,updates:[{kind,key,value}]});
  const entry = (request:number,cause:string,focus:string[]=[],requestRef:FeedEvidenceRef=prompt(request)) => {
    const id = workFeedEntryId(principal.deviceId,cause,'general');
    publish('feed-entry',id,{id,cause,originDeviceId:principal.deviceId,purpose:'general',createdAt:++clock,headline:'Updated report',
      body:'The report changed.',request:requestRef,evidence:[prompt(request)],assetIds:[],scopes:{...scopes,focusIds:focus}});
    return id;
  };
  return {db,store,turn,state,publish,entry};
}

test('request history uses a bounded window, exact prompt ownership or unambiguous group membership',()=>{
  const {db,turn,publish} = fixture();
  const original = prompt(turn(1,'Fix checkout'));
  const later = prompt(turn(1,'Rewrite the catalogue'));
  turn(2,'Review the payment terminal');
  const save = (session:number,number:number,title:string,agent='coder') => {
    const row = db.query(`INSERT INTO observations(memory_session_id,project,type,title,prompt_number,agent_id,created_at,created_at_epoch)
      VALUES(?,'checkout','discovery',?,?,?,'now',?)`).run('memory'+session,title,number,agent,at+100);
    return {kind:'observation' as const,device:principal.deviceId,row:String(row.lastInsertRowid)};
  };
  save(1,1,'Older release condition outside the candidate window');
  for (let i=0;i<24;i++) save(1,2,'Unrelated catalogue finding '+i);
  save(1,1,'Excluded reviewer observation','another-agent');
  save(1,1,'Payment approval is required.');
  save(2,1,'Terminal verification is required.');
  const fresh = save(1,1,'Payment tests passed.');
  const items = (request:FeedEvidenceRef,cause=fresh) => {
    const writer = prepareLiveFeedTurn(db,principal,{request,scopes,evidence:[request],fresh:[cause],
      observationHistory:{throughId:Number(cause.row)-1,currentRows:[Number(cause.row)]}})!;
    return (JSON.parse(writer.prompt.split('\n').at(-1)!).items as Array<{role:string;text:string}>)
      .filter(i=>i.role==='Earlier saved observation').map(i=>i.text);
  };
  expect(items(original)).toEqual(['Payment approval is required.']);
  // A later checkpoint under another ask cannot borrow the original prompt's observations.
  expect(items(original,save(1,2,'Catalogue tests passed.'))).toEqual([]);
  expect(items(later)).toEqual([]);

  const key='g_0123456789ab';
  const group=(members:string[])=>({group:{anchor:members[0],title:'Payment release'},members});
  publish('group',key,group([conversation(1),conversation(2)]));
  const groupRequest = {kind:'group' as const,key,revision:'1'};
  expect(items(groupRequest)).toHaveLength(4);
  expect(items(groupRequest)).toContain('Terminal verification is required.');
  publish('group','g_012345abcdef',group([conversation(2)]));
  expect(items(groupRequest)).not.toContain('Terminal verification is required.');
});

test('verified submissions, edited focus and scoped rules select only grounded owner context',()=>{
  const {db,turn,state} = fixture();
  const first = turn(1,'fix checkout today');
  turn(1,'fix checkout today');
  turn(1,'instead verify payment receipts');
  turn(1,'scheduled reminder to repeat deployment',false);
  turn(1,'imported duplicate of the checkout task',true,'transcript:dup');
  turn(1,'work from an agent',true,null,'agent2');
  state('my-focus',{task:'Placement: '+conversation(1),anchor_conversation_key:conversation(1),placed_by:'owner',focus_area_id:'receipts'});
  const focus = {task:'Focus area: receipts',focus_area_id:'receipts',name:'Payments',goal:'Produce receipts',status:'kept',decided_by:'owner',owner_rank:1};
  state('my-focus',focus);
  state('my-focus',{...focus,decided_by:'system',name:'Stale generated focus'});
  state('owner-goals',{task:'Ask: Checkout',goal_kind:'ask',title:'Restore checkout',status:'todo',
    evidence:'2026-12-12 11:15 | instead verify payment receipts'});
  const rule = {rule_id:'own_0123456789ab',task:'Rule: own_0123456789ab',set_by:'owner',scope_tier:'project',scope_name:'checkout',
    then:'Check the receipt totals',status:'on'};
  state('my-rules',rule);
  const select = ()=>selectLiveFeedContext(db,principal,{request:prompt(first),evidence:[prompt(first)],scopes})!;
  const result = select();
  expect(result.scopes.focusIds).toEqual(['receipts']);
  expect(result.items.filter(i=>i.role.startsWith('Owner direction')).map(i=>i.text)).toEqual(['instead verify payment receipts','fix checkout today','fix checkout today']);
  expect(result.items.map(i=>i.text)).toContain('Check the receipt totals');
  expect(result.items.find(i=>i.role==='Owner focus rank 1')?.text).toBe('Payments Produce receipts');
  expect(result.items.find(i=>i.role==='Open owner goal')?.refs).toHaveLength(2);
  state('my-focus',{...focus,owner_rank:2,name:'Updated checkout objective'});
  state('my-rules',{...rule,status:'off'});
  expect(select().items.map(i=>i.text)).not.toContain('Check the receipt totals');
  expect(select().items.find(i=>i.role==='Owner focus rank 2')?.text).toContain('Updated checkout objective');
});

test('For you pages on current evidenced repetition, urgency and owner order; a false repeat has no weight',()=>{
  const {db,turn,state,entry} = fixture();
  const first = turn(1,'verify totals');
  const second = turn(2,'inspect invoices');
  const a = entry(first,'first',['billing']), b=entry(second,'second',['audit']);
  const list = (before?:string|null) => {
    const reader = new WorkFeedReader(db,principal);
    return listFeedRecords(db,{...reader.options('feed-entry'),filters:{project:'checkout',agent:'coder'},limit:1,before,
      rankSignals:()=>forYouSignals(db,principal,reader,at+1000)});
  };
  expect(list().items[0].key).toBe(b);
  for (let i=0;i<6;i++) turn(1,'urgent verify totals',false);
  expect(list().items[0].key).toBe(b);
  turn(1,'verify totals');
  expect(list().items[0].key).toBe(a);
  const focus = {task:'Focus area: audit',focus_area_id:'audit',status:'kept',decided_by:'owner',name:'Audit',owner_rank:1};
  state('my-focus',focus);
  expect(list().items[0].key).toBe(b);
  expect(list(list().nextCursor).items[0].key).toBe(a);
  expect(JSON.parse((db.query('SELECT fields FROM work_state_entries WHERE list_name=?').get('my-focus') as {fields:string}).fields).owner_rank).toBe(1);
});

test('For you lifts the prerequisite named by the owner until they redirect work, with manual order first',()=>{
  const {db,turn,state,publish,entry} = fixture();
  const seed = (session:number,key:string,ask:string,focus:string) => {
    const first = turn(session,ask);
    publish('group',key,{group:{title:ask,anchor:conversation(session)},members:[conversation(session)]});
    return entry(first,focus,[focus],{kind:'group',key,revision:'1'});
  };
  const reportKey = 'g_abcdef123456';
  const report = seed(1,reportKey,'Prepare the cost report','report');
  const forecast = seed(2,'g_123456abcdef','Write the forecast','forecast');
  const page = () => {
    const reader = new WorkFeedReader(db,principal);
    return listFeedRecords(db,{...reader.options('feed-entry'),rankSignals:()=>forYouSignals(db,principal,reader,at+1000)}).items;
  };
  const order = () => page().map(item=>item.key);
  const reportRank = () => page().find(item=>item.key===report)?.rank;
  const originalRank = reportRank();
  const link = new URL('http://localhost:37777/');
  link.searchParams.set('view','requests');
  link.searchParams.set('request',JSON.stringify(['overall-request',reportKey]));
  const wait = 'This request depends on '+link.href;
  expect(order()).toEqual([forecast,report]);
  turn(2,wait,false);
  expect(order()).toEqual([forecast,report]);
  turn(2,wait);
  expect(order()).toEqual([report,forecast]);
  turn(2,'Use /tmp/forecast.csv and proceed independently');
  expect(order()).toEqual([forecast,report]);
  expect(reportRank()).toBe(originalRank);
  turn(2,'This request depends on https://example.com/work'+link.search);
  expect(order()).toEqual([forecast,report]);
  turn(2,'This request depends on https://cmem.ai/work'+link.search);
  expect(order()).toEqual([report,forecast]);
  state('my-focus',{task:'Focus area: forecast',focus_area_id:'forecast',status:'kept',decided_by:'owner',name:'Forecast',owner_rank:1});
  expect(order()).toEqual([forecast,report]);
  db.query('INSERT INTO private_prompt_turns(session_db_id,prompt_number,created_at_epoch) VALUES(2,1,1)').run();
  expect(order()).toEqual([report]);
  expect(reportRank()).toBe(originalRank);
});

test('custom comparison loads authorized work of a second agent with original refs',()=>{
  const {db,turn,publish} = fixture();
  const first = turn(1,'review checkout layout');
  db.query(`INSERT INTO observations(id,memory_session_id,project,type,prompt_number,title,agent_id,created_at,created_at_epoch)
    VALUES(10,'memory2','checkout','feature',1,'Checkout layout migration','designer','now',10)`).run();
  const id = workFeedDefinitionId(principal.readerId,'overlap');
  const def = {id,ownerId:principal.readerId,instruction:'Look for duplicated work',scopes:{...scopes,agentIds:['coder','designer']}};
  publish('feed-definition',id,def);
  const context = ()=>selectLiveFeedContext(db,principal,{request:prompt(first),evidence:[prompt(first)],scopes})!;
  expect(context().definitions[0].related[0]).toEqual({role:'Related work by designer',text:'Checkout layout migration',
    refs:[{kind:'observation',device:principal.deviceId,row:'10'}]});
  db.query('INSERT INTO private_prompt_turns(session_db_id,prompt_number,created_at_epoch) VALUES(2,1,1)').run();
  expect(context().definitions[0].related).toEqual([]);
  publish('feed-definition',id,{...def,instruction:'Only follow missing deliverables'});
  expect(context().definitions[0]).toMatchObject({revision:'2',instruction:'Only follow missing deliverables'});
  expect(selectLiveFeedContext(db,{...principal,readerId:'different'},{request:prompt(first),evidence:[prompt(first)],scopes})?.definitions).toEqual([]);
});

test('Claude hook confirms the native human record, filters agent first text and refuses stale or scheduled turns',()=>{
  const root=mkdtempSync(join(tmpdir(),'live-origin-'));
  cleanups.push(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'projects','checkout'),{recursive:true});
  const path = join(root,'projects','checkout','real.jsonl');
  const text = 'Please review the checkout and receipt totals for the latest billing changes. '.repeat(4);
  const row = {type:'user',sessionId:'real',entrypoint:'cli',origin:{kind:'human'},uuid:'native1',timestamp:new Date(at).toISOString(),message:{content:text}};
  const save = (...rows:unknown[])=>writeFileSync(path,rows.map(r=>JSON.stringify(r)).join('\n'));
  const read = ()=>nativeClaudeOwnerTurn(path,'real',text,at+10,root);
  save(row);
  expect(read()).toBe('live-claude:native1');
  expect(nativeClaudeOwnerTurn(path,'real',text,at+30_001,root)).toBeUndefined();
  save(row,{...row,isMeta:true,uuid:'scheduled'});
  expect(read()).toBeUndefined();
  save({type:'assistant',timestamp:new Date(at-5000).toISOString(),message:{content:text}},row);
  expect(read()).toBeUndefined();
});

test('published owner direction retains its order on another replica, with different row IDs and no live marker',()=>{
  const local=fixture(),remote=fixture();
  const first=local.turn(1,'review payment totals'),again=local.turn(1,'review payment totals');
  const other=local.turn(2,'confirm invoice');
  const record = (id:number,refs:number[],time:number)=>{
    const result=authorRecordedFeedChange(local.db,principal,{request:prompt(id),evidence:refs.map(prompt),scopes,
      fresh:[prompt(refs[0])],createdAt:time,headline:'Payment requirements updated',body:'The owner clarified the payment request.'});
    expect(result.changed).toBe(1);
  };
  record(first,[again,first],10);
  record(other,[other],20);
  const rows = local.db.query<{id:number;session_db_id:number;content_session_id:string;prompt_number:number;prompt_text:string;created_at:string;created_at_epoch:number},[]>(
    'SELECT * FROM user_prompts').all();
  for(const row of rows) remote.db.query(`INSERT INTO user_prompts(id,session_db_id,content_session_id,prompt_number,prompt_text,created_at,created_at_epoch,origin_device_id,origin_local_id)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(row.id+200,row.session_db_id,row.content_session_id,row.prompt_number,row.prompt_text,row.created_at,row.created_at_epoch,principal.deviceId,String(row.id));
  for(const row of local.db.query<{id:number;project:string;list_name:string;fields:string;created_at:string;created_at_epoch:number},[]>('SELECT * FROM work_state_entries').all()) {
    remote.db.query(`INSERT INTO work_state_entries(id,project,list_name,fields,created_at,created_at_epoch,origin_device_id,origin_local_id)
      VALUES(?,?,?,?,?,?,?,?)`).run(row.id+300,row.project,row.list_name,row.fields,row.created_at,row.created_at_epoch,principal.deviceId,String(row.id));
  }
  const page = (db:Database,deviceId:string)=>{
    const user={...principal,deviceId};
    const reader=new WorkFeedReader(db,user);
    return listFeedRecords(db,{...reader.options('feed-entry'),rankSignals:()=>forYouSignals(db,user,reader,at+1000)}).items.map(i=>i.value);
  };
  expect(page(remote.db,'replica')).toEqual(page(local.db,principal.deviceId));
  expect(page(remote.db,'replica')[0]).toMatchObject({request:prompt(first)});
  remote.db.query("UPDATE user_prompts SET sync_rev='2' WHERE origin_local_id=?").run(String(again));
  expect(page(remote.db,'replica')[0]).toMatchObject({request:prompt(other)});
});

test('the saved group key collects genuine member directions and placements once, and forgets moved or denied members',()=>{
  const {db,turn,state,publish} = fixture();
  const first=turn(1,'publish the billing report');
  turn(2,'address daily costs today');
  const key='g_abcdef123456', peer='g_123456abcdef';
  const ref=(revision:string)=>({kind:'group' as const,key,revision});
  const group=(anchor:number,members:number[])=>({group:{title:'Billing',anchor:conversation(anchor)},members:members.map(conversation)});
  publish('group',key,group(1,[1,2]));
  const user={...principal,excludedProjects:'hidden',workspaceAccount:'ownerA'};
  const rank=()=>forYouSignals(db,user,new WorkFeedReader(db,user),at+1000).requests[feedRequestKey(ref('1'))];
  const context=(revision:string)=>selectLiveFeedContext(db,user,{request:ref(revision),evidence:[prompt(first)],scopes});
  expect(rank()).toBe(48);
  // Upgrade an existing request index: build pointers from its already
  // validated heads without republishing or changing the owner’s activity.
  db.exec('DROP TABLE work_feed_group_members');
  createFeedIndexSchema(db);
  createFeedIndexSchema(db);
  expect(db.query('SELECT conversation FROM work_feed_group_members WHERE key=? ORDER BY conversation').all(key))
    .toEqual([1,2].map(i=>({conversation:conversation(i)})));
  // Foreign transcript text and automatic repeats never count as owner priority.
  const imported = turn(2,'address daily costs today',true,'transcript:import');
  db.query('UPDATE user_prompts SET workspace_sync_account=? WHERE id=?').run(user.workspaceAccount,imported);
  turn(2,'address daily costs today',false);
  expect(rank()).toBe(48);
  for (let i=0;i<6;i++) turn(2,'address daily costs today');
  expect(rank()).toBe(72);
  expect(context('1')?.items.find(i=>i.role==='Original owner ask')?.text).toBe('publish the billing report');
  expect(context('1')?.items.filter(i=>i.role.startsWith('Owner direction')).every(i=>i.text==='address daily costs today')).toBe(true);
  state('my-focus',{task:'Focus area: finance',name:'Finance',focus_area_id:'finance',status:'kept',decided_by:'owner',owner_rank:1});
  state('my-focus',{task:'Placement: '+conversation(2),anchor_conversation_key:conversation(2),focus_area_id:'finance',placed_by:'owner'});
  expect(rank()).toBe(1072);
  expect(context('1')?.scopes.focusIds).toEqual(['finance']);
  publish('group',peer,group(2,[2]));
  expect(rank()).toBe(36);
  expect(context('1')?.scopes.focusIds).toEqual([]);
  publish('group',key,group(1,[1]));
  expect(rank()).toBe(36);
  expect(context('2')?.items.some(i=>i.text.includes('daily costs'))).toBe(false);
  // Losing access to any member removes the entire group's weight. Its prior
  // revisions and the anchor's still-readable prompt cannot reopen it.
  publish('group',key,group(1,[1,3]));
  expect(rank()).toBeUndefined();
  expect(context('3')).toBeNull();
  expect(context('2')).toBeNull();
});
