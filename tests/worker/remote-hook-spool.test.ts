import { afterEach, beforeEach, describe, expect, it, spyOn, mock } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs';
import * as filesystem from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { HookSpoolRoutes } from '../../src/services/worker/http/routes/HookSpoolRoutes.js';
import { createMiddleware } from '../../src/services/worker/http/middleware.js';
import { setIngestContext, requireIngestContext } from '../../src/services/worker/http/shared.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../src/shared/observer-work-policy.js';
import { readSharedRecords } from '../../src/services/work-view/shared-record-store.mjs';
import { isSharedProjectionValue } from '../../src/services/work-view/shared-projection.mjs';
import { renderReviewStack } from '../../src/services/work-view/review-stack.js';
import { eraseDeliverableReviews } from '../../src/services/work-view/automatic-deliverable-reviews.js';
import { drainHookSpool, hookSpoolConsumedMarkers } from '../../src/services/worker/hook-spool-drain.js';
import { DELIVERABLE_ERRORS_PER_EVENT, HookSpool, HOOK_SPOOL_RETRY_WINDOW_MS, remoteHookSpoolReceipt, remoteHookSpoolReceivedKey, type HookSpoolEntry } from '../../src/shared/hook-spool.js';
import { remoteSpoolEnvelopeSchema, usesRemoteHookSpool, remoteHookSpoolToken } from '../../src/shared/hook-spool-remote.js';

let directory: string;
let store: SessionStore;
let spool: HookSpool;
let server: Server;
let address: string;
let token: string;
let drains: number;
let queueObservation: ReturnType<typeof mock>;
let startGenerator: ReturnType<typeof mock>;
const metadataEntry: HookSpoolEntry = { kind: 'advisor_calls', enqueuedAtEpochMs: 1700000000000,
  payload: { contentSessionId: 'metadata-session', platformSource: 'claude',
    calls: [{ toolUseId: 'advisor-1', advice: 'recorded advice', occurredAtEpoch: 1 }] } };

const entry: HookSpoolEntry = {
  kind: 'observation', enqueuedAtEpochMs: 1700000000000,
  payload: { contentSessionId: 'remote-session', platformSource: 'codex',
    toolName: 'exec_command', toolInput: { cmd: 'read fixture' }, toolResponse: 'routing fixture',
    toolUseId: 'host-tool-1', cwd: '/repo' },
};

function send(value: unknown = entry, authorization: string = 'Bearer test-ingest-token') {
  return fetch(address, { method: 'POST', headers: {
    'Content-Type': 'application/json', Authorization: authorization,
  }, body: JSON.stringify({ protocolVersion: 1, entry: value }) });
}

