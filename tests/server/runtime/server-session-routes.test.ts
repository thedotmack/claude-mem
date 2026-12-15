// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import pg from 'pg';
import { sessionInitHandler, setSessionInitDependenciesForTesting } from '../../../src/cli/handlers/session-init.js';
import { createHash } from 'node:crypto';
import { Server } from '../../../src/services/server/Server.js';
import { ServerV1PostgresRoutes } from '../../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
  type PostgresStorageRepositories,
} from '../../../src/storage/postgres/index.js';
import { DisabledServerQueueManager } from '../../../src/server/runtime/types.js';
import { PostgresAgentEventsRepository } from '../../../src/storage/postgres/agent-events.js';
import { logger } from '../../../src/utils/logger.js';
import { quoteIdentifier, newApiKey } from '../../sdk/pg-isolation.js';
import { ServerClient } from '../../../src/services/hooks/server-client.js';
import { convertLibraryOutput } from '../../../src/services/media/library-converter.js';
import { libraryOutputIdentity } from '../../../src/shared/library-output-identity.js';
import { REQUEST_BINDING_REASONS } from '../../../src/shared/delivery-inspection.js';
import type { LibraryOutput } from '../../../src/shared/library-outputs.js';

const testDatabaseUrl = process.env.CLAUDE_MEM_TEST_POSTGRES_URL;

