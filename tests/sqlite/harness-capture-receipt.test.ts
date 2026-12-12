import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readHarnessCaptureReceipt } from '../../src/services/sqlite/harness-capture-receipt.js';
import { workStatePlatform } from '../../src/shared/work-state-telemetry.js';

describe('readHarnessCaptureReceipt', () => {
  test('separates stored evidence for an exact project, host, time window and session', () => {
    using db = new Database(':memory:');
    db.exec(`
      CREATE TABLE sdk_sessions (id INTEGER, content_session_id TEXT, memory_session_id TEXT,
        started_at_epoch INTEGER, project TEXT, platform_source TEXT);
      CREATE TABLE user_prompts (id INTEGER, session_db_id INTEGER, created_at_epoch INTEGER);
      CREATE TABLE tool_uses (id INTEGER, session_db_id INTEGER, created_at_epoch INTEGER, project TEXT, platform_source TEXT);
      CREATE TABLE observations (id INTEGER, memory_session_id TEXT, created_at_epoch INTEGER, project TEXT);

      INSERT INTO sdk_sessions VALUES
        (1, 'capture', 'memory', 200, 'demo', 'codex'),
        (2, 'another-project', 'foreign', 250, 'elsewhere', 'codex'),
        (3, 'another-host', 'cursor-memory', 300, 'demo', 'cursor'),
        (4, 'fresh-empty', NULL, 350, 'demo', 'codex'),
        (5, 'manual-content-demo', 'manual-demo', 450, 'demo', 'codex');
      INSERT INTO user_prompts VALUES (5, 1, 201), (7, 2, 251);
      INSERT INTO tool_uses VALUES (6, 1, 202, 'demo', 'codex'), (8, 1, 600, 'demo', 'cursor');
      INSERT INTO observations VALUES (9, 'memory', 203, 'demo'), (10, 'memory', 700, 'elsewhere');
    `);

    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 100, 'capture')).toEqual({
      session: { id: 1, contentSessionId: 'capture', startedAtEpoch: 200 },
      prompt: { id: 5, createdAtEpoch: 201 },
      tool: { id: 6, createdAtEpoch: 202 },
      observation: { id: 9, createdAtEpoch: 203 },
    });
    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 100)).toEqual({
      session: { id: 4, contentSessionId: 'fresh-empty', startedAtEpoch: 350 },
      prompt: null, tool: null, observation: null,
    });
    const missing = { session: null, prompt: null, tool: null, observation: null };
    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 201, 'capture')).toEqual(missing);
    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 100, 'another-project')).toEqual(missing);
    expect(readHarnessCaptureReceipt(db, 'demo', 'codex', 100, 'manual-content-demo')).toEqual(missing);
    expect(readHarnessCaptureReceipt(db, 'demo', 'devin', 100)).toEqual(missing);
  });

  test('attributes Grok Bot and Hermes capture to named telemetry buckets', () => {
    expect(workStatePlatform('grok-bot')).toBe('grok-bot');
    expect(workStatePlatform('hermes')).toBe('hermes');
    expect(workStatePlatform('unrecognized')).toBe('other');
  });
});
