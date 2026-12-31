import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, withTimeout, type DevToolsPage,
} from '../../helpers/chrome-devtools';
import { LOG_COMPONENT_KEYS, LOG_SEVERITIES, severityCount, type LogLevel } from '../../../src/ui/viewer/utils/logs-display';
import { COMPONENT_WORDS, SEVERITY_WORDS } from '../../../src/ui/viewer/components/LogsPage';
import { createGate, SESSION_COOKIE } from '../../../services/viewer-host/src/gate';
import { signToken } from '../../../services/viewer-host/src/token';

failOnCiWithoutChrome('CI requires Chrome for the logs page checks.');

// The Memory logs page (#/logs, Phase 11 item 9, Codex D20) inside the real viewer stylesheet, against a fake worker:
// loading before the first read, Find in logs and the severity counts in the first row, Filter, the Log actions menu,
// recycled rows that open in place, the in-page clear question, a refused read, and nothing sideways at 390px.

const FILE_PATH = '/Users/someone/.claude-mem/logs/claude-mem-2026-11-16.log';
/**
 * Each test here took 0.74-2.19 s, Chrome start included (3 runs of the file, 2026-11-29). 90 s is about 40x the
 * longest, for a cold Chrome on a shared CI runner with the full lane beside it, where the verify run saw fixed
 * in-page deadlines run out (Phase 11 verify, sync-status).
 */
const LOGS_PAGE_TEST_TIMEOUT_MS = 90_000;
/** A cold headless Chrome start: under 1 s here; 30 s for a slow CI runner, kept apart from the test's own steps. */
const CHROME_READY_TIMEOUT_MS = 30_000;
/** Every wait is for a page change that draws within a few frames here; 10 s only turns a hang into a named failure. */
const PAGE_CHANGE_TIMEOUT_MS = 10_000;
/** The page's words in English: its tables take a translate function, and English is the key itself. */
const english = (words: string) => words;
const SEVERITY_ENGLISH = LOG_SEVERITIES.map(choice => SEVERITY_WORDS[choice](english));
/** The severity control's words with their counts, "All levels 998", from the sample's own per-level counts. */
const severityWithCounts = (counts: Record<string, number>) =>
  LOG_SEVERITIES.map(choice => `${SEVERITY_WORDS[choice](english)} ${severityCount(counts as Record<LogLevel, number>, choice).toLocaleString('en-US')}`);
const record = (index: number, level: string, component: string, message: string) =>
  `[2026-11-16 18:${String(Math.floor(index / 60) % 60).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}.${String(index % 1000).padStart(3, '0')}] [${level.padEnd(5)}] [${component.padEnd(6)}] ${message}`;

/** 1,000 lines: 1 debug, 3 warnings, 2 errors (one with two stack lines under it), one very long line, the rest info. */
function sampleLines(): { text: string; counts: Record<string, number> } {
  const lines: string[] = [];
  const counts: Record<string, number> = { DEBUG: 0, INFO: 0, WARN: 0, ERROR: 0 };
  const add = (level: string, component: string, message: string) => { counts[level] += 1; lines.push(record(lines.length, level, component, message)); };
  add('DEBUG', 'SDK', 'LINE-FIRST debug line');
  for (let index = 0; lines.length < 990; index++) {
    if (index === 100) add('WARN', 'QUEUE', 'queue depth 69 needle');
    else if (index === 200) add('WARN', 'HTTP', 'GET /api/observations took 7,412 ms');
    else if (index === 300) add('WARN', 'SESSION', 'session slow');
    else if (index === 400) { add('ERROR', 'WORKER', 'reviews: database is locked'); lines.push('  Error: database is locked', '    at step (db.ts:1:1)'); }
    else if (index === 500) add('INFO', 'DB', `LONG-LINE ${'x'.repeat(5000)} END-OF-LONG-LINE`);
    else add('INFO', 'WORKER', `LINE-${String(index).padStart(4, '0')} plain info filler`);
  }
  while (lines.length < 999) add('INFO', 'HOOK', `LINE-TAIL-${lines.length}`);
  add('ERROR', 'DB', 'LINE-LAST media convert failed needle');
  return { text: lines.join('\n'), counts };
}

interface Worker {
  server: ReturnType<typeof Bun.serve>;
  setLogs: (body: object) => void;
  clears: () => number;
  liveReady: Promise<void>;
}

// The Fly host's own gate (services/viewer-host/src/gate.ts), in front of the fake worker for `refuse`: the owner's
// signed-in read of /api/logs gets exactly what the gate sends there (403, its JSON reason, no status text of its own).
const GATE_SECRET = 'x'.repeat(40);
const GATE_OWNER = 'user-owner';
const GATE_ORIGIN = 'https://viewer.example';
function readThroughGate(request: Request, workerOrigin: string): Promise<Response> {
  const gate = createGate({ ownerUserId: GATE_OWNER, secret: GATE_SECRET, upstreamOrigin: workerOrigin, publicOrigin: GATE_ORIGIN,
    signInUrl: 'https://cmem.example/work', fetchImpl: () => { throw new Error('the gate must refuse this read, not forward it'); } });
  const session = signToken(GATE_SECRET, { sub: GATE_OWNER, aud: 'session', exp: Math.floor(Date.now() / 1000) + 3600 });
  return gate(new Request(new URL(new URL(request.url).pathname, GATE_ORIGIN), { headers: { Cookie: `${SESSION_COOKIE}=${session}` } }));
}

