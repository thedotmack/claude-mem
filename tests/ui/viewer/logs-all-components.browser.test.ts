import { expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  FIXTURE_PAGE_HTML, chromeExecutablePath, compileBrowserFixture, htmlResponse, launchChrome, scriptResponse, withTimeout,
  type OwnedChrome,
} from '../../helpers/chrome-devtools';
import { LOG_COMPONENT_KEYS } from '../../../src/ui/viewer/utils/logs-display.js';

(chromeExecutablePath ? it : it.skip)('shows producer logs without a choice of their own under Other, through narrower filters', async () => {
  const owned = mkdtempSync(join(tmpdir(), 'claude-mem-log-filter-'));
  let chrome: OwnedChrome | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
    // Load the real logger in its own process with paths isolated before any import.
    const emit = Bun.spawn([process.execPath, '--eval', `
      const { logger } = await import(${JSON.stringify(resolve(import.meta.dir, '../../../src/utils/logger.ts'))});
      logger.info('SEARCH', 'OWNED_SEARCH');
      logger.info('QUEUE', 'OWNED_QUEUE');
      logger.error('INGEST', 'OWNED_INGEST');
      logger.info('WORKER', 'OWNED_WORKER');
      logger.info('WORKER', '[ALIGNMENT] OWNED_ALIGNMENT');
    `], { env: { ...process.env, HOME: owned, CLAUDE_CONFIG_DIR: join(owned, 'config'),
      CLAUDE_MEM_DATA_DIR: join(owned, 'data') }, stdout: 'ignore', stderr: 'pipe' });
    expect(await emit.exited).toBe(0);
    const logDir = join(owned, 'data', 'logs');
    const logs = readdirSync(logDir).map(name => readFileSync(join(logDir, name), 'utf8')).join('\n');
    const bundle = compileBrowserFixture(`
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { LogsPage } from './src/ui/viewer/components/LogsPage';
        createRoot(document.getElementById('root')).render(<LogsPage />);
        async function settle() { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); }
        function messages() { return [...document.querySelectorAll('.mem-log-message')].map(x => x.textContent); }
        // The component tick boxes behind Filter, their Select all / Select none, and the severity control.
        function component(words) { return [...document.querySelectorAll('.mem-logs-choices label')].find(x => x.textContent === words).querySelector('input'); }
        function selectAll() { return document.querySelector('.mem-logs-select'); }
        function components() { return { active: document.querySelectorAll('.mem-logs-choices input:checked').length, action: selectAll().textContent }; }
        function severity(words) { return [...document.querySelectorAll('.mem-logs-level')].find(x => x.textContent.startsWith(words)); }
        function pressed() { return [...document.querySelectorAll('.mem-logs-level')].map(x => x.getAttribute('aria-checked')); }
        (async () => {
          try {
            const deadline = Date.now() + 6000;
            while (!document.querySelector('.mem-log-message')) {
              if (Date.now() > deadline) throw new Error('Logs did not load');
              await new Promise(resolve => setTimeout(resolve, 10));
            }
            await settle();
            const report = { initial: messages() };
            document.querySelector('.mem-logs-filter').click(); await settle();
            selectAll().click(); await settle();
            report.none = messages();
            component('Worker').click(); await settle();
            report.worker = messages();
            component('Worker').click(); await settle();
            component('Other').click(); await settle();
            report.other = messages();
            component('Other').click(); await settle();
            selectAll().click(); await settle();
            report.all = messages();
            component('Hook').click(); await settle();
            report.withoutHook = messages();
            report.componentsPartial = components();
            selectAll().click(); await settle();
            report.componentsAll = components();
            severity('Errors').click(); await settle();
            report.error = messages();
            report.errorsPressed = pressed();
            severity('All levels').click(); await settle();
            report.allPressed = pressed();
            document.querySelector('.mem-logs-alignment input').click(); await settle();
            report.alignment = messages();
            await fetch('/result', { method: 'POST', body: JSON.stringify(report) });
          } catch (error) { await fetch('/result', { method: 'POST', body: JSON.stringify({ failure: String(error) }) }); }
        })();
      `);
    let report!: (value: unknown) => void;
    const result = new Promise(resolve => { report = resolve; });
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === '/') return htmlResponse(FIXTURE_PAGE_HTML);
      if (path === '/fixture.js') return scriptResponse(bundle);
      if (path === '/api/logs') return Response.json({ logs });
      if (path === '/result') { report(await request.json()); return new Response('received'); }
      return new Response('not found', { status: 404 });
    } });
    chrome = launchChrome(server.url.href, { profilePrefix: 'claude-mem-log-components-browser-' });
    const received = await withTimeout(result, 25000, 'Browser timed out');
    const all = ['OWNED_SEARCH', 'OWNED_QUEUE', 'OWNED_INGEST', 'OWNED_WORKER', 'OWNED_ALIGNMENT'];
    expect(received).toEqual({
      initial: all, none: [], worker: ['OWNED_WORKER', 'OWNED_ALIGNMENT'],
      // Components without a choice of their own sit under Other, and stay visible while another component is off.
      other: ['OWNED_SEARCH', 'OWNED_QUEUE', 'OWNED_INGEST'],
      componentsPartial: { active: LOG_COMPONENT_KEYS.length - 1, action: 'Select all' },
      componentsAll: { active: LOG_COMPONENT_KEYS.length, action: 'Select none' },
      errorsPressed: ['false', 'false', 'true'], allPressed: ['true', 'false', 'false'],
      all, withoutHook: all, error: ['OWNED_INGEST'], alignment: ['OWNED_ALIGNMENT'],
    });
  } finally {
    await chrome?.close();
    server?.stop(true);
    rmSync(owned, { recursive: true, force: true });
  }
}, 40000);
