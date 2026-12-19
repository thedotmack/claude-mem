import { describe, expect, it } from 'bun:test';
import { createCookieJar, cookieJarTools } from '../../src/servers/cookie-jar.js';

const input = { repo: 'garden/app', runId: '123', purpose: 'Check preview build', minutes: 60 };
const lookup = { team: 'garden', project: 'app', purpose: 'Find a ready preview', minutes: 60 };
const runPath = 'repos/garden/app/actions/runs/123';
function fixture() {
  const ops: string[] = [], paths: string[] = [];
  let saved: any, reads = 0;
  const createdAt = Date.now();
  const f = {
    ops, paths, owner: 'first', login: 'dev', worker: true, state: 'pending', streams: 0,
    expiresAt: createdAt + 3_600_000, tamper: false, stopAt: '', newLoginAfterRead: false, wrongRun: false,
    url: 'https://app-1842-garden.vercel.app' as string | null, grantedMinutes: undefined as number | undefined,
    wrongReceipt: false,
    async vercelUser() { paths.push('vercelUser'); return f.login; },
    async findPreview(team: string, project: string) {
      paths.push(team + '/' + project);
      if (f.newLoginAfterRead) f.login = 'different';
      return { url: f.url };
    },
    onStream: () => new Response('event: ready\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
    async github(path: string) {
      paths.push(path);
      if (path === 'user') return { login: f.login };
      expect(path).toBe(runPath);
      if (f.newLoginAfterRead) f.login = 'different';
      return { id: f.wrongRun ? 124 : 123, status: 'completed', conclusion: 'success',
        privateFields: 'do not return', repository: { full_name: 'garden/app' } };
    },
    async fetch(url: string, init: RequestInit) {
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe('Bearer fixture-only');
      expect(headers.get('X-User-Id')).toBe('first');
      expect(init.redirect).toBe('error');
      expect(init.credentials).toBe('omit');
      if (url.endsWith('/events')) {
        expect(url).toBe('https://cmem.ai/api/cookie-jar/events');
        f.streams++;
        return f.onStream();
      }
      expect(url).toBe('https://cmem.ai/api/cookie-jar/agent');
      const body = JSON.parse(init.body as string);
      ops.push(body.op);
      if (body.op === 'request') {
        saved = body;
        if (!saved.terms.provider) expect(saved.terms).toEqual({ ...input, githubUser: 'dev', agent: 'MCP example' });
        expect(saved.nonce).toMatch(/^[\w-]{43}$/);
      } else expect(body).toEqual({
        id: saved.id, op: body.op, nonce: saved.nonce,
        ...(saved.terms.provider && body.op === 'receipt' && { result: { url: f.url } }),
      });
      if (body.op === f.stopAt) f.state = 'revoked';
      if (body.op === 'receipt' && f.state === 'approved') ++reads;
      return Response.json({
        id: saved.id, terms: f.tamper ? { ...saved.terms, runId: '3344' } : saved.terms,
        grantedMinutes: f.grantedMinutes,
        result: f.wrongReceipt ? { url: 'https://other.vercel.app' } : body.result,
        state: f.state, createdAt, expiresAt: f.expiresAt, reads, lastReadAt: reads ? Date.now() : null,
      });
    },
  };
  const jar = createCookieJar({
    agent: () => 'MCP example', worker: () => f.worker, credentials: () => ({ userId: f.owner, token: 'fixture-only' }),
    vercelUser: () => f.vercelUser(), findPreview: (team, project) => f.findPreview(team, project),
    github: path => f.github(path), fetch: (url, init) => f.fetch(url, init),
  });
  return Object.assign(f, jar, { saved: () => saved });
}

describe('agent-scoped GitHub Actions status', () => {
  it('reuses the same approval when the publish acknowledgement is lost', async () => {
    const f = fixture();
    const send = f.fetch.bind(f);
    let first: unknown;
    f.fetch = async (url, init) => {
      const result = await send(url, init);
      if (!first) { first = f.saved(); throw new Error('dropped'); }
      return result;
    };
    const { id } = await f.request(input);
    expect(f.saved()).toEqual(first);
    expect(f.ops).toEqual(['request','request']);
    expect((await f.read({id})).state).toBe('pending');
  });

  it('reuses an identical pending or approved GitHub request after checking the decision', async () => {
    const f = fixture();
    const { id } = await f.request(input);
    expect(await f.request(input)).toMatchObject({ id, state: 'pending' });
    f.state = 'approved';
    expect(await f.request(input)).toMatchObject({ id, state: 'approved' });
    expect(f.ops).toEqual(['request', 'status', 'status']);
    expect(f.paths).not.toContain(runPath);
  });

  it('does not read until authenticated use, and returns only a receipted result', async () => {
    const f = fixture();
    const request = await f.request(input);
    expect(request.link).toBe('https://cmem.ai/cookie-jar?request=' + request.id);
    expect(JSON.stringify(request)).not.toContain(f.saved().nonce);
    expect((await f.read({ id: request.id })).state).toBe('pending');
    expect(f.paths).toEqual(['user']);
    f.state = 'approved';
    const result = await f.read({ id: request.id });
    expect(f.ops).toEqual(['request', 'status', 'status', 'use', 'receipt']);
    expect(f.paths).toEqual(['user','user',runPath,'user']);
    expect(result).toMatchObject({ run: { status: 'completed', conclusion: 'success' } });
    for (const value of [f.saved().nonce, 'fixture-only', 'do not return']) expect(JSON.stringify(result)).not.toContain(value);
    await f.read({ id: request.id });
    expect(f.paths.filter(x => x === runPath)).toHaveLength(2);
    f.state = 'revoked';
    expect((await f.read({ id: request.id })).state).toBe('revoked');
    expect(f.paths.filter(x => x === runPath)).toHaveLength(2);
  });

  it('rejects unrecognized or reassigned requests, server runtime and other CMEM owners', async () => {
    const f = fixture();
    const { id } = await f.request(input);
    await expect(fixture().read({ id })).rejects.toThrow('original');
    await expect(f.read({ id, runId: '999' })).rejects.toThrow('original');
    f.worker = false;
    await expect(f.read({ id })).rejects.toThrow('local');
    f.worker = true;
    f.owner = 'second';
    await expect(f.read({ id })).rejects.toThrow('original');
    expect(f.ops).toEqual(['request']);
  });

  it('refuses malformed targets and purpose before contacting any service', async () => {
    const f = fixture();
    for (const change of [{repo:'bad/..'}, {repo:'a/b?x=1'}, {repo:'https://github.com/a/b'},
      {runId:'123/artifacts'}, {runId:'-XPOST'}, {purpose:'hello\u202e'}, {purpose:''}, {minutes:61}, {extra:1}]) {
      await expect(f.request({ ...input, ...change })).rejects.toThrow();
    }
    expect(f.paths).toEqual([]);
    expect(f.ops).toEqual([]);
  });

  it('refuses a changed account, run, or grant deadline', async () => {
    const f = fixture();
    const { id } = await f.request(input);
    f.state = 'approved';
    f.login = 'second';
    await expect(f.read({ id })).rejects.toThrow('account changed');
    f.login = 'dev';
    f.tamper = true;
    await expect(f.read({ id })).rejects.toThrow('terms');
    f.tamper = false;
    f.expiresAt += 900_000;
    await expect(f.read({ id })).rejects.toThrow('duration');
    f.expiresAt = Date.now() - 1;
    expect((await f.read({ id })).state).toBe('expired');
    expect(f.paths).not.toContain(runPath);
  });

  it('will not slide an existing deadline forward on a later read', async () => {
    const f = fixture();
    const { id } = await f.request(input);
    f.state = 'approved';
    f.expiresAt = Date.now() + 60_000;
    await f.read({ id });
    f.expiresAt += 1_000;
    await expect(f.read({ id })).rejects.toThrow('duration');
    expect(f.paths.filter(x => x === runPath)).toHaveLength(1);
  });

  it.each(['denied', 'revoked', 'expired'])('does not read a %s request', async state => {
    const f = fixture();
    const { id } = await f.request(input);
    f.state = state;
    expect((await f.read({ id, waitSeconds: 1 })).state).toBe(state);
    expect(f.paths).not.toContain(runPath);
    expect(f.streams).toBe(0);
  });

  it.each(['use','receipt'])('suppresses results when revoked at %s', async op => {
    const f = fixture();
    const { id } = await f.request(input);
    f.state = 'approved';
    f.stopAt = op;
    const result = await f.read({ id });
    expect(result.state).toBe('revoked');
    expect(result).not.toHaveProperty('run');
    expect(f.paths.includes(runPath)).toBe(op === 'receipt');
  });

  it.each(['newLoginAfterRead','wrongRun'] as const)('suppresses provider changes (%s)', async key => {
    const f = fixture();
    const { id } = await f.request(input);
    f.state = 'approved';
    f[key] = true;
    await expect(f.read({ id })).rejects.toThrow();
    expect(f.ops).not.toContain('receipt');
  });

  it('treats events only as hints and catches up when the stream reconnects', async () => {
    const f = fixture();
    const { id } = await f.request(input);
    f.onStream = () => {
      if (f.streams === 2) f.state = 'approved';
      return new Response('event: ready\ndata: {}\n\nevent: change\ndata: {"state":"approved"}\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    };
    expect(await f.read({ id, waitSeconds: 3 })).toHaveProperty('run');
    expect(f.streams).toBe(2);
    expect(f.ops).toEqual(['request','status','status','status','status','use','receipt']);
    expect(f.paths.filter(x => x === runPath)).toHaveLength(1);
  });

  it('keeps the same request after a bounded wait and supports cancellation', async () => {
    const f = fixture();
    const { id } = await f.request(input);
    expect(await f.read({ id, waitSeconds: 1 })).toMatchObject({ id, state: 'pending' });
    const aborted = new AbortController();
    aborted.abort();
    await expect(f.read({ id }, aborted.signal)).rejects.toThrow();
    f.state = 'approved';
    expect(await f.read({ id })).toHaveProperty('run');
    expect(f.ops.filter(x => x === 'request')).toHaveLength(1);
  });

  it('never exposes internal errors through MCP', async () => {
    const [request] = cookieJarTools(() => 'test', () => { throw new Error('private data'); });
    const result = await request.handler(input);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private data');
  });
});

describe('agent-scoped Vercel preview', () => {
  it('coalesces identical requests and returns only the ready URL confirmed by the receipt', async () => {
    const f = fixture();
    const [a, b] = await Promise.all([f.preview(lookup), f.preview(lookup)]);
    expect(a).toEqual(b);
    expect(f.saved().terms).toEqual({ ...lookup, provider: 'vercel', vercelUser: 'dev', agent: 'MCP example' });
    expect(f.ops).toEqual(['request', 'status']);
    const { id } = a;
    expect(await f.read({ id })).toMatchObject({ state: 'pending' });
    expect(f.paths).not.toContain('garden/app');
    f.grantedMinutes = 15;
    f.expiresAt = Date.now() + 900_000;
    f.onStream = () => {
      f.state = 'approved';
      return new Response('event: ready\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    };
    const read = await f.read({ id, waitSeconds: 3 });
    expect(read).toMatchObject({ id, state: 'approved', preview: { url: f.url } });
    expect(f.paths.slice(-3)).toEqual(['vercelUser', 'garden/app', 'vercelUser']);
    expect(f.ops.slice(-2)).toEqual(['use', 'receipt']);
    expect(await f.preview(lookup)).toMatchObject({ id, state: 'approved' });
    f.url = null;
    expect(await f.read({ id })).toMatchObject({ id, preview: { url: null } });
    f.state = 'revoked';
    expect(await f.preview(lookup)).toMatchObject({ id, state: 'revoked' });
    expect(f.ops.filter(x => x === 'request')).toHaveLength(1);
  });

  it('requires a new decision for a changed project, purpose, duration or user', async () => {
    const f = fixture();
    const { id } = await f.preview(lookup);
    for (const change of [{ project: 'other' }, { team: 'other' }, { purpose: 'Another task' }, { minutes: 15 }]) {
      expect((await f.preview({ ...lookup, ...change })).id).not.toBe(id);
    }
    f.login = 'second';
    expect((await f.preview(lookup)).id).not.toBe(id);
    expect(f.ops).toHaveLength(6);
  });

  it('rejects invalid targets before checking the Vercel account', async () => {
    const f = fixture();
    for (const change of [{team:'-bad'}, {project:'../x'}, {project:'--token'}, {project:'A'}, {team:'a'.repeat(64)},
      {minutes:30}, {purpose:''}, {extra:1}]) await expect(f.preview({ ...lookup, ...change })).rejects.toThrow();
    expect(f.paths).toEqual([]);
    expect(f.ops).toEqual([]);
  });

  it('rejects changes to owner duration and account before looking up a preview', async () => {
    const f = fixture();
    const { id } = await f.preview(lookup);
    f.state = 'approved';
    f.grantedMinutes = 240;
    await expect(f.read({ id })).rejects.toThrow('duration');
    f.grantedMinutes = 15;
    await expect(f.read({ id })).rejects.toThrow('duration');
    f.expiresAt = Date.now() + 60_000;
    f.login = 'second';
    await expect(f.read({ id })).rejects.toThrow('account changed');
    expect(f.paths).not.toContain('garden/app');
  });

  it('rejects a changed account after lookup, prior to a receipt', async () => {
    const f = fixture();
    const { id } = await f.preview(lookup);
    f.state = 'approved';
    f.newLoginAfterRead = true;
    await expect(f.read({ id })).rejects.toThrow('account changed');
    expect(f.ops).not.toContain('receipt');
  });

  it('rejects unexpected URL shapes and inconsistent receipts', async () => {
    const f = fixture();
    const { id } = await f.preview(lookup);
    f.state = 'approved';
    for (const url of ['http://x.vercel.app', 'https://x.y.vercel.app', 'https://x.vercel.app?test',
      'https://x.vercel.app/', 'https://x.vercel.app.example', 'https://example.com@x.vercel.app']) {
      f.url = url;
      await expect(f.read({ id })).rejects.toThrow();
    }
    expect(f.ops).not.toContain('receipt');
    f.url = 'https://app-1842.vercel.app';
    f.wrongReceipt = true;
    await expect(f.read({ id })).rejects.toThrow('confirm');
  });

  it.each(['use', 'receipt'])('suppresses preview upon revocation at %s', async op => {
    const f = fixture();
    const { id } = await f.preview(lookup);
    f.state = 'approved';
    f.stopAt = op;
    const read = await f.read({ id });
    expect(read.state).toBe('revoked');
    expect(read).not.toHaveProperty('preview');
    expect(f.paths.includes('garden/app')).toBe(op === 'receipt');
  });
});
