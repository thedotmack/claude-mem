import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readYear, render } from '../../plugin/skills/2026/scripts/review.mjs';
export const now = +new Date(2026, 11, 13, 20, 24);
export const pathOf = (dir) => join(dir, 'claude-mem.db');
export function schema(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new Database(pathOf(dir));
  db.exec(
    [
      'CREATE TABLE observations(id INTEGER PRIMARY KEY,memory_session_id TEXT,project TEXT,type TEXT,title TEXT,created_at_epoch INTEGER,origin_device_id TEXT,agent_id TEXT,agent_type TEXT,prompt_number INTEGER,metadata TEXT,narrative TEXT,discovery_tokens INTEGER)',
      'CREATE TABLE sdk_sessions(id INTEGER PRIMARY KEY,content_session_id TEXT,memory_session_id TEXT UNIQUE,platform_source TEXT,cwd TEXT)',
      'CREATE TABLE user_prompts(id INTEGER PRIMARY KEY,session_db_id INTEGER,prompt_number INTEGER,created_at_epoch INTEGER,origin_device_id TEXT,workspace_sync_account TEXT,submitted_by_agent_id TEXT,native_prompt_id TEXT,prompt_text TEXT)',
      'CREATE TABLE private_prompt_turns(session_db_id INTEGER,prompt_number INTEGER)',
      'CREATE TABLE deleted_memory_sessions(memory_session_id TEXT PRIMARY KEY,deleted_at_epoch_ms INTEGER)',
      'CREATE TABLE deleted_content_sessions(platform_source TEXT,content_session_id TEXT,deleted_at_epoch_ms INTEGER)',
      'CREATE TABLE workspace_prompt_sources(prompt_row_id INTEGER)',
      'CREATE INDEX prompts ON user_prompts(session_db_id,prompt_number)',
    ].join(';'),
  );
  return db;
}
export function writer(db) {
  const obs = db.prepare('INSERT INTO observations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const sess = db.prepare('INSERT OR IGNORE INTO sdk_sessions VALUES(?,?,?,?,?)');
  const prm = db.prepare('INSERT INTO user_prompts VALUES(?,?,?,?,?,?,?,?,?)');
  let i = 0;
  return (opts = {}) => {
    const id = ++i;
    const {
      sid = id,
      mem = 'memory-' + sid,
      platform = 'claude',
      content = 'session-' + sid,
      cwd = '/projects/example',
      skipSession = false,
      turn = 1,
      skipPrompt = false,
      prompt = 'DO-NOT-EXPORT-PROMPT',
      type = 'discovery',
      agent = null,
      agentType = null,
      promptAgent = null,
      time = now - 1000,
      promptAt = time,
      origin = null,
      foreign = null,
      transcript = null,
      workspace = null,
      metadata = null,
      title = 'Example note ' + id,
      project = 'DO-NOT-EXPORT-PROJECT',
      tokens = 5000,
    } = opts;
    if (!skipSession) sess.run(sid, content, mem, platform, cwd);
    if (!skipPrompt)
      prm.run(id, sid, turn, promptAt, foreign, workspace, promptAgent, transcript, prompt);
    obs.run(
      id,
      mem,
      project,
      type,
      title,
      time,
      origin,
      agent,
      agentType,
      turn,
      metadata,
      'DO-NOT-EXPORT-BODY',
      tokens,
    );
    return id;
  };
}
export function fill(dir, limit = 240) {
  const db = schema(dir),
    insert = writer(db);
  try {
    db.transaction(() => {
      for (let i = 0; i < limit; i++) {
        const day = i % 24,
          type = ['feature', 'feature', 'feature', 'discovery', 'decision', 'bugfix', 'change', 'refactor'][i % 8];
        insert({
          type,
          time: +new Date(2026, 9, day + 1, 12, 0, i),
          title: 'FICTIONAL sample ' + i,
          agent: i && i % 7 === 0 ? 'agent' : null,
          cwd: i && i % 13 === 0 ? '/tmp/demo' : '/projects/sample',
        });
      }
      insert({ origin: 'other', title: 'SYNCED-SENTINEL' });
    })();
  } finally {
    db.close();
  }
}
export function example(limit = 240) {
  const home = mkdtempSync(join(tmpdir(), 'cmem2026-demo-'));
  try {
    fill(home, limit);
    return readYear(pathOf(home), now);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  if (process.argv[2]) {
    fill(process.argv[2]);
    process.exit(0);
  }
  for (const count of [0, 1, 2, 3, 5, 55, 240])
    writeFileSync('qa/mini-' + count + '.html', render(example(count), { sample: true }));
}
