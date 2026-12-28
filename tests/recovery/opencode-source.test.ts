import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanOpenCodeWorkStateCalls } from '../../src/services/recovery/opencode-source.js';
import { getRecoverySource, listRecoverySourceIds } from '../../src/services/recovery/sources.js';
import { WORK_STATE_RECOVERY_SKIP_LABELS } from '../../src/services/recovery/types.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-mem-pr002-src-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function createV2Schema(db: Database): void {
  db.run(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY,
      directory TEXT NOT NULL,
      parent_id TEXT,
      fork_session_id TEXT,
      time_created INTEGER NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      time_created INTEGER NOT NULL,
      data TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE session_part (
      message_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      type TEXT NOT NULL,
      data TEXT NOT NULL
    )
  `);
}

function createV1Schema(db: Database): void {
  db.run(`
    CREATE TABLE session (
      id TEXT PRIMARY KEY,
      directory TEXT NOT NULL,
      parent_id TEXT
    )
  `);
  db.run(`
    CREATE TABLE message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      time_created INTEGER NOT NULL,
      data TEXT NOT NULL
    )
  `);
  db.run(`
    CREATE TABLE part (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      data TEXT NOT NULL
    )
  `);
}

describe('opencode-source & recovery registry', () => {
  test('registers_opencode_source_dynamically_and_defines_all_skip_labels', () => {
    expect(listRecoverySourceIds()).toContain('opencode');
    const src = getRecoverySource('opencode');
    expect(src?.id).toBe('opencode');
    for (const label of Object.values(WORK_STATE_RECOVERY_SKIP_LABELS)) {
      expect(label.trim().length).toBeGreaterThan(0);
    }
  });

  test('skips_codemode_execute_parts_and_counts_unrelated_tools_without_per_part_objects', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'opencode.db');
    const db = new Database(dbPath);
    try {
      createV2Schema(db);
      db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run(
        'ses_anon_01',
        '/workspace/demo-project',
        null,
        null,
        1_700_000_000_000,
      );
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run(
        'msg_anon_01',
        'ses_anon_01',
        'assistant',
        1_700_000_001_000,
        JSON.stringify({ content: [] }),
      );
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_anon_01',
        0,
        'tool',
        JSON.stringify({
          type: 'tool',
          tool: 'execute',
          time: { ran: 1_700_000_002_500 },
          state: {
            status: 'error',
            input: { code: 'await claude_mem.work_state_write({ list: "sprint", fields: { task: "t1", status: "todo" } });' },
          },
        }),
      );
      for (let i = 1; i <= 25; i++) {
        db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
          'msg_anon_01',
          i,
          'tool',
          JSON.stringify({
            type: 'tool',
            tool: 'bash',
            time: { ran: 1_700_000_002_500 + i },
            state: { status: 'completed', input: { command: 'ls' } },
          }),
        );
      }
    } finally {
      db.close();
    }

    const result = scanOpenCodeWorkStateCalls({ dbPath });
    expect(result.candidates).toEqual([]);
    expect(result.skips).toEqual([]);
    expect(result.countedSkips.codemode_execute_unsupported).toBe(1);
    expect(result.countedSkips.non_work_state_tool).toBe(25);
  });

  test('skips_4xx_worker_refusals_as_refused_at_write_and_keeps_connection_and_5xx_errors', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'opencode.db');
    const db = new Database(dbPath);
    try {
      createV2Schema(db);
      db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run('ses_ref', '/workspace/ref-proj', null, null, 1_000);
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run('msg_ref', 'ses_ref', 'assistant', 1_000, '{}');
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_ref',
        0,
        'tool',
        JSON.stringify({
          type: 'tool',
          tool: 'claude_mem_work_state_write',
          time: { ran: 1_100 },
          state: {
            status: 'error',
            error: 'Worker request failed (HTTP 409).\nNot saved: blocked by write guard',
            input: { list: 'sprint', fields: { task: 'refused-409', status: 'todo' } },
          },
        }),
      );
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_ref',
        1,
        'tool',
        JSON.stringify({
          type: 'tool',
          tool: 'claude_mem_work_state_write',
          time: { ran: 1_200 },
          state: {
            status: 'error',
            output: 'Not saved: this project is excluded.',
            input: { list: 'sprint', fields: { task: 'refused-output', status: 'todo' } },
          },
        }),
      );
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_ref',
        2,
        'tool',
        JSON.stringify({
          type: 'tool',
          tool: 'claude_mem_work_state_write',
          time: { ran: 1_300 },
          state: {
            status: 'error',
            error: 'Worker request failed (HTTP 503).\nWorker restarting',
            input: { list: 'sprint', fields: { task: 'recoverable-503', status: 'doing' } },
          },
        }),
      );
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_ref',
        3,
        'tool',
        JSON.stringify({
          type: 'tool',
          tool: 'claude_mem_work_state_write',
          time: { ran: 1_400 },
          state: {
            status: 'error',
            error: 'The worker could not complete this request. Retry after checking the worker connection.',
            input: { list: 'sprint', fields: { task: 'recoverable-conn', status: 'todo' } },
          },
        }),
      );
    } finally {
      db.close();
    }

    const result = scanOpenCodeWorkStateCalls({ dbPath });
    expect(result.skips.map(s => s.reason)).toEqual(['refused_at_write', 'refused_at_write']);
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates.map(c => (c.rawArgs as { fields: { task: string } }).fields.task)).toEqual([
      'recoverable-503',
      'recoverable-conn',
    ]);
  });

  test('reads_v2_inline_and_v1_legacy_direct_work_state_write', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'opencode.db');
    const db = new Database(dbPath);
    try {
      createV1Schema(db);
      createV2Schema(db);

      // V1 session & message (not migrated to V2)
      db.prepare('INSERT INTO session VALUES (?, ?, ?)').run('ses_v1', '/workspace/v1-proj', null);
      db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
        'msg_v1_only',
        'ses_v1',
        1_700_000_010_000,
        JSON.stringify({ role: 'assistant' }),
      );
      db.prepare('INSERT INTO part VALUES (?, ?, ?)').run(
        'prt_v1_0',
        'msg_v1_only',
        JSON.stringify({
          type: 'tool',
          tool: 'claude_mem_work_state_write',
          state: {
            status: 'error',
            time: { start: 1_700_000_010_100 },
            input: { list: 'v1-list', fields: { task: 'v1-task', status: 'todo' } },
          },
        }),
      );

      // Migrated V1 row also present in V2 inline -> must not be duplicated
      db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run('ses_v2', '/workspace/v2-proj', null, null, 1_700_000_020_000);
      db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
        'msg_v2_inline',
        'ses_v1',
        1_700_000_020_500,
        JSON.stringify({ role: 'assistant' }),
      );
      db.prepare('INSERT INTO part VALUES (?, ?, ?)').run(
        'prt_v2_0',
        'msg_v2_inline',
        JSON.stringify({
          type: 'tool',
          tool: 'claude_mem_work_state_write',
          state: {
            status: 'error',
            time: { start: 1_700_000_020_600 },
            input: { list: 'v2-list', fields: { task: 'v2-task', status: 'todo' } },
          },
        }),
      );
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run(
        'msg_v2_inline',
        'ses_v2',
        'assistant',
        1_700_000_020_500,
        JSON.stringify({
          content: [
            {
              type: 'tool',
              tool: 'claude_mem_work_state_write',
              time: { ran: 1_700_000_020_600 },
              state: {
                status: 'error',
                input: { list: 'v2-list', fields: { task: 'v2-task', status: 'todo' } },
              },
            },
          ],
        }),
      );
    } finally {
      db.close();
    }

    const result = scanOpenCodeWorkStateCalls({ dbPath });
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates.map(c => c.messageId)).toEqual(['msg_v1_only', 'msg_v2_inline']);
  });

  test('skips_fork_inherited_parts_in_v2', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'opencode.db');
    const db = new Database(dbPath);
    try {
      createV2Schema(db);
      db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run(
        'ses_forked',
        '/workspace/fork-proj',
        'ses_parent',
        'ses_parent',
        1_700_000_050_000,
      );
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run(
        'msg_inherited',
        'ses_forked',
        'assistant',
        1_700_000_010_000,
        JSON.stringify({ content: [] }),
      );
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_inherited',
        0,
        'tool',
        JSON.stringify({
          type: 'tool',
          tool: 'claude_mem_work_state_write',
          state: { status: 'error', input: { list: 'l', fields: { task: 't', status: 'todo' } } },
        }),
      );
    } finally {
      db.close();
    }

    const result = scanOpenCodeWorkStateCalls({ dbPath });
    expect(result.candidates).toEqual([]);
    expect(result.skips.map(s => s.reason)).toEqual(['fork_inherited']);
  });

  test('filters_by_status_session_message_and_time_window', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'opencode.db');
    const db = new Database(dbPath);
    try {
      createV2Schema(db);
      db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run('ses_a', '/workspace/a', null, null, 1_000);
      db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run('ses_b', '/workspace/b', null, null, 2_000);
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run('msg_1', 'ses_a', 'assistant', 1_000, '{}');
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run('msg_2', 'ses_b', 'assistant', 5_000, '{}');
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_1',
        0,
        'tool',
        JSON.stringify({
          type: 'tool',
          tool: 'claude_mem_work_state_write',
          time: { ran: 1_500 },
          state: { status: 'completed', input: { list: 'l', fields: { task: 'done-ok', status: 'done' } } },
        }),
      );
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_2',
        0,
        'tool',
        JSON.stringify({
          type: 'tool',
          tool: 'claude_mem_work_state_write',
          time: { ran: 5_500 },
          state: { status: 'error', input: { list: 'l', fields: { task: 'err-task', status: 'todo' } } },
        }),
      );
    } finally {
      db.close();
    }

    const defaultRun = scanOpenCodeWorkStateCalls({ dbPath });
    expect(defaultRun.candidates.map(c => c.messageId)).toEqual(['msg_2']);
    expect(defaultRun.skips).toEqual([]);
    expect(defaultRun.countedSkips.status_filtered).toBe(1);

    const filtered = scanOpenCodeWorkStateCalls({
      dbPath,
      sessionId: 'ses_a',
      messageId: 'msg_1',
      sinceEpochMs: 1_000,
      untilEpochMs: 2_000,
      statuses: ['completed'],
    });
    expect(filtered.candidates.map(c => c.messageId)).toEqual(['msg_1']);
  });

  test('skips_empty_or_string_truncated_input_without_throwing', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'opencode.db');
    const db = new Database(dbPath);
    try {
      createV2Schema(db);
      db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run('ses_e', '/workspace/e', null, null, 1_000);
      db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run('msg_e', 'ses_e', 'assistant', 1_000, '{}');
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_e',
        0,
        'tool',
        JSON.stringify({ type: 'tool', tool: 'claude_mem_work_state_write', state: { status: 'error', input: '' } }),
      );
      db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
        'msg_e',
        1,
        'tool',
        JSON.stringify({ type: 'tool', tool: 'claude_mem_work_state_write', state: { status: 'error', input: {} } }),
      );
    } finally {
      db.close();
    }

    const result = scanOpenCodeWorkStateCalls({ dbPath });
    expect(result.candidates).toEqual([]);
    expect(result.skips.map(s => s.reason)).toEqual(['empty_input', 'empty_input']);
  });

  test('opens_host_db_strictly_readonly_even_with_active_wal', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'opencode.db');
    const writer = new Database(dbPath);
    writer.run('PRAGMA journal_mode = WAL');
    createV2Schema(writer);
    writer.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?)').run('ses_w', '/workspace/w', null, null, 1_000);
    writer.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)').run('msg_w', 'ses_w', 'assistant', 1_000, '{}');
    writer.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)').run(
      'msg_w',
      0,
      'tool',
      JSON.stringify({
        type: 'tool',
        tool: 'claude_mem_work_state_write',
        time: { ran: 1_200 },
        state: { status: 'error', input: { list: 'wal', fields: { task: 't-wal', status: 'todo' } } },
      }),
    );

    const beforeStat = statSync(dbPath);
    try {
      const result = scanOpenCodeWorkStateCalls({ dbPath });
      expect(result.candidates).toHaveLength(1);
    } finally {
      writer.close();
    }
    const afterStat = statSync(dbPath);
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);
    expect(afterStat.size).toBe(beforeStat.size);
  });
});
