import test from 'node:test';
import assert from 'node:assert/strict';

const note = { id: 7, project: 'demo', narrative: 'Node.js release schedule' };
const env = {
  CM_PROJECT: 'demo', CM_NOTE_ID: '7', APPROVED_TEXT: note.narrative,
  CLAUDE_MEM_WORKER_PORT: '37777', CLAUDE_MEM_LOCAL_API_TOKEN: 'local-only',
  VAPI_SECRET: 'x'.repeat(32),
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
import { webhook } from './workflow.mjs';
import { once } from 'node:events';

const request = globalThis.fetch;
async function connect(t) {
  const server = webhook(env).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  return (calls, token = env.VAPI_SECRET) => request('http://127.0.0.1:' + server.address().port + '/recall', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token },
    body: JSON.stringify({ message: { type: 'tool-calls', toolCallList: calls } }),
  });
}

const call = { id: 'a', function: { name: 'recall_handoff', arguments: {} } };

test('authentication and duplicate IDs are checked before recall', async t => {
  const send = await connect(t);
  const spy = mockWorker(t);
  assert.equal((await send([call], 'wrong')).status, 401);
  assert.equal((await send([call, call])).status, 400);
  assert.equal(spy.mock.callCount(), 0);
});

test('batch preserves IDs, refuses overrides and recalls once', async t => {
  const send = await connect(t);
  const spy = mockWorker(t);
  const override = { id: 'c', function: { ...call.function, arguments: { project: 'other' } } };
  const response = await send([call, { ...call, id: 'b' }, override]);
  assert.deepEqual((await response.json()).results, [
    { toolCallId: 'a', result: note.narrative },
    { toolCallId: 'b', result: note.narrative },
    { toolCallId: 'c', error: 'Unsupported tool or arguments' },
  ]);
  assert.equal(spy.mock.callCount(), 1);
});

test('wrong project or changed note returns only a per-call error', async t => {
  const send = await connect(t);
  const rows = [note];
  mockWorker(t, rows);
  for (const patch of [{ project: 'other' }, { narrative: 'changed' }, { id: 9 }]) {
    rows[0] = { ...note, ...patch };
    assert.deepEqual((await (await send([call])).json()).results, [
      { toolCallId: 'a', error: 'Handoff unavailable' },
    ]);
  }
});
