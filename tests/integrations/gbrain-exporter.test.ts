import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GBRAIN_MAX_CONTENT_CHARS,
  GBRAIN_REQUEST_TIMEOUT_MS,
  GbrainExporter,
  buildGbrainObservationWrite,
  buildGbrainProjectWrite,
  classifyGbrainPut,
  gbrainCommandPlan,
  gbrainProjectSegment,
  gbrainPutArgs,
  stopTimedOutGbrain,
  gbrainRequestId,
  gbrainSlugSegment,
  getGbrainExporter,
  isGbrainPageSlug,
  loadOrCreateGbrainSourceId,
  normalizeGbrainBin,
  normalizeGbrainSlugPrefix,
  notifyGbrain,
  resetGbrainExporterForTests,
  setGbrainRunnerForTests,
  type GbrainObservationRecord,
  type GbrainRunRequest,
  type GbrainRunResult,
} from '../../src/services/integrations/GbrainExporter.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { OBSERVER_SESSIONS_PROJECT } from '../../src/shared/paths.js';
import { logger } from '../../src/utils/logger.js';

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

function record(overrides: Partial<GbrainObservationRecord> = {}): GbrainObservationRecord {
  return {
    observationId: 42,
    observation,
    project: 'claude-mem',
    memorySessionId: 'mem-session-1',
    createdAtEpoch: Date.UTC(2026, 9, 15, 12, 0, 0),
    ...overrides,
  };
}

function committed(): GbrainRunResult {
  return { exitCode: 0, stdout: JSON.stringify({ state: 'committed', status: 'created_or_updated' }), stderr: '' };
}

function coded(code: string, message: string, extra: Record<string, unknown> = {}): GbrainRunResult {
  return {
    exitCode: 1,
    stdout: JSON.stringify({ error: code, code, message, retryable: false, ...extra }),
    stderr: `Error [${code}]: ${message}\n`,
  };
}

function requestIdOf(call: GbrainRunRequest): string {
  return call.args[call.args.indexOf('--request-id') + 1];
}

function harness(responder: (call: GbrainRunRequest, n: number) => GbrainRunResult | Promise<GbrainRunResult>, options: Partial<ConstructorParameters<typeof GbrainExporter>[0]> = {}) {
  const sleeps: number[] = [];
  const calls: GbrainRunRequest[] = [];
  const run = async (call: GbrainRunRequest) => {
    calls.push(call);
    return responder(call, calls.length);
  };
  const exporter = new GbrainExporter({
    bin: 'gbrain',
    slugPrefix: 'claude-mem',
    sourceId: 'source-a',
    run,
    sleep: async ms => { sleeps.push(ms); },
    ...options,
  });
  return { exporter, calls, sleeps };
}

describe('gbrain command and slug', () => {
  it('accepts a command name or an absolute path', () => {
    expect(normalizeGbrainBin('gbrain')).toBe('gbrain');
    expect(normalizeGbrainBin('  gbrain.exe  ')).toBe('gbrain.exe');
    expect(normalizeGbrainBin('/usr/local/bin/gbrain')).toBe('/usr/local/bin/gbrain');
    expect(normalizeGbrainBin('C:\\Tools\\gbrain.exe')).toBe('C:\\Tools\\gbrain.exe');
  });

  it('rejects relative paths and shell syntax', () => {
    expect(normalizeGbrainBin('')).toBeNull();
    expect(normalizeGbrainBin('./gbrain')).toBeNull();
    expect(normalizeGbrainBin('../gbrain')).toBeNull();
    expect(normalizeGbrainBin('gbrain; rm -rf /')).toBeNull();
    expect(normalizeGbrainBin('/tmp/a b/gbrain')).toBe('/tmp/a b/gbrain');
    expect(normalizeGbrainBin('/tmp/gbrain && true')).toBeNull();
  });

  it('accepts a slug prefix and rejects a hostile one', () => {
    expect(normalizeGbrainSlugPrefix('claude-mem')).toBe('claude-mem');
    expect(normalizeGbrainSlugPrefix('/notes/claude-mem/')).toBe('notes/claude-mem');
    expect(normalizeGbrainSlugPrefix('')).toBeNull();
    expect(normalizeGbrainSlugPrefix('../etc')).toBeNull();
    expect(normalizeGbrainSlugPrefix('has space')).toBeNull();
    expect(normalizeGbrainSlugPrefix('.hidden')).toBeNull();
  });

  it('folds a project name into one slug segment', () => {
    expect(gbrainSlugSegment('My Weird/Project:Name')).toBe('my-weird-project-name');
    expect(gbrainSlugSegment('../etc')).toBe('etc');
    expect(gbrainSlugSegment('...')).toBe('unknown');
    expect(gbrainSlugSegment('v1.0.0')).toBe('v1.0.0');
  });
});

