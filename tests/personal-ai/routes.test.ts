import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPersonalAiService, PERSONAL_AI_MENU } from '../../src/services/personal-ai/service.js';
import { writeChoices } from '../../plugin/ui/personal-ai/core.mjs';
import { PersonalAiRoutes } from '../../src/services/worker/http/routes/PersonalAiRoutes.js';

const OURS = { 'x-personal-ai': '1', 'content-type': 'application/json' };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
let root: string, dir: string, server: Server, base: string, routes: PersonalAiRoutes, painted: string[];

const call = async (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = OURS) => {
  const reply = await fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body: body instanceof Uint8Array ? body : JSON.stringify(body) }) });
  return { status: reply.status, headers: reply.headers, body: await reply.clone().json().catch(() => null), bytes: new Uint8Array(await reply.arrayBuffer()) };
};

beforeAll(async () => {
  dir = join(tmpdir(), 'pai-routes-not-started'); // the service looks at the folder as soon as it is made
  const service = createPersonalAiService({
    dir: () => dir, hidePasswords: () => {}, hidesPasswords: () => true,
    topOfMind: { isOn: () => false, sync: () => ({ entries: 2, leftOut: ['x'], changed: 1 }), refresh: () => {}, off: () => 3, opened: () => {}, said: () => {} },
    photoSearch: () => ({ find: async () => ({ src: '/api/me/pictures/a.jpg', by: 'B', link: 'https://commons.wikimedia.org/c' }) }) as never,
    planPictures: () => ({ left: async () => 7, draw: async () => null }) as never,
    painter: () => ({ state: () => null, cancel: async () => {}, ended: async () => {}, can: async () => ({ photos: true, chatgpt: false, key: null }), start: async (_: unknown, source: string) => { painted.push(source); return { done: 0, total: 2 }; } }) as never,
  });
  routes = new PersonalAiRoutes({ store: () => { throw new Error('unused'); }, written: () => {} }, service, () => readFileSync(join(import.meta.dir, '../../plugin/ui/personal-ai/index.html')));
  const app = express();
  app.use(express.json());
  routes.setupRoutes(app);
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await routes.close(); server.closeAllConnections(); server.close(); });
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'pai-routes-')); dir = join(root, 'mine'); painted = []; });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the page', () => {
  it('is served with a policy that lets nothing else in', async () => {
    const page = await call('/me', 'GET', undefined, {});
    expect(page.status).toBe(200);
    expect(new TextDecoder().decode(page.bytes)).toContain('/personal-ai/app.mjs');
    const policy = page.headers.get('content-security-policy')!;
    for (const part of ["default-src 'none'", "script-src 'self'", "connect-src 'self'", 'frame-src https://www.youtube-nocookie.com;', "frame-ancestors 'none'"]) expect(policy).toContain(part);
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('includes a subtle plain Cloud Sync link with no tracking tags in the local Personal AI UI', () => {
    const appSource = readFileSync(join(import.meta.dir, '../../plugin/ui/personal-ai/app.mjs'), 'utf8');
    expect(appSource).toContain('https://cmem.ai/cloud-sync');
    expect(appSource).not.toMatch(/https:\/\/cmem\.ai\/cloud-sync\?[^'"`\s]*(?:from=|utm_)/);
  });
});

describe('who is answered', () => {
  it('refuses another website, another page here, and a write without our header', async () => {
    const elsewhere = [{ origin: 'https://example.com' }, { origin: 'http://localhost:1' }, { 'sec-fetch-site': 'cross-site' }];
    for (const headers of elsewhere) {
      expect((await call('/api/me/state', 'GET', undefined, headers)).status).toBe(403);
      expect((await call('/api/me/start', 'POST', {}, { ...OURS, ...headers })).status).toBe(403);
    }
    expect((await call('/api/me/start', 'POST', {}, { 'content-type': 'application/json' })).status).toBe(403);
    expect((await call('/api/me/state')).body).toEqual({ exists: false });
  });

  it('refuses a request that came through another host name or a proxy', async () => {
    const port = Number(new URL(base).port);
    const status = (headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path: '/api/me/state', headers }, reply => { reply.resume(); resolve(reply.statusCode!); }).on('error', reject).end();
    });
    expect(await status({ host: 'evil.example' })).toBe(403);
    expect(await status({ 'x-forwarded-for': '10.0.0.9' })).toBe(403);
    expect(await status({})).toBe(200);
  });
});

