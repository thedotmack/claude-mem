import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { upsertToolUse } from '../../../src/services/sqlite/tool-uses.js';
import { buildContentOperation } from '../../../src/services/sync/CanonicalContent.js';
import { SyncApply } from '../../../src/services/sync/SyncApply.js';
import { decodeChanges } from '../../../src/services/sync/SyncClient.js';
import { buildAgentView, readAgentRecords } from '../../../src/services/work-view/agent-view.mjs';
import { reduceWorkState } from '../../../src/services/work-view/work-state-reduce.mjs';
import { publishSharedRecords, readSharedRecords } from '../../../src/services/work-view/shared-record-store.mjs';
import { applySharedProjection, buildSharedProjectionUpdates, isSharedProjectionValue } from '../../../src/services/work-view/shared-projection.mjs';

const NOW = Math.floor(Date.now() / 1000) * 1000;
const CONTENT = 'same-content-id';
const AGENT = 'same-agent-id';
const databases: Database[] = [];
afterEach(() => { while (databases.length) databases.pop()!.close(); });

function store() {
  const database = new Database(':memory:');
  databases.push(database);
  return new SessionStore(database);
}

function state(store: SessionStore, deviceId: string) {
  const entries = store.db.query('SELECT * FROM work_state_entries').all();
  return reduceWorkState(entries, { currentProject: 'repo', currentProjectScope: ['repo'], localDeviceId: deviceId });
}

function fixture(asyncClaude: boolean, activityPlatform?: string, childWrites = true) {
  const source = store();
  for (const platform of ['claude', 'codex']) {
    const sessionDbId = source.createSDKSession(CONTENT, 'repo', `Work in ${platform}`, undefined, platform);
    const memorySessionId = `memory-${platform}`;
    source.updateMemorySessionId(sessionDbId, memorySessionId);
    const context = { contentSessionId: CONTENT, sessionDbId, memorySessionId, project: 'repo', platformSource: platform };
    const fields = { task: `${platform} task`, status: 'doing' };
    source.appendWorkStateEntry({ project: 'repo', listName: platform, fields, createdAtEpoch: NOW - 500 });
    upsertToolUse(source.db, { ...context, toolUseId: `work-${platform}`, agentId: childWrites ? AGENT : undefined, toolName: 'work_state_write',
      toolInput: JSON.stringify({ list: platform, fields }), createdAtEpoch: NOW - 500 });
    if (platform === 'claude' || asyncClaude) {
      upsertToolUse(source.db, { ...context, toolUseId: `launch-${platform}`, toolName: 'Agent',
        toolInput: JSON.stringify({ description: `${platform} task` }),
        toolResponse: JSON.stringify({ agentId: AGENT, status: platform === 'claude' && asyncClaude ? 'async_launched' : 'completed', isAsync: platform === 'claude' && asyncClaude }),
        createdAtEpoch: NOW - (platform === 'claude' ? 200 : 100) });
    }
    if (activityPlatform === platform) upsertToolUse(source.db, { ...context, toolUseId: `read-${platform}`, agentId: AGENT,
      toolName: 'Read', toolInput: JSON.stringify({ file_path: 'README.md' }), createdAtEpoch: NOW });
  }
  return source;
}

function view(source: SessionStore, replica: boolean) {
  const sourceState = state(source, 'a');
  const records = readAgentRecords(source.db, { workState: sourceState, now: NOW });
  const sourceView = buildAgentView(sourceState, records, { now: NOW });
  if (!replica) return sourceView;

  const receiver = store();
  receiver.appendWorkStateEntry({ project: 'padding', listName: 'different-local-id', fields: {} });
  const updates = buildSharedProjectionUpdates(source.db, { records, view: sourceView, deviceId: 'a' });
  publishSharedRecords(source.db, { deviceId: 'a', project: 'repo', updates, validateValue: isSharedProjectionValue });
  const rows = source.db.query('SELECT * FROM work_state_entries ORDER BY id').all() as any[];
  const operations = rows.map((row, index) => ({ seq: String(index + 1), ...buildContentOperation({
    kind: 'work_state', originDeviceId: 'a', originLocalId: String(row.id), entityRev: row.sync_rev,
    payload: { created_at: row.created_at, created_at_epoch: String(row.created_at_epoch), project: row.project, list_name: row.list_name, fields: JSON.parse(row.fields) },
  }) }));
  new SyncApply(receiver.db, { deviceId: 'b' }).applyOps(decodeChanges(operations), { epoch: '1' });
  const receivedState = state(receiver, 'b');
  const shared = readSharedRecords(receiver.db, { deviceId: 'b', validateValue: isSharedProjectionValue });
  expect(shared.diagnostics.invalid).toBe(0);
  const merged = applySharedProjection(receiver.db, shared, {
    records: readAgentRecords(receiver.db, { workState: receivedState, now: NOW }), deviceId: 'b',
  });
  expect(receiver.db.query('SELECT COUNT(*) AS n FROM tool_uses').get()).toEqual({ n: 0 });
  return buildAgentView(receivedState, merged.records, { ledger: merged.ledger, now: NOW });
}

