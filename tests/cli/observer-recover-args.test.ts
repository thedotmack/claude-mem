// SPDX-License-Identifier: Apache-2.0

import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { runObserverCommand } from '../../src/cli/observer-gaps.js';
import {
  DEFAULT_RECOVERY_MAX_PAID_SENDS,
  HARD_CAP_RECOVERY_MAX_PAID_SENDS,
} from '../../src/services/sqlite/observer-coverage.js';

const RECOVER_USAGE = 'Usage: claude-mem observer recover --session <id> [--platform <src>] [--from <prompt>] [--to <prompt>] [--max-paid-sends <N>] [--yes] [--json]';

interface RecordedRequest {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
}

async function runRecoverCli(
  args: string[],
  settingsPath: string,
  handler?: (req: RecordedRequest) => Response,
): Promise<{ code: number; stdout: string; stderr: string; requests: RecordedRequest[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const requests: RecordedRequest[] = [];
  const outSpy = spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  });
  const errSpy = spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr.push(String(chunk));
    return true;
  });
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    const recorded: RecordedRequest = { url, method, body };
    requests.push(recorded);
    if (handler) return handler(recorded);
    return new Response(JSON.stringify({ error: 'unexpected fetch' }), { status: 500 });
  }) as unknown as typeof fetch);

  try {
    const code = await runObserverCommand('recover', args, {
      settingsPath,
      workerBaseUrl: 'http://127.0.0.1:37777',
      pollIntervalMs: 1,
      pollTimeoutMs: 100,
    });
    return { code, stdout: stdout.join(''), stderr: stderr.join(''), requests };
  } finally {
    fetchSpy.mockRestore();
    outSpy.mockRestore();
    errSpy.mockRestore();
  }
}

