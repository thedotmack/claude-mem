// Run on the ubuntu-latest CI integration lane. Seeding and warm-up are
// excluded. Replay ends when the client has applied all 1,000 changed entries.
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { IncomingMessage, ServerResponse, createServer } from 'node:http';
import { Socket } from 'node:net';
import express from 'express';
import { FEED_STREAM_EVENTS, type FeedIndexRecord, type FeedStreamPage } from '../../src/shared/work-feed-stream.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { WorkFeedRoutes } from '../../src/services/worker/http/routes/WorkFeedRoutes.js';
import { publishSharedRecords } from '../../src/services/work-view/shared-record-store.mjs';
import { workFeedEntryId } from '../../src/services/work-view/shared-records.mjs';
import { isSharedProjectionValue } from '../../src/services/work-view/shared-projection.mjs';

const deviceId = 'scale-fixture';
const base = '/api/work-view/feed/';
const projects = Array.from({length:10}, (_,i) => 'project-' + i);
const bots = ['bot-0','bot-1','bot-2'];
const app = express();
const expected: {id:string; body:string; project:string; bot:string}[] = [];
let store: SessionStore;
let resumeFrom: string;

type Read = (path:string, options?:RequestInit) => Promise<Response>;

// The same HTTP handler can be exercised without binding a port. The separate
// loopback test below measures socket delivery, including client-side framing.
const dispatch: Read = async (path, options) => {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = 'GET';
  req.url = path;
  req.headers = {host:'localhost',...Object.fromEntries(new Headers(options?.headers))};
  const res = new ServerResponse(req);
  let bytes!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({start(controller) { bytes = controller; }});
  const encoder = new TextEncoder();
  return new Promise(resolve => {
    let sent = false;
    const headers = () => {
      if (sent) return;
      sent = true;
      resolve(new Response(body,{status:res.statusCode,
        headers:{'Content-Type':String(res.getHeader('Content-Type') ?? '')}}));
    };
    res.flushHeaders = headers;
    res.write = (chunk: string | Buffer) => {
      headers();
      bytes.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      return true;
    };
    res.end = ((chunk?: string | Buffer) => {
      if (chunk) res.write(chunk);
      headers(); bytes.close(); res.emit('finish');
      return res;
    }) as typeof res.end;
    options?.signal?.addEventListener('abort', () => { res.emit('close'); req.emit('close'); }, {once:true});
    app(req,res);
  });
};

beforeAll(async () => {
  store = new SessionStore(':memory:');
  const routes = new WorkFeedRoutes({db:store.db,principal:() => ({deviceId,readerId:'reader'}),
    notifySeen:() => {},sharedWritesEnabled:() => true});
  const pass: express.RequestHandler = (_req,_res,next) => next();
  routes.setupRoutes(app,pass,pass,pass);
  const prompts = projects.map((project,i) => {
    const conversation = 'conversation-'+i;
    const session = store.createSDKSession(conversation,project,'Prepare report',undefined,'claude');
    return store.saveUserPrompt(conversation,1,'Prepare report',session);
  });
  for (let start=0;start<20_000;) {
    if (start===19_000) resumeFrom = (await (await dispatch(base+'entries?limit=50')).json()).watermark;
    // Publish the measured changes separately so the fixture independently
    // knows the commit sequence as well as the expected content.
    const count = start < 19_000 ? 100 : 1;
    const updates = Array.from({length:count},(_,offset) => {
      const i = start + offset;
      const cause = 'result.'+i;
      const id = workFeedEntryId(deviceId,cause,'general');
      const project = projects[i%projects.length], bot = bots[i%bots.length];
      const request = {kind:'prompt',device:deviceId,row:String(prompts[i%projects.length])};
      const body = 'Report '+i+' is ready to review.';
      expected.push({id,body,project,bot});
      return {kind:'feed-entry',key:id,value:{id,cause,originDeviceId:deviceId,purpose:'general',createdAt:i+1,
        request,evidence:[request],assetIds:[],headline:'Report ready',body,
        scopes:{projectIds:[project],agentIds:[bot],focusIds:['work'],personIds:[],instructionIds:[]}}};
    });
    const result = publishSharedRecords(store.db,{deviceId,project:'work',updates,validateValue:isSharedProjectionValue});
    if (result.changed !== count) throw new Error('Incomplete scale fixture');
    start += count;
  }
},180_000);
afterAll(() => store?.close());

