import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the arrow keys on the lists.');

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
  const chrome = launchChrome(address, { remoteDebugging: true, profilePrefix: 'claude-mem-timeline-arrow-keys-', extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1280,900'] });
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
async function press(page: DevToolsPage, key: 'ArrowDown' | 'ArrowUp') {
  const event = { key, code: key, windowsVirtualKeyCode: key === 'ArrowDown' ? 40 : 38 };
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  await page.settle();
}

const focusedTitle = `document.activeElement.querySelector('.mem-row-title, .mem-session-name')?.textContent`;

browserIt('Up and Down move between the rows of the timeline and the Sessions list', async () => {
  await withApp('#/', url => {
    if (url.pathname === '/api/observations') return { items: Array.from({ length: 50 }, (_, i) => observation(i + 1)), hasMore: false };
    if (url.pathname === '/api/sessions') return { sessions: [1, 2].map(id => ({ ...session, content_session_id: `session-${id}`, project: 'shop', custom_title: `Session ${id}`,
      started_at_epoch: now - id, item_count: 1 })), hasMore: false };
    return undefined;
  }, async page => {
    await until(page, `document.querySelectorAll('.mem-record-row').length > 5`, 'the timeline');
    await page.evaluate(`document.querySelector('.mem-record-row').focus()`);
    for (let i = 0; i < 30; i++) await press(page, 'ArrowDown');
    expect(await page.evaluate(focusedTitle)).toBe('Note 31');
    // Rows recycle, so the focused one must be on the screen, not only in the page.
    expect(await page.evaluate(`(() => { const row = document.activeElement.getBoundingClientRect(), list = document.querySelector('.mem-scroll').getBoundingClientRect();
      return row.top >= list.top && row.bottom <= list.bottom; })()`)).toBe(true);
    await press(page, 'ArrowUp');
    expect(await page.evaluate(focusedTitle)).toBe('Note 30');
    await page.evaluate(`location.hash = '#/sessions'`);
    await until(page, `document.querySelectorAll('.mem-session-link').length === 2`, 'the sessions');
    await page.evaluate(`document.querySelector('.mem-session-link').focus()`);
    await press(page, 'ArrowDown');
    expect(await page.evaluate(focusedTitle)).toBe('Session 2');
  });
}, 60_000);

browserIt('ArrowUp keeps the last action visible when the record menu opens above its button', async () => {
  await withApp('#/', url => url.pathname === '/api/observations'
    ? { items: Array.from({ length: 10 }, (_, i) => observation(i + 1)), hasMore: false }
    : undefined, async page => {
    await page.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: false });
    await until(page, `!!document.querySelector('.mem-record-row')`, 'the timeline');
    await page.evaluate(`document.querySelector('.mem-record-row').click()`);
    await until(page, `!!document.querySelector('.mem-record-menu')`, 'Record actions');
    await page.evaluate(`document.querySelector('.mem-record-menu').focus()`);
    await press(page, 'ArrowUp');
    expect(await page.evaluate(`document.activeElement.textContent`)).toBe('Delete observation…');
    // The focused item can end up behind the page header if the list scrolls as the menu opens.
    expect(await page.evaluate(`(() => {
      const item = document.activeElement, box = item.getBoundingClientRect();
      return item.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    })()`)).toBe(true);
  });
}, 60_000);
