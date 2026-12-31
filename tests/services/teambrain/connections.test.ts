import { expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { integrationEvidence, recentSyncedAgents } from '../../../src/services/teambrain/connections.js';

it('counts synced platforms once and rejects stubs, baseline rows and other accounts', () => {
  const db = new Database(':memory:');
  const now = Date.now();
  try {
    db.exec(`
      CREATE TABLE sync_state (k,v);
      INSERT INTO sync_state VALUES ('account_user_id','me');
      CREATE TABLE sdk_sessions (id, memory_session_id, content_session_id, platform_source);
      INSERT INTO sdk_sessions VALUES (1,'a','one','codex'),(2,'b','two','claude'),(3,'c','c','cursor');
      CREATE TABLE observations (id, memory_session_id, origin_device_id, created_at_epoch, synced_at, sync_rev);
      CREATE TABLE session_summaries AS SELECT * FROM observations;
      CREATE TABLE user_prompts (id, session_db_id, origin_device_id, created_at_epoch, synced_at, sync_rev);
      CREATE TABLE sync_launch_exclusions (kind, origin_local_id, through_rev);
      CREATE TABLE sync_account_exclusions AS SELECT * FROM sync_launch_exclusions;
      INSERT INTO sync_launch_exclusions VALUES ('observation','2','1');
      INSERT INTO observations VALUES (1,'a',null,${now},1,1),(2,'b',null,${now},1,1),(3,'c','other',${now},1,1),
        (4,'b',null,${now},-1,1),(5,'b',null,1,1,1);
      INSERT INTO user_prompts VALUES (1,1,null,${now},1,1);
    `);
    expect(recentSyncedAgents(db, 'other', now)).toBeNull();
    expect(recentSyncedAgents(db, 'me', now)?.map(x => x.platform)).toEqual(['codex']);
    db.run("INSERT INTO user_prompts VALUES (2,2,'remote',?,1,1)", [now]);
    expect(recentSyncedAgents(db, 'me', now)?.map(x => x.platform)).toEqual(['claude', 'codex']);
  } finally { db.close(); }
});

it('labels registrations separately from successful calls and returns identity only on request', () => {
  const db = new Database(':memory:');
  const now = Date.now();
  try {
    db.exec('CREATE TABLE tool_uses (id INTEGER PRIMARY KEY, tool_name, mcp_tool_name, tool_response, platform_source, created_at_epoch)');
    const add = (tool: string, result: string) => db.run("INSERT INTO tool_uses VALUES(NULL,?,NULL,?,'codex',?)", [tool, result, now]);
    add('mcp__github__get_me', JSON.stringify({ isError: false, structuredContent: { email: 'git@example.org', private: 'never-return' } }));
    add('mcp__calendar__list', JSON.stringify({ isError: true, structuredContent: { email: 'hidden@example.org' } }));
    add('mcp__files__list', 'malformed');
    const registered = [{ name: 'github', account: 'host@example.org', local: false }];
    const read = (include: boolean) => integrationEvidence(db, now, include, registered, new Map());
    expect(JSON.stringify(read(false))).not.toContain('@');
    const entries = read(true);
    expect(entries.find(a => a.name === 'github')).toMatchObject({ lastSuccess: new Date(now).toISOString(),
      claudeAccounts: ['host@example.org'], lastVerifiedProviderAccount: 'git@example.org' });
    expect(entries.filter(a => a.lastSuccess)).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toMatch(/never-return|hidden@/);
  } finally { db.close(); }
});
