import { installFeedContentJournal } from '../../../src/services/sqlite/feed-content-journal.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { FeedEvidenceRef } from '../../../src/shared/work-feed.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { WorkFeedReader } from '../../../src/services/work-view/feed-reader.js';
import { getIndexedEvidenceHead, listFeedRecords } from '../../../src/services/work-view/feed-index.js';
import { prepareLiveFeedTurn, claimLiveFeedTurn, commitLiveFeedTurn, authorRecordedFeedChange } from '../../../src/services/work-view/live-feed-author.js';
import { publishSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { isSharedProjectionValue } from '../../../src/services/work-view/shared-projection.mjs';
import { createFeedIndexSchema } from '../../../src/services/sqlite/feed-index-schema.js';
import { feedRequestKey } from '../../../src/services/work-view/feed-index-query.js';
import { workFeedDefinitionId } from '../../../src/services/work-view/shared-records.mjs';

const opened:Database[] = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });
const deviceId = 'laptop';
const principal = {deviceId,readerId:'owner'};
const scopes = {projectIds:['checkout'],agentIds:['engineer'],personIds:[],focusIds:[],instructionIds:[]};
const request = {kind:'prompt' as const,device:deviceId,row:'1'};
const ownerDecision = 'Choose whether to release the checkout fix.';

function fixture() {
  const db = new Database(':memory:'); opened.push(db);
  new SessionStore(db);
  db.query(`INSERT INTO sdk_sessions(id,platform_source,content_session_id,memory_session_id,project,user_prompt,started_at,started_at_epoch)
    VALUES(1,'codex','checkout','mem','checkout','Fix checkout','now',1)`).run();
  db.query(`INSERT INTO user_prompts(id,session_db_id,content_session_id,prompt_number,prompt_text,created_at,created_at_epoch)
    VALUES(1,1,'checkout',1,'Fix checkout','now',1)`).run();
  function observation(title:string) {
    const row = db.query(`INSERT INTO observations(memory_session_id,project,type,title,prompt_number,created_at,created_at_epoch)
      VALUES('mem','checkout','bugfix',?,1,'now',2)`).run(title);
    return {kind:'observation',device:deviceId,row:String(row.lastInsertRowid)} as const;
  }
  function summary(completed:string) {
    const row = db.query(`INSERT INTO session_summaries(memory_session_id,project,request,completed,next_steps,prompt_number,created_at,created_at_epoch)
      VALUES('mem','checkout','Fix checkout',?,?,1,'now',3)`).run(completed,ownerDecision);
    return {kind:'summary',device:deviceId,row:String(row.lastInsertRowid)} as const;
  }
  const prepare = (...fresh:FeedEvidenceRef[]) => prepareLiveFeedTurn(db,principal,{request,scopes,evidence:[request],fresh});
  const answer = (turn:NonNullable<ReturnType<typeof prepare>>,entries:unknown[],createdAt = 30) =>
    commitLiveFeedTurn(db,principal,turn,JSON.stringify({token:turn.token,entries}),{evidence:turn.input.fresh!,createdAt});
  const list = (readerId='owner') => listFeedRecords(db,new WorkFeedReader(db,{deviceId,readerId}).options('feed-entry')).items;
  const defId = workFeedDefinitionId('owner','overlap');
  function definition(instruction:string|null,id=defId) {
    publishSharedRecords(db,{deviceId,project:'checkout',validateValue:isSharedProjectionValue,updates:[{
      kind:'feed-definition',key:id,deleted:instruction===null,
      value:instruction===null ? null : {id,ownerId:'owner',instruction,scopes},
    }]});
  }
  return {db,observation,summary,prepare,answer,list,definition,defId};
}

const ready = {purpose:'general',headline:'Checkout is ready for review',body:'The payment retry fix passed checkout verification.',
  sources:['fresh:0'],ownerAction:{text:ownerDecision,source:'fresh:0'}};

