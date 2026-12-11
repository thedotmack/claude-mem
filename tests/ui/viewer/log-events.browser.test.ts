import { expect, it } from 'bun:test';
import {
  FIXTURE_PAGE_HTML, UNTHROTTLED_TIMER_FLAGS, chromeExecutablePath, compileBrowserFixture,
  failOnCiWithoutChrome, htmlResponse, launchChrome, scriptResponse, withTimeout, type OwnedChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for log change stream tests');

(chromeExecutablePath ? it : it.skip)('auto-refresh reads on connection and changes, not while idle', async () => {
  let chrome: OwnedChrome | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let reads = 0;
  let line = 'INITIAL';
  const encoder = new TextEncoder();
  let report!: (value: unknown) => void;
  const result = new Promise(resolve => { report = resolve; });
  try {
    const bundle = compileBrowserFixture(`
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { LogsPage } from './src/ui/viewer/components/LogsPage';
      const root = createRoot(document.getElementById('root'));
      root.render(<LogsPage />);
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      async function until(condition) {
        const deadline = Date.now() + 10000;
        while (!condition()) {
          if (Date.now() > deadline) throw new Error('Timed out waiting for logs');
          await wait(20);
        }
      }
      const text = () => document.querySelector('.mem-log-message')?.textContent;
      const count = async () => +(await (await fetch('/count')).text());
      (async () => {
        try {
          await until(() => text() === 'INITIAL');
          document.querySelector('.mem-logs-auto-refresh').click();
          await until(() => text() === 'CONNECTED');
          const connected = await count();
          await wait(2300);
          const idle = await count();
          await fetch('/change');
          await until(() => text() === 'CHANGED');
          const changed = await count();
          document.querySelector('.mem-logs-auto-refresh').click();
          await fetch('/change');
          await wait(2300);
          const disabled = await count();
          root.unmount();
          await fetch('/result', { method: 'POST', body: JSON.stringify({ connected, idle, changed, disabled }) });
        } catch (error) {
          await fetch('/result', { method: 'POST', body: JSON.stringify({ error: String(error) }) });
        }
      })();
    `);
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/') return htmlResponse(FIXTURE_PAGE_HTML);
      if (path === '/fixture.js') return scriptResponse(bundle);
      if (path === '/api/logs') {
        reads++;
        return Response.json({ logs: '[2026-10-05 12:00:00] [INFO ] [WORKER ] ' + line });
      }
      if (path === '/api/logs/events') {
        line = 'CONNECTED';
        return new Response(new ReadableStream({
          start(controller) { stream = controller; controller.enqueue(encoder.encode('retry: 1000\n\n')); },
          cancel() { stream = undefined; },
        }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } });
      }
      if (path === '/change') {
        line = 'CHANGED';
        stream?.enqueue(encoder.encode('event: changed\ndata: {}\n\n'));
        return new Response('ok');
      }
      if (path === '/count') return new Response(String(reads));
      if (path === '/result') { report(await request.json()); return new Response('ok'); }
      return new Response('not found', { status: 404 });
    } });
    chrome = launchChrome(server.url.href, { profilePrefix: 'claude-mem-log-events-', extraFlags: UNTHROTTLED_TIMER_FLAGS });
    expect(await withTimeout(result, 55_000, 'Browser timed out')).toEqual({ connected: 2, idle: 2, changed: 3, disabled: 3 });
  } finally {
    await chrome?.close();
    server?.stop(true);
  }
}, 65_000);
