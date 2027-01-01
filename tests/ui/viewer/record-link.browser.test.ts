import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the link to one record.');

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
  const chrome = launchChrome(address, { remoteDebugging: true, profilePrefix: 'claude-mem-record-link-', extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1280,900'] });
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
const row = (title: string) => `[...document.querySelectorAll('.mem-record')].find(record => record.querySelector('.mem-row-title').textContent === ${JSON.stringify(title)})`;

browserIt('Copy link gives an address that opens that record, whatever was filtered before', async () => {
  // An observation and a prompt share the id: the link must open the one it was copied from.
  const older = observation(7, { title: 'Older decision', facts: '["Kept for a year"]' });
  const prompt = { ...session, id: 7, project: 'shop', prompt_number: 1, prompt_text: 'Prompt seven', created_at_epoch: now };
  const api = (url: URL) => {
    if (url.pathname === '/api/observations') return { items: [older], hasMore: false };
    if (url.pathname === '/api/search' && url.searchParams.get('query') === '#7') return { observations: [older], sessions: [], prompts: [prompt] };
    return undefined;
  };
  let link = '';
  await withApp('#/', api, async page => {
    await until(page, `!!${row('Older decision')} && document.querySelector('.mem-toolbar input').placeholder === 'Search memory'`, 'the timeline');
    await page.evaluate(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } })`);
    await page.evaluate(`${row('Older decision')}.querySelector('.mem-record-row').click()`);
    await until(page, `!!document.querySelector('.mem-record-menu')`, 'the opened record');
    await page.evaluate(`document.querySelector('.mem-record-menu').click()`);
    await until(page, `!!document.querySelector('.mem-record [role=menuitem]')`, 'its actions');
    await page.evaluate(`[...document.querySelectorAll('.mem-record [role=menuitem]')].find(item => item.textContent === 'Copy link').click()`);
    await until(page, 'window.copied', 'the copied link');
    link = await page.evaluate('window.copied');
    expect(link.startsWith(await page.evaluate('location.origin + location.pathname'))).toBe(true);

    // In a tab already filtered, the link still finds its record.
    await page.evaluate(`[...document.querySelectorAll('.mem-toolbar button')].find(button => button.textContent === 'Tool errors').click()`);
    await until(page, `${titles}.length === 0`, 'the filtered results');
    await page.evaluate(`location.hash = ${JSON.stringify(new URL(link).hash)}`);
    await until(page, `${titles}.join() === 'Older decision,Prompt seven'`, 'the linked record');
    await until(page, `document.querySelector('.mem-record-row').getAttribute('aria-expanded') === 'true'`, 'the opened record');
    expect(await page.evaluate('location.hash')).toBe(new URL(link).hash);
    expect(await page.evaluate(`[...document.querySelectorAll('.mem-toolbar button')].find(button => button.textContent === 'Tool errors').getAttribute('aria-pressed')`)).toBe('false');
  });
  await withApp(new URL(link).hash, api, async page => {
    await until(page, `${titles}.join() === 'Older decision,Prompt seven'`, 'the search for the id');
    expect(await page.evaluate(`[...document.querySelectorAll('.mem-record-row')].map(row => row.getAttribute('aria-expanded'))`)).toEqual(['true', 'false']);
    expect(await page.evaluate(`document.querySelector('.mem-record-details').textContent`)).toContain('Kept for a year');
    // The address still names the record, so a reload opens it again.
    expect(await page.evaluate('location.hash')).toBe(new URL(link).hash);

    // Both links search for #7. Only the record to open changes, including on Back and Forward.
    const expanded = `document.querySelector('.mem-record-row[aria-expanded=true] .mem-row-title')?.textContent`;
    await page.evaluate(`location.hash = '#/?find=%237&open=prompt-7'`);
    await until(page, `${expanded} === 'Prompt seven'`, 'the linked prompt with the same id');
    await page.evaluate('history.back()');
    await until(page, `${expanded} === 'Older decision'`, 'the linked observation after Back');
    await page.evaluate('history.forward()');
    await until(page, `${expanded} === 'Prompt seven'`, 'the linked prompt after Forward');
  });
}, 60_000);
