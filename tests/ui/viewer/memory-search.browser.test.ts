import { expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch';
import { QUERY_EMBEDDING_WAIT_MS } from '../../../src/services/worker/search/strategies/VectorSearchStrategy';
import { MEMORY_SEARCH_CALLER_TIMEOUT_MS } from '../../../src/ui/memory-search-contract';
import { FormattingService } from '../../../src/services/worker/FormattingService';
import { SearchManager } from '../../../src/services/worker/SearchManager';
import { TimelineService } from '../../../src/services/worker/TimelineService';
import { MEANING_SEARCH_COVERAGE_WORDS, type MeaningSearchCoverage } from '../../../src/ui/meaning-search-state';
import { sessionHash, sessionsHash, timelineHash } from '../../../src/ui/viewer/utils/memory-route';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the Memory search checks.');

const field = 'document.querySelector(".mem-feed input[type=search]")';
const results = 'document.querySelector(".mem-search-results")';
const titles = `Array.from(${results}?.querySelectorAll('.mem-row-title') ?? [], title => title.textContent)`;
const rowButton = (index: number) => `${results}.querySelectorAll('.mem-record-row')[${index}]`;
const startDate = 'document.querySelector(".mem-search-dates input")';
const setStartDate = (value: string) => `(() => {
  const date = ${startDate};
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(date, ${JSON.stringify(value)});
  date.dispatchEvent(new Event('input', { bubbles: true }));
})()`;
const project = 'pr4-project';
const now = Date.UTC(2024, 0, 1, 12);
const observation = (id: number, title: string) => ({
  id, project, type: 'discovery', title, narrative: 'Older memory contains a <b>Needle</b>.', created_at_epoch: now, matchedBy: 'keyword',
});
const unavailable: MeaningSearchCoverage = 'unavailable';
const limited: MeaningSearchCoverage = 'limited';
const empty = { observations: [], sessions: [], prompts: [] };

function bundle() {
  return compileBrowserFixture(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { setLocale } from './src/ui/i18n';
    import { App } from './src/ui/viewer/App';
    import { setStoredWelcomeDismissed } from './src/ui/viewer/components/WelcomeCard';
    setStoredWelcomeDismissed(true);
    addEventListener('fixture-japanese', () => setLocale('ja'));
    createRoot(document.getElementById('root')).render(<App />);
  `);
}

async function until(page: DevToolsPage, expression: string, what: string, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (!await page.evaluate(expression)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

async function press(page: DevToolsPage, key: string) {
  const keyCode = { '/': 191, Escape: 27, ArrowDown: 40, ArrowUp: 38, Enter: 13 }[key];
  const event = { key, windowsVirtualKeyCode: keyCode, ...(key === '/' ? { text: key } : {}) };
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
}

async function withViewer(supported: boolean | 'degraded' | 'stream', width: number,
  check: (page: DevToolsPage, requests: URLSearchParams[], updateMemory: (deletedObservation?: number) => void) => Promise<void>,
  fixtureRoute?: (request: Request) => Response | undefined | Promise<Response | undefined>) {
  const requests: URLSearchParams[] = [];
  const deleted = new Set<string>();
  const encoder = new TextEncoder();
  let stream: ReadableStreamDefaultController;
  let memoryUpdated = false;
  const send = (frame: object) => stream.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
  const updateMemory = (deletedObservation?: number) => {
    memoryUpdated = true;
    if (deletedObservation !== undefined) {
      send({ type: 'item_deleted', itemType: 'observation', id: deletedObservation });
      return;
    }
    send({ type: 'data_changed', kinds: ['observation'] });
    send({ type: 'data_changed', kinds: ['observation'] });
  };
  let errorAttempts = 0;
  const script = bundle();
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 0, async fetch(request) {
    const response = await fixtureRoute?.(request);
    if (response) return response;
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === '/') return htmlResponse(readViewerTemplateHtml());
    if (pathname === '/viewer-bundle.js') return scriptResponse(script);
    if (pathname === '/api/health') {
      if (supported === 'stream') return new Response(null, { status: 502 });
      return Response.json(supported ? { capabilities: { memorySearch: true } } : { runtime: 'server' },
        { status: supported === 'degraded' ? 503 : 200 });
    }
    if (pathname === '/stream') return new Response(new ReadableStream({ start(controller) {
      stream = controller;
      send({ type: 'initial_load', projects: [project], ...(supported === 'stream' && { capabilities: { memorySearch: true } }) });
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
    if (pathname === '/api/observations') return Response.json({ items: [observation(1, 'Loaded timeline row')], hasMore: false });
    if (pathname === '/api/summaries' || pathname === '/api/prompts') return Response.json({ items: [], hasMore: false });
    if (pathname === '/api/projects') return Response.json({ projects: [project], sources: [], projectsBySource: {} });
    if (request.method === 'DELETE' && /^\/api\/(observation|summary)\/\d+$/.test(pathname)) {
      deleted.add(pathname);
      return Response.json({ success: true });
    }
    if (pathname === '/api/search') {
      requests.push(searchParams);
      const query = searchParams.get('query');
      if (query === 'limited') {
        return Response.json({ ...empty, observations: Array.from({ length: 21 }, (_, index) => observation(index + 10, `Limited ${index + 1}`)),
          meaningSearch: limited });
      }
      if (query === 'older') {
        await Bun.sleep(800);
        return Response.json({ ...empty, observations: [observation(2, 'Stale response')] });
      }
      if (query === 'slow') {
        await Bun.sleep(QUERY_EMBEDDING_WAIT_MS + 100);
        return Response.json({ ...empty, observations: [observation(2, 'Keyword fallback')], meaningSearch: unavailable });
      }
      if (query === 'intermittent') {
        const offset = Number(searchParams.get('offset'));
        const limit = Number(searchParams.get('limit'));
        if (searchParams.has('viewer_keyword_only')) {
          const rows = Array.from({ length: 65 }, (_, index) => observation(index + 100, `Keyword ${index + 1}`));
          if (memoryUpdated) rows[0].title = 'Keyword 1 after save';
          return Response.json({ ...empty, observations: rows.slice(offset, offset + limit), meaningSearch: unavailable });
        }
        if (offset === 40) return Response.json({ ...empty, meaningSearch: unavailable });
        const rows = Array.from({ length: 65 }, (_, index) => observation(index + 10, `Hybrid ${index + 1}`));
        return Response.json({ ...empty, observations: rows.slice(offset, offset + limit) });
      }
      if (query?.startsWith('recover')) {
        if (!memoryUpdated) {
          return Response.json({ ...empty, observations: [observation(9, 'Keyword while offline')], meaningSearch: unavailable });
        }
        if (searchParams.has('viewer_keyword_only')) {
          if (query === 'recover retry') return new Response(null, { status: 503 });
          return Response.json({ ...empty, observations: [observation(9, 'Refreshed keyword match')], meaningSearch: unavailable });
        }
        return Response.json({ ...empty, observations: [observation(9, 'Recovered meaning match')] });
      }
      if (query === 'timeout') {
        if (errorAttempts++ === 0) await Bun.sleep(800);
        return Response.json({ ...empty, observations: [observation(9, 'Retried request')] });
      }
      if (query === '#1') {
        return Response.json({ ...empty, observations: [observation(1, 'Loaded timeline row')] });
      }
      if (query === 'retry' && errorAttempts++ === 0) return new Response(null, { status: 503 });
      if (query === 'paged') {
        const offset = Number(searchParams.get('offset'));
        const limit = Number(searchParams.get('limit'));
        const rows = Array.from({ length: 65 }, (_, i) => observation(i + 1, `Paged result ${i + 1}`));
        if (memoryUpdated) rows.shift();
        return Response.json({ ...empty, observations: rows.slice(offset, offset + limit) });
      }
      if (query === '' && searchParams.has('dateStart')) {
        return Response.json({ ...empty, observations: [observation(2, 'Within date range')] });
      }
      if (query !== 'needle') return Response.json(empty);
      const offset = Number(searchParams.get('offset'));
      const limit = Number(searchParams.get('limit'));
      if (searchParams.has('type')) return Response.json({ ...empty, sessions: [{
        id: 10, project, request: 'Filtered needle summary', created_at_epoch: now, matchedBy: 'keyword',
      }] });
      return Response.json({
        observations: [...(memoryUpdated ? [observation(100, 'New needle'), observation(10, 'Updated record 1')] : [observation(10, 'Old record 1')]),
          ...Array.from({ length: 20 }, (_, i) => observation(i + 11, `Old record ${i + 2}`)), observation(99, 'Needle last page')]
          .filter(row => !deleted.has(`/api/observation/${row.id}`)).slice(offset, offset + limit),
        sessions: offset || deleted.has('/api/summary/10') ? [] : [{ id: 10, project, request: 'Old needle summary', created_at_epoch: now, matchedBy: 'keyword' }],
        prompts: offset ? [] : [{ id: 10, project, prompt_text: 'Needle prompt', created_at_epoch: now, matchedBy: 'meaning' }],
      });
    }
    return Response.json({});
  } });
  const chrome = launchChrome(server.url.href, { remoteDebugging: true, profilePrefix: 'claude-mem-memory-search-',
    extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1440,900'] });
  let page: DevToolsPage | undefined;
  try {
    page = await connectToPage(chrome, server.url.href);
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    if (width < 500) await page.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
    await until(page, 'document.querySelector(".mem-record .mem-row-title")?.textContent === "Loaded timeline row"', 'the loaded timeline');
    await check(page, requests, updateMemory);
  } finally {
    page?.close();
    await chrome.close();
    server.stop(true);
  }
}

const browserIt = chromeExecutablePath ? it : it.skip;

for (const [evidence, title] of [
  ['degraded', 'uses the advertised search capability during degraded queue health'],
  ['stream', 'uses stream capability evidence after a failed health request'],
] as const) {
  browserIt(title, async () => {
    await withViewer(evidence, 1440, async page => {
      await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    });
  }, 15_000);
}

browserIt('refreshes unpaged search results once for a pair of saved-memory events', async () => {
  await withViewer(true, 1440, async (page, requests, updateMemory) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'needle' });
    await until(page, `${titles}.includes("Old record 1")`, 'the first result');
    updateMemory();
    await until(page, `${titles}.includes("New needle") && ${titles}.includes("Updated record 1")`, 'the updated results');
    expect(requests.map(request => request.get('offset'))).toEqual(['0', '0']);
  });
}, 15_000);

browserIt('refreshes the loaded pages and keeps the open record when memory changes', async () => {
  await withViewer(true, 1440, async (page, requests, updateMemory) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'needle' });
    await until(page, `${titles}.includes("Old record 1")`, 'the first result');
    await page.evaluate(`Array.from(${results}.querySelectorAll('button')).find(button => button.textContent === 'Load more').click()`);
    await until(page, `${titles}.includes("Needle last page")`, 'the second page');
    const last = `Array.from(${results}.querySelectorAll('.mem-record-row')).find(row => row.querySelector('.mem-row-title')?.textContent === 'Needle last page')`;
    await page.evaluate(`${last}.click()`);
    updateMemory();
    await until(page, `${titles}.includes("New needle")`, 'the refreshed paged results');
    expect(await page.evaluate(`${last}?.getAttribute('aria-expanded')`)).toBe('true');
    expect(requests.map(request => [request.get('offset'), request.get('limit')])).toEqual([['0', '21'], ['20', '21'], ['0', '41']]);
  });
}, 15_000);

browserIt('loads the next page without a gap when an external deletion shifts the paged results', async () => {
  await withViewer(true, 1440, async (page, requests, updateMemory) => {
    const loadMore = `Array.from(${results}.querySelectorAll('button')).find(button => button.textContent === 'Load more')`;
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'paged' });
    await until(page, `${titles}.includes("Paged result 20")`, 'the first page');
    await page.evaluate(`${loadMore}.click()`);
    await until(page, `${titles}.includes("Paged result 40")`, 'the second page');
    await page.evaluate(`(() => {
      const schedule = window.setTimeout;
      window.setTimeout = (callback, delay, ...args) => {
        const timer = schedule(callback, delay === 300 ? 1000 : delay, ...args);
        if (delay === 300) window.refreshScheduled = true;
        return timer;
      };
    })()`);
    updateMemory();
    await until(page, 'window.refreshScheduled === true', 'the pending live refresh');
    expect(await page.evaluate(`${titles}.includes("Paged result 1")`)).toBe(true);
    await page.evaluate(`${loadMore}.click()`);
    await until(page, `${titles}.includes("Paged result 61")`, 'the third page');
    expect(await page.evaluate(titles)).toEqual(Array.from({ length: 60 }, (_, i) => `Paged result ${i + 2}`));
    expect(requests.map(request => [request.get('offset'), request.get('limit')])).toEqual([['0', '21'], ['20', '21'], ['0', '61']]);
  });
}, 15_000);

browserIt('keeps all loaded pages after the stream reports a deleted record', async () => {
  await withViewer(true, 1440, async (page, requests, updateMemory) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'paged' });
    await until(page, `${titles}.includes("Paged result 20")`, 'the first page');
    await page.evaluate(`Array.from(${results}.querySelectorAll('button')).find(button => button.textContent === 'Load more').click()`);
    await until(page, `${titles}.includes("Paged result 40")`, 'the second page');
    updateMemory(1);
    await until(page, `${titles}.includes("Paged result 41")`, 'the reloaded second page');
    expect(await page.evaluate(titles)).toEqual(Array.from({ length: 40 }, (_, i) => `Paged result ${i + 2}`));
    expect(requests.map(request => [request.get('offset'), request.get('limit')])).toEqual([['0', '21'], ['20', '21'], ['0', '41']]);
  });
}, 15_000);

browserIt('refreshes keyword results after a save and tries meaning search for a new query', async () => {
  await withViewer(true, 1440, async (page, requests, updateMemory) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'recover' });
    await until(page, `${titles}.includes("Keyword while offline")`, 'the unavailable response');
    expect(await page.evaluate(`!!${results}.querySelector('.mem-meaning-search')`)).toBe(true);
    updateMemory();
    await until(page, `${titles}.includes("Refreshed keyword match")`, 'the refreshed keyword result');
    expect(await page.evaluate(`!!${results}.querySelector('.mem-meaning-search')`)).toBe(true);
    await page.send('Input.insertText', { text: ' again' });
    await until(page, `${titles}.includes("Recovered meaning match")`, 'the recovered response');
    expect(await page.evaluate(`!!${results}.querySelector('.mem-meaning-search')`)).toBe(false);
    expect(requests.map(request => [request.get('query'), request.get('viewer_keyword_only')])).toEqual([
      ['recover', null], ['recover', 'true'], ['recover again', null],
    ]);
  });
}, 15_000);

browserIt('tries meaning search again on explicit retry after a keyword refresh fails', async () => {
  await withViewer(true, 1440, async (page, requests, updateMemory) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'recover retry' });
    await until(page, `${titles}.includes("Keyword while offline")`, 'the unavailable response');
    updateMemory();
    await until(page, `!!${results}.querySelector('[role=alert]')`, 'the failed keyword refresh');
    await page.evaluate(`Array.from(${results}.querySelectorAll('button')).find(button => button.textContent === 'Retry').click()`);
    await until(page, `${titles}.includes("Recovered meaning match")`, 'the recovered response');
    expect(requests.map(request => [request.get('offset'), request.get('viewer_keyword_only')])).toEqual([
      ['0', null], ['0', 'true'], ['0', null],
    ]);
  });
}, 15_000);

browserIt('supports browsers without AbortSignal combinators and retries a timed-out call', async () => {
  await withViewer(true, 1440, async (page, requests) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`(() => {
      AbortSignal.any = undefined;
      AbortSignal.timeout = undefined;
      const schedule = window.setTimeout;
      window.setTimeout = (callback, delay, ...args) =>
        schedule(callback, delay === ${MEMORY_SEARCH_CALLER_TIMEOUT_MS} ? 200 : delay, ...args);
    })()`);
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'timeout' });
    await until(page, `${results}?.querySelector('[role=alert]')?.textContent === "Could not search memory."`, 'the timed-out call');
    expect(requests).toHaveLength(1);
    await page.evaluate(`Array.from(${results}.querySelectorAll('button')).find(button => button.textContent === 'Retry').click()`);
    await until(page, `${titles}.includes("Retried request")`, 'the successful retry');
    expect(requests.map(request => request.get('offset'))).toEqual(['0', '0']);
  });
}, 15_000);

browserIt('pastes the copied record id into whole-memory search', async () => {
  await withViewer(true, 1440, async (page, requests) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.copiedRecordId = text; } },
    })`);
    await page.evaluate('document.querySelector(".mem-record-row").click()');
    await until(page, '!!document.querySelector(".mem-record-menu")', 'the record actions');
    await page.evaluate('document.querySelector(".mem-record-menu").click()');
    const copy = `Array.from(document.querySelectorAll('[role=menuitem]')).find(item => item.textContent === 'Copy id #1')`;
    await until(page, `!!${copy}`, 'the copy action');
    await page.evaluate(`${copy}.click()`);
    await until(page, 'window.copiedRecordId !== undefined', 'the copied id');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: await page.evaluate('window.copiedRecordId') });
    await until(page, `${titles}.includes("Loaded timeline row")`, 'the copied record');
    expect(requests.map(request => request.get('query'))).toEqual(['#1']);
  });
}, 15_000);

