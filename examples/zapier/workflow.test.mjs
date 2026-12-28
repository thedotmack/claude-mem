import test from 'node:test';
import assert from 'node:assert/strict';

const note = { id: 7, project: 'demo', narrative: 'Node.js release schedule' };
const env = {
  CM_PROJECT: 'demo', CM_NOTE_ID: '7', APPROVED_TEXT: note.narrative,
  CLAUDE_MEM_WORKER_PORT: '37777', CLAUDE_MEM_LOCAL_API_TOKEN: 'local-only',
  ZAPIER_HOOK_URL: 'https://hooks.zapier.com/hooks/catch/123/mock/',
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
    await assert.rejects(run(env, 'send'));
  }
  await assert.rejects(run({ ...env, APPROVED_TEXT: undefined }, 'send'));
  assert.equal(spy.mock.callCount(), 6);
});

test('a project named after its repository is accepted, a blank one is not', async t => {
  const spy = t.mock.method(globalThis, 'fetch', async (_url, options) =>
    Response.json([{ ...note, project: JSON.parse(options.body).project }]));
  assert.deepEqual(await run({ ...env, CM_PROJECT: 'org/repo' }, 'preview'), { text: note.narrative });
  await assert.rejects(run({ ...env, CM_PROJECT: ' ' }, 'preview'), /Select a project/);
  assert.equal(spy.mock.callCount(), 1);
});

test('no automatic retry on provider failure', async t => {
  const spy = mockWorker(t, [note], () => new Response('', { status: 503 }));
  await assert.rejects(run(env, 'send'), /Request failed/);
  assert.equal(spy.mock.callCount(), 2);
});

test('only the approved handoff goes to a Catch Hook', async t => {
  const spy = mockWorker(t, [note], (url, body, headers) => {
    assert.equal(url, env.ZAPIER_HOOK_URL);
    assert.deepEqual(body, { handoff: note.narrative });
    assert.equal(headers['X-Claude-Mem-Token'], undefined);
    return Response.json({ status: 'success' });
  });
  assert.deepEqual(await run(env, 'send'), { accepted: true });
  await assert.rejects(run({ ...env, ZAPIER_HOOK_URL: 'https://example.org' }, 'send'));
  assert.equal(spy.mock.callCount(), 3);
});

test('explicit reviews have stable fingerprints and require a matching receipt', async t => {
  const keys = [];
  mockWorker(t, [note], (url, body) => {
    assert.equal(url, 'http://127.0.0.1:37777/api/memory/save');
    assert.equal(body.project, 'demo');
    keys.push(body.metadata.sourceFingerprint);
    return Response.json({ success: true, id: 9, project: body.text === 'ok' ? 'demo' : 'other' });
  });
  for (let i = 0; i < 2; i++) assert.deepEqual(await run({ ...env, REVIEW_RESULT: 'ok' }, 'save'), { saved: 9 });
  await assert.rejects(run({ ...env, REVIEW_RESULT: 'changed' }, 'save'), /unconfirmed/);
  assert.match(keys[0], /^[a-f0-9]{64}$/);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
});
