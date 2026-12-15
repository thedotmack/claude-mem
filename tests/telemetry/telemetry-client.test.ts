import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { telemetryConstructorCalls, telemetryCaptureCalls } from '../preload';
import { captureEvent, __resetTelemetryForTests } from '../../src/services/telemetry/telemetry';
import { TinybirdClient } from '../../src/services/telemetry/tinybird';

/**
 * Guards the Tinybird client construction (host/datasource/batching) and the
 * Events API wire format. The transport recorder is enabled globally in
 * tests/preload.ts; the wire-format test below drives TinybirdClient
 * directly with an injected fetch and the recorder disabled, so the real
 * NDJSON request is asserted without anything leaving the process.
 */

let tempDir: string;
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  'CLAUDE_MEM_DATA_DIR',
  'CLAUDE_MEM_TELEMETRY',
  'CLAUDE_MEM_TELEMETRY_DEBUG',
  'CLAUDE_MEM_TINYBIRD_TOKEN',
  'CLAUDE_MEM_TELEMETRY_TEST_RECORDER',
  'DO_NOT_TRACK',
];

beforeAll(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  tempDir = mkdtempSync(join(tmpdir(), 'claude-mem-telemetry-client-'));
  process.env.CLAUDE_MEM_DATA_DIR = tempDir;
  process.env.CLAUDE_MEM_TELEMETRY = '1';
  delete process.env.CLAUDE_MEM_TELEMETRY_DEBUG;
  delete process.env.CLAUDE_MEM_TINYBIRD_TOKEN;
  delete process.env.DO_NOT_TRACK;

  __resetTelemetryForTests();
  telemetryConstructorCalls.length = 0;
  telemetryCaptureCalls.length = 0;
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  rmSync(tempDir, { recursive: true, force: true });
  __resetTelemetryForTests();
});

describe('Tinybird client construction', () => {
  it('constructs the client against the default host and datasource', () => {
    captureEvent('test_event');

    expect(telemetryConstructorCalls.length).toBe(1);
    expect(telemetryConstructorCalls[0].options.host).toBe('https://api.tinybird.co');
    expect(telemetryConstructorCalls[0].options.datasource).toBe('claude_mem_events');
    expect(telemetryConstructorCalls[0].options.flushAt).toBe(20);
  });

  it('reuses the client and queues the capture', () => {
    captureEvent('test_event_2');

    expect(telemetryConstructorCalls.length).toBe(1);
    expect(telemetryCaptureCalls.length).toBe(2);
    expect(telemetryCaptureCalls[1].event).toBe('test_event_2');
  });
});

describe('Tinybird Events API wire format', () => {
  it('POSTs NDJSON rows with Bearer auth to /v0/events?name=<datasource>', async () => {
    delete process.env.CLAUDE_MEM_TELEMETRY_TEST_RECORDER;
    try {
      const requests: Array<{ url: string; init?: RequestInit }> = [];
      const client = new TinybirdClient('append-token', {
        host: 'https://api.tinybird.co',
        datasource: 'claude_mem_events',
        flushAt: 2,
        fetchImpl: async (input, init) => {
          requests.push({ url: String(input), init });
          return new Response('{}', { status: 200 });
        },
      });
      client.capture({ distinctId: 'install-1', event: 'worker_started', properties: { version: '1.0.0' } });
      client.capture({
        distinctId: 'install-1',
        event: 'historical_activity',
        properties: { backfilled: true },
        timestamp: new Date('2026-01-01T12:00:00Z'),
        uuid: '11111111-1111-5111-8111-111111111111',
      });
      await client.shutdown();

      expect(requests.length).toBe(1);
      expect(requests[0].url).toBe('https://api.tinybird.co/v0/events?name=claude_mem_events&wait=true');
      const headers = requests[0].init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer append-token');
      const rows = String(requests[0].init?.body).split('\n').map(line => JSON.parse(line));
      expect(rows.length).toBe(2);
      expect(rows[0].event).toBe('worker_started');
      expect(rows[0].distinct_id).toBe('install-1');
      expect(JSON.parse(rows[0].properties)).toEqual({ version: '1.0.0' });
      expect(rows[1].timestamp).toBe('2026-01-01T12:00:00.000Z');
      expect(rows[1].uuid).toBe('11111111-1111-5111-8111-111111111111');
    } finally {
      process.env.CLAUDE_MEM_TELEMETRY_TEST_RECORDER = '1';
    }
  });

  it('is a silent no-op with no token configured', async () => {
    delete process.env.CLAUDE_MEM_TELEMETRY_TEST_RECORDER;
    try {
      let called = 0;
      const client = new TinybirdClient('', {
        host: 'https://api.tinybird.co',
        datasource: 'claude_mem_events',
        flushAt: 1,
        fetchImpl: async () => { called += 1; return new Response('{}', { status: 200 }); },
      });
      client.capture({ distinctId: 'x', event: 'worker_started', properties: {} });
      await client.shutdown();
      expect(called).toBe(0);
    } finally {
      process.env.CLAUDE_MEM_TELEMETRY_TEST_RECORDER = '1';
    }
  });
});
