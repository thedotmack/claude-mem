// The checked-in hub's fan-out and two independent SQLite replicas. Only the
// HTTP/socket boundary and Postgres log are substituted, so this also runs in
// CI sandboxes that refuse loopback listeners.
import { expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { EventEmitter } from 'node:events';
import express, {type Response as ExpressResponse} from 'express';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket as HttpSocket } from 'node:net';
import { createGate, SESSION_COOKIE } from '../../../services/viewer-host/src/gate.js';
import { signToken } from '../../../services/viewer-host/src/token.js';
import { FeedContentStream, feedReplica, feedWatermark } from '../../../src/services/work-view/feed-content-stream.js';
import { installFeedContentJournal } from '../../../src/services/sqlite/feed-content-journal.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { HubStore, type ChangeOp } from '../../../services/sync-api/src/store';
import { SocketRegistry, type RegisteredSocket } from '../../../services/sync-api/src/sockets';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { CloudSync } from '../../../src/services/sync/CloudSync.js';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';
import { parseCanonicalOperation, type CanonicalWireOp } from '../../../src/services/sync/CanonicalContent.js';
import { SyncClient, type SyncSocketLike } from '../../../src/services/sync/SyncClient.js';
import { focusAreaRowFields, placementRowFields, MY_FOCUS_LIST } from '../../../src/services/work-view/my-focus.mjs';
import { listFeedRecords } from '../../../src/services/work-view/feed-index.js';
import { WorkFeedReader } from '../../../src/services/work-view/feed-reader.js';
import { LiveFeedOrigin } from '../../../src/services/work-view/live-feed-origin.js';
import { isSharedProjectionValue } from '../../../src/services/work-view/shared-projection.mjs';
import { publishSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { feedWorkerConfig } from '../../../src/services/work-view/feed-worker-config.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import { SessionRoutes } from '../../../src/services/worker/http/routes/SessionRoutes.js';
import { WorkStateRoutes } from '../../../src/services/worker/http/routes/WorkStateRoutes.js';
import { HookSpoolDrainer } from '../../../src/services/worker/hook-spool-drain.js';
import * as ingest from '../../../src/services/worker/http/shared.js';
import { capturedAssetId, libraryIngestContext, libraryWriteSpool, unmentionedLibraryWrite } from '../../fixtures/unmentioned-library-write.js';
import { WorkFeedRoutes } from '../../../src/services/worker/http/routes/WorkFeedRoutes.js';
import type { FeedStreamBatch } from '../../../src/shared/work-feed-stream.js';

const owner = 'owner-a';
const origin = 'writer-a';
const replica = 'viewer-a';
const token = 'fixture-bearer';
const hubUrl = 'https://hub.test';

async function until(condition: () => boolean) {
  const deadline = Date.now() + 2_000;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for replica');
    await Bun.sleep(5);
  }
}

// Dispatches through Express route matching and body validation without an OS listener.
async function requestApp(app: express.Application, request: Request): Promise<Response> {
  const socket = new HttpSocket();
  Object.defineProperty(socket, 'remoteAddress', {value:'127.0.0.1'});
  const req = new IncomingMessage(socket);
  req.method = request.method;
  req.url = new URL(request.url).pathname;
  req.headers = {host:'127.0.0.1:37777', ...Object.fromEntries(request.headers)};
  if (request.body) Object.assign(req,{body:await request.json()});
  const res = new ServerResponse(req);
  return new Promise((resolve,reject) => {
    res.end = ((data: string | Buffer) => {
      resolve(new Response(data,{status:res.statusCode})); return res;
    }) as typeof res.end;
    app(req,res,error => reject(error ?? new Error('Unexpected route ' + req.url)));
  });
}

