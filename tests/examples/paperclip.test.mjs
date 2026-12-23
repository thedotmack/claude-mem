import { expect, spyOn, test } from 'bun:test';
import { recall } from '../../examples/paperclip/recall.mjs';
import { getDefaultWorkerPort } from '../../src/shared/install-port.ts';

const companyId = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const issue = { companyId, id, identifier: 'OPS-8' };
const args = [companyId, id, 'sandbox', '42'];
const note = { id: 42, project: 'sandbox', title: 'Paperclip ' + id, narrative: 'Deploy on Tuesday' };

async function run(board, rows, calls = []) {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      calls.push([req.method, path, req.body ? await req.json() : null]);
      if (path === '/api/issues/' + id) return Response.json(board);
      if (path === '/api/observations/batch') return Response.json(rows);
      return new Response(null, { status: 404 });
    },
  });
  try {
    return await recall(args, { PAPERCLIP_PORT: server.port, CLAUDE_MEM_WORKER_PORT: server.port });
  } finally {
    server.stop(true);
  }
}

test('reads only the requested handoff and sends no memory to Paperclip', async () => {
  const calls = [];
  expect(await run(issue, [note], calls)).toEqual({
    issue: 'OPS-8', observationId: 42, handoff: 'Deploy on Tuesday',
  });
  expect(calls).toEqual([
    ['GET', '/api/issues/' + id, null],
    ['POST', '/api/observations/batch', { ids: [42], project: 'sandbox' }],
  ]);
});

test('does not contact the worker on a board mismatch', async () => {
  const calls = [];
  await expect(run({ ...issue, companyId: id }, [note], calls)).rejects.toThrow('mismatch');
  expect(calls).toHaveLength(1);
});

test('rejects missing, ambiguous and unrelated observations', async () => {
  for (const rows of [[], [note, note], [{ ...note, project: 'other' }], [{ ...note, id: 43 }],
    [{ ...note, title: 'Other task' }], [{ ...note, narrative: null }]]) {
    await expect(run(issue, rows)).rejects.toThrow('No matching handoff');
  }
});

test('rejects malformed identifiers before making requests', async () => {
  await expect(recall([companyId, '../other', 'sandbox', '42'])).rejects.toThrow('Expected');
  await expect(recall([companyId, id, 'sandbox', '0'])).rejects.toThrow('Expected');
});

test('reports service status without echoing a response body or following redirects', async () => {
  for (const status of [403, 302]) {
    let count = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        count++;
        return new Response('private diagnostic', { status, headers: { Location: '/other' } });
      },
    });
    try {
      const message = status === 403 ? 'Paperclip request failed HTTP 403' : 'Paperclip request failed';
      await expect(recall(args, { PAPERCLIP_PORT: server.port })).rejects.toThrow(new Error(message));
      expect(count).toBe(1);
    } finally {
      server.stop(true);
    }
  }
});

test("uses the worker's own default port, and asks for it where there is no uid", async () => {
  const urls = [];
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async url => {
    urls.push(String(url));
    return Response.json(urls.length === 1 ? issue : [note]);
  });
  const getuid = process.getuid;
  try {
    if (getuid) await recall(args, {});
    process.getuid = undefined; // Windows
    await expect(recall(args, {})).rejects.toThrow('Set CLAUDE_MEM_WORKER_PORT');
  } finally {
    process.getuid = getuid;
    fetchSpy.mockRestore();
  }
  if (getuid) expect(urls[1]).toBe('http://127.0.0.1:' + getDefaultWorkerPort() + '/api/observations/batch');
});
