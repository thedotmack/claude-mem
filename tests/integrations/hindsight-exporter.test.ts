import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HINDSIGHT_MAX_CONTENT_CHARS,
  HindsightExporter,
  buildHindsightContent,
  buildHindsightItem,
  getHindsightExporter,
  hindsightDocumentId,
  hindsightFailureReason,
  loadOrCreateHindsightSourceId,
  normalizeHindsightBankId,
  normalizeHindsightBaseUrl,
  notifyHindsight,
  resetHindsightExporterForTests,
  type HindsightObservationRecord,
} from '../../src/services/integrations/HindsightExporter.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { OBSERVER_SESSIONS_PROJECT } from '../../src/shared/paths.js';
import { logger } from '../../src/utils/logger.js';

const BASE_URL = 'http://localhost:8888';
const BANK_ID = 'claude-mem';
const SOURCE_ID = 'source-a';

const observation = {
  type: 'bugfix',
  title: 'Fixed retry loop',
  subtitle: 'Backoff never reset',
  facts: ['Reset happens on success', 'Cap is 60s'],
  narrative: 'First paragraph.\n\nSecond paragraph.',
  concepts: ['retry', 'how-it-works'],
  files_read: ['src/a.ts'],
  files_modified: ['src/b.ts', 'src/c.ts'],
};

function record(overrides: Partial<HindsightObservationRecord> = {}): HindsightObservationRecord {
  return {
    observationId: 42,
    observation,
    project: 'claude-mem',
    memorySessionId: 'mem-session-1',
    createdAtEpoch: Date.UTC(2026, 9, 15, 12, 0, 0),
    ...overrides,
  };
}

type Call = { url: string; method: string; body: any; headers: Record<string, string> };
type Responder = (call: Call) => Response;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/** A fake clock: sleep advances it, so backoff waits are observable and instant. */
function harness(responder: Responder, options: Partial<ConstructorParameters<typeof HindsightExporter>[0]> = {}) {
  let clock = 1_000_000;
  const sleeps: number[] = [];
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const call: Call = {
      url,
      method: String(init.method),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      headers: init.headers as Record<string, string>,
    };
    calls.push(call);
    return responder(call);
  });
  const exporter = new HindsightExporter({
    baseUrl: BASE_URL,
    bankId: BANK_ID,
    sourceId: SOURCE_ID,
    fetchImpl,
    now: () => clock,
    sleep: async ms => {
      sleeps.push(ms);
      clock += ms;
    },
    ...options,
  });
  return { exporter, calls, sleeps };
}

/** A healthy Hindsight: every retain answers 200. */
function healthyHindsight(): Responder {
  return () => json({ results: [] });
}

