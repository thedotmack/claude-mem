import { expect, it } from 'bun:test';
import { sessionHash } from '../../../src/ui/viewer/utils/memory-route';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the link from a record to its session.');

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
  const chrome = launchChrome(address, { remoteDebugging: true, profilePrefix: 'claude-mem-row-session-link-', extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1280,900'] });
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
const row = (title: string) => `[...document.querySelectorAll('.mem-record')].find(record => record.querySelector('.mem-row-title').textContent === ${JSON.stringify(title)})`;

browserIt('a record opened on the timeline or in a search links to its session', async () => {
  await withApp('#/', url => {
    if (url.pathname === '/api/observations') return { items: [observation(1, { platform_source: 'codex', content_session_id: 'a/b' }), observation(2, { content_session_id: null })], hasMore: false };
    return undefined;
  }, async page => {
    await until(page, `!!${row('Note 1')}`, 'the timeline');
    const link = `document.querySelector('.mem-record-actions a')`;
    // An imported record that names no session has nothing to open.
    await page.evaluate(`${row('Note 2')}.querySelector('.mem-record-row').click()`);
    await until(page, `!!document.querySelector('.mem-record-actions')`, 'the record without a session');
    expect(await page.evaluate(`!!${link}`)).toBe(false);
    await page.evaluate(`${row('Note 1')}.querySelector('.mem-record-row').click()`);
    await until(page, `!!${link}`, 'the link');
    expect(await page.evaluate(`({ words: ${link}.textContent, href: ${link}.getAttribute('href') })`))
      .toEqual({ words: 'Open session', href: sessionHash({ platformSource: 'codex', contentSessionId: 'a/b' }) });
    await page.evaluate(`${link}.click()`);
    await until(page, `!!document.querySelector('.mem-session-title') && !!document.querySelector('.mem-record')`, 'the session page');
    // On that session's own page the link would lead to itself.
    await page.evaluate(`document.querySelector('.mem-record-row').click()`);
    await until(page, `!!document.querySelector('.mem-record-actions')`, 'the record on its session page');
    expect(await page.evaluate(`!!${link}`)).toBe(false);
  });
}, 60_000);
