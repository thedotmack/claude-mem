import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { upsertToolUse } from '../../../src/services/sqlite/tool-uses.js';
import { buildAgentView, readAgentRecords, REQUEST_WINDOW_MS } from '../../../src/services/work-view/agent-view.mjs';
import { reduceWorkState } from '../../../src/services/work-view/data-source.mjs';
import { currentOwnerMove } from '../../../src/ui/my-work/src/live/status-normalization.ts';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const firstAsk = NOW - 7_200_000, secondAsk = NOW - 3_600_000;

function history() {
  const database = new Database(':memory:');
  new SessionStore(database);
  const session = database.prepare(`INSERT INTO sdk_sessions
    (id, content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch)
    VALUES (?, ?, ?, 'repo', 'codex', ?, ?, ?)`);
  const prompt = database.prepare(`INSERT INTO user_prompts
    (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const ask = (id: number, number: number, at: number) => prompt.run(id, `session-${id}`, number,
    `Build requested feature ${id}`, new Date(at).toISOString(), at);
  for (const [id, at] of [[1, firstAsk], [2, secondAsk]]) {
    session.run(id, `session-${id}`, `memory-${id}`, `Build requested feature ${id}`, new Date(at).toISOString(), at);
    ask(id, 1, at);
  }
  let sequence = 0;
  const capture = (at: number, toolName: string, input: unknown, response: unknown) => upsertToolUse(database, {
    toolUseId: `tool-${++sequence}`, contentSessionId: 'session-1', memorySessionId: 'memory-1', sessionDbId: 1,
    project: 'repo', platformSource: 'codex', promptNumber: 1, toolName,
    toolInput: JSON.stringify(input), toolResponse: JSON.stringify(response), createdAtEpoch: at,
  });
  const publish = (at: number) => capture(at, 'Artifact', { action: 'publish', title: 'Requested report' },
    { title: 'Requested report', url: 'https://example.com/requested-report' });
  const read = (extra: Record<string, unknown> = {}) => {
    const state = reduceWorkState(database.query('SELECT * FROM work_state_entries').all(), { currentProject: 'repo' });
    return buildAgentView(state, { ...readAgentRecords(database, { workState: state, now: NOW }), ...extra }, { now: NOW, localFiles: false });
  };
  const first = (view: any) => view.humanRequests.find((request: any) => request.original.text === 'Build requested feature 1');
  return { database, ask, capture, publish, read, first };
}

test('a native captured publication updates request ordering and supersedes an older recorded owner move', () => {
  const h = history();
  try {
    const before = h.read();
    expect(h.first(before).updatedAtEpoch).toBe(firstAsk);
    expect(before.humanRequests[0].original.text).toBe('Build requested feature 2');
    const review: any = { ownerMove: { what: 'Review the existing report', since: new Date(firstAsk).toISOString() },
      reviewedThrough: new Date(secondAsk).toISOString() };
    expect(currentOwnerMove(review, h.first(before).updatedAtEpoch)).toBe(review.ownerMove);
    const publishedAt = NOW - 60_000;
    const callId = h.publish(publishedAt);
    const after = h.read();
    const request = h.first(after);
    expect(request.workProduct[0].sourceRef).toEqual({ kind: 'tool-use', id: callId });
    expect(request.items).toHaveLength(0);
    expect(request.updatedAtEpoch).toBe(publishedAt);
    expect(request.sourceProductRecordedAtEpoch).toBe(publishedAt);
    expect(after.humanRequests[0].id).toBe(request.id);
    expect(currentOwnerMove(review, request.updatedAtEpoch)).toBeNull();
  } finally { h.database.close(); }
});

test('an older product never moves newer work-state evidence or a later human ask backwards', () => {
  const h = history();
  try {
    const workAt = NOW - 10_000;
    const fields = { task: 'Validate the report', status: 'doing', progress: 'Checking the figures' };
    h.database.prepare(`INSERT INTO work_state_entries(project, list_name, fields, created_at, created_at_epoch)
      VALUES ('repo', 'report', ?, ?, ?)`).run(JSON.stringify(fields), new Date(workAt).toISOString(), workAt);
    h.capture(workAt, 'work_state_write', { list: 'report', fields }, { ok: true });
    h.publish(workAt - 1000);
    const request = h.first(h.read());
    expect(request.items.some((item: any) => item.lastUpdateEpoch === workAt)).toBe(true);
    expect(request.workProduct).toHaveLength(1);
    expect(request.updatedAtEpoch).toBe(workAt);
    h.ask(1, 2, NOW - 5000);
    expect(h.first(h.read()).updatedAtEpoch).toBe(NOW - 5000);
  } finally { h.database.close(); }
});

test.each([
  ['before every work-state update', NOW - 1_800_000, NOW - 600_000],
  ['before the request window, after an older work-state update', NOW - REQUEST_WINDOW_MS - 86_400_000, NOW - 2 * REQUEST_WINDOW_MS],
])('a product recorded %s stays on its request', (_when, publishedAt, workAt) => {
  const h = history();
  try {
    const callId = h.publish(publishedAt);
    const fields = { task: 'Send the report', status: 'done' };
    h.database.prepare(`INSERT INTO work_state_entries(project, list_name, fields, created_at, created_at_epoch)
      VALUES ('repo', 'report', ?, ?, ?)`).run(JSON.stringify(fields), new Date(workAt).toISOString(), workAt);
    h.capture(workAt, 'work_state_write', { list: 'report', fields }, { ok: true });
    const request = h.first(h.read());
    expect(request.items).toHaveLength(1);
    expect(request.workProduct.map((product: any) => product.sourceRef)).toEqual([{ kind: 'tool-use', id: callId }]);
  } finally { h.database.close(); }
});

test('failed and awaiting-submission PR calls do not advance request activity', () => {
  const h = history();
  try {
    const input = { owner: 'example', repo: 'project', title: 'Review this change', head: 'feature', base: 'main' };
    const created = { id: '1234', url: 'https://github.com/example/project/pull/42' };
    for (const response of [
      { isError: true, structuredContent: created },
      { status: 'awaiting_user_submission', ...created },
      { error: 'Creation refused', ...created },
      { content: [{ type: 'text', text: `Open this prefilled form: ${created.url}` }] },
    ]) h.capture(NOW - 1000, 'mcp__github__create_pull_request', input, response);
    const view = h.read();
    expect(h.first(view).workProduct).toEqual([]);
    expect(h.first(view).updatedAtEpoch).toBe(firstAsk);
    expect(view.humanRequests[0].original.text).toBe('Build requested feature 2');
  } finally { h.database.close(); }
});

test('known product times still advance activity when another shared product has no timestamp', () => {
  const h = history();
  try {
    const products = [
      { kind: 'document', title: 'Undated earlier output', url: 'https://example.com/undated', atEpoch: null },
      { kind: 'document', title: 'A recent saved output', url: 'https://example.com/recent', atEpoch: NOW - 1000 },
    ];
    const request = h.first(h.read({ sharedProducts: [{ conversationKey: JSON.stringify(['conversation', 'codex', 'session-1']), products }] }));
    expect(request.workProduct).toHaveLength(2);
    expect(request.updatedAtEpoch).toBe(NOW - 1000);
    // Legacy review adoption still requires every source time to be known.
    expect(request.sourceProductRecordedAtEpoch).toBeNull();
    products[1].atEpoch = 0;
    expect(h.first(h.read({ sharedProducts: [{ conversationKey: JSON.stringify(['conversation', 'codex', 'session-1']), products }] })).updatedAtEpoch).toBe(firstAsk);
  } finally { h.database.close(); }
});
