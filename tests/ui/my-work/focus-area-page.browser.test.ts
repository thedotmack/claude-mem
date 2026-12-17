import { afterAll, beforeAll, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import {
  FITS_THE_WINDOW, PAGE_WIDTHS, REPOSITORY_ROOT, UNTHROTTLED_TIMER_FLAGS, chromeExecutablePath, compileBrowserFixture, connectToPage,
  failOnCiWithoutChrome, htmlResponse, launchChrome, myWorkFontResponse, pageFitsTheWindow, pinnedClockFor, scriptResponse, SCROLLBAR_MODES, scrollbarStyleFor, withTimeout,
  type DevToolsPage, type OwnedChrome,
} from '../../helpers/chrome-devtools';
import { THEME_PRE_PAINT_SCRIPT } from '../../../src/ui/my-work/src/lib/theme-pre-paint';
import { SAMPLE_STATES, sampleSource, type SampleState } from '../../../src/ui/my-work/src/live/sample-source';
import { AREA_TABS, MORE_IN_AREA, areaShown } from '../../../src/ui/my-work/src/live/area-page';
import { CARD_GROUPS, underStatus } from '../../../src/ui/my-work/src/live/card-groups';
import { requestTitle } from '../../../src/ui/my-work/src/data';
import { myWorkPlace } from '../../../src/ui/app-places';
import { requestPart } from '../../helpers/request-parts';
import { RULES_TABS } from '../../../src/ui/my-work/src/live/rules-page';

failOnCiWithoutChrome('CI requires Chrome for the My Work focus area page regressions.');

/**
 * A focus area's page and its sub focus pages (design pass Phase 8; Codex D04, D05 and D14, Claude D07 to D10) on the
 * real App, its compiled stylesheet and its Geist font, with the sample data (its Viewer area's sub focuses are made by
 * the worker's own code, src/ui/my-work/scripts/sample-sub-focuses.ts):
 * - an area with two or more sub focuses of two or more open requests opens into a card per sub focus and "More in
 *   <area>", with All requests beside them (status tabs whose counts add up); every open request once across them; no
 *   percent, view switch, filter chips, ticker, main card or recap;
 * - a sub focus page: the three-level crumb, its name and count, its rows with their start dates, the find box and the
 *   status filter, and Back from a request to the same sub focus where it was scrolled; its "…" renames it (with Undo)
 *   and merges it, a row's "…" moves a request to another sub focus (each a sample save, said on the change bar);
 * - an area with fewer sub focuses lists its requests straight away; Other lists its own with the way to the suggested
 *   areas; a link to a sub focus with no card opens its area; an empty area is one box with one action;
 * - Not started: each ask with the day asked and Copy prompt, which copies the ask's newest quote; "About this area" and
 *   "Area options" on the foot: the menu, the change bar's saved and failed rows, the area dialogs, sharing;
 * - both fit a 390px phone; a live change moves nothing on an area's page (rule 8); no time on a row or a request's page
 *   carries an English word in French or Korean;
 * - handed over by earlier phases: Past focus's done date, a request page's words for what the mapper left unrecorded, By
 *   agent's long names, read errors' Try again focus, My Rules' copy with no clipboard, no sideways scroll on sample pages.
 * Each width-sensitive check runs with no scrollbar and with a classic 15px one (SCROLLBAR_MODES). A check of fixed
 * instants' words pins the page's clock (PINNED_NOW), so it reads the same on any run date.
 * Nothing here reaches a worker: every change is the sample's, kept in the page (plan rule: write only in sample mode).
 */
const sampleState = (name: SampleState) => {
  if (!SAMPLE_STATES.includes(name)) throw new Error(`No sample state ${name} in SAMPLE_STATES`);
  return `&sample-state=${name}`;
};

const KEYS = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' }, Escape: { code: 'Escape', keyCode: 27, text: undefined },
  ArrowDown: { code: 'ArrowDown', keyCode: 40, text: undefined },
} as const;

let server: ReturnType<typeof Bun.serve> | undefined;
let fixtureUrl = '';
let markReady: () => void = () => {};
let chrome: OwnedChrome | undefined;
let page: DevToolsPage | undefined;
const fixtureErrors: string[] = [];

beforeAll(async () => {
  if (!chromeExecutablePath) return;
  // The application's real stylesheet and candidates; hand-written fixture CSS could hide a regression.
  const app = resolve(REPOSITORY_ROOT, 'src/ui/my-work');
  const appRequire = createRequire(resolve(app, 'package.json'));
  const { compile } = appRequire('@tailwindcss/node');
  const { Scanner } = appRequire('@tailwindcss/oxide');
  const css = await compile(readFileSync(resolve(app, 'src/index.css'), 'utf8'), { base: app, onDependency() {} });
  const styles = css.build(new Scanner({ sources: [{ base: resolve(app, 'src'), pattern: '**/*.{ts,tsx}', negated: false }] }).scan());
  const bundle = compileBrowserFixture(`
    import React from './src/ui/my-work/node_modules/react';
    import { createRoot } from './src/ui/my-work/node_modules/react-dom/client';
    import App from './src/ui/my-work/src/App';
    import { useStore } from './src/ui/my-work/src/store';
    import { setLocale } from './src/ui/my-work/src/lib/i18n';
    window.React = React;
    const report = (message) => fetch('/fixture-error', { method: 'POST', body: String(message) });
    window.addEventListener('error', (event) => report(event.error?.stack ?? event.message));
    window.addEventListener('unhandledrejection', (event) => report(event.reason?.stack ?? event.reason));
    // The star count would come from GitHub; a test never calls out.
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => String(input).startsWith('https://api.github.com/')
      ? Promise.resolve(new Response(JSON.stringify({ stargazers_count: 1 }), { headers: { 'Content-Type': 'application/json' } }))
      : realFetch(input, init);
    window.store = useStore;
    window.setLocale = setLocale;
    // What the page warns about, as text (a failed read the screen has no room to explain says it here).
    window.warnings = [];
    const warn = console.warn.bind(console);
    console.warn = (...args) => { window.warnings.push(args.map((arg) => arg instanceof Error ? arg.message : String(arg)).join(' ')); warn(...args); };
    // Every focus save the page sends, by its action, from now on (the sample answers it in the page).
    window.countSaves = () => {
      const send = useStore.getState().saveFocusChange;
      window.saves = [];
      useStore.setState({ saveFocusChange: (change) => { window.saves.push(change.action); return send(change); } });
    };
    // The sample's timed demo (its working request finishes 7s in) is held still: each test makes the changes it reads.
    useStore.setState({ playSampleDemo: () => () => {} });
    // The clipboard the page writes to: copies are kept here; \`clipboardRefuses\` refuses the next ones as a browser
    // does, and \`noClipboard\` takes navigator.clipboard away, as a page that is not a secure context has it.
    window.copies = [];
    window.clipboardRefuses = null;
    window.noClipboard = false;
    const clipboard = { writeText: async (text) => { if (window.clipboardRefuses) throw new Error(window.clipboardRefuses); window.copies.push(text); } };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () => (window.noClipboard ? undefined : clipboard) });
    createRoot(document.getElementById('root')).render(<App />);
    (function waitForPage() {
      const main = document.querySelector('[data-slot="work-shell"] main');
      if (main && main.innerText.trim()) document.fonts.ready.then(() => fetch('/fixture-ready'));
      else requestAnimationFrame(waitForPage);
    })();
    const visible = (element) => { const box = element.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden'; };
    window.visible = visible;
    window.nameOf = (element) => (element.getAttribute('aria-label') || element.textContent || '').replace(/\\s+/g, ' ').trim();
    // Marks the first visible element \`selector\` finds whose name matches \`pattern\`, for a real press on it.
    window.markNamed = (selector, pattern) => {
      for (const old of document.querySelectorAll('[data-test-target]')) old.removeAttribute('data-test-target');
      const element = [...document.querySelectorAll(selector)].find((each) => visible(each) && new RegExp(pattern).test(window.nameOf(each)));
      if (!element) return false;
      element.setAttribute('data-test-target', '');
      return true;
    };
    // The solid orange buttons on the first screen (G1: one per decision unit), as the home page's test counts them.
    window.orangeOnFirstScreen = () => [...document.querySelectorAll('[data-slot="button"][data-variant="default"]')].filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < innerHeight && rect.width > 0 && rect.height > 0;
    }).map((button) => window.nameOf(button));
    // Every solid orange button on the page, below the first screen too.
    window.orangeOnPage = () => [...document.querySelectorAll('[data-slot="work-shell"] [data-slot="button"][data-variant="default"]')].filter(visible)
      .map((button) => ({ name: window.nameOf(button), top: Math.round(button.getBoundingClientRect().top), inMainCard: !!button.closest('section[data-main-card]') }));
    // A model from the live feed, as the store receives one (the change ticker and "just updated" read its changes).
    window.receive = (change) => { const state = useStore.getState(); state.receiveWorkModel(change(state.work.load.model)); };
    window.model = () => useStore.getState().work.load.model;
    // Reads \`measure\` once a frame for \`ms\` and answers every reading.
    window.sampleFrames = (ms, measure) => new Promise((resolve) => {
      const readings = [];
      const until = performance.now() + ms;
      (function frame() { readings.push(measure()); if (performance.now() < until) requestAnimationFrame(frame); else resolve(readings); })();
    });
    // What moves on the page (rule 8 counts things, not animations): every running Web Animation, CSS animation and
    // transition in the main column, and every element whose inline transform changed since the frame before, grouped
    // by what it moves: the ticker, a badge's riffle, or the request it moves (the one whose card, row or line is
    // around the element, or the one inside it, as a board cell holds its card), else that one element. So each moving
    // element is counted apart unless it moves a part of the same thing: it named every element outside a card or row
    // by its tag, and HEAD's glide of four board cells read as one thing, "DIV" (Phase 6 re-verify V2). A thing is
    // counted once a frame however many of its own parts move. A steady indicator that turns as long as it shows (a
    // working request's spinner, an endless animation) is there before a change and after it, so it is not what a
    // change moves; nor is an instant change, which reduced motion makes of every transition (index.css sets 0.01ms)
    // and no one sees move. Answers the things of each frame; \`detail\` adds the property and element to each.
    window.movingThingsOver = (ms, detail = false) => {
      const scope = document.querySelector('[data-slot="work-shell"] main');
      // An element named apart has its own number: one in no request's block, or in a block of several requests.
      const elementNumbers = new WeakMap();
      let elementsNumbered = 0;
      const numberedName = (element) => { if (!elementNumbers.has(element)) elementNumbers.set(element, ++elementsNumbered); return element.tagName + '#' + elementNumbers.get(element); };
      // A request's own block: its card, the area page's main card, its List or board row, its one-line row.
      const ownBlock = (element) => element.closest('[data-slot="card"], [data-main-card], [data-list-row], [data-request-row]') ?? element;
      const requestIdsIn = (element) => new Set([...(element.matches('[data-request-opener]') ? [element] : []), ...element.querySelectorAll('[data-request-opener]')].map((opener) => opener.dataset.requestOpener));
      const thing = (element, how) => {
        if (element.closest('[data-ticker]')) return 'ticker';
        const own = ownBlock(element);
        const requests = requestIdsIn(own);
        const name = requests.size === 1 ? [...requests][0] : numberedName(own);
        return (element.closest('[data-state-badge]') ? 'riffle: ' : 'moving: ') + name + (detail ? ' (' + how + ' ' + element.tagName + '.' + String(element.className).slice(0, 50) + ')' : '');
      };
      const lastTransform = new WeakMap();
      return window.sampleFrames(ms, () => {
        const things = new Set();
        for (const animation of document.getAnimations()) {
          const target = animation.effect?.target;
          const timing = animation.effect?.getComputedTiming();
          const steady = timing?.iterations === Infinity;
          const instant = (timing?.activeDuration ?? 0) <= 1;
          if (animation.playState === 'running' && !steady && !instant && target && scope.contains(target)) things.add(thing(target, 'animation ' + (animation.transitionProperty ?? animation.animationName ?? '')));
        }
        for (const element of scope.querySelectorAll('[style*="transform"]')) {
          const transform = element.style.transform;
          if (lastTransform.has(element) && lastTransform.get(element) !== transform) things.add(thing(element, 'transform'));
          lastTransform.set(element, transform);
        }
        return [...things];
      });
    };
    // Sets a text field as typing does, so React reads the new value.
    window.typeInto = (field, value) => {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set;
      setter.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const round = (value) => Math.round(value * 100) / 100;
    window.round = round;
    window.boxOf = (element) => { const box = element.getBoundingClientRect(); return { left: round(box.left), top: round(box.top), right: round(box.right), bottom: round(box.bottom), width: round(box.width), height: round(box.height) }; };
    // Whether a text cut with an ellipsis shows the whole ellipsis. Chrome keeps a cut line's first letter (CSS Overflow 3
    // clips the first character rather than replace it) and draws the ellipsis after it, so the text's box must hold that
    // letter and the ellipsis; at the List's 2rem floor it did not, and the ellipsis showed one dot, "V." (Phase 6 fix 2).
    // Both in the element's own font: its first letter as drawn, and an ellipsis in a hidden copy of the element.
    window.ellipsisRoom = (element) => {
      const text = element.firstChild;
      if (!text || text.nodeType !== Node.TEXT_NODE) throw new Error('ellipsisRoom needs an element whose first child is its text');
      const letter = document.createRange();
      letter.setStart(text, 0);
      letter.setEnd(text, [...text.data][0].length);
      const probe = element.cloneNode(false);
      probe.textContent = '…';
      probe.style.cssText = 'position: absolute; visibility: hidden; width: auto; max-width: none; overflow: visible';
      element.parentElement.append(probe);
      const ellipsis = probe.getBoundingClientRect().width;
      probe.remove();
      const box = element.getBoundingClientRect().width;
      const letterWidth = letter.getBoundingClientRect().width;
      // 0.5px for subpixel rounding: a clipped ellipsis loses at least a dot, wider than that.
      return { box: round(box), letter: round(letterWidth), ellipsis: round(ellipsis), whole: box + 0.5 >= letterWidth + ellipsis };
    };
  `, ['--loader:.webp=empty', '--loader:.css=empty', '--loader:.png=empty', '--loader:.svg=empty', '--loader:.ttf=empty']);
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/') return htmlResponse(`<!doctype html>${pinnedClockFor(request.url)}<meta name="viewport" content="width=device-width,initial-scale=1"><script>${THEME_PRE_PAINT_SCRIPT}</script>${scrollbarStyleFor(request.url)}<link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/fixture.js"></script>`);
    if (path === '/fixture.js') return scriptResponse(bundle);
    if (path === '/app.css') return new Response(styles, { headers: { 'Content-Type': 'text/css' } });
    const font = myWorkFontResponse(path);
    if (font) return font;
    if (path === '/fixture-ready') { markReady(); return new Response('ready'); }
    if (path === '/fixture-error') { fixtureErrors.push(await request.text()); return new Response('noted'); }
    return new Response('not found', { status: 404 });
  } });
  fixtureUrl = `${server.url.href}?source=sample`;
});

afterAll(async () => {
  await closePage();
  server?.stop(true);
});

/**
 * Each test gets its own Chrome on the one compiled fixture, opened at `query` and sized before it reads anything.
 * `reducedMotion`: Chrome starts with the reduced-motion preference, so the page mounts under it, as a person's does.
 */
