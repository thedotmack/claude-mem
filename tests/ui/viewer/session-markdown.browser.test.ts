import { expect, it } from 'bun:test';
import { sessionHash } from '../../../src/ui/viewer/utils/memory-route';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for saving a session as Markdown.');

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
  const chrome = launchChrome(address, { remoteDebugging: true, profilePrefix: 'claude-mem-session-markdown-', extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1280,900'] });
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
const button = (words: string) => `[...document.querySelectorAll('main button')].find(button => button.textContent === ${JSON.stringify(words)})`;

browserIt('Save as Markdown saves every record of the session, not only the loaded ones', async () => {
  let broken = false;
  const rows = Array.from({ length: 230 }, (_, i) => observation(i + 1, i === 0
    ? { title: 'Fixed sign-in', type: 'bugfix', subtitle: 'Units differed', narrative: 'Seconds against milliseconds.', facts: '["Two units"]', concepts: '["login"]', files_modified: '["src/__init__.py"]' }
    : {}));
  await withApp(sessionPage, url => {
    if (url.pathname === '/api/observations') {
      if (broken) return {};
      const offset = Number(url.searchParams.get('offset')), limit = Number(url.searchParams.get('limit'));
      return { items: rows.slice(offset, offset + limit), hasMore: offset + limit < rows.length };
    }
    if (url.pathname === '/api/prompts') {
      const prompt = { ...session, id: 1, project: 'shop', prompt_number: 1, prompt_text: 'fix sign-in\n# please', created_at_epoch: now - 86_400_000 };
      // The newer prompt disappears between pages. Its old offset now skips the older one.
      if (url.searchParams.get('cursor') === 'older') return { items: [prompt], hasMore: false, nextCursor: null };
      if (Number(url.searchParams.get('offset')) > 0) return { items: [], hasMore: false };
      return { items: [{ ...prompt, id: 2, prompt_number: 2, prompt_text: 'check again', created_at_epoch: now }],
        hasMore: true, nextCursor: url.searchParams.has('cursor') ? 'older' : undefined };
    }
    if (url.pathname === '/api/summaries') return { items: [{ ...session, id: 1, session_id: 'session-1', project: 'shop', request: 'Fix sign-in', learned: 'Compare one unit', created_at_epoch: now }], hasMore: false };
    return undefined;
  }, async page => {
    await until(page, `!!${button('Save as Markdown')}`, 'the save button');
    await page.evaluate(`(() => {
      const make = URL.createObjectURL.bind(URL);
      URL.createObjectURL = blob => { blob.text().then(text => { window.saved = text; }); return make(blob); };
      HTMLAnchorElement.prototype.click = function () { window.fileName = this.download; };
    })()`);
    broken = true;
    await page.evaluate(`${button('Save as Markdown')}.click()`);
    const failed = button('Could not save the session. Try again.');
    await until(page, `!!${failed}`, 'the failure');
    expect(await page.evaluate('window.fileName')).toBeUndefined();
    broken = false;
    await page.evaluate(`${failed}.click()`);
    await until(page, `!!window.saved && !!${button('Save as Markdown')}`, 'the saved file');
    expect(await page.evaluate('window.fileName')).toBe('fix-sign-in-session.md');
    const text: string = await page.evaluate('window.saved');
    expect(text.startsWith('# Fix sign-in\n\n- Project: shop\n- Session `session-1` (claude)\n')).toBe(true);
    expect(text.match(/^### .*Note /gmu)).toHaveLength(229);
    expect(text).toContain('> check again');
    // Oldest first: the prompt of the day before opens it, quoted so its own "#" stays its words.
    expect(text.indexOf('> fix sign-in\n> # please')).toBeGreaterThan(0);
    expect(text.indexOf('> fix sign-in')).toBeLessThan(text.indexOf('Note 230'));
    expect(text.indexOf('Note 230')).toBeLessThan(text.indexOf('Note 2\n'));
    expect(text.match(/^## /gmu)!.length).toBeGreaterThanOrEqual(2);
    for (const part of [' · Bugfix · Fixed sign-in\n', '_Units differed_', 'Seconds against milliseconds.', '**Facts**\n\n- Two units',
      '**Concepts**\n\nlogin', '- modified: `src/__init__.py`', '**Learned**\n\nCompare one unit']) expect(text).toContain(part);
  });
}, 60_000);