function hubFixture() {
  const sockets = new SocketRegistry();
  // fanOutCommitted reads only SocketRegistry. This fixture owns the durable log.
  const store = new HubStore(null!, sockets);
  const log: ChangeOp[] = [];
  const reads: string[] = [];
  const writerReads: string[] = [];
  let sendCommits = true;
  let acceptsSockets = true;
  const upgrades: string[] = [];
  function authenticated(headers: Headers, device: string) {
    return headers.get('authorization') === 'Bearer ' + token && headers.get('x-user-id') === owner
      && headers.get('x-device-id') === device;
  }
  class Socket implements SyncSocketLike {
    onopen: SyncSocketLike['onopen'] = null;
    onmessage: SyncSocketLike['onmessage'] = null;
    onclose: SyncSocketLike['onclose'] = null;
    onerror: SyncSocketLike['onerror'] = null;
    registered: RegisteredSocket;
    constructor(url: string, options?: { headers: Record<string,string> }) {
      upgrades.push(url);
      const device = new Headers(options?.headers).get('x-device-id')!;
      this.registered = { userId: owner, deviceId: device, authExpiresAtMs: Date.now() + 60_000,
        send: data => this.onmessage?.({data}), close: () => this.close() };
      queueMicrotask(() => {
        if (!acceptsSockets || url !== 'wss://hub.test/v1/sync/ws' || ![origin,replica].includes(device) || !authenticated(new Headers(options?.headers), device)) {
          this.close();
          return;
        }
        sockets.add(this.registered);
        this.onopen?.();
        if (new Headers(options?.headers).get('X-Sync-Feed-Transport') === 'committed-v1') {
          this.onmessage?.({ data: JSON.stringify({type:'ready', capability:'committed-v1'}) });
        }
      });
    }
    close() { sockets.remove(this.registered); this.onclose?.(); }
    send(data: string) { if (data === 'ping') this.onmessage?.({data:'pong'}); }
  }
  const fetchImpl = (async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const path = url.pathname;
    const device = req.headers.get('x-device-id')!;
    if (![origin,replica].includes(device) || !authenticated(req.headers, device)) {
      return new Response(null, {status:401});
    }
    if (path === '/v1/sync/realtime-token') return new Response(null, {status:404});
    const head = String(log.length);
    if (path === '/v1/sync/status') return Response.json({protocol_version:2, epoch:'1', head_seq:head,
      projected_seq:head, content_kinds:['observation','prompt','summary','work_state']});
    if (path === '/v1/sync/changes') {
      const since = url.searchParams.get('since')!;
      (device === origin ? writerReads : reads).push(since);
      return Response.json({protocol_version:2, epoch:'1', head_seq:head, ops:log.slice(Number(since)), more:false});
    }
    if (path !== '/v1/sync/ops') throw new Error('Unexpected sync path ' + path);
    const {ops} = await req.json() as {ops:CanonicalWireOp[]};
    const changes = ops.map((op, i) => ({...op, seq:String(log.length + i + 1), server_ts:String(Date.now())}));
    log.push(...changes);
    if (sendCommits) store.fanOutCommitted(owner,device,head,'1',String(log.length),changes);
    const acked = changes.map(change => {
      const {id,kind,origin_local_id,entity_rev} = parseCanonicalOperation({body:change.body, operation_sha256:change.operation_sha256});
      return {id,kind,origin_local_id,entity_rev,operation_sha256:change.operation_sha256,seq:change.seq};
    });
    return Response.json({protocol_version:2, epoch:'1', acked, head_seq:String(log.length), projected_seq:String(log.length)});
  }) as typeof fetch;
  return { Socket, fetchImpl, sockets, upgrades, reads, writerReads, log,
    deliver: (enabled: boolean) => { sendCommits = enabled; },
    accept: (enabled: boolean) => { acceptsSockets = enabled; } };
}