async function openPage(query: string, viewport: { width: number; height: number; touch?: boolean } = { width: 1440, height: 900 }, { reducedMotion = false } = {}) {
  fixtureErrors.length = 0;
  const ready = new Promise<void>((resolveReady) => { markReady = resolveReady; });
  const url = `${fixtureUrl}${query}`;
  // A fixed zone, so a date reads the same on every machine (CI runs in UTC), set on a blank page before the fixture
  // draws: set after its first draw, the dates drawn first kept the machine's zone and a later redraw wrote Los
  // Angeles's (PR #6210 CI, 2026-11-17: Past focus's done date read "4:05:00 PM UTC", then "PDT" after a rename).
  chrome = launchChrome('about:blank', { profilePrefix: 'claude-mem-focus-page-', remoteDebugging: true, extraFlags: [...UNTHROTTLED_TIMER_FLAGS, ...(reducedMotion ? ['--force-prefers-reduced-motion'] : [])] });
  page = await connectToPage(chrome, 'about:blank');
  await page.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
  await page.send('Page.navigate', { url });
  // The App with sample data drew its first page in 1.0–2.0s in board-views.browser.test.ts (2026-11-16); 20s is for
  // a cold Chrome on a CI runner.
  await withTimeout(ready, 20_000, 'My Work fixture did not draw its page');
  await resize(viewport.width, viewport.height, viewport.touch);
  await page.settle();
}

async function resize(width: number, height = 900, touch = false) {
  await page!.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch });
  await page!.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
  await page!.settle();
}

async function closePage() {
  page?.close();
  page = undefined;
  await chrome?.close();
  chrome = undefined;
}

/** Waits until `expression` is truthy. Every wait here is a frame or two of React work, a dialog's 100–200ms fade, or a lazy page chunk. */
async function waitFor(expression: string, what: string) {
  // React commits within one or two frames and the page chunks are in the one bundle; 5s is for a cold CI runner.
  await withTimeout(page!.evaluate(`new Promise((resolve) => { const check = () => (${expression}) ? resolve(true) : requestAnimationFrame(check); check(); })`), 5_000, `timed out waiting for ${what}`);
}

async function press(key: keyof typeof KEYS) {
  const { code, keyCode, text } = KEYS[key];
  await page!.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, text });
  await page!.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  await page!.settle();
}

/** A real press (pointer down and up at its middle) on the first visible element `selector` finds named `pattern`. */
async function pressNamed(selector: string, pattern: string) {
  const found = await page!.evaluate(`window.markNamed(${JSON.stringify(selector)}, ${JSON.stringify(pattern)})`);
  if (!found) throw new Error(`nothing named /${pattern}/ at ${selector}`);
  await pressAt('[data-test-target]');
}

