import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the timeline filters in the address.');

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
  const chrome = launchChrome(address, { remoteDebugging: true, profilePrefix: 'claude-mem-filters-in-address-', extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1280,900'] });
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

const address = 'decodeURIComponent(location.hash)';

browserIt('the address keeps the timeline filters, so a reload and a copied link show the same list', async () => {
  const searches: Record<string, string>[] = [];
  const api = (url: URL) => {
    if (url.pathname === '/api/observations') return { items: [observation(1), observation(2, { type: 'bugfix' })], hasMore: false };
    if (url.pathname !== '/api/search') return undefined;
    searches.push(Object.fromEntries(url.searchParams));
    return { observations: [observation(9, { title: 'Found' })], sessions: [], prompts: [] };
  };
  let copied = '';
  await withApp('#/', api, async page => {
    await until(page, `${titles}.length === 2 && !!${button('Tool errors')}`, 'the timeline');
    const entries = await page.evaluate('history.length');
    await page.evaluate(`document.querySelector('.project-picker-trigger').click()`);
    await until(page, `!!document.querySelector('.project-picker-option[data-value="shop"]')`, 'the projects');
    await page.evaluate(`document.querySelector('.project-picker-option[data-value="shop"]').click()`);
    await until(page, `${address} === '#/?project=shop'`, 'the project in the address');
    await page.evaluate(`${button('Tool errors')}.click()`);
    await until(page, `${address} === '#/?project=shop&errors=1'`, 'the tool errors in the address');
    // A filter is not a page: Back must leave the timeline in one step.
    expect(await page.evaluate('history.length')).toBe(entries);
    copied = await page.evaluate('location.hash');
    await page.evaluate(`${button('Tool errors')}.click()`);
    await until(page, `${address} === '#/?project=shop'`, 'the address without tool errors');
  });
  searches.length = 0;
  await withApp(`${copied}&find=login&type=bugfix,nonsense&from=2026-11-01&to=9999-99-99`, api, async page => {
    await until(page, `${titles}.join() === 'Found'`, 'the results of the link');
    expect(searches).toHaveLength(1);
    expect(searches[0]).toMatchObject({ query: 'login', project: 'shop', type: 'observations', obs_type: 'bugfix', hasToolError: 'true' });
    expect(searches[0].dateStart).toBeDefined();
    expect(searches[0].dateEnd).toBeUndefined();
    expect(await page.evaluate(`document.querySelector('.project-picker-trigger').textContent`)).toBe('shop');

    // A link that only has words (My Work's Find work) keeps the filters; one with filters replaces them all.
    await page.evaluate(`location.hash = '#/?find=other'`);
    await until(page, `${address} === '#/?find=other&project=shop&type=bugfix&from=2026-11-01&errors=1'`, 'the kept filters');
    await page.evaluate(`location.hash = '#/?project=blog'`);
    await until(page, `document.querySelector('.project-picker-trigger').textContent === 'blog'`, 'the other project');
    await until(page, `${address} === '#/?project=blog'`, 'its address');
    expect(await page.evaluate(`({ words: document.querySelector('.mem-toolbar input').value, errors: ${button('Tool errors')}.getAttribute('aria-pressed') })`))
      .toEqual({ words: '', errors: 'false' });
    // A project the worker does not have is dropped once its list is in.
    await page.evaluate(`location.hash = '#/?project=gone'`);
    await until(page, `document.querySelector('.project-picker-trigger').textContent === 'All projects' && location.hash === '#/'`, 'all projects');
  });
}, 60_000);
