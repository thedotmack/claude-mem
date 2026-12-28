import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mirrorRow, mirrorToken, WorkerMirror } from '../../src/shared/telemetry-mirror';
import { captureCliEvent } from '../../src/services/telemetry/cli-telemetry';
import { __resetTelemetryForTests, captureEvent, shutdownTelemetry } from '../../src/services/telemetry/telemetry';
import { postHogConstructorCalls } from '../preload';
import { sendPostHogEvent } from '../../services/viewer-host/src/usage';

const token = 'pilot'.repeat(8);
const distinctId = '11111111-1111-4111-8111-111111111111';
const event = { event: 'worker_started', distinctId, properties: { version: '17.20.8', path: '/private', email: 'hidden' } };
const savedFetch = globalThis.fetch;
let savedEnv: NodeJS.ProcessEnv;
let dataDir: string;

beforeEach(() => {
  savedEnv = { ...process.env };
  dataDir = mkdtempSync(join(tmpdir(), 'cmem-mirror-'));
  process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  process.env.CLAUDE_MEM_TELEMETRY = '1';
  process.env.CLAUDE_MEM_TELEMETRY_MIRROR_TOKEN = token;
  delete process.env.CLAUDE_MEM_TELEMETRY_DEBUG;
  delete process.env.DO_NOT_TRACK;
  __resetTelemetryForTests();
});
afterEach(() => {
  globalThis.fetch = savedFetch;
  for (const key of ['CLAUDE_MEM_DATA_DIR', 'CLAUDE_MEM_TELEMETRY', 'CLAUDE_MEM_TELEMETRY_MIRROR_TOKEN',
    'CLAUDE_MEM_TELEMETRY_DEBUG', 'CLAUDE_MEM_TELEMETRY_ERRORS', 'DO_NOT_TRACK']) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  __resetTelemetryForTests();
  rmSync(dataDir, { recursive: true, force: true });
});

it('defaults off and never projects account aliases, exception bodies, URLs or arbitrary properties', () => {
  expect(mirrorToken({})).toBeUndefined();
  expect(mirrorToken({ CLAUDE_MEM_TELEMETRY_MIRROR_TOKEN: 'short' })).toBeUndefined();
  expect(mirrorRow('worker', { ...event, event: '$create_alias' })).toBeUndefined();
  expect(mirrorRow('worker', { ...event, distinctId: 'person@example.com' })).toBeUndefined();
  expect(mirrorRow('worker', { ...event, event: '$exception' })).toEqual({
    event_name: '$exception', source: 'worker', distinct_id: distinctId,
    fact_id: expect.any(String), occurred_at: expect.any(String), app_version: '17.20.8',
  });
});

it('stamps the PostHog message at capture and drains a second batch queued during the first request', async () => {
  const batches: ReturnType<typeof mirrorRow>[][] = [];
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  const pilot = new WorkerMirror(token, () => true, () => {}, (async (_url, init) => {
    batches.push(JSON.parse(String(init?.body)));
    if (batches.length === 1) await paused;
    return new Response(null, { status: 204 });
  }) as typeof fetch);
  const first = pilot.capture({ ...event, timestamp: new Date(1000) });
  const flush = pilot.flush();
  await Promise.resolve();
  const second = pilot.capture({ ...event, uuid: distinctId, timestamp: new Date(2000) });
  expect(pilot.flush()).toBe(flush);
  release();
  await flush;
  expect(batches).toEqual([[mirrorRow('worker', first)], [mirrorRow('worker', second)]]);
  expect(batches[1][0]?.occurred_at).toBe('1970-01-01T00:00:02.000Z');
});

it('isolates network errors, bounds the queue, never retries and continues with later events', async () => {
  let lost = 0;
  let requests = 0;
  const pilot = new WorkerMirror(token, () => true, n => { lost += n; }, (async () => {
    if (++requests === 1) throw new Error('offline');
    return new Response(null, { status: 204 });
  }) as typeof fetch);
  for (let i = 0; i < 205; i++) pilot.capture(event);
  await pilot.flush();
  expect(lost).toBe(25);
  expect(requests).toBe(10);
});

it('rechecks consent before sending and cancels unfinished work when the stop budget expires', async () => {
  let consent = false;
  let signal: AbortSignal | undefined;
  const pilot = new WorkerMirror(token, () => consent, () => {}, (async (_url, init) => {
    signal = init!.signal!;
    return new Promise<Response>((_, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted'))));
  }) as typeof fetch);
  pilot.capture(event);
  await pilot.flush();
  expect(signal).toBeUndefined();
  consent = true;
  pilot.capture(event);
  const drain = pilot.flush();
  await Promise.resolve();
  pilot.close();
  await drain;
  expect(signal?.aborted).toBe(true);
});

it('worker SDK callback preserves scrub and UUID, joins shutdown and honors error opt-out', async () => {
  const sent: unknown[] = [];
  globalThis.fetch = (async (_url, init) => {
    sent.push(...JSON.parse(String(init?.body)));
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  captureEvent('test_event');
  const beforeSend = postHogConstructorCalls.at(-1)!.options.before_send as (e: unknown) => any;
  const posthog = beforeSend(event);
  expect(posthog.uuid).toBeTruthy();
  expect(posthog.properties).toEqual({ ...event.properties, cmem_mirror_source: 'worker' });
  expect(beforeSend(null)).toBeNull();
  beforeSend({ ...event, event: '$exception', properties: { $exception_message: 'oops' } });
  process.env.CLAUDE_MEM_TELEMETRY_ERRORS = '0';
  await shutdownTelemetry();
  expect(sent).toEqual([mirrorRow('worker', posthog)]);
});

it('CLI and viewer send the same identity to both destinations without mixing credentials', async () => {
  const calls: Array<{ url: string; headers: Headers; body: any; redirect?: string }> = [];
  globalThis.fetch = (async (url, init) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)), redirect: init?.redirect });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  await captureCliEvent('install_started', { version: '1.2.3' }, { person: true });
  await sendPostHogEvent({ ...event, event: '$pageview' }, process.env, fetch);
  expect(calls).toHaveLength(4);
  for (const i of [0, 2]) {
    const primary = calls[i];
    const relay = calls[i + 1];
    expect(primary.headers.has('Authorization')).toBe(false);
    expect(primary.body.api_key).toBeTruthy();
    expect(primary.body.properties.cmem_mirror_source).toBe(relay.body[0].source);
    expect(relay.headers.get('Authorization')).toBe('Bearer ' + token);
    expect(relay.url).toBe('https://cmem.ai/api/analytics/telemetry-mirror');
    expect(relay.redirect).toBe('error');
    expect(relay.body[0].fact_id).toBe(primary.body.uuid);
    expect(relay.body[0].occurred_at).toBe(primary.body.timestamp);
    expect(relay.body[0].distinct_id).toBe(primary.body.distinct_id);
    expect(relay.body[0].api_key).toBeUndefined();
  }
  process.env.DO_NOT_TRACK = '1';
  await captureCliEvent('install_started');
  expect(calls).toHaveLength(4);
});