async function pressAt(selector: string) {
  const point = await page!.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return null;
    element.scrollIntoView({ block: 'center', inline: 'nearest' });
    const box = element.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  })()`);
  if (!point) throw new Error(`nothing to press at ${selector}`);
  await page!.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 });
  await page!.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 });
  await page!.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1 });
  await page!.settle();
}

/** The area menu's rows and labels, as drawn. */
async function readMenu(): Promise<{ labels: string[]; items: { name: string; hint: string | null; height: number; disabled: boolean }[] }> {
  return page!.evaluate(`(() => {
    const menu = document.querySelector('[role="menu"]');
    return {
      labels: [...menu.querySelectorAll('[data-slot="dropdown-menu-label"]')].map((label) => label.textContent),
      items: [...menu.querySelectorAll('[role="menuitem"]')].map((item) => {
        const hint = item.querySelector('[data-slot="dropdown-menu-item-hint"]');
        return { name: item.textContent.replace(hint?.textContent ?? '', '').trim(), hint: hint?.textContent ?? null, height: window.round(item.getBoundingClientRect().height), disabled: item.hasAttribute('data-disabled') };
      }),
    };
  })()`);
}

/** Opens the area's options (the foot's "Area options"), on the page of the area named `areaName`. */
async function openAreaMenu(areaName: string) {
  // A menu that just closed blocks the page's pointer until its fade ends (Radix's modal menu sets the body's
  // pointer-events to none while it is open), and a save from it may still be on its way (the trigger waits then).
  await waitFor(`!document.querySelector('[role="menu"]') && getComputedStyle(document.body).pointerEvents !== 'none' && !window.store.getState().focus.saving`, 'the page to take presses again');
  await waitFor(`document.querySelector('[data-focus-header] h1')?.textContent === ${JSON.stringify(areaName)} && document.querySelector('[data-area-options]')`, `the ${areaName} page`);
  await pressAt('[data-area-options]');
  await waitFor(`document.querySelector('[role="menu"]')`, 'the area menu');
  // The menu zooms in from 95% (ui/dropdown-menu.tsx); its rows are measured at their size, once that has finished.
  await page!.evaluate(`Promise.all(document.querySelector('[role="menu"]').getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})))`);
}

async function closeMenu() {
  await press('Escape');
  await waitFor(`!document.querySelector('[role="menu"]') && getComputedStyle(document.body).pointerEvents !== 'none'`, 'the area menu to close');
}

/** Waits for every animation and transition on the page that ends to end (a resize redraws the shell; its cards enter). */
async function settleAnimations() {
  await page!.evaluate(`Promise.all(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity).map((animation) => animation.finished.catch(() => {})))`);
  await page!.settle();
}

/** The kept areas in the owner's saved order. */
const savedOrder = () => page!.evaluate(`window.model().focusAreas.filter((area) => area.status === 'kept' && !area.mergedInto).map((area) => area.id)`);

/** The sample as the page reads it, and its Viewer area as the area page shows it (live/area-page.ts, the one rule). */
const SAMPLE_MODEL = await sampleSource.loadWorkModel();
const VIEWER = areaShown('fa-viewer', SAMPLE_MODEL.focusAreas, SAMPLE_MODEL.requests, null, null);
const [FIRST_CARD, SECOND_CARD] = VIEWER.requests.cards;
/** Viewer's served sub focus that holds too few open requests for a card (its one request sits under More). */
const SMALL_SUB_FOCUS = SAMPLE_MODEL.focusAreas.find((area) => area.id === 'fa-viewer')!.subFocuses!.find((subFocus) => !VIEWER.requests.cards.some((card) => card.subFocus.id === subFocus.id))!;
/** How many of Viewer's open requests a sub focus holds, and a count of requests as the page words it in English. */
const openIn = (subFocusId: string) => VIEWER.requests.open.filter((request) => request.subFocusId === subFocusId).length;
const countWords = (count: number) => `${count} ${count === 1 ? 'request' : 'requests'}`;
/** The area page's All requests tab (live/area-page.ts AREA_TABS: its tabs besides Sub focus). */
const [ALL_REQUESTS] = AREA_TABS;
/** The Viewer's open shipped requests, by the one status rule (live/card-groups.ts underStatus). */
const VIEWER_SHIPPED = VIEWER.requests.open.filter(underStatus('shipped'));
const titleOf = (id: string) => requestTitle(SAMPLE_MODEL.requests.find((request) => request.id === id)!, (english) => english);

/**
 * The page's clock for a test of fixed instants' words (`clock=`, pinnedClockFor), the instant the bun process's clock
 * reads in tests/ui-display-time.test.ts: a day of 2026 that is none of the instants' own days, so a fixed 2026 instant
 * reads as another day of this year, with no year, on any run date.
 */
const PINNED_NOW = '2026-11-17T10:00:00-08:00';

/** English words a time must never carry in another language (Phase 6 verify V3: "lancée 14 nov. at 11:06"). */
const ENGLISH_TIME_WORDS = /\b(at|am|pm|AM|PM|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/;


/** Each sub focus card as drawn: its sub focus, name, the request it names, its counts line, its tint and its address. */
const CARDS = `[...document.querySelectorAll('[data-sub-focus-card]')].map((card) => ({ id: card.dataset.subFocusCard, name: card.querySelector('[data-sub-focus-name]').textContent,
  lead: card.querySelector('[data-sub-focus-lead]').textContent, counts: card.querySelector('[data-sub-focus-counts]').innerText.replace(/\\s+/g, ' ').trim(),
  highlighted: card.className.includes('bg-sub-card-highlight'), sub: new URL(card.href).searchParams.get('sub') }))`;
/** The rows of the list on the page, as drawn: each request's id, its name and what its row says under the name. */
const AREA_ROWS = `[...document.querySelectorAll('[data-area-list] [data-requests-row]')].map((row) => ({ id: row.dataset.requestOpener, title: row.querySelector('[data-row-title]').textContent, under: row.querySelector('[data-row-under]').textContent }))`;
/** The page's column (components/app-shell.tsx COLUMN_WIDTH): the whole page, or the compact one. */
const COLUMN = `(() => { const box = document.querySelector('[data-slot="work-shell"] main').parentElement.className; return box.includes('max-w-page') ? 'page' : box.includes('max-w-compact') ? 'compact' : box; })()`;

it.skipIf(!chromeExecutablePath)('an area with two or more sub focuses of two or more open requests opens into a card per sub focus and "More in <area>", with All requests beside them: every open request once, the counts adding up to All requests, and no percent, view switch, filter chips or ticker', async () => {
  try {
    await openPage('&focus=fa-viewer');
    await waitFor(`document.querySelectorAll('[data-sub-focus-card]').length === ${VIEWER.requests.cards.length}`, 'the sub focus cards');
    // The sample's Viewer: two sub focuses of two, and a third the owner took one request out of (one request: no card).
    expect(VIEWER.requests.cards.length).toBe(2);
    expect(await page!.evaluate(CARDS)).toEqual(VIEWER.requests.cards.map((card) => ({
      id: card.subFocus.id, name: card.subFocus.name, lead: titleOf(card.lead.id), highlighted: card.working > 0, sub: card.subFocus.id,
      counts: [`${card.members.length} requests`, ...(card.working ? [`${card.working} working`] : []), ...(card.needYou ? [`${card.needYou} ${card.needYou === 1 ? 'needs' : 'need'} you`] : [])].join(' '),
    })));
    // The first card names its working request, the second the one started most recently.
    expect([FIRST_CARD.lead.state, titleOf(SECOND_CARD.lead.id)]).toEqual(['working', titleOf('r4')]);
    const more = await page!.evaluate(`(() => { const row = document.querySelector('[data-more-in-area]'); return { text: row.innerText.replace(/\\s+/g, ' ').trim(), sub: new URL(row.href).searchParams.get('sub') }; })()`);
    expect(more).toEqual({ text: `More in Viewer ${VIEWER.requests.more.length} requests`, sub: MORE_IN_AREA });
    // Every open request once across the cards and More, and the counts add up to the All requests tab's.
    const listed = [...VIEWER.requests.cards.flatMap((card) => card.members), ...VIEWER.requests.more].map((request) => request.id);
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(VIEWER.requests.open.map((request) => request.id).sort());
    const tabs = await page!.evaluate(`[...document.querySelectorAll('[data-area-tab]')].map((tab) => ({ tab: tab.dataset.areaTab, words: tab.firstChild.textContent, count: tab.querySelector('span')?.textContent ?? null, current: tab.getAttribute('aria-current') }))`);
    expect(tabs).toEqual([{ tab: 'sub-focus', words: 'Sub focus', count: null, current: 'true' }, { tab: ALL_REQUESTS, words: 'All requests', count: String(listed.length), current: null }]);
    // The head: the crumb, the name, the goal and the picture; the whole page's column for the cards (Codex's `main`).
    expect(await page!.evaluate(`({ h1: document.querySelector('[data-focus-header] h1').textContent, goal: document.querySelector('[data-area-goal]').textContent, picture: !!document.querySelector('[data-area-figure] img'),
      crumb: document.querySelector('[data-focus-header] nav a').textContent })`)).toEqual({ h1: 'Viewer', goal: SAMPLE_MODEL.focusAreas.find((area) => area.id === 'fa-viewer')!.goal, picture: true, crumb: myWorkPlace('focus').label });
    expect(await page!.evaluate(COLUMN)).toBe('page');
    // Gone from the area's page (Claude D10, D07): the average percent and "N of N reviewed", the view switch, the filter
    // chips, Sort, the ticker, the main card and the build story's recap.
    expect(await page!.evaluate(`({ percent: /\\d+%/.test(document.querySelector('main').innerText), reviewed: document.querySelector('main').innerText.includes('reviewed'),
      gone: ['[data-rollup]', '[data-ticker]', '[data-board-view]', 'main [role="radio"]', 'section[data-main-card]', '[data-story-latest]'].filter((selector) => document.querySelector(selector)) })`))
      .toEqual({ percent: false, reviewed: false, gone: [] });
    // All requests: the status tabs with their counts (they add up to All) and every open request, its start under its name.
    await pressAt(`[data-area-tab="${ALL_REQUESTS}"]`);
    await waitFor(`new URLSearchParams(location.search).get('tab') === ${JSON.stringify(ALL_REQUESTS)} && document.querySelector('[data-area-list]')`, 'All requests');
    const statuses = await page!.evaluate(`[...document.querySelectorAll('[data-status-tab]')].map((tab) => ({ id: tab.dataset.statusTab, count: Number(tab.querySelector('span').textContent), current: tab.getAttribute('aria-current'), status: new URL(tab.href).searchParams.get('status') }))`);
    expect(statuses.map((tab: { id: string }) => tab.id)).toEqual(['all', ...CARD_GROUPS.map((group) => group.id)]);
    expect(statuses[0]).toEqual({ id: 'all', count: listed.length, current: 'true', status: null });
    // Each status tab is a link to its address (a new tab, a copied link), as Requests' are.
    expect(statuses.slice(1).map((tab: { status: string | null }) => tab.status)).toEqual(CARD_GROUPS.map((group) => group.id));
    expect(statuses.slice(1).reduce((sum: number, tab: { count: number }) => sum + tab.count, 0)).toBe(listed.length);
    expect((await page!.evaluate(AREA_ROWS)).map((row: { id: string }) => row.id).sort()).toEqual([...listed].sort());
    expect(await page!.evaluate(COLUMN)).toBe('compact');
    // A status tab filters the list in place and is a history entry: Shipped, then Back to All, then Back to the cards.
    await pressNamed('[data-status-tab]', '^Shipped');
    await waitFor(`document.querySelector('[data-status-tab="shipped"]').getAttribute('aria-current') === 'true' && new URLSearchParams(location.search).get('status') === 'shipped'`, 'the Shipped tab');
    expect((await page!.evaluate(AREA_ROWS)).map((row: { id: string }) => row.id).sort()).toEqual(VIEWER_SHIPPED.map((request) => request.id).sort());
    await page!.evaluate('history.back()');
    await waitFor(`!new URLSearchParams(location.search).get('status') && document.querySelector('[data-status-tab="all"]')?.getAttribute('aria-current') === 'true'`, 'All again');
    await page!.evaluate('history.back()');
    await waitFor(`!new URLSearchParams(location.search).get('tab') && document.querySelector('[data-sub-focus-card]')`, 'the cards again');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('a sub focus page: the crumb Focus areas › <area>, its name and how many requests it holds, its rows with their start dates, a find box and a status filter; Back from a request returns to the same sub focus where it was scrolled', async () => {
  try {
    await openPage(`&clock=${encodeURIComponent(PINNED_NOW)}&focus=fa-viewer`, { width: 1440, height: 460 });
    await pressAt(`[data-sub-focus-card="${FIRST_CARD.subFocus.id}"]`);
    await waitFor(`new URLSearchParams(location.search).get('sub') === ${JSON.stringify(FIRST_CARD.subFocus.id)} && document.querySelector('[data-sub-focus-page]')`, 'the sub focus page');
    const head = await page!.evaluate(`({ h1: document.querySelector('main h1').textContent, lead: document.querySelector('[data-sub-focus-lead-line]').textContent,
      crumbs: [...document.querySelectorAll('[data-focus-crumb] a')].map((link) => ({ words: link.textContent, view: new URL(link.href).searchParams.get('view'), focus: new URL(link.href).searchParams.get('focus') })),
      menu: document.querySelector('[data-sub-focus-menu]')?.getAttribute('aria-label') ?? null })`);
    expect(head).toEqual({ h1: FIRST_CARD.subFocus.name, lead: `${FIRST_CARD.members.length} requests in Viewer.`, menu: `Change ${FIRST_CARD.subFocus.name}`,
      crumbs: [{ words: myWorkPlace('focus').label, view: 'focus', focus: null }, { words: 'Viewer', view: null, focus: 'fa-viewer' }] });
    expect(await page!.evaluate(COLUMN)).toBe('compact');
    // Needs you first: the working request, then the idle one; each row's start in the reader's clock (Los Angeles here).
    expect(await page!.evaluate(AREA_ROWS)).toEqual([
      { id: 'r1', title: titleOf('r1'), under: 'Oct 20, 1:16 pm' },
      { id: 'r6', title: titleOf('r6'), under: 'Oct 18, 6:40 am' },
    ]);
    // Find in this sub focus: the words narrow the rows, in the page, and a screen reader hears how many match.
    await page!.evaluate(`window.typeInto(document.querySelector('main input[type="search"]'), 'live')`);
    await waitFor(`document.querySelectorAll('[data-area-list] [data-requests-row]').length === 1`, 'the one match');
    expect([(await page!.evaluate(AREA_ROWS))[0].id, await page!.evaluate(`document.querySelector('[data-area-list-heard]').textContent`), await page!.evaluate(`document.querySelector('main input[type="search"]').getAttribute('aria-label')`)])
      .toEqual(['r6', '1 result', 'Find in this sub focus']);
    await page!.evaluate(`window.typeInto(document.querySelector('main input[type="search"]'), '')`);
    await waitFor(`document.querySelectorAll('[data-area-list] [data-requests-row]').length === 2`, 'both rows again');
    // Back from a request: opened from the sub focus, its page keeps the sub focus in the address; Back returns to the
    // same sub focus, scrolled where it was (design pass Phase 9: a request is a page in the list's place).
    await page!.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)');
    await page!.settle();
    const scrolled = await page!.evaluate('window.scrollY');
    expect(scrolled).toBeGreaterThan(0);
    await page!.evaluate(`document.querySelector('[data-area-list] [data-request-opener="r6"]').click()`);
    await waitFor(`document.querySelector('[data-request-page]') && new URLSearchParams(location.search).get('request') === 'r6'`, 'r6’s page');
    expect(await page!.evaluate(`new URLSearchParams(location.search).get('sub')`)).toBe(FIRST_CARD.subFocus.id);
    await page!.evaluate('history.back()');
    await waitFor(`!document.querySelector('[data-request-page]') && !new URLSearchParams(location.search).get('request') && document.querySelector('[data-area-list]')`, 'the sub focus again');
    await page!.settle();
    expect(await page!.evaluate(`({ sub: new URLSearchParams(location.search).get('sub'), h1: document.querySelector('main h1').textContent, scrolled: Math.abs(window.scrollY - ${scrolled}) <= 1 })`))
      .toEqual({ sub: FIRST_CARD.subFocus.id, h1: FIRST_CARD.subFocus.name, scrolled: true });
    // The status filter, inside Filter: Working leaves the working request alone.
    await pressAt('[data-area-filter]');
    await waitFor(`document.querySelector('[data-slot="popover-content"] [data-slot="select-trigger"]')`, 'Filter');
    await pressAt('[data-slot="popover-content"] [data-slot="select-trigger"]');
    await waitFor(`document.querySelector('[role="option"]')`, 'the statuses');
    await pressNamed('[role="option"]', '^Working$');
    await waitFor(`document.querySelectorAll('[data-area-list] [data-requests-row]').length === 1`, 'the working request alone');
    expect((await page!.evaluate(AREA_ROWS))[0].id).toBe('r1');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('the owner\'s sub focus edits (sample saves only): its "…" renames it (with Undo) and merges it into another, and a row\'s "Move to another sub focus" moves a request out of More; each says so on the change bar', async () => {
  try {
    await openPage(`&focus=fa-viewer&sub=${FIRST_CARD.subFocus.id}`);
    await page!.evaluate('window.countSaves()');
    await waitFor(`document.querySelector('[data-sub-focus-menu]')`, 'the sub focus page');
    await pressAt('[data-sub-focus-menu]');
    await waitFor(`document.querySelector('[role="menu"]')`, 'the sub focus menu');
    await page!.evaluate(`Promise.all(document.querySelector('[role="menu"]').getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})))`);
    const menu = await readMenu();
    expect(menu.items.map((item) => item.name)).toEqual(['Rename', 'Merge into…']);
    expect(Math.min(...menu.items.map((item) => item.height))).toBeGreaterThanOrEqual(44);
    // Rename: the dialog says what it saves and the worker's limit; Save name saves, and the bar offers Undo.
    await pressNamed('[role="menuitem"]', '^Rename$');
    await waitFor(`document.querySelector('[role="dialog"] input')`, 'the Rename dialog');
    expect(await page!.evaluate(`({ footer: [...document.querySelectorAll('[role="dialog"] [data-slot="dialog-footer"] button')].map((button) => window.nameOf(button)),
      helper: document.querySelector('[role="dialog"] [data-slot="field-helper-text"]').textContent, value: document.querySelector('[role="dialog"] input').value })`))
      .toEqual({ footer: ['Cancel', 'Save name'], helper: 'Shown on its card and over its requests.', value: FIRST_CARD.subFocus.name });
    // The same name: Save waits, says for what, and Enter saves nothing (it would only make the name the owner's).
    expect(await page!.evaluate(`({ waits: document.querySelector('[role="dialog"] [data-save-waits]')?.textContent ?? null, disabled: [...document.querySelectorAll('[role="dialog"] [data-slot="dialog-footer"] button')].at(-1).getAttribute('aria-disabled') })`))
      .toEqual({ waits: 'Save waits for a new name.', disabled: 'true' });
    await page!.evaluate(`document.querySelector('[role="dialog"] input').focus()`);
    await press('Enter');
    expect(await page!.evaluate(`({ saves: window.saves, open: !!document.querySelector('[role="dialog"] input') })`)).toEqual({ saves: [], open: true });
    await page!.evaluate(`window.typeInto(document.querySelector('[role="dialog"] input'), 'Live cards')`);
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Save name$');
    await waitFor(`!document.querySelector('[role="dialog"]') && document.querySelector('[data-change-bar="saved"]')`, 'the name saved');
    expect(await page!.evaluate(`({ bar: document.querySelector('[data-change-bar="saved"] p').textContent, h1: document.querySelector('main h1').textContent,
      saved: window.model().focusAreas.find((area) => area.id === 'fa-viewer').subFocuses.find((subFocus) => subFocus.id === ${JSON.stringify(FIRST_CARD.subFocus.id)}) })`))
      .toEqual({ bar: `Renamed “${FIRST_CARD.subFocus.name}” to “Live cards”.`, h1: 'Live cards', saved: { id: FIRST_CARD.subFocus.id, name: 'Live cards', decidedBy: 'owner' } });
    await pressNamed('[data-change-bar="saved"] button', '^Undo$');
    await waitFor(`document.querySelector('main h1').textContent === ${JSON.stringify(FIRST_CARD.subFocus.name)}`, 'the old name back');
    // More: the requests in no card, each row with its "…": move one into the first card's sub focus.
    await page!.evaluate(`window.store.getState().showSubFocus(${JSON.stringify(MORE_IN_AREA)})`);
    await waitFor(`document.querySelector('[data-sub-focus-page="${MORE_IN_AREA}"]')`, 'More in Viewer');
    expect(await page!.evaluate(`({ h1: document.querySelector('main h1').textContent, rows: [...document.querySelectorAll('[data-area-list] [data-requests-row]')].map((row) => row.dataset.requestOpener).sort(),
      menus: document.querySelectorAll('[data-area-list] [data-row-menu]').length })`)).toEqual({ h1: 'More in Viewer', rows: VIEWER.requests.more.map((request) => request.id).sort(), menus: VIEWER.requests.more.length });
    const moved = VIEWER.requests.more.find((request) => !request.subFocusId)!;
    await pressAt(`[data-row-menu="${moved.id}"]`);
    await waitFor(`document.querySelector('[role="menu"]')`, 'the row menu');
    await pressNamed('[role="menuitem"]', '^Move to another sub focus$');
    await waitFor(`document.querySelector('[role="dialog"] [data-slot="select-trigger"]')`, 'the move dialog');
    expect(await page!.evaluate(`document.querySelector('[role="dialog"] [data-save-waits]').textContent`)).toBe('Save waits until you choose where it goes.');
    await pressAt('[role="dialog"] [data-slot="select-trigger"]');
    await waitFor(`document.querySelector('[role="option"]')`, 'the sub focuses');
    await pressNamed('[role="option"]', `^${FIRST_CARD.subFocus.name} · `);
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Move$');
    await waitFor(`!document.querySelector('[role="dialog"]') && !document.querySelector('[data-area-list] [data-request-opener="${moved.id}"]')`, 'the request moved out of More');
    expect(await page!.evaluate(`({ bar: document.querySelector('[data-change-bar="saved"] p').textContent, placed: window.model().requests.find((request) => request.id === ${JSON.stringify(moved.id)}).subFocusId })`))
      .toEqual({ bar: `Moved “${titleOf(moved.id)}” to ${FIRST_CARD.subFocus.name}.`, placed: FIRST_CARD.subFocus.id });
    // Merge the second card's sub focus into the first: one card would be left, so the area opens to its list.
    await page!.evaluate(`window.store.getState().showSubFocus(${JSON.stringify(SECOND_CARD.subFocus.id)})`);
    await waitFor(`document.querySelector('[data-sub-focus-page="${SECOND_CARD.subFocus.id}"]')`, 'the second sub focus');
    await pressAt('[data-sub-focus-menu]');
    await waitFor(`document.querySelector('[role="menu"]')`, 'the sub focus menu');
    await pressNamed('[role="menuitem"]', '^Merge into');
    await waitFor(`document.querySelector('[role="dialog"] [data-slot="select-trigger"]')`, 'the merge dialog');
    expect(await page!.evaluate(`[...document.querySelectorAll('[role="dialog"] [data-slot="dialog-footer"] button')].map((button) => window.nameOf(button))`)).toEqual(['Cancel', 'Merge']);
    await pressAt('[role="dialog"] [data-slot="select-trigger"]');
    await waitFor(`document.querySelector('[role="option"]')`, 'the sub focuses');
    // Every other sub focus of Viewer, never itself, each with its open count (the first holds the request just moved),
    // the cards' first; the one with no card (its request under More) after them.
    expect(await page!.evaluate(`[...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)`))
      .toEqual([`${FIRST_CARD.subFocus.name} · ${countWords(FIRST_CARD.members.length + 1)}`, `${SMALL_SUB_FOCUS.name} · ${countWords(openIn(SMALL_SUB_FOCUS.id))}`]);
    await pressNamed('[role="option"]', `^${FIRST_CARD.subFocus.name} · `);
    // The merge adds no history entry: the merged sub focus's entry becomes the page it lands on (quality finding 1).
    const entries = await page!.evaluate('history.length');
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Merge$');
    await waitFor(`!document.querySelector('[role="dialog"]') && !new URLSearchParams(location.search).get('sub') && document.querySelector('[data-area-content="list"]')`, 'the area’s list');
    expect(await page!.evaluate('history.length')).toBe(entries);
    // The sub focus page and the dialog left together: the area's heading has focus, not the page body (finding 2).
    await waitFor(`document.activeElement?.matches('[data-view-heading]')`, 'focus on the area’s heading');
    expect(await page!.evaluate(FOCUSED)).toBe('heading: Viewer');
    expect(await page!.evaluate(`({ bar: document.querySelector('[data-change-bar="saved"]').innerText.replace(/\\s+/g, ' '), cards: document.querySelectorAll('[data-sub-focus-card]').length,
      merged: window.model().focusAreas.find((area) => area.id === 'fa-viewer').subFocuses.some((subFocus) => subFocus.id === ${JSON.stringify(SECOND_CARD.subFocus.id)}) })`))
      .toEqual({ bar: expect.stringContaining(`Merged “${SECOND_CARD.subFocus.name}” into “${FIRST_CARD.subFocus.name}”.`), cards: 0, merged: false });
    expect(await page!.evaluate('window.saves')).toEqual(['rename-sub-focus', 'rename-sub-focus', 'move-to-sub-focus', 'merge-sub-focus']);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

/** What has focus: the view's heading (with its words), the page body, or another element (its tag and name). */
const FOCUSED = `(() => { const element = document.activeElement; if (!element || element === document.body) return 'body';
  return element.matches('[data-view-heading]') ? 'heading: ' + element.textContent : element.tagName.toLowerCase() + ': ' + window.nameOf(element); })()`;

// Phase 8 quality finding 2: a move, a merge or a sub focus page swap took focus to the page body (WCAG 2.4.3).
it.skipIf(!chromeExecutablePath)('by keyboard: a card, More and the crumb swap the page and its heading takes focus; a Move whose row leaves the list gives focus to the heading, never the page body', async () => {
  try {
    await openPage('&focus=fa-viewer');
    await waitFor(`document.querySelector('[data-sub-focus-card="${FIRST_CARD.subFocus.id}"]')`, 'the cards');
    await page!.evaluate(`document.querySelector('[data-sub-focus-card="${FIRST_CARD.subFocus.id}"]').focus()`);
    await press('Enter');
    await waitFor(`document.querySelector('[data-sub-focus-page="${FIRST_CARD.subFocus.id}"]') && document.activeElement !== document.querySelector('[data-sub-focus-card]')`, 'the sub focus page');
    expect(await page!.evaluate(FOCUSED)).toBe(`heading: ${FIRST_CARD.subFocus.name}`);
    // The crumb back to the area: the area's heading.
    await page!.evaluate(`[...document.querySelectorAll('[data-focus-crumb] a')].at(-1).focus()`);
    await press('Enter');
    await waitFor(`document.querySelector('[data-more-in-area]')`, 'the area again');
    expect(await page!.evaluate(FOCUSED)).toBe('heading: Viewer');
    // More by keyboard, then a row's "…" and "Move to another sub focus", all by keys.
    await page!.evaluate(`document.querySelector('[data-more-in-area]').focus()`);
    await press('Enter');
    await waitFor(`document.querySelector('[data-sub-focus-page="${MORE_IN_AREA}"]')`, 'More in Viewer');
    expect(await page!.evaluate(FOCUSED)).toBe('heading: More in Viewer');
    const moved = VIEWER.requests.more.find((request) => !request.subFocusId)!;
    await page!.evaluate(`document.querySelector('[data-row-menu="${moved.id}"]').focus()`);
    await press('Enter');
    await waitFor(`document.activeElement?.getAttribute('role') === 'menuitem'`, 'the row menu, its first row focused');
    await press('Enter');
    await waitFor(`document.querySelector('[role="dialog"] [data-slot="select-trigger"]')`, 'the move dialog');
    await page!.evaluate(`document.querySelector('[role="dialog"] [data-slot="select-trigger"]').focus()`);
    await press('ArrowDown');
    await waitFor(`document.activeElement?.getAttribute('role') === 'option'`, 'the sub focuses, the first focused');
    await press('Enter');
    await waitFor(`document.querySelector('[role="dialog"] [data-slot="select-trigger"]')?.textContent.startsWith(${JSON.stringify(FIRST_CARD.subFocus.name)})`, 'the first sub focus chosen');
    await page!.evaluate(`[...document.querySelectorAll('[role="dialog"] [data-slot="dialog-footer"] button')].at(-1).focus()`);
    await press('Enter');
    await waitFor(`!document.querySelector('[role="dialog"]') && !document.querySelector('[data-row-menu="${moved.id}"]')`, 'the request moved out of More');
    await waitFor(`document.activeElement?.matches('[data-view-heading]')`, 'focus on the heading');
    expect(await page!.evaluate(FOCUSED)).toBe('heading: More in Viewer');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

// Phase 8 quality findings 6 and 9: what the Select offers, a move's Undo, and a failed sub focus save.
it.skipIf(!chromeExecutablePath)('Move offers every other sub focus of the area with its count and "No sub focus" only for a request in one; a move out of a sub focus has Undo, which moves it back', async () => {
  try {
    await openPage(`&focus=fa-viewer&sub=${MORE_IN_AREA}`);
    await page!.evaluate('window.countSaves()');
    const options = async (requestId: string) => {
      await waitFor(`!document.querySelector('[role="menu"]') && getComputedStyle(document.body).pointerEvents !== 'none'`, 'the page to take presses');
      await pressAt(`[data-row-menu="${requestId}"]`);
      await waitFor(`document.querySelector('[role="menu"]')`, 'the row menu');
      await pressNamed('[role="menuitem"]', '^Move to another sub focus$');
      await waitFor(`document.querySelector('[role="dialog"] [data-slot="select-trigger"]')`, 'the move dialog');
      await pressAt('[role="dialog"] [data-slot="select-trigger"]');
      await waitFor(`document.querySelector('[role="option"]')`, 'the sub focuses');
      return page!.evaluate(`[...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)`);
    };
    const cardOptions = VIEWER.requests.cards.map((card) => `${card.subFocus.name} · ${countWords(card.members.length)}`);
    // In no sub focus: every one of Viewer's, the cards' first, and no "No sub focus".
    const loose = VIEWER.requests.more.find((request) => !request.subFocusId)!;
    expect(await options(loose.id)).toEqual([...cardOptions, `${SMALL_SUB_FOCUS.name} · ${countWords(openIn(SMALL_SUB_FOCUS.id))}`]);
    await press('Escape');
    await press('Escape');
    await waitFor(`!document.querySelector('[role="dialog"]')`, 'the dialog to close');
    // In the small sub focus: every other one, and "No sub focus (More in Viewer)".
    const inSmall = VIEWER.requests.more.find((request) => request.subFocusId === SMALL_SUB_FOCUS.id)!;
    expect(await options(inSmall.id)).toEqual([...cardOptions, 'No sub focus (More in Viewer)']);
    await pressNamed('[role="option"]', `^${FIRST_CARD.subFocus.name} · `);
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Move$');
    await waitFor(`!document.querySelector('[role="dialog"]') && document.querySelector('[data-change-bar="saved"]')`, 'the move saved');
    expect(await page!.evaluate(`({ bar: document.querySelector('[data-change-bar="saved"] p').textContent, placed: window.model().requests.find((request) => request.id === ${JSON.stringify(inSmall.id)}).subFocusId })`))
      .toEqual({ bar: `Moved “${titleOf(inSmall.id)}” to ${FIRST_CARD.subFocus.name}.`, placed: FIRST_CARD.subFocus.id });
    // It sat in a sub focus before: Undo moves it back there.
    await pressNamed('[data-change-bar="saved"] button', '^Undo$');
    await waitFor(`window.model().requests.find((request) => request.id === ${JSON.stringify(inSmall.id)}).subFocusId === ${JSON.stringify(SMALL_SUB_FOCUS.id)}`, 'the request back in its sub focus');
    expect(await page!.evaluate('window.saves')).toEqual(['move-to-sub-focus', 'move-to-sub-focus']);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('a sub focus save that fails says so in the dialog, which stays open, and the page offers nothing to try again', async () => {
  try {
    await openPage(`${sampleState('focus-saves-fail')}&focus=fa-viewer&sub=${FIRST_CARD.subFocus.id}`);
    await waitFor(`document.querySelector('[data-sub-focus-menu]')`, 'the sub focus page');
    await pressAt('[data-sub-focus-menu]');
    await waitFor(`document.querySelector('[role="menu"]')`, 'the sub focus menu');
    await pressNamed('[role="menuitem"]', '^Rename$');
    await waitFor(`document.querySelector('[role="dialog"] input')`, 'the Rename dialog');
    await page!.evaluate(`window.typeInto(document.querySelector('[role="dialog"] input'), 'Live cards')`);
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Save name$');
    await waitFor(`document.querySelector('[role="dialog"] [data-dialog-save-failure]')`, 'the dialog’s failure line');
    expect(await page!.evaluate(`({ line: document.querySelector('[role="dialog"] [data-dialog-save-failure] p').textContent, open: !!document.querySelector('[role="dialog"] input'),
      bar: !!document.querySelector('[data-change-bar]'), name: window.model().focusAreas.find((area) => area.id === 'fa-viewer').subFocuses.find((subFocus) => subFocus.id === ${JSON.stringify(FIRST_CARD.subFocus.id)}).name })`))
      .toEqual({ line: 'This change was not saved.', open: true, bar: false, name: FIRST_CARD.subFocus.name });
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

// Phase 8 quality finding 5: a sub focus change's bar (and its Undo) showed on every area's page and in every drawer.
it.skipIf(!chromeExecutablePath)('a sub focus change and its Undo show on its area\'s pages only: not on another area\'s page, Focus areas or a request\'s page', async () => {
  try {
    await openPage(`&focus=fa-viewer&sub=${FIRST_CARD.subFocus.id}`);
    await waitFor(`document.querySelector('[data-sub-focus-menu]')`, 'the sub focus page');
    await pressAt('[data-sub-focus-menu]');
    await waitFor(`document.querySelector('[role="menu"]')`, 'the sub focus menu');
    await pressNamed('[role="menuitem"]', '^Rename$');
    await waitFor(`document.querySelector('[role="dialog"] input')`, 'the Rename dialog');
    await page!.evaluate(`window.typeInto(document.querySelector('[role="dialog"] input'), 'Live cards')`);
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Save name$');
    await waitFor(`!document.querySelector('[role="dialog"]') && document.querySelector('[data-change-bar="saved"]')`, 'the name saved');
    const bar = `document.querySelector('[data-change-bar="saved"] p')?.textContent ?? null`;
    const renamed = `Renamed “${FIRST_CARD.subFocus.name}” to “Live cards”.`;
    // The area's own page shows it.
    await page!.evaluate(`window.store.getState().showSubFocus(null)`);
    await waitFor(`document.querySelector('[data-more-in-area]')`, 'the area');
    expect(await page!.evaluate(bar)).toBe(renamed);
    // A request's page (opened from it), another area's page and Focus areas do not.
    await page!.evaluate(`window.store.getState().openRequestPage(window.model().requests.find((request) => request.id === 'r1'))`);
    await waitFor(`document.querySelector('[data-request-part="request"]')`, 'r1’s page');
    expect(await page!.evaluate(`!!document.querySelector('[data-request-page] [data-change-bar]')`)).toBe(false);
    await page!.evaluate(`window.store.getState().goToFocus('fa-sync')`);
    await waitFor(`document.querySelector('[data-focus-header] h1')?.textContent === 'Cloud sync'`, 'Cloud sync');
    expect(await page!.evaluate(bar)).toBeNull();
    await page!.evaluate(`window.store.getState().goToPage('focus')`);
    await waitFor(`new URLSearchParams(location.search).get('view') === 'focus' && document.querySelector('main h1')`, 'Focus areas');
    expect(await page!.evaluate(bar)).toBeNull();
    // Back on Viewer it is there again, with its Undo.
    await page!.evaluate(`window.store.getState().goToFocus('fa-viewer')`);
    await waitFor(`document.querySelector('[data-focus-header] h1')?.textContent === 'Viewer'`, 'Viewer');
    expect(await page!.evaluate(`({ bar: ${bar}, undo: [...document.querySelectorAll('[data-change-bar="saved"] button')].map((button) => window.nameOf(button)) })`)).toEqual({ bar: renamed, undo: ['Undo'] });
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

// Verify report: an area's list kept its status, words and closed choice in page state only, so a reload lost them.
it.skipIf(!chromeExecutablePath)('an area\'s list keeps its status tab and find words in the address: Back from a request brings them back, and so does opening that address again', async () => {
  try {
    await openPage(`&focus=fa-viewer&tab=${ALL_REQUESTS}`);
    await waitFor(`document.querySelector('[data-status-tab="idle"]')`, 'the status tabs');
    await pressNamed('[data-status-tab]', '^Idle');
    await waitFor(`new URLSearchParams(location.search).get('status') === 'idle'`, 'the Idle tab');
    const idle = VIEWER.requests.open.filter(underStatus('idle'));
    const word = titleOf(idle[0].id).split(' ')[0];
    await page!.evaluate(`window.typeInto(document.querySelector('main input[type="search"]'), ${JSON.stringify(word)})`);
    await waitFor(`new URLSearchParams(location.search).get('q') === ${JSON.stringify(word)}`, 'the words in the address');
    const listed = await page!.evaluate(AREA_ROWS);
    expect(listed.length).toBeGreaterThan(0);
    const shown = `({ status: new URLSearchParams(location.search).get('status'), q: new URLSearchParams(location.search).get('q'), tab: document.querySelector('[data-status-tab][aria-current="true"]')?.dataset.statusTab ?? null,
      words: document.querySelector('main input[type="search"]').value, rows: [...document.querySelectorAll('[data-area-list] [data-requests-row]')].map((row) => row.dataset.requestOpener) })`;
    const before = await page!.evaluate(shown);
    expect(before).toEqual({ status: 'idle', q: word, tab: 'idle', words: word, rows: listed.map((row: { id: string }) => row.id) });
    // A request opened from the list keeps them in its address; Back returns to the same list.
    await page!.evaluate(`document.querySelector('[data-area-list] [data-request-opener]').click()`);
    await waitFor(`document.querySelector('[data-request-page]') && new URLSearchParams(location.search).get('request')`, 'the request\'s page');
    expect(await page!.evaluate(`[new URLSearchParams(location.search).get('status'), new URLSearchParams(location.search).get('q')]`)).toEqual(['idle', word]);
    await page!.evaluate('history.back()');
    await waitFor(`!document.querySelector('[data-request-page]') && !new URLSearchParams(location.search).get('request') && document.querySelector('[data-area-list]')`, 'the same list again');
    expect(await page!.evaluate(shown)).toEqual(before);
    // The same address opened again (a reload, a copied link) draws the same list.
    const query = await page!.evaluate('location.search');
    await closePage();
    await openPage(String(query).replace(/^\?source=sample/, ''));
    await waitFor(`document.querySelector('[data-area-list]')`, 'the list');
    expect(await page!.evaluate(shown)).toEqual(before);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('an area with fewer sub focuses opens straight to its list, with no tabs; Other lists its requests with its line and the way to the suggested areas; a link to a sub focus with no card opens its area', async () => {
  try {
    await openPage(`&clock=${encodeURIComponent(PINNED_NOW)}&focus=fa-sync`);
    await waitFor(`document.querySelector('[data-area-content="list"] [data-requests-row]')`, 'Cloud sync’s list');
    expect(await page!.evaluate(`({ tabs: document.querySelectorAll('[data-area-tab]').length, cards: document.querySelectorAll('[data-sub-focus-card]').length, more: !!document.querySelector('[data-more-in-area]'),
      find: document.querySelector('main input[type="search"]').getAttribute('aria-label'), filter: !!document.querySelector('[data-area-filter]') })`))
      .toEqual({ tabs: 0, cards: 0, more: false, find: 'Find a request in Cloud sync', filter: true });
    expect(await page!.evaluate(AREA_ROWS)).toEqual([{ id: 'r3', title: titleOf('r3'), under: 'Oct 17, 7:55 am' }]);
    expect(await page!.evaluate(COLUMN)).toBe('compact');
    // Other: its requests listed directly, its line, and Review suggested areas beside the find box.
    await page!.evaluate(`window.store.getState().goToFocus('other')`);
    await waitFor(`document.querySelector('[data-focus-header] h1')?.textContent === 'Other'`, 'Other');
    const other = SAMPLE_MODEL.requests.filter((request) => request.focusAreaId === 'other' && !request.closed);
    expect(await page!.evaluate(`({ line: document.querySelector('[data-area-goal]').textContent, find: document.querySelector('main input[type="search"]').getAttribute('aria-label'),
      rows: [...document.querySelectorAll('[data-area-list] [data-requests-row]')].map((row) => row.dataset.requestOpener), foot: !!document.querySelector('[data-area-foot]') })`))
      .toEqual({ line: `${other.length} request that fits none of your focus areas.`, find: 'Find in Other', rows: other.map((request) => request.id), foot: false });
    await pressNamed('main a', '^Review suggested areas');
    await waitFor(`new URLSearchParams(location.search).get('view') === 'suggested'`, 'Suggested');
    // An address that names a sub focus the area shows no card for (one request, under More) opens the area, rewritten.
    const small = SAMPLE_MODEL.focusAreas.find((area) => area.id === 'fa-viewer')!.subFocuses!.find((subFocus) => !VIEWER.requests.cards.some((card) => card.subFocus.id === subFocus.id))!;
    await page!.evaluate(`history.pushState(null, '', location.pathname + '?source=sample&focus=fa-viewer&sub=${small.id}'); dispatchEvent(new PopStateEvent('popstate'))`);
    await waitFor(`!new URLSearchParams(location.search).get('sub') && document.querySelector('[data-sub-focus-card]')`, 'Viewer’s cards');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('an area with no requests is one box with one line and one action, which goes to Requests; no tabs, find box, filter or "About this area" around it', async () => {
  try {
    await openPage('&focus=fa-search');
    await waitFor(`document.querySelector('[data-empty-area]')`, 'the empty area box');
    const box = await page!.evaluate(`(() => {
      const empty = document.querySelector('[data-empty-area]');
      return { title: empty.querySelector('[data-slot="empty-title"]').textContent, actions: [...empty.querySelectorAll('a, button')].map((action) => window.nameOf(action)),
        around: ['[data-area-tab]', 'main input[type="search"]', '[data-area-filter]', '[data-about-trigger]', '[data-ticker]', '[data-story-latest]'].filter((selector) => document.querySelector(selector)),
        options: !!document.querySelector('[data-area-options]') };
    })()`);
    expect(box).toEqual({ title: 'No requests in this area yet.', actions: ['Find a request to move here'], around: [], options: true });
    expect(await page!.evaluate(COLUMN)).toBe('compact');
    await pressNamed('[data-empty-area] a', '^Find a request to move here');
    await waitFor(`!new URLSearchParams(location.search).get('focus') && new URLSearchParams(location.search).get('view') === 'requests'`, 'Requests');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

/** Asks for Other beyond the old three-row limit, the first with two quotes (the older first) and asked twice. */
const OTHER_ASKS = Array.from({ length: 6 }, (_, index) => ({
  id: `other-ask-${index}`, title: `Other ask number ${index + 1} that no request covers`, timesAsked: index === 0 ? 2 : 1, latestAt: `11-0${index + 1} 09:3${index}`,
  quotes: [...(index === 0 ? [{ at: '10-28 08:00', quote: 'An older way of asking for it' }] : []), { at: `11-0${index + 1} 09:3${index}`, quote: `Please look at ask ${index + 1} when there is time` }],
}));

it.skipIf(!chromeExecutablePath)('Not started: every ask nobody has started, in its own section under the list, each with the day asked and Copy prompt, which copies the ask\'s newest quote or says how to copy it', async () => {
  try {
    await openPage('&focus=other');
    await page!.evaluate(`window.receive((model) => ({ ...model, otherAsks: ${JSON.stringify(OTHER_ASKS)} }))`);
    await waitFor(`document.querySelectorAll('[data-not-started-ask]').length === ${OTHER_ASKS.length}`, 'every ask');
    const asks = await page!.evaluate(`(() => {
      const section = document.querySelector('[data-not-started-asks]');
      const rows = [...section.querySelectorAll('[data-not-started-ask]')];
      return { heading: section.querySelector('h2').textContent, afterList: !!(document.querySelector('[data-area-content]').compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING),
        first: rows[0].querySelector('h3').textContent, meta: rows[0].querySelector('p').innerText.replace(/\\s+/g, ' ').trim(),
        showMore: [...section.querySelectorAll('button')].some((button) => /^Show \\d+ more/.test(window.nameOf(button))),
        copies: rows.every((row) => [...row.querySelectorAll('button')].some((button) => window.nameOf(button).startsWith('Copy prompt'))) };
    })()`);
    expect(asks).toEqual({ heading: 'Not started', afterList: true, first: OTHER_ASKS[0].title, meta: 'Asked Nov 1 · asked 2× · No request covers it yet', showMore: false, copies: true });
    // Copy prompt copies the owner's own words: the ask's newest quote, not its title or an older quote.
    await pressNamed(`[data-not-started-ask="${OTHER_ASKS[0].id}"] button`, '^Copy prompt');
    await waitFor(`window.copies.length === 1`, 'the copy');
    expect(await page!.evaluate('window.copies')).toEqual([OTHER_ASKS[0].quotes.at(-1)!.quote]);
    // A browser that refuses the clipboard: the row says how to copy it instead, with the reason under Details, heard once.
    await page!.evaluate(`window.clipboardRefuses = 'Write permission denied.'`);
    await pressNamed(`[data-not-started-ask="${OTHER_ASKS[1].id}"] button`, '^Copy prompt');
    const refused = `[...document.querySelectorAll('[data-not-started-ask="${OTHER_ASKS[1].id}"] [role="alert"]')].map((alert) => alert.textContent)`;
    await waitFor(`${refused}.includes('Could not copy. Select the ask to copy it.')`, 'the refused copy’s words');
    expect(await page!.evaluate(refused)).toEqual(['Could not copy. Select the ask to copy it.']);
    expect(await page!.evaluate(`[...document.querySelectorAll('[data-not-started-ask="${OTHER_ASKS[1].id}"] [data-slot="collapsible-fold-trigger"]')].map((trigger) => trigger.textContent)`)).toContain('Details');
    // On an area with cards the section follows the cards and More.
    await page!.evaluate(`window.store.getState().goToFocus('fa-viewer')`);
    await waitFor(`document.querySelector('[data-sub-focus-card]') && document.querySelector('[data-not-started-asks]')`, 'Viewer');
    expect(await page!.evaluate(`!!(document.querySelector('[data-more-in-area]').compareDocumentPosition(document.querySelector('[data-not-started-asks]')) & Node.DOCUMENT_POSITION_FOLLOWING)`)).toBe(true);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('"About this area" opens in place: why it is here (quotes with their times in one right-hand column, or the router\'s evidence a line each), how often and when it was asked, and how many of its requests shipped', async () => {
  try {
    await openPage('&focus=fa-viewer');
    await waitFor(`document.querySelector('[data-about-trigger]')`, 'About this area');
    expect(await page!.evaluate(`[...document.querySelectorAll('[data-area-foot] button')].map((button) => window.nameOf(button))`)).toEqual(['About this area', 'Area options']);
    expect(await page!.evaluate(`!!document.querySelector('[data-about-area]')`)).toBe(false);
    await pressAt('[data-about-trigger]');
    await waitFor(`document.querySelector('[data-about-area]')`, 'the opened part');
    const about = await page!.evaluate(`(() => {
      const part = document.querySelector('[data-about-area]');
      return { headings: [...part.querySelectorAll('h3')].map((heading) => heading.textContent), facts: part.querySelector('[data-about-facts]').innerText.replace(/\\s+/g, ' '),
        times: [...part.querySelectorAll('time[data-slot="quote-time"]')].map((time) => ({ right: Math.round(time.getBoundingClientRect().right), font: getComputedStyle(time).fontFamily.split(',')[0] })) };
    })()`);
    const viewer = SAMPLE_MODEL.focusAreas.find((area) => area.id === 'fa-viewer')!;
    expect({ headings: about.headings, facts: about.facts }).toEqual({ headings: ['Why it’s here'],
      facts: `asked ${viewer.timesAsked}×, last Oct 18 ${VIEWER_SHIPPED.length} shipped` });
    expect({ times: about.times.length, rights: new Set(about.times.map((time: { right: number }) => time.right)).size, font: about.times[0].font }).toEqual({ times: viewer.quotes.length, rights: 1, font: 'ui-monospace' });
    // An area with no quotes and the router's list of quoted prompts: a prompt a line, and what belongs in it.
    await page!.evaluate(`window.receive((model) => ({ ...model, focusAreas: model.focusAreas.map((area) => area.id === 'fa-sync'
      ? { ...area, quotes: [], about: 'Uploads, downloads and the sync health page.', evidence: "'make the sync dependable'; 'stop losing records on restart'; 'show what is still uploading'" } : area) }))`);
    await page!.evaluate(`window.store.getState().goToFocus('fa-sync')`);
    await waitFor(`document.querySelector('[data-focus-header] h1')?.textContent === 'Cloud sync'`, 'Cloud sync');
    await pressAt('[data-about-trigger]');
    await waitFor(`document.querySelector('[data-slot="evidence-lines"]')`, 'the evidence lines');
    expect(await page!.evaluate(`({ lines: [...document.querySelectorAll('[data-slot="evidence-lines"] li')].map((line) => line.textContent), headings: [...document.querySelectorAll('[data-about-area] h3')].map((heading) => heading.textContent) })`))
      .toEqual({ lines: ["'make the sync dependable'", "'stop losing records on restart'", "'show what is still uploading'"], headings: ['Why it’s here', 'What belongs here'] });
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

// A phone draws overlay scrollbars, so the classic scrollbar's run is a 390px desktop window (Windows, Linux), where
// Chrome draws it: the page then has 375px. Below 48rem every control is 44px there too (touch-target-size).
for (const scrollbar of SCROLLBAR_MODES) {
  const where = scrollbar.classic ? 'a 390px desktop window with a classic 15px scrollbar' : 'a 390px touch phone';
  it.skipIf(!chromeExecutablePath)(`an area with cards, a sub focus page and Other fit ${where}: nothing runs past the page's width, the cards stack, and Area options and its rows are 44px or more`, async () => {
    try {
      await openPage(`&focus=fa-viewer${scrollbar.query}`, { width: 390, height: 844, touch: !scrollbar.classic });
      if (scrollbar.classic) expect(await page!.evaluate('document.documentElement.clientWidth')).toBe(375);
      const fits = () => page!.evaluate(`(() => {
        const width = document.documentElement.clientWidth;
        const past = [...document.querySelectorAll('[data-slot="work-shell"] main *')].filter((element) => window.visible(element) && element.getBoundingClientRect().right > width + 0.5)
          .map((element) => element.tagName + ' ' + (element.textContent ?? '').slice(0, 30));
        // Nothing sideways: the content is no wider than the page (a classic scrollbar may come or go as the page grows).
        return { width, fits: document.documentElement.scrollWidth <= width, past: past.slice(0, 5) };
      })()`);
      await waitFor(`document.querySelectorAll('[data-sub-focus-card]').length > 1`, 'the cards');
      const area = await fits();
      console.log(`[focus-area-page] Viewer at 390 with ${scrollbar.label}: ${JSON.stringify(area)}`);
      expect({ fits: area.fits, past: area.past }).toEqual({ fits: true, past: [] });
      // One card a row, as wide as the page's column.
      expect(await page!.evaluate(`new Set([...document.querySelectorAll('[data-sub-focus-card]')].map((card) => Math.round(card.getBoundingClientRect().left))).size`)).toBe(1);
      if (!scrollbar.classic) {
        const small = await page!.evaluate(`[...document.querySelectorAll('[data-slot="work-shell"] main a[href], [data-slot="work-shell"] main button')].filter((element) => window.visible(element) && element.getBoundingClientRect().height < 44).map((element) => window.nameOf(element))`);
        expect(small).toEqual([]);
      }
      await openAreaMenu('Viewer');
      expect(Math.min(...(await readMenu()).items.map((item) => item.height))).toBeGreaterThanOrEqual(44);
      await closeMenu();
      await page!.evaluate(`window.store.getState().showSubFocus(${JSON.stringify(FIRST_CARD.subFocus.id)})`);
      await waitFor(`document.querySelector('[data-sub-focus-page]')`, 'the sub focus page');
      const sub = await fits();
      expect({ fits: sub.fits, past: sub.past }).toEqual({ fits: true, past: [] });
      await page!.evaluate(`window.store.getState().goToFocus('other')`);
      await waitFor(`document.querySelector('[data-focus-header] h1')?.textContent === 'Other'`, 'Other');
      await page!.evaluate(`window.receive((model) => ({ ...model, otherAsks: ${JSON.stringify(OTHER_ASKS)} }))`);
      await waitFor(`document.querySelectorAll('[data-not-started-ask]').length === ${OTHER_ASKS.length}`, 'every ask');
      const other = await fits();
      console.log(`[focus-area-page] Other at 390 with ${scrollbar.label}: ${JSON.stringify(other)}`);
      expect({ fits: other.fits, past: other.past }).toEqual({ fits: true, past: [] });
      expect(fixtureErrors).toEqual([]);
    } finally {
      await closePage();
    }
  }, 60_000);
}

