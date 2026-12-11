import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Isolate import-time path resolution and never touch the owner's log files.
const fixture = String.raw`
  import express from 'express';
  import { once } from 'node:events';
  import { appendFileSync, writeFileSync, renameSync } from 'node:fs';
  import { join } from 'node:path';
  import { LogsRoutes } from './src/services/worker/http/routes/LogsRoutes.ts';
  import { paths } from './src/shared/paths.ts';
  const app = express();
  let activeStream;
  let streamWrites = 0;
  app.use((req, res, next) => {
    if (req.path === '/api/logs/events' && !req.headers.origin) {
      activeStream = { socket: req.socket, response: res, prior: new Set(req.socket.listeners('close')) };
      const write = res.write.bind(res);
      res.write = (...args) => { streamWrites++; return write(...args); };
    }
    next();
  });
  new LogsRoutes().setupRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const abort = new AbortController();
  try {
    const refused = await fetch(url + '/api/logs/events', { headers: { origin: 'http://localhost:3000' } });
    if (refused.status !== 403) throw new Error('foreign stream was not denied');
    const response = await fetch(url + '/api/logs/events', { signal: abort.signal });
    if (!response.ok || !response.headers.get('content-type').startsWith('text/event-stream')) throw new Error('SSE not open');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffered = '';
    async function readUntil(marker) {
      while (!buffered.includes(marker)) {
        const result = await reader.read();
        if (result.done) throw new Error('stream ended');
        buffered += decoder.decode(result.value);
      }
      buffered = buffered.slice(buffered.indexOf(marker) + marker.length);
    }
    await readUntil('retry: 1000\n\n');
    const pending = reader.read();
    const idle = await Promise.race([pending.then(() => false), Bun.sleep(700).then(() => true)]);
    if (!idle) throw new Error('unexpected idle data');
    const path = join(paths.logsDir(), 'claude-mem-' + new Date().toISOString().split('T')[0] + '.log');
    appendFileSync(path, 'first\n');
    const first = await pending;
    buffered += decoder.decode(first.value);
    await readUntil('event: changed\ndata: {}\n\n');
    let snapshot = await (await fetch(url + '/api/logs')).json();
    if (!snapshot.logs.includes('first')) throw new Error('append not visible');
    writeFileSync(path + '.new', 'replacement\n');
    renameSync(path + '.new', path);
    await readUntil('event: changed\ndata: {}\n\n');
    snapshot = await (await fetch(url + '/api/logs')).json();
    if (snapshot.logs !== 'replacement') throw new Error('replacement not visible');
    writeFileSync(path, '');
    await readUntil('event: changed\ndata: {}\n\n');
    snapshot = await (await fetch(url + '/api/logs')).json();
    if (snapshot.logs !== '') throw new Error('truncation not visible');
    // Bun can report an idle client disconnect on the socket alone. Exercise
    // that path explicitly rather than waiting for the next heartbeat.
    const { socket, response: streamResponse, prior } = activeStream;
    const cleanup = socket.listeners('close').find(listener =>
      !prior.has(listener) && streamResponse.listeners('close').includes(listener));
    if (!cleanup) throw new Error('missing socket disconnect cleanup');
    if (!streamResponse.listeners('error').includes(cleanup)) throw new Error('missing response error cleanup');
    socket.emit('close');
    if (socket.listeners('close').includes(cleanup) ||
        streamResponse.listeners('close').includes(cleanup) ||
        streamResponse.listeners('error').includes(cleanup)) {
      throw new Error('disconnect cleanup listeners retained');
    }
    const writesAtClose = streamWrites;
    appendFileSync(path, 'after close');
    await Bun.sleep(700);
    if (streamWrites !== writesAtClose) throw new Error('closed stream still writing');
    console.log('LOG_EVENTS_OK');
  } finally {
    abort.abort();
    server.closeAllConnections();
    server.close();
  }
`;

it('guards the log stream and delivers only change notifications for append, replacement and clear', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cm-log-events-'));
  try {
    const child = Bun.spawn([process.execPath, '-e', fixture], {
      cwd: join(import.meta.dir, '../../../..'),
      env: { ...process.env, HOME: root, USERPROFILE: root, CLAUDE_MEM_DATA_DIR: root },
      stdout: 'pipe', stderr: 'pipe',
    });
    const timeout = setTimeout(() => child.kill(), 12_000);
    try {
      const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      if (code !== 0) throw new Error(stdout + stderr);
      expect(stdout).toContain('LOG_EVENTS_OK');
    } finally { clearTimeout(timeout); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 15_000);
