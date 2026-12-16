import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import {
  HookSpool,
  remoteHookSpoolReceipt,
  resolveRemoteLiveObserverOutboxDirectory,
  type HookSpoolEntry,
} from '../../src/shared/hook-spool.js';
import * as worker from '../../src/shared/worker-utils.js';
import * as settings from '../../src/shared/hook-settings.js';
import { logger } from '../../src/utils/logger.js';
import { spoolHookEvent, uploadRemoteHookSpool } from '../../src/cli/spool-hook-event.js';
import { settleLiveObserverEvents } from '../../src/cli/live-observer-event.js';

const root = join(import.meta.dir, '..', '..');
const moduleUrl = (path: string) => pathToFileURL(join(root, path)).href;

const remoteSettings = {
  CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: 'http',
  CLAUDE_MEM_WORKER_URL: '',
  CLAUDE_MEM_WORKER_INGEST_TOKEN: 'test-ingest-token',
};

let dir: string;
let previousDataDir: string | undefined;

beforeEach(() => {
  previousDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  dir = mkdtempSync(join(tmpdir(), 'remote-live-retry-'));
  process.env.CLAUDE_MEM_DATA_DIR = dir;
  spyOn(worker, 'getWorkerHost').mockReturnValue('127.0.0.1');
  spyOn(settings, 'loadFromFileOnce').mockReturnValue(remoteSettings as any);
});

