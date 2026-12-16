import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Request, Response } from 'express';
import { telemetryCaptureCalls } from '../preload';
import { __resetTelemetryForTests } from '../../src/services/telemetry/telemetry';
import { captureCliEvent } from '../../src/services/telemetry/cli-telemetry';
import { getTinybirdHost } from '../../src/services/telemetry/common';
import {
  __clearTelemetryVolumeFileForTests,
  __setTelemetryVolumeClockForTests,
  __setTelemetryVolumePathForTests,
  observeTelemetryVolume,
} from '../../src/services/telemetry/daily-volume';
import { MESSAGES_TELEMETRY_ROUTE } from '../../src/services/telemetry/usage';
import { recordMessages, relayMessagesTelemetryThroughWorker } from '../../src/npx-cli/commands/imessage-telemetry';
import { MessagesTelemetryRoutes } from '../../src/services/worker/http/routes/MessagesTelemetryRoutes';

const ENV_KEYS = ['CLAUDE_MEM_DATA_DIR', 'CLAUDE_MEM_TELEMETRY_IMMEDIATE', 'CLAUDE_MEM_TELEMETRY', 'CLAUDE_MEM_TELEMETRY_DEBUG', 'DO_NOT_TRACK', 'CLAUDE_MEM_WORKER_URL', 'CLAUDE_MEM_TINYBIRD_TOKEN'];
const savedEnv: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
let directory: string;

interface SentRequest { url: string; body: unknown }
let sent: SentRequest[];

/** The helper's environment: none of the user's opt-outs, so its own consent check would say yes. */
function helperEnvironment(): void {
  delete process.env.DO_NOT_TRACK;
  delete process.env.CLAUDE_MEM_TELEMETRY;
  delete process.env.CLAUDE_MEM_TELEMETRY_DEBUG;
  delete process.env.CLAUDE_MEM_WORKER_URL;
}

function recordFetches(reply: (signal?: AbortSignal | null) => Promise<Response>): void {
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return reply(init?.signal);
  }) as typeof fetch;
}

/** Runs the worker route's middleware and handler as Express would. */
function postToWorkerRoute(body: unknown): { status: number } {
  const handlers: Array<(req: Request, res: Response, next: () => void) => void> = [];
  new MessagesTelemetryRoutes().setupRoutes({
    post: (path: string, ...chain: typeof handlers) => {
      if (path === MESSAGES_TELEMETRY_ROUTE) handlers.push(...chain);
    },
  } as never);
  const result = { status: 0 };
  const res = {
    status(code: number) { result.status = code; return this; },
    json() { return this; },
    end() { return this; },
  } as unknown as Response;
  const req = { body, headers: {} } as unknown as Request;
  let index = 0;
  const next = (): void => { const handler = handlers[index++]; handler?.(req, res, next); };
  next();
  return result;
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  directory = mkdtempSync(join(tmpdir(), 'cmem-messages-relay-'));
  process.env.CLAUDE_MEM_DATA_DIR = directory;
  sent = [];
  telemetryCaptureCalls.length = 0;
  __resetTelemetryForTests();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  relayMessagesTelemetryThroughWorker(false);
  __setTelemetryVolumeClockForTests(null);
  __setTelemetryVolumePathForTests(null);
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  __resetTelemetryForTests();
  rmSync(directory, { recursive: true, force: true });
});

describe('Mac app Messages telemetry', () => {
  it('goes only to the worker, and the worker sends nothing when the user opted out with DO_NOT_TRACK', async () => {
    helperEnvironment();
    recordFetches(async () => new Response(null, { status: 204 }));
    relayMessagesTelemetryThroughWorker();

    recordMessages('messages_settings', { source: 'mac', setting: 'contacts', outcome: 'ok', contact_count: 12 });
    recordMessages('messages_observer_started', { source: 'mac', outcome: 'ok', chat_count: 2 });
    await Bun.sleep(20);

    expect(sent.some(request => request.url.startsWith(getTinybirdHost()))).toBe(false);
    expect(sent).toHaveLength(2);
    for (const request of sent) expect(request.url.endsWith(MESSAGES_TELEMETRY_ROUTE)).toBe(true);

    // The worker runs with the user's real environment.
    process.env.DO_NOT_TRACK = '1';
    __resetTelemetryForTests();
    for (const request of sent) expect(postToWorkerRoute(request.body).status).toBe(204);
    expect(telemetryCaptureCalls).toHaveLength(0);
  });

  it('is captured by the worker when telemetry is on', async () => {
    helperEnvironment();
    recordFetches(async () => new Response(null, { status: 204 }));
    relayMessagesTelemetryThroughWorker();
    recordMessages('messages_settings', { source: 'mac', setting: 'focus', outcome: 'ok', has_focus: true });
    await Bun.sleep(20);

    process.env.CLAUDE_MEM_TELEMETRY = '1';
    __resetTelemetryForTests();
    expect(postToWorkerRoute(sent[0]!.body).status).toBe(204);
    const call = telemetryCaptureCalls.find(entry => entry.event === 'messages_settings');
    expect(call).toBeTruthy();
    expect((call!.properties as Record<string, unknown>).setting).toBe('focus');
  });

  it('drops the event when the worker is unreachable: one attempt, no retry', async () => {
    helperEnvironment();
    recordFetches(async () => { throw new TypeError('fetch failed: ECONNREFUSED'); });
    relayMessagesTelemetryThroughWorker();
    recordMessages('messages_checked', { source: 'mac', access: 'ok', worker_reachable: false, outcome: 'ok' });
    await Bun.sleep(50);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url.startsWith(getTinybirdHost())).toBe(false);
  });

  it('accepts only Messages events at the worker route', () => {
    process.env.CLAUDE_MEM_TELEMETRY = '1';
    __resetTelemetryForTests();
    expect(postToWorkerRoute({ event: 'install_completed', properties: {} }).status).toBe(400);
    expect(postToWorkerRoute({ event: 'messages_settings', properties: { nested: { a: 1 } } }).status).toBe(400);
    expect(telemetryCaptureCalls).toHaveLength(0);
  });
});

describe('CLI capture time', () => {
  it('finishes within one timeout when yesterday closes several rollups on a network that never answers', async () => {
    process.env.CLAUDE_MEM_TELEMETRY = '1';
    process.env.CLAUDE_MEM_TINYBIRD_TOKEN = 'append-test';
    delete process.env.DO_NOT_TRACK;
    delete process.env.CLAUDE_MEM_TELEMETRY_DEBUG;
    delete process.env.CLAUDE_MEM_TELEMETRY_IMMEDIATE;
    __setTelemetryVolumePathForTests(join(directory, 'telemetry-daily.json'));
    __clearTelemetryVolumeFileForTests();
    __setTelemetryVolumeClockForTests(() => Date.parse('2026-11-02T12:00:00.000Z'));
    for (const feature of ['settings', 'backup', 'timeline']) observeTelemetryVolume('feature_used', { feature });
    __setTelemetryVolumeClockForTests(() => Date.parse('2026-11-03T00:00:01.000Z'));

    // Like a real fetch on a network that drops packets: it settles only when aborted.
    recordFetches(signal => new Promise((_, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason));
    }));
    const startedAt = Date.now();
    await captureCliEvent('cli_command', { feature: 'status' });
    const elapsed = Date.now() - startedAt;

    expect(sent).toHaveLength(4);
    // CAPTURE_TIMEOUT_MS is 2000; one shared timeout plus scheduling slack.
    // Awaiting each post in turn took four timeouts (8 s).
    expect(elapsed).toBeLessThan(2_600);
  });
});
