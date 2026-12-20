import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';

async function post(url, payload, headers = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw Error('Request failed');
  return response.json();
}

function worker(env, path, body) {
  const port = Number(env.CLAUDE_MEM_WORKER_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid worker port');
  const token = env.CLAUDE_MEM_LOCAL_API_TOKEN;
  return post('http://127.0.0.1:' + port + path, body, token ? { 'X-Claude-Mem-Token': token } : {});
}

async function recall(env) {
  const project = env.CM_PROJECT;
  const id = Number(env.CM_NOTE_ID);
  if (!project || !/^[\w.-]+$/.test(project) || !Number.isSafeInteger(id) || id < 1) {
    throw Error('Select a project and note');
  }
  const rows = await worker(env, '/api/observations/batch', { ids: [id], project, projects: [project] });
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== id || rows[0].project !== project) {
    throw Error('Unexpected observation');
  }
  const text = rows[0].narrative;
  if (typeof text !== 'string' || !text.trim() || text.length > 500 || /<\/?private\b/i.test(text)) {
    throw Error('Select a short public note');
  }
  return text;
}

export function webhook(env) {
  if (!/^[a-zA-Z0-9_-]{32,}$/.test(env.VAPI_SECRET ?? '') || !env.APPROVED_TEXT?.trim()) {
    throw Error('Set a dedicated secret and approved public note');
  }
  const expected = Buffer.from('Bearer ' + env.VAPI_SECRET);
  const server = createServer(async (req, res) => {
    const end = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || req.url !== '/recall') return end(404);
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return end(401);
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 256 * 1024) return end(413);
        chunks.push(chunk);
      }
      const { message } = JSON.parse(Buffer.concat(chunks).toString());
      const calls = message?.toolCallList;
      if (message?.type !== 'tool-calls' || !Array.isArray(calls) || !calls.length ||
          calls.some(c => typeof c?.id !== 'string' || !c.id) ||
          new Set(calls.map(c => c.id)).size !== calls.length) return end(400);

      // A batch can repeat the same tool. Resolve the approved note once per request.
      let pending;
      const results = await Promise.all(calls.map(async ({ id: toolCallId, function: fn }) => {
        const args = fn?.arguments ?? {};
        if (fn?.name !== 'recall_handoff' || typeof args !== 'object' ||
            Array.isArray(args) || Object.keys(args).length) {
          return { toolCallId, error: 'Unsupported tool or arguments' };
        }
        try {
          pending ??= recall(env);
          const result = await pending;
          if (result === env.APPROVED_TEXT) return { toolCallId, result };
        } catch {
          // Do not include worker errors or request data in the voice response.
        }
        return { toolCallId, error: 'Handoff unavailable' };
      }));
      end(200, { results });
    } catch {
      end(400);
    }
  });
  server.requestTimeout = 10000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  webhook(process.env).listen(8787, '127.0.0.1');
}
