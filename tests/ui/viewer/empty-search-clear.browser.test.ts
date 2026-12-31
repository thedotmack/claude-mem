import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for a search that finds nothing.');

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
  const chrome = launchChrome(address, { remoteDebugging: true, profilePrefix: 'claude-mem-empty-search-clear-', extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1280,900'] });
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
const titles = `[...document.querySelectorAll('.mem-record .mem-row-title')].map(title => title.textContent)`;
const button = (words: string) => `[...document.querySelectorAll('main button')].find(button => button.textContent === ${JSON.stringify(words)})`;
const type = (value: string) => `(() => {
  const field = document.querySelector('.mem-toolbar input[type=search]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
  field.dispatchEvent(new Event('input', { bubbles: true }));
})()`;

browserIt('a search that finds nothing offers to search every project and to clear the filters', async () => {
  await withApp('#/', url => {
    if (url.pathname === '/api/observations') return { items: [observation(1)], hasMore: false };
    if (url.pathname === '/api/search' && !url.searchParams.has('project') && url.searchParams.get('query') === 'login') {
      return { observations: [observation(5, { title: 'Login in blog', project: 'blog' })], sessions: [], prompts: [] };
    }
    return undefined;
  }, async page => {
    await until(page, `${titles}.length === 1 && document.querySelector('.mem-toolbar input').placeholder === 'Search memory'`, 'the timeline');
    await page.evaluate(`document.querySelector('.project-picker-trigger').click()`);
    await until(page, `!!document.querySelector('.project-picker-option[data-value="shop"]')`, 'the projects');
    await page.evaluate(`document.querySelector('.project-picker-option[data-value="shop"]').click()`);
    await page.evaluate(type('login'));
    await until(page, `!!${button('Show all projects')} && !!${button('Clear filters')}`, 'the ways out');
    await page.evaluate(`${button('Show all projects')}.click()`);
    await until(page, `${titles}.join() === 'Login in blog'`, 'the match in another project');
    expect(await page.evaluate(`!!${button('Clear filters')}`)).toBe(false);
    await page.evaluate(type('nothing at all'));
    await until(page, `!!${button('Clear filters')}`, 'the way out');
    expect(await page.evaluate(`!!${button('Show all projects')}`)).toBe(false);
    await page.evaluate(`${button('Clear filters')}.click()`);
    await until(page, `${titles}.join() === 'Note 1'`, 'the timeline');
    // The pressed button is gone: focus waits in the search box, not at the top of the page.
    expect(await page.evaluate(`document.activeElement === document.querySelector('.mem-toolbar input[type=search]')`)).toBe(true);
  });
}, 60_000);