describe('the files', () => {
  it('says there is no folder until it is made', async () => {
    expect((await call('/api/me/file/me')).status).toBe(404);
    expect((await call('/api/me/file/me', 'PUT', { text: 'x' })).body.error).toContain('npx claude-mem me start');
    expect((await call('/api/me/watch')).status).toBe(404);
    expect((await call('/api/me/sync', 'POST', {})).status).toBe(404);
    expect((await call('/api/me/start', 'POST', {})).body).toMatchObject({ ok: true, dir, hidesPasswords: true });
    expect((await call('/api/me/state')).body).toMatchObject({ exists: true, can: { photos: true }, painting: null, missing: 0 });
  });

  it('saves a file once, and hands the newer one back to whoever was behind', async () => {
    await call('/api/me/start', 'POST', {});
    const { rev } = (await call('/api/me/file/me')).body;
    const saved = await call('/api/me/file/me', 'PUT', { text: 'mine', rev });
    expect(saved).toMatchObject({ status: 200 });
    expect(await call('/api/me/file/me', 'PUT', { text: 'late', rev })).toMatchObject({ status: 409, body: { text: 'mine', rev: saved.body.rev } });
    expect((await call('/api/me/file/page', 'PUT', { text: 'x' })).status).toBe(404);
    expect((await call('/api/me/file/me', 'PUT', { text: 7 })).status).toBe(400);
  });

  it('keeps a photo and serves it, and nothing beside the pictures', async () => {
    await call('/api/me/start', 'POST', {});
    const kept = await call('/api/me/photo?for=toast', 'POST', JPEG, { 'x-personal-ai': '1', 'content-type': 'image/jpeg' });
    expect(kept.body.src).toStartWith('/api/me/pictures/me-toast.jpg?');
    const picture = await call(kept.body.src);
    expect([...picture.bytes]).toEqual([...JPEG]);
    expect(picture.headers.get('content-type')).toContain('image/jpeg');
    expect(picture.headers.get('x-content-type-options')).toBe('nosniff');
    for (const path of ['..%2Fme.md', 'me.md', '%2e%2e%2fchoices.md']) expect((await call(`/api/me/pictures/${path}`)).status).toBe(404);
    expect((await call('/api/me/photo?for=toast', 'POST', new Uint8Array([1, 2]), { 'x-personal-ai': '1', 'content-type': 'image/jpeg' })).status).toBe(400);
  });

  it('says what is wrong with a folder it cannot use', async () => {
    writeFileSync(dir, 'a file');
    expect(await call('/api/me/sync', 'POST', {})).toMatchObject({ status: 400, body: { error: expect.stringContaining('is a file') } });
  });

  it('never repeats a file name in an error', async () => {
    await call('/api/me/start', 'POST', {});
    writeFileSync(join(dir, 'pictures'), 'in the way');
    const failed = await call('/api/me/photo?for=sam-porter', 'POST', JPEG, { 'x-personal-ai': '1', 'content-type': 'image/jpeg' });
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain('sam-porter');
  });

  it('writes nothing over a file it cannot read', async () => {
    await call('/api/me/start', 'POST', {});
    writeFileSync(join(dir, 'page.json'), '{ broken');
    const refused = await call('/api/me/page', 'PATCH', { seen: { a: true } });
    expect(refused.status).toBe(422);
    expect(refused.body.error).toContain('nothing was written');
  });
});

describe('pictures and top of mind', () => {
  it('paints only on a plan or key the owner chose', async () => {
    await call('/api/me/start', 'POST', {});
    expect((await call('/api/me/paint', 'POST', {})).status).toBe(400);
    writeFileSync(join(dir, 'choices.md'), writeChoices('', PERSONAL_AI_MENU, { pictures: 'key' }));
    expect((await call('/api/me/paint', 'POST', {})).body).toEqual({ painting: { done: 0, total: 2 } });
    expect(painted).toEqual(['key']);
    expect((await call('/api/me/look', 'POST', { look: 'jam jars' })).body).toEqual({});
  });

  it('goes in and out of top of mind', async () => {
    await call('/api/me/start', 'POST', {});
    expect((await call('/api/me/sync', 'POST', {})).body).toMatchObject({ entries: 2 });
    expect((await call('/api/me/sync', 'POST', { off: true })).body).toEqual({ turnedOff: 3 });
    expect((await call('/api/me/used', 'POST', { entry: 'toast', kind: 'opened' })).body).toEqual({ ok: true });
  });

  it('tells an open page when a file changes by hand', async () => {
    await call('/api/me/start', 'POST', {});
    const stop = new AbortController();
    const reader = (await fetch(`${base}/api/me/watch`, { signal: stop.signal })).body!.getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await read()).toContain('hello');
    expect(routes.getClientCount()).toBe(1);
    writeFileSync(join(dir, 'me.md'), '# Me\n\nby hand\n');
    expect(await read()).toContain('changed');
    stop.abort();
  });
});

describe('a story’s film', () => {
  it('plays on our page in stretches, and is given to nobody else', async () => {
    expect((await call('/api/me/films/one-show')).status).toBe(404);
    await call('/api/me/start', 'POST', {});
    mkdirSync(join(dir, 'films')); writeFileSync(join(dir, 'films/one-show.mp4'), '0123456789');
    const film = await call('/api/me/films/one-show');
    expect([film.status, film.headers.get('content-type'), film.headers.get('x-content-type-options')]).toEqual([200, 'video/mp4', 'nosniff']);
    const piece = await call('/api/me/films/one-show', 'GET', undefined, { range: 'bytes=2-4' });
    expect([piece.status, new TextDecoder().decode(piece.bytes)]).toEqual([206, '234']);
    expect((await call('/api/me/state')).body.films).toEqual({ 'one-show': 'ready' });
    expect((await call('/api/me/films/one-show', 'GET', undefined, { origin: 'https://example.com' })).status).toBe(403);
    for (const id of ['gone', '..%2Fme.md', 'ONE-SHOW', 'one-show.mp4']) expect((await call(`/api/me/films/${id}`)).status).toBe(404);
  });
});