browserIt('shows limited meaning coverage without switching to keyword pagination', async () => {
  await withViewer(true, 1440, async (page, requests) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'limited' });
    await until(page, `${results}?.querySelector('.mem-meaning-search')?.textContent === "Some matches by meaning may be missing"`, 'the coverage notice');
    await page.evaluate(`Array.from(${results}.querySelectorAll('button')).find(button => button.textContent === 'Load more').click()`);
    await until(page, `!${results}.querySelector('[aria-busy=true]')`, 'the next page');
    expect(requests.map(request => [request.get('offset'), request.get('viewer_keyword_only')])).toEqual([['0', null], ['20', null]]);
  });
}, 15_000);

browserIt('waits for the semantic deadline and displays the keyword fallback', async () => {
  await withViewer(true, 1440, async page => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'slow' });
    await until(page, `${titles}.includes("Keyword fallback")`, 'the keyword fallback', QUERY_EMBEDDING_WAIT_MS + 6000);
    expect(await page.evaluate(`${results}.querySelector('[role=status]')?.textContent`)).toBe(MEANING_SEARCH_COVERAGE_WORDS[unavailable]);
  });
}, 45_000);

browserIt('rebuilds the loaded window with keyword results if meaning search fails while paging', async () => {
  await withViewer(true, 1440, async (page, requests, updateMemory) => {
    const loadMore = `Array.from(${results}.querySelectorAll('button')).find(button => button.textContent === 'Load more')`;
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'intermittent' });
    await until(page, `${titles}.includes("Hybrid 1")`, 'the hybrid results');
    await page.evaluate(`${loadMore}.click()`);
    await until(page, `${titles}.includes("Hybrid 40")`, 'the second hybrid page');
    await page.evaluate(`${loadMore}.click()`);
    await until(page, `${titles}.includes("Keyword 60")`, 'the full keyword window');
    expect(await page.evaluate(titles)).toEqual(Array.from({ length: 60 }, (_, i) => `Keyword ${i + 1}`));
    updateMemory();
    await until(page, `${titles}.includes("Keyword 1 after save")`, 'the refreshed keyword window');
    expect(await page.evaluate(titles)).toHaveLength(60);
    expect(requests.map(request => [request.get('offset'), request.get('limit'), request.get('viewer_keyword_only')])).toEqual([
      ['0', '21', null], ['20', '21', null], ['40', '21', null], ['0', '61', 'true'], ['0', '61', 'true'],
    ]);
  });
}, 45_000);