async function budget(label:string, milliseconds:number, run:() => Promise<void>) {
  await run();
  const times:number[] = [];
  for(let i=0;i<30;i++) {
    const start = performance.now();
    await run();
    times.push(performance.now()-start);
  }
  const p95 = times.sort((a,b) => a-b)[28];
  console.info(label+' p95 ('+process.platform+' '+process.arch+', 30 runs): '+p95.toFixed(2)+' ms');
  expect(p95).toBeLessThanOrEqual(milliseconds);
}

it('pages 20,000 authorized entries within 150 ms with and without intersecting scopes',async () => {
  for (const filtered of [false,true]) {
    const ids = expected.filter(row => !filtered || row.project==='project-3' && row.bot==='bot-2')
      .slice(-50).reverse().map(row=>row.id);
    const url = base+'entries?limit=50'+(filtered ? '&project=project-3&agent=bot-2' : '');
    const statements = spyOn(store.db,'prepare');
    try {
      await (await dispatch(url)).json();
      const sql = statements.mock.calls.map(([sql]) => sql).find(sql => sql.includes('ORDER BY h.event_at DESC,h.key DESC'));
      expect(sql).toBeString();
      const bindings = filtered ? ['feed-entry','projectIds','project-3','agentIds','bot-2'] : ['feed-entry'];
      const plan = store.db.query<{detail:string},string[]>('EXPLAIN QUERY PLAN '+sql).all(...bindings).map(row=>row.detail).join(' ');
      expect(plan).toContain('work_feed_page');
      expect(plan).not.toContain('USE TEMP B-TREE');
      if (filtered) expect(plan.match(/SEARCH s (?:EXISTS )?USING (?:COVERING INDEX|PRIMARY KEY)/g)).toHaveLength(2);
    } finally { statements.mockRestore(); }
    await budget(filtered ? 'Project and bot' : 'First page',150,async () => {
      const page: FeedStreamPage = await (await dispatch(url)).json();
      expect(page.items.map(record=>record.key)).toEqual(ids);
      expect(page.nextCursor).toBeString();
    });
  }
},30_000);

async function replay(read:Read) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(5000)]);
  try {
    // The older URL cursor must lose to the browser's Last-Event-ID.
    const response = await read(base+'events?collection=entries&after=stale',{
      headers:{'Last-Event-ID':resumeFrom},signal});
    expect(response.headers.get('Content-Type')).toContain('text/event-stream');
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const applied = new Map<string,string>();
    let buffer = '';
    for (;;) {
      const {value,done} = await reader.read();
      if (done) throw new Error('Replay closed before catching up');
      buffer += decoder.decode(value,{stream:true});
      for (let end; (end=buffer.indexOf('\n\n'))>=0;) {
        const lines = buffer.slice(0,end).split('\n');
        buffer = buffer.slice(end+2);
        const event = lines.find(line=>line.startsWith('event:'))?.slice(6).trim();
        if (event===FEED_STREAM_EVENTS.ready) {
          expect([...applied]).toEqual(expected.slice(-1000).map(row=>[row.id,row.body]));
          return;
        }
        if (event===FEED_STREAM_EVENTS.reset) throw new Error('Valid cursor was reset');
        if (event!==FEED_STREAM_EVENTS.batch) continue;
        const batch = JSON.parse(lines.find(line=>line.startsWith('data:'))!.slice(5));
        expect(batch.upserts.length + batch.removed.length).toBeLessThanOrEqual(100);
        for(const row of batch.upserts as FeedIndexRecord[]) {
          if(row.kind!=='feed-entry') throw new Error('Wrong collection');
          applied.set(row.key,row.value.body);
        }
      }
    }
  } finally { controller.abort(); }
}

