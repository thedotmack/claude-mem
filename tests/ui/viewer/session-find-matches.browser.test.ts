import { expect, it } from 'bun:test';
import { sessionHash } from '../../../src/ui/viewer/utils/memory-route';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the marks of Find in this session.');

const browserIt = chromeExecutablePath ? it : it.skip;
const session = { platform_source: 'claude', content_session_id: 'session-1' };
const now = Date.UTC(2026, 10, 15, 20);
const observation = (id: number, fields: object = {}) => ({
  id, ...session, project: 'shop', memory_session_id: 'm', type: 'discovery', title: `Note ${id}`, subtitle: null, narrative: null,
  text: null, facts: '[]', concepts: '[]', files_read: '[]', files_modified: '[]', prompt_number: 1,
  created_at: new Date(now - id * 60_000).toISOString(), created_at_epoch: now - id * 60_000, ...fields,
});

/** The viewer app at `hash`, over a worker that answers `api` first and is otherwise empty. */
async function withApp(hash: string, api: (url: URL) => object | undefined, check: (page: DevToolsPage) => Promise<void>) {
  const script = compileBrowserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { App } from './src/ui/viewer/App';
    import { setStoredWelcomeDismissed } from './src/ui/viewer/components/WelcomeCard';
    setStoredWelcomeDismissed(true);
    createRoot(document.getElementById('root')).render(<App />);
  `);
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 0, fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/') return htmlResponse(readViewerTemplateHtml());
    if (url.pathname === '/viewer-bundle.js') return scriptResponse(script);
    if (url.pathname === '/api/health') return Response.json({ capabilities: { memorySearch: true } });
    if (url.pathname === '/stream') return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'initial_load', projects: ['shop', 'blog'] })}\n\n`));
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
    const answer = api(url);
    if (answer) return Response.json(answer);
    if (/^\/api\/(observations|summaries|prompts)$/.test(url.pathname)) return Response.json({ items: [], hasMore: false });
    if (url.pathname === '/api/sessions') return Response.json({ sessions: [], hasMore: false });
    if (url.pathname === '/api/search') return Response.json({ observations: [], sessions: [], prompts: [] });
    return Response.json({});
  } });
  const address = `${server.url.href}${hash}`;
  const chrome = launchChrome(address, { remoteDebugging: true, profilePrefix: 'claude-mem-session-find-matches-', extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1280,900'] });
  let page: DevToolsPage | undefined;
  try {
    page = await connectToPage(chrome, address);
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await check(page);
  } finally {
    page?.close();
    await chrome.close();
    server.stop(true);
  }
}

async function until(page: DevToolsPage, expression: string, what: string) {
  const deadline = Date.now() + 10_000;
  while (!await page.evaluate(expression)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}
const sessionPage = sessionHash({ platformSource: 'claude', contentSessionId: 'session-1' });
const row = (title: string) => `[...document.querySelectorAll('.mem-record')].find(record => record.querySelector('.mem-row-title').textContent === ${JSON.stringify(title)})`;
const type = (value: string) => `(() => {
  const field = document.querySelector('.mem-toolbar input[type=search]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
  field.dispatchEvent(new Event('input', { bubbles: true }));
})()`;

browserIt('Find in this session marks its words and shows where they are inside a record', async () => {
  await withApp(sessionPage, url => url.pathname === '/api/observations' ? { items: [
    observation(1, { title: 'Quokka import fixed' }),
    observation(2, { title: 'Nightly job', narrative: 'The nightly job skipped the quokka table.' }),
    observation(3, { title: 'Unrelated' }),
  ], hasMore: false } : undefined, async page => {
    await until(page, `document.querySelectorAll('.mem-record').length === 3`, 'the session');
    expect(await page.evaluate(`document.querySelectorAll('mark').length`)).toBe(0);
    await page.evaluate(type('quokka'));
    await until(page, `document.querySelectorAll('.mem-record').length === 2`, 'the matches');
    const read = (title: string) => page.evaluate(`(() => { const row = ${row(title)};
      return { marks: [...row.querySelectorAll('mark')].map(mark => mark.textContent), excerpt: row.querySelector('.mem-search-excerpt')?.textContent ?? null,
        time: row.querySelectorAll('.mem-time span').length, painted: getComputedStyle(row.querySelector('mark')).backgroundColor }; })()`);
    const title = await read('Quokka import fixed');
    expect(title).toMatchObject({ marks: ['Quokka'], excerpt: null, time: 0 });
    // The browser's own yellow would mean the viewer's stylesheet does not reach these marks.
    expect(title.painted).not.toBe('rgb(255, 255, 0)');
    expect(await read('Nightly job')).toMatchObject({ marks: ['quokka'], excerpt: 'The nightly job skipped the quokka table.', time: 0 });
    // A match in what the row already shows (here the kind) has nothing to explain.
    await page.evaluate(type('discovery'));
    await until(page, `document.querySelectorAll('.mem-record').length === 3`, 'the kind');
    expect(await page.evaluate(`document.querySelectorAll('mark, .mem-search-excerpt').length`)).toBe(0);
  });
}, 60_000);