it('pushes saved Feed content from the writer, repairs a skipped frame and rejoins from the committed cursor', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hosted-feed-push-'));
  const writer = new Database(':memory:');
  const viewer = new Database(join(dir, 'viewer.sqlite'));
  const store = new SessionStore(writer);
  new SessionStore(viewer);
  const hub = hubFixture();
  const syncSettings = (deviceId:string) => ({
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: token, CLAUDE_MEM_CLOUD_SYNC_HUB_URL: hubUrl,
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: deviceId, CLAUDE_MEM_CLOUD_SYNC_USER_ID: owner,
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: deviceId, CLAUDE_MEM_WORK_VIEW_SHARED_STATE: 'true',
  });
  const createSync = (db:Database, deviceId:string) => new CloudSync(db,syncSettings(deviceId),
    {fetchImpl:hub.fetchImpl,debounceMs:5,settingsPath:join(dir,deviceId+'.json')});
  const sync = createSync(writer,origin), reviewSync = createSync(viewer,replica);
  expect(sync.authenticatedUserId(syncSettings(origin))).toBeUndefined();
  const writerConfig = feedWorkerConfig({VIEWER_FEED_PUSH:'true'});
  const hostedConfig = feedWorkerConfig({VIEWER_OWNER_USER_ID:owner,VIEWER_FEED_PUSH:'true'});
  const apply = new SyncApply(viewer, {deviceId:replica});
  const upstream = new EventTarget();
  const announce = () => upstream.dispatchEvent(new Event('change'));
  const client = new SyncClient(apply, { hubUrl, token, deviceId:replica, userId:owner, feedPushEnabled:hostedConfig.feedPushEnabled,
    onSocketLiveChange:announce, onRealtimeCaughtUpChange:announce,
    fetchImpl:hub.fetchImpl, webSocketImpl:hub.Socket, minPullGapMs:0, idlePollMs:5, activePollMs:5,
    wsPingIntervalMs:10, wsBackoffBaseMs:10, wsBackoffMaxMs:20, random:() => 1 });
  const writerApply = new SyncApply(writer,{deviceId:origin});
  const writerClient = new SyncClient(writerApply,{hubUrl,token,deviceId:origin,userId:owner,
    feedPushEnabled:writerConfig.feedPushEnabled,fetchImpl:hub.fetchImpl,webSocketImpl:hub.Socket,minPullGapMs:0});
  sync.setHeadSeqListener(head => writerClient.onHeadSeq(head));
  reviewSync.setHeadSeqListener(head => client.onHeadSeq(head));
  const settingsPath = join(dir,'viewer-settings.json');
  let excludedProjects = '';
  const principal = () => ({deviceId:replica,readerId:owner,workspaceAccount:owner,excludedProjects});
  const app = express();
  const writerPrincipal = () => ({deviceId:origin,readerId:owner,workspaceAccount:owner});
  const manager = {getSessionStore:() => store,getSessionById:(id:number) => store.getSessionById(id),getCloudSync:() => sync,
    liveFeed:writerConfig.canAuthor ? new LiveFeedOrigin(writer,writerPrincipal,() => sync.notify()) : undefined};
  new WorkStateRoutes(manager as ConstructorParameters<typeof WorkStateRoutes>[0],join(dir,'guard.json')).setupRoutes(app);
  const routes = new WorkFeedRoutes({db:viewer,principal,settingsPath,notifySeen:() => reviewSync.notify(),sharedWritesEnabled:() => true});
  const pass: express.RequestHandler = (_req,_res,next) => next();
  routes.setupRoutes(app,pass,pass,pass);
  installFeedContentJournal(viewer);
  const stream = new FeedContentStream({db:viewer,principal,settingsPath,isUpstreamLive:() => client.isRealtimeCaughtUp(),
    onUpstreamLiveChange:listener => {
      upstream.addEventListener('change',listener);
      return () => upstream.removeEventListener('change',listener);
    }});
  const watermark = feedWatermark(viewer, feedReplica(viewer, principal()));
  const streamPath = '/api/work-view/feed/events?collection=';
  const secret = 'fixture-key'.repeat(4);
  const publicOrigin = 'https://viewer.test';
  const frames: string[] = [];
  const g = createGate({ ownerUserId:owner, secret, publicOrigin, signInUrl:publicOrigin, upstreamOrigin:'http://127.0.0.1:37777',
    fetchImpl:(async (input,init) => {
      const req = new Request(input,init);
      if (req.method === 'POST') return requestApp(app,req);
      const collection = new URL(req.url).searchParams.get('collection');
      if (collection !== 'entries' && collection !== 'assets') throw new Error('Unexpected subscription');
      expect(req.url).toBe('http://127.0.0.1:37777' + streamPath + collection);
      expect(req.headers.get('cookie')).toBeNull();
      const cursor = req.headers.get('last-event-id')!;
      expect(cursor).toBe(watermark);
      // Bridge the production Express stream writer to the gate's Fetch body.
      const headers = new Headers();
      const body = new ReadableStream<Uint8Array>({start(controller) {
        const res = Object.assign(new EventEmitter(), {
          set(values:Record<string,string>) { for (const [k,v] of Object.entries(values)) headers.set(k,v); },
          flushHeaders() {},
          write(data:string) { controller.enqueue(new TextEncoder().encode(data)); return true; },
          end() { controller.close(); },
        });
        stream.open(res as unknown as ExpressResponse, collection, cursor, {});
      }});
      return new Response(body,{headers});
    }) as typeof fetch });
  const cookie = SESSION_COOKIE + '=' + signToken(secret,{sub:owner, aud:'session', exp:Math.floor(Date.now()/1000)+3600});
  const receiving: Promise<void>[] = [];
  const subscribe = async (collection: 'entries'|'assets', received: string[]) => {
    const response = await g(new Request(publicOrigin + streamPath + collection + '&session='+owner,{headers:{Cookie:cookie,'Last-Event-ID':watermark}}));
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    receiving.push((async () => {
      const reader = response.body!.getReader();
      for (;;) {
        const {done,value} = await reader.read();
        if (done) return;
        received.push(new TextDecoder().decode(value));
      }
    })());
  };
  try {
    expect((await g(new Request(publicOrigin + streamPath + 'entries&session=other',{headers:{Cookie:cookie}}))).status).toBe(409);
    await subscribe('entries', frames);
    client.start();
    await until(() => client.isRealtimeCaughtUp());
    expect(hub.reads).toEqual(['0']);
    expect(hub.upgrades).toEqual(['wss://hub.test/v1/sync/ws']);
    const written = await requestApp(app,new Request('http://127.0.0.1:37777/api/work-state/entries',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({cwd:dir,list:'tasks',fields:{task:'Review the changes',status:'blocked'}})}));
    expect(written.status).toBe(200);
    expect(await written.text()).toContain('Saved to');
    await until(() => frames.some(frame => frame.includes('event: feed-batch') && frame.includes('The recorded status is blocked.')));
    const first = frames.find(frame => frame.includes('event: feed-batch') && frame.includes('The recorded status is blocked.'))!;
    const packet: FeedStreamBatch = JSON.parse(first.split('\n').find(line => line.startsWith('data:'))!.slice(5));
    const [record] = packet.upserts;
    if (record.kind !== 'feed-entry') throw new Error('Expected the authored work list entry');
    expect(record.value.headline).toBe('Review the changes');
    expect(record.revision).toBe('1');
    expect(hub.reads).toEqual(['0']);

    const publish = async (headline:string) => {
      const before = hub.log.length;
      const updated = publishSharedRecords(writer,{deviceId:origin,project:'__my_work__',validateValue:isSharedProjectionValue,
        updates:[{kind:'feed-entry',key:record.key,value:{...record.value,headline}}]});
      expect(updated.changed).toBe(1);
      sync.notify();
      await until(() => hub.log.length > before && sync.status().pending.workState === 0);
    };
    const readHeadline = () => {
      const item = new WorkFeedReader(viewer,principal()).get('feed-entry', record.key);
      return item?.kind === 'feed-entry' ? item.value.headline : null;
    };
    const firstCursor = apply.getCursor();
    hub.deliver(false);
    await publish('Tests passed');
    hub.deliver(true);
    await publish('Ready to release');
    await until(() => client.isRealtimeCaughtUp() && readHeadline() === 'Ready to release');
    expect(hub.reads).toEqual(['0', firstCursor]);

    const beforeDisconnect = apply.getCursor();
    hub.accept(false);
    hub.sockets.closeUser(owner);
    expect(client.status()).toMatchObject({socketLive:false,caughtUp:false,mode:'disabled'});
    await publish('Release verified');
    await Bun.sleep(60);
    expect(readHeadline()).toBe('Ready to release');
    expect(hub.reads).toHaveLength(2);
    expect(frames.at(-1)).toContain('"upstreamLive":false');
    hub.accept(true);
    await until(() => client.isRealtimeCaughtUp() && readHeadline() === 'Release verified');
    expect(hub.reads).toEqual(['0', firstCursor, beforeDisconnect]);
    client.setViewerActive(true);
    await Bun.sleep(60);
    expect(hub.reads).toHaveLength(3);
    expect(apply.getCursor()).toBe(String(hub.log.length));
    expect(frames.join('')).toContain('"headline":"Release verified"');
    expect(frames.join('')).toContain('"upstreamLive":true');

    writerClient.start();
    await until(() => writerClient.isRealtimeCaughtUp() && writerApply.getCursor() === apply.getCursor());
    const beforeReview = [...hub.writerReads];
    const reviewed = await g(new Request(publicOrigin+'/api/work-view/feed/seen',{method:'POST',
      headers:{Cookie:cookie, Origin:publicOrigin, 'content-type':'application/json','X-Work-Session':owner},
      body:JSON.stringify({entryId:record.key,revision:'4'})}));
    expect(reviewed.status).toBe(200);
    await until(() => new WorkFeedReader(writer,writerPrincipal()).get('feed-entry',record.key)?.seenRevision === '4');
    expect(hub.writerReads).toEqual(beforeReview);
    expect(viewer.query("SELECT COUNT(*) AS n FROM work_feed_heads WHERE kind='feed-entry' AND writer=?").get(replica)).toEqual({n:0});

    const assetFrames: string[] = [];
    await subscribe('assets', assetFrames);
    await until(() => assetFrames.some(frame => frame.startsWith('event: feed-ready')));
    await until(() => apply.getCursor() === String(hub.log.length) && !client.status().inFlight);
    const beforeAsset = [...hub.reads];
    const sessions = new SessionRoutes(new SessionManager(manager as any),manager as any,{} as any,{} as any,{} as any,
      {broadcastNewPrompt(){},broadcastSessionStarted(){}} as any,{} as any,{} as any);
    sessions.ensureGeneratorRunning = async () => {};
    sessions.setupRoutes(app);
    const currentSettings = {...SettingsDefaultsManager.getAllDefaults(),...syncSettings(origin)};
    const settings = spyOn(SettingsDefaultsManager,'loadFromFile').mockReturnValue(currentSettings);
    try {
      expect(sync.authenticatedUserId({...currentSettings,CLAUDE_MEM_CLOUD_SYNC_TOKEN:''})).toBeUndefined();
      const submitted = await requestApp(app,new Request('http://127.0.0.1:37777/api/sessions/init',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
          contentSessionId:'catalog-turn',project:'catalog',platformSource:'claude',nativePromptId:'live-claude:catalog-request',
          prompt:'Prepare the notes',interactiveHumanOrigin:true,telemetryPromptEpochMs:Date.now(),
        })}));
      expect(submitted.status).toBe(200);
    } finally { settings.mockRestore(); }
    const ask = writer.query<{id:number;live_owner_id:string},[]>("SELECT id,live_owner_id FROM user_prompts WHERE native_prompt_id='live-claude:catalog-request'").get()!;
    expect(ask.live_owner_id).toBe(owner);
    const area = store.appendWorkStateEntry({project:'home',listName:MY_FOCUS_LIST,fields:focusAreaRowFields({
      focusAreaId:'research',name:'Research',goal:'Prepare the notes',status:'kept',source:'owner',
      priorityRank:null,ownerRank:1,mergedInto:null,decidedBy:'owner',
    })});
    const placement = store.appendWorkStateEntry({project:'home',listName:MY_FOCUS_LIST,fields:placementRowFields({
      anchorConversationKey:JSON.stringify(['conversation','claude','catalog-turn']),focusAreaId:'research',placedBy:'owner',
    })});
    const context = spyOn(ingest,'requireIngestContext').mockReturnValue(libraryIngestContext(store,sync,writerPrincipal));
    const drainer = new HookSpoolDrainer(libraryWriteSpool(dir));
    drainer.start();
    try {
      const output = await unmentionedLibraryWrite(dir, 'catalog-turn', 'Prepare the notes', origin, undefined, 'catalog-request');
      await until(() => assetFrames.some(frame => frame.includes(output.reason)));
      const assetId = capturedAssetId(store,output.digest);
      expect(assetId).toBeString();
      const assetPacket: FeedStreamBatch = JSON.parse(assetFrames.find(frame => frame.includes(output.reason))!
        .split('\n').find(line => line.startsWith('data:'))!.slice(5));
      expect(assetPacket.upserts).toContainEqual(expect.objectContaining({kind:'feed-asset',key:assetId,
        value:expect.objectContaining({id:assetId,title:output.title,contentHash:output.digest,captureSignal:'write',
          availability:'failed',failureReason:output.reason,scopes:expect.objectContaining({personIds:[owner],focusIds:['research']}),
          provenance:[{kind:'prompt',device:origin,row:String(ask.id)}, {kind:'work-state',device:origin,row:String(placement)},
            {kind:'work-state',device:origin,row:String(area)}]})}));
      const matches = (person:string,focus:string,excludedProjects?:string) => listFeedRecords(viewer,{
        ...new WorkFeedReader(viewer,{...principal(),excludedProjects}).options('feed-asset'),filters:{person,focus},
      }).items.map(item=>item.key);
      expect(matches(owner,'research')).toContain(assetId!);
      expect(matches('someone-else','research')).not.toContain(assetId!);
      expect(matches(owner,'research','home')).not.toContain(assetId!);
      expect(frames.join('')).not.toContain(assetId!);
      expect(hub.reads).toEqual(beforeAsset);
    } finally { drainer.stop(); context.mockRestore(); }

    excludedProjects = basename(dir);
    writeFileSync(settingsPath,JSON.stringify({CLAUDE_MEM_EXCLUDED_PROJECTS:excludedProjects}));
    await until(() => frames.some(frame => frame.startsWith('event: feed-reset')));
    expect(new WorkFeedReader(viewer,principal()).get('feed-entry',record.key)).toBeNull();
  } finally {
    stream.close();
    await Promise.all(receiving);
    client.stop();
    writerClient.stop();
    reviewSync.stop();
    routes.close();
    sync.stop();
    viewer.close();
    writer.close();
    rmSync(dir,{recursive:true,force:true});
  }
});