describe('origin authorship',() => {
  test('six quiet observations and a checkpoint yield one sourced decision, then a later resolution',() => {
    const f = fixture();
    for (const fact of ['Read checkout tests','Read retry code','Located the payment handler',
      'Opened the checkout fixture','Inspected retry flow','Located the checkout case']) {
      const ref = f.observation(fact);
      const turn = f.prepare(ref)!;
      expect(claimLiveFeedTurn(f.db,principal,turn)).toBe(true);
      expect(f.answer(turn,[]).changed).toBe(0);
      expect(f.prepare(ref)).toBeNull();
    }
    expect(f.list()).toHaveLength(0);
    const checkpoint = f.summary('The payment retry fix passed checkout verification.');
    const turn = f.prepare(checkpoint)!;
    expect(turn.prompt).toContain('Fix checkout');
    expect(claimLiveFeedTurn(f.db,principal,turn)).toBe(true);
    expect(f.answer(turn,[ready]).changed).toBe(1);
    const first = f.list()[0];
    expect(first.value).toMatchObject({request,ownerAction:{text:ownerDecision,evidence:[checkpoint]},continuation:checkpoint});
    expect(f.prepare(checkpoint)).toBeNull();
    f.db.query("UPDATE session_summaries SET sync_rev='2' WHERE id=1").run();
    expect(f.prepare(checkpoint)).toBeNull();
    const cleared = f.observation('The owner approved the checkout release.');
    const next = f.prepare(cleared)!;
    expect(next.prompt).toContain(ready.headline);
    expect(claimLiveFeedTurn(f.db,principal,next)).toBe(true);
    expect(f.answer(next,[{purpose:'general',headline:'Checkout release approved',body:'The owner approved the checkout release.',
      sources:['fresh:0'],resolvesAttention:true}],40).changed).toBe(2);
    const history = f.list();
    expect(history).toHaveLength(2);
    expect(history[1].key).toBe(first.key);
    expect(history[1].value).toMatchObject({headline:ready.headline});
    expect(history[1].value).not.toHaveProperty('ownerAction');
    expect(f.db.query('SELECT SUM(attention) AS count FROM work_feed_requests').get()).toEqual({count:0});
  });

  test('a digest-only claim retires the exact underlying events across a failed send and regrouped source delivery',() => {
    const f = fixture();
    const a = f.observation('Checkout retry fix landed.');
    const b = f.observation('Checkout test is ready.');
    const first = f.prepare(a,b)!;
    const concurrent = f.prepare(b)!;
    expect(claimLiveFeedTurn(f.db,principal,first)).toBe(true);
    expect(claimLiveFeedTurn(f.db,principal,concurrent)).toBe(false);
    f.db.query("UPDATE observations SET title='Changed wording' WHERE id=?").run(a.row);
    expect(f.prepare(a)).toBeNull();
    expect(f.prepare(b,a)).toBeNull();
    expect(f.list()).toHaveLength(0);
    const columns = f.db.query<{name:string},[]>('PRAGMA table_info(work_feed_spent_causes)').all().map(c=>c.name);
    expect(columns).toEqual(['cause','scope_digest','last_definition']);
    expect(f.db.query<{cause:string},[]>('SELECT cause FROM work_feed_spent_causes').all().every(r=>/^[0-9a-f]{64}$/.test(r.cause))).toBe(true);
    expect(f.prepare(f.observation('The owner approved the release.'))).toBeTruthy();
  });

  test.each(['edit','remove','source revocation','owner change'] as const)('drops the complete in-flight answer following %s',change => {
    const f = fixture(); f.definition('Identify overlapping checkout tasks.');
    const ref = f.observation('Two agents fixed the same retry path.');
    const turn = f.prepare(ref)!;
    expect(turn.prompt).toContain('overlapping checkout');
    expect(claimLiveFeedTurn(f.db,principal,turn)).toBe(true);
    if (change==='edit') f.definition('Identify missing tests.');
    if (change==='remove') f.definition(null);
    if (change==='source revocation') f.db.query('INSERT INTO private_prompt_turns(session_db_id,prompt_number,created_at_epoch) VALUES(1,1,1)').run();
    const output = {token:turn.token,entries:[{purpose:f.defId,headline:'Checkout work overlaps',body:'Two agents fixed the same retry path.',sources:['fresh:0']}]};
    const current = change === 'owner change' ? {...principal,readerId:'another'} : principal;
    expect(commitLiveFeedTurn(f.db,current,turn,JSON.stringify(output),{createdAt:10,evidence:[ref]}).changed).toBe(0);
    expect(f.list()).toHaveLength(0);
  });

  test('a private instruction and an independent checkpoint share one paid allowance and retain separate audiences',() => {
    const f = fixture();
    const second = workFeedDefinitionId('owner','release');
    const instructions = {[f.defId]:'Find overlapping checkout work.',[second]:'Report changes to the checkout release.'};
    for (const [id,text] of Object.entries(instructions)) f.definition(text,id);
    const checkpoint = f.summary('Checkout verification passed. The payment fix is ready for review.');
    const otherTask = f.observation('A second engineer is correcting the same payment flow.');
    // Distinct agent scope, same permitted project.
    f.db.query("UPDATE observations SET agent_id='second-engineer' WHERE id=?").run(otherTask.row);
    const turn = f.prepare(checkpoint)!;
    const payload = JSON.parse(turn.prompt.split('\n').at(-1)!);
    expect(payload.definitions).toHaveLength(1);
    const purpose = payload.definitions[0].purpose as string;
    const unrelated = purpose === second ? f.defId : second;
    expect(turn.prompt).not.toContain(instructions[unrelated]);
    // The independently scoped definition in this fixture names the originating
    // engineer, so the second engineer's observation is outside its scope.
    expect(turn.prompt).not.toContain('A second engineer is correcting');
    let wakes=0;
    expect(claimLiveFeedTurn(f.db,principal,turn,()=>{wakes++;})).toBe(true);
    expect(wakes).toBe(1);
    expect(f.list('someone-else').map(r=>r.value)).toMatchObject([{purpose:'general',body:'The checkpoint reports “Checkout verification passed. The payment fix is ready for review.”'}]);
    f.definition(null,unrelated);
    const decision = {purpose,headline:'Checkout review is ready',body:'The payment fix is ready for review.',sources:['fresh:0']};
    expect(f.answer(turn,[decision]).changed).toBe(1);
    expect(f.list()).toHaveLength(2);
    expect(f.list().find(r=>r.value.purpose===purpose)?.value).toMatchObject({definitionGrants:[{id:purpose}]});
    expect(f.prepare(checkpoint)).toBeNull();
    f.definition(null,purpose);
    expect(f.list().map(r=>r.value.purpose)).toEqual(['general']);
  });

  test('successive fresh causes reach all eligible private instructions beyond a single candidate page',() => {
    const f=fixture();
    const ids=Array.from({length:35},(_,i)=>workFeedDefinitionId('owner','finding'+i));
    for (const id of ids) f.definition('Report a material change.',id);
    const selected:string[]=[];
    for (let i=0;i<=ids.length;i++) {
      const turn=f.prepare(f.observation('Checkout payment condition '+i+' changed.'))!;
      const [definition]=JSON.parse(turn.prompt.split('\n').at(-1)!).definitions;
      expect(definition).toBeTruthy();
      selected.push(definition.purpose);
      expect(claimLiveFeedTurn(f.db,principal,turn)).toBe(true);
      expect(f.answer(turn,[]).changed).toBe(0);
    }
    expect(new Set(selected.slice(0,-1))).toEqual(new Set(ids));
    expect(selected.at(-1)).toBe(selected[0]);
    expect(f.db.query('SELECT count(*) AS n FROM work_feed_spent_causes WHERE scope_digest IS NOT NULL').get()).toEqual({n:1});
  });

  test('an authorized cross-agent comparison retains both sources, without importing it into the general checkpoint',() => {
    const f=fixture();
    const value={id:f.defId,ownerId:'owner',instruction:'Identify duplicate checkout work.',
      scopes:{...scopes,agentIds:['engineer','second-engineer']}};
    publishSharedRecords(f.db,{deviceId,project:'checkout',validateValue:isSharedProjectionValue,
      updates:[{kind:'feed-definition',key:f.defId,value}]});
    const other=f.observation('A second engineer repaired the duplicate payment path.');
    f.db.query("UPDATE observations SET agent_id='second-engineer' WHERE id=?").run(other.row);
    const checkpoint=f.summary('The payment repair passed verification.');
    const turn=f.prepare(checkpoint)!;
    const [definition]=JSON.parse(turn.prompt.split('\n').at(-1)!).definitions;
    expect(turn.prompt).toContain('A second engineer repaired');
    expect(claimLiveFeedTurn(f.db,principal,turn)).toBe(true);
    const finding={purpose:f.defId,headline:'Both engineers repaired checkout',body:'Their work covers the same payment path.',
      sources:['fresh:0',definition.sources[0]]};
    expect(f.answer(turn,[finding]).changed).toBe(1);
    const entries=f.list();
    expect(entries.find(r=>r.value.purpose===f.defId)?.value.evidence).toContainEqual(other);
    const general=entries.find(r=>r.value.purpose==='general')!.value;
    expect(general.evidence).not.toContainEqual(other);
    expect(general.body).not.toContain('engineer');
    f.definition(null);
    expect(f.list().map(r=>r.value.purpose)).toEqual(['general']);
  });

  test('an uncited private prompt cannot publish its model output to the general audience',() => {
    const f = fixture(); f.definition('Identify duplicate work.');
    const turn = f.prepare(f.observation('Checkout retry handling changed.'))!;
    expect(claimLiveFeedTurn(f.db,principal,turn)).toBe(true);
    expect(f.answer(turn,[{purpose:'general',headline:'A private finding',body:'Details specific to the private instruction.',sources:['fresh:0']}]).changed).toBe(0);
    expect(f.list()).toHaveLength(0);
  });

  test('an unauthorized citation, a fabricated decision and a private locator each reject publication',() => {
    const f = fixture();
    for (const patch of [{sources:['fresh:0','missing']},{ownerAction:{text:'Approve an invoice',source:'fresh:0'}},{body:'Visit /home/alex/private'}]) {
      const turn = f.prepare(f.observation('A checkout test passed.'))!;
      expect(claimLiveFeedTurn(f.db,principal,turn)).toBe(true);
      expect(f.answer(turn,[{...ready,...patch}]).changed).toBe(0);
    }
    expect(f.list()).toHaveLength(0);
  });

  test('a second native transition may cite the first as context without spending it again',() => {
    const f = fixture();
    const first = f.observation('Checkout verification is complete.');
    const second = f.observation('The checkout fix shipped.');
    const change = {request,scopes,evidence:[first],createdAt:1,headline:'Verification passed',body:'Checkout verification is complete.'};
    expect(authorRecordedFeedChange(f.db,principal,change).changed).toBe(1);
    expect(authorRecordedFeedChange(f.db,principal,change).changed).toBe(0);
    expect(authorRecordedFeedChange(f.db,principal,{...change,headline:'Checkout shipped',body:'The checkout fix shipped.',createdAt:2,evidence:[second,first]}).changed).toBe(1);
    expect(f.list()).toHaveLength(2);
  });
  test('the origin can retain a resolved review as history, with both versions under live source grants',() => {
    const f = fixture();
    const key = 'g_123456789abc';
    const group = {kind:'group' as const,key,revision:'1'};
    const conversation = JSON.stringify(['conversation','codex','checkout']);
    const publish = (kind:string,value:unknown,deleted=false) => publishSharedRecords(f.db,{deviceId,project:'checkout',
      validateValue:isSharedProjectionValue,updates:[{kind,key,value,deleted}]});
    publish('group',{group:{anchor:conversation,title:'Checkout repair'},members:[conversation]});
    const review = {groupId:key,state:'in-progress',percent:90,summary:'The repair is ready.',reviewedConversations:[conversation]};
    publish('progress',{...review,ownerMove:{what:ownerDecision,since:'2026-01-02'}});
    const progress = () => {
      const head = getIndexedEvidenceHead(f.db,deviceId,'progress',key)!;
      return {kind:'progress' as const,key,revision:head.revision,valueHash:head.valueHash};
    };
    const before = progress();
    const update = {request:group,scopes,headline:'Checkout review',body:ownerDecision,createdAt:10,continuation:group};
    expect(authorRecordedFeedChange(f.db,principal,{...update,evidence:[before],ownerAction:{text:ownerDecision,evidence:[before]}}).changed).toBe(1);
    publish('progress',{...review,state:'shipped',percent:100,summary:'Release approved.'});
    const after = progress();
    expect(authorRecordedFeedChange(f.db,principal,{...update,evidence:[after],body:'Release approved.',createdAt:20,resolvesAttention:true}).changed).toBe(2);
    const history = f.list();
    expect(history).toHaveLength(2);
    expect(history[1].value).not.toHaveProperty('ownerAction');
    expect(new WorkFeedReader(f.db,principal).evidence(before)).toMatchObject({ownerMove:{what:ownerDecision}});
    expect(new WorkFeedReader(f.db,principal).evidence({...before,valueHash:'0'.repeat(43)})).toBeNull();
    publish('progress',null,true);
    expect(f.list()).toHaveLength(0);
    publish('progress',{...review,summary:'A new review.'});
    expect(f.list()).toHaveLength(0);
  });

  test.each([false,true])('a group rename preserves attention and rechecks historical and current members (existing journal %s)',installed => {
    const f=fixture();
    const key='g_abc123def456';
    const conversations=['checkout','old-member','new-member'].map(id => JSON.stringify(['conversation','codex',id]));
    for (const [i,name] of ['old-member','new-member'].entries()) {
      f.db.query(`INSERT INTO sdk_sessions(id,platform_source,content_session_id,memory_session_id,project,started_at,started_at_epoch)
        VALUES(?,'codex',?,?,'checkout','now',1)`).run(i+2,name,'mem-'+name);
    }
    const group=(title:string, member:number) => ({group:{title,anchor:conversations[0]},members:[conversations[0],conversations[member]]});
    const publish=(value:unknown,deleted=false) => publishSharedRecords(f.db,{deviceId,project:'checkout',
      validateValue:isSharedProjectionValue,updates:[{kind:'group',key,value,deleted}]});
    if (installed) installFeedContentJournal(f.db);
    publish(group('Checkout fix',1));
    const source=f.observation(ownerDecision);
    const change={request:{kind:'group' as const,key,revision:'1'},scopes,evidence:[source],createdAt:5,body:ownerDecision,
      headline:'Checkout release decision',ownerAction:{text:ownerDecision,evidence:[source]}};
    expect(authorRecordedFeedChange(f.db,principal,change).changed).toBe(1);
    publish(group('Checkout review',2));
    const entry=f.list()[0];
    if (!installed) installFeedContentJournal(f.db);
    expect(entry.value).toMatchObject({ownerAction:{text:ownerDecision},request:{kind:'group',key,revision:'1',valueHash:expect.any(String)}});
    expect(new WorkFeedReader(f.db,principal).evidence(change.request)).toBeNull();
    for (const session of [2,3]) {
      const high=f.db.query<{seq:number},[]>('SELECT coalesce(max(seq),0) seq FROM work_feed_content_journal').get()!.seq;
      f.db.query('INSERT INTO private_prompt_turns(session_db_id,prompt_number,created_at_epoch) VALUES(?,1,4)').run(session);
      expect(f.list()).toEqual([]);
      expect(f.db.query("SELECT 1 FROM work_feed_content_journal WHERE seq>? AND kind='feed-entry' AND key=?").get(high,entry.key)).toBeTruthy();
      f.db.query('DELETE FROM private_prompt_turns WHERE session_db_id=?').run(session);
      expect(f.list()).toHaveLength(1);
    }
    publish(null,true);
    publish(group('New checkout group',2));
    expect(f.list()).toEqual([]);
  });

  test('a changed checkpoint can use its new revision, while an edit within a spent revision cannot',() => {
    const f = fixture();
    const ref = f.summary('Checkout failed its initial review.');
    const first = f.prepare(ref)!;
    expect(claimLiveFeedTurn(f.db,principal,first)).toBe(true);
    f.db.query("UPDATE session_summaries SET completed='Checkout passed the second review.' WHERE id=1").run();
    expect(f.prepare(ref)).toBeNull();
    f.db.query("UPDATE session_summaries SET sync_rev='2' WHERE id=1").run();
    const later = f.prepare(ref)!;
    expect(later.prompt).toContain('passed the second review');
    expect(claimLiveFeedTurn(f.db,principal,later)).toBe(true);
    expect(f.answer(later,[ready]).changed).toBe(1);
  });

  test('installing the continuity index twice backfills only metadata from compatible saved heads',() => {
    const f = fixture();
    const ref = f.summary('Payment retries passed checkout verification.');
    const turn = f.prepare(ref)!;
    expect(claimLiveFeedTurn(f.db,principal,turn)).toBe(true);
    expect(f.answer(turn,[ready]).changed).toBe(1);
    f.db.exec('DROP TABLE work_feed_group_members; DROP TABLE work_feed_requests; DROP TABLE work_feed_spent_causes');
    const saved = f.db.query('SELECT COUNT(*) AS n FROM work_state_entries').get();
    createFeedIndexSchema(f.db);
    createFeedIndexSchema(f.db);
    expect(f.db.query('SELECT request,purpose,attention FROM work_feed_requests').all()).toEqual([{request:feedRequestKey(request),purpose:'general',attention:1}]);
    expect(f.db.query('SELECT COUNT(*) AS n FROM work_state_entries').get()).toEqual(saved);
    expect(f.list()).toHaveLength(1);
  });

});