describe('gbrain page mapping', () => {
  it('builds a note with the narrative, facts, files, concepts, and a project wikilink', () => {
    const page = buildGbrainObservationWrite(record(), 'source-a', 'claude-mem');
    expect(page.slug).toBe('claude-mem/obs/source-a/42');
    expect(isGbrainPageSlug(page.slug)).toBe(true);
    expect(page.markdown).toContain('type: note');
    expect(page.markdown).toContain('title: "Fixed retry loop"');
    expect(page.markdown).toContain('# Fixed retry loop');
    expect(page.markdown).toContain('Backoff never reset');
    expect(page.markdown).toContain('First paragraph.');
    expect(page.markdown).toContain('## Facts\n\n- Reset happens on success\n- Cap is 60s');
    expect(page.markdown).toContain('Files read: src/a.ts');
    expect(page.markdown).toContain('Files modified: src/b.ts, src/c.ts');
    expect(page.markdown).toContain('Concepts: retry, how-it-works');
    expect(page.markdown).toContain('Observation 42 · bugfix · claude-mem · mem-session-1 · 2026-10-15T12:00:00.000Z');
    expect(page.markdown).toContain(`[[claude-mem/projects/${gbrainProjectSegment('claude-mem')}]]`);
    expect(page.markdown).not.toContain('\nsource:');
    expect(page.reason).toBe('claude-mem observation 42');
  });

  it('writes long facts and file paths whole', () => {
    const fact = `The cutover order is ${'drain the queue, then '.repeat(25)}flip DNS last.`;
    const file = `services/${'deeply/nested/'.repeat(20)}handler.ts`;
    const write = buildGbrainObservationWrite(record({
      observation: { ...observation, facts: [fact], files_read: [file], files_modified: [file] },
    }), 'source-a', 'claude-mem');
    expect(write.markdown).toContain(`- ${fact}\n`);
    expect(write.markdown).toContain(`Files read: ${file}\n`);
    expect(write.markdown).toContain(`Files modified: ${file}\n`);
  });

  it('keeps the same slug and request id across repeats', () => {
    const first = buildGbrainObservationWrite(record(), 'source-a', 'claude-mem');
    const second = buildGbrainObservationWrite(record(), 'source-a', 'claude-mem');
    expect(second.slug).toBe(first.slug);
    expect(second.requestId).toBe(first.requestId);
    expect(first.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(gbrainRequestId(`gbrain-obs\0source-a\0${42}`)).toBe(first.requestId);
    const other = buildGbrainObservationWrite(record({ observationId: 43 }), 'source-a', 'claude-mem');
    expect(other.slug).not.toBe(first.slug);
    expect(other.requestId).not.toBe(first.requestId);
  });

  it('links a messy project name to one stable project page', () => {
    const page = buildGbrainObservationWrite(record({ project: 'My Weird/Project:Name' }), 'source-a', 'claude-mem');
    const hub = buildGbrainProjectWrite('My Weird/Project:Name', 'claude-mem');
    expect(page.markdown).toContain(`[[${hub.slug}]]`);
    expect(hub.slug).toBe(`claude-mem/projects/${gbrainProjectSegment('My Weird/Project:Name')}`);
    expect(gbrainProjectSegment('org/repo')).not.toBe(gbrainProjectSegment('org-repo'));
    expect(gbrainProjectSegment('org/repo')).toMatch(/^org-repo-[0-9a-f]{8}$/);
    const astral = `${'a'.repeat(70)}𠮷`;
    const astralSegment = gbrainProjectSegment(astral);
    expect(astralSegment.startsWith(`${astral}-`)).toBe(true);
    expect(isGbrainPageSlug(`claude-mem/projects/${astralSegment}`)).toBe(true);
    expect(buildGbrainProjectWrite('My Weird/Project:Name', 'claude-mem').requestId).toBe(hub.requestId);
    expect(page.markdown).toContain('My Weird/Project:Name');
  });

  it('falls back to the subtitle, then the observation id, for the title', () => {
    const subtitleOnly = buildGbrainObservationWrite(record({ observation: { ...observation, title: '' } }), 'source-a', 'claude-mem');
    expect(subtitleOnly.markdown).toContain('title: "Backoff never reset"');
    const bare = buildGbrainObservationWrite(record({
      observationId: 7,
      observation: { ...observation, title: '', subtitle: '', narrative: 'n' },
    }), 'source-a', 'claude-mem');
    expect(bare.markdown).toContain('title: "Observation #7"');
  });

  it('keeps the title valid when a character crosses the field limit', () => {
    const title = 'x'.repeat(399) + '𠮷';
    const page = buildGbrainObservationWrite(record({ observation: { ...observation, title } }), 'source-a', 'claude-mem');
    expect(page.markdown.isWellFormed()).toBe(true);
  });

  it('truncates a very long page and keeps the project link', () => {
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const input = record({
        observation: { ...observation, narrative: '𠮷'.repeat(GBRAIN_MAX_CONTENT_CHARS) },
      });
      for (const limit of [500, 501]) {
        const { markdown } = buildGbrainObservationWrite(input, 'source-a', 'claude-mem', limit);
        expect(markdown.length).toBeLessThanOrEqual(limit);
        expect(markdown.isWellFormed()).toBe(true);
        expect(markdown).toContain(`[[claude-mem/projects/${gbrainProjectSegment('claude-mem')}]]`);
      }
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('stops a timed-out Windows gbrain with taskkill and does not wait for it', () => {
    const calls: string[][] = [];
    let unref = false;
    stopTimedOutGbrain({ pid: 4242, kill: () => { throw new Error('direct kill'); } } as never, 'win32', ((command: string, args: string[]) => {
      calls.push([command, ...args]);
      return { on: () => undefined, unref: () => { unref = true; } };
    }) as never);
    expect(calls).toEqual([['taskkill', '/PID', '4242', '/T', '/F']]);
    expect(unref).toBe(true);
    let direct = false;
    stopTimedOutGbrain({ pid: 7, kill: () => { direct = true; } } as never, 'linux', (() => { throw new Error('taskkill'); }) as never);
    expect(direct).toBe(true);
  });

  it('logs a taskkill that cannot start instead of crashing the worker', () => {
    const errorSpy = spyOn(logger, 'error').mockImplementation(() => {});
    try {
      const killer = Object.assign(new EventEmitter(), { unref: () => {} });
      stopTimedOutGbrain({ pid: 4242 } as never, 'win32', (() => killer) as never);
      // An EventEmitter with no 'error' listener throws here, which is how the worker would go down.
      killer.emit('error', Object.assign(new Error('spawn taskkill ENOENT'), { code: 'ENOENT' }));
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('starts a Windows .cmd launcher through cmd.exe', () => {
    const wrapped = gbrainCommandPlan('C:\\Tools\\gbrain.cmd', ['put', 'claude-mem/obs/1'], 'win32', () => null);
    expect(wrapped.windowsVerbatimArguments).toBe(true);
    expect(wrapped.command.toLowerCase()).toMatch(/cmd\.exe$/);
    expect(wrapped.args).toContain('/c');
    const lookedUp = gbrainCommandPlan('gbrain', ['put', 'slug'], 'win32', () => 'C:\\npm\\gbrain.cmd');
    expect(lookedUp.windowsVerbatimArguments).toBe(true);
    expect(gbrainCommandPlan('gbrain', ['put', 'slug'], 'linux')).toEqual({
      command: 'gbrain',
      args: ['put', 'slug'],
      windowsVerbatimArguments: false,
    });
  });

  it('puts the page body on stdin and never passes --force', () => {
    const page = buildGbrainObservationWrite(record(), 'source-a', 'claude-mem');
    const args = gbrainPutArgs(page, true);
    expect(args.slice(0, 4)).toEqual(['put', page.slug, '--request-id', page.requestId]);
    expect(args).toContain('--content-origin');
    expect(args).toContain('--reason');
    expect(args).not.toContain('--force');
    expect(args).not.toContain('--expected-revision');
    expect(args.join(' ')).not.toContain('First paragraph');
    expect(gbrainPutArgs(page, false)).not.toContain('--content-origin');
  });
});

describe('gbrain put classification', () => {
  it('treats a committed exit and an already-present page as finished writes', () => {
    expect(classifyGbrainPut(committed()).kind).toBe('committed');
    expect(classifyGbrainPut(coded(
      'revision_required',
      'The page already exists; an expected revision is required.',
    )).kind).toBe('already_present');
    expect(classifyGbrainPut(coded(
      'idempotency_conflict',
      'This request_id was used for a different write; send a new one or omit it.',
    )).kind).toBe('already_present');
  });

  it('retries a timeout and a retryable error, and skips a validation error', () => {
    expect(classifyGbrainPut({ exitCode: null, stdout: '', stderr: '', timedOut: true })).toEqual({
      kind: 'retry',
      reason: `timed out after ${GBRAIN_REQUEST_TIMEOUT_MS}ms`,
    });
    const retryable = classifyGbrainPut({
      exitCode: 1,
      stdout: JSON.stringify({ code: 'database_locked', message: 'database is locked', retryable: true, retry_after_ms: 7000 }),
      stderr: '',
    });
    expect(retryable).toEqual({ kind: 'retry', reason: 'database_locked: database is locked', retryAfterMs: 7000 });
    expect(classifyGbrainPut(coded('invalid_params', 'Invalid page_slug: bad slug')).kind).toBe('skip');
  });

  it('disables the export when the command cannot be started', () => {
    expect(classifyGbrainPut({ exitCode: null, stdout: '', stderr: '', spawnCode: 'ENOENT' }).kind).toBe('disable');
  });
});

describe('gbrain exporter', () => {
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

  it('writes the project page first, then each observation, and reuses the project page', async () => {
    const { exporter, calls } = harness(() => committed());
    exporter.enqueue(record({ observationId: 1 }));
    exporter.enqueue(record({ observationId: 2, project: 'other' }));
    await exporter.idle();

    const slugs = calls.map(call => call.args[1]);
    expect(slugs).toEqual([
      `claude-mem/projects/${gbrainProjectSegment('claude-mem')}`,
      'claude-mem/obs/source-a/1',
      `claude-mem/projects/${gbrainProjectSegment('other')}`,
      'claude-mem/obs/source-a/2',
    ]);
    expect(calls.every(call => !call.args.includes('--force'))).toBe(true);
    expect(calls[1].stdin).toContain('Fixed retry loop');
    expect(calls[1].stdin).toContain(`[[claude-mem/projects/${gbrainProjectSegment('claude-mem')}]]`);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('retries a lost acknowledgement with the same request id and does not open a second page', async () => {
    const seen = new Map<string, string>();
    const { exporter, calls, sleeps } = harness(call => {
      if (!call.args[1].endsWith('/42')) return committed();
      const requestId = requestIdOf(call);
      if (!seen.has(call.args[1])) {
        seen.set(call.args[1], requestId);
        return { exitCode: null, stdout: '', stderr: '', timedOut: true };
      }
      expect(requestId).toBe(seen.get(call.args[1]));
      return committed();
    });
    exporter.enqueue(record());
    await exporter.idle();

    const observationCalls = calls.filter(call => call.args[1].endsWith('/42'));
    expect(observationCalls).toHaveLength(2);
    expect(requestIdOf(observationCalls[0])).toBe(requestIdOf(observationCalls[1]));
    expect(new Set(observationCalls.map(call => call.args[1])).size).toBe(1);
    expect(sleeps).toEqual([1000]);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(exporter.pending).toBe(0);
  });

  it('treats revision_required as the page already existing and does not retry or force', async () => {
    const { exporter, calls, sleeps } = harness(() => coded(
      'revision_required',
      'The page already exists; an expected revision is required.',
    ));
    exporter.enqueue(record());
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls.map(call => call.args[1])).toEqual([
      `claude-mem/projects/${gbrainProjectSegment('claude-mem')}`,
      'claude-mem/obs/source-a/42',
      'claude-mem/obs/source-a/42',
    ]);
    expect(requestIdOf(calls[1])).toBe(requestIdOf(calls[2]));
    expect(calls.every(call => !call.args.includes('--force'))).toBe(true);
    expect(sleeps).toEqual([]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('treats idempotency_conflict as finished and keeps the original request id', async () => {
    let observationAttempts = 0;
    const { exporter, calls } = harness(call => {
      if (!call.args[1].endsWith('/42')) return committed();
      observationAttempts += 1;
      return observationAttempts === 1
        ? committed()
        : coded('idempotency_conflict', 'This request_id was used for a different write; send a new one or omit it.');
    });
    exporter.enqueue(record());
    exporter.enqueue(record());
    await exporter.idle();

    const observationCalls = calls.filter(call => call.args[1].endsWith('/42'));
    expect(observationCalls).toHaveLength(2);
    expect(new Set(observationCalls.map(requestIdOf)).size).toBe(1);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('skips a validation error without retries and continues with the next observation', async () => {
    const { exporter, calls, sleeps } = harness(call => (
      call.args[1].endsWith('/42') ? coded('invalid_params', 'bad page') : committed()
    ));
    exporter.enqueue(record());
    exporter.enqueue(record({ observationId: 43 }));
    await exporter.idle();

    expect(calls.filter(call => call.args[1].endsWith('/42'))).toHaveLength(1);
    expect(calls.map(call => call.args[1])).toContain('claude-mem/obs/source-a/43');
    expect(sleeps).toEqual([]);
    expect(errorSpy.mock.calls[0][1]).toContain('observation skipped');
    expect(errorSpy.mock.calls[0][2]).toMatchObject({ observationId: 42 });
    expect(exporter.pending).toBe(0);
  });

  it('drops an observation after the retries are spent and exports the next one', async () => {
    const { exporter, calls, sleeps } = harness(call => (
      call.args[1].endsWith('/42')
        ? { exitCode: 1, stdout: JSON.stringify({ code: 'database_locked', message: 'database is locked', retryable: true, retry_after_ms: 7000 }), stderr: '' }
        : committed()
    ));
    exporter.enqueue(record());
    exporter.enqueue(record({ observationId: 43 }));
    await exporter.idle();

    expect(calls.filter(call => call.args[1].endsWith('/42'))).toHaveLength(1 + 5);
    expect(sleeps).toEqual([7000, 7000, 7000, 7000, 7000]);
    expect(calls.at(-1)?.args[1]).toBe('claude-mem/obs/source-a/43');
    expect(errorSpy.mock.calls.some(call => String(call[1]).includes('observation skipped'))).toBe(true);
    expect(exporter.pending).toBe(0);
  });

  it('omits optional flags after this gbrain rejects them, and keeps the request id', async () => {
    const { exporter, calls } = harness(call => (
      call.args[1].includes('/obs/') && call.args.includes('--content-origin')
        ? { exitCode: 2, stdout: '', stderr: "Error [unknown_flag]: unknown flag --content-origin for 'gbrain put'\n" }
        : committed()
    ));
    exporter.enqueue(record());
    exporter.enqueue(record({ observationId: 43 }));
    await exporter.idle();

    const withFlags = calls.filter(call => call.args.includes('--content-origin'));
    expect(withFlags.map(call => call.args[1])).toEqual([
      `claude-mem/projects/${gbrainProjectSegment('claude-mem')}`,
      'claude-mem/obs/source-a/42',
    ]);
    const firstObservation = calls.filter(call => call.args[1].endsWith('/42'));
    expect(firstObservation).toHaveLength(2);
    expect(requestIdOf(firstObservation[0])).toBe(requestIdOf(firstObservation[1]));
    expect(firstObservation[1].args).not.toContain('--content-origin');
    expect(calls.filter(call => call.args[1].endsWith('/43')).every(call => !call.args.includes('--content-origin'))).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('still writes the observation when the project page is refused', async () => {
    const { exporter, calls } = harness(call => (
      call.args[1].includes('/projects/') ? coded('invalid_params', 'bad project page') : committed()
    ));
    exporter.enqueue(record());
    await exporter.idle();

    expect(calls.map(call => call.args[1])).toEqual([
      `claude-mem/projects/${gbrainProjectSegment('claude-mem')}`,
      'claude-mem/obs/source-a/42',
    ]);
    expect(errorSpy.mock.calls[0][1]).toContain('project page was not written');
    expect(errorSpy.mock.calls.some(call => String(call[1]).includes('observation skipped'))).toBe(false);
  });

  it('disables itself when gbrain cannot be started, drops the queue, and warns afterwards', async () => {
    const { exporter, calls } = harness(() => ({ exitCode: null, stdout: '', stderr: '', spawnCode: 'ENOENT' }));
    exporter.enqueue(record({ observationId: 1 }));
    exporter.enqueue(record({ observationId: 2 }));
    await exporter.idle();
    exporter.enqueue(record({ observationId: 3 }));
    await exporter.idle();

    expect(calls).toHaveLength(1);
    expect(errorSpy.mock.calls[0][1]).toContain('disabled until the worker restarts');
    expect(errorSpy.mock.calls[0][2]).toMatchObject({ droppedObservationIds: [1, 2] });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][2]).toMatchObject({ observationId: 3 });
    expect(exporter.pending).toBe(0);
  });

  it('drops the oldest entry once the queue is full', async () => {
    const { exporter, calls } = harness(() => committed(), { maxQueue: 1 });
    exporter.enqueue(record({ observationId: 1 }));
    exporter.enqueue(record({ observationId: 2 }));
    exporter.enqueue(record({ observationId: 3 }));
    await exporter.idle();

    const observationSlugs = calls.map(call => call.args[1]).filter(slug => slug.includes('/obs/'));
    expect(observationSlugs).toEqual(['claude-mem/obs/source-a/1', 'claude-mem/obs/source-a/3']);
    expect(errorSpy.mock.calls[0][1]).toContain('queue full');
  });

  it('drains an observation enqueued while the previous write is finishing', async () => {
    let finish!: () => void;
    const first = new Promise<void>(resolve => { finish = resolve; });
    const exported: string[] = [];
    const run = async (call: GbrainRunRequest) => {
      exported.push(call.args[1]);
      if (exported.length === 1) await first;
      return committed();
    };
    const exporter = new GbrainExporter({ bin: 'gbrain', slugPrefix: 'claude-mem', sourceId: 'source-a', run });
    exporter.enqueue(record({ observationId: 1 }));
    finish();
    await Promise.resolve();
    exporter.enqueue(record({ observationId: 2 }));
    await exporter.idle();
    expect(exported.filter(slug => slug.includes('/obs/'))).toEqual([
      'claude-mem/obs/source-a/1',
      'claude-mem/obs/source-a/2',
    ]);
    expect(exporter.pending).toBe(0);
  });

  it('resolves a lazy source id once, on the first observation write', async () => {
    let resolved = 0;
    const { exporter, calls } = harness(() => committed(), { sourceId: () => `source-${++resolved}` });
    exporter.enqueue(record({ observationId: 1 }));
    exporter.enqueue(record({ observationId: 2 }));
    await exporter.idle();

    expect(resolved).toBe(1);
    expect(calls.map(call => call.args[1])).toContain('claude-mem/obs/source-1/1');
    expect(calls.map(call => call.args[1])).toContain('claude-mem/obs/source-1/2');
  });
});

describe('gbrain source id', () => {
  it('is created once and then reused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gbrain-source-id-'));
    try {
      const path = join(dir, 'nested', 'gbrain-export-source-id');
      const first = loadOrCreateGbrainSourceId(path);
      expect(first).toMatch(/^[0-9a-f-]{36}$/);
      expect(loadOrCreateGbrainSourceId(path)).toBe(first);
      expect(readFileSync(path, 'utf8').trim()).toBe(first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('gbrain settings', () => {
  let settingsSpy: ReturnType<typeof spyOn>;
  const calls: string[] = [];

  beforeEach(() => {
    resetGbrainExporterForTests();
    calls.length = 0;
    setGbrainRunnerForTests(async request => {
      calls.push(request.args[1]);
      return committed();
    });
    settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile');
  });

  afterEach(() => {
    settingsSpy.mockRestore();
    resetGbrainExporterForTests();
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

  it('is off by default and exports only the observations it is given', async () => {
    expect(SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_GBRAIN_ENABLED).toBe('false');
    mockSettings({});
    expect(getGbrainExporter()).toBeNull();
    notifyGbrain(input);
    expect(calls).toEqual([]);

    mockSettings({ CLAUDE_MEM_GBRAIN_ENABLED: 'true' });
    notifyGbrain(input);
    notifyGbrain({ ...input, observationIds: [43] });
    await getGbrainExporter()!.idle();
    expect(calls.filter(slug => slug.includes('/obs/'))).toEqual([
      expect.stringMatching(/\/obs\/[0-9a-f-]{36}\/42$/),
      expect.stringMatching(/\/obs\/[0-9a-f-]{36}\/43$/),
    ]);
  });

  it('is a no-op when enabled but the command or prefix is invalid', () => {
    const warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      mockSettings({ CLAUDE_MEM_GBRAIN_ENABLED: 'true', CLAUDE_MEM_GBRAIN_BIN: '../gbrain' });
      expect(getGbrainExporter()).toBeNull();
      mockSettings({ CLAUDE_MEM_GBRAIN_ENABLED: 'true', CLAUDE_MEM_GBRAIN_SLUG_PREFIX: 'has space' });
      expect(getGbrainExporter()).toBeNull();
      notifyGbrain(input);
      expect(calls).toEqual([]);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('returns one shared exporter per configuration and queues without awaiting gbrain', async () => {
    mockSettings({ CLAUDE_MEM_GBRAIN_ENABLED: 'true' });
    const exporter = getGbrainExporter()!;
    expect(exporter.bin).toBe('gbrain');
    expect(exporter.slugPrefix).toBe('claude-mem');
    expect(getGbrainExporter()).toBe(exporter);

    mockSettings({ CLAUDE_MEM_GBRAIN_ENABLED: 'true', CLAUDE_MEM_GBRAIN_SLUG_PREFIX: 'notes' });
    expect(getGbrainExporter()).not.toBe(exporter);

    mockSettings({ CLAUDE_MEM_GBRAIN_ENABLED: 'true' });
    expect(notifyGbrain(input)).toBeUndefined();
    await getGbrainExporter()!.idle();
    expect(calls.some(slug => slug.endsWith('/42'))).toBe(true);
  });

  it('skips excluded projects without calling gbrain', () => {
    mockSettings({ CLAUDE_MEM_GBRAIN_ENABLED: 'true' });
    notifyGbrain({ ...input, project: OBSERVER_SESSIONS_PROJECT });
    expect(calls).toEqual([]);
  });
});