afterEach(() => {
  mock.restore();
  if (previousDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
  else process.env.CLAUDE_MEM_DATA_DIR = previousDataDir;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

describe('remote live observer retry outbox', () => {
  it('queues a live observation whose remote handoff could not connect', async () => {
    const post = spyOn(worker, 'workerHttpRequest').mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:37777'));
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    spoolHookEvent('observation', {
      contentSessionId: 's', platformSource: 'claude', toolName: 'Read', toolInput: { file_path: 'a' }, toolUseId: 't1',
    });
    await settleLiveObserverEvents();
    expect(post).toHaveBeenCalledTimes(1);
    // The worker-side legacy cleanup must never see this event in its own spool.
    expect(new HookSpool().hasEntries()).toBe(false);
    const entries = await new HookSpool(resolveRemoteLiveObserverOutboxDirectory()).entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: 'observation',
      payload: { contentSessionId: 's', platformSource: 'claude', toolName: 'Read', toolUseId: 't1' },
    });
    expect(warn).toHaveBeenCalledWith('HOOK', 'Live observer handoff unavailable; queued event for remote retry', { kind: 'observation' });
  });

  it('does not queue a live event the remote worker answered and refused', async () => {
    spyOn(worker, 'workerHttpRequest').mockResolvedValue(new Response('{}', { status: 500 }));
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    spoolHookEvent('summarize', { contentSessionId: 's', platformSource: 'claude', lastAssistantMessage: 'done' });
    await settleLiveObserverEvents();
    expect(new HookSpool(resolveRemoteLiveObserverOutboxDirectory()).hasEntries()).toBe(false);
    expect(warn).toHaveBeenCalledWith('HOOK', 'Live observer handoff unavailable; skipped event', { kind: 'summarize' });
  });

  it('does not queue for a local worker, keeping its single-attempt contract', async () => {
    spyOn(settings, 'loadFromFileOnce').mockReturnValue({
      CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: '', CLAUDE_MEM_WORKER_URL: '', CLAUDE_MEM_WORKER_INGEST_TOKEN: 'test-ingest-token',
    } as any);
    spyOn(worker, 'workerHttpRequest').mockRejectedValue(new Error('ECONNREFUSED'));
    spyOn(logger, 'warn').mockImplementation(() => {});
    spoolHookEvent('observation', { contentSessionId: 's', platformSource: 'claude', toolName: 'Read', toolUseId: 't2' });
    await settleLiveObserverEvents();
    expect(new HookSpool(resolveRemoteLiveObserverOutboxDirectory()).hasEntries()).toBe(false);
  });

  it('uploads a queued live event and removes it once the worker acknowledges its receipt', async () => {
    const outbox = new HookSpool(resolveRemoteLiveObserverOutboxDirectory());
    outbox.enqueueEntry({
      kind: 'observation',
      payload: { contentSessionId: 's', platformSource: 'claude', toolName: 'Read', toolUseId: 't1' },
      enqueuedAtEpochMs: Date.now(),
    });
    const post = spyOn(worker, 'workerHttpRequest').mockImplementation(async (_path, options) => {
      const sent = JSON.parse(String(options?.body)).entry;
      return new Response(JSON.stringify({
        protocolVersion: 1, status: 'accepted', receipt: remoteHookSpoolReceipt(sent),
      }), { status: 202 });
    });
    await uploadRemoteHookSpool();
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(post.mock.calls[0][1]?.body)).entry).toMatchObject({
      kind: 'observation', payload: { contentSessionId: 's', toolName: 'Read', toolUseId: 't1' },
    });
    expect(await outbox.entries()).toEqual([]);
  });

  it('defers a fresh live event behind older queued events so a summary cannot overtake its observations', async () => {
    const outbox = new HookSpool(resolveRemoteLiveObserverOutboxDirectory());
    outbox.enqueueEntry({
      kind: 'observation',
      payload: { contentSessionId: 's', platformSource: 'claude', toolName: 'Read', toolUseId: 'older-obs' },
      enqueuedAtEpochMs: Date.now() - 1000,
    });
    // The new summary has a reachable worker, but must still be deferred so
    // the older observation is uploaded first by the single replay pass.
    const post = spyOn(worker, 'workerHttpRequest').mockResolvedValue(new Response('{}', { status: 200 }));
    const sum = spyOn(logger, 'warn').mockImplementation(() => {});
    void sum;
    const { deferLiveToOutbox } = await import('../../src/cli/remote-live-observer-outbox.js');
    const deferred = deferLiveToOutbox({
      kind: 'summarize',
      payload: { contentSessionId: 's', platformSource: 'claude', lastAssistantMessage: 'done' },
      enqueuedAtEpochMs: Date.now(),
    });
    expect(deferred).toBe(true);
    expect(post).not.toHaveBeenCalled();
    const entries = await outbox.entries();
    expect(entries).toHaveLength(2);
    expect(entries.map(entry => entry.kind)).toEqual(['observation', 'summarize']);
  });

  it('keeps two same-content summaries from different turns as separate entries with their own timestamps', async () => {
    const outbox = new HookSpool(resolveRemoteLiveObserverOutboxDirectory());
    const payload = { contentSessionId: 's', platformSource: 'claude', lastAssistantMessage: 'same text in two turns' };
    const older = Date.now() - 6 * 60_000;
    const newer = Date.now();
    outbox.enqueueEntry({ kind: 'summarize', payload, enqueuedAtEpochMs: older });
    outbox.enqueueEntry({ kind: 'summarize', payload, enqueuedAtEpochMs: newer });
    const entries = await outbox.entries();
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map(entry => entry.enqueuedAtEpochMs))).toEqual(new Set([older, newer]));
    // Both receipts must be distinct, so each upload has its own ack.
    expect(new Set(entries.map(remoteHookSpoolReceipt)).size).toBe(2);
  });

  it('prunes expired live entries even when a metadata upload fails', async () => {
    // A durable metadata entry the worker refuses, so `failed` is set during
    // the first drain and the old code skipped the live outbox entirely.
    new HookSpool().enqueue('work_state_telemetry', {
      contentSessionId: 's', platformSource: 'claude', eventId: 'e1', kind: 'instruction', state: 'returned',
    });
    const outbox = new HookSpool(resolveRemoteLiveObserverOutboxDirectory());
    outbox.enqueueEntry({
      kind: 'observation',
      payload: { contentSessionId: 's', platformSource: 'claude', toolName: 'Read', toolUseId: 'stale-1' },
      enqueuedAtEpochMs: Date.now() - 6 * 60_000,
    });
    const post = spyOn(worker, 'workerHttpRequest').mockImplementation(async (_path, options) => {
      const sent = JSON.parse(String(options?.body)).entry;
      if (sent.kind === 'work_state_telemetry') return new Response('{}', { status: 500 });
      throw new Error('an expired live handoff must not be uploaded');
    });
    spyOn(logger, 'warn').mockImplementation(() => {});
    spyOn(logger, 'debug').mockImplementation(() => {});
    await uploadRemoteHookSpool();
    // The stale live payload is retired despite the metadata failure.
    expect(await outbox.entries()).toEqual([]);
    // The refused metadata entry stays for a later retry.
    expect(new HookSpool().hasEntries()).toBe(true);
  });

  it('drops an expired queued live event locally instead of uploading a stale handoff', async () => {
    const outbox = new HookSpool(resolveRemoteLiveObserverOutboxDirectory());
    outbox.enqueueEntry({
      kind: 'summarize',
      payload: { contentSessionId: 's', platformSource: 'claude', lastAssistantMessage: 'done' },
      enqueuedAtEpochMs: Date.now() - 6 * 60_000,
    });
    const post = spyOn(worker, 'workerHttpRequest').mockImplementation(async () => {
      throw new Error('an expired handoff must not be uploaded');
    });
    spyOn(logger, 'debug').mockImplementation(() => {});
    await uploadRemoteHookSpool();
    expect(post).not.toHaveBeenCalled();
    expect(await outbox.entries()).toEqual([]);
  });
});