describe('ServerV1PostgresRoutes Phase 6 session endpoints', () => {
  if (!testDatabaseUrl) {
    it.skip('requires CLAUDE_MEM_TEST_POSTGRES_URL', () => {});
    return;
  }

  let pool: pg.Pool;
  let client: PostgresPoolClient;
  let schemaName: string;
  let storage: PostgresStorageRepositories;
  let server: Server;
  let port: number;
  let teamId: string;
  let projectId: string;
  let apiKeyRaw: string;
  let enqueuedEventJobs: { id: string; payload: unknown }[] = [];
  let enqueuedSummaryJobs: { id: string; payload: unknown }[] = [];
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(async () => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
    ];
    pool = new pg.Pool({ connectionString: testDatabaseUrl });
    client = await pool.connect();
    schemaName = `cm_phase6_routes_${crypto.randomUUID().replaceAll('-', '_')}`;
    await client.query(`CREATE SCHEMA ${quoteIdentifier(schemaName)}`);
    await client.query(`SET search_path TO ${quoteIdentifier(schemaName)}`);
    await bootstrapServerPostgresSchema(client);
    pool.on('connect', (poolClient) => {
      poolClient.query(`SET search_path TO ${quoteIdentifier(schemaName)}`).catch(() => {});
    });
    storage = createPostgresStorageRepositories(client);

    const team = await storage.teams.create({ name: 'team' });
    const project = await storage.projects.create({ teamId: team.id, name: 'p' });
    teamId = team.id;
    projectId = project.id;

    const { raw, hash } = newApiKey();
    apiKeyRaw = raw;
    await storage.auth.createApiKey({
      keyHash: hash,
      teamId,
      projectId,
      actorId: 'test',
      scopes: ['memories:read', 'memories:write'],
    });

    enqueuedEventJobs = [];
    enqueuedSummaryJobs = [];

    server = new Server({
      getInitializationComplete: () => true,
      getMcpReady: () => true,
      onShutdown: mock(() => Promise.resolve()),
      onRestart: mock(() => Promise.resolve()),
      workerPath: '/test/worker.cjs',
      runtime: 'server-beta',
      getAiStatus: () => ({ provider: 'disabled', authMethod: 'api-key', lastInteraction: null }),
    });
    server.registerRoutes(new ServerV1PostgresRoutes({
      pool: pool as never,
      queueManager: new DisabledServerQueueManager('disabled in tests'),
      authMode: 'api-key',
      getEventQueue: () => ({
        async add(jobId: string, payload: unknown) {
          enqueuedEventJobs.push({ id: jobId, payload });
        },
        async getJob() { return null; },
        async remove() {},
      }) as never,
      getSummaryQueue: () => ({
        async add(jobId: string, payload: unknown) {
          enqueuedSummaryJobs.push({ id: jobId, payload });
        },
        async getJob() { return null; },
        async remove() {},
      }) as never,
    }));
    server.finalizeRoutes();
    await server.listen(0, '127.0.0.1');
    const address = server.getHttpServer()?.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    port = address.port;
  });

  afterEach(async () => {
    try { await server.close(); } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ERR_SERVER_NOT_RUNNING') throw error;
    }
    await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`);
    client.release();
    await pool.end();
    loggerSpies.forEach(spy => spy.mockRestore());
    mock.restore();
  });

  function authedFetch(path: string, init: RequestInit = {}, key = apiKeyRaw): Promise<Response> {
    return fetch(`http://127.0.0.1:${port}${path}`, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
    });
  }

  async function scopedKey(scopes: string[]): Promise<string> {
    const key = newApiKey();
    await storage.auth.createApiKey({ keyHash: key.hash, teamId, projectId, actorId: 'capture', scopes });
    return key.raw;
  }

  it('inspects the exact uploaded version against the acknowledged request from the same capture credential', async () => {
    const oldMedia = process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED;
    process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED = 'true';
    try {
      const at = Date.now() - 100;
      const contentSessionId = 'exact-delivery';
      const ask = 'Deliver "budget.csv" in My Work.\nInclude the exact text "Ops,25".\nInclude the exact text "Absent".';
      const start = (time:number, prompt:string, nativePromptId='live-claude:turn-'+time) => authedFetch('/v1/sessions/start', {
        method:'POST',body:JSON.stringify({projectId,contentSessionId,externalSessionId:contentSessionId,
          platformSource:'custom-ledger',bindLibraryRequest:true,inspectionRequest:true,nativePromptId,turnStartedAtEpoch:time,metadata:{prompt}}),
      });
      const receipt = await (await start(at,ask,'turn-42')).json();
      expect(receipt.requestStartedAtEpoch).toBe(at);
      expect(receipt.serverRequestProof).toMatch(/^[a-f0-9]{64}$/);
      expect(await (await start(at+10,ask,receipt.nativePromptId)).json()).toMatchObject({
        requestStartedAtEpoch:at,nativePromptId:receipt.nativePromptId,serverRequestProof:receipt.serverRequestProof,nativeRetry:true,
      });
      const source = Buffer.from('Department,Budget\nOps,25\n');
      const converted = await convertLibraryOutput(source,'budget.csv');
      const file: LibraryOutput = {name:'budget.csv',assetType:'spreadsheet',sourceEventId:'attachment',outputSlot:'out',
        version:converted.sourceSha256,contentHash:converted.sourceSha256,occurredAtEpoch:at+1,declared:false,signal:'attachment',
        availability:'origin-only',representation:{sha256:converted.sha256,bytes:converted.bytes.length,
          extension:converted.extension,mimeType:converted.mimeType,recipe:converted.recipe}};
      const base = '/v1/library/outputs';
      const payload = {originDeviceId:'producer',platformSource:'custom-ledger',contentSessionId,requestStartedAtEpoch:at,serverRequestProof:receipt.serverRequestProof,files:[file]};
      const send = (path:string, data:unknown, key=apiKeyRaw) =>
        authedFetch(base+path,{method:'POST',body:JSON.stringify({projectId,payload:data})},key);
      const put = (data:unknown, key=apiKeyRaw) => fetch(`http://127.0.0.1:${port}${base}/content/${converted.sha256}?projectId=${projectId}`, {
        method:'PUT',headers:{Authorization:'Bearer '+key,'Content-Type':'application/octet-stream',
          'x-library-registration':Buffer.from(JSON.stringify(data)).toString('base64url')},body:new Uint8Array(converted.bytes),
      });
      const detail = (id:string) => authedFetch(`${base}/${id}?projectId=${projectId}`);
      const unboundIds:string[] = [];
      for (const proof of [undefined,'0'.repeat(64)]) {
        const unbound = {...payload,serverRequestProof:proof,files:[{...file,sourceEventId:proof ? 'wrong-proof' : 'no-proof'}]};
        const registration = await send('',unbound);
        expect(registration.status).toBe(200);
        const key = (await registration.json()).items[0].id;
        unboundIds.push(key);
        expect((await put(unbound)).status).toBe(204);
        const item = await (await detail(key)).json();
        expect(item.requestBindingReason).toBe(REQUEST_BINDING_REASONS.missing);
        expect(item).not.toHaveProperty('inspection');
      }
      const id = (await (await send('',payload)).json()).items[0].id;
      const pending = await (await detail(id)).json();
      expect(pending).not.toHaveProperty('inspection');
      expect(pending).not.toHaveProperty('requestBindingReason');
      const otherKey = await scopedKey(['memories:read','memories:write']);
      expect((await send('/prepare',payload,otherKey)).status).toBe(404);
      expect((await put(payload,otherKey)).ok).toBe(false);
      expect((await put(payload)).status).toBe(204);
      const {inspection} = await (await detail(id)).json();
      expect(inspection).toMatchObject({assetVersion:file.version,inspectedHash:converted.sha256,deliveredToLibrary:true,
        requestHash:createHash('sha256').update(ask).digest('hex'),requestRevision:String(at),
        sourceHash:converted.sourceSha256,request:{kind:'server-prompt',sessionId:receipt.session.id,startedAtEpoch:at}});
      expect(await (await authedFetch(inspection.request.href)).json()).toMatchObject({
        text:ask,revision:inspection.requestRevision,sha256:inspection.requestHash,sessionId:receipt.session.id,
      });
      expect((await authedFetch(inspection.request.href,{},await scopedKey(['memories:write']))).status).toBe(403);
      expect((await send('',{...payload,files:[{...file,inspection}]})).status).toBe(400);
      expect(inspection.findings.map((finding:{result:string}) => finding.result)).toEqual(['met','met','unmet']);
      const catalog = await (await authedFetch(base+'?projectId='+projectId)).json();
      expect(catalog.items.find((item:{id:string})=>item.id===id)?.inspection).toEqual(inspection);
      for (const [suffix,requestStartedAtEpoch,key] of [['unrelated',at,otherKey]] as const) {
        const unbound = {...payload,requestStartedAtEpoch,files:[{...file,sourceEventId:suffix}]};
        const rejectedId = libraryOutputIdentity(unbound,unbound.files[0]).id;
        expect((await send('',unbound,key)).status).toBe(404);
        expect((await put(unbound,key)).status).toBe(404);
        expect((await detail(rejectedId)).status).toBe(404);
        expect((await authedFetch(`${base}/${rejectedId}/content?projectId=${projectId}`)).status).toBe(404);
      }
      const stale = at-120_000;
      expect(await (await start(stale,ask)).json()).not.toHaveProperty('requestStartedAtEpoch');
      const late = {...payload,requestStartedAtEpoch:stale,files:[{...file,sourceEventId:'stale',occurredAtEpoch:stale+1}]};
      expect((await send('',late)).status).toBe(404);
      expect((await put(late)).status).toBe(404);
      expect((await (await authedFetch(base+'?projectId='+projectId)).json()).items.map((item:{id:string})=>item.id).sort()).toEqual([id,...unboundIds].sort());
      expect((await client.query('SELECT asset_id FROM library_outputs')).rows.map(row=>row.asset_id).sort()).toEqual([id,...unboundIds].sort());
      const nextReceipt=await (await start(at+2,'A later request')).json();
      expect(nextReceipt.serverRequestProof).not.toBe(receipt.serverRequestProof);
      const adjacent = {...payload,requestStartedAtEpoch:at+2,files:[{...file,sourceEventId:'adjacent',occurredAtEpoch:at+3}]};
      expect((await send('',adjacent)).status).toBe(200);
      expect((await send('/prepare',adjacent)).status).toBe(200);
      expect((await send('/prepare',{...adjacent,serverRequestProof:nextReceipt.serverRequestProof})).status).toBe(200);
      expect((await put(adjacent)).status).toBe(404);
      expect((await put({...payload,serverRequestProof:nextReceipt.serverRequestProof})).status).toBe(404);
      expect(await (await detail(id)).text()).not.toContain(receipt.serverRequestProof);
      expect((await detail(id)).status).toBe(200);
      expect((await authedFetch(inspection.request.href,{},receipt.serverRequestProof)).ok).toBe(false);
      expect(await (await start(at+20,ask,receipt.nativePromptId)).json()).not.toHaveProperty('requestStartedAtEpoch');
      expect((await send('',{...payload,files:[{...file,occurredAtEpoch:at+3}]})).status).toBe(404);
      // Read-time checks also cover a request edited by an administrative client.
      await client.query('UPDATE library_turn_permissions SET request_text=$1 WHERE server_session_id=$2 AND starts_at=$3',
        ['Changed content',receipt.session.id,at]);
      expect((await authedFetch(inspection.request.href)).status).toBe(404);
      const changed = await (await detail(id)).json();
      expect(changed).not.toHaveProperty('inspection');
      expect(changed.requestBindingReason).toBe(REQUEST_BINDING_REASONS.changed);
      await start(at,'<private>Withdrawn</private>');
      expect((await authedFetch(inspection.request.href)).status).toBe(404);
      expect((await detail(id)).status).toBe(404);
      expect((await put(payload)).ok).toBe(false);
      // A legacy session with independently recorded public privacy permission
      // can still retain its original file, without associating it to a request.
      const legacySession = 'legacy-delivery';
      const serverBaseUrl = `http://127.0.0.1:${port}`;
      const hookClient = new ServerClient({serverBaseUrl, apiKey:apiKeyRaw});
      setSessionInitDependenciesForTesting({
        resolveRuntimeContext: () => ({runtime:'server', projectId, serverBaseUrl, client:hookClient}),
      });
      try {
        await sessionInitHandler.execute({sessionId:legacySession, cwd:process.cwd(), platform:'custom-ledger',
          eventOccurredAtEpochMs:at, prompt:'Public work'});
      } finally {
        setSessionInitDependenciesForTesting();
      }
      const permission = await client.query(`SELECT t.permitted FROM library_turn_permissions t
        JOIN server_sessions s ON s.id=t.server_session_id WHERE s.content_session_id=$1 AND t.starts_at=$2`, [legacySession,at]);
      expect(permission.rows).toEqual([{permitted:true}]);
      const legacy = {...payload,contentSessionId:legacySession,requestStartedAtEpoch:undefined,serverRequestProof:undefined};
      const legacyId = (await (await send('',legacy)).json()).items[0].id;
      expect((await put(legacy)).status).toBe(204);
      const oldItem = await (await detail(legacyId)).json();
      expect(oldItem).not.toHaveProperty('inspection');
      expect(oldItem).toMatchObject({version:file.version, requestBindingReason:REQUEST_BINDING_REASONS.missing});
      expect(oldItem).not.toHaveProperty('requestStartedAtEpoch');
      expect((await authedFetch(`${base}/${legacyId}/request?projectId=${projectId}`)).status).toBe(404);
      // Two different native submits can carry identical words in a millisecond.
      // Neither that collision nor a delayed retry can acquire the other's grant.
      await start(at+4,ask,'live-claude:first');
      expect(await (await start(at+4,ask,'live-claude:second')).json()).not.toHaveProperty('requestStartedAtEpoch');
      expect(await (await start(at+5,ask,'live-claude:second')).json()).not.toHaveProperty('requestStartedAtEpoch');
      expect(await (await start(at+6,ask,'live-claude:first')).json()).not.toHaveProperty('requestStartedAtEpoch');
      await client.query("UPDATE server_sessions SET agent_type='child' WHERE id=$1",[receipt.session.id]);
      const childReceipt = await (await start(at+7,ask,'live-claude:child')).json();
      const child = {...payload,requestStartedAtEpoch:at+7,serverRequestProof:childReceipt.serverRequestProof,files:[{...file,sourceEventId:'child',occurredAtEpoch:at+8}]};
      const childId = (await (await send('',child)).json()).items[0].id;
      expect((await put(child)).status).toBe(204);
      expect(await (await detail(childId)).json()).not.toHaveProperty('inspection');
      expect(enqueuedEventJobs).toHaveLength(0);
      expect(enqueuedSummaryJobs).toHaveLength(0);
    } finally {
      if (oldMedia === undefined) delete process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED;
      else process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED=oldMedia;
    }
  });

  it('accepts producer metadata and only the negotiated derivative in the owning project', async () => {
    const oldMedia = process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED;
    process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED = 'true';
    try {
      const contentSessionId = 'workbook-session';
      const turn = (turnStartedAtEpoch: number, prompt: string) =>
        authedFetch('/v1/sessions/start', {method:'POST', body:JSON.stringify({
          projectId, externalSessionId:contentSessionId, contentSessionId, platformSource:'codex', agentId:'worker', turnStartedAtEpoch, bindLibraryRequest:true, metadata:{prompt},
        })});
      const hidden = await turn(100,'');
      expect(hidden.status).toBe(201);
      expect(await hidden.json()).not.toHaveProperty('requestStartedAtEpoch');
      const confirmed = await turn(1200,'Produce a budget');
      expect(confirmed.status).toBe(200);
      const initialGrant = await confirmed.json();
      expect(initialGrant).toHaveProperty('requestStartedAtEpoch',1200);
      expect(await (await turn(90,'Out of order')).json()).not.toHaveProperty('requestStartedAtEpoch');
      const source = Buffer.from('Department,Budget\nOps,25\n');
      const converted = await convertLibraryOutput(source, 'budget.csv');
      const file = {name:'budget.csv',assetType:'spreadsheet',sourceEventId:'write-1',outputSlot:'output-1',
        version:converted.sourceSha256,contentHash:converted.sourceSha256,occurredAtEpoch:1234,declared:false,
        availability:'origin-only',representation:{sha256:converted.sha256,bytes:converted.bytes.length,
          extension:converted.extension,mimeType:converted.mimeType,recipe:converted.recipe}};
      const payload = {originDeviceId:'origin',platformSource:'codex',agentId:'subagent',contentSessionId,requestStartedAtEpoch:1200,serverRequestProof:initialGrant.serverRequestProof,files:[file]};
      const base = '/v1/library/outputs';
      const send = (path: string, data: unknown) => authedFetch(base + path, {method:'POST',body:JSON.stringify({projectId,payload:data})});
      expect((await send('',{...payload,files:[{...file,occurredAtEpoch:110}]})).status).toBe(404);
      expect((await send('',{...payload,requestStartedAtEpoch:100})).status).toBe(404);
      const post = await send('',payload);
      expect(post.status).toBe(200);
      const id = (await post.json()).items[0].id;
      expect((await (await send('',payload)).json()).items[0].id).toBe(id);
      expect((await send('',{...payload,files:[{...file,sourcePath:'/origin/budget.csv'}]})).status).toBe(400);
      expect((await (await send('/prepare',payload)).json()).upload).toBe(true);
      const changedManifest = {...file, representation:{...file.representation, sha256:'f'.repeat(64)}};
      expect((await send('',{...payload,files:[{...file,representation:undefined,contentHash:undefined,
        availability:'failed',failureCode:'storage_unavailable'}]})).status).toBe(200);
      expect((await send('/prepare',{...payload,files:[changedManifest]})).status).toBe(409);
      const put = (data: Uint8Array) => fetch(`http://127.0.0.1:${port}${base}/content/${converted.sha256}?projectId=${projectId}`, {
        method:'PUT',headers:{Authorization:'Bearer '+apiKeyRaw,'Content-Type':'application/octet-stream',
          'x-library-registration':Buffer.from(JSON.stringify(payload)).toString('base64url')},body:new Uint8Array(data),
      });
      expect((await put(Buffer.alloc(converted.bytes.length))).status).toBe(422);
      const content = base + '/' + id + '/content?projectId=' + projectId;
      expect((await authedFetch(content)).status).toBe(404);
      expect((await put(converted.bytes)).status).toBe(204);
      expect((await (await send('/prepare',payload)).json()).available).toBe(true);
      const conflict = {...file, representation:{...file.representation, sha256:'f'.repeat(64)}};
      expect((await send('/prepare',{...payload,files:[conflict]})).status).toBe(409);
      const served = await authedFetch(content);
      expect(served.headers.get('content-disposition')).toContain('attachment');
      expect(Buffer.from(await served.arrayBuffer())).toEqual(converted.bytes);
      expect((await (await authedFetch(base+'?projectId='+projectId)).json()).items).toMatchObject([
        {id,availability:'available',agentId:'subagent',requestStartedAtEpoch:1200},
      ]);
      // Even a byte-identical second occurrence needs its own authorized upload.
      const other = {...payload,files:[{...file,sourceEventId:'write-2'}]};
      expect((await (await send('/prepare',other)).json()).upload).toBe(true);
      const sibling = await storage.projects.create({name:'sibling',teamId});
      const key = newApiKey();
      await storage.auth.createApiKey({keyHash:key.hash,teamId,projectId:sibling.id,actorId:'other',scopes:['memories:read']});
      expect((await authedFetch(content,{},key.raw)).status).toBe(403);
      expect((await authedFetch(base+'/'+id+'/content?projectId='+sibling.id,{},key.raw)).status).toBe(404);
      expect(enqueuedEventJobs).toHaveLength(0);
      expect(enqueuedSummaryJobs).toHaveLength(0);
      await turn(1240, '');
      expect((await send('',{...payload,files:[{...file,sourceEventId:'private',occurredAtEpoch:1243}]})).status).toBe(404);
      const pageGrant=await (await turn(1400,'Another public request')).json();
      const paged = {...payload,requestStartedAtEpoch:1400,serverRequestProof:pageGrant.serverRequestProof,files:[{...file,sourceEventId:'paged',occurredAtEpoch:1430}]};
      expect((await send('',{...paged,requestStartedAtEpoch:1200})).status).toBe(404);
      const newest = (await (await send('',paged)).json()).items[0].id;
      await send('',{...paged,files:[{...paged.files[0],occurredAtEpoch:1500}]});
      const first = await (await authedFetch(base+'?projectId='+projectId+'&limit=1')).json();
      expect(first.items[0]).toMatchObject({id:newest,occurredAtEpoch:1430});
      const next = await (await authedFetch(base+'?projectId='+projectId+'&limit=1&beforeAt='+first.nextCursor.at+'&beforeId='+first.nextCursor.id)).json();
      expect(next.items[0].id).not.toBe(newest);
      // A late public turn also invalidates the old binding.
      const latestGrant=await (await turn(1420,'Separate task')).json();
      expect((await authedFetch(base+'/'+newest+'?projectId='+projectId)).status).toBe(404);
      const latest = {...paged,requestStartedAtEpoch:1420,serverRequestProof:latestGrant.serverRequestProof,files:[{...paged.files[0],sourceEventId:'bound'}]};
      const bound = (await (await send('',latest)).json()).items[0].id;
      await turn(1420, 'Separate task');
      expect((await authedFetch(base+'/'+bound+'?projectId='+projectId)).status).toBe(200);
      expect(await (await turn(1420, 'Conflicting task at the same instant')).json()).not.toHaveProperty('requestStartedAtEpoch');
      expect((await authedFetch(base+'/'+bound+'?projectId='+projectId)).status).toBe(404);
      expect((await send('',latest)).status).toBe(404);
      expect((await authedFetch('/v1/projects/'+projectId+'/memory',{method:'DELETE'})).status).toBe(200);
      await turn(Date.now()+1,'Recreated session');
      expect((await send('',payload)).status).toBe(404);
      expect((await send('',{...payload,files:[{...file,occurredAtEpoch:Date.now()+5}]})).status).toBe(404);
      expect((await put(converted.bytes)).status).toBe(404);
      expect((await authedFetch(content)).status).toBe(404);
      expect((await client.query('SELECT 1 FROM library_representations')).rowCount).toBe(0);
    } finally {
      if (oldMedia === undefined) delete process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED;
      else process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED = oldMedia;
    }
  });

  it('returns an existing session receipt without saved metadata to a write-only key', async () => {
    const input = { projectId, externalSessionId: 'shared-session', contentSessionId: 'shared-session',
      platformSource: 'cursor', metadata: { prompt: 'Owner opening prompt', project: 'private-checkout' } };
    const owner = await authedFetch('/v1/sessions/start', { method: 'POST', body: JSON.stringify(input) });
    expect(owner.status).toBe(201);
    const original = (await owner.json()).session;
    const writeKey = await scopedKey(['memories:write']);
    expect((await authedFetch(`/v1/sessions/${original.id}`, {}, writeKey)).status).toBe(403);

    const replay = await authedFetch('/v1/sessions/start', { method: 'POST', body: JSON.stringify({
      projectId, externalSessionId: input.externalSessionId, platformSource: 'cursor',
    }) }, writeKey);
    expect(replay.status).toBe(200);
    const receipt = (await replay.json()).session;
    expect(receipt.id).toBe(original.id);
    expect(receipt.metadata).toBeUndefined();
    expect(receipt).toMatchObject({ projectId, teamId, externalSessionId: 'shared-session',
      contentSessionId: 'shared-session', platformSource: 'cursor', endedAtEpoch: null });
    const stored = await storage.sessions.getByIdForScope({ id: original.id, projectId, teamId });
    expect(stored?.metadata).toEqual(input.metadata);
  });

  it('ends and re-ends a session without reading its saved metadata through a write-only key', async () => {
    const session = await storage.sessions.create({ projectId, teamId, externalSessionId: 'end-only',
      metadata: { prompt: 'Owner private planning details' } });
    const writeKey = await scopedKey(['memories:write']);
    expect((await authedFetch(`/v1/sessions/${session.id}`, {}, writeKey)).status).toBe(403);
    const receipts = [];
    for (let repeat = 0; repeat < 2; repeat++) {
      const response = await authedFetch(`/v1/sessions/${session.id}/end`, { method: 'POST' }, writeKey);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.session.id).toBe(session.id);
      expect(body.session.endedAtEpoch).not.toBeNull();
      expect(body.session.metadata).toBeUndefined();
      receipts.push(body);
    }
    expect(receipts[1].generationJob.id).toBe(receipts[0].generationJob.id);
    expect(receipts[1].session.endedAtEpoch).toBe(receipts[0].session.endedAtEpoch);
    const ownerRead = await authedFetch(`/v1/sessions/${session.id}`);
    expect((await ownerRead.json()).session.metadata).toEqual(session.metadata);
  });

  for (const scopes of [['memories:read', 'memories:write'], ['*']]) {
    it(`retains full session responses with ${scopes.join(', ')} scope`, async () => {
      const session = await storage.sessions.create({ projectId, teamId, externalSessionId: 'full-receipt',
        metadata: { prompt: 'Visible to authorized recall' } });
      const key = await scopedKey(scopes);
      const replay = await authedFetch('/v1/sessions/start', { method: 'POST',
        body: JSON.stringify({ projectId, externalSessionId: session.externalSessionId }) }, key);
      expect(replay.status).toBe(200);
      expect((await replay.json()).session.metadata).toEqual(session.metadata);
      const ended = await authedFetch(`/v1/sessions/${session.id}/end`, { method: 'POST' }, key);
      expect(ended.status).toBe(200);
      expect((await ended.json()).session.metadata).toEqual(session.metadata);
    });
  }

  it('keeps the hook client start, capture and end flow working with write-only receipts', async () => {
    const apiKey = await scopedKey(['memories:write']);
    const hook = new ServerClient({ serverBaseUrl: `http://127.0.0.1:${port}`, apiKey });
    const started = await hook.startSession({ projectId, externalSessionId: 'capture-only',
      contentSessionId: 'capture-only', platformSource: 'cursor', metadata: { prompt: 'Capture this work' } });
    const event = await hook.recordEvent({ projectId, serverSessionId: started.session.id,
      sourceType: 'hook', eventType: 'tool_use', occurredAtEpoch: Date.now(), generate: false,
      payload: { tool: 'Read', result: 'fixture' } });
    expect(event.event.serverSessionId).toBe(started.session.id);
    const ended = await hook.endSession({ sessionId: started.session.id });
    expect(ended.session.id).toBe(started.session.id);
    expect(ended.session.endedAtEpoch).not.toBeNull();
    expect(started.session.metadata).toBeUndefined();
    expect(ended.session.metadata).toBeUndefined();
    expect(event.event.payload).toBeUndefined();
    expect(event.event.metadata).toBeUndefined();
    expect(enqueuedSummaryJobs).toHaveLength(1);
  });

  async function existingEvent() {
    const payload = { tool: 'Read', result: 'recorded delivery' };
    const occurredAtEpoch = 1_700_000_000_000;
    const event = await storage.agentEvents.create({ projectId, teamId, sourceAdapter: 'api',
      eventType: 'tool_use', platformSource: 'cursor', payload, occurredAt: new Date(occurredAtEpoch),
      metadata: { note: 'Saved event context from another writer' } });
    return { event, body: { projectId, sourceType: 'api', eventType: 'tool_use',
      platformSource: 'cursor', payload, occurredAtEpoch } };
  }

  for (const batch of [false, true]) {
    for (const wait of [false, true]) {
      it(`omits stored event content from write-only ${batch ? 'batch' : 'single'} ${wait ? 'wait' : 'ordinary'} receipts`, async () => {
        const original = await existingEvent();
        const writeKey = await scopedKey(['memories:write']);
        expect((await authedFetch(`/v1/events/${original.event.id}`, {}, writeKey)).status).toBe(403);
        // With generation disabled, wait=true exercises its response branch
        // immediately. Ordinary replies retain their queued job descriptor.
        const path = `/v1/events${batch ? '/batch' : ''}${wait ? '?generate=false&wait=true' : ''}`;
        const response = await authedFetch(path, { method: 'POST',
          body: JSON.stringify(batch ? [original.body] : original.body) }, writeKey);
        expect(response.status).toBe(201);
        const body = await response.json();
        const receipt = batch ? body.events[0] : body;
        expect(receipt.event.id).toBe(original.event.id);
        expect(receipt.event.metadata).toBeUndefined();
        expect(receipt.event.payload).toBeUndefined();
        expect(receipt.event).toMatchObject({ projectId, teamId, platformSource: 'cursor', eventType: 'tool_use' });
        if (wait) expect(receipt.generationJob).toBeNull();
        else expect(receipt.generationJob.status).toBe('queued');
        const ownerRead = await authedFetch(`/v1/events/${original.event.id}`);
        expect((await ownerRead.json()).event.metadata).toEqual(original.event.metadata);
      });
    }
  }

  for (const scopes of [['memories:read', 'memories:write'], ['*']]) {
    it(`retains full event responses with ${scopes.join(', ')} scope`, async () => {
      const original = await existingEvent();
      const key = await scopedKey(scopes);
      for (const batch of [false, true]) {
        const response = await authedFetch(`/v1/events${batch ? '/batch' : ''}?generate=false&wait=true`, {
          method: 'POST', body: JSON.stringify(batch ? [original.body] : original.body),
        }, key);
        expect(response.status).toBe(201);
        const body = await response.json();
        const receipt = batch ? body.events[0] : body;
        expect(receipt.event.id).toBe(original.event.id);
        expect(receipt.event.payload).toEqual(original.event.payload);
        expect(receipt.event.metadata).toEqual(original.event.metadata);
      }
    });
  }

  it('POST /v1/sessions/start is idempotent on legacy no-platform external_session_id', async () => {
    const a = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'ext-1' }),
    });
    expect(a.status).toBe(201);
    const aJson = await a.json();
    const b = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'ext-1' }),
    });
    expect(b.status).toBe(200);
    const bJson = await b.json();
    expect(bJson.session.id).toBe(aJson.session.id);
  });

  it('POST /v1/sessions/start scopes external_session_id by normalized platformSource', async () => {
    const cursor = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'shared-ext', platformSource: 'Cursor' }),
    });
    expect(cursor.status).toBe(201);
    const cursorJson = await cursor.json();
    expect(cursorJson.session.platformSource).toBe('cursor');

    const cursorAgain = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'shared-ext', platformSource: 'cursor-cli' }),
    });
    expect(cursorAgain.status).toBe(200);
    const cursorAgainJson = await cursorAgain.json();
    expect(cursorAgainJson.session.id).toBe(cursorJson.session.id);

    const codex = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'shared-ext', platformSource: 'Codex CLI' }),
    });
    expect(codex.status).toBe(201);
    const codexJson = await codex.json();
    expect(codexJson.session.platformSource).toBe('codex');
    expect(codexJson.session.id).not.toBe(cursorJson.session.id);

    const legacy = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'shared-ext' }),
    });
    expect(legacy.status).toBe(201);
    const legacyJson = await legacy.json();
    expect(legacyJson.session.platformSource).toBeNull();
    expect(legacyJson.session.id).not.toBe(cursorJson.session.id);
    expect(legacyJson.session.id).not.toBe(codexJson.session.id);
  });

  it('POST /v1/sessions/:id/end enqueues exactly one summary job, idempotent on re-end', async () => {
    const startResp = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'ext-end' }),
    });
    const { session } = await startResp.json();

    const end1 = await authedFetch(`/v1/sessions/${session.id}/end`, { method: 'POST' });
    expect(end1.status).toBe(200);
    const end1Json = await end1.json();
    expect(end1Json.generationJob.sourceType).toBe('session_summary');
    expect(end1Json.session.endedAtEpoch).not.toBeNull();
    expect(enqueuedSummaryJobs.length).toBe(1);

    const end2 = await authedFetch(`/v1/sessions/${session.id}/end`, { method: 'POST' });
    expect(end2.status).toBe(200);
    const end2Json = await end2.json();
    // Same generation job id (UNIQUE collapse).
    expect(end2Json.generationJob.id).toBe(end1Json.generationJob.id);
    // Re-ending may still publish to the queue (BullMQ add() is idempotent on
    // jobId), but the outbox row count is unchanged. We assert the outbox
    // collapse rather than queue-publish count.
    const allJobs = await storage.observationGenerationJobs.listByStatusForScope({
      status: 'queued',
      projectId,
      teamId,
    });
    const summaryJobs = allJobs.filter(j => j.sourceType === 'session_summary');
    expect(summaryJobs.length).toBe(1);
  });

  it('GET /v1/sessions/:id returns 404 for cross-project requests', async () => {
    // Create a foreign project + session under a different team.
    const otherTeam = await storage.teams.create({ name: 'other' });
    const otherProject = await storage.projects.create({ teamId: otherTeam.id, name: 'other-p' });
    const otherSession = await storage.sessions.create({
      teamId: otherTeam.id,
      projectId: otherProject.id,
      externalSessionId: 'foreign',
    });

    const resp = await authedFetch(`/v1/sessions/${otherSession.id}`);
    expect(resp.status).toBe(404);
  });

  it('POST /v1/events with per-event policy enqueues immediately', async () => {
    const startResp = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({ projectId, externalSessionId: 'ext-evt' }),
    });
    const { session } = await startResp.json();

    const eventResp = await authedFetch('/v1/events', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        serverSessionId: session.id,
        sourceType: 'api',
        eventType: 'tool_use',
        payload: { tool: 'read' },
        occurredAtEpoch: Date.now(),
      }),
    });
    expect(eventResp.status).toBe(201);
    expect(enqueuedEventJobs.length).toBe(1);
  });

  it('POST /v1/events rejects an occurredAtEpoch past the JS Date range with 400', async () => {
    const eventResp = await authedFetch('/v1/events', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        sourceType: 'api',
        eventType: 'tool_use',
        payload: { tool: 'read' },
        occurredAtEpoch: 9e15,
      }),
    });
    expect(eventResp.status).toBe(400);
    expect((await eventResp.json()).error).toBe('ValidationError');
  });

  it('POST /v1/events answers 400 InvalidData when Postgres rejects the data (SQLSTATE class 22)', async () => {
    // A real data exception from this Postgres (NUL in jsonb -> 22P05).
    const pgError = await client.query('SELECT $1::jsonb', ['{"a":"\\u0000"}']).then(() => null, (e: unknown) => e);
    expect((pgError as { code?: string }).code).toBe('22P05');
    const createSpy = spyOn(PostgresAgentEventsRepository.prototype, 'create').mockRejectedValueOnce(pgError);
    try {
      const eventResp = await authedFetch('/v1/events', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          sourceType: 'api',
          eventType: 'tool_use',
          payload: { tool: 'read' },
          occurredAtEpoch: Date.now(),
        }),
      });
      expect(eventResp.status).toBe(400);
      expect((await eventResp.json()).error).toBe('InvalidData');
    } finally {
      createSpy.mockRestore();
    }
  });

  it('POST /v1/events links by normalized platformSource when resolving contentSessionId', async () => {
    const cursorStart = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'shared-content-link',
        contentSessionId: 'shared-content-link',
        platformSource: 'Cursor',
      }),
    });
    const cursorSession = (await cursorStart.json()).session;
    await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'shared-content-link',
        contentSessionId: 'shared-content-link',
        platformSource: 'Codex CLI',
      }),
    });

    const eventResp = await authedFetch('/v1/events', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        contentSessionId: 'shared-content-link',
        platformSource: 'cursor-cli',
        sourceType: 'api',
        eventType: 'tool_use',
        payload: { tool: 'Read' },
        occurredAtEpoch: Date.now(),
      }),
    });
    expect(eventResp.status).toBe(201);
    const eventJson = await eventResp.json();
    expect(eventJson.event.serverSessionId).toBe(cursorSession.id);
    expect(eventJson.event.platformSource).toBe('cursor');
  });

  it('POST /v1/events with explicit platformSource null links only the legacy contentSessionId session', async () => {
    const legacyStart = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'explicit-null-content-link',
        contentSessionId: 'explicit-null-content-link',
        platformSource: null,
      }),
    });
    const legacySession = (await legacyStart.json()).session;
    await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'explicit-null-content-link',
        contentSessionId: 'explicit-null-content-link',
        platformSource: 'Cursor',
      }),
    });

    const eventResp = await authedFetch('/v1/events?generate=false', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        contentSessionId: 'explicit-null-content-link',
        platformSource: null,
        sourceType: 'api',
        eventType: 'tool_use',
        payload: { tool: 'LegacyNull' },
        occurredAtEpoch: Date.now(),
      }),
    });
    expect(eventResp.status).toBe(201);
    const eventJson = await eventResp.json();
    expect(eventJson.event.serverSessionId).toBe(legacySession.id);
    expect(eventJson.event.platformSource).toBeNull();
  });

  it('POST /v1/events/batch links each event by normalized platformSource without requiring a session match', async () => {
    const cursorStart = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'batch-shared-content',
        contentSessionId: 'batch-shared-content',
        platformSource: 'Cursor',
      }),
    });
    const cursorSession = (await cursorStart.json()).session;
    const codexStart = await authedFetch('/v1/sessions/start', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        externalSessionId: 'batch-shared-content',
        contentSessionId: 'batch-shared-content',
        platformSource: 'Codex CLI',
      }),
    });
    const codexSession = (await codexStart.json()).session;

    const batchResp = await authedFetch('/v1/events/batch?generate=false', {
      method: 'POST',
      body: JSON.stringify([
        {
          projectId,
          contentSessionId: 'batch-shared-content',
          platformSource: 'cursor-cli',
          sourceType: 'api',
          eventType: 'tool_use',
          payload: { index: 1 },
          occurredAtEpoch: Date.now(),
        },
        {
          projectId,
          contentSessionId: 'batch-shared-content',
          platformSource: 'Codex',
          sourceType: 'api',
          eventType: 'tool_use',
          payload: { index: 2 },
          occurredAtEpoch: Date.now() + 1,
        },
        {
          projectId,
          contentSessionId: 'missing-batch-content-session',
          platformSource: 'cursor',
          sourceType: 'api',
          eventType: 'tool_use',
          payload: { index: 3 },
          occurredAtEpoch: Date.now() + 2,
        },
      ]),
    });
    expect(batchResp.status).toBe(201);
    const batchJson = await batchResp.json();
    expect(batchJson.events.map((item: { event: { serverSessionId: string | null } }) => item.event.serverSessionId)).toEqual([
      cursorSession.id,
      codexSession.id,
      null,
    ]);
    expect(batchJson.events.map((item: { event: { platformSource: string | null } }) => item.event.platformSource)).toEqual([
      'cursor',
      'codex',
      'cursor',
    ]);
  });

  it('POST /v1/search and /v1/context normalize platformSource filters', async () => {
    const cursorSession = await storage.sessions.create({
      projectId,
      teamId,
      externalSessionId: 'cursor-search-session',
      platformSource: 'cursor',
    });
    const codexSession = await storage.sessions.create({
      projectId,
      teamId,
      externalSessionId: 'codex-search-session',
      platformSource: 'codex',
    });
    await storage.observations.create({
      projectId,
      teamId,
      serverSessionId: cursorSession.id,
      content: 'platformscoped cursor observation',
    });
    await storage.observations.create({
      projectId,
      teamId,
      serverSessionId: codexSession.id,
      content: 'platformscoped codex observation',
    });

    const search = await authedFetch('/v1/search', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        query: 'platformscoped',
        platformSource: 'Cursor CLI',
      }),
    });
    expect(search.status).toBe(200);
    const searchJson = await search.json();
    expect(searchJson.observations.map((item: { content: string }) => item.content)).toEqual([
      'platformscoped cursor observation',
    ]);

    const context = await authedFetch('/v1/context', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        query: 'platformscoped',
        platformSource: 'Cursor',
      }),
    });
    expect(context.status).toBe(200);
    const contextJson = await context.json();
    expect(contextJson.context).toContain('platformscoped cursor observation');
    expect(contextJson.context).not.toContain('platformscoped codex observation');
  });
});