describe('remote hook spool receipts', () => {
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'claude-mem-remote-spool-'));
    store = new SessionStore(join(directory, 'worker.db'));
    spool = new HookSpool(join(directory, 'server-spool'));
    token = 'test-ingest-token';
    drains = 0;
    queueObservation = mock(() => {});
    startGenerator = mock(async () => {});
    setIngestContext({ sessionManager: { queueObservation, queueSummarize: mock(() => {}) } as any,
      dbManager: { getSessionStore: () => store } as any,
      eventBroadcaster: { broadcastObservationQueued() {}, broadcastSummarizeQueued() {} } as any,
      ensureGeneratorRunning: startGenerator });
    const app = express();
    app.use(...createMiddleware());
    new HookSpoolRoutes(spool, () => hookSpoolConsumedMarkers(store), () => { drains++; }, () => token).setupRoutes(app);
    server = await new Promise<Server>(resolve => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const bound = server.address();
    if (!bound || typeof bound === 'string') throw new Error('server did not bind');
    address = `http://127.0.0.1:${bound.port}/api/spool/ingest`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    Bun.gc(true);
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  it('accepts a fresh live event once without persisting its payload, even after redelivery', async () => {
    const fresh = { ...entry, enqueuedAtEpochMs: Date.now() };
    const responses = await Promise.all([send(fresh), send(fresh), send(fresh)]);
    expect(responses.map(r => r.status)).toEqual([202, 202, 202]);
    expect(queueObservation).toHaveBeenCalledTimes(1);
    expect(startGenerator).toHaveBeenCalledTimes(1);
    expect(await spool.entries()).toEqual([]);
    store.close();
    store = new SessionStore(join(directory, 'worker.db'));
    expect((await send(fresh)).status).toBe(202);
    expect(queueObservation).toHaveBeenCalledTimes(1);
    expect(drains).toBe(0);
  });

  it('admits pathless remote file cards once through authenticated HTTP and erases them with their session', async () => {
    const session = 'remote-design';
    store.setLocalSyncDeviceId('worker');
    const sid = store.createSDKSession(session, 'design', 'Make the logo.');
    const at = Date.now() - 5000;
    store.saveUserPrompt(session, 1, 'Make the logo.', sid, undefined, undefined, at);
    const file = { name: 'Logo.webp', version:'f'.repeat(64), occurredAtEpoch:at + 1 };
    const payload = { contentSessionId:session, platformSource:'claude', files:[file,file] };
    const event = {kind:'remote_deliverables', enqueuedAtEpochMs:Date.now(), payload};
    expect((await send(event, 'Bearer wrong-token')).status).toBe(401);
    for (const bad of [ { ...file, sourcePath:'/tmp/secret' }, { ...file, name:'../secret' }, { ...file, bytes:'AA==' } ]) {
      expect((await send({...event,payload:{...payload,files:[bad]}})).status).toBe(400);
    }
    expect((await send(event)).status).toBe(202);
    expect((await send({...event,enqueuedAtEpochMs:event.enqueuedAtEpochMs + 1})).status).toBe(202);
    await drainHookSpool(spool);
    const deck = () => renderReviewStack(readSharedRecords(store.db,{deviceId:'worker',validateValue:isSharedProjectionValue}).records.values());
    expect(deck().cards.map(card => card.excerpt)).toEqual(['Logo.webp']);
    expect(deck().cards[0].localSource).toBeUndefined();
    expect(deck().cards[0].preview).toBeUndefined();
    expect(queueObservation).not.toHaveBeenCalled();
    expect(startGenerator).not.toHaveBeenCalled();
    store.saveUserPrompt(session, 2, '', sid, undefined, undefined, at + 100);
    const revised = { ...file, name:'New logo.webp', version:'b'.repeat(64), occurredAtEpoch:at + 101 };
    expect((await send({...event,payload:{...payload,files:[revised]}})).status).toBe(202);
    await drainHookSpool(spool);
    expect(deck().cards).toHaveLength(1);
    store.db.transaction(() => {
      eraseDeliverableReviews(store,'claude',session);
      store.markSessionDeleted('claude',session);
    }).immediate();
    expect((await send({...event,enqueuedAtEpochMs:Date.now()+5})).status).toBe(202);
    await drainHookSpool(spool);
    expect(deck().cards).toHaveLength(0);
    expect(store.db.query('SELECT * FROM remote_deliverable_reviews').all()).toEqual([]);
    // A genuinely new turn after deletion can produce the same version again without reviving its old receipt.
    const afterDeletion = store.getSessionDeletedAtEpochMs('claude',session)! + 1;
    store.saveUserPrompt(session, 3, 'Make the logo again.', sid, undefined, undefined, afterDeletion);
    expect((await send({...event,enqueuedAtEpochMs:afterDeletion+1,payload:{...payload,files:[{...file,occurredAtEpoch:afterDeletion+1}]}})).status).toBe(202);
    await drainHookSpool(spool);
    expect(deck().cards.map(c => c.excerpt)).toEqual(['Logo.webp']);

  });

  it('acknowledges a stale legacy sender without starting inference or storing a payload', async () => {
    expect((await send({ ...entry, enqueuedAtEpochMs: Date.now() - LIVE_OBSERVER_MAX_AGE_MS })).status).toBe(202);
    expect(queueObservation).not.toHaveBeenCalled();
    expect(startGenerator).not.toHaveBeenCalled();
    expect(await spool.entries()).toEqual([]);
  });

  it('deduplicates a summary delivery across concurrent retries and a database reopen', async () => {
    const sid = store.createSDKSession('remote-summary', 'fixture-project', 'request');
    store.saveUserPrompt('remote-summary', 1, 'request', sid);
    const summary: HookSpoolEntry = { kind: 'summarize', enqueuedAtEpochMs: Date.now(),
      payload: { contentSessionId: 'remote-summary', platformSource: 'claude', lastAssistantMessage: 'done' } };
    const queue = requireIngestContext().sessionManager.queueSummarize;
    expect((await Promise.all([send(summary), send(summary), send(summary)])).map(r => r.status)).toEqual([202, 202, 202]);
    expect(queue).toHaveBeenCalledTimes(1);
    expect(startGenerator).toHaveBeenCalledTimes(1);
    store.close();
    store = new SessionStore(join(directory, 'worker.db'));
    expect((await send(summary)).status).toBe(202);
    expect(queue).toHaveBeenCalledTimes(1);
    expect(startGenerator).toHaveBeenCalledTimes(1);
    expect(await spool.entries()).toEqual([]);
  });


  it('delivers both work-state telemetry variants with stable retry receipts', async () => {
    for (const payload of [
      { contentSessionId: 'telemetry-session', platformSource: 'codex', eventId: 'instruction-1', agentRole: 'main', kind: 'instruction', state: 'returned' },
      { contentSessionId: 'telemetry-session', platformSource: 'claude', eventId: 'mcp-1', agentId: 'agent-1', agentRole: 'subagent', kind: 'mcp', tool: 'read', outcome: 'ok' },
    ]) {
      const value = { kind: 'work_state_telemetry', payload, enqueuedAtEpochMs: 1700000000000 } as HookSpoolEntry;
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await send(value);
        expect(response.status).toBe(202);
        expect((await response.json()).receipt).toBe(remoteHookSpoolReceipt(value));
      }
      expect(await spool.entries()).toContainEqual(value);
    }
    expect(await spool.entries()).toHaveLength(2);
  });

  it('rejects malformed or content-bearing work-state telemetry before persistence', async () => {
    const payload = { contentSessionId: 's', platformSource: 'codex', eventId: 'event', kind: 'instruction', state: 'returned' };
    for (const invalid of [
      { eventId: '' }, { eventId: 'x'.repeat(2049) }, { agentId: 'x'.repeat(129) },
      { agentRole: 'invalid' }, { state: 'invalid' }, { state: undefined },
      { kind: 'mcp' }, { kind: 'mcp', state: undefined, tool: 'delete', outcome: 'ok' },
      { kind: 'mcp', state: undefined, tool: 'read', outcome: 'invalid' },
      { prompt: 'private content' },
    ]) {
      expect((await send({ kind: 'work_state_telemetry', payload: { ...payload, ...invalid }, enqueuedAtEpochMs: 1 })).status).toBe(400);
    }
    expect(await spool.entries()).toEqual([]);
    expect(drains).toBe(0);
  });

  it('bounds a deliverables event\'s error list at the shared constant the hook keeps to', async () => {
    const file = { sourcePath: '/w/.scratch/report.html', bucketPath: '/home/u/.claude-mem/deliverables/repo/report-abcdef12.html', title: 'report.html', kind: 'page', bytes: 12, sha256: 'a'.repeat(64), declared: false, occurredAtEpoch: 1 };
    const errorsOf = (count: number) => Array.from({ length: count }, (_, i) => ({ sourcePath: `/w/${i}.pdf`, error: 'over the limit' }));
    const event = (errors: unknown[]) => ({ kind: 'deliverables', enqueuedAtEpochMs: 1700000000000, payload: {
      contentSessionId: 'remote-session', platformSource: 'claude', cwd: '/w', project: 'repo', files: [file], errors,
    } });
    expect((await send(event(errorsOf(DELIVERABLE_ERRORS_PER_EVENT)))).status).toBe(202);
    expect((await send(event(errorsOf(DELIVERABLE_ERRORS_PER_EVENT + 1)))).status).toBe(400);
    expect(await spool.entries()).toHaveLength(1);
  });

  it('acknowledges the exact event only after it is in the server spool', async () => {
    const entry = metadataEntry;
    const response = await send(entry);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ protocolVersion: 1, status: 'accepted', receipt: remoteHookSpoolReceipt(entry) });
    expect(await spool.entries()).toEqual([entry]);
    expect(drains).toBe(1);
    const filename = readdirSync(spool.directory)[0];
    expect(JSON.parse(readFileSync(join(spool.directory, filename), 'utf8')).enqueuedAtEpochMs).toBe(entry.enqueuedAtEpochMs);
  });

  it('keeps a consumed remote receipt across restart and returns it after a lost ACK', async () => {
    const entry = metadataEntry;
    await send(entry);
    let ingested = 0;
    await spool.drain((_entry, mark) => { ingested++; mark(); return true; }, hookSpoolConsumedMarkers(store));
    expect(await spool.entries()).toEqual([]);
    expect(store.isHookSpoolEntryConsumed(remoteHookSpoolReceipt(entry))).toBe(true);
    store.close();
    store = new SessionStore(join(directory, 'worker.db'));
    const retried = await send(entry);
    expect(retried.status).toBe(202);
    expect((await retried.json()).receipt).toBe(remoteHookSpoolReceipt(entry));
    await spool.drain(() => { ingested++; return true; }, hookSpoolConsumedMarkers(store));
    expect(ingested).toBe(1);
    expect(await spool.entries()).toEqual([]);
  });

  it('deduplicates repeated pending deliveries before ingest', async () => {
    const entry = metadataEntry;
    await Promise.all([send(entry), send(entry), send(entry)]);
    expect(await spool.entries()).toEqual([entry]);
  });

  it('retains transport receipt protection even when the later ingest marker write fails', async () => {
    const entry = metadataEntry;
    await send(entry);
    const mark = store.markHookSpoolEntryConsumed.bind(store);
    const failure = spyOn(store, 'markHookSpoolEntryConsumed').mockImplementation((key, at) => {
      if (key.startsWith('remote_')) throw new Error('ingest marker write failed');
      mark(key, at);
    });
    let ingested = 0;
    try {
      await spool.drain((_entry, handedOff) => { ingested++; handedOff(); return true; }, hookSpoolConsumedMarkers(store));
      expect(store.isHookSpoolEntryConsumed(remoteHookSpoolReceivedKey(remoteHookSpoolReceipt(entry)))).toBe(true);
      expect((await send(entry)).status).toBe(202);
      await spool.drain(() => { ingested++; return true; }, hookSpoolConsumedMarkers(store));
      expect(ingested).toBe(1);
    } finally { failure.mockRestore(); }
  });

  it('does not acknowledge a failed transport receipt commit', async () => {
    const entry = metadataEntry;
    const failure = spyOn(store, 'markHookSpoolEntryConsumed').mockImplementation(() => { throw new Error('receipt commit failed'); });
    try {
      expect((await send(entry)).status).toBe(500);
      expect(await spool.entries()).toEqual([entry]);
      expect(drains).toBe(0);
    } finally { failure.mockRestore(); }
  });

  it('retains a remote receipt when a crash leaves the already-consumed spool file', async () => {
    const entry = metadataEntry;
    await send(entry);
    store.markHookSpoolEntryConsumed(remoteHookSpoolReceipt(entry), Date.now());
    let ingested = 0;
    expect((await spool.drain(() => { ingested++; return true; }, hookSpoolConsumedMarkers(store))).drained).toBe(1);
    expect(ingested).toBe(0);
    expect(store.isHookSpoolEntryConsumed(remoteHookSpoolReceipt(entry))).toBe(true);
  });

  it('prunes remote receipts using the existing retry window', async () => {
    store.markHookSpoolEntryConsumed(remoteHookSpoolReceipt(entry), Date.now() - HOOK_SPOOL_RETRY_WINDOW_MS - 1);
    await spool.drain(() => true, hookSpoolConsumedMarkers(store));
    expect(store.isHookSpoolEntryConsumed(remoteHookSpoolReceipt(entry))).toBe(false);
  });

  it('rejects unauthenticated requests without writing or draining', async () => {
    expect((await send(entry, '')).status).toBe(401);
    expect((await send(entry, 'Bearer another-token')).status).toBe(401);
    expect(await spool.entries()).toEqual([]);
    expect(drains).toBe(0);
  });

  it('is disabled until the worker has an ingest token', async () => {
    token = '';
    expect((await send()).status).toBe(503);
    expect(await spool.entries()).toEqual([]);
  });

  it('does not acknowledge a failed durable write', async () => {
    const entry = metadataEntry;
    const failure = spyOn(spool, 'enqueueRemote').mockImplementation(() => { throw new Error('disk full'); });
    try {
      expect((await send(entry)).status).toBe(500);
      expect(await spool.entries()).toEqual([]);
      expect(drains).toBe(0);
    } finally { failure.mockRestore(); }
  });

  it('validates every spool kind and rejects malformed payloads', async () => {
    for (const invalid of [
      { ...entry, kind: 'unknown' },
      { ...entry, payload: { ...entry.payload, platformSource: 12 } },
      { ...entry, payload: { ...entry.payload, contentSessionId: '' } },
      { ...entry, payload: { ...entry.payload, toolName: null } },
      { ...entry, enqueuedAtEpochMs: -1 },
      { kind: 'summarize', payload: { contentSessionId: 's', platformSource: 'claude' }, enqueuedAtEpochMs: 1 },
      { kind: 'advisor_calls', payload: { contentSessionId: 's', platformSource: 'claude', calls: [] }, enqueuedAtEpochMs: 1 },
    ]) expect((await send(invalid)).status).toBe(400);
    expect(await spool.entries()).toEqual([]);
    expect(drains).toBe(0);
  });

  it('accepts summaries, ends, file edits and advisor calls without caller-selected paths', async () => {
    const common = { contentSessionId: 'other-session', platformSource: 'claude' };
    const entries = [
      { kind: 'file_edit', payload: { ...entry.payload }, enqueuedAtEpochMs: 10 },
      { kind: 'summarize', payload: { ...common, lastAssistantMessage: 'done' }, enqueuedAtEpochMs: 11 },
      { kind: 'session_end', payload: common, enqueuedAtEpochMs: 12 },
      { kind: 'advisor_calls', payload: { ...common, calls: [{ toolUseId: 'advisor-1', advice: 'keep the queue', occurredAtEpoch: 13 }] }, enqueuedAtEpochMs: 13 },
    ];
    for (const value of entries) expect((await send(value)).status).toBe(202);
    expect(await spool.entries()).toHaveLength(2);
    expect(remoteSpoolEnvelopeSchema.safeParse({ protocolVersion: 1, entry, filename: '../outside.json' }).success).toBe(false);
  });
});

