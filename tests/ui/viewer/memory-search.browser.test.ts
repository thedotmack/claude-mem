import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, type DevToolsPage,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the Memory search checks.');

const field = 'document.querySelector(".mem-feed input[type=search]")';
const results = 'document.querySelector(".mem-search-results")';
const titles = `Array.from(${results}?.querySelectorAll('.mem-row-title') ?? [], title => title.textContent)`;
const rowButton = (index: number) => `${results}.querySelectorAll('.mem-record-row')[${index}]`;
const project = 'pr4-project';
const now = Date.UTC(2024, 0, 1, 12);
const observation = (id: number, title: string) => ({
  id, project, type: 'discovery', title, narrative: 'Older memory contains a <b>Needle</b>.', created_at_epoch: now, matchedBy: 'keyword',
});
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

async function until(page: DevToolsPage, expression: string, what: string) {
  const deadline = Date.now() + 6000;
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

async function withViewer(supported: boolean, width: number,
  check: (page: DevToolsPage, requests: URLSearchParams[]) => Promise<void>) {
  const requests: URLSearchParams[] = [];
  let errorAttempts = 0;
  const script = bundle();
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 0, async fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === '/') return htmlResponse(readViewerTemplateHtml());
    if (pathname === '/viewer-bundle.js') return scriptResponse(script);
    if (pathname === '/api/health') return Response.json(supported ? { capabilities: { memorySearch: true } } : { runtime: 'server' });
    if (pathname === '/stream') return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'initial_load', projects: [project] })}\n\n`));
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
    if (pathname === '/api/observations') return Response.json({ items: [observation(1, 'Loaded timeline row')], hasMore: false });
    if (pathname === '/api/summaries' || pathname === '/api/prompts') return Response.json({ items: [], hasMore: false });
    if (pathname === '/api/projects') return Response.json({ projects: [project], sources: [], projectsBySource: {} });
    if (pathname === '/api/search') {
      requests.push(searchParams);
      const query = searchParams.get('query');
      if (query === 'older') {
        await Bun.sleep(800);
        return Response.json({ ...empty, observations: [observation(2, 'Stale response')] });
      }
      if (query === 'retry' && errorAttempts++ === 0) return new Response(null, { status: 503 });
      if (query !== 'needle') return Response.json(empty);
      const offset = Number(searchParams.get('offset'));
      if (offset) return Response.json({ ...empty, observations: [observation(99, 'Needle last page')] });
      if (searchParams.has('type')) return Response.json({ ...empty, sessions: [{
        id: 10, project, request: 'Filtered needle summary', created_at_epoch: now, matchedBy: 'keyword',
      }] });
      return Response.json({
        observations: Array.from({ length: Number(searchParams.get('limit')) }, (_, i) => observation(i + 10, `Old record ${i + 1}`)),
        sessions: [{ id: 10, project, request: 'Old needle summary', created_at_epoch: now, matchedBy: 'keyword' }],
        prompts: [{ id: 10, project, prompt_text: 'Needle prompt', created_at_epoch: now, matchedBy: 'meaning' }],
        meaningSearch: { state: 'loading', indexed: 3, total: 7 },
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
    await check(page, requests);
  } finally {
    page?.close();
    await chrome.close();
    server.stop(true);
  }
}

const browserIt = chromeExecutablePath ? it : it.skip;

browserIt('searches older memory with a stable mobile toolbar, highlights, keyboard navigation and offsets', async () => {
  await withViewer(true, 390, async (page, requests) => {
    await until(page, `${field}?.placeholder === "Search memory"`, 'the worker search label');
    await page.settle();
    const box = `JSON.stringify(${field}.getBoundingClientRect().toJSON())`;
    const before = await page.evaluate(box);
    await press(page, '/');
    expect(await page.evaluate(`document.activeElement === ${field}`)).toBe(true);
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
    expect(await page.evaluate(`${results}.textContent`)).toContain('3 of 7 records indexed');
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
