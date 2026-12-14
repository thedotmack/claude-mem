import { expect, it } from 'bun:test';
import express from 'express';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { resolve } from 'node:path';
import { ViewerRoutes } from '../../../src/services/worker/http/routes/ViewerRoutes.js';
import { createGate } from '../src/gate.js';
import { signToken } from '../src/token.js';

// Run the registered worker shell handlers without a port. Feed API operations
// and native EventSource use this same shell in feed-live.browser.test.ts.
function workerPages() {
  const app = express();
  new ViewerRoutes(null!, null!, null!, undefined, '', resolve(import.meta.dir, '../../../plugin')).setupRoutes(app);
  const requests: Request[] = [];
  const fetchPage = async (input: URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    requests.push(request);
    const url = new URL(request.url);
    const req = new IncomingMessage(new Socket());
    req.method = request.method;
    req.url = url.pathname + url.search;
    req.headers = Object.fromEntries(request.headers);
    const res = new ServerResponse(req);
    return new Promise((resolveResponse, reject) => {
      res.end = ((body?: Buffer) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.getHeaders())) headers.set(name, String(value));
        resolveResponse(new Response(body, {status: res.statusCode, headers}));
        return res;
      }) as typeof res.end;
      app(req as express.Request, res as express.Response, reject);
    });
  };
  return {requests, fetchPage};
}

it('binds the real worker shell to the signed-in account at every hosted entry point', async () => {
  const {requests, fetchPage} = workerPages();
  const publicOrigin = 'https://viewer.example';
  const ownerUserId = 'owner<&"$';
  const secret = 'account-test-secret'.repeat(3);
  const gate = createGate({publicOrigin, ownerUserId, secret, upstreamOrigin: 'http://127.0.0.1:37777',
    signInUrl: 'https://cmem.example/work', fetchImpl: fetchPage as typeof fetch});
  const open = (path: string, headers: Record<string, string> = {}) => gate(new Request(publicOrigin + path, {headers}));
  const link = signToken(secret, {sub: ownerUserId, aud: 'link', exp: Math.floor(Date.now() / 1000) + 120});
  const grant = await open('/auth?t=' + link);
  expect(grant.status).toBe(303);
  const landing = grant.headers.get('location')!;
  expect(landing).toBe('/');
  const cookie = grant.headers.get('set-cookie')!.split(';')[0];
  for (const path of [landing, '/work', '/work/', '/work-view', '/work-view/', '/work-view/index.html']) {
    const anonymous = await open(path, {Accept: 'text/html'});
    expect(anonymous.status).toBe(302);
    expect(await anonymous.text()).not.toContain(ownerUserId);
    const response = await open(path + '?view=library', {cookie, 'If-None-Match': '*', Range: 'bytes=0-120'});
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('etag')).toBeNull();
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await response.text();
    const marker = '<meta name="cmem-work-owner" data-worker content="owner&lt;&amp;&quot;$">';
    expect(html).toContain(marker);
    expect(html.indexOf(marker)).toBeLessThan(html.indexOf('<script'));
    expect(html).toContain('id="root"');
    expect(new URL(requests.at(-1)!.url).pathname).toBe('/');
    expect(new URL(requests.at(-1)!.url).search).toBe('?view=library');
  }
  const memory = await open('/viewer', {cookie});
  expect(memory.status).toBe(200);
  expect(await memory.text()).not.toContain('cmem-work-owner');
  const count = requests.length;
  const session = '/api/work-view/session';
  expect((await open(session, {'X-Work-Session': ownerUserId})).status).toBe(401);
  expect((await open(session, {cookie})).status).toBe(400);
  const verified = await open(session, {cookie, 'X-Work-Session': ownerUserId});
  expect(verified.status).toBe(200);
  expect(await verified.json()).toEqual({ok: true});
  for (const path of [session, '/api/work-view/feed/assets', '/api/work-view/events?session=previous', '/api/work-view/feed/events?session=previous']) {
    const stale = await open(path, {cookie, 'X-Work-Session': 'previous'});
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({code: 'owner_changed'});
  }
  const write = await gate(new Request(publicOrigin + '/api/work-view/feed/seen', {method: 'POST',
    headers: {origin: publicOrigin, cookie, 'X-Work-Session': 'previous'}, body: '{}'}));
  expect(write.status).toBe(409);
  expect(requests).toHaveLength(count);
});
