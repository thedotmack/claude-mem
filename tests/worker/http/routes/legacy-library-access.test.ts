import { expect, test } from 'bun:test';
import type { Application, RequestHandler, Response } from 'express';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { resolveDeliverablesDir } from '../../../../src/shared/deliverables.js';
import { MediaRoutes } from '../../../../src/services/worker/http/routes/MediaRoutes.js';
import { WorkViewRoutes } from '../../../../src/services/worker/http/routes/WorkViewRoutes.js';
import { WorkFeedReader } from '../../../../src/services/work-view/feed-reader.js';
import { publishSharedRecords } from '../../../../src/services/work-view/shared-record-store.mjs';
import { workFeedEntryId } from '../../../../src/services/work-view/shared-records.mjs';
import { isSharedProjectionValue } from '../../../../src/services/work-view/shared-projection.mjs';
import { createLoopbackRequestMock } from './loopback-request-mock.js';

test('existing file and media routes recheck source access, including after replica and pixel I/O', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'library-access-'));
  const root = resolveDeliverablesDir();
  mkdirSync(root,{recursive:true});
  const bucket = mkdtempSync(join(root,'library-access-'));
  const databasePath = join(dir,'fixture.db'), store = new SessionStore(databasePath), db = store.db;
  const deviceId = 'device-one';
  let excludedProjects = '', revokeDuringRead = false;
  const principal = () => ({deviceId,readerId:'owner',excludedProjects});
  const routes = new WorkViewRoutes({ databasePath, reviewPath:join(dir,'reviews.db'), ledgerDir:null, humanCopy:null, autoRefresh:null,
    workFeed:{db,principal,notifySeen:()=>{}} });
  const handlers = new Map<string, RequestHandler[]>();
  const app = { get:(path:string,...chain:RequestHandler[]) => handlers.set(path,chain),
    post:()=>{},delete:()=>{},use:()=>{},patch:()=>{},put:()=>{} } as unknown as Application;
  const image = 'abe082f1-9b04-407d-af77-74ee35feb6fa';
  let resolutions = 0, variantReads = 0;
  const mediaRoutes = new MediaRoutes(() => ({
    getMetadata:id => ({id,state:'ready',recipe:'screenshot-v1',encoderVersion:null,viewer:null,llm:null,failureCode:null,capturedAt:1}),
    ownerSourceDetails:id => ({id,platform:null,sourceShape:null,sourceLocatorPath:'/source/private.png',sourceAvailability:'file_present'}),
    readVariant:async () => { variantReads++; if (revokeDuringRead) excludedProjects='secret'; return Buffer.from('pixels'); },
  }),async () => { resolutions++; },id => new WorkFeedReader(db,principal()).canReadOriginal({attachmentId:id}));
  try {
    routes.setupRoutes(app);
    mediaRoutes.setupRoutes(app);
    const sessionId = store.createSDKSession('conversation','secret','public request');
    store.updateMemorySessionId(sessionId,'memory');
    store.setLocalSyncDeviceId(deviceId);
    const observation = Number(db.query(`INSERT INTO observations(memory_session_id,project,type,title,created_at,created_at_epoch)
      VALUES('memory','secret','change','saved','now',10)`).run().lastInsertRowid);
    db.query(`INSERT INTO media_attachments(id,replay_key,provenance,recipe,state,created_at) VALUES(?,?,'{}','screenshot-v1','ready',10)`).run(image,image);
    db.query(`INSERT INTO observation_media_links(observation_id,attachment_id,event_key,label) VALUES(?,?,'event','image1')`).run(observation,image);
    const bucketPath = join(bucket,'sheet.csv');
    writeFileSync(bucketPath,'amount,20');
    const file = store.recordDeliverable({project:'secret',contentSessionId:'conversation',platformSource:'claude',title:'sheet',
      kind:'spreadsheet',sourcePath:'/origin/sheet.csv',bucketPath,bytes:9,sha256:'a'.repeat(64),declared:false,occurredAtEpoch:20});

    // Invoke the exact registered chains without opening a listening socket.
    const call = (path: string, params: Record<string,string>,query:Record<string,string> = {}) =>
      new Promise<{status:number;body:string}>(resolve => {
        const req = createLoopbackRequestMock({params,query});
        Object.defineProperty(req,'protocol',{value:'http'});
        let status = 200;
        const res = {setHeader:()=>{},status(n:number){ status=n;return this; },type(){return this;},
          json(body:unknown){resolve({status,body:JSON.stringify(body)});},end(body:string|Buffer){resolve({status,body:String(body)});},
          sendFile(path:string){ resolve({status,body:readFileSync(path,'utf8')}); }} as unknown as Response;
        const chain=handlers.get(path)!;
        let index=0;
        const next=() => chain[index++](req,res,next);
        next();
      });
    const fileRead=() => call('/api/deliverables/:id/:filename',{id:String(file.id),filename:'sheet.csv'});
    const pixels=() => call('/api/media/:id/:variant',{id:image,variant:'viewer'});
    const metadata=() => call('/api/media/:id',{id:image});
    const details=() => call('/api/media/:id/details',{id:image});

    expect(await fileRead()).toEqual({status:200,body:'amount,20'});
    expect(await pixels()).toEqual({status:200,body:'pixels'});
    expect((await details()).body).toContain('/source/private.png');

    // An origin can withdraw its feed entry without erasing the underlying file.
    const key = workFeedEntryId(deviceId,'saved-file','general');
    publishSharedRecords(db,{deviceId,project:'__my_work__',validateValue:isSharedProjectionValue,
      updates:[{kind:'feed-entry',key,deleted:true}]});
    expect((await fileRead()).status).toBe(200);

    excludedProjects='secret';
    const before = resolutions;
    for (const read of [fileRead,pixels,metadata,details]) {
      const response=await read();
      expect(response.status).toBe(404);
      expect(response.body).not.toMatch(/amount|pixels|private.png|sheet.csv|secret/);
    }
    const status = await call('/api/media/status',{},{ids:image});
    expect(JSON.parse(status.body)).toEqual({attachments:[{id:image,state:'deleted'}]});
    expect(resolutions).toBe(before);
    expect(variantReads).toBe(1);

    excludedProjects='';
    revokeDuringRead=true;
    expect((await pixels()).status).toBe(404);
    expect(variantReads).toBe(2);
    revokeDuringRead=false;
    excludedProjects='';
    expect((await fileRead()).status).toBe(200);
    expect((await metadata()).status).toBe(200);

    store.saveUserPrompt('conversation',1,'',sessionId,undefined,undefined,1);
    expect((await fileRead()).status).toBe(404);
    // The source session key itself can be an unshareable path. Omitting
    // that key from the response must still enforce the underlying grant.
    db.query("UPDATE sdk_sessions SET content_session_id='/private/key' WHERE id=?").run(sessionId);
    db.query("UPDATE deliverables SET content_session_id='/private/key' WHERE id=?").run(file.id);
    db.query("UPDATE user_prompts SET prompt_text='ok', native_prompt_id='workspace-transcript:restricted' WHERE session_db_id=?").run(sessionId);
    db.query("UPDATE sdk_sessions SET user_prompt='<private>owner context</private>' WHERE id=?").run(sessionId);
    expect((await fileRead()).status).toBe(404);
  } finally {
    routes.close();
    store.close();
    rmSync(bucket,{recursive:true,force:true});
    rmSync(dir,{recursive:true,force:true});
  }
});