it.skipIf(!chromeExecutablePath)('Back from a request opened from an area\'s row gives focus back to that request\'s row, also when the request finished while its page was open', async () => {
  try {
    await openPage(`&focus=fa-viewer&tab=${ALL_REQUESTS}`);
    await waitFor(`document.querySelector('[data-area-list] [data-request-opener="r1"]')`, 'r1 on All requests');
    await page!.evaluate(`document.querySelector('[data-area-list] [data-request-opener="r1"]').focus()`);
    await press('Enter');
    await waitFor(`document.querySelector('[data-request-page]') && document.activeElement === document.querySelector('main h1')`, 'r1’s page, its heading focused');
    // The sample's own demo change: the wireframe agent finishes, and the request waits for your check.
    await page!.evaluate(`window.store.getState().updateSampleRequest('r1', (request) => ({ ...request, state: 'needs-check', stage: 'Reviewing',
      progress: { ...request.progress, percent: 100, readings: 4, reviewedAt: '2:04 pm', history: [30, 55, 70, 100] }, estimate: null,
      next: { who: 'human', text: 'Check the wireframe against the spec' }, activityWord: '' }))`);
    await waitFor(`document.querySelector('[data-lead-box="check"]')`, 'r1’s page drawn as done, not checked');
    await page!.evaluate('history.back()');
    await waitFor(`!document.querySelector('[data-request-page]') && document.querySelector('[data-area-list] [data-request-opener="r1"][data-requests-row="needs-check"]')`, 'the list, r1 drawn as done, not checked');
    expect(await page!.evaluate(`({ opener: document.activeElement?.dataset.requestOpener ?? null, inList: !!document.activeElement?.closest('[data-area-list]'), body: document.activeElement === document.body })`))
      .toEqual({ opener: 'r1', inList: true, body: false });
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

/**
 * A live state change, as the feed sends one: r1, working, finishes and waits for your check (its record changed, the
 * model's first change), and two requests that need you arrive in Viewer, in no sub focus: r10 (your move, the newest
 * start) and r11 (to check). On home r10 takes the lead card from r5; on Viewer's page r1's card stops working and the two
 * arrivals join More.
 */
const R1_FINISHES_AND_TWO_ARRIVE = `window.receive((model) => {
  const like = (id) => model.requests.find((request) => request.id === id);
  return { ...model, requests: [...model.requests.map((request) => request.id === 'r1'
    ? { ...request, contentFingerprint: request.contentFingerprint + '-finished', state: 'needs-check', stage: 'Reviewing', runningLive: undefined,
        progress: { ...request.progress, percent: 100, readings: request.progress.readings + 1, history: [...(request.progress.history ?? []), 100] }, estimate: null,
        next: { who: 'human', text: 'Check the wireframe against the spec' }, activityWord: '' } : request),
    { ...like('r5'), id: 'r10', contentFingerprint: 'r10-arrived', title: 'Choose the viewer’s first-run layout', focusAreaId: 'fa-viewer', startedAt: 'Oct 20, 2:05 pm', startedAtIso: '2026-10-20T14:05:00-07:00' },
    { ...like('r3'), id: 'r11', contentFingerprint: 'r11-arrived', title: 'Check the viewer’s empty states', focusAreaId: 'fa-viewer', startedAt: 'Oct 20, 1:40 pm', startedAtIso: '2026-10-20T13:40:00-07:00' }] };
})`;
/** The visible solid orange buttons in the main column. */
const ORANGE_BUTTONS = `[...document.querySelectorAll('[data-slot="work-shell"] main [data-slot="button"][data-variant="default"]')].filter(window.visible).map((button) => window.nameOf(button))`;

// Rule 8 (at most two moving things per view): home and an area's page take a live state change at once. Neither has a
// ticker or a riffle since design pass Phase 8 (an area's rows say their state in still words), so nothing moves at all.
for (const motion of ['allowed', 'reduced'] as const) {
  for (const where of [{ name: 'home', query: '' }, { name: 'the Viewer area’s page', query: '&focus=fa-viewer' }]) {
    it.skipIf(!chromeExecutablePath)(`on ${where.name} a live state change moves nothing (rule 8), with motion ${motion}`, async () => {
      try {
        await openPage(where.query, { width: 1440, height: 900 }, { reducedMotion: motion === 'reduced' });
        expect(await page!.evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)).toBe(motion === 'reduced');
        await waitFor(where.query ? `document.querySelector('[data-sub-focus-card]')` : `document.querySelector('[data-request-opener="r1"]')`, 'the page');
        await settleAnimations();
        const leadOpens = `document.querySelector('[data-lead-card] a[data-request-opener]')?.dataset.requestOpener ?? null`;
        if (!where.query) expect([await page!.evaluate(ORANGE_BUTTONS), await page!.evaluate(leadOpens)]).toEqual([['Open request'], 'r5']);
        await page!.evaluate(R1_FINISHES_AND_TWO_ARRIVE);
        // Each moving thing; past the 4 s the "just updated" mark lasts (the store's FRESHLY_UPDATED_FOR_MS), so its end is counted too.
        const seen: string[][] = await page!.evaluate('window.movingThingsOver(4500)');
        const everything = [...new Set(seen.flat())];
        console.log(`[focus-area-page] ${where.name} during a state change, motion ${motion}: ${JSON.stringify(everything)}`);
        expect({ where: where.name, moving: everything }).toEqual({ where: where.name, moving: [] });
        if (!where.query) expect([await page!.evaluate(ORANGE_BUTTONS), await page!.evaluate(leadOpens)]).toEqual([['Open request'], 'r10']);
        // The change happened: on Viewer's page the first card is no longer working, and More counts the two arrivals.
        if (where.query) {
          expect(await page!.evaluate(`document.querySelector('[data-sub-focus-card="${FIRST_CARD.subFocus.id}"] [data-sub-focus-working]')`)).toBe(null);
          await waitFor(`document.querySelector('[data-more-in-area]').innerText.includes('${VIEWER.requests.more.length + 2} requests')`, 'More with the two arrivals');
        }
        expect(fixtureErrors).toEqual([]);
      } finally {
        await closePage();
      }
    }, 60_000);
  }
}

// Phase 6 fix V3: every time from the one formatter, from the recorded instant, the date-and-time join in the reader's words.
it.skipIf(!chromeExecutablePath)('in French and in Korean no time on an area\'s rows or on a request\'s page carries an English word, whether the model has its instant or only English words', async () => {
  try {
    await openPage(`&clock=${encodeURIComponent(PINNED_NOW)}&focus=fa-viewer&tab=${ALL_REQUESTS}`);
    expect(await page!.evaluate('new Date().toISOString()')).toBe(new Date(PINNED_NOW).toISOString());
    // r1 as this build's mapper writes it in a browser that joins en-US with "at": English words beside each instant. The
    // words are a minute behind the instant here, so a screen that printed the words instead would show the wrong minute.
    // r3 as a fixture or an older model carries it: English words only, which the one formatter says in the reader's words.
    await page!.evaluate(`window.receive((model) => ({ ...model, requests: model.requests.map((request) => request.id === 'r1' ? { ...request,
        startedAt: 'Oct 20 at 1:16 pm', startedAtIso: '2026-10-20T13:17:00-07:00',
        conversations: request.conversations.map((conversation, index) => ({ ...conversation, at: 'Oct 20 at 1:' + (16 + index * 8) + ' pm', atIso: '2026-10-20T13:' + (17 + index * 8) + ':00-07:00' })) }
      : request.id === 'r3' ? { ...request, focusAreaId: 'fa-viewer', startedAt: 'Oct 17 at 7:55 am', startedAtIso: undefined } : request) }))`);
    await waitFor(`document.querySelector('[data-area-list] [data-request-opener="r1"]') && document.querySelector('[data-area-list] [data-request-opener="r3"]')`, 'both rows');
    // French reads a 24-hour clock with two-digit hours ("07:55"), as tests/ui-display-time.test.ts holds it.
    const expected = { fr: { start: '20 oct., 13:17', words: '17 oct., 07:55', conversations: ['20 oct., 13:17', '20 oct., 13:25'] },
      ko: { start: '10월 20일 오후 1:17', words: '10월 17일 오전 7:55', conversations: ['10월 20일 오후 1:17', '10월 20일 오후 1:25'] } } as const;
    for (const locale of ['fr', 'ko'] as const) {
      await page!.evaluate(`window.setLocale(${JSON.stringify(locale)})`);
      await page!.settle();
      const rows = await page!.evaluate(`(() => { const under = (id) => document.querySelector('[data-area-list] [data-request-opener="' + id + '"] [data-row-under]').textContent;
        return { start: under('r1'), words: under('r3') }; })()`);
      // r1's page (design pass Phase 9): when it started, among its details, then its sessions' times on its Conversation.
      await page!.evaluate(`document.querySelector('[data-area-list] [data-request-opener="r1"]').click()`);
      await waitFor(`document.querySelector('[data-request-facts]')`, 'r1’s page');
      const facts: string[] = await page!.evaluate(`[...document.querySelectorAll('[data-request-facts] dd')].map((value) => value.textContent)`);
      await page!.evaluate(`document.querySelector('[data-request-door=${JSON.stringify(requestPart('conversation'))}]').click()`);
      await waitFor(`document.querySelector('[data-request-part=${JSON.stringify(requestPart('conversation'))}]')`, 'r1’s Conversation');
      await page!.evaluate(`document.querySelector('[data-untitled-sessions]')?.click()`);
      await waitFor(`document.querySelectorAll('[data-request-part=${JSON.stringify(requestPart('conversation'))}] time').length >= 2`, 'the sessions’ times');
      const onItsPage = { facts: facts.find((value) => value.includes(expected[locale].start)) ?? facts.join(' | '),
        times: await page!.evaluate(`[...document.querySelectorAll('[data-request-part=${JSON.stringify(requestPart('conversation'))}] time')].map((time) => time.textContent)`) as string[] };
      // Back to the request, then to the area's list it was opened from.
      await page!.evaluate('history.back()');
      await waitFor(`document.querySelector('[data-request-part="request"]')`, 'r1’s page again');
      await page!.evaluate('history.back()');
      await waitFor(`document.querySelector('[data-area-list] [data-request-opener="r1"]')`, 'the area’s list again');
      console.log(`[focus-area-page] times in ${locale}: ${JSON.stringify({ rows, onItsPage })}`);
      expect({ start: rows.start, words: rows.words, conversations: onItsPage.times }).toEqual({ start: expected[locale].start, words: expected[locale].words, conversations: expected[locale].conversations });
      expect(onItsPage.facts).toContain(expected[locale].start);
      for (const text of [rows.start, rows.words, onItsPage.facts ?? '', ...onItsPage.times]) expect({ text, english: ENGLISH_TIME_WORDS.test(text) }).toEqual({ text, english: false });
    }
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('Area options: the foot\'s text button of 36px or more (44px on touch), rows under small labels, Move up and Move down saying where the area sits in the saved order, Mark done last with where it goes and its Undo; the change bar shows each saved change on one row with an outlined Undo', async () => {
  try {
    await openPage('&focus=fa-sync');
    await waitFor(`document.querySelector('[data-area-options]')`, 'Area options');
    const trigger = await page!.evaluate(`window.boxOf(document.querySelector('[data-area-options]'))`);
    console.log(`[focus-area-page] Area options at 1440: ${trigger.width}×${trigger.height}px`);
    // Codex's text button (\`.textbtn\`), the link button's 36px at desktop; the phone test below holds it to 44px.
    expect(trigger.height).toBeGreaterThanOrEqual(36);
    expect(await page!.evaluate(`window.nameOf(document.querySelector('[data-area-options]'))`)).toBe('Area options');
    expect(await savedOrder()).toEqual(['fa-viewer', 'fa-sync', 'fa-search', 'fa-behavior']);
    await openAreaMenu('Cloud sync');
    const menu = await readMenu();
    console.log(`[focus-area-page] the area menu: ${JSON.stringify(menu)}`);
    expect(menu.labels).toEqual(['Name and goal', 'Order', 'Organise', 'Finish']);
    expect(menu.items.map(({ name, hint }) => ({ name, hint }))).toEqual([
      { name: 'Rename', hint: null }, { name: 'Edit goal', hint: null },
      { name: 'Move up', hint: '2 of 4' }, { name: 'Move down', hint: '2 of 4' },
      { name: 'Merge into…', hint: null }, { name: 'Share…', hint: null },
      { name: 'Mark doneMoves it to Past focus. You can undo this right after.', hint: null },
    ]);
    // 44px rows on a desktop pointer too (page-03's area decision, the menu primitive's `lg` rows; Phase 6 verify V1: they
    // were 42.5px), and on touch (the 390 test below).
    expect(Math.min(...menu.items.map((item) => item.height))).toBeGreaterThanOrEqual(44);
    // Move down saves at once: the saved order changes, the change bar says so on one row with an outlined Undo.
    await pressNamed('[role="menuitem"]', '^Move down');
    await waitFor(`document.querySelector('[data-change-bar="saved"]')`, 'the saved change');
    expect(await savedOrder()).toEqual(['fa-viewer', 'fa-search', 'fa-sync', 'fa-behavior']);
    const bar = await page!.evaluate(`(() => {
      const bar = document.querySelector('[data-change-bar="saved"]');
      const undo = [...bar.querySelectorAll('button')].find((button) => window.nameOf(button) === 'Undo');
      const lines = new Set([...bar.children].map((child) => Math.round(child.getBoundingClientRect().top)));
      return { rows: document.querySelectorAll('[data-change-bar]').length, undo: undo?.dataset.variant ?? null, oneRow: Math.abs(undo.getBoundingClientRect().top + undo.getBoundingClientRect().height / 2 - (bar.getBoundingClientRect().top + bar.getBoundingClientRect().height / 2)) < 2, text: bar.innerText.replace(/\\s+/g, ' ') };
    })()`);
    console.log(`[focus-area-page] the change bar: ${JSON.stringify(bar)}`);
    expect({ rows: bar.rows, undo: bar.undo, oneRow: bar.oneRow }).toEqual({ rows: 1, undo: 'outline', oneRow: true });
    await openAreaMenu('Cloud sync');
    expect((await readMenu()).items.filter((item) => item.name.startsWith('Move')).map((item) => item.hint)).toEqual(['3 of 4', '3 of 4']);
    await closeMenu();
    await pressNamed('[data-change-bar="saved"] button', '^Undo$');
    await waitFor(`JSON.stringify(window.model().focusAreas.filter((area) => area.status === 'kept').map((area) => area.id)) === JSON.stringify(['fa-viewer', 'fa-sync', 'fa-search', 'fa-behavior'])`, 'the order put back');
    // Mark done: the area goes to Past focus, the header says Done, the bar offers Undo, and Undo brings it back.
    await openAreaMenu('Cloud sync');
    await pressAt('[role="menuitem"][data-mark-done]');
    await waitFor(`window.model().focusAreas.find((area) => area.id === 'fa-sync').status === 'done'`, 'the area marked done');
    await waitFor(`document.querySelector('[data-change-bar="saved"]')`, 'the saved change');
    expect(await page!.evaluate(`[...document.querySelectorAll('[data-focus-header] [data-slot="badge"]')].map((badge) => badge.textContent)`)).toContain('Done');
    await openAreaMenu('Cloud sync');
    const done = await readMenu();
    expect(done.items.at(-1)!.name).toBe('Back in focus');
    expect(done.items.some((item) => item.name.startsWith('Move'))).toBe(false);
    await closeMenu();
    // Focus areas, whose Current tab the area has left, says why and offers the same Undo (it did when its board was on
    // the home page; Phase 6 quality review, finding 2).
    await page!.evaluate(`window.store.getState().goToPage('focus')`);
    await waitFor(`new URLSearchParams(location.search).get('view') === 'focus' && document.getElementById('focus-areas') && document.querySelector('[data-change-bar="saved"]')`, 'the change on Focus areas');
    expect(await page!.evaluate(`document.querySelector('[data-change-bar="saved"] p').textContent`)).toBe('Marked “Cloud sync” done.');
    await pressNamed('[data-change-bar="saved"] button', '^Undo$');
    await waitFor(`window.model().focusAreas.find((area) => area.id === 'fa-sync').status === 'kept'`, 'the area back in focus');
    expect(await savedOrder()).toEqual(['fa-viewer', 'fa-sync', 'fa-search', 'fa-behavior']);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

/** The change bar's failed row, as drawn: its words, role, Details and Try again. */
const failedRow = () => page!.evaluate(`(() => {
  const bar = document.querySelector('[data-change-bar="failed"]');
  if (!bar) return null;
  const tryAgain = [...bar.querySelectorAll('button')].find((button) => window.nameOf(button) === 'Try again');
  return { rows: document.querySelectorAll('[data-change-bar]').length, role: bar.getAttribute('role'), words: bar.querySelector('p').textContent,
    details: !!bar.querySelector('[data-slot="collapsible-fold-trigger"], details, [data-slot="collapsible-trigger"]'), tryAgain: tryAgain?.dataset.variant ?? null };
})()`);
/** The sample refuses saves while its address names `focus-saves-fail` (read on every save), and takes them otherwise. */
const savesRefused = (refused: boolean, focus: string) => page!.evaluate(`history.replaceState(null, '', location.pathname + '?source=sample&focus=${focus}${refused ? sampleState('focus-saves-fail') : ''}')`);

// Phase 6 fix Q-M3 (the old test passed with a Try again that did nothing) and Q-M1 (the row names the change).
it.skipIf(!chromeExecutablePath)('a change that is not saved has the change bar’s matching row: it names the change, the reason under Details and an outlined Try again that sends that same change once more, refused again or saved', async () => {
  try {
    await openPage(`${sampleState('focus-saves-fail')}&focus=fa-sync`);
    await page!.evaluate('window.countSaves()');
    await openAreaMenu('Cloud sync');
    await pressNamed('[role="menuitem"]', '^Move down');
    await waitFor(`document.querySelector('[data-change-bar="failed"]')`, 'the failed change');
    const refused = { rows: 1, role: 'alert', words: 'Not saved: Changed the order of your focus areas.', details: true, tryAgain: 'outline' };
    expect(await failedRow()).toEqual(refused);
    expect(await page!.evaluate('window.saves')).toEqual(['reorder']);
    // Try again sends the move once more: refused again, the same one row.
    await pressNamed('[data-change-bar="failed"] button', '^Try again$');
    await waitFor(`window.saves.length === 2 && !window.store.getState().focus.saving`, 'the second try to answer');
    expect(await page!.evaluate('window.saves')).toEqual(['reorder', 'reorder']);
    expect(await failedRow()).toEqual(refused);
    expect(await savedOrder()).toEqual(['fa-viewer', 'fa-sync', 'fa-search', 'fa-behavior']);
    // The worker takes saves again: Try again sends it once more and it is saved, with its saved row and Undo.
    await savesRefused(false, 'fa-sync');
    await pressNamed('[data-change-bar="failed"] button', '^Try again$');
    await waitFor(`document.querySelector('[data-change-bar="saved"]') && !document.querySelector('[data-change-bar="failed"]')`, 'the move saved');
    expect(await page!.evaluate('window.saves')).toEqual(['reorder', 'reorder', 'reorder']);
    expect(await savedOrder()).toEqual(['fa-viewer', 'fa-search', 'fa-sync', 'fa-behavior']);
    expect(await page!.evaluate(`document.querySelector('[data-change-bar="saved"] p').textContent`)).toBe('Changed the order of your focus areas.');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

// Phase 6 fix V5 (a dialog showed an earlier change's failure) and Q-M1 (a cancelled rename stayed on Try again).
it.skipIf(!chromeExecutablePath)('an edit dialog shows only its own save’s failure and stays open; cancelled, it leaves nothing that a Try again would save', async () => {
  try {
    await openPage(`${sampleState('focus-saves-fail')}&focus=fa-sync`);
    await page!.evaluate('window.countSaves()');
    // A failure from before: Mark done, refused.
    await openAreaMenu('Cloud sync');
    await pressAt('[role="menuitem"][data-mark-done]');
    await waitFor(`document.querySelector('[data-change-bar="failed"]')`, 'the failed Mark done');
    expect((await failedRow())?.words).toBe('Not saved: Marked “Cloud sync” done.');
    // The Rename dialog opens without it.
    await openAreaMenu('Cloud sync');
    await pressNamed('[role="menuitem"]', '^Rename$');
    await waitFor(`document.querySelector('[role="dialog"] input')`, 'the Rename dialog');
    expect(await page!.evaluate(`!!document.querySelector('[role="dialog"] [data-dialog-save-failure]')`)).toBe(false);
    // Its own save, refused: the dialog says so and stays open; the page's bar offers nothing for it.
    await page!.evaluate(`window.typeInto(document.querySelector('[role="dialog"] input'), 'Cloud sync everywhere')`);
    await pressNamed('[role="dialog"] button', '^Save name$');
    await waitFor(`document.querySelector('[role="dialog"] [data-dialog-save-failure]')`, 'the dialog’s failure line');
    expect(await page!.evaluate(`document.querySelector('[role="dialog"] [data-dialog-save-failure] p').textContent`)).toBe('This change was not saved.');
    expect(await page!.evaluate(`!!document.querySelector('[role="dialog"] input')`)).toBe(true);
    expect(await page!.evaluate(`!!document.querySelector('[data-change-bar="failed"]')`)).toBe(false);
    // Cancel, and discard the typed name: no Try again is left anywhere, and no rename is ever sent again.
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Cancel$');
    await waitFor(`[...document.querySelectorAll('[role="dialog"] button')].some((button) => window.nameOf(button) === 'Discard')`, 'the discard question');
    await pressNamed('[role="dialog"] button', '^Discard$');
    await waitFor(`!document.querySelector('[role="dialog"]')`, 'the dialog to close');
    await savesRefused(false, 'fa-sync');
    expect(await page!.evaluate(`[...document.querySelectorAll('button')].filter((button) => window.nameOf(button) === 'Try again').length`)).toBe(0);
    expect(await page!.evaluate(`window.store.getState().focus.failed`)).toBeNull();
    expect(await page!.evaluate('window.saves')).toEqual(['done', 'rename']);
    expect(await page!.evaluate(`window.model().focusAreas.find((area) => area.id === 'fa-sync').name`)).toBe('Cloud sync');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

// Phase 6 fix Q-M1: a failed attempt belongs to the screen that made it, a request's page included (design pass Phase 9).
it.skipIf(!chromeExecutablePath)('a move a request\'s page could not save is offered on that page, named, and never on the area\'s page it was opened from', async () => {
  try {
    await openPage(`${sampleState('focus-saves-fail')}&focus=fa-sync`);
    await page!.evaluate(`window.store.getState().openRequestPage(window.model().requests.find((request) => request.id === 'r3'))`);
    await waitFor(`[...document.querySelectorAll('[data-request-page] button')].some((button) => window.nameOf(button).startsWith('Move to'))`, 'Move to a focus area');
    await pressNamed('[data-request-page] button', '^Move to');
    await waitFor(`document.querySelector('[data-slot="command-input"]')`, 'the search field');
    await page!.send('Input.insertText', { text: 'Viewer' });
    await waitFor(`[...document.querySelectorAll('[data-slot="command-item"]')].map((item) => item.textContent).join('|') === 'Viewer'`, 'the list narrowed to Viewer');
    await page!.evaluate(`document.querySelector('[data-slot="command-item"]').click()`);
    await waitFor(`document.querySelector('[data-request-page] [data-change-bar="failed"]')`, 'the request page’s failed row');
    const bars = await page!.evaluate(`[...document.querySelectorAll('[data-change-bar="failed"]')].map((bar) => ({ onRequestPage: !!bar.closest('[data-request-page]'), words: bar.querySelector('p').textContent }))`);
    expect(bars).toEqual([{ onRequestPage: true, words: 'Not saved: Moved “Move embeddings into their own table” to Viewer.' }]);
    // Back on the area's page, nothing offers to try that move again.
    await page!.evaluate('history.back()');
    await waitFor(`!document.querySelector('[data-request-page]') && document.querySelector('[data-focus-header] h1')?.textContent === 'Cloud sync'`, 'the Cloud sync page again');
    expect(await page!.evaluate(`document.querySelectorAll('[data-change-bar="failed"]').length`)).toBe(0);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

// Phase 6 fix Q-M1: a failed attempt belongs to the screen that made it.
it.skipIf(!chromeExecutablePath)('a change not saved on one area’s page is not offered on another area’s page, and is gone when its own page is opened again', async () => {
  try {
    await openPage(`${sampleState('focus-saves-fail')}&focus=fa-sync`);
    await page!.evaluate('window.countSaves()');
    await openAreaMenu('Cloud sync');
    await pressAt('[role="menuitem"][data-mark-done]');
    await waitFor(`document.querySelector('[data-change-bar="failed"]')`, 'the failed Mark done');
    expect(await failedRow()).toEqual({ rows: 1, role: 'alert', words: 'Not saved: Marked “Cloud sync” done.', details: true, tryAgain: 'outline' });
    // Another area's page: nothing to try again there.
    await page!.evaluate(`window.store.getState().goToFocus('fa-viewer')`);
    await waitFor(`document.querySelector('[data-focus-header] h1')?.textContent === 'Viewer'`, 'the Viewer page');
    expect(await failedRow()).toBeNull();
    expect(await page!.evaluate(`[...document.querySelectorAll('button')].some((button) => window.nameOf(button) === 'Try again')`)).toBe(false);
    // Back on Cloud sync, with saves taken again: the failure was left behind with the page, and nothing was sent.
    await savesRefused(false, 'fa-viewer');
    await page!.evaluate(`window.store.getState().goToFocus('fa-sync')`);
    await waitFor(`document.querySelector('[data-focus-header] h1')?.textContent === 'Cloud sync'`, 'the Cloud sync page');
    expect(await failedRow()).toBeNull();
    expect(await page!.evaluate('window.saves')).toEqual(['done']);
    expect(await page!.evaluate(`window.model().focusAreas.find((area) => area.id === 'fa-sync').status`)).toBe('kept');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('the area dialogs: Save says what it saves, beside Cancel, with a helper line and the worker’s limit; Save waits with its reason said (a new name; a name; Merge until an area is chosen) and a press then saves nothing', async () => {
  try {
    await openPage('&focus=fa-sync');
    await page!.evaluate('window.countSaves()');
    await openAreaMenu('Cloud sync');
    await pressNamed('[role="menuitem"]', '^Rename$');
    await waitFor(`document.querySelector('[role="dialog"] input')`, 'the Rename dialog');
    const dialog = () => page!.evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const footer = dialog.querySelector('[data-slot="dialog-footer"]');
      const save = [...footer.querySelectorAll('button')].at(-1);
      const reason = save.getAttribute('aria-describedby') ? document.getElementById(save.getAttribute('aria-describedby'))?.textContent ?? null : null;
      const field = dialog.querySelector('input, [data-slot="select-trigger"]');
      const close = dialog.querySelector('[data-slot="dialog-close"]');
      return { footer: [...footer.querySelectorAll('button')].map((button) => window.nameOf(button)), waits: save.getAttribute('aria-disabled'), reason,
        helper: dialog.querySelector('[data-slot="field-helper-text"]')?.textContent ?? null, count: dialog.querySelector('[data-slot="field-count"]')?.textContent ?? null,
        // Layout sizes: the dialog opens with a short zoom, and a box read mid-zoom is scaled down.
        field: field.offsetHeight, close: Math.min(close.offsetWidth, close.offsetHeight) };
    })()`);
    const rename = await dialog();
    console.log(`[focus-area-page] Rename: ${JSON.stringify(rename)}`);
    // It opens on the area's own name: Save waits for a new one (the same name would only make it the owner's).
    expect({ footer: rename.footer, waits: rename.waits, reason: rename.reason, helper: rename.helper })
      .toEqual({ footer: ['Cancel', 'Save name'], waits: 'true', reason: 'Save waits for a new name.', helper: 'Shown in Focus areas and on every request in this area.' });
    expect(rename.count).toContain('80');
    expect(Math.min(rename.field, rename.close)).toBeGreaterThanOrEqual(44);
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Save name$');
    expect(await page!.evaluate(`({ saves: window.saves, bar: !!document.querySelector('[data-change-bar]'), open: !!document.querySelector('[role="dialog"] input') })`)).toEqual({ saves: [], bar: false, open: true });
    // A new name: Save no longer waits.
    await page!.evaluate(`window.typeInto(document.querySelector('[role="dialog"] input'), 'Cloud sync everywhere')`);
    await page!.settle();
    expect(await dialog()).toMatchObject({ waits: null, reason: null });
    // An empty name: Save waits, and says for what beside it (G16); pressing it saves nothing.
    await page!.evaluate(`window.typeInto(document.querySelector('[role="dialog"] input'), '')`);
    await page!.settle();
    expect(await dialog()).toMatchObject({ waits: 'true', reason: 'Save waits for a name.' });
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Save name$');
    expect(await page!.evaluate(`!!document.querySelector('[data-change-bar]') || window.model().focusAreas.find((area) => area.id === 'fa-sync').name !== 'Cloud sync'`)).toBe(false);
    // Put the words back (no discard question), then Cancel closes the dialog.
    await page!.evaluate(`window.typeInto(document.querySelector('[role="dialog"] input'), 'Cloud sync')`);
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Cancel$');
    await waitFor(`!document.querySelector('[role="dialog"]')`, 'the Rename dialog to close');
    // Merge: Save ("Merge") waits until an area is chosen, and says so.
    await openAreaMenu('Cloud sync');
    await pressNamed('[role="menuitem"]', '^Merge into');
    await waitFor(`document.querySelector('[role="dialog"] [data-slot="select-trigger"]')`, 'the Merge dialog');
    const merge = await dialog();
    console.log(`[focus-area-page] Merge: ${JSON.stringify(merge)}`);
    expect({ footer: merge.footer, waits: merge.waits, reason: merge.reason }).toEqual({ footer: ['Cancel', 'Merge'], waits: 'true', reason: 'Save waits until you choose the area to merge into.' });
    expect(Math.min(merge.field, merge.close)).toBeGreaterThanOrEqual(44);
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Merge$');
    expect(await page!.evaluate(`!!document.querySelector('[data-change-bar]') || !!window.model().focusAreas.find((area) => area.id === 'fa-sync').mergedInto`)).toBe(false);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

// Phase 6 fix Q-M3 (Enter to save had no test) and Q-L1 (an input method's Enter saved mid-word).
it.skipIf(!chromeExecutablePath)('Enter saves the Rename and Edit goal dialogs, except the Enter that picks a word while an input method composes it', async () => {
  try {
    await openPage('&focus=fa-sync');
    await page!.evaluate('window.countSaves()');
    await openAreaMenu('Cloud sync');
    await pressNamed('[role="menuitem"]', '^Rename$');
    await waitFor(`document.querySelector('[role="dialog"] input')`, 'the Rename dialog');
    await page!.evaluate(`(() => { const field = document.querySelector('[role="dialog"] input'); field.focus(); window.typeInto(field, 'Cloud sync everywhere'); })()`);
    // The Enter that confirms a candidate while Chinese or Korean is composed (KeyboardEvent.isComposing): nothing saves.
    await page!.evaluate(`document.querySelector('[role="dialog"] input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, bubbles: true, cancelable: true }))`);
    await page!.settle();
    expect(await page!.evaluate('window.saves')).toEqual([]);
    expect(await page!.evaluate(`!!document.querySelector('[role="dialog"] input')`)).toBe(true);
    // A plain Enter saves the name and closes the dialog; the bar says what changed.
    await press('Enter');
    await waitFor(`!document.querySelector('[role="dialog"]') && document.querySelector('[data-change-bar="saved"]')`, 'the name saved');
    expect(await page!.evaluate('window.saves')).toEqual(['rename']);
    expect(await page!.evaluate(`window.model().focusAreas.find((area) => area.id === 'fa-sync').name`)).toBe('Cloud sync everywhere');
    expect(await page!.evaluate(`document.querySelector('[data-change-bar="saved"] p').textContent`)).toBe('Renamed “Cloud sync” to “Cloud sync everywhere”.');
    // Edit goal: Enter saves the goal too.
    await openAreaMenu('Cloud sync everywhere');
    await pressNamed('[role="menuitem"]', '^Edit goal$');
    await waitFor(`document.querySelector('[role="dialog"] input')`, 'the Edit goal dialog');
    await page!.evaluate(`(() => { const field = document.querySelector('[role="dialog"] input'); field.focus(); window.typeInto(field, 'Every record syncs, and says when.'); })()`);
    await press('Enter');
    await waitFor(`!document.querySelector('[role="dialog"]') && window.saves.length === 2`, 'the goal saved');
    expect(await page!.evaluate(`window.model().focusAreas.find((area) => area.id === 'fa-sync').goal`)).toBe('Every record syncs, and says when.');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('sharing: the dialog says what goes on the page and what stays here in two columns, Cancel beside its one orange; the shared mark counts the comments, and they and the labelled comment box sit in the dialog’s one scroll', async () => {
  try {
    await openPage(`${sampleState('area-shared')}&focus=fa-sync`);
    await openAreaMenu('Cloud sync');
    await pressNamed('[role="menuitem"]', '^Share…$');
    await waitFor(`document.querySelector('[role="dialog"] [data-share-columns]')`, 'the share dialog');
    const columns = await page!.evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const sections = [...dialog.querySelectorAll('[data-share-columns] > section')];
      const [first, second] = sections.map((section) => section.getBoundingClientRect());
      return { headings: sections.map((section) => section.querySelector('h3').textContent), sideBySide: Math.abs(first.top - second.top) < 1 && second.left >= first.right,
        items: sections.map((section) => [...section.querySelectorAll('li')].map((item) => item.textContent)),
        footer: [...dialog.querySelectorAll('[data-slot="dialog-footer"] button')].map((button) => window.nameOf(button)),
        orange: [...dialog.querySelectorAll('[data-slot="button"][data-variant="default"]')].map((button) => window.nameOf(button)) };
    })()`);
    expect(columns).toEqual({
      headings: ['On the page', 'Stays here'], sideBySide: true,
      items: [['This area’s requests', 'Where each one stands', 'What is next'], ['Your own words and prompts', 'Transcripts and files', 'Machine names', 'Your other areas and Other']],
      footer: ['Cancel', 'Share this area'], orange: ['Share this area'],
    });
    await pressNamed('[role="dialog"] [data-slot="dialog-footer"] button', '^Cancel$');
    await waitFor(`!document.querySelector('[role="dialog"]')`, 'the share dialog to close');
    // The shared area: its mark counts the comments on its page, as does the Sharing row under About this area.
    await page!.evaluate(`window.store.getState().goToFocus('fa-viewer')`);
    await waitFor(`document.querySelector('[data-shared-mark]')?.textContent.includes('2 comments')`, 'the comment count on the shared mark');
    await pressAt('[data-about-trigger]');
    await waitFor(`document.querySelector('[data-sharing-fold] [data-slot="fold-trigger-count"]')`, 'the Sharing row');
    expect(await page!.evaluate(`({ mark: document.querySelector('[data-shared-mark]').textContent, name: document.querySelector('[data-shared-mark]').getAttribute('aria-label'),
      fold: document.querySelector('[data-sharing-fold] [data-slot="fold-trigger-count"]')?.textContent ?? null })`))
      // One sentence in both places, "Shared · {comments}" (Phase 6 fix AP-L10: the mark and the row joined two words).
      .toEqual({ mark: 'Shared · 2 comments', name: 'Shared by link: open sharing', fold: 'Shared · 2 comments' });
    await pressAt('[data-shared-mark]');
    await waitFor(`document.querySelectorAll('[role="dialog"] [data-share-comments] li').length === 2`, 'the comments in the dialog');
    const comments = await page!.evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const box = dialog.querySelector('textarea');
      const label = box && dialog.querySelector('label[for="' + CSS.escape(box.id) + '"]');
      // Every box in the dialog that scrolls its own content: only the dialog itself may.
      const scrollers = [dialog, ...dialog.querySelectorAll('*')].filter((element) => {
        const style = getComputedStyle(element);
        return ['auto', 'scroll'].includes(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
      }).map((element) => element === dialog ? 'dialog' : element.tagName + (element.dataset.shareComments !== undefined ? '[data-share-comments]' : ''));
      const list = dialog.querySelector('[data-share-comments]');
      return { label: label?.textContent ?? null, labelShown: !!label && window.visible(label), listScrolls: ['auto', 'scroll'].includes(getComputedStyle(list).overflowY), scrollers };
    })()`);
    console.log(`[focus-area-page] the shared dialog: ${JSON.stringify(comments)}`);
    expect({ label: comments.label, labelShown: comments.labelShown, listScrolls: comments.listScrolls }).toEqual({ label: 'Answer as yourself', labelShown: true, listScrolls: false });
    expect(comments.scrollers.filter((name: string) => name !== 'dialog')).toEqual([]);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

/** The sharing sample answers its comments read from the address on every call (sample-source.ts sampleShareAnswer). */
const commentsReadable = (readable: boolean) => page!.evaluate(`history.replaceState(null, '', location.pathname + '?source=sample&focus=fa-viewer${sampleState(readable ? 'area-shared' : 'share-comments-unreadable')}')`);

// Phase 6 fix Q-L2 (it spoke of comments shown when none were), Q-M3 (Try again passed if it read nothing) and AP-L5
// (the mark's failed count read was silent).
it.skipIf(!chromeExecutablePath)('a comments read that fails says so in plain words, without claiming comments it does not show, with Try again, which reads them again; the mark shows no count it cannot vouch for, and its failed count read is logged', async () => {
  try {
    await openPage(`${sampleState('share-comments-unreadable')}&focus=fa-viewer`);
    await waitFor(`document.querySelector('[data-shared-mark]')`, 'the shared mark');
    // The mark's own count read failed: no number, and the console says which area and why.
    await waitFor(`window.warnings.some((line) => line.includes('fa-viewer'))`, 'the count read’s warning');
    expect(await page!.evaluate(`document.querySelector('[data-shared-mark]').textContent`)).toBe('Shared');
    expect(await page!.evaluate(`window.warnings.find((line) => line.includes('fa-viewer'))`)).toContain('503 Service Unavailable');
    await pressAt('[data-shared-mark]');
    await waitFor(`document.querySelector('[role="dialog"] [data-comments-read-failure]')`, 'the comments read failure');
    const failure = () => page!.evaluate(`(() => {
      const box = document.querySelector('[role="dialog"] [data-comments-read-failure]');
      if (!box) return null;
      const tryAgain = [...box.querySelectorAll('button')].find((button) => window.nameOf(button) === 'Try again');
      return { role: box.getAttribute('role'), words: box.querySelector('p').textContent, details: !!box.querySelector('[data-slot="collapsible-fold-trigger"], [data-slot="collapsible-trigger"]'), tryAgain: tryAgain?.dataset.variant ?? null };
    })()`);
    // No read has answered, so no comment is on screen, and the words claim none.
    expect(await failure()).toEqual({ role: 'alert', words: 'Could not read the comments.', details: true, tryAgain: 'outline' });
    expect(await page!.evaluate(`document.querySelectorAll('[role="dialog"] [data-share-comments] li').length`)).toBe(0);
    // cmem.ai answers again: Try again reads now (the dialog's own reads come every 20 s), and the comments show.
    await commentsReadable(true);
    await pressNamed('[role="dialog"] [data-comments-read-failure] button', '^Try again$');
    await withTimeout(page!.evaluate(`new Promise((resolve) => { const check = () => document.querySelectorAll('[role="dialog"] [data-share-comments] li').length === 2 ? resolve(true) : requestAnimationFrame(check); check(); })`), 3_000, 'the comments within 3 s of Try again');
    expect(await failure()).toBeNull();
    await waitFor(`document.querySelector('[data-shared-mark]').textContent === 'Shared · 2 comments'`, 'the mark’s count');
    // A read that fails again: the mark drops its number rather than show the old one as current.
    await commentsReadable(false);
    await press('Escape');
    await waitFor(`!document.querySelector('[role="dialog"]')`, 'the dialog to close');
    await pressAt('[data-shared-mark]');
    await waitFor(`document.querySelector('[role="dialog"] [data-comments-read-failure]')`, 'the read to fail again');
    expect(await page!.evaluate(`document.querySelector('[data-shared-mark]').textContent`)).toBe('Shared');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

// Phase 6 fix AP-M1: on a page where sharing is never read, the Sharing row claims nothing.
it.skipIf(!chromeExecutablePath)('where sharing does not work (plain sample data, as the cloud copy), the Sharing row says nothing about whether the area is shared', async () => {
  try {
    await openPage('&focus=fa-viewer');
    await pressAt('[data-about-trigger]');
    await waitFor(`document.querySelector('[data-sharing-fold]')`, 'the Sharing row');
    expect(await page!.evaluate(`({ count: document.querySelector('[data-sharing-fold] [data-slot="fold-trigger-count"]')?.textContent ?? null,
      words: document.querySelector('main').innerText.includes('Not shared') })`)).toEqual({ count: null, words: false });
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('Past focus dates a done area by the moment it was marked done: a later rename or goal edit does not move it', async () => {
  try {
    await openPage('&view=past-focus');
    await waitFor(`[...document.querySelectorAll('time[datetime]')].some((time) => time.dateTime === '2026-10-17T16:05:00')`, 'the done area’s date');
    const doneDate = () => page!.evaluate(`(() => {
      const time = [...document.querySelectorAll('time[datetime]')].find((each) => each.dateTime.startsWith('2026-10-17'));
      const card = time?.closest('li, article, section, [data-slot="card"]');
      return time ? { dateTime: time.dateTime, shown: time.textContent, card: card?.textContent.includes(window.model().focusAreas.find((area) => area.id === 'fa-fixes').name) ?? false } : null;
    })()`);
    const before = await doneDate();
    console.log(`[focus-area-page] Past focus's done date: ${JSON.stringify(before)}`);
    expect(before).toMatchObject({ dateTime: '2026-10-17T16:05:00', card: true });
    expect(before!.shown).toContain('Oct 17');
    // A rename and a new goal on later saves (sample mode: kept in the page, as the worker's reducer keeps doneAt).
    const madeHere = `{ words: { text: 'A change', undo: null }, place: 'test' }`;
    expect(await page!.evaluate(`window.store.getState().applyFocusChange({ action: 'rename', focusAreaId: 'fa-fixes', name: 'Plugin fixes, renamed' }, null, ${madeHere})`)).toBe(true);
    expect(await page!.evaluate(`window.store.getState().applyFocusChange({ action: 'edit-goal', focusAreaId: 'fa-fixes', goal: 'The small fixes, all in.' }, null, ${madeHere})`)).toBe(true);
    await waitFor(`document.body.innerText.includes('Plugin fixes, renamed')`, 'the renamed area');
    expect(await doneDate()).toEqual(before);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('in French a request\'s page words what the mapper left unrecorded: a start, a workstream’s and a task’s name, and each source’s kind; My Rules words a rule’s missing time', async () => {
  try {
    await openPage('');
    // r1 as an older worker or a sparse record sends it: no start, a workstream and a task with no name, sources by kind.
    await page!.evaluate(`window.store.getState().updateSampleRequest('r1', (request) => ({ ...request, startedAt: null, startedAtIso: null,
      workstreams: [{ title: null, tasks: [{ name: null, done: false }, { name: 'Draw the wireframe', done: true }] }],
      evidence: [{ kind: 'observation', title: 'Wireframe drawn', href: '/api/work-view/evidence/observation/1' }, { kind: 'summary', title: 'Session wrap-up', href: '/api/work-view/evidence/summary/2' }] }))`);
    await page!.evaluate(`window.setLocale('fr')`);
    // r1's page: when it started, among its details; then its Records: the workstream, its task and the sources.
    await page!.evaluate(`window.store.getState().openRequestPage(window.model().requests.find((request) => request.id === 'r1'))`);
    await waitFor(`document.querySelector('[data-request-facts]')`, 'r1’s page');
    const facts: string = await page!.evaluate(`document.querySelector('[data-request-facts]').innerText.replace(/\\s+/g, ' ')`);
    await page!.evaluate(`document.querySelector('[data-request-door=${JSON.stringify(requestPart('records'))}]').click()`);
    await waitFor(`document.querySelector('[data-request-part=${JSON.stringify(requestPart('records'))}]')`, 'r1’s Records');
    for (const fold of ['Flux de travail', 'Sources']) {
      await pressNamed('[data-request-page] [data-slot="collapsible-fold-trigger"]', `^${fold}`);
    }
    await waitFor(`document.querySelector('[data-request-page]').innerText.includes('Travail annexe')`, 'the workstream with no name');
    // Its tasks are folded under it.
    await pressNamed('[data-request-page] button', '^Travail annexe');
    await waitFor(`document.querySelector('[data-request-page]').innerText.includes('Tâche sans titre')`, 'the task with no name');
    const records: string = await page!.evaluate(`document.querySelector('[data-request-page]').innerText.replace(/\\s+/g, ' ')`);
    expect(facts).toContain('Début non enregistré');
    for (const words of ['Travail annexe', 'Tâche sans titre', 'Observation : Wireframe drawn', 'Résumé de session : Session wrap-up']) expect(records).toContain(words);
    for (const english of ['Start not recorded', 'start not recorded', 'Supporting work', 'Untitled task', 'Observation:']) expect(`${facts} ${records}`).not.toContain(english);
    // My Rules' Suggestions: a quote and a rule whose time was not recorded.
    await page!.evaluate(`window.store.getState().goToPage('rules'); window.store.getState().showRulesTab(${JSON.stringify(RULES_TABS[1])})`);
    await waitFor(`location.search.includes('view=rules') && document.querySelector('blockquote')`, 'My Rules');
    // The rule whose quote the page shows first: its quotes' times and its latest time not recorded.
    await page!.evaluate(`(() => {
      const shown = document.querySelector('blockquote').textContent;
      window.receive((model) => ({ ...model, rules: model.rules.map((rule) => rule.quotes.some((quote) => shown.includes(quote.quote))
        ? { ...rule, latestAt: null, quotes: rule.quotes.map((quote) => ({ ...quote, at: null })) } : rule) }));
    })()`);
    await waitFor(`document.querySelector('blockquote').innerText.includes('Heure non enregistrée')`, 'the missing time in French');
    expect(await page!.evaluate(`document.body.innerText.includes('Time not recorded')`)).toBe(false);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('By agent rows on Requests give a long name as many lines as it needs, whole', async () => {
  try {
    await openPage('&view=requests&by=agent');
    const name = 'Read the current usage rollup, then compare it with last month’s and write down every place the two disagree, and then say which of the disagreements came from a late sync rather than from a real change in usage';
    await page!.evaluate(`window.store.getState().updateSampleRequest('r2', (request) => ({ ...request, title: ${JSON.stringify(name)} }))`);
    await waitFor(`document.querySelector('[data-agent-group]')`, 'the agent groups');
    // Every agent's group open, so r2's row is drawn wherever its agent sits.
    await page!.evaluate(`[...document.querySelectorAll('[data-agent-group][data-state=closed] [data-agent-header]')].forEach((header) => header.click())`);
    await waitFor(`[...document.querySelectorAll('[data-agent-group] [data-row-title]')].some((title) => title.textContent.includes('usage rollup'))`, 'r2 in its agent');
    for (const width of [1440, 768]) {
      await resize(width);
      const title = await page!.evaluate(`(() => {
        const words = [...document.querySelectorAll('[data-agent-group] [data-row-title]')].find((each) => each.textContent.includes('usage rollup'));
        const style = getComputedStyle(words);
        return { whole: words.scrollWidth <= words.clientWidth + 1 && style.textOverflow !== 'ellipsis' && style.whiteSpace !== 'nowrap', lines: Math.round(words.getBoundingClientRect().height / parseFloat(style.lineHeight)) };
      })()`);
      console.log(`[focus-area-page] By agent's long name at ${width}: ${JSON.stringify(title)}`);
      expect(title.whole).toBe(true);
      expect(title.lines).toBeGreaterThanOrEqual(2);
    }
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('a Try again that leaves nothing unreadable sends focus to the page’s heading, where the last Dismiss sends it, never the page body', async () => {
  try {
    await openPage(sampleState('read-errors'));
    await waitFor(`document.querySelector('[data-read-errors="shown"]')`, 'the read-error card');
    // The next read finds nothing unreadable (the sample reads its state from the address on every load).
    await page!.evaluate(`history.replaceState(null, '', location.pathname + '?source=sample')`);
    await pressNamed('[data-read-errors="shown"] button', '^Try again$');
    await waitFor(`!document.querySelector('[data-read-errors]')`, 'the card to leave');
    await page!.settle();
    // The home page's h1 (design pass Phase 6: the old board's heading went with the board).
    expect(await page!.evaluate(`({ tag: document.activeElement?.tagName ?? null, heading: document.activeElement?.hasAttribute('data-view-heading') ?? false, body: document.activeElement === document.body })`))
      .toEqual({ tag: 'H1', heading: true, body: false });
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

it.skipIf(!chromeExecutablePath)('My Rules’ two Copy buttons say "Could not copy" on a page with no clipboard (plain http at a LAN address)', async () => {
  try {
    await openPage('&view=rules');
    await page!.evaluate('window.noClipboard = true');
    await waitFor(`[...document.querySelectorAll('button')].some((button) => window.nameOf(button) === 'Preview rules file')`, 'Preview rules file');
    // Both are in the rules file's preview (design pass Phase 10: the right rail's file card became it).
    await pressNamed('button', '^Preview rules file$');
    await waitFor(`document.querySelector('[role="dialog"]')`, 'the file preview');
    const failed = `[...document.querySelectorAll('[role="dialog"] [role="alert"]')].some((alert) => alert.textContent === 'Could not copy. Select the text and copy it yourself.')`;
    const copiedButtons = `[...document.querySelectorAll('[role="dialog"] button')].filter((button) => window.nameOf(button) === 'Copied').length`;
    await pressNamed('[role="dialog"] button', '^Copy path$');
    await waitFor(failed, 'Copy path’s failure');
    expect(await page!.evaluate(copiedButtons)).toBe(0);
    // A press of Copy says it again, for the file: neither button claims it copied.
    await pressNamed('[role="dialog"] button', '^Copy$');
    await waitFor(failed, 'Copy’s failure in the preview');
    expect(await page!.evaluate(copiedButtons)).toBe(0);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

// Phase 6 fix Q-M3: the breadcrumb had no test.
// The crumb names Focus areas as the bar does (src/ui/app-places.ts); it said "Focus overview" before the design pass Phase 3 fixes.
it.skipIf(!chromeExecutablePath)('the crumb over an area\'s name is a real link to Focus areas, named as the bar names it, and a plain press moves there in the page, without a reload', async () => {
  try {
    await openPage('&focus=fa-sync');
    const crumbs = await page!.evaluate(`(() => { const nav = document.querySelector('nav[aria-label="breadcrumb"], nav[aria-label="Breadcrumb"]');
      const link = nav.querySelector('a[href]'); const url = new URL(link.href);
      return { link: link.textContent, source: url.searchParams.get('source'), focus: url.searchParams.get('focus'), view: url.searchParams.get('view'), hash: url.hash, links: nav.querySelectorAll('a[href]').length }; })()`);
    // One step back (Codex's "‹ Focus areas"): the area's name is the h1 under it.
    expect(crumbs).toEqual({ link: myWorkPlace('focus').label, source: 'sample', focus: null, view: 'focus', hash: '', links: 1 });
    // A plain press is the page's to handle: it moves in place and stops the browser's own navigation (whose address is
    // the one the press already moved to, so only the press itself shows it).
    // The bar's Focus areas has the same words, so the press is aimed at the crumb's own nav.
    const crumbLink = 'nav[aria-label="breadcrumb"] a[href], nav[aria-label="Breadcrumb"] a[href]';
    await page!.evaluate(`window.notReloaded = true; window.addEventListener('click', (event) => { if (event.target.closest?.(${JSON.stringify(crumbLink)})) window.pressHandledInThePage = event.defaultPrevented; })`);
    await pressNamed(crumbLink, `^${myWorkPlace('focus').label}$`);
    await waitFor(`!new URLSearchParams(location.search).get('focus') && new URLSearchParams(location.search).get('view') === 'focus' && document.getElementById('focus-areas')`, 'Focus areas');
    expect(await page!.evaluate('({ notReloaded: window.notReloaded === true, handledInThePage: window.pressHandledInThePage === true })')).toEqual({ notReloaded: true, handledInThePage: true });
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, 60_000);

// Phase 6 fix V4: sample pages ran 1px sideways at 1440 and 1366 (the sample strip's close button's hit area).
for (const scrollbar of SCROLLBAR_MODES) {
  it.skipIf(!chromeExecutablePath)(`sample pages do not scroll sideways at 1440 and 1366, with ${scrollbar.label}`, async () => {
    try {
      await openPage(scrollbar.query);
      for (const query of ['', '&focus=fa-sync']) {
        if (query) await page!.evaluate(`window.store.getState().goToFocus('fa-sync')`);
        for (const width of [1440, 1366]) {
          await resize(width);
          await waitFor(`document.querySelector('[data-slot="work-shell"] main') && window.scrollY === 0`, 'the page at its top, the sample strip open');
          // The strip slides in and its close button springs when a page loads (aceternity/sticky-banner.tsx), running a
          // pixel past the window for its first 50ms or so; the home page draws fast since design pass Phase 6, so the
          // page is measured with the strip at rest, as a person sees it (app-shell.browser.test.ts stripAtRest).
          await waitFor(`(() => { const strip = document.querySelector('[data-slot="app-bar"]')?.previousElementSibling;
            return !!strip && [strip, ...strip.querySelectorAll('button, a[href]')].every((node) => getComputedStyle(node).transform === 'none'); })()`, 'the sample strip at rest');
          const fit = pageFitsTheWindow(await page!.evaluate(PAGE_WIDTHS), width);
          console.log(`[focus-area-page] sample${query || ' home'} at ${width} with ${scrollbar.label}: ${JSON.stringify(fit)}`);
          expect(fit).toMatchObject(FITS_THE_WINDOW);
        }
      }
      expect(fixtureErrors).toEqual([]);
    } finally {
      await closePage();
    }
  }, 60_000);
}