describe('hindsight url and bank id', () => {
  it('accepts plain http(s) origins and strips a trailing slash', () => {
    expect(normalizeHindsightBaseUrl('http://localhost:8888')).toBe('http://localhost:8888');
    expect(normalizeHindsightBaseUrl('http://localhost:8888/')).toBe('http://localhost:8888');
    expect(normalizeHindsightBaseUrl('https://hindsight.example.com')).toBe('https://hindsight.example.com');
    expect(normalizeHindsightBaseUrl('  http://localhost:8888  ')).toBe('http://localhost:8888');
  });

  it('rejects non-http schemes, paths, userinfo, queries, fragments, and garbage', () => {
    expect(normalizeHindsightBaseUrl('')).toBeNull();
    expect(normalizeHindsightBaseUrl('ftp://localhost:8888')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://localhost:8888/v1')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://user:pass@localhost:8888')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://localhost:8888/?x=1')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://localhost:8888#section')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://localhost:8888/#section')).toBeNull();
    expect(normalizeHindsightBaseUrl('https://hindsight.example.com#section')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://localhost:8888?')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://localhost:8888/?')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://localhost:8888#')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://localhost:8888/#')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://localhost:8888?#')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://localhost:8888/#/')).toBeNull();
    expect(normalizeHindsightBaseUrl('http://[::1]:8888#frag')).toBeNull();
    expect(normalizeHindsightBaseUrl('not a url')).toBeNull();
  });

  it('normalizes valid IPv6 and default-port origins', () => {
    expect(normalizeHindsightBaseUrl('http://[::1]:8888/')).toBe('http://[::1]:8888');
    expect(normalizeHindsightBaseUrl('http://localhost:80/')).toBe('http://localhost');
  });

  it('accepts conservative bank ids and rejects path-hostile ones', () => {
    expect(normalizeHindsightBankId('claude-mem')).toBe('claude-mem');
    expect(normalizeHindsightBankId('My_Bank.1')).toBe('My_Bank.1');
    expect(normalizeHindsightBankId('  claude-mem  ')).toBe('claude-mem');
    expect(normalizeHindsightBankId('')).toBeNull();
    expect(normalizeHindsightBankId('../etc')).toBeNull();
    expect(normalizeHindsightBankId('has space')).toBeNull();
    expect(normalizeHindsightBankId('has/slash')).toBeNull();
    expect(normalizeHindsightBankId('.hidden')).toBeNull();
  });
});

describe('hindsight content and item', () => {
  it('builds a readable document: title, subtitle, narrative, facts, files, concepts', () => {
    const content = buildHindsightContent(observation, 42);
    expect(content).toContain('Fixed retry loop');
    expect(content).toContain('Backoff never reset');
    expect(content).toContain('First paragraph.');
    expect(content).toContain('Facts:\n- Reset happens on success\n- Cap is 60s');
    expect(content).toContain('Files read: src/a.ts');
    expect(content).toContain('Files modified: src/b.ts, src/c.ts');
    expect(content).toContain('Concepts: retry, how-it-works');
  });

  it('falls back to the subtitle, then the observation id, for the title', () => {
    const subtitleOnly = buildHindsightContent({ ...observation, title: '' }, 42);
    expect(subtitleOnly.startsWith('Backoff never reset')).toBe(true);
    const bare = buildHindsightContent({ ...observation, title: '', subtitle: '', narrative: 'n' }, 7);
    expect(bare.startsWith('Observation #7')).toBe(true);
  });

  it('truncates very long content to the cap and logs the cut', () => {
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const huge = { ...observation, narrative: 'x'.repeat(HINDSIGHT_MAX_CONTENT_CHARS + 10) };
      const content = buildHindsightContent(huge, 42, 5000);
      expect(content.length).toBe(5000);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][2]).toMatchObject({ observationId: 42, keptCharacters: 5000 });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('keeps whole characters at the content and context limits', () => {
    const prefix = 'claude-mem observation in ';
    const project = 'x'.repeat(99 - prefix.length);
    const item = buildHindsightItem(record({
      project: project + '🚀',
      observation: { ...observation, title: 'sync🚀' },
    }), SOURCE_ID, 5);

    expect(item.content).toBe('sync');
    expect(item.context).toBe(prefix + project);
  });

  it('maps an observation to one retain item with a stable document id and string metadata', () => {
    const item = buildHindsightItem(record(), SOURCE_ID);
    expect(item.document_id).toBe(hindsightDocumentId(SOURCE_ID, 42));
    expect(item.document_id).toBe(`claude-mem-${SOURCE_ID}-obs-42`);
    expect(item.timestamp).toBe('2026-10-15T12:00:00.000Z');
    expect(item.tags).toEqual(['source:claude-mem', 'project:claude-mem']);
    expect(item.metadata).toEqual({
      source: 'claude-mem',
      project: 'claude-mem',
      session_id: 'mem-session-1',
      observation_id: '42',
      type: 'bugfix',
    });
    expect(typeof item.content).toBe('string');
    expect((item.context as string).length).toBeLessThanOrEqual(100);
  });

  it('keeps project tag values conservative but leaves metadata verbatim', () => {
    const item = buildHindsightItem(record({ project: 'My Weird/Project:Name' }), SOURCE_ID);
    expect(item.tags).toEqual(['source:claude-mem', 'project:My-Weird-Project-Name']);
    expect((item.metadata as Record<string, string>).project).toBe('My Weird/Project:Name');
  });

  it('gives projects named in any script their own tag', () => {
    const tag = (project: string) => (buildHindsightItem(record({ project }), SOURCE_ID).tags as string[])[1];
    expect(tag('Мой проект')).toBe('project:Мой-проект');
    expect(tag('Учёба')).toBe('project:Учёба');
    expect(tag('買い物リスト')).toBe('project:買い物リスト');
    expect(tag('हिन्दी')).toBe('project:हिन्दी');
    // macOS can report a folder name in decomposed form; the tag must not depend on it.
    expect(tag('Café'.normalize('NFD'))).toBe(tag('Café'.normalize('NFC')));
    // The length cap must not split a surrogate pair.
    expect(tag('x'.repeat(99) + '𠮷')).toBe(`project:${'x'.repeat(99)}`);
  });

  it('keeps the same document id across repeats so a retry replaces instead of duplicating', () => {
    expect(buildHindsightItem(record(), SOURCE_ID).document_id)
      .toBe(buildHindsightItem(record(), SOURCE_ID).document_id);
  });
});

describe('hindsight exporter', () => {
  let errorSpy: ReturnType<typeof spyOn>;
  let warnSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    errorSpy = spyOn(logger, 'error').mockImplementation(() => {});
    warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('retains each queued observation with async:true and no auth header when no key is set', async () => {
    const { exporter, calls } = harness(healthyHindsight());
    exporter.enqueue(record({ observationId: 1 }));
    exporter.enqueue(record({ observationId: 2 }));
    await exporter.idle();

    expect(calls.length).toBe(2);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe(`${BASE_URL}/v1/default/banks/${BANK_ID}/memories`);
    expect(calls[0].headers.authorization).toBeUndefined();
    expect(calls[0].body.async).toBe(true);
    expect(calls[0].body.items.length).toBe(1);
    expect(calls[0].body.items[0].document_id).toBe(hindsightDocumentId(SOURCE_ID, 1));
    expect(calls[1].body.items[0].document_id).toBe(hindsightDocumentId(SOURCE_ID, 2));
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('sends a Bearer header when an API key is configured and never logs it', async () => {
    const { exporter, calls } = harness(healthyHindsight(), { apiKey: 'hs_key_abc' });
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls[0].headers.authorization).toBe('Bearer hs_key_abc');
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('hs_key_abc');
  });

  it('resolves a lazy source id only once Hindsight is called', async () => {
    let resolved = 0;
    const { exporter, calls } = harness(healthyHindsight(), { sourceId: () => `${++resolved}` });
    exporter.enqueue(record({ observationId: 1 }));
    exporter.enqueue(record({ observationId: 2 }));
    await exporter.idle();

    expect(resolved).toBe(1);
    expect(calls[0].body.items[0].document_id).toBe('claude-mem-1-obs-1');
    expect(calls[1].body.items[0].document_id).toBe('claude-mem-1-obs-2');
  });

  it('retries 5xx and 429 with backoff, honoring Retry-After over the backoff', async () => {
    let n = 0;
    const { exporter, calls, sleeps } = harness(call => {
      n++;
      if (n === 1) return json({ detail: 'boom' }, 503);
      if (n === 2) return json({}, 429, { 'retry-after': '7' });
      return json({});
    });
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls.length).toBe(3);
    expect(sleeps).toEqual([1000, 7000]);
  });

  for (const scenario of ['lost acknowledgement', 'new bank', 'exhausted acknowledgements'] as const) {
    it(`queues one Hindsight operation per observation through ${scenario}`, async () => {
      let bankExists = scenario !== 'new bank';
      let generatedIds = 0;
      let firstObservationAttempts = 0;
      const operations = new Map<string, string>();
      const lostAnswers = scenario === 'exhausted acknowledgements' ? 3 : 1;
      const { exporter, calls, sleeps } = harness(call => {
        if (call.method === 'PUT') {
          bankExists = true;
          return json({});
        }
        if (!bankExists) return json({}, 404);
        // Hindsight creates a new async operation whenever the caller omits its UUID.
        const operationId = call.body.operation_id ?? `server-generated-${++generatedIds}`;
        const documentId = call.body.items[0].document_id;
        if (!operations.has(operationId)) operations.set(operationId, documentId);
        if (documentId.endsWith('-obs-42') && ++firstObservationAttempts <= lostAnswers) {
          throw new TypeError('Acknowledgement lost after acceptance');
        }
        return json({ operation_id: operationId, async: true });
      }, { maxRetries: 2 });
      exporter.enqueue(record());
      exporter.enqueue(record({ observationId: 43 }));
      await exporter.idle();

      expect([...operations.values()]).toEqual([
        hindsightDocumentId(SOURCE_ID, 42), hindsightDocumentId(SOURCE_ID, 43),
      ]);
      for (const operationId of operations.keys()) {
        expect(operationId).toMatch(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
      }
      const firstRetains = calls.filter(call => call.method === 'POST'
        && call.body.items[0].document_id === hindsightDocumentId(SOURCE_ID, 42));
      expect(new Set(firstRetains.map(call => call.body.operation_id)).size).toBe(1);
      expect(calls.filter(call => call.method === 'PUT')).toHaveLength(scenario === 'new bank' ? 1 : 0);
      expect(sleeps).toEqual(scenario === 'exhausted acknowledgements' ? [1000, 2000] : [1000]);
      expect(errorSpy).toHaveBeenCalledTimes(scenario === 'exhausted acknowledgements' ? 1 : 0);
      expect(exporter.pending).toBe(0);
    });
  }

  it('drops an observation after the retries are spent', async () => {
    const { exporter, calls } = harness(() => json({}, 500));
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls.length).toBe(1 + 5); // first + 5 retries
    expect(errorSpy.mock.calls[0][1]).toContain('observation skipped');
  });

  it('skips a non-retryable 400 without retries', async () => {
    const { exporter, calls } = harness(() => json({ detail: 'bad item' }, 400));
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls.length).toBe(1);
    expect(errorSpy.mock.calls[0][1]).toContain('observation skipped');
    expect(errorSpy.mock.calls[0][2]).toMatchObject({ observationId: 42, reason: 'HTTP 400: bad item' });
  });

  it.each([
    ['a validation list, without the content it echoes', [{ loc: ['body', 'items', 0, 'content'], msg: 'Too long', input: 'memory text' }], 'HTTP 422: body.items.0.content: Too long'],
    ['an object', { code: 'invalid' }, 'HTTP 422'],
  ])('reports a 422 whose detail is %s', async (_name, detail, reason) => {
    const { exporter, calls } = harness(() => json({ detail }, 422));
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls.length).toBe(1);
    expect(errorSpy.mock.calls[0][2]).toMatchObject({ observationId: 42, reason });
  });

  it('creates a missing bank on the first 404 and then retains', async () => {
    let retains = 0;
    const { exporter, calls } = harness(call => {
      if (call.method === 'PUT') return json({});
      retains++;
      return retains === 1 ? json({}, 404) : json({});
    });
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls.map(call => call.method)).toEqual(['POST', 'PUT', 'POST']);
    expect(calls[1].url).toBe(`${BASE_URL}/v1/default/banks/${BANK_ID}`);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  for (const failure of ['503', '429', 'network'] as const) {
    it(`retries transient ${failure} bank creation failures before retaining the observation`, async () => {
      let bankExists = false;
      let creates = 0;
      const { exporter, calls, sleeps } = harness(call => {
        if (call.method !== 'PUT') return json({}, bankExists ? 200 : 404);
        if (++creates === 1) {
          if (failure === 'network') throw new TypeError('fetch failed');
          return json({}, Number(failure), failure === '429' ? { 'retry-after': '7' } : {});
        }
        bankExists = true;
        return json({});
      });
      exporter.enqueue(record());
      await exporter.idle();

      expect(creates).toBe(2);
      expect(sleeps).toEqual([failure === '429' ? 7000 : 1000]);
      expect(calls.map(call => call.method)).toEqual(['POST', 'PUT', 'POST', 'PUT', 'POST']);
      expect(calls.filter(call => call.method === 'POST').map(call => call.body.items[0].document_id))
        .toEqual(Array(3).fill(hindsightDocumentId(SOURCE_ID, 42)));
      expect(errorSpy).not.toHaveBeenCalled();
      expect(exporter.pending).toBe(0);
    });
  }

  it('bounds bank creation retries and continues with the next queued observation', async () => {
    let creates = 0;
    const { exporter, calls, sleeps } = harness(call => {
      if (call.method === 'PUT') { creates++; return json({}, 503); }
      return json({}, call.body.items[0].document_id.endsWith('-obs-42') ? 404 : 200);
    }, { maxRetries: 2 });
    exporter.enqueue(record());
    exporter.enqueue(record({ observationId: 43 }));
    await exporter.idle();

    expect(creates).toBe(3);
    expect(sleeps).toEqual([1000, 2000]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][2]).toMatchObject({ observationId: 42, reason: 'HTTP 503' });
    expect(calls.at(-1)?.body.items[0].document_id).toBe(hindsightDocumentId(SOURCE_ID, 43));
    expect(exporter.pending).toBe(0);
  });

  it('recovers a lost bank creation response by retaining before creating again', async () => {
    let bankExists = false;
    const { exporter, calls, sleeps } = harness(call => {
      if (call.method === 'PUT') {
        bankExists = true;
        throw new TypeError('fetch failed');
      }
      return json({}, bankExists ? 200 : 404);
    });
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls.map(call => call.method)).toEqual(['POST', 'PUT', 'POST']);
    expect(calls[2].body.items[0].document_id).toBe(calls[0].body.items[0].document_id);
    expect(sleeps).toEqual([1000]);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(exporter.pending).toBe(0);
  });

  it('does not retry a failed bank creation when the retry budget is zero', async () => {
    const { exporter, calls, sleeps } = harness(call => json({}, call.method === 'PUT' ? 503 : 404), { maxRetries: 0 });
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls.map(call => call.method)).toEqual(['POST', 'PUT']);
    expect(sleeps).toEqual([]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0][2]).toMatchObject({ observationId: 42, reason: 'HTTP 503' });
    expect(exporter.pending).toBe(0);
  });

  it('does not spend a retry on successful bank creation', async () => {
    let bankExists = false;
    const { exporter, calls, sleeps } = harness(call => {
      if (call.method === 'PUT') { bankExists = true; return json({}); }
      return json({}, bankExists ? 200 : 404);
    }, { maxRetries: 0 });
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls.map(call => call.method)).toEqual(['POST', 'PUT', 'POST']);
    expect(sleeps).toEqual([]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('skips a second 404 after bank creation without creating again', async () => {
    const { exporter, calls, sleeps } = harness(call => json({}, call.method === 'PUT' ? 200 : 404));
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls.map(call => call.method)).toEqual(['POST', 'PUT', 'POST']);
    expect(sleeps).toEqual([]);
    expect(errorSpy.mock.calls[0][2]).toMatchObject({ observationId: 42, reason: 'HTTP 404' });
  });

  for (const status of [401, 403]) {
    it(`disables exports after a ${status} bank creation response without retries`, async () => {
      const { exporter, calls, sleeps } = harness(call => json({}, call.method === 'PUT' ? status : 404));
      exporter.enqueue(record());
      exporter.enqueue(record({ observationId: 43 }));
      await exporter.idle();
      exporter.enqueue(record({ observationId: 44 }));
      await exporter.idle();

      expect(calls.map(call => call.method)).toEqual(['POST', 'PUT']);
      expect(sleeps).toEqual([]);
      expect(errorSpy.mock.calls[0][2]).toMatchObject({ droppedObservationIds: [42, 43] });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(exporter.pending).toBe(0);
    });
  }

  it('disables itself on 401, drops the queue, and warns instead of exporting afterwards', async () => {
    const { exporter, calls } = harness(() => json({ detail: 'unauthorized' }, 401));
    exporter.enqueue(record({ observationId: 1 }));
    exporter.enqueue(record({ observationId: 2 }));
    await exporter.idle();
    exporter.enqueue(record({ observationId: 3 }));
    await exporter.idle();

    expect(calls.length).toBe(1);
    expect(errorSpy.mock.calls[0][1]).toContain('disabled until settings change');
    expect(errorSpy.mock.calls[0][2]).toMatchObject({ droppedObservationIds: [1, 2] });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][2]).toMatchObject({ observationId: 3 });
  });

  it('reports timeouts with the documented timeout, not raw error names', async () => {
    const timeoutError = new Error('The operation was aborted due to timeout');
    timeoutError.name = 'TimeoutError';
    expect(hindsightFailureReason(timeoutError)).toContain(`timed out after ${15_000}ms`);
    const { exporter } = harness(async () => {
      throw timeoutError;
    });
    exporter.enqueue(record());
    await exporter.idle();
    expect(errorSpy.mock.calls[0][2]).toMatchObject({ reason: `timed out after ${15_000}ms` });
  });

  it('drops the oldest entry once the queue is full', async () => {
    const { exporter, calls } = harness(healthyHindsight(), { maxQueue: 1 });
    // #1 is taken off the queue at once by the drain loop; #2 and #3 then compete for one slot.
    exporter.enqueue(record({ observationId: 1 }));
    exporter.enqueue(record({ observationId: 2 }));
    exporter.enqueue(record({ observationId: 3 }));
    await exporter.idle();

    const ids = calls.map(call => call.body.items[0].document_id);
    expect(ids).toEqual([hindsightDocumentId(SOURCE_ID, 1), hindsightDocumentId(SOURCE_ID, 3)]);
    expect(errorSpy.mock.calls[0][1]).toContain('queue full');
  });

  it('drains the queue completely at every microtask boundary around the last retain', async () => {
    for (let delay = 0; delay < 10; delay++) {
      let finish!: () => void;
      const first = new Promise<void>(resolve => { finish = resolve; });
      const exported: number[] = [];
      const fetchImpl = (async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        exported.push(Number(body.items[0].document_id.split('-obs-')[1]));
        if (exported.length === 1) await first;
        return json({});
      });
      const exporter = new HindsightExporter({ baseUrl: 'unused', bankId: 'unused', sourceId: 'test', fetchImpl });
      exporter.enqueue(record({ observationId: 1 }));
      finish();
      for (let tick = 0; tick < delay; tick++) await Promise.resolve();
      exporter.enqueue(record({ observationId: 2 }));
      await exporter.idle();
      expect({ delay, exported, pending: exporter.pending }).toEqual({ delay, exported: [1, 2], pending: 0 });
    }
  });
});