describe('client hook spool receipts', () => {
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'claude-mem-client-spool-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  it('does not remove a concurrently replaced client event after an older receipt', async () => {
    const client = new HookSpool(join(directory, 'client-spool'));
    const original = client.enqueue('observation', entry.payload);
    const result = await client.drain(() => {
      client.enqueue('observation', { ...entry.payload, toolResponse: 'new result' });
      return true;
    }, undefined, { verifyUnchanged: true });
    expect(result.retained).toBe(1);
    expect((await client.entries())[0].payload).toMatchObject({ toolResponse: 'new result' });
    expect(readFileSync(original, 'utf8')).toContain('new result');
  });

  it('keeps both unacknowledged replacements when the original path is recreated during restore', async () => {
    const client = new HookSpool(join(directory, 'client-spool'));
    client.enqueue('observation', entry.payload);
    const link = filesystem.link;
    const race = spyOn(filesystem, 'link').mockImplementation(async (source, destination) => {
      client.enqueue('observation', { ...entry.payload, toolResponse: 'replacement C' });
      await link(source, destination);
    });
    try {
      await client.drain(() => {
        client.enqueue('observation', { ...entry.payload, toolResponse: 'replacement B' });
        return true;
      }, undefined, { verifyUnchanged: true });
      expect((await client.entries()).map(e => (e.payload as { toolResponse: unknown }).toolResponse).sort())
        .toEqual(['replacement B', 'replacement C']);
    } finally { race.mockRestore(); }
  });

  it('removes an unchanged acknowledged client file', async () => {
    const client = new HookSpool(join(directory, 'client-spool'));
    client.enqueue('observation', entry.payload);
    expect((await client.drain(() => true, undefined, { verifyUnchanged: true })).drained).toBe(1);
    expect(await client.entries()).toEqual([]);
  });

  it('stops at the transport budget without dropping remaining entries', async () => {
    const client = new HookSpool(join(directory, 'client-spool'));
    client.enqueue('observation', entry.payload);
    client.enqueue('session_end', { contentSessionId: 'another', platformSource: 'codex' });
    expect(await client.drain(() => { throw new Error('must not be attempted'); }, undefined,
      { shouldContinue: () => false, verifyUnchanged: true })).toMatchObject({ retained: 2, drained: 0 });
  });
  it('selects the oldest bounded batch while retaining all omitted entries', async () => {
    const client = new HookSpool(join(directory, 'client-spool'));
    for (const time of [30, 10, 20]) client.enqueue('session_end', { contentSessionId: `session-${time}`, platformSource: 'codex' }, time);
    const seen: number[] = [];
    const result = await client.drain(e => { seen.push(e.enqueuedAtEpochMs); return true; }, undefined,
      { maxEntries: 2, verifyUnchanged: true });
    expect(seen).toEqual([10, 20]);
    expect(result).toMatchObject({ drained: 2, retained: 1 });
    expect((await client.entries()).map(e => e.enqueuedAtEpochMs)).toEqual([30]);
    expect(client.hasEntries()).toBe(true);
    await client.drain(() => true);
    expect(client.hasEntries()).toBe(false);
  });
});