browserIt('dismisses the date range on outside clicks, including non-focusable space', async () => {
  await withViewer(true, 390, async page => {
    const dates = 'document.querySelector(".mem-search-dates")';
    // Hit the padding inside the panel or the empty space to the right of the tabs.
    const clickEdge = async (selector: string) => {
      const { right, top } = await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x: right - 6, y: top + 8, button: 'left', clickCount: 1 });
      }
    };
    await until(page, `!!${dates}`, 'the date filter');
    await clickEdge('.mem-search-dates summary');
    expect(await page.evaluate(`${dates}.open`)).toBe(true);
    await clickEdge('.mem-tabs');
    expect(await page.evaluate(`${dates}.open`)).toBe(false);

    await clickEdge('.mem-search-dates summary');
    await clickEdge('.mem-search-date-fields');
    expect(await page.evaluate(`${dates}.open`)).toBe(true);
    // A pending copy can briefly move focus outside the panel to select text.
    await page.evaluate(`(() => {
      const field = document.body.appendChild(document.createElement('textarea'));
      field.select();
      field.remove();
    })()`);
    expect(await page.evaluate(`${dates}.open`)).toBe(true);
    await press(page, '/');
    expect(await page.evaluate(`document.activeElement === ${field}`)).toBe(true);
    expect(await page.evaluate(`${dates}.open`)).toBe(false);
  });
}, 15_000);

