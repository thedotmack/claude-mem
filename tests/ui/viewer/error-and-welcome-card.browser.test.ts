import { expect, it } from 'bun:test';
import { settingsMetadataResponse } from './settings-fixture';
import {
  chromeExecutablePath, compileBrowserFixture, connectToPage, failOnCiWithoutChrome, htmlResponse, launchChrome,
  readViewerTemplateHtml, scriptResponse, UNTHROTTLED_TIMER_FLAGS, withTimeout, type DevToolsPage, type OwnedChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome for the error card and welcome card checks.');

// G17: plain words first; the raw cause only under the folded "Error details", in
// monospace, with Copy. Rule 6: controls 44px tall on touch; the welcome panel's
// links at least 24px on a laptop (Codex D17: a panel above the timeline, not a dialog).
const RAW = 'Minified React error #185; visit https://react.dev/errors/185 for the full message';

const bundle = () => compileBrowserFixture(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { ErrorBoundary } from './src/ui/viewer/components/ErrorBoundary';
  import { WelcomeCard } from './src/ui/viewer/components/WelcomeCard';
  function Thrower() { throw new Error(${JSON.stringify(RAW)}); }
  const original = console.error.bind(console);
  console.error = (...args) => { if (!String(args[0]).includes('ErrorBoundary')) original(...args); };
  const which = new URLSearchParams(location.search).get('show');
  createRoot(document.getElementById('root')).render(which === 'welcome'
    ? <WelcomeCard onDismiss={() => {}} />
    : <ErrorBoundary withHeader><Thrower /></ErrorBoundary>);
  fetch('/ready');
`);

async function open(width: number, height: number, show: 'error' | 'welcome') {
  const script = bundle();
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/') return htmlResponse(readViewerTemplateHtml());
    if (url.pathname === '/viewer-bundle.js') return scriptResponse(script);
    if (url.pathname === '/ready') { markReady(); return new Response('ready'); }
    return Response.json({});
  } });
  const pageUrl = `${server.url.href}?show=${show}`;
  const chrome = launchChrome(pageUrl, { remoteDebugging: true, profilePrefix: 'claude-mem-error-card-', extraFlags: [...UNTHROTTLED_TIMER_FLAGS, `--window-size=${width},${height}`] });
  await withTimeout(ready, 30_000, 'Error card browser did not become ready');
  const page = await connectToPage(chrome, pageUrl);
  await page.settle();
  // Measure at rest, not mid-animation.
  await page.evaluate('Promise.all(document.getAnimations().map(animation => animation.finished)).then(() => true)');
  return { server, chrome, page };
}

const heights = (selectors: string) => `Object.fromEntries([...document.querySelectorAll(${JSON.stringify(selectors)})]
  .filter(element => element.getClientRects().length).map(element => [element.textContent.trim() || element.className, Math.round(element.getBoundingClientRect().height)]))`;

for (const [width, height, touch] of [[1440, 900, false], [390, 844, true]] as const) {
  (chromeExecutablePath ? it : it.skip)(`the error card keeps the raw cause folded, with sized controls, at ${width}px`, async () => {
    let opened: Awaited<ReturnType<typeof open>> | undefined;
    try {
      opened = await open(width, height, 'error');
      const { page } = opened;
      const card = await page.evaluate(`(() => {
        const card = document.querySelector('.viewer-error-card');
        const outside = card.cloneNode(true);
        outside.querySelectorAll('details').forEach(details => details.remove());
        const pre = card.querySelector('details pre');
        return { shown: !!card, rawOutsideFold: outside.textContent.includes('React error'), folded: !card.querySelector('details').open,
          rawInFold: pre.textContent.includes(${JSON.stringify(RAW)}), mono: getComputedStyle(pre).fontFamily, copy: !!card.querySelector('.viewer-error-copy') };
      })()`);
      expect(card).toEqual({ shown: true, rawOutsideFold: false, folded: true, rawInFold: true, mono: expect.stringContaining('monospace'), copy: true });
      const sizes = await page.evaluate(heights('.viewer-error-actions .mem-btn.mem-btn--primary, .viewer-error-actions a.mem-btn, .viewer-error-details summary, .viewer-error-copy'));
      expect(Object.keys(sizes).length).toBe(4);
      for (const size of Object.values(sizes) as number[]) expect(size).toBeGreaterThanOrEqual(touch ? 44 : 36);
    } finally { opened?.page.close(); await opened?.chrome.close(); opened?.server.stop(true); }
  }, 60_000);

  (chromeExecutablePath ? it : it.skip)(`the welcome panel's links and its dismiss are big enough to hit at ${width}px`, async () => {
    let opened: Awaited<ReturnType<typeof open>> | undefined;
    try {
      opened = await open(width, height, 'welcome');
      const sizes = await opened.page.evaluate(heights('.mem-welcome-actions a'));
      expect(Object.keys(sizes)).toEqual(['Memory settings', 'Read the docs']);
      for (const size of Object.values(sizes) as number[]) expect(size).toBeGreaterThanOrEqual(touch ? 44 : 24);
      // A panel in the page, never a dialog over it; its X is a 44px target named for what it does.
      const dismiss = await opened.page.evaluate(`(() => { const button = document.querySelector('.mem-welcome button');
        return { name: button.getAttribute('aria-label'), height: button.getBoundingClientRect().height,
          dialog: !!document.querySelector('[role="dialog"], [aria-modal]'), href: document.querySelector('.mem-welcome-actions a').getAttribute('href') }; })()`);
      expect(dismiss).toEqual({ name: 'Dismiss welcome', height: 44, dialog: false, href: '#/settings' });
    } finally { opened?.page.close(); await opened?.chrome.close(); opened?.server.stop(true); }
  }, 60_000);
}

