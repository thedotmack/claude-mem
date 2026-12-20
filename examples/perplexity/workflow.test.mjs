import test from 'node:test';
import assert from 'node:assert/strict';

const note = { id: 7, project: 'demo', narrative: 'Node.js release schedule' };
const env = {
  CM_PROJECT: 'demo', CM_NOTE_ID: '7', APPROVED_TEXT: note.narrative,
  CLAUDE_MEM_WORKER_PORT: '37777', CLAUDE_MEM_LOCAL_API_TOKEN: 'local-only',
  PERPLEXITY_API_KEY: 'test-key',
};

function mockWorker(t, rows = [note], other) {
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    const body = JSON.parse(options.body);
    if (url !== 'http://127.0.0.1:37777/api/observations/batch') return other(url, body, options.headers);
    assert.equal(options.headers['X-Claude-Mem-Token'], 'local-only');
    assert.deepEqual(body, { ids: [7], project: 'demo', projects: ['demo'] });
    return Response.json(rows);
  });
}
import { run } from './workflow.mjs';

test('preview stays local and changed or private notes cannot leave the worker', async t => {
  const rows = [note];
  const spy = mockWorker(t, rows);
  assert.deepEqual(await run(env, 'preview'), { text: note.narrative });
  for (const patch of [{ project: 'other' }, { id: 1 }, { narrative: 'changed' }, { narrative: '<private>hidden' }]) {
    rows[0] = { ...note, ...patch };
    await assert.rejects(run(env, 'search'));
  }
  await assert.rejects(run({ ...env, APPROVED_TEXT: undefined }, 'search'));
  assert.equal(spy.mock.callCount(), 6);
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