it('applies 1,000 committed changes within one second through worker SSE', async () => {
  // Inspect the SQL actually issued during replay. A small wire frame could
  // otherwise hide a reader materializing thousands of references at once.
  const queries = spyOn(store.db, 'query');
  try {
    await replay(dispatch);
    const reads = queries.mock.calls.map(([sql]) => sql)
      .filter(sql => sql.includes('FROM work_feed_content_journal WHERE kind='));
    expect(reads.length).toBeGreaterThanOrEqual(10);
    for (const sql of reads) {
      const limit = /ORDER BY seq LIMIT (\d+)\s*$/i.exec(sql);
      expect(limit).not.toBeNull();
      expect(Number(limit![1])).toBeLessThanOrEqual(100);
    }
  } finally { queries.mockRestore(); }
  await budget('Worker SSE replay',1000,() => replay(dispatch));
},65_000);

it('applies 1,000 committed changes within one second over loopback',async () => {
  let batchWrites = 0;
  let largestBatchBytes = 0;
  let peakBufferedBytes = 0;
  let peakPendingBatches = 0;
  let writesWhileBlocked = 0;
  const server = createServer((req, res) => {
    const write = res.write.bind(res);
    const pendingBatchSizes: number[] = [];
    let pendingPayloadBytes = 0;
    let blocked = false;
    res.on('drain', () => { blocked = false; });
    res.write = ((chunk: string | Buffer, ...args: unknown[]) => {
      // Adding a completion callback changes when Bun flushes and returns
      // false. Observe the original write and its real HTTP writable buffer.
      const bufferedBefore = res.writableLength;
      const accepted: boolean = Reflect.apply(write, res, [chunk, ...args]);
      if (typeof chunk === 'string' && chunk.startsWith('event: '+FEED_STREAM_EVENTS.batch+'\n')) {
        if (blocked) writesWhileBlocked++;
        batchWrites++;
        const size = Buffer.byteLength(chunk);
        const wireBytes = size + size.toString(16).length + 4; // HTTP chunk size and CRLFs
        // The writable is FIFO. Drop a preceding batch only if all remaining
        // bytes fit in the payloads queued after it. Excluding framing bytes
        // from those sizes conservatively includes any partly flushed batch.
        while (pendingBatchSizes.length && pendingPayloadBytes - pendingBatchSizes[0] >= bufferedBefore) {
          pendingPayloadBytes -= pendingBatchSizes.shift()!;
        }
        pendingBatchSizes.push(size);
        pendingPayloadBytes += size;
        peakPendingBatches = Math.max(peakPendingBatches, pendingBatchSizes.length);
        largestBatchBytes = Math.max(largestBatchBytes, wireBytes);
        peakBufferedBytes = Math.max(peakBufferedBytes, res.writableLength);
      }
      if (!accepted) blocked = true;
      return accepted;
    }) as typeof res.write;
    app(req, res);
  });
  try {
    await new Promise<void>((resolve,reject) => {
      server.once('error',reject);
      server.listen(0,'127.0.0.1',resolve);
    });
    const address = server.address();
    if (!address || typeof address==='string') throw new Error('Expected TCP listener');
    const origin = 'http://127.0.0.1:'+address.port;
    await budget('Loopback SSE replay',1000,() => replay((path,init)=>fetch(origin+path,init)));
    expect(batchWrites).toBeGreaterThan(0);
    expect(writesWhileBlocked).toBe(0);
    expect(peakPendingBatches).toBeLessThanOrEqual(2);
    expect(peakBufferedBytes).toBeGreaterThan(0);
    expect(peakBufferedBytes).toBeLessThanOrEqual(2 * largestBatchBytes);
  } finally {
    if (server.listening) console.info(`Loopback SSE per connection: ${peakPendingBatches} peak pending batches, ${peakBufferedBytes} peak buffered bytes, ${largestBatchBytes} bytes in the largest batch`);
    server.closeAllConnections();
    server.close();
  }
},65_000);