browserIt('filters by date with an empty query and keeps out-of-range dates editable', async () => {
  await withViewer(true, 1440, async (page, requests) => {
    const calendar = 'document.querySelector(".mem-search-dates summary")';
    await until(page, `!!${calendar}`, 'the date filter');
    await page.evaluate(`${calendar}.click(); ${setStartDate('2024-01-01')}`);
    await until(page, `${titles}.includes("Within date range")`, 'a date-only result');
    expect(requests.at(-1)?.get('query')).toBe('');
    expect(requests.at(-1)?.get('dateStart')).toBeTruthy();

    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'needle' });
    await until(page, `${titles}.includes("Needle prompt")`, 'the queried result');
    await press(page, 'Escape');
    await until(page, `${titles}.includes("Within date range")`, 'the retained date filter');
    await page.send('Input.insertText', { text: 'needle' });
    await page.evaluate(`${calendar}.click(); ${setStartDate('10000-01-01')}`);
    await until(page, `${startDate}.getAttribute('aria-invalid') === 'true' && ${titles}.includes("Needle prompt")`, 'an editable invalid date');
    expect(requests.at(-1)?.has('dateStart')).toBe(false);
    await page.evaluate(setStartDate('2024-01-02'));
    await until(page, `!${startDate}.hasAttribute('aria-invalid') && ${titles}.includes("Needle prompt")`, 'the corrected date');
    expect(requests.at(-1)?.has('dateStart')).toBe(true);
  });
}, 45_000);

