// SPDX-License-Identifier: Apache-2.0

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { runObserverCommand } from '../../src/cli/observer-gaps.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { upsertToolUse } from '../../src/services/sqlite/tool-uses.js';

/** Run `claude-mem observer gaps ...` and return its exit code and both output streams. */
async function observerGaps(args: string[], dbPath: string, settingsPath: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const writeOut = process.stdout.write;
  const writeErr = process.stderr.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { stdout.push(String(chunk)); return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => { stderr.push(String(chunk)); return true; }) as typeof process.stderr.write;
  try {
    const code = await runObserverCommand('gaps', args, { dbPath, settingsPath });
    return { code, stdout: stdout.join(''), stderr: stderr.join('') };
  } finally {
    process.stdout.write = writeOut;
    process.stderr.write = writeErr;
  }
}

function seedGaps(dbPath: string, rows: Array<[toolUseId: string, contentSessionId: string, project: string, createdAtEpoch: number]>): void {
  const store = new SessionStore(dbPath);
  try {
    for (const [toolUseId, contentSessionId, project, createdAtEpoch] of rows) {
      upsertToolUse(store.db, {
        toolUseId, contentSessionId, project, platformSource: 'claude-code', toolName: 'Edit',
        toolInput: '{"file_path":"a.ts"}', toolResponse: 'ok', promptNumber: 1, createdAtEpoch,
      });
    }
  } finally {
    store.close();
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

it('reads --flag=value and refuses an unknown flag or a non-number instead of reporting every gap unfiltered', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'observer-gaps-args-'));
  try {
    const dbPath = join(dir, 'claude-mem.db');
    const settingsPath = join(dir, 'settings.json');
    const lastWeek = Date.now() - 7 * DAY_MS;
    seedGaps(dbPath, [['tu-a', 'sess-a', 'proj-a', lastWeek], ['tu-b', 'sess-b', 'proj-b', lastWeek]]);

    // The space-separated spelling works as before.
    const spaced = await observerGaps(['--json', '--project', 'proj-a', '--limit', '5'], dbPath, settingsPath);
    expect(spaced.code).toBe(0);
    const report = JSON.parse(spaced.stdout);
    expect(report.totalGapCount).toBe(1);
    expect(report.sessions.map((s: { project: string }) => s.project)).toEqual(['proj-a']);

    const equals = await observerGaps(['--json', '--project=proj-a', '--limit=5'], dbPath, settingsPath);
    expect(equals.code).toBe(0);
    expect(JSON.parse(equals.stdout)).toEqual(report);

    for (const [args, message] of [
      [['--since-ms', '2026-12-01'], 'Invalid --since-ms value "2026-12-01"'],
      [['--limit', 'ten'], 'Invalid --limit value "ten"'],
      [['--limit', '0'], 'Invalid --limit value "0"'],
      [['--projet', 'proj-a'], '--projet'],
      [['--project'], '--project'],
    ] as Array<[string[], string]>) {
      const run = await observerGaps(['--json', ...args], dbPath, settingsPath);
      expect(run.code, args.join(' ')).toBe(1);
      expect(run.stdout, args.join(' ')).toBe('');
      expect(run.stderr).toContain(message);
      expect(run.stderr).toContain('Usage: claude-mem observer gaps');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('takes the value after --project verbatim, so a project named -repo is filtered as on main', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'observer-gaps-args-'));
  try {
    const dbPath = join(dir, 'claude-mem.db');
    const settingsPath = join(dir, 'settings.json');
    const lastWeek = Date.now() - 7 * DAY_MS;
    seedGaps(dbPath, [['tu-dash', 'sess-dash', '-repo', lastWeek], ['tu-b', 'sess-b', 'proj-b', lastWeek]]);

    for (const args of [['--project', '-repo'], ['--project=-repo']]) {
      const run = await observerGaps(['--json', ...args], dbPath, settingsPath);
      expect(run.stderr, args.join(' ')).toBe('');
      expect(run.code, args.join(' ')).toBe(0);
      const report = JSON.parse(run.stdout);
      expect(report.totalGapCount).toBe(1);
      expect(report.sessions.map((s: { contentSessionId: string; project: string }) => [s.contentSessionId, s.project])).toEqual([['sess-dash', '-repo']]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('refuses every value GET /api/observer/gaps answers 400 for, printing no report', () => {
  let dir: string;
  let dbPath: string;
  let settingsPath: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'observer-gaps-args-'));
    dbPath = join(dir, 'claude-mem.db');
    settingsPath = join(dir, 'settings.json');
    seedGaps(dbPath, [['tu-a', 'sess-a', 'proj-a', Date.now() - 7 * DAY_MS]]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  for (const [args, message] of [
    [['--project='], 'Invalid --project value ""'],
    [['--project', ''], 'Invalid --project value ""'],
    [['--source='], 'Invalid --source value ""'],
    [['--session', ''], 'Invalid --session value ""'],
    [['--source', 's'.repeat(65)], 'Invalid --source value'],
    [['--project', 'p'.repeat(513)], 'Invalid --project value'],
    [['--session', 'x'.repeat(201)], 'Invalid --session value'],
    [['--limit', '501'], 'Invalid --limit value "501"'],
    [['--limit', '1.5'], 'Invalid --limit value "1.5"'],
    [['--limit='], 'Invalid --limit value ""'],
    [['--since-ms', '1.5'], 'Invalid --since-ms value "1.5"'],
    [['--since-ms', '-1'], 'Invalid --since-ms value "-1"'],
    [['--since-ms', '9007199254740992'], 'Invalid --since-ms value "9007199254740992"'],
    [['--limit=0', '--limit=2'], 'Option --limit is given more than once'],
    [['--project', 'proj-a', '--project=proj-b'], 'Option --project is given more than once'],
    [['--bogus'], 'Unknown option: --bogus'],
    [['--bogus=1'], 'Unknown option: --bogus'],
    [['--json=true'], 'Option --json takes no value'],
    [['proj-a'], 'Unexpected argument: proj-a'],
    [['--limit'], 'Option --limit needs a value'],
  ] as Array<[string[], string]>) {
    const label = args.map((a) => (a.length > 20 ? `${a.slice(0, 12)}…(${a.length})` : a)).join(' ');
    it(`exits 1 for ${label}`, async () => {
      const run = await observerGaps(['--json', ...args], dbPath, settingsPath);
      expect(run.code).toBe(1);
      expect(run.stdout).toBe('');
      expect(run.stderr).toContain(message);
      expect(run.stderr).toContain('Usage: claude-mem observer gaps');
    });
  }

  it('still filters with the largest values the route accepts', async () => {
    const max = await observerGaps(['--json', '--source', 's'.repeat(64), '--project', 'p'.repeat(512), '--limit', '500', '--since-ms', '9007199254740991'], dbPath, settingsPath);
    expect(max.code).toBe(0);
    expect(JSON.parse(max.stdout).totalGapCount).toBe(0);
  });
});

it('filters a normal call by project, time and limit exactly as before, in both spellings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'observer-gaps-args-'));
  try {
    const dbPath = join(dir, 'claude-mem.db');
    const settingsPath = join(dir, 'settings.json');
    const now = Date.now();
    seedGaps(dbPath, [
      ['tu-old', 'sess-old', 'proj-a', now - 30 * DAY_MS],
      ['tu-a1', 'sess-a1', 'proj-a', now - 3 * DAY_MS],
      ['tu-a2', 'sess-a2', 'proj-a', now - 2 * DAY_MS],
      ['tu-a3', 'sess-a3', 'proj-a', now - 1 * DAY_MS],
      ['tu-b', 'sess-b', 'proj-b', now - 1 * DAY_MS],
    ]);
    const since = String(now - 10 * DAY_MS);

    const spaced = await observerGaps(['--project', 'proj-a', '--since-ms', since, '--limit', '2', '--json'], dbPath, settingsPath);
    expect(spaced.stderr).toBe('');
    expect(spaced.code).toBe(0);
    const report = JSON.parse(spaced.stdout);
    expect(report.totalGapCount).toBe(3);
    expect(report.truncated).toBe(true);
    expect(report.sessions).toHaveLength(2);
    for (const s of report.sessions) expect(s.project).toBe('proj-a');
    expect(report.sessions.map((s: { contentSessionId: string }) => s.contentSessionId)).not.toContain('sess-old');

    const equals = await observerGaps(['--project=proj-a', `--since-ms=${since}`, '--limit=2', '--json'], dbPath, settingsPath);
    expect(equals.code).toBe(0);
    expect(JSON.parse(equals.stdout)).toEqual(report);

    // A trailing end-of-options marker changes nothing, as on main; anything after it is refused.
    const trailing = await observerGaps(['--project', 'proj-a', '--since-ms', since, '--limit', '2', '--json', '--'], dbPath, settingsPath);
    expect(trailing.stderr).toBe('');
    expect(trailing.code).toBe(0);
    expect(JSON.parse(trailing.stdout)).toEqual(report);
    const afterMarker = await observerGaps(['--json', '--', 'proj-a'], dbPath, settingsPath);
    expect(afterMarker.code).toBe(1);
    expect(afterMarker.stdout).toBe('');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('prints the usage to stdout and exits 0 for --help and -h', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'observer-gaps-args-'));
  try {
    for (const flag of ['--help', '-h']) {
      const run = await observerGaps(['--json', flag], join(dir, 'claude-mem.db'), join(dir, 'settings.json'));
      expect(run.code, flag).toBe(0);
      expect(run.stderr, flag).toBe('');
      expect(run.stdout, flag).toBe('Usage: claude-mem observer gaps [--json] [--source <platform>] [--project <name>] [--session <id>] [--since-ms <epochMs>] [--limit <n>]\n');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
