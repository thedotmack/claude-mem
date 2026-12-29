import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { buildAgentView } from '../../../src/services/work-view/agent-view.mjs';
import { reduceWorkState, WorkStateSource } from '../../../src/services/work-view/data-source.mjs';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { WorkStateRoutes } from '../../../src/services/worker/http/routes/WorkStateRoutes.js';
import { getProjectContext } from '../../../src/utils/project-name.js';

const NOW = Date.parse('2026-10-17T16:00:00Z');
const session = {
  id: 3, project: 'repo/tree', platform_source: 'codex',
  memory_session_id: 'memory-three', content_session_id: 'session-three',
  status: 'active', started_at_epoch: NOW - 600000,
};
const first = { task: 'Build the local viewer', status: 'doing', progress: 'Started the viewer.' };
const entry = (id, fields, at) => ({ id, project: 'repo/tree', list_name: 'viewer', fields: JSON.stringify(fields), created_at_epoch: at });
const call = (id, fields, at) => ({
  id, project: 'repo/tree', platform_source: 'codex', agent_id: null, agent_type: 'main',
  session_db_id: session.id, memory_session_id: session.memory_session_id, content_session_id: session.content_session_id,
  prompt_number: 1, tool_input: JSON.stringify({ list: 'viewer', fields }), created_at_epoch: at,
});
const viewFor = (entries, calls) => buildAgentView(
  reduceWorkState(entries, { currentProject: 'repo/tree', currentProjectScope: ['repo/tree'] }),
  { sessions: [session], calls }, { now: NOW },
);
const taskRow = (view) => view.agents.flatMap((agent) => agent.work.map((work) => ({ agent, work })))
  .find(({ work }) => work.title === 'Build the local viewer');

test('a newer update without a captured call keeps the agent who did the work', () => {
  const later = { task: 'Build the local viewer', progress: 'A new saved update arrived.' };
  const view = viewFor(
    [entry(1, first, NOW - 120000), entry(2, later, NOW - 1000)],
    [call(10, first, NOW - 120000)],
  );
  const { agent, work } = taskRow(view);
  assert.equal(agent.label, 'Codex');
  assert.notEqual(agent.kind, 'unassigned');
  assert.equal(work.attribution.meaning, 'latest-linked-update-author');
  assert.equal(work.attribution.linkedEntryId, 1);
  assert.equal(work.progress.text, 'A new saved update arrived.');
  assert.equal(view.coverage.unattributedWork, 0);
});

test('a newest update that links directly is still credited as the update author', () => {
  const later = { task: 'Build the local viewer', progress: 'Finished the layout.' };
  const view = viewFor(
    [entry(1, first, NOW - 120000), entry(2, later, NOW - 1000)],
    [call(10, first, NOW - 120000), call(11, later, NOW - 1000)],
  );
  const { work } = taskRow(view);
  assert.equal(work.attribution.meaning, 'update-author');
  assert.equal(work.attribution.toolUseId, 11);
});

test('work with no linked write anywhere is still shown as unassigned', () => {
  const view = viewFor([entry(1, first, NOW - 120000)], []);
  const { agent } = taskRow(view);
  assert.equal(agent.label, 'Unassigned work');
});

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' });

