import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from './workflow.mjs';

const note = { id: 7, project: 'demo', narrative: 'Node.js release schedule' };
const env = {
  CM_PROJECT: 'demo', CM_NOTE_ID: '7', APPROVED_TEXT: note.narrative,
  CLAUDE_MEM_WORKER_PORT: '37777', CLAUDE_MEM_LOCAL_API_TOKEN: 'local-only',
  PERPLEXITY_API_KEY: 'test-key',
};

function mockWorker(t, rows = [note], other, project = note.project) {
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    const body = JSON.parse(options.body);
    if (url !== 'http://127.0.0.1:37777/api/observations/batch') return other(url, body, options.headers);
    assert.equal(options.headers['X-Claude-Mem-Token'], 'local-only');
    assert.deepEqual(body, { ids: [7], project, projects: [project] });
    return Response.json(rows);
  });
}

test('preview preserves the full org/repo project name', async t => {
  const project = 'org/repo';
  mockWorker(t, [{ ...note, project }], undefined, project);
  assert.deepEqual(await run({ ...env, CM_PROJECT: project }, 'preview'), { text: note.narrative });
});

test('preview stays local and changed or private notes cannot leave the worker', async t => {
  const rows = [note];
  const spy = mockWorker(t, rows);
  assert.deepEqual(await run(env, 'preview'), { text: note.narrative });
  for (const patch of [{ project: 'other' }, { id: 1 }, { narrative: 'changed' }, { narrative: '<private>hidden' }]) {
    rows[0] = { ...note, ...patch };
    await assert.rejects(run(env, 'search'));
  }
  assert.equal(spy.mock.callCount(), 5);
});

test('missing approval stops a valid public note before Search', async t => {
  const spy = mockWorker(t);
  await assert.rejects(run({ ...env, APPROVED_TEXT: undefined }, 'search'), /Check approval and API key/);
  assert.equal(spy.mock.callCount(), 1);
});

test('no automatic retry on provider failure', async t => {
  const spy = mockWorker(t, [note], () => new Response('', { status: 503 }));
  await assert.rejects(run(env, 'search'), /Request failed/);
  assert.equal(spy.mock.callCount(), 2);
});

test('only the approved query and provider credentials reach Search', async t => {
  const source = { title: 'Release', url: 'https://example.org' };
  const reply = { results: [{ ...source, snippet: 'ignored' }] };
  mockWorker(t, [note], (url, body, headers) => {
    assert.equal(url, 'https://api.perplexity.ai/search');
    assert.deepEqual(body, { query: note.narrative, max_results: 3 });
    assert.equal(headers.Authorization, 'Bearer test-key');
    assert.equal(headers['X-Claude-Mem-Token'], undefined);
    return Response.json(reply);
  });
  assert.deepEqual(await run(env, 'search'), [source]);
  reply.results = null;
  await assert.rejects(run(env, 'search'), /Invalid search/);
});
