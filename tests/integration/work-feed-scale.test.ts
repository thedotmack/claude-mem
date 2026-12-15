// Run on the ubuntu-latest CI integration lane. Seeding and warm-up are
// excluded. Replay ends when the client has applied all 1,000 changed entries.
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { IncomingMessage, ServerResponse, createServer } from 'node:http';
import { Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { FEED_STREAM_EVENTS, type FeedIndexRecord, type FeedStreamPage } from '../../src/shared/work-feed-stream.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { WorkFeedRoutes } from '../../src/services/worker/http/routes/WorkFeedRoutes.js';
import { publishSharedRecords } from '../../src/services/work-view/shared-record-store.mjs';
import { workFeedEntryId } from '../../src/services/work-view/shared-records.mjs';
import { isSharedProjectionValue } from '../../src/services/work-view/shared-projection.mjs';
import { readSseEvents } from '../../src/shared/sse-reader.js';

const deviceId = 'scale-fixture';
const base = '/api/work-view/feed/';
const projects = Array.from({length:10}, (_,i) => 'project-' + i);
const bots = ['bot-0','bot-1','bot-2'];
const app = express();
const expected: {id:string; body:string; project:string; bot:string}[] = [];
let store: SessionStore;
let resumeFrom: string;
let initialWatermark: string;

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
  initialWatermark = (await (await dispatch(base+'entries?limit=1')).json() as FeedStreamPage).watermark;
  for (let start=0;start<20_000;) {
    if (start===19_000) resumeFrom = (await (await dispatch(base+'entries?limit=50')).json() as FeedStreamPage).watermark;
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
      const page = await (await dispatch(url)).json() as FeedStreamPage;
      expect(page.items.map(record=>record.key)).toEqual(ids);
      expect(page.nextCursor).toBeString();
    });
  }
},30_000);

async function* replayBatches(read: Read, after: string, timeoutMs = 5000) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(timeoutMs)]);
  try {
    // The older URL cursor must lose to the browser's Last-Event-ID.
    const response = await read(base+'events?collection=entries&after=stale',{
      headers:{'Last-Event-ID':after},signal});
    expect(response.headers.get('Content-Type')).toContain('text/event-stream');
    for await (const frame of readSseEvents(response.body!)) {
      if (frame.event===FEED_STREAM_EVENTS.ready) return;
      if (frame.event!==FEED_STREAM_EVENTS.batch) throw new Error('Unexpected replay event: '+frame.event);
      const batch = JSON.parse(frame.data);
      expect(batch.upserts.length + batch.removed.length).toBeLessThanOrEqual(100);
      expect(batch.removed).toHaveLength(0);
      yield batch.upserts as FeedIndexRecord[];
    }
    throw new Error('Replay closed before catching up');
  } finally { controller.abort(); }
}

async function replay(read:Read) {
  const applied: [string,string][] = [];
  for await (const batch of replayBatches(read,resumeFrom)) {
    for (const row of batch) {
      if (row.kind!=='feed-entry') throw new Error('Wrong collection');
      applied.push([row.key,row.value.body]);
    }
  }
  expect(applied).toEqual(expected.slice(-1000).map(row=>[row.id,row.body]));
}

it('applies 1,000 committed changes within one second through worker SSE', async () => {
  // Inspect the SQL actually issued during replay. A small wire frame could
  // otherwise hide a reader materializing thousands of references at once.
  const queries = spyOn(store.db, 'query');
  let replaySql: string;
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
    replaySql = reads[0];
  } finally { queries.mockRestore(); }
  const journalRead = spyOn(store.db.query(replaySql),'all');
  try {
    await replay(dispatch);
    const counts = journalRead.mock.results.map(result => (result.value as unknown[]).length);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(1000);
    const peak = Math.max(...counts);
    expect(peak).toBeLessThanOrEqual(100);
    console.info(`Journal replay: ${counts.length} reads, ${peak} maximum references per read`);
  } finally { journalRead.mockRestore(); }
  await budget('Worker SSE replay',1000,() => replay(dispatch));
},65_000);

function observeWrites(res: ServerResponse) {
  const stats = {batchWrites:0, largestBatchBytes:0, peakBufferedBytes:0, peakPendingBatches:0, writesWhileBlocked:0, blockedAt:0};
  const write = res.write.bind(res);
  const pendingBatchSizes: number[] = [];
  let pendingPayloadBytes = 0;

  res.on('drain', () => { stats.blockedAt = 0; });
  res.write = ((chunk: string | Buffer, ...args: unknown[]) => {
    // Adding a completion callback changes when Bun flushes and returns
    // false. Observe the original write and its real HTTP writable buffer.
    const bufferedBefore = res.writableLength;
    if (stats.blockedAt) stats.writesWhileBlocked++;
    const accepted: boolean = Reflect.apply(write, res, [chunk, ...args]);
    if (typeof chunk === 'string' && chunk.startsWith('event: '+FEED_STREAM_EVENTS.batch+'\n')) {
      stats.batchWrites++;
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
      stats.peakPendingBatches = Math.max(stats.peakPendingBatches, pendingBatchSizes.length);
      stats.largestBatchBytes = Math.max(stats.largestBatchBytes, wireBytes);
      stats.peakBufferedBytes = Math.max(stats.peakBufferedBytes, res.writableLength);
    }
    if (!accepted && !stats.blockedAt) stats.blockedAt = performance.now();
    return accepted;
  }) as typeof res.write;
  return stats;
}