describe('parseRecoverArgs', () => {
  // The public CLI tests also run on revisions where this parser is private.
  async function loadParser() {
    const observer = await import('../../src/cli/observer-gaps.js');
    if (!('parseRecoverArgs' in observer) || typeof observer.parseRecoverArgs !== 'function') {
      throw new Error('Parser tests require the parseRecoverArgs export.');
    }
    return observer.parseRecoverArgs;
  }

  it('parses space-separated and equals-form recovery arguments identically', async () => {
    const parseRecoverArgs = await loadParser();
    const spaced = parseRecoverArgs([
      '--session', 's1',
      '--platform', 'opencode',
      '--from', '10',
      '--to', '12',
      '--max-paid-sends', '1',
      '--yes',
      '--json',
    ]);
    const equals = parseRecoverArgs([
      '--session=s1',
      '--platform=opencode',
      '--from=10',
      '--to=12',
      '--max-paid-sends=1',
      '--yes',
      '--json',
    ]);
    const expected = {
      help: false as const,
      session: 's1',
      platform: 'opencode',
      fromPrompt: 10,
      toPrompt: 12,
      maxPaidSends: 1,
      yes: true,
      json: true,
    };
    expect(spaced).toEqual(expected);
    expect(equals).toEqual(expected);
  });

  it('preserves defaults, --source alias, boundary values, single-dash values, and trailing --', async () => {
    const parseRecoverArgs = await loadParser();
    expect(parseRecoverArgs(['--session', 's1'])).toEqual({
      help: false,
      session: 's1',
      platform: 'claude-code',
      yes: false,
      json: false,
    });

    expect(parseRecoverArgs(['--session', 's1', '--source', 'codex'])).toEqual({
      help: false,
      session: 's1',
      platform: 'codex',
      yes: false,
      json: false,
    });
    expect(parseRecoverArgs(['--session=s1', '--source=codex'])).toEqual({
      help: false,
      session: 's1',
      platform: 'codex',
      yes: false,
      json: false,
    });

    expect(parseRecoverArgs([
      '--session', 'x'.repeat(200),
      '--platform', 'p'.repeat(64),
      '--from', '0',
      '--to', '0',
      '--max-paid-sends', String(HARD_CAP_RECOVERY_MAX_PAID_SENDS),
      '--yes',
      '--yes',
      '--json',
      '--json',
      '--',
    ])).toEqual({
      help: false,
      session: 'x'.repeat(200),
      platform: 'p'.repeat(64),
      fromPrompt: 0,
      toPrompt: 0,
      maxPaidSends: HARD_CAP_RECOVERY_MAX_PAID_SENDS,
      yes: true,
      json: true,
    });

    expect(parseRecoverArgs(['--session', '-sess-1', '--platform', '-custom'])).toEqual({
      help: false,
      session: '-sess-1',
      platform: '-custom',
      yes: false,
      json: false,
    });
    expect(parseRecoverArgs(['--session=--custom'])).toEqual({
      help: false,
      session: '--custom',
      platform: 'claude-code',
      yes: false,
      json: false,
    });
  });

  it('returns help=true for --help and -h without requiring --session or validating option values', async () => {
    const parseRecoverArgs = await loadParser();
    for (const args of [
      ['--help'],
      ['-h'],
      ['--yes', '--help'],
      ['--session', 's1', '--from=abc', '-h'],
    ]) {
      expect(parseRecoverArgs(args), args.join(' ')).toEqual({ help: true });
    }
  });

  for (const [args, message] of [
    [[], 'Missing required flag --session <id>.'],
    [['--yes'], 'Missing required flag --session <id>.'],
    [['--session'], 'Option --session needs a value.'],
    [['--session', '--yes'], 'Option --session needs a value.'],
    [['--session', '-h'], 'Option --session needs a value.'],
    [['--session', '--'], 'Option --session needs a value.'],
    [['--session', 's1', '--platform'], 'Option --platform needs a value.'],
    [['--session', 's1', '--platform', '--yes'], 'Option --platform needs a value.'],
    [['--session', 's1', '--source'], 'Option --source needs a value.'],
    [['--session', 's1', '--from'], 'Option --from needs a value.'],
    [['--session', 's1', '--from', '--to', '5'], 'Option --from needs a value.'],
    [['--session', 's1', '--to'], 'Option --to needs a value.'],
    [['--session', 's1', '--max-paid-sends'], 'Option --max-paid-sends needs a value.'],
    [['--session='], 'Invalid --session value ""'],
    [['--session', ''], 'Invalid --session value ""'],
    [['--session', 'x'.repeat(201)], 'Invalid --session value'],
    [['--session', 's1', '--platform='], 'Invalid --platform value ""'],
    [['--session', 's1', '--source='], 'Invalid --source value ""'],
    [['--session', 's1', '--platform', 'p'.repeat(65)], 'Invalid --platform value'],
    [['--session', 's1', '--max-paid-sends', '0'], 'Invalid --max-paid-sends value "0"'],
    [['--session', 's1', '--max-paid-sends=0'], 'Invalid --max-paid-sends value "0"'],
    [['--session', 's1', '--max-paid-sends', '-1'], 'Invalid --max-paid-sends value "-1"'],
    [['--session', 's1', '--max-paid-sends', String(HARD_CAP_RECOVERY_MAX_PAID_SENDS + 1)], `Invalid --max-paid-sends value "${HARD_CAP_RECOVERY_MAX_PAID_SENDS + 1}"`],
    [['--session', 's1', '--max-paid-sends', '1.5'], 'Invalid --max-paid-sends value "1.5"'],
    [['--session', 's1', '--max-paid-sends=abc'], 'Invalid --max-paid-sends value "abc"'],
    [['--session', 's1', '--max-paid-sends='], 'Invalid --max-paid-sends value ""'],
    [['--session', 's1', '--max-paid-sends', ' 2 '], 'Invalid --max-paid-sends value " 2 "'],
    [['--session', 's1', '--from', 'abc'], 'Invalid --from value "abc"'],
    [['--session', 's1', '--from', '-1'], 'Invalid --from value "-1"'],
    [['--session', 's1', '--from', '1.5'], 'Invalid --from value "1.5"'],
    [['--session', 's1', '--from', '1e2'], 'Invalid --from value "1e2"'],
    [['--session', 's1', '--from', '9007199254740992'], 'Invalid --from value "9007199254740992"'],
    [['--session', 's1', '--from='], 'Invalid --from value ""'],
    [['--session', 's1', '--to', 'abc'], 'Invalid --to value "abc"'],
    [['--session', 's1', '--to', '-1'], 'Invalid --to value "-1"'],
    [['--session', 's1', '--to', '2.5'], 'Invalid --to value "2.5"'],
    [['--session', 's1', '--to='], 'Invalid --to value ""'],
    [['--session', 's1', '--from', '12', '--to', '10'], 'cannot be greater than --to'],
    [['--session', 's1', '--session=s2'], 'Option --session is given more than once.'],
    [['--session', 's1', '--from=1', '--from=2'], 'Option --from is given more than once.'],
    [['--session', 's1', '--to=2', '--to=3'], 'Option --to is given more than once.'],
    [['--session', 's1', '--max-paid-sends=1', '--max-paid-sends=2'], 'Option --max-paid-sends is given more than once.'],
    [['--session', 's1', '--platform', 'opencode', '--platform=codex'], 'Option --platform is given more than once.'],
    [['--session', 's1', '--platform', 'opencode', '--source', 'codex'], 'Option --source cannot be combined with --platform.'],
    [['--session', 's1', '--source', 'opencode', '--platform', 'codex'], 'Option --platform cannot be combined with --source.'],
    [['--session', 's1', '--typo'], 'Unknown option: --typo'],
    [['--session', 's1', '--typo=1'], 'Unknown option: --typo'],
    [['--session', 's1', '-x'], 'Unknown option: -x'],
    [['--session', 's1', '--yes=true'], 'Option --yes takes no value.'],
    [['--session', 's1', '--yes=false'], 'Option --yes takes no value.'],
    [['--session', 's1', '--json=true'], 'Option --json takes no value.'],
    [['--session', 's1', '--help=1'], 'Option --help takes no value.'],
    [['--session', 's1', 'extra'], 'Unexpected argument: extra'],
    [['--session', 's1', '--', 'extra'], 'Unexpected argument: extra'],
  ] as Array<[string[], string]>) {
    const label = args.map((a) => (a.length > 20 ? `${a.slice(0, 12)}...(${a.length})` : a)).join(' ') || '(empty)';
    it(`throws for ${label}`, async () => {
      const parseRecoverArgs = await loadParser();
      expect(() => parseRecoverArgs(args)).toThrow(message);
    });
  }
});

