import { expect, it } from 'bun:test';
import { sessionHash } from '../../../src/ui/viewer/utils/memory-route';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the links in an opened record.');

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
  const chrome = launchChrome(address, { remoteDebugging: true, profilePrefix: 'claude-mem-file-topic-links-', extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1280,900'] });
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

const sessionPage = sessionHash({ platformSource: 'claude', contentSessionId: 'session-1' });
const FILE = 'C:\\work, old\\shop\\src\\auth.ts';
const loaded = observation(1, { title: 'Fixed sign-in', concepts: '["login","a, b"]', files_read: JSON.stringify([FILE]), files_modified: JSON.stringify([FILE]) });

for (const subject of ['login', 'src/auth.ts']) {
  browserIt(`a filtered timeline link replaces the previous ${subject} filter`, async () => {
    const searches: Record<string, string>[] = [];
    await withApp('#/', url => {
      if (url.pathname === '/api/observations') return { items: [loaded], hasMore: false };
      if (url.pathname !== '/api/search') return undefined;
      searches.push(Object.fromEntries(url.searchParams));
      const title = url.searchParams.get('query') || 'Subject results';
      const project = url.searchParams.get('project') || 'shop';
      return { observations: [observation(90, { title, project })], sessions: [], prompts: [] };
    }, async page => {
      await until(page, `!!${row('Fixed sign-in')}`, 'the loaded record');
      await page.evaluate(`${row('Fixed sign-in')}.querySelector('.mem-record-row').click()`);
      const link = `[...document.querySelectorAll('.mem-subject-link')].find(link => link.textContent === ${JSON.stringify(subject)})`;
      await until(page, `!!${link}`, 'the subject link');
      await page.evaluate(`${link}.click()`);
      await until(page, `!!${row('Subject results')}`, 'the subject results');

      // Words alone refine the current results. A link with filters describes a new list.
      await page.evaluate(`location.hash = '#/?find=signing'`);
      await until(page, `!!${row('signing')}`, 'the narrower search');
      expect(searches.at(-1)).toMatchObject(
        subject === 'login' ? { concept: subject } : { filePath: FILE.replaceAll('\\', '/') },
      );

      await page.evaluate(`location.hash = '#/?find=articles&project=blog'`);
      await until(page, `!!${row('articles')}`, 'the linked project');
      expect(searches.at(-1)).toMatchObject({ query: 'articles', project: 'blog' });
      expect(searches.at(-1)!.filePath).toBeUndefined();
      expect(searches.at(-1)!.concept).toBeUndefined();
      expect(await page.evaluate(`document.querySelector('.mem-subject') === null`)).toBe(true);
    });
  }, 60_000);
}

for (const from of ['timeline', 'session'] as const) {
  browserIt(`a file or concept in a record opened on the ${from} shows every memory about it`, async () => {
    const searches: Record<string, string>[] = [];
    await withApp(from === 'timeline' ? '#/' : sessionPage, url => {
      if (url.pathname === '/api/observations') return { items: [loaded, ...Array.from({ length: 30 }, (_, i) => observation(i + 2))], hasMore: false };
      if (url.pathname !== '/api/search') return undefined;
      searches.push(Object.fromEntries(url.searchParams));
      return { observations: [observation(90, { title: 'Older sign-in work' })], sessions: [], prompts: [] };
    }, async page => {
      await until(page, `${titles}.includes('Fixed sign-in')`, 'the loaded rows');
      if (from === 'timeline') {
        await page.evaluate(`document.querySelector('.project-picker-trigger').click()`);
        await until(page, `!!document.querySelector('.project-picker-option[data-value="shop"]')`, 'the projects');
        await page.evaluate(`document.querySelector('.project-picker-option[data-value="shop"]').click()`);
        await until(page, `document.querySelector('.project-picker-trigger').textContent === 'shop'`, 'the chosen project');
      }
      await until(page, `!!${row('Fixed sign-in')}`, 'the row');
      await page.evaluate(`${row('Fixed sign-in')}.querySelector('.mem-record-row').click()`);
      const links = `[...document.querySelectorAll('.mem-record-details .mem-subject-link')]`;
      await until(page, `${links}.length === 3`, 'the links');
      // The worker splits a concept at its comma, so that one stays plain text.
      expect(await page.evaluate(`${links}.map(link => link.textContent)`)).toEqual(['login', 'src/auth.ts', 'src/auth.ts']);

      await page.evaluate(`${links}[1].click()`);
      await until(page, `${titles}.join() === 'Older sign-in work'`, 'the memories of the file');
      expect(searches.at(-1)).toMatchObject({ query: '', filePath: FILE.replaceAll('\\', '/') });
      expect(searches.at(-1)!.project ?? 'every project').toBe(from === 'timeline' ? 'shop' : 'every project');
      // The narrowing is said, focused and in view, and pressing it takes it off.
      const chip = `document.querySelector('.mem-subject button')`;
      expect(await page.evaluate(`({ words: ${chip}.textContent, focused: document.activeElement === ${chip}, top: document.querySelector('.mem-scroll').scrollTop })`))
        .toEqual({ words: 'File: src/auth.ts', focused: true, top: 0 });
      await page.evaluate(`${chip}.click()`);
      await until(page, `!${chip} && !!${row('Fixed sign-in')}`, 'the timeline again');
      expect(await page.evaluate(`document.activeElement === document.querySelector('.mem-toolbar input[type=search]')`)).toBe(true);

      // The timeline kept the record open; a session's page was left, so its record is closed here.
      await page.evaluate(`${row('Fixed sign-in')}.querySelector('.mem-record-row[aria-expanded=false]')?.click()`);
      await until(page, `${links}.length === 3`, 'the links again');
      await page.evaluate(`${links}[0].click()`);
      await until(page, `document.querySelector('.mem-subject button')?.textContent === 'Concept: login'`, 'the concept');
      await until(page, `${titles}.join() === 'Older sign-in work'`, 'the memories of the concept');
      expect(searches.at(-1)).toMatchObject({ concept: 'login' });
      expect(searches.at(-1)!.filePath).toBeUndefined();
    });
  }, 60_000);
}