describe('remote live observer retry end to end', () => {
  let server: Server | undefined;
  let received: HookSpoolEntry[] = [];

  afterEach(async () => {
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server!.close(() => resolve()));
    }
    server = undefined;
  });

  async function listen(): Promise<number> {
    const app = express();
    app.use(express.json({ limit: '6mb' }));
    app.post('/api/spool/ingest', (req, res) => {
      received.push(req.body.entry);
      res.status(202).json({
        protocolVersion: 1, status: 'accepted', receipt: remoteHookSpoolReceipt(req.body.entry),
      });
    });
    server = await new Promise<Server>(resolve => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const bound = server.address();
    if (!bound || typeof bound === 'string') throw new Error('no bound port');
    return bound.port;
  }

  async function runClient(workerUrl: string, body: string): Promise<void> {
    const source = `
      const { spyOn } = await import('bun:test');
      const childProcess = await import('child_process');
      const { EventEmitter } = await import('events');
      spyOn(childProcess, 'spawn').mockImplementation(() => {
        const child = new EventEmitter();
        child.unref = () => child;
        return child;
      });
      const spool = await import(${JSON.stringify(moduleUrl('src/cli/spool-hook-event.ts'))});
      ${body}
    `;
    const proc = Bun.spawn([process.execPath, '-e', source], {
      cwd: root,
      env: {
        ...process.env,
        CLAUDE_MEM_DATA_DIR: join(dir, 'client'),
        CLAUDE_MEM_WORKER_URL: workerUrl,
        CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
        CLAUDE_MEM_WORKER_PORT: '1',
        CLAUDE_PLUGIN_ROOT: join(root, 'plugin'),
        CLAUDE_MEM_WORKER_AUTOSTART: 'false',
        CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: 'auto',
        CLAUDE_MEM_WORKER_INGEST_TOKEN: 'test-ingest-token',
        CLAUDE_MEM_RUNTIME: 'worker',
        CLAUDE_MEM_TELEMETRY: '0',
      },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [stderr, exit] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    if (exit !== 0) throw new Error(`client exited ${exit}: ${stderr}`);
  }

  it('replays observations and summaries after the remote worker becomes reachable again', async () => {
    const port = await listen();
    const outboxDirectory = join(dir, 'client', 'state', 'hook-spool', 'remote-live');
    await runClient('http://127.0.0.1:1', `
      spool.spoolHookEvent('observation', { contentSessionId: 'remote-live-session', platformSource: 'claude',
        cwd: ${JSON.stringify(root)}, toolName: 'Read', toolInput: { file_path: 'a' }, toolResponse: 'contents', toolUseId: 'live-tool-1' });
      spool.spoolHookEvent('summarize', { contentSessionId: 'remote-live-session', platformSource: 'claude',
        cwd: ${JSON.stringify(root)}, lastAssistantMessage: 'done' });
      await spool.settleHookSpoolNudges();
      await spool.uploadRemoteHookSpool();
    `);
    expect(received).toHaveLength(0);
    const queued = await new HookSpool(outboxDirectory).entries();
    expect(queued.map(entry => entry.kind)).toEqual(['observation', 'summarize']);
    expect(new HookSpool(join(dir, 'client', 'state', 'hook-spool')).hasEntries()).toBe(false);

    await runClient(`http://127.0.0.1:${port}`, `await spool.uploadRemoteHookSpool();`);
    expect(received.map(entry => entry.kind)).toEqual(['observation', 'summarize']);
    expect(received[0].payload).toMatchObject({
      contentSessionId: 'remote-live-session', platformSource: 'claude', toolName: 'Read', toolUseId: 'live-tool-1',
    });
    expect(received[1].payload).toMatchObject({ contentSessionId: 'remote-live-session', lastAssistantMessage: 'done' });
    expect(await new HookSpool(outboxDirectory).entries()).toEqual([]);
  });
});
