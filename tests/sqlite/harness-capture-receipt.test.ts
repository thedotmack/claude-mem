import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readHarnessCaptureReceipt } from '../../src/services/sqlite/harness-capture-receipt.js';
import { workStatePlatform } from '../../src/shared/work-state-telemetry.js';

describe('readHarnessCaptureReceipt', () => {
  function createTables(db: Database) {
    db.exec(`
      CREATE TABLE sdk_sessions (id INTEGER, content_session_id TEXT, memory_session_id TEXT,
        started_at_epoch INTEGER, project TEXT, platform_source TEXT);
      CREATE TABLE user_prompts (id INTEGER, session_db_id INTEGER, created_at_epoch INTEGER);
      CREATE TABLE tool_uses (id INTEGER, session_db_id INTEGER, created_at_epoch INTEGER, project TEXT, platform_source TEXT);
      CREATE TABLE observations (id INTEGER, memory_session_id TEXT, created_at_epoch INTEGER, project TEXT);
    `);
  }

  test('separates stored evidence for an exact project, host, time window and session', () => {
    using db = new Database(':memory:');
    createTables(db);
    db.exec(`
      INSERT INTO sdk_sessions VALUES
        (1, 'capture', 'memory', 1700000000200, 'demo', 'codex'),
        (2, 'another-project', 'foreign', 1700000000250, 'elsewhere', 'codex'),
        (3, 'another-host', 'cursor-memory', 1700000000300, 'demo', 'cursor'),
        (4, 'fresh-empty', NULL, 1700000000350, 'demo', 'codex'),
        (5, 'manual-content-demo', 'manual-demo', 1700000000450, 'demo', 'codex');
      INSERT INTO user_prompts VALUES (5, 1, 1700000000201), (7, 2, 1700000000251);
      INSERT INTO tool_uses VALUES (6, 1, 1700000000202, 'demo', 'codex'), (8, 1, 1700000000600, 'demo', 'cursor');
      INSERT INTO observations VALUES (9, 'memory', 1700000000203, 'demo'), (10, 'memory', 1700000000700, 'elsewhere');
    `);

    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 1700000000100, 'capture')).toEqual({
      session: { id: 1, contentSessionId: 'capture', startedAtEpoch: 1700000000200 },
      prompt: { id: 5, createdAtEpoch: 1700000000201 },
      tool: { id: 6, createdAtEpoch: 1700000000202 },
      observation: { id: 9, createdAtEpoch: 1700000000203 },
    });
    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 1700000000100)).toEqual({
      session: { id: 4, contentSessionId: 'fresh-empty', startedAtEpoch: 1700000000350 },
      prompt: null, tool: null, observation: null,
    });
    const missing = { session: null, prompt: null, tool: null, observation: null };
    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 1700000000201, 'capture')).toEqual(missing);
    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 1700000000100, 'another-project')).toEqual(missing);
    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 1700000000100, 'manual-content-demo')).toEqual(missing);
    expect(readHarnessCaptureReceipt(db, 'demo', 'devin', 1700000000100)).toEqual(missing);
  });

  test('selects the latest session and evidence across seconds and milliseconds', () => {
    using db = new Database(':memory:');
    createTables(db);
    db.exec(`
      INSERT INTO sdk_sessions VALUES
        (1, 'newer', 'memory', 1700000001, 'demo', 'codex'),
        (2, 'older', NULL, 1700000000999, 'demo', 'codex');
      INSERT INTO user_prompts VALUES (1, 1, 1700000002), (2, 1, 1700000001999);
      INSERT INTO tool_uses VALUES (3, 1, 1700000003, 'demo', 'codex'), (4, 1, 1700000002999, 'demo', 'codex');
      INSERT INTO observations VALUES (5, 'memory', 1700000004, 'demo'), (6, 'memory', 1700000003999, 'demo');
    `);

    const expected = {
      session: { id: 1, contentSessionId: 'newer', startedAtEpoch: 1700000001000 },
      prompt: { id: 1, createdAtEpoch: 1700000002000 },
      tool: { id: 3, createdAtEpoch: 1700000003000 },
      observation: { id: 5, createdAtEpoch: 1700000004000 },
    };
    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 0)).toEqual(expected);
    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 1700000001000, 'newer')).toEqual(expected);
    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 1700000001001, 'newer').session).toBeNull();
  });

  test('attributes Grok Bot and Hermes capture to named telemetry buckets', () => {
    expect(workStatePlatform('grok-bot')).toBe('grok-bot');
    expect(workStatePlatform('hermes')).toBe('hermes');
    expect(workStatePlatform('unrecognized')).toBe('other');
  });
});