describe('hindsight source id', () => {
  it('is created once and then reused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hindsight-source-id-'));
    try {
      const path = join(dir, 'nested', 'hindsight-export-source-id');
      const first = loadOrCreateHindsightSourceId(path);
      expect(first).toMatch(/^[0-9a-f-]{36}$/);
      expect(loadOrCreateHindsightSourceId(path)).toBe(first);
      expect(readFileSync(path, 'utf8').trim()).toBe(first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('hindsight settings', () => {
  let settingsSpy: ReturnType<typeof spyOn>;
  let fetchSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    resetHindsightExporterForTests();
    settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile');
    fetchSpy = spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    settingsSpy.mockRestore();
    fetchSpy.mockRestore();
    resetHindsightExporterForTests();
  });

  function mockSettings(overrides: Record<string, string>): void {
    settingsSpy.mockReturnValue({ ...SettingsDefaultsManager.getAllDefaults(), ...overrides });
  }

  const input = {
    observations: [observation],
    observationIds: [42],
    project: 'claude-mem',
    memorySessionId: 'mem-session-1',
    createdAtEpoch: 0,
  };

  it('is off by default', () => {
    expect(SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_HINDSIGHT_ENABLED).toBe('false');
    mockSettings({});
    expect(getHindsightExporter()).toBeNull();
    notifyHindsight(input);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('is a no-op when enabled but misconfigured', () => {
    mockSettings({ CLAUDE_MEM_HINDSIGHT_ENABLED: 'true', CLAUDE_MEM_HINDSIGHT_URL: '', CLAUDE_MEM_HINDSIGHT_BANK_ID: BANK_ID });
    expect(getHindsightExporter()).toBeNull();
    mockSettings({ CLAUDE_MEM_HINDSIGHT_ENABLED: 'true', CLAUDE_MEM_HINDSIGHT_URL: BASE_URL, CLAUDE_MEM_HINDSIGHT_BANK_ID: 'no/slash' });
    expect(getHindsightExporter()).toBeNull();
    notifyHindsight(input);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns one shared exporter per configuration and queues without awaiting Hindsight', async () => {
    mockSettings({ CLAUDE_MEM_HINDSIGHT_ENABLED: 'true' });
    const exporter = getHindsightExporter()!;
    expect(exporter.baseUrl).toBe(BASE_URL);
    expect(exporter.bankId).toBe(BANK_ID);
    expect(getHindsightExporter()).toBe(exporter);

    mockSettings({ CLAUDE_MEM_HINDSIGHT_ENABLED: 'true', CLAUDE_MEM_HINDSIGHT_BANK_ID: 'other-bank' });
    expect(getHindsightExporter()).not.toBe(exporter);

    mockSettings({ CLAUDE_MEM_HINDSIGHT_ENABLED: 'true' });
    fetchSpy.mockImplementation(async () => json({ detail: 'unauthorized' }, 401));
    expect(notifyHindsight(input)).toBeUndefined(); // synchronous: capture never waits on Hindsight
    await getHindsightExporter()!.idle();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('skips excluded projects without calling Hindsight', () => {
    mockSettings({ CLAUDE_MEM_HINDSIGHT_ENABLED: 'true' });
    notifyHindsight({ ...input, project: OBSERVER_SESSIONS_PROJECT });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
