import { expect, it } from 'bun:test';
import { UI } from '../../../src/ui/viewer/constants/ui';
import {
  UNTHROTTLED_TIMER_FLAGS, chromeExecutablePath, compileBrowserFixture, failOnCiWithoutChrome, htmlResponse,
  launchChrome, readViewerTemplateHtml, scriptResponse, withTimeout, type OwnedChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the timeline page-order regression.');

// Observations, summaries and prompts page separately, and a page of prompts reaches much further back than a page of
// observations. Scrolling down put the next observations above the prompts already read, so whole days went by unseen.
const now = Date.now();
const row = (id: number, minutesAgo: number) => ({ id, project: 'owned-project', content_session_id: 'owned-session',
  platform_source: 'claude', created_at_epoch: now - minutesAgo * 60_000, created_at: new Date(now - minutesAgo * 60_000).toISOString() });
// The first page of observations ends inside a group stored at one instant, which a prompt shares.
const SAME_INSTANT = [49, 50, 51, 52, 53];
const observations = Array.from({ length: UI.PAGINATION_PAGE_SIZE * 2 + 5 }, (_, i) => ({ ...row(1000 - i, SAME_INSTANT.includes(i) ? 490 : i * 10), type: 'discovery',
  title: `observation ${i}`, narrative: 'Owned fixture', facts: '[]', concepts: '[]', files_read: '[]', files_modified: '[]' }));
const prompts = Array.from({ length: UI.PAGINATION_PAGE_SIZE + 10 }, (_, i) => ({ ...row(1000 - i, i === 29 ? 490 : i * 17 + 1), prompt_text: `prompt ${i}`, prompt_number: 60 - i }));
const summary = (id: number, minutesAgo: number) => ({ ...row(id, minutesAgo), request: `summary ${id}`, learned: 'Owned fixture', investigated: null, completed: null, next_steps: null });
// Exactly one page, so the list is finished and one more summary starts a second page.
const summaries = Array.from({ length: UI.PAGINATION_PAGE_SIZE }, (_, i) => summary(1000 - i, 206 + i * 3));
const newestFirst = (loaded: typeof observations) =>
  [...loaded.map(o => ({ at: o.created_at_epoch, title: o.title })), ...summaries.map(s => ({ at: s.created_at_epoch, title: s.request })),
    ...prompts.map(p => ({ at: p.created_at_epoch, title: p.prompt_text }))]
    .sort((a, b) => b.at - a.at).map(memory => memory.title);

/** Page script: scrolls from the top to the end and lists the rows in the order they came on screen. */
const READ_TO_THE_END = `
  await until(() => document.querySelector('.mem-row-title') && document.querySelector('.mem-sentinel'), 'first page');
  const read = [];
  const scroller = document.querySelector('.mem-scroll');
  for (let atEnd = false, deadline = Date.now() + 30000; !atEnd;) {
    if (Date.now() > deadline) throw new Error('Never reached the end after ' + read.length + ' rows');
    for (const title of document.querySelectorAll('.mem-row-title')) {
      const box = title.getBoundingClientRect();
      if (box.bottom > 0 && box.top < innerHeight && !read.includes(title.textContent)) read.push(title.textContent);
    }
    atEnd = !!document.querySelector('.mem-ending--end') && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
    scroller.scrollTop += 300;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  await report(read);
`;

/** Opens the viewer at `hash` over the stored memories and returns what `steps` passes to `report`. */
async function inViewer(hash: string, steps: string): Promise<unknown> {
  const bundle = compileBrowserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { App } from './src/ui/viewer/App';
    import { setStoredWelcomeDismissed } from './src/ui/viewer/components/WelcomeCard';
    setStoredWelcomeDismissed(true);
    location.hash = ${JSON.stringify(hash)};
    createRoot(document.getElementById('root')).render(<App />);
    const report = value => fetch('/result', { method: 'POST', body: JSON.stringify(value) });
    const until = async (predicate, label) => {
      for (const deadline = Date.now() + 15000; !predicate(); await new Promise(resolve => setTimeout(resolve, 20))) {
        if (Date.now() > deadline) throw new Error(label + ': ' + document.body.innerText.slice(-300));
      }
    };
    (async () => {
      try {
        await fetch('/ready');
        ${steps}
      } catch (error) { await report(String(error)); }
    })();
  `);
  const { promise: ready, resolve: markReady } = Promise.withResolvers<void>();
  const { promise: result, resolve: receive } = Promise.withResolvers<unknown>();
  let kept = observations;
  let keptSummaries = summaries;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/') return htmlResponse(readViewerTemplateHtml());
    if (url.pathname === '/viewer-bundle.js') return scriptResponse(bundle);
    if (url.pathname === '/ready') { markReady(); return new Response('ready'); }
    if (url.pathname === '/stream') return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      stream = controller;
      controller.enqueue(new TextEncoder().encode('data: {"type":"initial_load","projects":["owned-project"]}\n\n'));
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
    if (url.pathname === '/delete-loaded-observations') {
      kept = observations.slice(UI.PAGINATION_PAGE_SIZE);
      stream?.enqueue(new TextEncoder().encode('data: {"type":"data_changed","kinds":["observation"]}\n\n'));
      return new Response('deleted');
    }
    if (url.pathname === '/sync-summaries') {
      const minutesAgo = Number(url.searchParams.get('minutesAgo'));
      const synced = Array.from({ length: Number(url.searchParams.get('count')) }, (_, i) => summary(2000 - i, minutesAgo + i));
      keptSummaries = [...summaries, ...synced].sort((a, b) => b.created_at_epoch - a.created_at_epoch);
      stream?.enqueue(new TextEncoder().encode('data: {"type":"data_changed","kinds":["summary"]}\n\n'));
      return new Response('synced');
    }
    const lists: Record<string, unknown[]> = { '/api/observations': kept, '/api/summaries': keptSummaries, '/api/prompts': prompts };
    const list = lists[url.pathname];
    if (list) {
      const offset = Number(url.searchParams.get('offset')), end = offset + Number(url.searchParams.get('limit'));
      // Older observations answer after the older prompts are in.
      if (offset > 0 && url.pathname === '/api/observations') await Bun.sleep(250);
      return Response.json({ items: list.slice(offset, end), hasMore: end < list.length });
    }
    if (url.pathname === '/result') { receive(await request.json()); return new Response('received'); }
    return Response.json({});
  } });
  let chrome: OwnedChrome | undefined;
  try {
    chrome = launchChrome(server.url.href, { profilePrefix: 'claude-mem-timeline-page-order-', extraFlags: UNTHROTTLED_TIMER_FLAGS });
    await withTimeout(ready, 30000, 'The viewer did not become ready');
    return await withTimeout(result, 50000, 'Browser fixture timed out');
  } finally {
    await chrome?.close(); server.stop(true);
  }
}

for (const [view, hash] of [['timeline', '#/'], ['session', '#/sessions/claude/owned-session']] as const) {
  (chromeExecutablePath ? it : it.skip)(`reading the ${view} from the top to its end passes every memory, newest first`, async () => {
    expect(await inViewer(hash, READ_TO_THE_END)).toEqual(newestFirst(observations));
  }, 90000);
}

(chromeExecutablePath ? it : it.skip)('deleting every loaded observation still keeps the older ones from landing above what was read', async () => {
  const read = await inViewer('#/', `
    await until(() => document.querySelector('.mem-row-title')?.textContent === 'observation 0' && document.querySelector('.mem-sentinel'), 'first page');
    await fetch('/delete-loaded-observations', { method: 'POST' });
    await until(() => document.querySelector('.mem-row-title')?.textContent === 'prompt 0', 'refresh');
    ${READ_TO_THE_END}
  `);
  expect(read).toEqual(newestFirst(observations.slice(UI.PAGINATION_PAGE_SIZE)));
}, 90000);

for (const [what, minutesAgo, added] of [['one older summary', 6000, 1], ['two pages of newer summaries', -400, UI.PAGINATION_PAGE_SIZE * 2]] as const) {
  (chromeExecutablePath ? it : it.skip)(`${what} synced into a list read to its end takes nothing off the page`, async () => {
    const count = newestFirst(observations).length;
    const fewest = await inViewer('#/', `
      ${READ_TO_THE_END.replace('await report(read);', '')}
      let fewest = read.length;
      await fetch('/sync-summaries?count=${added}&minutesAgo=${minutesAgo}', { method: 'POST' });
      await until(() => {
        fewest = Math.min(fewest, Number(document.querySelector('[aria-setsize]')?.getAttribute('aria-setsize') ?? 0));
        return Number(document.querySelector('[aria-setsize]')?.getAttribute('aria-setsize')) === ${count + added};
      }, 'the synced summaries');
      await report(fewest);
    `);
    expect(fewest).toBe(count);
  }, 90000);
}

(chromeExecutablePath ? it : it.skip)('finding words in a session still looks at every loaded memory', async () => {
  const oldestLoadedPrompt = `prompt ${UI.PAGINATION_PAGE_SIZE - 1}`;
  const found = await inViewer('#/sessions/claude/owned-session', `
    await until(() => document.querySelector('input[type="search"]') && document.querySelector('.mem-sentinel'), 'first page');
    const find = document.querySelector('input[type="search"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(find, ${JSON.stringify(oldestLoadedPrompt)});
    find.dispatchEvent(new Event('input', { bubbles: true }));
    await until(() => document.querySelector('.mem-find-note'), 'search note');
    await report([...document.querySelectorAll('.mem-row-title')].map(title => title.textContent));
  `);
  expect(found).toEqual([oldestLoadedPrompt]);
}, 90000);
