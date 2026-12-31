import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the order of search results.');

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
  const chrome = launchChrome(address, { remoteDebugging: true, profilePrefix: 'claude-mem-search-newest-first-', extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1280,900'] });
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

/** Pages each kind on its own, as the worker does. */
const paged = (rows: { created_at_epoch: number }[], url: URL) =>
  rows.slice(Number(url.searchParams.get('offset')), Number(url.searchParams.get('offset')) + Number(url.searchParams.get('limit')));

browserIt('results without words are newest first, and Load more only adds at the end', async () => {
  const day = 86_400_000;
  const observations = Array.from({ length: 30 }, (_, i) => observation(i + 1, { title: `Day ${i}`, created_at_epoch: now - i * day }));
  // Older than the last observation of the first page, newer than the last one of all.
  const prompts = [5, 25].map(age => ({ ...session, id: age, project: 'shop', prompt_number: 1, prompt_text: `Prompt day ${age}`, created_at_epoch: now - age * day - 1 }));
  await withApp('#/', url => url.pathname === '/api/search'
    ? { observations: paged(observations, url), sessions: [], prompts: paged(prompts, url) } : undefined, async page => {
    await until(page, `!!${button('Tool errors')}`, 'the toolbar');
    await page.evaluate(`${button('Tool errors')}.click()`);
    await until(page, `${titles}.length > 0`, 'the results');
    const first: string[] = await page.evaluate(titles);
    expect(first).toEqual([...Array.from({ length: 6 }, (_, i) => `Day ${i}`), 'Prompt day 5', ...Array.from({ length: 14 }, (_, i) => `Day ${i + 6}`)]);
    await page.evaluate(`${button('Load more')}.click()`);
    await until(page, `${titles}.length === 32`, 'the rest');
    const all: string[] = await page.evaluate(titles);
    expect(all.slice(0, first.length)).toEqual(first);
    expect(all.slice(24, 28)).toEqual(['Day 23', 'Day 24', 'Day 25', 'Prompt day 25'].slice(0, 4));
  });
}, 60_000);

browserIt('a search with words can be read newest first', async () => {
  const searches: Record<string, string>[] = [];
  await withApp('#/', url => {
    if (url.pathname !== '/api/search') return undefined;
    searches.push(Object.fromEntries(url.searchParams));
    const old = observation(1, { title: 'Old', created_at_epoch: now - 5_000 }), recent = observation(2, { title: 'Recent', created_at_epoch: now });
    return url.searchParams.get('orderBy') === 'date_desc'
      ? { observations: [recent, old], sessions: [], prompts: [], meaningSearch: 'unavailable' } : { observations: [old, recent], sessions: [], prompts: [] };
  }, async page => {
    await until(page, `document.querySelector('.mem-toolbar input')?.placeholder === 'Search memory'`, 'the search box');
    await page.evaluate(type('login'));
    await until(page, `${titles}.join() === 'Old,Recent'`, 'the best matches');
    await page.evaluate(`${button('Most recent')}.click()`);
    await until(page, `${titles}.join() === 'Recent,Old'`, 'the newest first');
    expect(searches.at(-1)).toMatchObject({ query: 'login', orderBy: 'date_desc', viewer_keyword_only: 'true' });
    // The words were asked for alone: that is no failure to report.
    expect(await page.evaluate(`!!document.querySelector('.mem-meaning-search')`)).toBe(false);
    expect(await page.evaluate(`${button('Most recent')}.getAttribute('aria-pressed')`)).toBe('true');
    await page.evaluate(`${button('Best match')}.click()`);
    await until(page, `${titles}.join() === 'Old,Recent'`, 'the best matches again');
  });
}, 60_000);