browserIt('deletes old observations and summaries through record actions and refreshes the result offsets', async () => {
  await withViewer(true, 1440, async (page, requests) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'needle' });
    await until(page, `${titles}.includes("Old needle summary")`, 'the old results');
    for (const [kind, title] of [['observation', 'Old record 1'], ['summary', 'Old needle summary']]) {
      const card = `Array.from(${results}.querySelectorAll('.mem-record--${kind}')).find(row => row.querySelector('.mem-row-title').textContent === ${JSON.stringify(title)})`;
      await page.evaluate(`${card}.querySelector('.mem-record-row').click()`);
      await until(page, `!!${card}.querySelector('.mem-record-menu')`, `the opened ${kind}`);
      await page.evaluate(`${card}.querySelector('.mem-record-menu').click()`);
      await until(page, `!!${card}.querySelector('[role=menuitem]')`, `the ${kind} actions`);
      await page.evaluate(`Array.from(${card}.querySelectorAll('[role=menuitem]')).find(item => item.textContent.startsWith('Delete')).click()`);
      await until(page, `!!${card}.querySelector('.inline-confirm-danger')`, `the ${kind} confirmation`);
      const count = requests.length;
      expect(await page.evaluate(`${titles}.includes(${JSON.stringify(title)})`)).toBe(true);
      await page.evaluate(`${card}.querySelector('.inline-confirm-danger').click()`);
      await until(page, `!${titles}.includes(${JSON.stringify(title)}) && !${results}.querySelector('[aria-busy=true]')`, `the deleted ${kind} and refreshed results`);
      expect(requests.slice(count).map(request => request.get('offset'))).toEqual(['0']);
    }
    await page.evaluate(`Array.from(${results}.querySelectorAll('button')).find(button => button.textContent === 'Load more').click()`);
    await until(page, `${titles}.includes("Needle last page")`, 'the remaining observation');
    expect(await page.evaluate(titles)).toHaveLength(22);
  });
}, 45_000);

