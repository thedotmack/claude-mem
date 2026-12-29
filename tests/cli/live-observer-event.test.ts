import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as worker from '../../src/shared/worker-utils.js';
import * as settings from '../../src/shared/hook-settings.js';
import { logger } from '../../src/utils/logger.js';
import { HookSpool } from '../../src/shared/hook-spool.js';
import { readObserverLoss } from '../../src/shared/observer-loss.js';
import { spoolHookEvent, settleHookSpoolNudges } from '../../src/cli/spool-hook-event.js';
import { parseHandoffTimeoutMs } from '../../src/cli/live-observer-event.js';
import { defaultLiveObserverHandoffTimeoutMs, LIVE_OBSERVER_HANDOFF_TIMEOUT_MS } from '../../src/shared/live-observer-handoff.js';

let dir: string;
let previous: string | undefined;
beforeEach(() => {
  previous = process.env.CLAUDE_MEM_DATA_DIR;
  dir = mkdtempSync(join(tmpdir(), 'live-observer-'));
  process.env.CLAUDE_MEM_DATA_DIR = dir;
  spyOn(worker, 'getWorkerHost').mockReturnValue('127.0.0.1');
  spyOn(settings, 'loadFromFileOnce').mockReturnValue({ CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: '', CLAUDE_MEM_WORKER_URL: '' } as any);
});
afterEach(() => {
  mock.restore();
  if (previous === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
  else process.env.CLAUDE_MEM_DATA_DIR = previous;
  rmSync(dir, { recursive: true, force: true });
});

describe('live observation handoff', () => {
  it('delivers observation, edit and summary without writing an inference spool', async () => {
    const post = spyOn(worker, 'workerHttpRequest').mockImplementation(async () => new Response('{}'));
    const payload = { contentSessionId: 's', platformSource: 'claude', toolName: 'Read', toolUseId: 't' };
    spoolHookEvent('observation', payload);
    spoolHookEvent('file_edit', { ...payload, toolUseId: 'e' });
    spoolHookEvent('summarize', { contentSessionId: 's', platformSource: 'claude', lastAssistantMessage: 'done' });
    await settleHookSpoolNudges();
    expect(post.mock.calls.map(call => call[0])).toEqual(['/api/sessions/observations', '/api/sessions/observations', '/api/sessions/summarize']);
    expect(new HookSpool().hasEntries()).toBe(false);
    expect(readObserverLoss(join(dir, 'observer-loss.json'))).toBeNull();
  });

  it.each([
    ['without an ingest token, to this machine\'s worker', '', '/api/sessions/observations'],
    ['with an ingest token, through the forward', 'token', '/api/spool/ingest'],
  ])('a loopback CLAUDE_MEM_WORKER_URL hands an observation over %s (#7432)', async (_name, ingestToken, path) => {
    spyOn(settings, 'loadFromFileOnce').mockReturnValue({ CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: 'auto',
      CLAUDE_MEM_WORKER_URL: 'http://127.0.0.1:37700', CLAUDE_MEM_WORKER_INGEST_TOKEN: ingestToken } as any);
    const post = spyOn(worker, 'workerHttpRequest').mockImplementation(async () => new Response('{}'));
    spoolHookEvent('observation', { contentSessionId: 's', platformSource: 'claude', toolName: 'Read' });
    await settleHookSpoolNudges();
    expect(post.mock.calls.map(call => call[0])).toEqual([path]);
    expect(new HookSpool().hasEntries()).toBe(false);
  });

  it('skips a failed handoff and never replays it when the worker returns', async () => {
    const post = spyOn(worker, 'workerHttpRequest').mockRejectedValue(new Error('ECONNREFUSED'));
    spoolHookEvent('observation', { contentSessionId: 's', platformSource: 'claude', toolName: 'Read' });
    await settleHookSpoolNudges();
    post.mockImplementation(async () => new Response('{}'));
    await settleHookSpoolNudges();
    expect(post).toHaveBeenCalledTimes(1);
    expect(new HookSpool().hasEntries()).toBe(false);
  });

  it('counts a skipped handoff in the observer-loss ledger without replaying it', async () => {
    const post = spyOn(worker, 'workerHttpRequest').mockRejectedValue(new Error('ECONNREFUSED'));
    spoolHookEvent('observation', { contentSessionId: 's', platformSource: 'claude', toolName: 'Read' });
    await settleHookSpoolNudges();

    const loss = readObserverLoss(join(dir, 'observer-loss.json'))!;
    expect(loss.skippedHandoffObserverInputsTotal).toBe(1);
    expect(loss.expiredObserverInputsTotal).toBe(0);
    expect(loss.lastInputLossKind).toBe('handoff_skipped');
    expect(loss.lastInputLossAt).toEqual(expect.any(Number));
    expect(post).toHaveBeenCalledTimes(1);
    expect(new HookSpool().hasEntries()).toBe(false);
  });

  it('does not hold the hook on a busy loss ledger after the handoff fails', async () => {
    spyOn(worker, 'workerHttpRequest').mockRejectedValue(new Error('ECONNREFUSED'));
    writeFileSync(join(dir, 'observer-loss.json.lock'), '99999');

    const startedAt = Date.now();
    spoolHookEvent('observation', { contentSessionId: 's', platformSource: 'claude', toolName: 'Read' }, Date.now() + 100);
    await settleHookSpoolNudges();

    // The shared lock's default wait is 2 s; the hook stays inside its deadline.
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(readObserverLoss(join(dir, 'observer-loss.json'))).toBeNull();
  });

  it('counts a handoff the worker refused with HTTP 500 as skipped', async () => {
    const post = spyOn(worker, 'workerHttpRequest').mockImplementation(async () => new Response('', { status: 500 }));
    spoolHookEvent('summarize', { contentSessionId: 's', platformSource: 'claude', lastAssistantMessage: 'done' });
    await settleHookSpoolNudges();

    expect(readObserverLoss(join(dir, 'observer-loss.json'))!.skippedHandoffObserverInputsTotal).toBe(1);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('counts a remote handoff skipped because no ingest token is configured', async () => {
    const post = spyOn(worker, 'workerHttpRequest').mockImplementation(async () => new Response('{}'));
    spyOn(settings, 'loadFromFileOnce').mockReturnValue({
      CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: 'http',
      CLAUDE_MEM_WORKER_URL: '',
      CLAUDE_MEM_WORKER_INGEST_TOKEN: '',
    } as any);
    spoolHookEvent('observation', { contentSessionId: 's', platformSource: 'claude', toolName: 'Read' });
    await settleHookSpoolNudges();

    expect(post).not.toHaveBeenCalled();
    expect(readObserverLoss(join(dir, 'observer-loss.json'))!.skippedHandoffObserverInputsTotal).toBe(1);
  });

  it('sends each tool field and summary text once, in the shape the worker route reads', async () => {
    const post = spyOn(worker, 'workerHttpRequest').mockImplementation(async () => new Response('{}'));
    const toolResponse = 'x'.repeat(3 * 1024 * 1024);
    spoolHookEvent('observation', { contentSessionId: 's', platformSource: 'claude', toolName: 'Read',
      toolInput: { path: 'a' }, toolResponse, toolUseId: 't' });
    spoolHookEvent('summarize', { contentSessionId: 's', platformSource: 'claude', lastAssistantMessage: 'done' });
    await settleHookSpoolNudges();
    const [observation, summary] = post.mock.calls.map(call => JSON.parse(String(call[1]?.body)));
    expect(observation).toMatchObject({ tool_name: 'Read', tool_input: { path: 'a' }, toolUseId: 't' });
    expect(observation.tool_response.length).toBe(toolResponse.length);
    expect(Object.keys(observation)).not.toContain('toolName');
    expect(Object.keys(observation)).not.toContain('toolInput');
    expect(Object.keys(observation)).not.toContain('toolResponse');
    // A 3 MiB result stays under the worker's 5mb cap instead of doubling past it.
    expect(Buffer.byteLength(String(post.mock.calls[0][1]?.body))).toBeLessThan(5 * 1024 * 1024);
    expect(summary).toMatchObject({ last_assistant_message: 'done' });
    expect(Object.keys(summary)).not.toContain('lastAssistantMessage');
  });

  it('logs skipped handoffs at WARN level', async () => {
    spyOn(worker, 'workerHttpRequest').mockRejectedValue(new Error('ECONNREFUSED'));
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    spoolHookEvent('observation', { contentSessionId: 's', platformSource: 'claude', toolName: 'Read' });
    await settleHookSpoolNudges();
    expect(warn).toHaveBeenCalledWith('HOOK', 'Live observer handoff unavailable; skipped event',
      { kind: 'observation', failure: 'refused', elapsedMs: expect.any(Number) });
  });

  it('reports a safe reason without a response body, endpoint or second delivery', async () => {
    const post = spyOn(worker, 'workerHttpRequest')
      .mockResolvedValueOnce(new Response('private-body', {status: 413}))
      .mockRejectedValueOnce(new Error('timeout: private-token'));
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    for (const id of ['a','b']) {
      spoolHookEvent('observation', {contentSessionId:'s', platformSource:'codex', toolName:'Read', toolUseId:id});
      await settleHookSpoolNudges();
    }
    expect(post).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.map(call => (call[2] as any)?.failure)).toEqual(['http_413','timeout']);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private-');
  });

  it('discards an expired handoff before dispatch and does not send it on later activity', async () => {
    const post = spyOn(worker, 'workerHttpRequest').mockImplementation(async () => new Response('{}'));
    const input = { contentSessionId: 's', platformSource: 'codex', toolName: 'Read' };
    spoolHookEvent('observation', { ...input, toolUseId: 'expired' }, Date.now() - 1);
    await settleHookSpoolNudges();
    expect(post).not.toHaveBeenCalled();
    expect(new HookSpool().hasEntries()).toBe(false);
    spoolHookEvent('observation', { ...input, toolUseId: 'current' });
    await settleHookSpoolNudges();
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(post.mock.calls[0][1]?.body)).toolUseId).toBe('current');
  });

  it('uses configured CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS for handoff deadline', async () => {
    const post = spyOn(worker, 'workerHttpRequest').mockImplementation(async () => new Response('{}'));
    spyOn(settings, 'loadFromFileOnce').mockReturnValue({
      CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: '',
      CLAUDE_MEM_WORKER_URL: '',
      CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS: '600',
    } as any);
    spoolHookEvent('observation', { contentSessionId: 's', platformSource: 'claude', toolName: 'Read' });
    await settleHookSpoolNudges();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]?.timeoutMs).toBe(600);
    expect(post.mock.calls[0][1]?.idleTimeoutMs).toBe(600);
  });

  it('falls back to the platform default when CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS is unconfigured or invalid', async () => {
    const post = spyOn(worker, 'workerHttpRequest').mockImplementation(async () => new Response('{}'));
    spyOn(settings, 'loadFromFileOnce').mockReturnValue({
      CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: '',
      CLAUDE_MEM_WORKER_URL: '',
      CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS: 'invalid',
    } as any);
    spoolHookEvent('observation', { contentSessionId: 's', platformSource: 'claude', toolName: 'Read' });
    await settleHookSpoolNudges();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]?.timeoutMs).toBe(LIVE_OBSERVER_HANDOFF_TIMEOUT_MS);
  });

  it('uses a longer default handoff window on Windows', () => {
    expect(defaultLiveObserverHandoffTimeoutMs('win32')).toBe(1000);
    expect(defaultLiveObserverHandoffTimeoutMs('darwin')).toBe(250);
    expect(defaultLiveObserverHandoffTimeoutMs('linux')).toBe(250);
  });

  it('cuts a handoff timeout above 14000 ms to 14000, and reads only whole milliseconds', () => {
    spyOn(logger, 'warn').mockImplementation(() => {});
    // The hook waits for the handoff before exiting: no value may hold it past Claude Code's 15 s hook timeout.
    expect(parseHandoffTimeoutMs('120000')).toBe(14000);
    expect(parseHandoffTimeoutMs('14000')).toBe(14000);
    expect(parseHandoffTimeoutMs('600')).toBe(600);
    for (const value of ['250ms', '1.5', '-5', '0', '', undefined]) expect(parseHandoffTimeoutMs(value)).toBe(LIVE_OBSERVER_HANDOFF_TIMEOUT_MS);
  });
});