function checkBuffer(stats: ReturnType<typeof observeWrites>) {
  expect(stats.batchWrites).toBeGreaterThan(0);
  expect(stats.writesWhileBlocked).toBe(0);
  expect(stats.peakPendingBatches).toBeLessThanOrEqual(2);
  expect(stats.peakBufferedBytes).toBeGreaterThan(0);
  expect(stats.peakBufferedBytes).toBeLessThanOrEqual(2 * stats.largestBatchBytes);
}

async function listen(server: ReturnType<typeof createServer>) {
  await new Promise<void>((resolve,reject) => {
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  const address = server.address();
  if (!address || typeof address==='string') throw new Error('Expected TCP listener');
  return 'http://127.0.0.1:'+address.port;
}

it('disconnects a paused TCP reader and resumes exactly after its consumed batch', async () => {
  const closed = Promise.withResolvers<{ stats: ReturnType<typeof observeWrites>; blockedMs: number; destroyed: boolean }>();
  const server = createServer((req, res) => {
    if (req.url?.includes('after='+initialWatermark)) {
      const stats = observeWrites(res);
      res.once('close', () => closed.resolve({
        stats,
        blockedMs: stats.blockedAt ? performance.now() - stats.blockedAt : 0,
        destroyed: res.destroyed,
      }));
    }
    app(req,res);
  });
  let client: ReturnType<typeof Bun.spawn> | undefined;
  let deadline: NodeJS.Timeout | undefined;
  try {
    const origin = await listen(server);
    const path = base+'events?collection=entries&after='+initialWatermark;
    const fixture = fileURLToPath(new URL('./fixtures/paused-feed-reader.cjs',import.meta.url));
    const slow = Bun.spawn(['node',fixture,origin+path],{stdin:'pipe',stdout:'pipe',stderr:'inherit'});
    client = slow;
    const frames = readSseEvents(slow.stdout);
    const timeout = new Promise<never>((_,reject) => {
      deadline = setTimeout(() => reject(new Error('Paused socket remained connected')),15_000);
    });
    const earlyExit = slow.exited.then(code => { throw new Error(`Paused reader exited before server disconnect (code ${code})`); });
    const first = await Promise.race([frames.next(),earlyExit,timeout]);
    if (first.done) throw new Error('Paused reader closed stdout before the first feed batch');
    expect(first.value.event).toBe(FEED_STREAM_EVENTS.batch);
    expect(first.value.id).toBeString();
    const firstBatch = JSON.parse(first.value.data);
    expect(firstBatch.upserts).toHaveLength(100);
    expect(firstBatch.removed).toHaveLength(0);
    const {stats,blockedMs,destroyed} = await Promise.race([closed.promise,earlyExit,timeout]);
    slow.kill();
    expect((await frames.next()).done).toBe(true);
    expect(destroyed).toBe(true);
    expect(blockedMs).toBeGreaterThanOrEqual(4900);
    checkBuffer(stats);

    const outstanding = new Map(expected.map(row => [row.id,row.body]));
    // Entries published together share a transaction. Their replay order is
    // the committed journal sequence, which can differ from fixture order.
    const committed = store.db.query<{key:string},[]>(
      "SELECT key FROM work_feed_content_journal WHERE kind='feed-entry' ORDER BY seq"
    ).all();
    expect(committed).toHaveLength(20_000);
    let applied = 0;
    function apply(records: FeedIndexRecord[]) {
      for (const row of records) {
        if (row.key!==committed[applied]?.key || row.kind!=='feed-entry' || outstanding.get(row.key)!==row.value.body) {
          throw new Error(`Unexpected feed entry at position ${applied + 1}: expected ${committed[applied]?.key}, got ${row.key}`);
        }
        outstanding.delete(row.key);
        applied++;
      }
    }
    apply(firstBatch.upserts);
    for await (const batch of replayBatches((url,init)=>fetch(origin+url,init),first.value.id!,15_000)) apply(batch);
    const resumed = applied - firstBatch.upserts.length;
    expect(resumed).toBe(19_900);
    expect(outstanding.size).toBe(0);
    console.info(`Paused reader disconnected after ${Math.round(blockedMs)} ms blocked with ${stats.peakPendingBatches} peak pending batches; resumed ${resumed} entries in journal order`);
  } finally {
    clearTimeout(deadline);
    client?.kill();
    if (client) await client.exited;
    server.closeAllConnections();
    server.close();
  }
},45_000);

it('applies 1,000 committed changes within one second over loopback',async () => {
  const connections: ReturnType<typeof observeWrites>[] = [];
  const server = createServer((req, res) => {
    connections.push(observeWrites(res));
    app(req, res);
  });
  try {
    const origin = await listen(server);
    await budget('Loopback SSE replay',1000,() => replay((path,init)=>fetch(origin+path,init)));
    expect(connections).toHaveLength(31);
    for (const stats of connections) checkBuffer(stats);
    const batches = Math.max(...connections.map(stats=>stats.peakPendingBatches));
    const bytes = Math.max(...connections.map(stats=>stats.peakBufferedBytes));
    const largest = Math.max(...connections.map(stats=>stats.largestBatchBytes));
    console.info(`Loopback SSE per connection: ${batches} peak pending batches, ${bytes} peak buffered bytes, ${largest} bytes in the largest batch`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
},65_000);