browserIt('updates the owning Codex session count after deleting an observation found only by search', async () => {
  const store = new SessionStore(':memory:');
  try {
    const session = { contentSessionId: 'codex-older', platformSource: 'codex' };
    const sessionId = store.createSDKSession(session.contentSessionId, project, 'Earlier session', undefined, session.platformSource);
    store.ensureMemorySessionIdRegistered(sessionId, 'older-memory');
    const { id } = store.storeObservation('older-memory', project, {
      type: 'discovery', title: 'Searchonly observation', subtitle: null, narrative: null,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, now);
    const search = new SearchManager(new SessionSearch(store.db), store, null,
      new FormattingService(), new TimelineService());

    await withViewer(true, 1440, async page => {
      const navigate = (hash: string) => page.evaluate(`location.hash = ${JSON.stringify(hash)}`);
      await navigate(sessionsHash());
      await until(page, 'document.querySelector(".mem-session-count")?.textContent === "1 memory"', 'the original session count');
      await navigate(timelineHash());
      await until(page, `${field}?.placeholder === "Search memory"`, 'the timeline search field');
      await page.evaluate(`${field}.focus()`);
      await page.send('Input.insertText', { text: 'searchonly' });
      await until(page, `${titles}.includes("Searchonly observation")`, 'the search-only observation');
      await page.evaluate(`${rowButton(0)}.click()`);
      const card = `${results}.querySelector('.mem-record--observation')`;
      await until(page, `!!${card}.querySelector('.mem-record-menu')`, 'the opened observation');
      await page.evaluate(`${card}.querySelector('.mem-record-menu').click()`);
      await until(page, `!!${card}.querySelector('[role=menuitem]')`, 'the observation actions');
      await page.evaluate(`Array.from(${card}.querySelectorAll('[role=menuitem]')).find(item => item.textContent.startsWith('Delete')).click()`);
      await until(page, `!!${card}.querySelector('.inline-confirm-danger')`, 'the deletion confirmation');
      await page.evaluate(`${card}.querySelector('.inline-confirm-danger').click()`);
      await until(page, `!${titles}.includes("Searchonly observation")`, 'the deleted result');

      await navigate(sessionHash(session));
      const count = 'document.querySelector(".mem-session-memories h2")?.textContent';
      await until(page, `!!${count}`, 'the session detail');
      expect(await page.evaluate(count)).toBe('0 memories');
    }, async request => {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname === '/api/observations') return Response.json({
        items: searchParams.has('contentSessionId') ? [] : [observation(99, 'Loaded timeline row')], hasMore: false,
      });
      if (pathname === '/api/sessions') return Response.json({ sessions: [{
        content_session_id: session.contentSessionId, platform_source: session.platformSource,
        project, started_at_epoch: now, item_count: 1,
      }], hasMore: false });
      if (pathname === '/api/search') {
        return Response.json(await search.search(Object.fromEntries(searchParams), undefined, { viewer: true }));
      }
      if (request.method === 'DELETE' && pathname === `/api/observation/${id}`) {
        store.db.run('DELETE FROM observations WHERE id = ?', [id]);
        return Response.json({ success: true });
      }
    });
  } finally {
    store.close();
  }
}, 45_000);

