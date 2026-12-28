import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareCodexCapture } from '../../scripts/compare-codex-capture.js';

describe('offline Codex command coverage', () => {
  let dir: string, db: string, rollout: string;
  const event = (id: string, time: number, thread = 's', status = 'completed') => JSON.stringify({
    type: 'event_msg', timestamp: new Date(time).toISOString(),
    payload: { type: 'item_completed', thread_id: thread,
      item: { type: 'CommandExecution', command: ['private-fixture'], status, id } },
  });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'capture-check-'));
    db = join(dir, 'fixture.sqlite');
    rollout = join(dir, 'rollout.jsonl');
    const fixture = new Database(db);
    fixture.exec("CREATE TABLE tool_uses(platform_source, content_session_id, tool_use_id, observation_id);" +
      "CREATE TABLE committed_observation_tool_uses(platform_source, content_session_id, tool_use_id);" +
      "INSERT INTO tool_uses VALUES ('codex','s','linked',3), ('codex','s','receipt',NULL), ('codex','s','waiting',NULL)," +
      " ('codex','other','missing',1), ('other','s','missing',2);" +
      "INSERT INTO committed_observation_tool_uses VALUES ('codex','s','receipt'), ('other','s','waiting'), ('codex','other','waiting');");
    fixture.close();
    writeFileSync(rollout, [
      JSON.stringify({ type: 'session_meta', payload: { id: 's' } }),
      event('before', 9), event('missing', 10), event('linked', 11), event('receipt', 12),
      event('receipt', 12), event('waiting', 13), event('after', 14),
      event('parent', 11, 'other'), event('failed', 12, 's', 'failed'), '{"unfinished":',
    ].join('\r\n'));
  });
  afterEach(() => rmSync(dir, { force: true, recursive: true }));

  it('distinguishes unmatched commands, raw rows, receipts and legacy links without writing', async () => {
    const before = readFileSync(db);
    expect(await compareCodexCapture(db, rollout, 's', 10, 14)).toEqual({
      completed: 4, captured: 3, unmatched: 1, recorded: 2, withoutReceipt: 1, malformedLines: 1,
    });
    expect(readFileSync(db).equals(before)).toBe(true);
  });
  it('rejects a different session and invalid windows', async () => {
    await expect(compareCodexCapture(db, rollout, 'other')).rejects.toThrow('Session mismatch');
    await expect(compareCodexCapture(db, rollout, 's', 12, 12)).rejects.toThrow('Invalid');
  });
  it('never creates a missing database', async () => {
    const absent = join(dir, 'absent.sqlite');
    await expect(compareCodexCapture(absent, rollout, 's')).rejects.toThrow();
    expect(existsSync(absent)).toBe(false);
  });
  it('prints only counts on success and no paths or data on failure', () => {
    const run = (session: string) => Bun.spawnSync([process.execPath, 'scripts/compare-codex-capture.ts',
      '--db', db, '--rollout', rollout, '--session', session]);
    const ok = run('s');
    expect(ok.exitCode).toBe(0);
    expect(JSON.parse(ok.stdout.toString()).completed).toBe(6);
    const wrong = run('wrong');
    expect(wrong.exitCode).toBe(1);
    expect(wrong.stdout.length).toBe(0);
    for (const result of [ok, wrong]) {
      const text = result.stdout.toString() + result.stderr.toString();
      expect(text).not.toContain('private-fixture');
      expect(text).not.toContain(dir);
    }
  });
});
