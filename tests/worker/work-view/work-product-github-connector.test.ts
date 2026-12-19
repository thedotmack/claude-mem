import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { upsertToolUse } from '../../../src/services/sqlite/tool-uses.js';
import { buildAgentView, readAgentRecords } from '../../../src/services/work-view/agent-view.mjs';
import { reduceWorkState } from '../../../src/services/work-view/data-source.mjs';
import { productsFromToolUse } from '../../../src/services/work-view/work-product.mjs';
import trace from '../../fixtures/github-connector-created-pr.json';

// Retained fields from the successful connector call that created #6968 on
// 2026-12-09. The wrapper and normalized response are real: there is no REST
// database `id`, and the requested repo is `repository_full_name`.
const at = Date.parse(trace.response.structuredContent.created_at);
const row = (response: unknown = trace.response, input: unknown = trace.input, tool = trace.tool_name) => ({
  id: 1, tool_name: tool, tool_input: JSON.stringify(input), tool_response: JSON.stringify(response), created_at_epoch: at,
});

function capturedWindow(toolNames = [trace.tool_name]) {
  const database = new Database(':memory:');
  new SessionStore(database);
  database.prepare(`INSERT INTO sdk_sessions
    (id, content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch)
    VALUES (1, 'connector-session', 'connector-memory', 'claude-mem', 'codex', 'Improve request projection', ?, ?)`)
    .run(new Date(at - 1000).toISOString(), at - 1000);
  database.prepare(`INSERT INTO user_prompts
    (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
    VALUES (1, 'connector-session', 1, 'Improve request projection', ?, ?)`)
    .run(new Date(at - 1000).toISOString(), at - 1000);
  const ids = toolNames.map((toolName, index) => upsertToolUse(database, {
    toolUseId: `create-${index}`, contentSessionId: 'connector-session', memorySessionId: 'connector-memory',
    sessionDbId: 1, project: 'claude-mem', platformSource: 'codex', promptNumber: 1, toolName,
    toolInput: JSON.stringify(trace.input), toolResponse: JSON.stringify(trace.response), createdAtEpoch: at,
  }));
  const state = reduceWorkState([], { currentProject: 'claude-mem' });
  return { database, state, ids, read: () => readAgentRecords(database, { workState: state, now: at + 1000 }) };
}

test('a captured connector creation becomes a linked request product through the native SQLite reader', () => {
  const window = capturedWindow();
  try {
    const records = window.read();
    expect(records.productCalls.map((call: any) => call.id)).toEqual(window.ids);
    expect(productsFromToolUse(records.productCalls[0])).toEqual([{
      kind: 'pull-request', title: trace.input.title, url: trace.response.structuredContent.url,
      atEpoch: at, sourceRef: { kind: 'tool-use', id: window.ids[0] },
    }]);
    const view = buildAgentView(window.state, records, { now: at + 1000, localFiles: false });
    expect(view.humanRequests).toHaveLength(1);
    expect(view.humanRequests[0].workProduct).toEqual([{
      kind: 'pull-request', title: trace.input.title, url: trace.response.structuredContent.url,
      atEpoch: at, sourceRef: { kind: 'tool-use', id: window.ids[0] }, fileUrl: null, available: true,
    }]);
  } finally { window.database.close(); }
});

test('the native query and parser accept only the exact connector create tool', () => {
  const names = [trace.tool_name, `${trace.tool_name}_preview`, `${trace.tool_name}_read`,
    'mcp__other__github_create_pull_request', 'mcp__codex_apps__github_fetch'];
  const window = capturedWindow(names);
  try {
    expect(window.read().productCalls.map((call: any) => call.id)).toEqual([window.ids[0]]);
    for (const name of names.slice(1)) expect(productsFromToolUse(row(trace.response, trace.input, name))).toEqual([]);
  } finally { window.database.close(); }
});

test('normalized creation requires a committed head and a matching repository, PR number and browser URL', () => {
  const result = trace.response.structuredContent;
  for (const changed of [
    { head_sha: null }, { head_sha: '' }, { head_sha: 'not-a-commit' }, { head_sha: '26657ad' }, { head_sha: '0'.repeat(40) },
    { number: undefined }, { number: result.number + 1 }, { number: String(result.number) },
    { state: 'awaiting_user_submission' }, { state: undefined },
    { url: 'https://github.com/another/project/pull/6968' },
    { url: 'https://github.com/another/project/pull/6968', html_url: result.url },
    { url: 'https://api.github.com/repos/thedotmack/claude-mem/pulls/6968' },
    { url: `${result.url}?title=prefilled` },
  ]) expect(productsFromToolUse(row({ structuredContent: { ...result, ...changed } }))).toEqual([]);
  for (const input of [
    { ...trace.input, repository_full_name: 'other/repository' },
    { ...trace.input, repository_full_name: 'thedotmack/claude-mem/extra' },
    { owner: 'thedotmack', repo: 'claude-mem' },
  ]) expect(productsFromToolUse(row(trace.response, input))).toEqual([]);
  for (const response of [
    { ...trace.response, isError: true }, { ...trace.response, error: 'Creation refused' },
    { ...trace.response, status: 'awaiting_user_submission' },
    { structuredContent: { ...result, status: 'awaiting_user_submission' }, content: [{ type: 'text', text: JSON.stringify(result) }] },
    { structuredContent: { url: result.url, status: 'awaiting_user_submission' } },
    { content: [{ type: 'text', text: `Review this prefilled pull request: ${result.url}` }] },
  ]) expect(productsFromToolUse(row(response))).toEqual([]);
});