describe('runObserverCommand("recover", ...)', () => {
  let dir: string;
  let settingsPath: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'observer-recover-args-'));
    settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, '{}');
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const mockWorker = (req: RecordedRequest): Response => {
    if (req.url.endsWith('/api/observer/recovery/preview')) {
      return new Response(JSON.stringify({
        version: 1,
        platformSource: String(req.body?.platform ?? 'claude-code'),
        contentSessionId: String(req.body?.session ?? ''),
        project: 'proj-a',
        promptRange: { min: req.body?.fromPrompt ?? 1, max: req.body?.toPrompt ?? 1 },
        counts: { committed: 0, pending: 0, policy_skipped: 0, source_incomplete: 0, unobserved_gap: 1, boundary_missing: 0 },
        candidateCount: 1,
        candidateIds: [1],
        toolNames: ['Read'],
        estimatedPaidSends: { min: 1, max: 1 },
        boundary: { firstPromptNumber: 1, priorSummaryId: null, priorObservationIds: [] },
        maxPaidSends: Number(req.body?.maxPaidSends ?? DEFAULT_RECOVERY_MAX_PAID_SENDS),
        previewToken: 'a'.repeat(64),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (req.url.endsWith('/api/observer/recovery/start')) {
      return new Response(JSON.stringify({
        runId: 'run-1',
        platformSource: String(req.body?.platform ?? 'claude-code'),
        contentSessionId: String(req.body?.session ?? ''),
        status: 'completed',
        maxPaidSends: Number(req.body?.maxPaidSends ?? DEFAULT_RECOVERY_MAX_PAID_SENDS),
        paidSends: 1,
        candidates: 1,
        observed: 1,
        alreadyCommitted: 0,
        failed: 0,
        remainingGap: 0,
        startedAtMs: 1_700_000_000_000,
        finishedAtMs: 1_700_000_000_050,
      }), { status: 202, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ error: 'unexpected route' }), { status: 404 });
  };

  it('previews the same bounds, platform and send cap for equals-form and spaced flags', async () => {
    const previewEquals = await runRecoverCli(
      ['--session=s1', '--source=opencode', '--max-paid-sends=1', '--from=10', '--to=12', '--json'],
      settingsPath,
      mockWorker,
    );
    expect(previewEquals.code).toBe(0);
    expect(previewEquals.stderr).toBe('');
    expect(previewEquals.requests).toHaveLength(1);
    expect(previewEquals.requests[0].url).toBe('http://127.0.0.1:37777/api/observer/recovery/preview');
    expect(previewEquals.requests[0].body).toEqual({
      session: 's1',
      platform: 'opencode',
      fromPrompt: 10,
      toPrompt: 12,
      maxPaidSends: 1,
    });
    expect(JSON.parse(previewEquals.stdout).maxPaidSends).toBe(1);

    const previewSpaced = await runRecoverCli(
      ['--session', 's1', '--platform', 'opencode', '--max-paid-sends', '1', '--from', '10', '--to', '12', '--json'],
      settingsPath,
      mockWorker,
    );
    expect(previewSpaced.code).toBe(0);
    expect(previewSpaced.requests[0].body).toEqual(previewEquals.requests[0].body);
  });

  it('forwards equals-form bounds and send cap to preview and start with a space-separated session', async () => {
    const started = await runRecoverCli(
      ['--session', 's1', '--max-paid-sends=1', '--from=10', '--to=12', '--yes', '--json'],
      settingsPath,
      mockWorker,
    );
    expect(started.code).toBe(0);
    expect(started.stderr).toBe('');
    expect(started.requests).toHaveLength(2);
    expect(started.requests[0].url).toBe('http://127.0.0.1:37777/api/observer/recovery/preview');
    expect(started.requests[0].body).toEqual({
      session: 's1',
      platform: 'claude-code',
      fromPrompt: 10,
      toPrompt: 12,
      maxPaidSends: 1,
    });
    expect(started.requests[1].url).toBe('http://127.0.0.1:37777/api/observer/recovery/start');
    expect(started.requests[1].body).toEqual({
      session: 's1',
      platform: 'claude-code',
      fromPrompt: 10,
      toPrompt: 12,
      maxPaidSends: 1,
      previewToken: 'a'.repeat(64),
    });
  });

  it('uses the default send cap when --max-paid-sends is omitted', async () => {
    const defaultCap = await runRecoverCli(['--session', 's1', '--json'], settingsPath, mockWorker);
    expect(defaultCap.code).toBe(0);
    expect(defaultCap.requests).toHaveLength(1);
    expect(defaultCap.requests[0].body).toEqual({
      session: 's1',
      platform: 'claude-code',
      maxPaidSends: DEFAULT_RECOVERY_MAX_PAID_SENDS,
    });
  });

  for (const args of [['--help'], ['-h'], ['--yes', '--help']]) {
    it(`prints usage and exits 0 without contacting the worker for ${args.join(' ')}`, async () => {
      const run = await runRecoverCli(args, settingsPath);
      expect(run.code, args.join(' ')).toBe(0);
      expect(run.stderr, args.join(' ')).toBe('');
      expect(run.stdout, args.join(' ')).toBe(`${RECOVER_USAGE}\n`);
      expect(run.requests, args.join(' ')).toHaveLength(0);
    });
  }

  for (const [args, message] of [
    [['--session', 's1', '--max-paid-sends', '0', '--yes'], 'Invalid --max-paid-sends value "0"'],
    [['--session', 's1', '--max-paid-sends=51', '--yes'], 'Invalid --max-paid-sends value "51"'],
    [['--session', 's1', '--from', 'abc', '--typo', '--yes'], 'Unknown option: --typo'],
    [['--session', 's1', '--from', 'abc', '--yes'], 'Invalid --from value "abc"'],
    [['--session', '--yes'], 'Option --session needs a value.'],
    [['--session', 's1', '--from=12', '--to=10', '--yes'], 'cannot be greater than --to'],
    [['--session', 's1', '--max-paid-sends=1', '--max-paid-sends=2', '--yes'], 'Option --max-paid-sends is given more than once.'],
    [['--yes'], 'Missing required flag --session <id>.'],
  ] as Array<[string[], string]>) {
    it(`rejects ${args.join(' ')} with usage before contacting the worker`, async () => {
      const run = await runRecoverCli(args, settingsPath);
      expect(run.requests, args.join(' ')).toHaveLength(0);
      expect(run.code, args.join(' ')).toBe(1);
      expect(run.stdout, args.join(' ')).toBe('');
      expect(run.stderr, args.join(' ')).toContain(message);
      expect(run.stderr, args.join(' ')).toContain(RECOVER_USAGE);
    });
  }
});
