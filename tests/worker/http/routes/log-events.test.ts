import { expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogsRoutes } from '../../../../src/services/worker/http/routes/LogsRoutes.js';

it('pushes initial catch-up and file changes without idle events, then releases the watcher', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cm-log-events-'));
  const directory = join(root, 'logs');
  mkdirSync(directory);
  const file = join(directory, `claude-mem-${new Date().toISOString().slice(0, 10)}.log`);
  writeFileSync(file, 'initial\n');
  const app = express();
  const routes = new LogsRoutes();
  Object.assign(routes, { getLogFilePath: () => file });
  routes.setupRoutes(app);
  const server = await new Promise<Server>(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const controller = new AbortController();
  try {
    const address = server.address() as { port: number };
    const response = await fetch(`http://127.0.0.1:${address.port}/api/logs/events`, { signal: controller.signal });
    expect(response.status).toBe(200);
    expect(routes.getClientCount()).toBe(1);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader = response.body!.getReader();
    const initial = await reader.read();
    expect(new TextDecoder().decode(initial.value)).toContain('data: changed');
    let received = '';
    void (async () => {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) received += new TextDecoder().decode(chunk.value);
    })().catch(() => {}); // the abort below ends the read
    // macOS can still report this test's own first write after the watch began.
    await Bun.sleep(1000);
    received = '';
    await Bun.sleep(2200);
    expect(received).toBe('');
    appendFileSync(file, 'new\n');
    for (let n = 0; n < 300 && !received; n++) await Bun.sleep(10);
    expect(received).toContain('data: changed');
    controller.abort();
    const state = routes as unknown as { logWatch: unknown; logClients: Set<unknown> };
    for (let n = 0; n < 100 && state.logClients.size; n++) await Bun.sleep(10);
    expect(state.logClients.size).toBe(0);
    expect(routes.getClientCount()).toBe(0);
    expect(state.logWatch).toBeNull();

    const reconnected = await fetch(`http://127.0.0.1:${address.port}/api/logs/events`);
    const reconnectedReader = reconnected.body!.getReader();
    expect(new TextDecoder().decode((await reconnectedReader.read()).value)).toContain('data: changed');
    expect(routes.getClientCount()).toBe(1);
    routes.close();
    expect(routes.getClientCount()).toBe(0);
    expect((await reconnectedReader.read()).done).toBe(true);
    expect(state.logWatch).toBeNull();
    expect((await fetch(`http://127.0.0.1:${address.port}/api/logs/events`)).status).toBe(503);
  } finally {
    controller.abort();
    server.closeAllConnections?.();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}, 12000);
