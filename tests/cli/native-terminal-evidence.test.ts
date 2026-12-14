import { afterEach, beforeEach, expect, it } from 'bun:test';
import { copyFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { getPlatformAdapter } from '../../src/cli/adapters/index.js';
import { getEventHandler } from '../../src/cli/handlers/index.js';
import { finishTranscriptRequest, inspectionBinding, noteLibraryTurn, openTranscriptRequest } from '../../src/cli/library-request.js';
import { registerLibraryCandidates } from '../../src/cli/library-output-capture.js';
import { resetHookSettingsCacheForTesting } from '../../src/shared/hook-settings.js';
import type { LibraryOutputsPayload } from '../../src/shared/library-outputs.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../helpers/temp-hook-spool.js';
import { atomTurn, kiroTurn } from '../fixtures/hosts/native-library-outputs.js';

const env={...process.env};
let spool:ReturnType<typeof useTempHookSpoolDataDir>, cwd:string;
beforeEach(()=>{
  spool=useTempHookSpoolDataDir();
  cwd=join(spool.dataDir,'project');mkdirSync(cwd);
  Object.assign(process.env,{CLAUDE_MEM_DELIVERABLES_ENABLED:'true',CLAUDE_MEM_MEDIA_CAPTURE_ENABLED:'false',
    CLAUDE_MEM_OBSERVER_ENABLED:'false',KIRO_HOME:join(spool.dataDir,'kiro'),ATOMCODE_HOME:join(spool.dataDir,'atom')});
  resetHookSettingsCacheForTesting();
});
afterEach(()=>{
  spool.restore();
  for(const key of ['CLAUDE_MEM_DELIVERABLES_ENABLED','CLAUDE_MEM_MEDIA_CAPTURE_ENABLED','CLAUDE_MEM_OBSERVER_ENABLED','KIRO_HOME','ATOMCODE_HOME']) {
    if(env[key]===undefined) delete process.env[key]; else process.env[key]=env[key];
  }
  resetHookSettingsCacheForTesting();
});

const outputs = async ()=>(await spooledEntries('library_outputs')).flatMap(e=>(e.payload as LibraryOutputsPayload).files);
const typed='Write a report.\n\nUse this exact title in the file ☂.  ';
function fixture(platform:'kiro'|'atomcode') {
  const kiro=platform==='kiro';
  const session=kiro?'sess_00000000-0000-4000-8000-000000000001':'session-1';
  const root=join(kiro?process.env.KIRO_HOME!:process.env.ATOMCODE_HOME!,'sessions','abcd0123abcd0123');
  const dir=kiro?join(root,session):root;
  mkdirSync(dir,{recursive:true});
  const path=join(dir,kiro?'messages.jsonl':session+'.events');
  if(kiro) writeFileSync(join(dir,'session.json'),JSON.stringify({id:session,workspacePaths:[cwd]}));
  const at=Date.now();
  const header=kiro?{id:'session-start',timestamp:new Date(at-500).toISOString(),payload:{type:'session_start'}}:
    {header:{version:15,id:session,cwd,created_at:at-500}};
  const save=(rows:unknown[])=>writeFileSync(path,[header,...rows].map(row=>JSON.stringify(row)).join('\n')+'\n');
  const normalize=(raw:object)=>({...getPlatformAdapter(platform).normalizeInput({session_id:session,cwd,...raw}),platform});
  const submit=(text=typed)=>noteLibraryTurn(normalize({hook_event_name:'UserPromptSubmit',prompt:text}),text,Date.now());
  const stop=(reason='Stopped')=>getEventHandler(kiro?'library-output':'summarize').execute(normalize({
    hook_event_name:'Stop',...(!kiro && {transcript_path:path,stop_reason:reason}),
  }));
  const written=join(cwd,'written.txt'), offered=join(cwd,'offered.txt'), hidden=join(cwd,'private.txt');
  for(const file of [written,offered,hidden]) writeFileSync(file,'File exists and is readable.');
  return {save,submit,stop,written,offered,hidden,normalize,path};
}

it.each(['duplicate at Stop','duplicate disappears after submit','wrong workspace bucket'])(
  'AtomCode rejects a same-id transcript with ambiguous location (%s)',async mode=>{
    const f=fixture('atomcode');
    const bucket=join(dirname(dirname(f.path)),mode==='wrong workspace bucket'?'unexpected':'baad0123baad0123');
    mkdirSync(bucket);
    const other=join(bucket,basename(f.path));
    f.save([]);
    if(mode==='duplicate disappears after submit') copyFileSync(f.path,other);
    f.submit();await Bun.sleep(5);
    const rows=atomTurn(typed,f.written,Date.now());
    f.save(rows);
    if(mode==='duplicate disappears after submit') renameSync(other,other+'.previous');
    else copyFileSync(f.path,other);
    await Bun.sleep(8);
    const stopAt=(path:string)=>getEventHandler('summarize').execute(f.normalize({
      hook_event_name:'Stop',transcript_path:path,stop_reason:'Stopped',
    }));
    if(mode!=='duplicate disappears after submit') await stopAt(other);
    if(mode!=='wrong workspace bucket') await stopAt(f.path);
    expect(await outputs()).toHaveLength(0);
  },
);

it('Kiro binds the user already logged before submit, captures paired early writes, and needs the terminal for a final link',async()=>{
  const f=fixture('kiro');
  const user=kiroTurn(typed,f.written,Date.now()-100)[0];
  f.save([user]);f.submit();
  await Bun.sleep(5);
  const rows=kiroTurn(typed,f.written,Date.now());
  rows[0]=user;rows[4].payload.content='[Final]('+f.offered+')';
  await Bun.sleep(8);
  f.save(rows.slice(0,5));await f.stop();
  expect((await outputs()).map(o=>[o.name,o.signal])).toEqual([['written.txt','write']]);
  f.save(rows);await f.stop();
  expect((await outputs()).filter(o=>o.signal==='attachment').map(o=>o.name)).toEqual(['offered.txt']);
});

it('AtomCode waits for the matching terminal after a delayed Stop and accepts documented context appended to the exact typed string',async()=>{
  const f=fixture('atomcode');
  const previous=atomTurn(typed,f.written,Date.now()-500,1);
  const start=atomTurn(typed,f.written,Date.now()-100,2)[0];
  f.save([...previous,start]);f.submit();
  await Bun.sleep(5);
  const rows=atomTurn(typed+'\n\nPublic additionalContext',f.written,Date.now(),2);
  rows[0]=start;rows[4].event.text='[Final]('+f.offered+')';
  await Bun.sleep(8);
  f.save([...previous,...rows.slice(0,5)]);await f.stop();expect(await outputs()).toHaveLength(0);
  f.save([...previous,...rows]);await f.stop('Aborted');expect(await outputs()).toHaveLength(0);
  await f.stop();
  expect((await outputs()).map(o=>o.name).sort()).toEqual(['offered.txt','written.txt']);
});

it('pins the inspected worker receipt before another submit in the same millisecond',async()=>{
  const f=fixture('kiro');
  const input=f.normalize({hook_event_name:'UserPromptSubmit'});
  const at=Date.now();
  noteLibraryTurn(input,typed,at);
  const opened=openTranscriptRequest(input)!;
  const pinned=finishTranscriptRequest(input,opened,true)!;
  noteLibraryTurn(input,'A different request',at);
  expect(inspectionBinding(input,at)).not.toBe(pinned.inspectionBinding);
  await registerLibraryCandidates({...input,requestStartedAtEpoch:at,nativeStopReceipt:pinned},
    new Map([[f.written,{path:f.written,signal:'write',toolUseId:'call-a',occurredAtEpoch:at}]]),[cwd]);
  const [entry]=await spooledEntries('library_outputs');
  expect((entry.payload as LibraryOutputsPayload).inspectionBinding).toBe(pinned.inspectionBinding);
});

it.each(['suffix','privateContext','differentTurn','reusedStart'])('AtomCode declines ambiguous or private transformed prompt (%s)',async mode=>{
  const f=fixture('atomcode');
  const start=atomTurn(typed,f.written,Date.now()-100,1)[0];
  f.save([start]);f.submit();
  if(mode==='reusedStart') f.submit();
  await Bun.sleep(5);
  const text=typed+(mode==='suffix'?' more human text':mode==='privateContext'?'\n\npublic <Private>never share': '\n\npublic context');
  const rows=atomTurn(text,f.written,Date.now(),mode==='differentTurn'?2:1);
  if(mode!=='differentTurn') rows[0]=start;
  await Bun.sleep(8);
  f.save(rows);await f.stop();expect(await outputs()).toHaveLength(0);
});

for (const platform of ['kiro','atomcode'] as const) {
  it.each(['<private>','<PrIvAtE>'])('%s suppresses an accessible file link after an unmatched private marker on '+platform,async marker=>{
    const f=fixture(platform);
    const early=Date.now()-100;
    const start=platform==='kiro'?kiroTurn(typed,f.written,early)[0]:atomTurn(typed,f.written,early)[0];
    f.save([start]);f.submit();
    await Bun.sleep(5);
    const answer=marker+'[Hidden file]('+f.hidden+')';
    const at=Date.now();
    const rows=platform==='kiro'?kiroTurn(typed,f.written,at):atomTurn(typed,f.written,at);
    if ('payload' in rows[4]) rows[4].payload.content=answer; else rows[4].event.text=answer;
    rows[0]=start;
    await Bun.sleep(8);
    f.save(rows);await f.stop();
    expect((await outputs()).map(row=>row.name)).toEqual(['written.txt']);
  });
}
