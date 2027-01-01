import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWorkStateRecoverCli } from '../../src/services/recovery/cli.js';
import { RECOVERY_TOOL_STATUSES, WORK_STATE_RECOVERY_SKIP_LABELS } from '../../src/services/recovery/types.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-mem-pr002-cli-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function createHostDb(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.run('CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, parent_id TEXT, fork_session_id TEXT, time_created INTEGER NOT NULL)');
    db.run('CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL)');
    db.run('CREATE TABLE session_part (message_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL)');

    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run('ses_cli', '/workspace/cli-proj', null, null, 1_700_000_000_000);
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run('msg_cli', 'ses_cli', 'assistant', 1_700_000_001_000, '{}');
    db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
      'msg_cli',
      1,
      'tool',
      JSON.stringify({
        type: 'tool',
        tool: 'claude_mem_work_state_write',
        time: { ran: 1_700_000_002_000 },
        state: {
          status: 'error',
          input: {
            list: 'sprint',
            fields: { task: 'cli-task', status: 'todo' },
          },
        },
      }),
    );
  } finally {
    db.close();
  }
}

describe('runWorkStateRecoverCli', () => {
  test('prints_help_and_exits_zero', async () => {
    let out = '';
    let err = '';
    const code = await runWorkStateRecoverCli(['--help'], {
      stdout: s => { out += s + '\n'; },
      stderr: s => { err += s + '\n'; },
    });
    expect(code).toBe(0);
    expect(err).toBe('');
    expect(out).toContain('work-state recover');
    expect(out).toContain('opencode');
  });

  test('rejects_missing_or_unknown_source_and_invalid_limit', async () => {
    let err1 = '';
    const c1 = await runWorkStateRecoverCli(['--from', 'unknown'], {
      stderr: s => { err1 += s + '\n'; },
    });
    expect(c1).toBe(1);
    expect(err1).toContain('Unknown recovery source');

    let err2 = '';
    const c2 = await runWorkStateRecoverCli(['--from', 'opencode', '--limit', '0'], {
      stderr: s => { err2 += s + '\n'; },
    });
    expect(c2).toBe(1);
    expect(err2).toContain('--limit');
  });

  test('outputs_valid_json_report_in_dry_run_and_apply_modes', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_RUNTIME: 'worker', CLAUDE_MEM_WORKER_URL: '' }));
    createHostDb(hostDb);

    let dryOut = '';
    const dryCode = await runWorkStateRecoverCli(
      ['--from', 'opencode', '--db', hostDb, '--project', 'cli-proj', '--json'],
      {
        stdout: s => { dryOut += s + '\n'; },
        dbPath: localDb,
        settingsPath,
      },
    );
    expect(dryCode).toBe(0);
    const dryJson = JSON.parse(dryOut);
    expect(dryJson.mode).toBe('dry-run');
    expect(dryJson.totals).toEqual({ candidates: 1, planned: 1, applied: 0, skipped: 0 });
    expect(dryJson.spendScope).toEqual({ inferenceCalls: 0, httpRequests: 0 });

    let applyOut = '';
    const applyCode = await runWorkStateRecoverCli(
      ['--from', 'opencode', '--db', hostDb, '--project', 'cli-proj', '--apply', '--proof'],
      {
        stdout: s => { applyOut += s + '\n'; },
        dbPath: localDb,
        settingsPath,
      },
    );
    expect(applyCode).toBe(0);
    expect(applyOut).toContain('"entryId":');
    expect(applyOut).toContain('Applied 1');
  });

  test('since_and_until_include_the_whole_local_day_they_name', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_RUNTIME: 'worker', CLAUDE_MEM_WORKER_URL: '' }));
    createHostDb(hostDb); // the call ran at 2023-11-14T22:13:22Z, which is November 15 in Tokyo
    const previousTZ = process.env.TZ;
    process.env.TZ = 'Asia/Tokyo';
    try {
      const recover = async (...range: string[]) => {
        let out = '';
        const code = await runWorkStateRecoverCli(['--from', 'opencode', '--db', hostDb, '--project', 'cli-proj', '--json', ...range],
          { stdout: s => { out += s; }, stderr: s => { out += s; }, dbPath: join(dir, 'claude-mem.db'), settingsPath });
        return code === 0 ? JSON.parse(out).totals.planned : out;
      };
      expect(await recover('--since', '2023-11-15', '--until', '2023-11-15')).toBe(1);
      expect(await recover('--until', '2023-11-14')).toBe(0);
      expect(await recover('--since', '2024')).toBe(0);
      expect(await recover('--since', '1700000002000', '--until', '2023-11-14T22:13:22Z')).toBe(1);
      expect(await recover('--until', 'yesterday')).toContain('--until must be');
    } finally {
      if (previousTZ === undefined) delete process.env.TZ;
      else process.env.TZ = previousTZ;
    }
  });

  test('prints_skip_reasons_with_their_labels_in_text_output', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_RUNTIME: 'worker', CLAUDE_MEM_WORKER_URL: '' }));
    createHostDb(hostDb);
    const db = new Database(hostDb);
    try {
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_cli',
        2,
        'tool',
        JSON.stringify({ type: 'tool', tool: 'execute', state: { status: 'error', input: { code: 'run()' } } }),
      );
    } finally {
      db.close();
    }

    let out = '';
    const code = await runWorkStateRecoverCli(
      ['--from', 'opencode', '--db', hostDb, '--project', 'cli-proj'],
      { stdout: s => { out += s + '\n'; }, dbPath: localDb, settingsPath },
    );
    expect(code).toBe(0);
    expect(out).toContain(`${WORK_STATE_RECOVERY_SKIP_LABELS.codemode_execute_unsupported}: 1`);
    expect(out).not.toContain('codemode_execute_unsupported=');
  });

  test('blocks_apply_when_remote_server_runtime_configured', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_RUNTIME: 'server', CLAUDE_MEM_WORKER_URL: 'https://example.invalid' }));
    createHostDb(hostDb);

    let err = '';
    const code = await runWorkStateRecoverCli(
      ['--from', 'opencode', '--db', hostDb, '--apply'],
      {
        stderr: s => { err += s + '\n'; },
        dbPath: localDb,
        settingsPath,
      },
    );
    expect(code).toBe(1);
    expect(err).toContain('local SQLite');
  });

  test('accepts every exported recovery tool status and all, and names the list on a bad value', async () => {
    const dir = createTempDir();
    const hostDb = join(dir, 'opencode.db');
    const localDb = join(dir, 'claude-mem.db');
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_RUNTIME: 'worker', CLAUDE_MEM_WORKER_URL: '' }));
    createHostDb(hostDb);

    for (const status of [...RECOVERY_TOOL_STATUSES, 'all']) {
      let err = '';
      const code = await runWorkStateRecoverCli(
        ['--from', 'opencode', '--db', hostDb, '--status', status, '--json'],
        { stdout: () => {}, stderr: s => { err += s + '\n'; }, dbPath: localDb, settingsPath },
      );
      expect({ status, code, err }).toEqual({ status, code: 0, err: '' });
    }

    let err = '';
    const code = await runWorkStateRecoverCli(
      ['--from', 'opencode', '--db', hostDb, '--status', 'bogus'],
      { stdout: () => {}, stderr: s => { err += s + '\n'; }, dbPath: localDb, settingsPath },
    );
    expect(code).toBe(1);
    expect(err).toContain(`Allowed: ${RECOVERY_TOOL_STATUSES.join(', ')}, all.`);
  });
});