// The captured arguments are not always the stored row, so these write through the real route and record the call
// with the same arguments, as PostToolUse does.
async function withWorkState(run) {
  const root = mkdtempSync(join(tmpdir(), 'cm-attribution-'));
  const checkout = join(root, 'shop');
  mkdirSync(checkout);
  git(checkout, 'init', '-q');
  git(checkout, 'commit', '-q', '--allow-empty', '-m', 'init');
  const databasePath = join(root, 'claude-mem.db');
  const store = new SessionStore(databasePath);
  const app = express();
  app.use(express.json());
  new WorkStateRoutes({ getSessionStore: () => store, getCloudSync: () => null }, join(root, 'guard.json')).setupRoutes(app);
  const server = await new Promise((done) => { const listening = app.listen(0, '127.0.0.1', () => done(listening)); });
  const sessions = new Map();
  let toolUses = 0;
  const capture = (conversation, cwd, args) => {
    const project = getProjectContext(cwd).primary;
    if (!sessions.has(conversation)) sessions.set(conversation, store.createSDKSession(conversation, project, 'Ship the checkout page', undefined, 'claude'));
    store.upsertToolUse({
      toolUseId: `toolu_${++toolUses}`, contentSessionId: conversation, sessionDbId: sessions.get(conversation), project,
      platformSource: 'claude', toolName: 'mcp__plugin_claude-mem_mcp-search__work_state_write',
      toolInput: JSON.stringify(args), toolResponse: 'Saved', promptNumber: 1,
    });
  };
  const write = async (conversation, cwd, args, { captured = true } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/work-state/entries`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cwd, ...args }),
    });
    assert.equal(response.status, 200, await response.text());
    if (captured) capture(conversation, cwd, args);
  };
  const idOf = (task) => store.db.query("SELECT MIN(id) AS id FROM work_state_entries WHERE json_extract(fields, '$.task') = ?").get(task).id;
  /** Per stored item: the conversation My Work credits, how it says so, and the status. */
  const credited = (list = 'release') => {
    const source = new WorkStateSource({ databasePath, currentProject: getProjectContext(checkout).primary });
    const { agentView } = source.read();
    source.close();
    return Object.fromEntries(agentView.agents.flatMap((agent) => agent.work.filter((work) => work.kind === 'work-state' && work.listName === list)
      .map((work) => [`${work.project} ${work.title}`, [agent.contentSessionId, work.attribution.meaning, work.status]])));
  };
  try {
    await run({ checkout, project: getProjectContext(checkout).primary, write, capture, idOf, credited });
  } finally {
    await new Promise((done) => server.close(done));
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

for (const [how, extra, status] of [
  ['with no status', {}, 'done'],
  ['with a null status', { status: null }, 'done'],
  ['as dropped, with a detail', { status: 'dropped', reason: 'superseded' }, 'dropped'],
]) {
  test(`a close by id ${how} credits the conversation that closed it`, () => withWorkState(async ({ checkout, project, write, idOf, credited }) => {
    await write('opener', checkout, { list: 'release', fields: { task: 'ship it', status: 'todo' } });
    await write('closer', checkout, { list: 'release', fields: { close_task_id: idOf('ship it'), ...extra } });

    assert.deepEqual(credited(), { [`${project} ship it`]: ['closer', 'update-author', status] });
  }));
}

// A captured call need not have saved anything: the route can have refused it.
test('captured calls that saved nothing leave the credit alone', () => withWorkState(async ({ checkout, project, write, capture, idOf, credited }) => {
  await write('opener', checkout, { list: 'later', fields: { task: 'ship it', status: 'todo' } });
  const otherList = idOf('ship it');
  await write('opener', checkout, { list: 'release', fields: { task: 'ship it', status: 'todo' } });
  capture('other', checkout, { list: 'release', fields: { close_task_id: 999 } });
  capture('other', checkout, { list: 'release', fields: { close_task_id: otherList } });
  capture('other', checkout, { list: 'later', fields: { close_task_id: otherList, task: 'ship' } });
  // The same name as the refused call above, really saved.
  await write('namer', checkout, { list: 'later', fields: { task: 'ship', status: 'doing' } });
  await write('namer', checkout, { list: 'later', fields: { task: 'ship', status: 'done' } });
  await write('closer', checkout, { list: 'release', fields: { task: 'ship it', status: 'done' } });
  await write('closer', checkout, { list: 'later', fields: { close_task_id: otherList, task: 'ship it' } });

  assert.deepEqual(credited(), { [`${project} ship it`]: ['closer', 'update-author', 'done'] });
  assert.deepEqual(credited('later'), {
    [`${project} ship it`]: ['closer', 'update-author', 'done'],
    [`${project} ship`]: ['namer', 'update-author', 'done'],
  });
}));

function addWorktree(checkout) {
  const linked = join(checkout, 'feature');
  git(checkout, 'worktree', 'add', '-q', linked);
  return linked;
}

for (const [how, close] of [['id', (id) => ({ close_task_id: id })], ['exact name', () => ({ task: 'ship it', status: 'done' })]]) {
  test(`a worktree's close of its parent's item by ${how} credits the worktree conversation`, () => withWorkState(async ({ checkout, project, write, idOf, credited }) => {
    const linked = addWorktree(checkout);
    await write('opener', checkout, { list: 'release', fields: { task: 'ship it', status: 'todo' } });
    await write('closer', linked, { list: 'release', fields: close(idOf('ship it')) });

    assert.deepEqual(credited(), { [`${project} ship it`]: ['closer', 'update-author', 'done'] });
  }));
}

test('a worktree closing its own item leaves the parent checkout\'s same-named item to the parent', () => withWorkState(async ({ checkout, project, write, credited }) => {
  const linked = addWorktree(checkout);
  await write('worktree', linked, { list: 'release', fields: { task: 'ship it', status: 'todo' } });
  await write('worktree', linked, { list: 'release', fields: { task: 'ship it', status: 'done' } });
  await write('parent', checkout, { list: 'release', fields: { task: 'ship it', status: 'done' } });

  assert.deepEqual(credited(), {
    [`${project} ship it`]: ['parent', 'update-author', 'done'],
    [`${project}/feature ship it`]: ['worktree', 'update-author', 'done'],
  });
}));

test('a worktree\'s update that closes nothing is not credited with the parent checkout\'s identical one', () => withWorkState(async ({ checkout, project, write, credited }) => {
  const update = { list: 'release', fields: { task: 'ship it', status: 'doing' } };
  await write('parent', checkout, update, { captured: false });
  await write('worktree', addWorktree(checkout), update);

  assert.deepEqual(credited()[`${project} ship it`], [null, 'unknown', 'doing']);
}));

test('identical updates from a checkout and its worktree stay with their own conversations', () => withWorkState(async ({ checkout, project, write, credited }) => {
  const linked = addWorktree(checkout);
  for (const [conversation, cwd] of [['parent', checkout], ['worktree', linked]]) {
    await write(conversation, cwd, { list: 'release', fields: { task: 'ship it', status: 'doing' } });
    await write(conversation, cwd, { list: 'notes', fields: { status: 'done' } });
  }

  assert.deepEqual(credited(), {
    [`${project} ship it`]: ['parent', 'update-author', 'doing'],
    [`${project}/feature ship it`]: ['worktree', 'update-author', 'doing'],
  });
  assert.deepEqual(credited('notes'), {
    [`${project} notes`]: ['parent', 'update-author', 'done'],
    [`${project}/feature notes`]: ['worktree', 'update-author', 'done'],
  });
}));