browserIt('keeps the search shortcut out of the image viewer until it closes', async () => {
  const image = { id: '00000001-0000-4000-8000-000000000000', label: 'event1_image1', inspection: 'inspected' };
  await withViewer(true, 1024, async page => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the search box');
    await press(page, '/');
    await page.send('Input.insertText', { text: 'diagram' });
    await until(page, `${titles}.includes("Diagram")`, 'the result with an image');
    await press(page, 'Enter');
    const thumbnail = 'document.querySelector(".media-thumb-button")';
    await until(page, `!!${thumbnail}`, 'the image thumbnail');
    await page.evaluate(`${thumbnail}.click()`);
    const onCloseButton = 'document.activeElement === document.querySelector(".media-lightbox-close")';
    await until(page, onCloseButton, 'focus inside the image viewer');
    await press(page, '/');
    expect(await page.evaluate(onCloseButton)).toBe(true);
    await press(page, 'Escape');
    await until(page, `document.activeElement === ${thumbnail}`, 'focus back on the thumbnail');
    await press(page, '/');
    expect(await page.evaluate(`document.activeElement === ${field}`)).toBe(true);
  }, request => {
    if (new URL(request.url).pathname === '/api/search') return Response.json({
      ...empty, observations: [{ ...observation(42, 'Diagram'), media: { version: 1, attachments: [image] } }],
    });
  });
}, 45_000);

browserIt('searches older memory with a stable mobile toolbar, highlights, keyboard navigation and offsets', async () => {
  await withViewer(true, 390, async (page, requests) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.settle();
    const box = `JSON.stringify(${field}.getBoundingClientRect().toJSON())`;
    const before = await page.evaluate(box);
    // The keyboard shortcut moves focus out of All types. Its menu must not cover the results.
    const typesMenu = 'document.querySelector(".mem-types-menu")';
    await page.evaluate('document.querySelector(".mem-types-trigger").focus()');
    await press(page, 'ArrowDown');
    await press(page, 'ArrowDown');
    expect(await page.evaluate(`${typesMenu}.contains(document.activeElement)`)).toBe(true);
    await press(page, '/');
    expect(await page.evaluate(`document.activeElement === ${field}`)).toBe(true);
    expect(await page.evaluate(`${typesMenu}.hidden`)).toBe(true);
    expect(await page.evaluate('getComputedStyle(document.querySelector(".mem-search")).outlineStyle')).toBe('solid');
    expect(await page.evaluate(`getComputedStyle(${field}).boxShadow`)).toBe('none');
    const dateButton = 'document.querySelector(".mem-search-dates summary")';
    expect(await page.evaluate(`${dateButton}.getBoundingClientRect().width`)).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(`${dateButton}.getBoundingClientRect().top === document.querySelector(".project-picker-trigger").getBoundingClientRect().top`)).toBe(true);
    await page.send('Input.insertText', { text: 'need' });
    await Bun.sleep(100);
    expect(requests).toHaveLength(0);
    await page.send('Input.insertText', { text: 'le' });
    await until(page, `${titles}.includes("Needle prompt")`, 'all three search result kinds');
    await page.settle();
    expect(requests.map(request => request.get('query'))).toEqual(['needle']);
    expect(Object.fromEntries(requests[0])).toMatchObject({ format: 'json', viewer: 'true', offset: '0' });
    expect(await page.evaluate(box)).toBe(before);
    expect(await page.evaluate(titles)).toEqual(expect.arrayContaining(['Old record 1', 'Old needle summary', 'Needle prompt']));
    expect(await page.evaluate(`${results}.querySelector('.mem-record--observation mark').textContent`)).toBe('Needle');
    expect(await page.evaluate(`!!${results}.querySelector('.mem-record--observation .mem-search-excerpt b')`)).toBe(false);
    expect(await page.evaluate(`${results}.textContent`)).toContain('Meaning match');
    await page.evaluate(`${field}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }))`);
    expect(await page.evaluate(`${field}.value`)).toBe('needle');
    await press(page, 'ArrowDown');
    expect(await page.evaluate(`document.activeElement === ${rowButton(0)}`)).toBe(true);
    await press(page, 'ArrowDown');
    expect(await page.evaluate(`document.activeElement === ${rowButton(1)}`)).toBe(true);
    await press(page, 'ArrowUp');
    await press(page, 'Enter');
    expect(await page.evaluate(`${rowButton(0)}.getAttribute('aria-expanded')`)).toBe('true');
    expect(await page.evaluate(`getComputedStyle(${results}.querySelector('.mem-record-chev')).transitionProperty`)).toBe('none');

    const more = `Array.from(${results}.querySelectorAll('button')).find(button => button.textContent === 'Load more')`;
    expect(await page.evaluate(`${more}.getBoundingClientRect().height`)).toBeGreaterThanOrEqual(44);
    await page.evaluate(`${more}.click()`);
    await until(page, `${titles}.includes("Needle last page")`, 'the next offset');
    expect(Number(requests[1].get('offset'))).toBe(Number(requests[0].get('limit')) - 1);
    await page.evaluate(`${rowButton(0)}.focus()`);
    await press(page, 'Escape');
    await until(page, `!${results} && ${field}.value === ""`, 'the timeline after Escape');
    await page.settle();
    expect(await page.evaluate(box)).toBe(before);
  });
}, 45_000);

