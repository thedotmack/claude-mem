// The checked-in hub's fan-out and two independent SQLite replicas. Only the
// HTTP/socket boundary and Postgres log are substituted, so this also runs in
// CI sandboxes that refuse loopback listeners.
import { expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { EventEmitter } from 'node:events';
import type { Response as ExpressResponse } from 'express';
import { createGate, SESSION_COOKIE } from '../../../services/viewer-host/src/gate.js';
import { signToken } from '../../../services/viewer-host/src/token.js';
import { FeedContentStream, feedReplica, feedWatermark } from '../../../src/services/work-view/feed-content-stream.js';
import { installFeedContentJournal } from '../../../src/services/sqlite/feed-content-journal.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { HubStore, type ChangeOp } from '../../../services/sync-api/src/store';
import { SocketRegistry, type RegisteredSocket } from '../../../services/sync-api/src/sockets';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { CloudSync } from '../../../src/services/sync/CloudSync.js';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';
import { parseCanonicalOperation, type CanonicalWireOp } from '../../../src/services/sync/CanonicalContent.js';
import { SyncClient, type SyncSocketLike } from '../../../src/services/sync/SyncClient.js';
import { WorkFeedReader } from '../../../src/services/work-view/feed-reader.js';
import { isSharedProjectionValue } from '../../../src/services/work-view/shared-projection.mjs';
import { publishSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { workFeedEntryId } from '../../../src/services/work-view/shared-records.mjs';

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

function hubFixture() {
  const sockets = new SocketRegistry();
  // fanOutCommitted reads only SocketRegistry. This fixture owns the durable log.
  const store = new HubStore(null!, sockets);
  const log: ChangeOp[] = [];
  const reads: string[] = [];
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
      this.registered = { userId: owner, deviceId: replica, authExpiresAtMs: Date.now() + 60_000,
        send: data => this.onmessage?.({data}), close: () => this.close() };
      queueMicrotask(() => {
        if (!acceptsSockets || url !== 'wss://hub.test/v1/sync/ws' || !authenticated(new Headers(options?.headers), replica)) {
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
    if (!authenticated(req.headers, path.endsWith('/ops') || path.endsWith('/status') ? origin : replica)) {
      return new Response(null, {status:401});
    }
    if (path === '/v1/sync/realtime-token') return new Response(null, {status:404});
    const head = String(log.length);
    if (path === '/v1/sync/status') return Response.json({protocol_version:2, epoch:'1', head_seq:head,
      projected_seq:head, content_kinds:['observation','prompt','summary','work_state']});
    if (path === '/v1/sync/changes') {
      const since = url.searchParams.get('since')!;
      reads.push(since);
      return Response.json({protocol_version:2, epoch:'1', head_seq:head, ops:log.slice(Number(since)), more:false});
    }
    if (path !== '/v1/sync/ops') throw new Error('Unexpected sync path ' + path);
    const {ops} = await req.json() as {ops:CanonicalWireOp[]};
    const changes = ops.map((op, i) => ({...op, seq:String(log.length + i + 1), server_ts:String(Date.now())}));
    log.push(...changes);
    if (sendCommits) store.fanOutCommitted(owner,origin,head,'1',String(log.length),changes);
    const acked = changes.map(change => {
      const {id,kind,origin_local_id,entity_rev} = parseCanonicalOperation({body:change.body, operation_sha256:change.operation_sha256});
      return {id,kind,origin_local_id,entity_rev,operation_sha256:change.operation_sha256,seq:change.seq};
    });
    return Response.json({protocol_version:2, epoch:'1', acked, head_seq:String(log.length), projected_seq:String(log.length)});
  }) as typeof fetch;
  return { Socket, fetchImpl, sockets, upgrades, reads, log,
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
  const sync = new CloudSync(writer, {
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: token, CLAUDE_MEM_CLOUD_SYNC_HUB_URL: hubUrl,
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: origin, CLAUDE_MEM_CLOUD_SYNC_USER_ID: owner,
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'Origin', CLAUDE_MEM_WORK_VIEW_SHARED_STATE: 'true',
  }, {fetchImpl: hub.fetchImpl, settingsPath: join(dir, 'settings.json')});
  const apply = new SyncApply(viewer, {deviceId:replica});
  const upstream = new EventTarget();
  const announce = () => upstream.dispatchEvent(new Event('change'));
  const client = new SyncClient(apply, { hubUrl, token, deviceId:replica, userId:owner, hostedReplica:true,
    onSocketLiveChange:announce, onRealtimeCaughtUpChange:announce,
    fetchImpl:hub.fetchImpl, webSocketImpl:hub.Socket, minPullGapMs:0, idlePollMs:5, activePollMs:5,
    wsPingIntervalMs:10, wsBackoffBaseMs:10, wsBackoffMaxMs:20, random:() => 1 });
  const id = workFeedEntryId(origin,'saved-work','general');
  const source = {kind:'work-state', device:origin, row:'1'} as const;
  async function publish(headline: string) {
    publishSharedRecords(writer, {deviceId:origin,project:'work',validateValue:isSharedProjectionValue,
      updates:[{kind:'feed-entry',key:id,value:{id,originDeviceId:origin,cause:'saved-work',purpose:'general',createdAt:1,
        headline,body:'Review the saved changes.',request:source,evidence:[source],assetIds:[],
        scopes:{projectIds:['work'],agentIds:[],focusIds:[],instructionIds:[],personIds:[]}}}]});
    await sync.flush();
  }
  const readHeadline = () => {
    const reader = new WorkFeedReader(viewer,{deviceId:replica,readerId:owner,workspaceAccount:owner});
    const record = reader.get('feed-entry', id);
    return record?.kind === 'feed-entry' ? record.value.headline : null;
  };
  const principal = () => ({deviceId:replica,readerId:owner,workspaceAccount:owner});
  installFeedContentJournal(viewer);
  const stream = new FeedContentStream({db:viewer,principal,isUpstreamLive:() => client.isRealtimeCaughtUp(),
    onUpstreamLiveChange:listener => {
      upstream.addEventListener('change',listener);
      return () => upstream.removeEventListener('change',listener);
    }});
  const watermark = feedWatermark(viewer, feedReplica(viewer, principal()));
  const streamPath = '/api/work-view/feed/events?collection=entries';
  const secret = 'fixture-key'.repeat(4);
  const publicOrigin = 'https://viewer.test';
  const frames: string[] = [];
  const g = createGate({ ownerUserId:owner, secret, publicOrigin, signInUrl:publicOrigin, upstreamOrigin:'http://127.0.0.1:37777',
    fetchImpl:(async (input,init) => {
      const req = new Request(input,init);
      expect(req.url).toBe('http://127.0.0.1:37777' + streamPath);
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
        stream.open(res as unknown as ExpressResponse, 'entries', cursor, {});
      }});
      return new Response(body,{headers});
    }) as typeof fetch });
  const cookie = SESSION_COOKIE + '=' + signToken(secret,{sub:owner, aud:'session', exp:Math.floor(Date.now()/1000)+3600});
  let receiving: Promise<void> | undefined;
  try {
    expect((await g(new Request(publicOrigin + streamPath + '&session=other',{headers:{Cookie:cookie}}))).status).toBe(409);
    const response = await g(new Request(publicOrigin + streamPath + '&session='+owner,{headers:{Cookie:cookie,'Last-Event-ID':watermark}}));
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    receiving = (async () => {
      const reader = response.body!.getReader();
      for (;;) {
        const {done,value} = await reader.read();
        if (done) return;
        frames.push(new TextDecoder().decode(value));
      }
    })();
    client.start();
    await until(() => client.isRealtimeCaughtUp());
    expect(hub.reads).toEqual(['0']);
    expect(hub.upgrades).toEqual(['wss://hub.test/v1/sync/ws']);
    store.appendWorkStateEntry({project:'work', listName:'tasks', fields:{task:'Review the changes'}, createdAtEpoch:100});
    await publish('Build ready');
    expect(readHeadline()).toBe('Build ready');
    await until(() => frames.some(frame => frame.includes('event: feed-batch') && frame.includes('"headline":"Build ready"')));
    expect(hub.reads).toEqual(['0']);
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
  } finally {
    stream.close();
    await receiving;
    client.stop();
    sync.stop();
    viewer.close();
    writer.close();
    rmSync(dir,{recursive:true,force:true});
  }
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
