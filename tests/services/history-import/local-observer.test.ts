import { afterEach, expect, it } from 'bun:test';
import { localChatObserver, OLLAMA_TIMEOUTS_MS } from '../../../src/services/history-import/local-observer.js';
import { IncompleteObserverOutputError } from '../../../src/services/history-import/replay.js';

/** A loopback daemon with one installed local completion model; `generate` answers /api/generate. */
function localDaemon(generate: (req: Request) => Response | Promise<Response>) {
  return Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === '/api/tags') return Response.json({models: [{name: 'local-model'}]});
    if (path === '/api/show') return Response.json({capabilities: ['completion'], model_info: {'general.architecture': 'transformer'}});
    if (path === '/api/generate') return generate(req);
    throw new Error('Unexpected request ' + path);
  }});
}

const previousHost = process.env.OLLAMA_HOST;
afterEach(() => {
  if (previousHost === undefined) delete process.env.OLLAMA_HOST;
  else process.env.OLLAMA_HOST = previousHost;
});

it('refuses a nonlocal host before any evidence or model request', async () => {
  process.env.OLLAMA_HOST = 'https://models.example.com';
  await expect(localChatObserver()).rejects.toThrow('loopback');
});

it('skips cloud and embedding-only aliases, even behind a loopback Ollama daemon', async () => {
  const seen: string[] = [];
  const endpoint = Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req) {
    const path = new URL(req.url).pathname;
    seen.push(path);
    if (path === '/api/tags') return Response.json({models:[{name:'cloud-alias'}, {name:'vector'}]});
    if (path === '/api/show') {
      const {model} = await req.json();
      return Response.json(model === 'cloud-alias'
        ? {remote_host:'https://cloud.example.com', model_info:{'general.architecture':'transformer'}}
        : {capabilities:['embedding'],model_info:{'general.architecture':'transformer'}});
    }
    throw new Error('Unexpected generation request');
  }});
  try {
    process.env.OLLAMA_HOST = String(endpoint.url);
    await expect(localChatObserver()).rejects.toThrow('No matching local Ollama chat model');
    expect(seen).toEqual(['/api/tags','/api/show','/api/show']);
  } finally { endpoint.stop(true); }
});

it('does not send model requests through an environment proxy or follow redirects', async () => {
  let forwarded = 0;
  const proxy = Bun.serve({hostname:'127.0.0.1',port:0,fetch(){forwarded++; return Response.json({});}});
  const endpoint = Bun.serve({hostname:'127.0.0.1',port:0,fetch(){return Response.redirect(proxy.url);}});
  const oldProxy = process.env.HTTP_PROXY;
  try {
    process.env.OLLAMA_HOST = String(endpoint.url);
    process.env.HTTP_PROXY = String(proxy.url);
    await expect(localChatObserver()).rejects.toThrow('HTTP 302');
    expect(forwarded).toBe(0);
  } finally {
    if (oldProxy === undefined) delete process.env.HTTP_PROXY; else process.env.HTTP_PROXY = oldProxy;
    endpoint.stop(true); proxy.stop(true);
  }
});

it('reports a reply cut at the output limit as incomplete output, not a failed request', async () => {
  const endpoint = localDaemon(() => Response.json({response: '<observation><source_id>T1', done: true, done_reason: 'length'}));
  try {
    process.env.OLLAMA_HOST = String(endpoint.url);
    const observer = await localChatObserver();
    const reply = observer.observe('system', '{}');
    await expect(reply).rejects.toBeInstanceOf(IncompleteObserverOutputError);
  } finally { endpoint.stop(true); }
});

it('stops with an error naming the wait when local Ollama does not answer in time', async () => {
  const endpoint = localDaemon(() => new Promise<Response>(() => {}));
  try {
    process.env.OLLAMA_HOST = String(endpoint.url);
    const observer = await localChatObserver(undefined, {...OLLAMA_TIMEOUTS_MS, generate: 200});
    const reply = observer.observe('system', '{}');
    await expect(reply).rejects.toThrow('did not answer /api/generate within 0.2 seconds');
    await expect(reply).rejects.not.toBeInstanceOf(IncompleteObserverOutputError);
  } finally { endpoint.stop(true); }
});

it('sends structured output schemas only for a caller that requests them', async () => {
  const requests: unknown[] = [];
  const endpoint = localDaemon(async req => {
    requests.push(await req.json());
    return Response.json({ response: '{}', done: true });
  });
  try {
    process.env.OLLAMA_HOST = String(endpoint.url);
    const observer = await localChatObserver();
    const format = { type: 'object', properties: { answer: { type: 'string' } } };
    await observer.observe('structured', '{}', format);
    await observer.observe('legacy', '{}');
    expect(requests[0]).toMatchObject({ system: 'structured', format });
    expect(requests[1]).not.toHaveProperty('format');
  } finally { endpoint.stop(true); }
});