/**
 * `holdFirstRead` keeps the first read unanswered until the page has recorded what it says meanwhile (it asks for
 * /loading-seen), so the check never races the page's own read time limit. `refuse` answers every read through the
 * Fly host's gate.
 */
function startWorker(script: string, holdFirstRead: boolean, initialBody: object, refuse = false): { worker: Worker; ready: Promise<void> } {
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  let markLiveReady!: () => void;
  const liveReady = new Promise<void>(resolve => { markLiveReady = resolve; });
  let release!: () => void;
  const held = holdFirstRead ? new Promise<void>(resolve => { release = resolve; }) : Promise.resolve();
  if (!holdFirstRead) release = () => {};
  let body = initialBody;
  let reads = 0;
  let clears = 0;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/') return htmlResponse(readViewerTemplateHtml());
    if (url.pathname === '/viewer-bundle.js') return scriptResponse(script);
    if (url.pathname === '/ready') { markReady(); return new Response('ready'); }
    if (url.pathname === '/loading-seen') { release(); return new Response('released'); }
    if (url.pathname === '/api/logs') {
      reads += 1;
      if (reads === 1) await held;
      if (refuse) return readThroughGate(request, server.url.origin);
      return Response.json(body);
    }
    if (url.pathname === '/api/logs/events') {
      // Match LogsRoutes: a native EventSource receives an initial invalidation
      // and remains connected until the browser closes it.
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: changed\n\n'));
          markLiveReady();
        },
      }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } });
    }
    if (url.pathname === '/api/logs/clear' && request.method === 'POST') {
      clears += 1;
      body = { logs: '', path: FILE_PATH, exists: true, totalLines: 0, returnedLines: 0 };
      return Response.json({ success: true });
    }
    return Response.json({});
  } });
  return { worker: { server, setLogs: next => { body = next; }, clears: () => clears, liveReady }, ready };
}

const bundle = () => compileBrowserFixture(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { LogsPage } from './src/ui/viewer/components/LogsPage';
  window.confirm = () => { throw new Error('the logs page must not use the browser confirm box'); };
  createRoot(document.getElementById('root')).render(<LogsPage />);
  fetch('/ready');
  // What the page says while its first read is on its way, recorded before a holding worker answers that read.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const state = document.querySelector('.mem-logs-state');
    window.beforeFirstRead = { words: state?.textContent ?? null, role: state?.getAttribute('role') ?? null,
      lead: !!document.querySelector('.mem-logs-pagehead .mem-leadtext'),
      levels: [...document.querySelectorAll('.mem-logs-level')].map(button => button.textContent.trim()) };
    fetch('/loading-seen');
  }));