test('discovery respects the tool window and only shares activity with a matching launch', () => {
  const source = fixture(true, 'claude', false);
  // The final two calls belong to Codex.
  expect(readAgentRecords(source.db, { now: NOW, workCallLimit: 2 }).agentToolActivity).toEqual([]);
  source.db.run("UPDATE tool_uses SET agent_id = 'another-child' WHERE tool_name = 'Read'");
  const records = readAgentRecords(source.db, { now: NOW });
  expect(records.agentToolActivity).toEqual([]);
  expect(records.agentLaunches).toEqual([]);
});

for (const replica of [false, true]) {
  const location = replica ? 'canonical replica' : 'native reader';
  test(`${location}: a launched child with only a Read stays visible without taking the parent's work`, () => {
    const result = view(fixture(true, 'claude', false), replica);
    const children = result.agents.filter((agent: any) => agent.isSubagent);
    expect(children).toHaveLength(1);
    expect(children[0]).toMatchObject({
      platformSource: 'claude', agentId: AGENT, canMarkFinished: true, work: [],
      launch: { description: 'claude task' },
      presence: { status: 'recent', lastActivityAt: new Date(NOW).toISOString() },
    });
  });
  test(`${location}: an identically named Codex tool call cannot create a Claude child`, () => {
    const result = view(fixture(true, 'codex', false), replica);
    expect(result.agents.some((agent: any) => agent.isSubagent)).toBe(false);
  });
  test(`${location}: a work-state write recorded in seconds still credits the child that wrote it`, () => {
    const source = fixture(true);
    source.db.run("UPDATE tool_uses SET created_at_epoch = ? WHERE tool_name = 'work_state_write' AND platform_source = 'claude'", [NOW / 1000]);
    const child = view(source, replica).agents.find((agent: any) => agent.platformSource === 'claude' && agent.agentId === AGENT);
    expect(child.work).toMatchObject([{ title: 'claude task', attribution: { meaning: 'update-author' } }]);
  });

  test(`${location}: a tool call recorded in seconds resumes a subagent after a millisecond return`, () => {
    const source = fixture(false, 'claude');
    source.db.run("UPDATE tool_uses SET created_at_epoch = ? WHERE tool_name = 'Read'", [NOW / 1000]);
    const claude = view(source, replica).agents.find((agent: any) => agent.platformSource === 'claude' && agent.agentId === AGENT);
    expect(claude.presence.status).toBe('recent');
    expect(claude.presence.lastActivityAt).toBe(new Date(NOW).toISOString());
  });

  test(`${location}: a foreground return recorded in seconds finishes earlier work`, () => {
    const source = fixture(false);
    source.db.run("UPDATE tool_uses SET created_at_epoch = ? WHERE tool_name = 'Agent'", [NOW / 1000]);
    const claude = view(source, replica).agents.find((agent: any) => agent.platformSource === 'claude' && agent.agentId === AGENT);
    expect(claude.presence.status).toBe('finished');
    expect(claude.presence.finishedAt).toBe(new Date(NOW).toISOString());
  });

  test(`${location}: an unlinked task update does not resume the subagent that wrote the earlier entry`, () => {
    const source = fixture(false);
    source.appendWorkStateEntry({ project: 'repo', listName: 'claude', createdAtEpoch: NOW,
      fields: { task: 'claude task', progress: 'Checked the result' } });
    const child = view(source, replica).agents.find((agent: any) => agent.isSubagent);
    expect(child.presence).toMatchObject({
      status: 'finished', evidence: 'agent-call-returned', lastActivityAt: new Date(NOW - 500).toISOString(),
    });
    expect(child.canMarkFinished).toBe(false);
    expect(child.work[0].progress.text).toBe('Checked the result');
    expect(child.activity[0]).toMatchObject({ atEpoch: NOW, conversationKey: null });
  });

  test(`${location}: another platform's returned launch does not finish a Claude subagent`, () => {
    const result = view(fixture(true), replica);
    const claude = result.agents.find((agent: any) => agent.platformSource === 'claude' && agent.agentId === AGENT);
    expect(claude.presence.status).not.toBe('finished');
    expect(claude.launch.description).toBe('claude task');
    expect(claude.canMarkFinished).toBe(true);
  });

  test(`${location}: another platform's tool activity does not resume a finished Claude subagent`, () => {
    const result = view(fixture(false, 'codex'), replica);
    const claude = result.agents.find((agent: any) => agent.platformSource === 'claude' && agent.agentId === AGENT);
    expect(claude.presence.status).toBe('finished');
    expect(claude.presence.evidence).toBe('agent-call-returned');
    expect(claude.canMarkFinished).toBe(false);
  });

  test(`${location}: the subagent's own later tool call still resumes it`, () => {
    const result = view(fixture(false, 'claude'), replica);
    const claude = result.agents.find((agent: any) => agent.platformSource === 'claude' && agent.agentId === AGENT);
    expect(claude.presence.status).not.toBe('finished');
    expect(claude.canMarkFinished).toBe(true);
  });
}