it('the transport opt-in is independent of origin authority', () => {
  expect(feedWorkerConfig({})).toMatchObject({canAuthor:true,feedPushEnabled:false});
  expect(feedWorkerConfig({VIEWER_FEED_PUSH:'true'})).toMatchObject({canAuthor:true,feedPushEnabled:true});
  expect(feedWorkerConfig({VIEWER_OWNER_USER_ID:owner})).toMatchObject({canAuthor:false,feedPushEnabled:false});
  expect(feedWorkerConfig({VIEWER_OWNER_USER_ID:owner,VIEWER_FEED_PUSH:'true'})).toMatchObject({canAuthor:false,feedPushEnabled:true});
});

it('a hosted replica with sockets disabled bootstraps once and reports degraded delivery', async () => {
  const db = new Database(':memory:');
  new SessionStore(db);
  const hub = hubFixture();
  const client = new SyncClient(new SyncApply(db,{deviceId:replica}),{
    hubUrl,token,deviceId:replica,userId:owner,hostedReplica:true,wsEnabled:false,
    fetchImpl:hub.fetchImpl,idlePollMs:5,activePollMs:5,
  });
  try {
    client.start();
    await until(() => client.status().lastSuccessAt !== null);
    client.setViewerActive(true);
    await Bun.sleep(40);
    expect(client.status()).toMatchObject({mode:'disabled',realtimeAvailable:false,socketLive:false,caughtUp:false});
    expect(hub.reads).toEqual(['0']);
    expect(hub.upgrades).toHaveLength(0);
  } finally { client.stop(); db.close(); }
});