`);

async function openPage(width: number, height: number, holdFirstRead: boolean, initialBody: object, refuse = false) {
  const { worker, ready } = startWorker(bundle(), holdFirstRead, initialBody, refuse);
  const pageUrl = worker.server.url.href;
  const chrome = launchChrome(pageUrl, { remoteDebugging: true, profilePrefix: 'claude-mem-logs-page-',
    extraFlags: [...UNTHROTTLED_TIMER_FLAGS, `--window-size=${width},${height}`] });
  await withTimeout(ready, CHROME_READY_TIMEOUT_MS, 'Logs page browser did not become ready');
  const page = await connectToPage(chrome, pageUrl);
  // Headless Chrome will not make a window narrower than 500px; a phone width is emulated instead.
  if (width < 500) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
    await page.send('Page.reload', {});
    await waitFor(page, `document.readyState === 'complete' && !!document.querySelector('.mem-logs')`, 'the reload at phone width');
  }
  // Headless Chrome hides the page on a native Escape, which stops the frames settle() waits for.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await page.settle();
  return { worker, chrome, page };
}

async function waitFor(page: DevToolsPage, expression: string, what: string): Promise<void> {
  const deadline = Date.now() + PAGE_CHANGE_TIMEOUT_MS;
  while (!await page.evaluate(expression)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

async function press(page: DevToolsPage, key: string, code: string, keyCode: number): Promise<void> {
  const event = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  await page.settle();
}

const listWords = `document.querySelector('.mem-logs-list .mem-logs-state')?.textContent ?? null`;
const searchBox = `document.querySelector('.mem-logs-toolbar .mem-search input')`;
const actionsButton = `document.querySelector('.mem-logs-actions')`;
/** The "Log actions" item with these words (the menu keeps its items in the page while closed). */
const action = (words: string) => `[...document.querySelectorAll('.mem-logs-menu [role^="menuitem"]')].find(item => item.textContent.trim() === ${JSON.stringify(words)})`;
const shownMessages = `[...document.querySelectorAll('.mem-log-message')].map(message => message.textContent)`;

(chromeExecutablePath ? it : it.skip)('loads before it says "No logs available yet.", then counts, finds, filters and recycles in a full-height page (1440px)', async () => {
  let opened: Awaited<ReturnType<typeof openPage>> | undefined;
  try {
    opened = await openPage(1440, 900, true, { logs: '', path: FILE_PATH, exists: true, totalLines: 0, returnedLines: 0 });
    const { worker, page } = opened;

    // B3: while the first read is on its way the list says it is loading, never that there are no logs.
    await waitFor(page, `!!window.beforeFirstRead`, 'the words recorded while the first read was held');
    expect(await page.evaluate(`window.beforeFirstRead`))
      // No counts and no lead line yet: a 0 before the first read would be a number nobody measured.
      .toEqual({ words: 'Loading logs…', role: 'status', lead: false, levels: SEVERITY_ENGLISH });
    await waitFor(page, `${listWords} === 'No logs available yet.'`, 'the empty words after an empty read');

    // A read with lines, asked for from "Log actions": counts per severity over all of them.
    const { text, counts } = sampleLines();
    worker.setLogs({ logs: text, path: FILE_PATH, exists: true, totalLines: 72095, returnedLines: 1000 });
    await page.evaluate(`${action('Refresh')}.click()`);
    await waitFor(page, `!!document.querySelector('.mem-log-row')`, 'rows after Refresh');
    await page.settle();
    const summary = await page.evaluate(`(() => {
      const root = document.querySelector('.mem-logs');
      const toolbar = root.querySelector('.mem-logs-toolbar');
      const search = toolbar.querySelector('.mem-search').getBoundingClientRect();
      const levels = toolbar.querySelector('.mem-logs-levels').getBoundingClientRect();
      const list = root.querySelector('.mem-logs-list').getBoundingClientRect();
      const crumb = root.querySelector('.mem-crumbs a');
      return {
        heading: root.querySelector('h1').textContent,
        crumb: { words: crumb.textContent, href: crumb.getAttribute('href') },
        lead: root.querySelector('.mem-logs-pagehead .mem-leadtext').textContent.replace(/Updated at .*$/, 'Updated at …'),
        // The first row: the find box first, then the severity control beside it, the same height and line.
        firstRow: [toolbar.children[0].querySelector('input')?.placeholder, toolbar.children[1].getAttribute('aria-label')],
        sameLine: Math.abs(search.top - levels.top) < 1 && Math.abs(search.bottom - levels.bottom) < 1,
        levels: [...toolbar.querySelectorAll('.mem-logs-level')].map(button => button.textContent.trim()),
        // One choice of three: a radio group with one Tab stop, the chosen choice.
        severity: [toolbar.querySelector('.mem-logs-levels').getAttribute('role'),
          ...[...toolbar.querySelectorAll('.mem-logs-level')].map(button => [button.getAttribute('role'), button.getAttribute('aria-checked'), button.tabIndex].join(' '))],
        filterClosed: !root.querySelector('.mem-logs-filters') && root.querySelector('.mem-logs-filter').getAttribute('aria-expanded') === 'false',
        heads: [...root.querySelectorAll('.mem-logs-head span')].map(head => head.textContent),
        emoji: (root.innerText.match(/\\p{Extended_Pictographic}/gu) ?? []).length,
        glyphs: (root.innerText.match(/[↻⬇🗑✕○●⚠]/gu) ?? []).length,
        rowsDrawn: root.querySelectorAll('.mem-log-row').length,
        setSize: root.querySelector('[role="listitem"]').getAttribute('aria-setsize'),
        elements: root.querySelectorAll('*').length,
        rowHeight: Math.round(root.querySelector('.mem-log-toggle').getBoundingClientRect().height),
        firstRowLevel: [...root.querySelectorAll('.mem-log-row')].map(row => row.querySelector('.mem-log-level')?.innerText).find(Boolean),
        lastShown: [...root.querySelectorAll('.mem-log-message')].some(message => message.textContent.includes('LINE-LAST')),
        // Full height: the list runs down to the page's own bottom padding (24px), not a drawer over a feed.
        fillsWindow: innerHeight - list.bottom <= 25 && list.height > 300,
        sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        drawer: !!document.querySelector('.console-drawer, .console-resize-handle'),
      };
    })()`);
    // 1,000 lines hold 998 entries: the error's two stack lines are not entries of their own.
    expect(counts).toEqual({ DEBUG: 1, INFO: 992, WARN: 3, ERROR: 2 });
    expect(summary).toEqual({
      heading: 'Memory logs',
      crumb: { words: 'Memory', href: '#/' },
      lead: '1,000 lines from this computer · Updated at …',
      firstRow: ['Find in logs', 'Severity'],
      sameLine: true,
      levels: severityWithCounts(counts),
      severity: ['radiogroup', 'radio true 0', 'radio false -1', 'radio false -1'],
      filterClosed: true,
      heads: ['Time', 'Level', 'Component', 'Message'],
      emoji: 0,
      glyphs: 0,
      rowsDrawn: expect.any(Number),
      setSize: '1000',
      elements: expect.any(Number),
      rowHeight: 48,
      firstRowLevel: 'Info',
      // The page opens on the newest lines.
      lastShown: true,
      fillsWindow: true,
      sideways: false,
      drawer: false,
    });
    // Recycled rows: a window of rows, not 1,000 (the review counted 5,522 elements for 1,000 lines).
    expect(summary.rowsDrawn).toBeLessThan(60);
    expect(summary.elements).toBeLessThan(700);

    // Scrolling to the top draws the first line.
    await page.evaluate(`document.querySelector('.mem-logs-list').scrollTop = 0`);
    await page.settle();
    expect(await page.evaluate(`${shownMessages}.some(message => message.includes('LINE-FIRST'))`)).toBe(true);

    // Find in logs filters the loaded lines and says so.
    await page.evaluate(`${searchBox}.focus()`);
    await page.send('Input.insertText', { text: 'needle' });
    await page.settle();
    expect(await page.evaluate(`({ note: document.querySelector('.mem-logs-search-note').textContent, rows: ${shownMessages} })`)).toEqual({
      note: '2 of the last 1,000 lines match. Older lines in the log file are not searched.',
      rows: ['queue depth 69 needle', 'LINE-LAST media convert failed needle'],
    });
    await page.send('Input.insertText', { text: ' nothing-has-this' });
    await page.settle();
    expect(await page.evaluate(listWords)).toBe('No loaded line has these words. Change the search or clear it.');
    await page.evaluate(`${searchBox}.select()`);
    await press(page, 'Backspace', 'Backspace', 8);
    await waitFor(page, `document.querySelector('.mem-logs [role="listitem"]')?.getAttribute('aria-setsize') === '1000'`, 'every line back after clearing the search');

    // The severity control shows one choice's lines; an error's stack lines stay with it. The counts do not move.
    // From the keyboard: the arrows move between the choices (wrapping at the ends) and Space chooses.
    const level = (choice: (typeof LOG_SEVERITIES)[number]) => `[...document.querySelectorAll('.mem-logs-level')].find(button => button.textContent.startsWith(${JSON.stringify(SEVERITY_WORDS[choice](english))}))`;
    const checked = `[...document.querySelectorAll('.mem-logs-level')].map(button => button.getAttribute('aria-checked'))`;
    await page.evaluate(`${level('all')}.focus()`);
    await press(page, 'ArrowLeft', 'ArrowLeft', 37);
    expect(await page.evaluate(`({ focus: document.activeElement === ${level('error')}, checked: ${checked} })`)).toEqual({ focus: true, checked: ['true', 'false', 'false'] });
    await press(page, 'ArrowRight', 'ArrowRight', 39);
    await press(page, 'ArrowRight', 'ArrowRight', 39);
    expect(await page.evaluate(`document.activeElement === ${level('warn')}`)).toBe(true);
    await press(page, ' ', 'Space', 32);
    expect(await page.evaluate(`({ rows: ${shownMessages}, checked: ${checked}, tabStop: [...document.querySelectorAll('.mem-logs-level')].map(button => button.tabIndex),
      levels: [...document.querySelectorAll('.mem-logs-level')].map(button => button.textContent.trim()) })`)).toEqual({
      rows: ['queue depth 69 needle', 'GET /api/observations took 7,412 ms', 'session slow'],
      checked: ['false', 'true', 'false'],
      tabStop: [-1, 0, -1],
      levels: severityWithCounts(counts),
    });
    await page.evaluate(`${level('error')}.click()`);
    await page.settle();
    expect(await page.evaluate(`({ size: document.querySelector('.mem-logs [role="listitem"]').getAttribute('aria-setsize'),
      raw: [...document.querySelectorAll('.mem-log-raw')].map(line => line.textContent.trim()) })`))
      .toEqual({ size: '4', raw: ['Error: database is locked', 'at step (db.ts:1:1)'] });
    await page.evaluate(`${level('all')}.click()`);
    await page.settle();

    // "Log actions" holds Refresh, Auto-refresh, Jump to newest and Clear logs…, in that order.
    await page.evaluate(`${actionsButton}.click()`);
    await page.settle();
    expect(await page.evaluate(`(() => {
      const items = [...document.querySelectorAll('.mem-logs-menu [role^="menuitem"]')];
      return { open: ${actionsButton}.getAttribute('aria-expanded'), name: ${actionsButton}.getAttribute('aria-label'),
        items: items.map(item => [item.getAttribute('role'), item.textContent.trim()]),
        focus: document.activeElement?.textContent.trim() };
    })()`)).toEqual({
      open: 'true', name: 'Log actions',
      items: [['menuitem', 'Refresh'], ['menuitemcheckbox', 'Auto-refresh'], ['menuitem', 'Jump to newest'], ['menuitem', 'Clear logs…']],
      focus: 'Refresh',
    });
    // Auto-refresh is a tick box in the menu: the menu stays open and the lead line says it is on.
    await page.evaluate(`${action('Auto-refresh')}.click()`);
    await withTimeout(worker.liveReady, PAGE_CHANGE_TIMEOUT_MS, 'Log auto-refresh did not open its live stream');
    await page.settle();
    expect(await page.evaluate(`({ checked: ${action('Auto-refresh')}.getAttribute('aria-checked'), open: ${actionsButton}.getAttribute('aria-expanded'),
      lead: document.querySelector('.mem-logs-pagehead .mem-leadtext').textContent.endsWith('Auto-refresh is on.') })`))
      .toEqual({ checked: 'true', open: 'true', lead: true });
    await page.evaluate(`${action('Auto-refresh')}.click()`);
    await press(page, 'Escape', 'Escape', 27);
    expect(await page.evaluate(`({ open: ${actionsButton}.getAttribute('aria-expanded'), back: document.activeElement === ${actionsButton},
      auto: ${action('Auto-refresh')}.getAttribute('aria-checked') })`)).toEqual({ open: 'false', back: true, auto: 'false' });

    // The reader scrolled to the top earlier, so the list stays there; "Jump to newest" goes to the end.
    expect(await page.evaluate(`${shownMessages}.some(message => message.includes('LINE-LAST'))`)).toBe(false);
    await page.evaluate(`${actionsButton}.click()`);
    await page.evaluate(`${action('Jump to newest')}.click()`);
    await page.settle();
    expect(await page.evaluate(`${shownMessages}.some(message => message.includes('LINE-LAST'))`)).toBe(true);
    // A row opens in place on click, with its whole line and Copy line.
    await page.evaluate(`[...document.querySelectorAll('.mem-log-toggle')].find(row => row.textContent.includes('LINE-LAST')).click()`);
    await page.settle();
    expect(await page.evaluate(`(() => {
      const row = document.querySelector('.mem-log-row--open');
      return { expanded: row.querySelector('.mem-log-toggle').getAttribute('aria-expanded'),
        full: row.querySelector('.mem-log-full').textContent.includes('LINE-LAST media convert failed needle'),
        copy: row.querySelector('.copy-button')?.textContent };
    })()`)).toEqual({ expanded: 'true', full: true, copy: 'Copy line' });

    // The selection fallback borrows focus only for the duration of the copy.
    expect(await page.evaluate(`(() => {
      const button = document.querySelector('.mem-log-row--open .copy-button');
      const before = document.querySelectorAll('textarea').length;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      let copied = false;
      document.execCommand = command => {
        copied = command === 'copy' && document.activeElement.value.includes('LINE-LAST');
        return true;
      };
      try {
        button.focus();
        button.click();
        return [copied, document.activeElement === button, document.querySelectorAll('textarea').length === before];
      } finally {
        delete navigator.clipboard;
        delete document.execCommand;
      }
    })()`)).toEqual([true, true, true]);
    await page.settle();
    expect(await page.evaluate(`document.querySelector('.mem-log-row--open .copy-button').textContent`)).toBe('Copied');

    // "Filter" opens the component and alignment filters under the first row; narrowing them shows on the button.
    await page.evaluate(`document.querySelector('.mem-logs-filter').click()`);
    await page.settle();
    expect(await page.evaluate(`(() => {
      const filter = document.querySelector('.mem-logs-filter');
      const panel = document.getElementById(filter.getAttribute('aria-controls'));
      const row = document.querySelector('.mem-logs-actions').getBoundingClientRect();
      return { expanded: filter.getAttribute('aria-expanded'), legend: panel.querySelector('legend').textContent,
        // Straight after its button in the page, so Tab goes from Filter into it; drawn under the whole first row.
        followsButton: filter.nextElementSibling === panel, underRow: panel.getBoundingClientRect().top >= row.bottom,
        components: [...panel.querySelectorAll('.mem-logs-choices label')].map(label => [label.textContent, label.querySelector('input').checked]),
        select: panel.querySelector('.mem-logs-select').textContent, alignment: panel.querySelector('.mem-logs-alignment').textContent };
    })()`)).toEqual({
      expanded: 'true', legend: 'Components', followsButton: true, underRow: true,
      components: LOG_COMPONENT_KEYS.map(component => [COMPONENT_WORDS[component](english), true]),
      select: 'Select none', alignment: 'Show only session alignment logs',
    });
    await page.evaluate(`document.querySelector('.mem-logs-filter').focus()`);
    await press(page, 'Tab', 'Tab', 9);
    expect(await page.evaluate(`document.activeElement === document.querySelector('.mem-logs-choices input')`)).toBe(true);
    await page.evaluate(`[...document.querySelectorAll('.mem-logs-choices label')].find(label => label.textContent === ${JSON.stringify(COMPONENT_WORDS.WORKER(english))}).querySelector('input').click()`);
    await page.settle();
    expect(await page.evaluate(`({ filter: document.querySelector('.mem-logs-filter').textContent.trim(), size: document.querySelector('.mem-logs [role="listitem"]').getAttribute('aria-setsize'),
      select: document.querySelector('.mem-logs-select').textContent })`))
      // 1,000 lines less the worker's 985: its 982 info fillers, its error and that error's two stack lines.
      .toEqual({ filter: 'Filter 1', size: String(1000 - 982 - 3), select: 'Select all' });

    // The words are in the loaded log. Turning Worker back on reveals the matches without editing the search.
    await page.evaluate(`${searchBox}.focus()`);
    await page.send('Input.insertText', { text: 'database locked' });
    await page.settle();
    expect(await page.evaluate(listWords)).toBe('No logs match these filters. Choose All levels or change the filters under Filter.');
    expect(await page.evaluate(`document.querySelector('.mem-logs-search-note').textContent`)).toStartWith('2 of the last 1,000 lines match.');
    await page.evaluate(`document.querySelector('.mem-logs-select').click()`);
    await page.settle();
    expect(await page.evaluate(shownMessages)).toEqual(['reviews: database is locked']);
    expect(worker.clears()).toBe(0);
  } finally {
    opened?.page.close();
    await opened?.chrome.close();
    opened?.worker.server.stop(true);
  }
}, LOGS_PAGE_TEST_TIMEOUT_MS);

(chromeExecutablePath ? it : it.skip)('keeps the focused row drawn while the list scrolls, so keyboard focus never falls to the page', async () => {
  let opened: Awaited<ReturnType<typeof openPage>> | undefined;
  try {
    const { text } = sampleLines();
    opened = await openPage(1440, 900, false, { logs: text, path: FILE_PATH, exists: true, totalLines: 1000, returnedLines: 1000 });
    const { page } = opened;
    await waitFor(page, `[...document.querySelectorAll('.mem-log-toggle')].some(row => row.textContent.includes('LINE-TAIL-995'))`, 'the newest rows');
    await page.evaluate(`[...document.querySelectorAll('.mem-log-toggle')].find(row => row.textContent.includes('LINE-TAIL-995')).focus()`);
    // Scrolled to the far start (the wheel or PageUp does the same): row 996 is 900 rows away from what is drawn.
    await page.evaluate(`document.querySelector('.mem-logs-list').scrollTop = 0`);
    await page.settle();
    await page.settle();
    const focused = `(() => { const active = document.activeElement; return { row: active?.classList.contains('mem-log-toggle') ?? false,
      words: active?.textContent.includes('LINE-TAIL-995') ?? false, inList: !!active?.closest('.mem-logs-list'),
      firstDrawn: ${shownMessages}.some(message => message.includes('LINE-FIRST')) }; })()`;
    expect(await page.evaluate(focused)).toEqual({ row: true, words: true, inList: true, firstDrawn: true });
    // Shift+Tab goes to the line before it, which is drawn beside it, not to the far start of the list or the page.
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    await page.settle();
    expect(await page.evaluate(`(document.activeElement?.closest('.mem-log-row')?.textContent ?? document.activeElement?.tagName ?? '').slice(0, 80)`)).toContain('LINE-TAIL-994');
  } finally {
    opened?.page.close();
    await opened?.chrome.close();
    opened?.worker.server.stop(true);
  }
}, LOGS_PAGE_TEST_TIMEOUT_MS);

(chromeExecutablePath ? it : it.skip)('asks in the page what Clear logs… erases, and clears only on its red button', async () => {
  let opened: Awaited<ReturnType<typeof openPage>> | undefined;
  try {
    const { text } = sampleLines();
    opened = await openPage(1440, 900, false, { logs: text, path: FILE_PATH, exists: true, totalLines: 72095, returnedLines: 1000 });
    const { worker, page } = opened;
    await waitFor(page, `!!document.querySelector('.mem-log-row')`, 'rows');

    // From "Log actions": the question names the file and says the whole file goes, not only the lines on screen;
    // the menu closes and Cancel has focus.
    await page.evaluate(`${actionsButton}.click()`);
    await page.evaluate(`${action('Clear logs…')}.click()`);
    await waitFor(page, `!!document.querySelector('.mem-logs-question .inline-confirm')`, 'the clear question');
    expect(await page.evaluate(`({
      question: document.querySelector('.mem-logs-question .inline-confirm-question').textContent,
      focus: document.activeElement.textContent,
      menu: ${actionsButton}.getAttribute('aria-expanded'),
    })`)).toEqual({
      question: 'Clear the whole log file claude-mem-2026-11-16.log? About 72,095 lines are erased, not only the 1,000 shown here. This cannot be undone.',
      focus: 'Cancel',
      menu: 'false',
    });

    // "Clear logs…" chosen again while its question is open: the question stays and its Cancel takes focus.
    await page.evaluate(`${actionsButton}.click()`);
    await page.evaluate(`${action('Clear logs…')}.click()`);
    await page.settle();
    expect(await page.evaluate(`({ questions: document.querySelectorAll('.mem-logs-question').length,
      focus: document.activeElement === document.querySelector('.mem-logs-question .inline-confirm-cancel'),
      menu: ${actionsButton}.getAttribute('aria-expanded') })`)).toEqual({ questions: 1, focus: true, menu: 'false' });

    // Escape leaves it: nothing is sent and focus returns to Log actions.
    await press(page, 'Escape', 'Escape', 27);
    expect(await page.evaluate(`({ open: !!document.querySelector('.mem-logs-question'), back: document.activeElement === ${actionsButton} })`))
      .toEqual({ open: false, back: true });
    expect(worker.clears()).toBe(0);

    // Its red button sends one clear; the list then says there are no logs.
    await page.evaluate(`${actionsButton}.click()`);
    await page.evaluate(`${action('Clear logs…')}.click()`);
    await waitFor(page, `!!document.querySelector('.mem-logs-question .inline-confirm-danger')`, 'the clear question again');
    await page.evaluate(`document.querySelector('.mem-logs-question .inline-confirm-danger').click()`);
    await waitFor(page, `${listWords} === 'No logs available yet.'`, 'the empty list after clearing');
    expect(worker.clears()).toBe(1);
    expect(await page.evaluate(`document.activeElement === ${actionsButton}`)).toBe(true);
  } finally {
    opened?.page.close();
    await opened?.chrome.close();
    opened?.worker.server.stop(true);
  }
}, LOGS_PAGE_TEST_TIMEOUT_MS);

(chromeExecutablePath ? it : it.skip)('says the logs could not be read and the gate\'s reason when the read is refused, with no counts, no empty list and no Clear (the Fly host)', async () => {
  let opened: Awaited<ReturnType<typeof openPage>> | undefined;
  try {
    opened = await openPage(1440, 900, false, {}, true);
    const { page } = opened;
    await waitFor(page, `${listWords} === 'The logs could not be read.'`, 'the refused read');
    expect(await page.evaluate(`({
      alert: document.querySelector('.mem-logs-error[role="alert"]')?.textContent,
      lead: !!document.querySelector('.mem-logs-pagehead .mem-leadtext'),
      levels: [...document.querySelectorAll('.mem-logs-level')].map(button => button.textContent.trim()),
      rows: document.querySelectorAll('.mem-log-row').length,
      heads: !!document.querySelector('.mem-logs-head'),
      empty: document.body.textContent.includes('No logs available yet.'),
      clear: ${action('Clear logs…')}.getAttribute('aria-disabled'),
    })`)).toEqual({
      // The gate's own words from its body: over HTTP/2 (Fly) a refusal has no status text to show.
      alert: 'Failed to fetch logs: This works only on your own computer.',
      lead: false,
      levels: SEVERITY_ENGLISH,
      rows: 0,
      heads: false,
      empty: false,
      clear: 'true',
    });
    // Clear logs… does nothing for a file that could not be read: no question opens.
    await page.evaluate(`${actionsButton}.click()`);
    await page.evaluate(`${action('Clear logs…')}.click()`);
    await page.settle();
    expect(await page.evaluate(`!!document.querySelector('.mem-logs-question')`)).toBe(false);
  } finally {
    opened?.page.close();
    await opened?.chrome.close();
    opened?.worker.server.stop(true);
  }
}, LOGS_PAGE_TEST_TIMEOUT_MS);

(chromeExecutablePath ? it : it.skip)('keeps every line and control inside the page at 390px, with 44px touch targets and no sideways scroll', async () => {
  let opened: Awaited<ReturnType<typeof openPage>> | undefined;
  try {
    const { text } = sampleLines();
    opened = await openPage(390, 844, false, { logs: text, path: FILE_PATH, exists: true, totalLines: 1000, returnedLines: 1000 });
    const { page } = opened;
    await waitFor(page, `!!document.querySelector('.mem-log-row')`, 'rows');
    await page.settle();
    // A phone's row is time, level and component over its message (64px), not the 48px assumed until the first row
    // is drawn, and the page still opens on the newest line.
    expect(await page.evaluate(`(() => {
      const list = document.querySelector('.mem-logs-list'); const box = list.getBoundingClientRect();
      const toggle = list.querySelector('.mem-log-toggle');
      const last = [...list.querySelectorAll('.mem-log-row')].find(row => row.textContent.includes('LINE-LAST'))?.getBoundingClientRect();
      const time = toggle.querySelector('.mem-log-time').getBoundingClientRect(), message = toggle.querySelector('.mem-log-text').getBoundingClientRect();
      return { rowHeight: Math.round(toggle.getBoundingClientRect().height), messageBelow: message.top >= time.bottom - 0.5,
        heads: getComputedStyle(document.querySelector('.mem-logs-head')).display,
        lastInView: !!last && last.top >= box.top - 0.5 && last.bottom <= box.bottom + 0.5,
        atEnd: list.scrollHeight - list.scrollTop - list.clientHeight < 2 };
    })()`)).toEqual({ rowHeight: 64, messageBelow: true, heads: 'none', lastInView: true, atEnd: true });
    // The first row on a phone: the find box, then the severity control under it, each the page's width; then Filter
    // and Log actions sharing the next line in two equal halves.
    expect(await page.evaluate(`(() => {
      const toolbar = document.querySelector('.mem-logs-toolbar');
      const search = toolbar.children[0].getBoundingClientRect(), levels = toolbar.children[1].getBoundingClientRect();
      const filter = toolbar.querySelector('.mem-logs-filter').getBoundingClientRect(), actions = toolbar.querySelector('.mem-logs-actions').getBoundingClientRect();
      return { order: [!!toolbar.children[0].querySelector('input[type="search"]'), toolbar.children[1].classList.contains('mem-logs-levels')],
        stacked: levels.top >= search.bottom, sameWidth: Math.abs(search.width - levels.width) < 1,
        toolsLine: Math.abs(filter.top - actions.top) < 1 && filter.top >= levels.bottom && Math.abs(filter.width - actions.width) < 2
          && Math.abs(actions.right - levels.right) < 1 && Math.abs(filter.left - levels.left) < 1 };
    })()`)).toEqual({ order: [true, true], stacked: true, sameWidth: true, toolsLine: true });
    // Find the 5,000-character line, open it and the filters: it wraps inside the page.
    await page.evaluate(`${searchBox}.focus()`);
    await page.send('Input.insertText', { text: 'LONG-LINE' });
    await page.settle();
    await page.evaluate(`document.querySelector('.mem-log-toggle').click()`);
    await page.evaluate(`document.querySelector('.mem-logs-filter').click()`);
    await page.settle();
    const layout = await page.evaluate(`(() => {
      const root = document.querySelector('.mem-logs');
      const right = document.documentElement.clientWidth;
      const visible = element => element.getClientRects().length > 0;
      // A cell clips its own words (an ellipsis), so the words inside a cell are not checked, the cell is.
      const pastEdge = [...root.querySelectorAll('*')].filter(visible).filter(element => !element.parentElement.closest('.mem-log-cell'))
        .filter(element => element.getBoundingClientRect().right > right + 0.5).map(element => element.className);
      const controls = [...root.querySelectorAll('.mem-search, .mem-logs-level, .mem-logs-filter, .mem-logs-actions, .mem-log-toggle, .mem-checkline, .mem-logs-select, .copy-button')]
        .filter(visible).map(element => Math.round(element.getBoundingClientRect().height));
      const list = root.querySelector('.mem-logs-list');
      const scroller = root.closest('.mem-scroll');
      return {
        pastEdge,
        listSideways: list.scrollWidth > list.clientWidth + 1,
        scrollSideways: scroller.scrollWidth > scroller.clientWidth + 1,
        page: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        smallest: Math.min(...controls),
        fullWraps: root.querySelector('.mem-log-full').scrollWidth <= root.querySelector('.mem-log-full').clientWidth + 1,
      };
    })()`);
    expect(layout).toEqual({ pastEdge: [], listSideways: false, scrollSideways: false, page: false, smallest: 44, fullWraps: true });
    // The breadcrumb, every Log actions item and the clear question's two buttons are 44px tall too.
    const heights = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter(element => element.getClientRects().length > 0).map(element => Math.round(element.getBoundingClientRect().height))`;
    expect(await page.evaluate(`${heights('.mem-logs .mem-crumbs a')}`)).toEqual([44]);
    await page.evaluate(`${actionsButton}.click()`);
    await page.settle();
    const menuHeights = await page.evaluate(heights('.mem-logs-menu [role^="menuitem"]')) as number[];
    expect({ items: menuHeights.length, smallest: Math.min(...menuHeights) }).toEqual({ items: 4, smallest: 44 });
    await page.evaluate(`${action('Clear logs…')}.click()`);
    await waitFor(page, `!!document.querySelector('.mem-logs-question .inline-confirm')`, 'the clear question');
    const questionHeights = await page.evaluate(heights('.mem-logs-question button')) as number[];
    expect({ buttons: questionHeights.length, smallest: Math.min(...questionHeights) }).toEqual({ buttons: 2, smallest: 44 });
  } finally {
    opened?.page.close();
    await opened?.chrome.close();
    opened?.worker.server.stop(true);
  }
}, LOGS_PAGE_TEST_TIMEOUT_MS);