describe('worker spool transport selection', () => {
  it('keeps loopback and bind-all workers on filesystem delivery', () => {
    expect(usesRemoteHookSpool(undefined)).toBe(false);
    expect(usesRemoteHookSpool('')).toBe(false);
    expect(usesRemoteHookSpool(undefined, 'http')).toBe(true);
    for (const host of ['localhost', '127.0.0.1', '127.0.0.2', '127.1', '0:0:0:0:0:0:0:1', '::1', '[::1]', '::ffff:127.0.0.1', '::ffff:7f00:1', '0.0.0.0', '::']) {
      expect(usesRemoteHookSpool(host)).toBe(false);
    }
  });
  it('uploads to remote workers and supports explicit loopback port forwarding', () => {
    expect(usesRemoteHookSpool('worker.internal')).toBe(true);
    expect(usesRemoteHookSpool('192.0.2.10')).toBe(true);
    expect(usesRemoteHookSpool('127.0.0.1', 'http')).toBe(true);
    expect(usesRemoteHookSpool('worker.internal', 'filesystem')).toBe(false);
    expect(usesRemoteHookSpool('127.0.0.1', ' HTTP ')).toBe(true);
  });
  it('keeps a loopback worker URL without an ingest token on filesystem delivery in auto mode (#7432)', () => {
    for (const url of ['http://127.0.0.1:37777', 'http://localhost:37700', 'http://[::1]:37700', ' http://127.0.0.1:37700/ ']) {
      expect(usesRemoteHookSpool('127.0.0.1', 'auto', url)).toBe(false);
      expect(usesRemoteHookSpool('127.0.0.1', 'auto', url, '   ')).toBe(false);
    }
    expect(usesRemoteHookSpool('127.0.0.1', 'http', 'http://127.0.0.1:37777')).toBe(true);
  });
  it('uses HTTP spool transport for a loopback forward that has an ingest token, and for any remote URL', () => {
    expect(usesRemoteHookSpool('127.0.0.1', 'auto', 'http://127.0.0.1:37777', 'token')).toBe(true);
    expect(usesRemoteHookSpool('127.0.0.1', 'auto', 'https://worker.example.test')).toBe(true);
    expect(usesRemoteHookSpool('127.0.0.1', 'auto', 'not a url')).toBe(true);
    expect(usesRemoteHookSpool('127.0.0.1', 'filesystem', 'http://127.0.0.1:37777', 'token')).toBe(false);
  });
  it('refuses token values that cannot safely be placed in an HTTP header', () => {
    expect(remoteHookSpoolToken(' token ')).toBe('token');
    for (const value of ['token\nheader', 'token\rheader', 'token\0', 'x'.repeat(1025), null, 42]) {
      expect(remoteHookSpoolToken(value)).toBe('');
    }
  });
});