browserIt('keeps the newest query, passes project, kind and date filters, and retries a localized search error', async () => {
  await withViewer(true, 1440, async (page, requests) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await press(page, '/');
    await page.send('Input.insertText', { text: 'older' });
    await until(page, `${results}?.textContent.includes("Searching memory…")`, 'search loading');
    const deadline = Date.now() + 6000;
    while (!requests.some(request => request.get('query') === 'older')) {
      if (Date.now() > deadline) throw new Error('The older search never started');
      await Bun.sleep(25);
    }
    await press(page, 'Escape');
    await page.send('Input.insertText', { text: 'needle' });
    await until(page, `${titles}.includes("Needle prompt")`, 'the newer answer');
    await Bun.sleep(550);
    expect(await page.evaluate(titles)).not.toContain('Stale response');

    await page.evaluate(`document.querySelector('.project-picker-trigger').click()`);
    const option = `document.querySelector('.project-picker-popover:not([hidden]) [role="option"][data-value="${project}"]')`;
    await until(page, `!!${option}`, 'the project option');
    await page.evaluate(`${option}.click()`);
    await page.evaluate(`document.querySelector('.mem-types-trigger').click()`);
    await until(page, `Array.from(document.querySelectorAll('.mem-types-item')).some(button => button.textContent.trim() === "Summary")`, 'a type absent from loaded rows');
    await page.evaluate(`Array.from(document.querySelectorAll('.mem-types-item')).find(button => button.textContent.trim() === "Summary").click()`);
    await page.evaluate(`document.querySelector('.mem-search-dates summary').click()`);
    await page.evaluate(`(() => {
      const date = document.querySelector('.mem-search-dates input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(date, '2024-01-01');
      date.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(page, `${titles}.includes("Filtered needle summary")`, 'the filtered results');
    expect(Object.fromEntries(requests.at(-1)!)).toMatchObject({ project, type: 'sessions', dateStart: expect.any(String), offset: '0' });
    expect(await page.evaluate(`!!${results}.querySelector('.mem-meaning-search')`)).toBe(false);
    await page.evaluate(`dispatchEvent(new Event('fixture-japanese'))`);
    await until(page, `${field}?.placeholder === "記憶を検索"`, 'the Japanese search label');
    await press(page, 'Escape');
    await page.evaluate(`${field}.focus()`);
    await press(page, 'Escape');
    await page.send('Input.insertText', { text: 'retry' });
    await until(page, `${results}?.textContent.includes("記憶を検索できませんでした。")`, 'a localized search error');
    await page.evaluate(`${results}.querySelector('button').click()`);
    await until(page, `${results}?.textContent.includes("検索に一致する記憶はありません。")`, 'localized empty results after retry');
  });
}, 45_000);

browserIt('keeps the loaded filter and label when the host has no search capability', async () => {
  await withViewer(false, 390, async (page, requests) => {
    expect(await page.evaluate(`${field}.placeholder`)).toBe('Find in loaded memories');
    await page.evaluate(`${field}.focus()`);
    await page.send('Input.insertText', { text: 'unmatched' });
    await until(page, `document.querySelector(".mem-find-note")?.textContent.startsWith("0 of the")`, 'the loaded rows filter');
    expect(await page.evaluate('document.querySelectorAll(".mem-record").length')).toBe(0);
    await Bun.sleep(400);
    expect(requests).toEqual([]);
  });
}, 45_000);