/** Memory itself (App) at /viewer: a settings read that keeps Observations at 40, and a timeline with nothing in it. */
const appBundle = () => compileBrowserFixture(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { App } from './src/ui/viewer/App';
  import { setStoredWelcomeDismissed } from './src/ui/viewer/components/WelcomeCard';
  import { starCountStorageKey } from './src/ui/viewer/hooks/useGitHubStars';
  setStoredWelcomeDismissed(true);
  // A star count read this minute is kept, so opening the "…" menu never asks GitHub.
  localStorage.setItem(starCountStorageKey('thedotmack', 'claude-mem'), JSON.stringify({ count: 1, readAt: Date.now() }));
  createRoot(document.getElementById('root')).render(<App />);
  fetch('/ready');
`);

(chromeExecutablePath ? it : it.skip)('"Show welcome card" from settings with unsaved changes asks first, changes nothing on Cancel, and takes focus each time it is chosen', async () => {
  const script = appBundle();
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 0, fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/viewer') return htmlResponse(readViewerTemplateHtml());
    if (url.pathname === '/viewer-bundle.js') return scriptResponse(script);
    if (url.pathname === '/ready') { markReady(); return new Response('ready'); }
    if (url.pathname === '/stream') return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"type":"initial_load","projects":[]}\n\n'));
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
    if (url.pathname === '/api/settings' && request.method === 'GET') return Response.json({ CLAUDE_MEM_PROVIDER: 'codex', CLAUDE_MEM_CONTEXT_OBSERVATIONS: '40' });
    if (url.pathname === '/api/settings/metadata') return settingsMetadataResponse();
    if (url.pathname === '/api/settings') return new Response('Saving is not part of this check', { status: 405 });
    if (url.pathname === '/api/observer/usage') return new Response(null, { status: 404 });
    if (url.pathname === '/api/sessions') return Response.json({ sessions: [], hasMore: false });
    return Response.json({ items: [], hasMore: false, projects: [] });
  } });
  const pageUrl = `${server.url.href}viewer#/settings/next-session`;
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = launchChrome(pageUrl, { remoteDebugging: true, profilePrefix: 'claude-mem-welcome-leave-', extraFlags: [...UNTHROTTLED_TIMER_FLAGS, '--window-size=1440,900'] });
    await withTimeout(ready, 30_000, 'Memory did not become ready');
    page = await connectToPage(chrome, pageUrl);
    const { evaluate, settle } = page;
    const until = async (expression: string, what: string) => {
      // The settings read and each page change answer within a few frames; 10 s is the settings tests' own wait.
      const deadline = Date.now() + 10_000;
      while (!await evaluate(expression)) {
        if (Date.now() > deadline) throw new Error(`${what} did not happen`);
        await Bun.sleep(10);
      }
    };
    const chooseShowWelcome = async () => {
      await evaluate(`document.querySelector('.mem-bar .header-more').click()`); await settle();
      await evaluate(`[...document.querySelectorAll('.header-menu [role="menuitem"]')].find(item => item.textContent === 'Show welcome card').click()`);
      await settle();
    };
    const state = () => evaluate(`({ hash: location.hash, entries: history.length, flag: localStorage.getItem('claude-mem-welcome-dismissed-v3'),
      question: document.querySelector('.inline-confirm-question')?.textContent ?? null, welcome: !!document.querySelector('.mem-welcome'),
      welcomeFocused: document.activeElement === document.querySelector('.mem-welcome') })`);
    const observations = `[...document.querySelectorAll('.form-field')].find(field => field.querySelector('.form-field-label')?.textContent === 'Observations').querySelector('input')`;
    await until(`!!document.querySelector('fieldset.settings-fields:not(:disabled)') && ${observations}.value === '40'`, 'Settings load');
    await evaluate(`(() => { const input = ${observations};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '41');
      input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await settle();
    const opened = await state();

    await chooseShowWelcome();
    await until(`!!document.querySelector('.inline-confirm')`, 'The leave question');
    const asked = await state();
    await evaluate(`[...document.querySelectorAll('.inline-confirm button')].find(button => button.textContent === 'Cancel').click()`);
    await settle();
    const cancelled = await state();

    await chooseShowWelcome();
    await until(`!!document.querySelector('.inline-confirm')`, 'The leave question again');
    await evaluate(`[...document.querySelectorAll('.inline-confirm button')].find(button => button.textContent === 'Discard changes').click()`);
    await until(`!!document.querySelector('.mem-welcome')`, 'The welcome on the timeline');
    await settle();
    const discarded = await state();

    // Chosen again with focus elsewhere on the timeline: the panel takes focus again.
    await evaluate(`document.querySelector('.mem-toolbar input').focus()`);
    await chooseShowWelcome();
    const again = await state();

    expect(opened).toEqual({ hash: '#/settings/next-session', entries: opened.entries, flag: 'true', question: null, welcome: false, welcomeFocused: false });
    expect(asked).toEqual({ ...opened, question: 'Leave without saving? Your 1 unsaved change will be lost.' });
    expect(cancelled).toEqual(opened);
    expect(discarded).toEqual({ hash: '#/', entries: opened.entries + 1, flag: null, question: null, welcome: true, welcomeFocused: true });
    expect(again).toEqual(discarded);
  } finally {
    page?.close(); await chrome?.close(); server.stop(true);
  }
}, 60_000); // Chrome's start (its 30 s readiness wait) plus three 10 s waits for the page.
