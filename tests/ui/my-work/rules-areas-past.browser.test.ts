import { afterAll, beforeAll, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import {
  REPOSITORY_ROOT, UNTHROTTLED_TIMER_FLAGS, chromeExecutablePath, compileBrowserFixture, connectToPage,
  failOnCiWithoutChrome, FITS_THE_WINDOW, htmlResponse, launchChrome, myWorkFontResponse, PAGE_WIDTHS, pageFitsTheWindow, scriptResponse, withTimeout,
  type DevToolsPage, type OwnedChrome,
} from '../../helpers/chrome-devtools';
import { THEME_PRE_PAINT_SCRIPT } from '../../../src/ui/my-work/src/lib/theme-pre-paint';
import { RULE_DECISIONS } from '../../../src/ui/my-work/src/live/rule-actions';
import { OPENING_RULES_TAB, RULES_TAB_WORDS, RULES_TABS, type RulesTab } from '../../../src/ui/my-work/src/live/rules-page';
import { SAVED_RULE_STATUSES } from '../../../src/services/work-view/my-rules.mjs';
import type { RuleStatus } from '../../../src/ui/my-work/src/data-rules';
import { myworkFr } from '../../../src/ui/i18n/mywork-fr';
import { SUGGESTION_DECISIONS } from '../../../src/ui/my-work/src/live/to-focus-model';
import { SAMPLE_STATES } from '../../../src/ui/my-work/src/live/sample-source';
import { FOCUS_AREAS_TABS } from '../../../src/ui/my-work/src/lib/page-frame';
import { FOCUS_AREA_ORDERS, focusOverview, keptFocusAreas } from '../../../src/ui/my-work/src/live/focus-overview';
import { ASKS_SHOWN_FIRST, MONTH_ORDERS, monthsInOrder } from '../../../src/ui/my-work/src/live/past-focus';
import { datedChaptersNewestFirst, datedHeading, LATEST_ENTRIES, storyChapters } from '../../../src/ui/my-work/src/live/build-story';
import type { BuildStory } from '../../../src/ui/my-work/src/live/work-data-source';
import { NOT_SORTED_AREA } from '../../../src/ui/my-work/src/live/requests-areas';
import { OTHER_FOCUS_AREA_ID, type FocusArea, type Request } from '../../../src/ui/my-work/src/data';
import { SAMPLE_CURRENT_PERIOD, SAMPLE_FOCUS_AREAS, SAMPLE_PAST_PERIODS } from '../../../src/ui/my-work/src/data-goals';

failOnCiWithoutChrome('CI requires Chrome for the My Rules, Suggested areas and Past focus regressions.');
/**
 * My Rules (design pass Phase 10), and Focus areas' tabs (Current, Suggested, Past focus) with the Build story page
 * (Phase 7 of the pro-max-v16 plan and its fix round; design pass Phase 7), on the real App with the sample source, the
 * app's real stylesheet and its Geist font:
 * - My Rules: its tabs (live/rules-page.ts RULES_TABS) with their counts, each its own address; In use's rules under
 *   their scopes, off last, a row opening in place, the find box in the address; Suggestions one at a time, every
 *   decision of the visit keeping its result line with Undo, Up next and "See all suggestions"; Dismissed with Undo;
 *   the rules file's preview and what the strength bars mean (sample data: a save changes only the page's own model);
 * - Focus areas: the tabs (lib/page-frame.ts FOCUS_AREAS_TABS) with their counts; Current's cards in the owner's order,
 *   its find box and its Needs you first (both kept by Back), then Other and the unsorted; Suggested shows one
 *   suggestion at a time, every decision of the visit keeps its Undo, and undoing puts everything back; Past focus lists
 *   the months newest first (or busiest first), the areas marked done after them, and the way to the Build story page;
 * - G1: each page holds one solid orange button, which moves on after a decision; no decision card is an alert;
 * - the phone's bottom bar never covers Approve or Reject at 390, at any scroll position, and the rule's statement is
 *   whole on the first screen and while Approve or Reject has focus;
 * - G16/G17: dimmed buttons say what they wait for; failures read in plain words with the raw cause under Details;
 * - quality M1-M5: the card stays on the rule being read; the editor opens clean; a month keeps its state when the
 *   months are reordered; a scope id with spaces; focus after each kind of press;
 * - G4, G5, G10, swipe to decide, and the reader's language for numbers, tabs and record words.
 * Decision, tab and state values come from their one definitions (state-machines.md), never typed again here.
 */
const [APPROVED, REJECTED] = RULE_DECISIONS;
const [IN_USE_TAB, SUGGESTIONS_TAB, DISMISSED_TAB] = RULES_TABS;
const [KEPT, , DISMISSED] = SUGGESTION_DECISIONS;
const [CURRENT_TAB, SUGGESTED_TAB, PAST_FOCUS_TAB] = FOCUS_AREAS_TABS;
const [, NEEDS_YOU_FIRST] = FOCUS_AREA_ORDERS;
const [, BUSIEST_FIRST] = MONTH_ORDERS;
/** A rule status by its name, from the worker's one list (my-rules.mjs SAVED_RULE_STATUSES), as rules-page.test.ts takes them. */
const ruleStatus = (name: RuleStatus): RuleStatus => {
  const found = SAVED_RULE_STATUSES.find((entry) => entry === name);
  if (!found) throw new Error(`No rule status ${name} in SAVED_RULE_STATUSES`);
  return found;
};
const [ON, OFF, DISMISSED_STATUS] = [ruleStatus('on'), ruleStatus('off'), ruleStatus('dismissed')];
const sampleState = (name: (typeof SAMPLE_STATES)[number]) => {
  const state = SAMPLE_STATES.find((entry) => entry === name);
  if (!state) throw new Error(`No sample state ${name} in SAMPLE_STATES`);
  return state;
};

const KEYS = {
  Tab: { code: 'Tab', keyCode: 9, text: undefined }, Enter: { code: 'Enter', keyCode: 13, text: '\r' },
  Escape: { code: 'Escape', keyCode: 27, text: undefined },
} as const;

let server: ReturnType<typeof Bun.serve> | undefined;
let fixtureUrl = '';
let markReady: () => void = () => {};
let chrome: OwnedChrome | undefined;
let page: DevToolsPage | undefined;
const fixtureErrors: string[] = [];

async function press(key: keyof typeof KEYS) {
  const { code, keyCode, text } = KEYS[key];
  await page!.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, text });
  await page!.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  await page!.settle();
}

/** Focuses the element `expression` finds and presses Enter on it, as a keyboard user would. */
async function pressEnterOn(expression: string) {
  await page!.evaluate(`(${expression}).focus()`);
  await press('Enter');
}

/** Each test gets its own Chrome on the one compiled fixture (as app-shell.browser.test.ts does), opened at `query`. */
async function openPage(query: string) {
  const ready = new Promise<void>((resolveReady) => { markReady = resolveReady; });
  const url = `${fixtureUrl}${query}`;
  chrome = launchChrome(url, { profilePrefix: 'claude-mem-rules-', remoteDebugging: true, extraFlags: UNTHROTTLED_TIMER_FLAGS });
  // The App with sample data drew its first page in 1.0–2.0s in app-shell.browser.test.ts (2026-11-16); 20s is for a
  // cold Chrome on a CI runner.
  await withTimeout(ready, 20_000, 'My Work fixture did not draw its page');
  page = await connectToPage(chrome, url);
}

async function closePage() {
  page?.close();
  page = undefined;
  await chrome?.close();
  chrome = undefined;
}

/** Waits until `expression` is truthy in the page. Every wait here is for a frame or two of React work, or a lazy page chunk. */
async function waitFor(expression: string, what: string) {
  // React commits within one or two frames and the page chunks are in the one bundle; 5s is for a cold CI runner.
  await withTimeout(page!.evaluate(`new Promise((resolve) => { const check = () => (${expression}) ? resolve(true) : requestAnimationFrame(check); check(); })`), 5_000, `timed out waiting for ${what}`);
}

async function desktop() {
  await page!.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await page!.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await page!.evaluate('window.scrollTo(0, 0)');
  await page!.settle();
}

async function phone(width = 390) {
  await page!.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
  await page!.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await page!.evaluate('window.scrollTo(0, 0)');
  await page!.settle();
}

/** A real mouse press (pointer down, then up) on the middle of what `expression` finds, as a person clicks. */
async function mousePress(expression: string) {
  const point = await page!.evaluate(`(() => { const box = (${expression}).getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; })()`);
  await page!.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 });
  await page!.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 });
  await page!.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1 });
  await page!.settle();
}

/** Picks the order with these words in the page's sort choice (components/page-controls.tsx SortSelect): a press opens it, a press on an order picks it. */
async function chooseSort(words: string) {
  await mousePress('document.querySelector("[data-sort-select]")');
  await waitFor('document.querySelector("[role=listbox]")', 'the orders');
  await mousePress(`[...document.querySelectorAll("[role=option]")].find((option) => option.textContent.trim() === ${JSON.stringify(words)})`);
  await waitFor(`!document.querySelector("[role=listbox]") && document.querySelector("[data-sort-select]").textContent.includes(${JSON.stringify(words)})`, `the order ${words}`);
}

/** Moves to another page of the App and back, so the page under test mounts afresh on the model now in the store. */
async function remount(view: string) {
  await page!.evaluate(`history.pushState(null, "", "?source=sample&view=suggested"); dispatchEvent(new PopStateEvent("popstate"))`);
  await waitFor('window.buttonsNamed("^Keep area$").length > 0', 'Suggested areas');
  await page!.evaluate(`history.pushState(null, "", "?source=sample&view=${view}"); dispatchEvent(new PopStateEvent("popstate"))`);
  await page!.settle();
}

/** Adds rules (and scopes) to the model in the store, as a live update would. */
async function addToModel(fields: { rules?: string; ruleScopes?: string; rulesLearning?: string }) {
  await page!.evaluate(`(() => {
    const state = window.store.getState();
    const model = state.work.load.model;
    state.receiveWorkModel({ ...model, rules: [...model.rules, ...(${fields.rules ?? '[]'})], ruleScopes: ${fields.ruleScopes ?? 'model.ruleScopes'}, rulesLearning: ${fields.rulesLearning ?? 'model.rulesLearning'} });
  })()`);
  await page!.settle();
}

/** A waiting rule copied from the sample's first one, with new words and strength (timesSeen; days since). */
const waitingRule = (id: string, then: string, timesSeen: number, latestDaysAgo: number) =>
  `({ ...window.store.getState().work.load.model.rules.find((rule) => rule.status === 'suggested'), id: ${JSON.stringify(id)}, then: ${JSON.stringify(then)}, when: '', timesSeen: ${timesSeen}, latestDaysAgo: ${latestDaysAgo} })`;

beforeAll(async () => {
  if (!chromeExecutablePath) return;
  // The application's real stylesheet and candidates; hand-written fixture CSS could hide a regression.
  const app = resolve(REPOSITORY_ROOT, 'src/ui/my-work');
  const appRequire = createRequire(resolve(app, 'package.json'));
  const { compile } = appRequire('@tailwindcss/node');
  const { Scanner } = appRequire('@tailwindcss/oxide');
  const css = await compile(readFileSync(resolve(app, 'src/index.css'), 'utf8'), { base: app, onDependency() {} });
  const styles = css.build(new Scanner({ sources: [{ base: resolve(app, 'src'), pattern: '**/*.{ts,tsx}', negated: false }] }).scan());
  // The stylesheet's @font-face rules ask for ./files/<name>.woff2 (Geist and Geist Mono); widths depend on the font,
  // so the real files are served (myWorkFontResponse).
  const bundle = compileBrowserFixture(`
    import React from './src/ui/my-work/node_modules/react';
    import { createRoot } from './src/ui/my-work/node_modules/react-dom/client';
    import App from './src/ui/my-work/src/App';
    import { useStore } from './src/ui/my-work/src/store';
    import { setLocale } from './src/ui/my-work/src/lib/i18n';
    import { rulesTabCounts } from './src/ui/my-work/src/live/rules-page';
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
    createRoot(document.getElementById('root')).render(<App />);
    (function waitForPage() {
      if (document.querySelector('[data-slot="work-shell"] main section, [data-slot="work-shell"] main [data-slot="empty"]')) document.fonts.ready.then(() => fetch('/fixture-ready'));
      else requestAnimationFrame(waitForPage);
    })();
    const visible = (element) => { const box = element.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden'; };
    const nameOf = (element) => (element.getAttribute('aria-label') || element.textContent || '').replace(/\\s+/g, ' ').trim();
    window.nameOf = nameOf;
    // Solid orange buttons: the Button primitive's default variant. Their whole names are compared.
    window.orangeButtons = () => [...document.querySelectorAll('button[data-variant="default"], a[data-variant="default"]')].filter(visible).map(nameOf);
    window.buttonsNamed = (pattern) => [...document.querySelectorAll('button')].filter((button) => visible(button) && new RegExp(pattern).test(nameOf(button)));
    window.clickNamed = (pattern) => { const button = window.buttonsNamed(pattern)[0]; if (!button) throw new Error('no button ' + pattern); button.click(); };
    // The phone's pinned bottom bar (components/app-bar.tsx AppBottomBar, shown under md).
    window.bottomBar = () => {
      const bar = document.querySelector('[data-slot="bottom-bar"]');
      return bar && visible(bar) ? bar.getBoundingClientRect() : null;
    };
    // Approve and Reject buttons a visible part of which the bar covers.
    window.decisionButtonsUnderBar = () => {
      const bar = window.bottomBar();
      if (!bar) return ['no bottom bar'];
      return window.buttonsNamed('^(Approve|Reject)$').filter((button) => { const box = button.getBoundingClientRect(); return box.bottom > bar.top && box.top < bar.bottom && box.top < innerHeight; }).map(nameOf);
    };
    // Focus areas' tabs as drawn: each one's page id and whether it is the one shown.
    window.tabsShown = () => [...document.querySelectorAll('[data-focus-areas-tab]')].map((tab) => ({ tab: tab.dataset.focusAreasTab, current: tab.getAttribute('aria-current') === 'true' }));
    // My Rules: the suggestion the card shows, Up next's rows, the tabs as drawn and each tab's count from the model.
    window.currentRuleId = () => document.querySelector('[data-slot=rule-suggestion-card]')?.id.slice('decide-'.length) ?? null;
    window.upNextIds = () => [...document.querySelectorAll('[data-up-next] [data-slot=queue-row]')].map((row) => row.dataset.ruleId);
    window.rulesTabsShown = () => [...document.querySelectorAll('[data-rules-tab]')].map((tab) => ({ tab: tab.dataset.rulesTab, count: Number(tab.querySelector('span')?.textContent), current: tab.getAttribute('aria-current') === 'true' }));
    window.rulesTabWords = () => [...document.querySelectorAll('[data-rules-tab]')].map((tab) => tab.childNodes[0].textContent);
    window.rulesTabCounts = () => rulesTabCounts(useStore.getState().work.load.model.rules);
    // Where focus is, and whether it shows (the Button ring is a box-shadow).
    window.focusInfo = () => {
      const element = document.activeElement;
      return { tag: element.tagName, slot: element.dataset.slot ?? null, name: nameOf(element).slice(0, 60),
        suggestionTarget: element.hasAttribute('data-suggestion-focus') || element.hasAttribute('data-suggestion-result'), focusVisible: element.matches(':focus-visible'), ring: getComputedStyle(element).boxShadow !== 'none' };
    };
    // Parts of an element's text that are off screen or under something else: each line box, tested at its left, middle
    // and right with elementFromPoint.
    window.hiddenParts = (element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 1).flatMap((rect) => [rect.left + 2, (rect.left + rect.right) / 2, rect.right - 2].map((x) => {
        const y = (rect.top + rect.bottom) / 2;
        const hit = y >= 0 && y < innerHeight ? document.elementFromPoint(x, y) : null;
        return hit && element.contains(hit) ? null : { x: Math.round(x), y: Math.round(y), hit: hit ? (hit.closest('[data-slot]')?.dataset.slot ?? hit.tagName) : 'off screen' };
      }).filter(Boolean));
    };
    // How many characters each rendered line of an element holds.
    window.lineLengths = (element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const lines = new Map();
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (let index = 0; index < node.length; index++) {
          range.setStart(node, index); range.setEnd(node, index + 1);
          const rect = range.getClientRects()[0];
          if (rect) lines.set(Math.round(rect.top), (lines.get(Math.round(rect.top)) ?? 0) + 1);
        }
      }
      return [...lines.values()];
    };
    // A text that shows whole: not cut to one line with an ellipsis, and nothing past its box.
    window.showsWhole = (element) => { const style = getComputedStyle(element); return style.textOverflow !== 'ellipsis' && style.whiteSpace !== 'nowrap' && element.scrollWidth <= element.clientWidth + 1; };
  `, ['--loader:.webp=empty', '--loader:.css=empty', '--loader:.png=empty', '--loader:.svg=empty', '--loader:.ttf=empty']);
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/') return htmlResponse(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><script>${THEME_PRE_PAINT_SCRIPT}</script><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/fixture.js"></script>`);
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

// Each test opens Chrome and the whole App (1–2s locally); 60s leaves room for a cold CI runner and the waits inside.
const TEST_LIMIT_MS = 60_000;

/** The address of one of My Rules' tabs, in sample mode (In use has none: the bar's address). */
const rulesAt = (tab: RulesTab) => `&view=rules${tab === OPENING_RULES_TAB ? '' : `&tab=${tab}`}`;
/** Waits for a tab of My Rules to draw (its content's region names it). */
const rulesTabDrawn = (tab: RulesTab) => `document.querySelector('[data-rules-content="${tab}"]')`;

it.skipIf(!chromeExecutablePath)('My Rules opens on In use: its three tabs count each tab\'s rules, the rules sit under their scopes, off last; each tab is its own address, Back brings it back, and the find box filters and lives in the address', async () => {
  try {
    await openPage(rulesAt(IN_USE_TAB));
    await desktop();
    await waitFor(`${rulesTabDrawn(IN_USE_TAB)} && document.querySelector("[data-rule-row]")`, 'In use');
    // The tabs, in order, each with how many rules it lists (live/rules-page.ts: on and off in use, suggestions,
    // dismissed; replaced in none), In use marked.
    const counts = await page!.evaluate('window.rulesTabCounts()') as Record<RulesTab, number>;
    expect(await page!.evaluate('window.rulesTabsShown()')).toEqual(RULES_TABS.map((tab) => ({ tab, count: counts[tab], current: tab === IN_USE_TAB })));
    expect(counts[IN_USE_TAB]).toBe(await page!.evaluate('document.querySelectorAll("[data-rule-row]").length'));
    // The page's line, then no right rail, strength chips, scope chips or "Always" label.
    expect(await page!.evaluate('document.querySelector("main h1").textContent')).toBe('My Rules');
    expect(await page!.evaluate('document.querySelector("main").innerText')).toContain('How you want work done across focus areas.');
    expect(await page!.evaluate('!!document.querySelector("aside nav, [data-slot=strength-chips], [data-slot=rule-scope-chips]")')).toBe(false);
    expect(await page!.evaluate('[...document.querySelectorAll("dt")].some((term) => term.textContent.trim() === "Always")')).toBe(false);
    // One section per scope, everywhere first, each with how many of its rules are active; a rule turned off is last.
    const sections = await page!.evaluate(`[...document.querySelectorAll("[data-rules-scope]")].map((section) => ({
      heading: section.querySelector("h2").textContent, legend: section.querySelector("h2").closest("div").nextElementSibling.textContent,
      statuses: [...section.querySelectorAll("[data-rule-row]")].map((row) => row.dataset.ruleStatus) }))`) as Array<{ heading: string; legend: string; statuses: string[] }>;
    expect(sections[0].heading).toBe('Everywhere');
    const everywhere = sections[0].statuses;
    expect(everywhere.indexOf(OFF)).toBe(everywhere.length - 1);
    expect(sections[0].legend).toBe(`${everywhere.length - 1} active rules · 1 off`);
    // Each tier's scopes by name, as MY-RULES.md lists them (data-rules.ts compareRuleScopes).
    expect(sections.map((section) => section.heading).slice(1)).toEqual(['In claude-mem', 'In Hosted app', 'When I’m frustrated', 'When reviewing designs']);
    // Each tab is a link to its own address; a press moves there in the page, and Back brings the last one back.
    expect(await page!.evaluate(`new URL(document.querySelector('[data-rules-tab="${SUGGESTIONS_TAB}"]').href).searchParams.get('tab')`)).toBe(SUGGESTIONS_TAB);
    expect(await page!.evaluate(`new URL(document.querySelector('[data-rules-tab="${IN_USE_TAB}"]').href).searchParams.has('tab')`)).toBe(false);
    await page!.evaluate(`document.querySelector('[data-rules-tab="${SUGGESTIONS_TAB}"]').click()`);
    await waitFor(`${rulesTabDrawn(SUGGESTIONS_TAB)} && new URLSearchParams(location.search).get("tab") === "${SUGGESTIONS_TAB}"`, 'Suggestions at its address');
    expect((await page!.evaluate('window.rulesTabsShown()') as Array<{ current: boolean }>).map((tab) => tab.current)).toEqual(RULES_TABS.map((tab) => tab === SUGGESTIONS_TAB));
    await page!.evaluate(`document.querySelector('[data-rules-tab="${DISMISSED_TAB}"]').click()`);
    await waitFor(rulesTabDrawn(DISMISSED_TAB), 'Dismissed');
    await page!.evaluate('history.back()');
    await waitFor(rulesTabDrawn(SUGGESTIONS_TAB), 'Back to Suggestions');
    await page!.evaluate('history.back()');
    await waitFor(rulesTabDrawn(IN_USE_TAB), 'Back to In use');
    // "Find a rule in use": the rows whose words match, the words in the address, one line when none does.
    await page!.evaluate('document.querySelector("[data-rules-content] input[type=search]").focus()');
    await page!.send('Input.insertText', { text: 'draft' });
    await waitFor('document.querySelectorAll("[data-rule-row]").length === 1', 'one rule matching "draft"');
    expect(await page!.evaluate('new URLSearchParams(location.search).get("q")')).toBe('draft');
    expect(await page!.evaluate('document.querySelector("[data-rule-row]").innerText')).toContain('Never open it as a draft.');
    // The scope's count is of its rules, not of the rows the words show.
    expect(await page!.evaluate('document.querySelector("[data-rules-scope=everywhere] h2").closest("div").nextElementSibling.textContent')).toBe(sections[0].legend);
    await page!.send('Input.insertText', { text: ' zebra' });
    await waitFor('document.querySelectorAll("[data-rule-row]").length === 0', 'no rule matching');
    expect(await page!.evaluate('document.querySelector("[data-rules-content]").innerText')).toContain('No rule in use matches “draft zebra”.');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('a rule\'s row opens in place: its switch, Edit, strength and who set it, then why; turning it off says so with Undo, and Undo turns it on again', async () => {
  try {
    await openPage(rulesAt(IN_USE_TAB));
    await desktop();
    await waitFor('document.getElementById("rule-decide-not-counts")', 'In use');
    const row = 'document.getElementById("rule-decide-not-counts")';
    // Closed: its Then, and its When under it; no switch and no Edit on the row.
    expect(await page!.evaluate(`${row}.querySelector("button").innerText`)).toBe('Lead with what I need to decide, not raw counts.\nWhen you report results');
    expect(await page!.evaluate(`${row}.querySelectorAll("[role=switch]").length`)).toBe(0);
    await page!.evaluate(`${row}.querySelector("button").click()`);
    await waitFor(`${row}.dataset.state === "open" && ${row}.querySelector("[role=switch]")`, 'the row opened');
    expect(await page!.evaluate(`${row}.querySelector("button").getAttribute("aria-expanded")`)).toBe('true');
    const opened = await page!.evaluate(`${row}.innerText`) as string;
    // Its count as its record says it: a request-progress rule counts the requests that showed it.
    for (const words of ['Edit rule', 'Learned, approved by you', '6 requests · Last seen ', 'WHY', 'i care less about how many tests pass than what changed', 'Found by request-progress.']) expect(opened).toContain(words);
    // The switch is named by the rule's words.
    expect(await page!.evaluate(`document.getElementById(${row}.querySelector("[role=switch]").getAttribute("aria-labelledby")).textContent`)).toBe('Lead with what I need to decide, not raw counts.');
    // A rule that replaced others lists them, with when, under Earlier versions (R14.4).
    await page!.evaluate('document.getElementById("rule-model-cron").querySelector("button").click()');
    await waitFor('document.querySelector("#rule-model-cron [data-slot=earlier-versions]")', 'the earlier versions');
    expect(await page!.evaluate('document.querySelector("#rule-model-cron [data-slot=earlier-versions]").innerText')).toContain('When choosing the shared observer model: pin one specific model release. · until Oct 11');
    // Turned off (the sample's own save): it says so with Undo, and it moves to the end of its scope.
    await page!.evaluate(`${row}.querySelector("[role=switch]").click()`);
    await waitFor(`document.querySelector("#rule-decide-not-counts [data-slot=rule-toggle-result]")`, 'the switch\'s result');
    expect(await page!.evaluate('document.querySelector("#rule-decide-not-counts [data-slot=rule-toggle-result]").innerText')).toContain('Turned off. Agents stop loading it from their next session.');
    expect(await page!.evaluate('[...document.querySelectorAll("[data-rules-scope=everywhere] [data-rule-row]")].slice(-2).map((entry) => entry.dataset.ruleStatus)')).toEqual([OFF, OFF]);
    expect(await page!.evaluate('document.querySelector("[data-slot=rule-receipt]").innerText')).toContain('Turned off “lead with what I need to decide, not raw counts”.');
    // The receipt, and its Undo, show on the tab the change was made on only.
    await page!.evaluate(`document.querySelector('[data-rules-tab="${SUGGESTIONS_TAB}"]').click()`);
    await waitFor(rulesTabDrawn(SUGGESTIONS_TAB), 'Suggestions');
    expect(await page!.evaluate('document.querySelector("[data-slot=rule-receipt]")')).toBeNull();
    await page!.evaluate(`document.querySelector('[data-rules-tab="${IN_USE_TAB}"]').click()`);
    await waitFor(`${rulesTabDrawn(IN_USE_TAB)} && document.querySelector("[data-slot=rule-receipt]")`, 'In use with its receipt');
    await page!.evaluate(`${row}.querySelector("button").click()`);
    await waitFor(`${row}.dataset.state === "open" && document.querySelector("#rule-decide-not-counts [data-slot=rule-toggle-result]")`, 'the row opened again');
    await pressEnterOn('[...document.querySelector("#rule-decide-not-counts [data-slot=rule-toggle-result]").querySelectorAll("button")].find((button) => window.nameOf(button) === "Undo")');
    await waitFor(`document.getElementById("rule-decide-not-counts").dataset.ruleStatus === ${JSON.stringify(ON)}`, 'the rule on again');
    // The Undo went with its line (and the receipt with it): the rule's row has focus, not the page body.
    await waitFor('!document.querySelector("[data-slot=rule-toggle-result], [data-slot=rule-receipt]")', 'the result and the receipt gone');
    await waitFor(`document.activeElement === ${row}.querySelector(":scope > button")`, 'focus on the rule\'s row');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('each page holds one orange button, which moves on after a decision, and no decision card is an alert', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    for (const size of [desktop, phone]) {
      await size();
      await waitFor('window.buttonsNamed("^Approve$").length > 0', 'the current rule');
      expect(await page!.evaluate('window.orangeButtons()')).toEqual(['Approve']);
      // Decision cards are cards: no alert and no status region among them (D b2 M49).
      expect(await page!.evaluate('document.querySelectorAll("[data-slot=rule-suggestion-card][role], [data-slot=decision-result][role]").length')).toBe(0);
      expect(await page!.evaluate('document.querySelectorAll("[role=alert]").length')).toBe(0);
    }
    await desktop();
    // A middle suggestion, from Up next. Deciding it moves the card to the one after it, not back to the first.
    const first = await page!.evaluate('window.currentRuleId()');
    const [second] = await page!.evaluate('window.upNextIds()') as string[];
    await page!.evaluate(`document.querySelector('[data-up-next] [data-slot=queue-row][data-rule-id="${second}"]').click()`);
    await waitFor(`window.currentRuleId() === "${second}"`, 'the second suggestion as the card');
    const [afterSecond] = await page!.evaluate('window.upNextIds()') as string[];
    expect(afterSecond).not.toBe(first);
    await page!.evaluate('window.clickNamed("^Approve$")');
    await waitFor(`document.querySelector("[data-slot=decision-result][data-decision=${APPROVED}]") && window.currentRuleId() === "${afterSecond}"`, 'the suggestion after the decided one');
    expect(await page!.evaluate('window.buttonsNamed("^Undo$").length > 0')).toBe(true);
    expect(await page!.evaluate('window.orangeButtons()')).toEqual(['Approve']);
    // In use has none: Add rule is outlined.
    await page!.evaluate(`document.querySelector('[data-rules-tab="${IN_USE_TAB}"]').click()`);
    await waitFor(rulesTabDrawn(IN_USE_TAB), 'In use');
    expect(await page!.evaluate('window.orangeButtons()')).toEqual([]);
    // Suggested holds one suggestion at a time, so one Keep area, the page's one orange button.
    await page!.evaluate('history.pushState(null, "", "?source=sample&view=suggested"); dispatchEvent(new PopStateEvent("popstate"))');
    await waitFor('window.buttonsNamed("^Keep area$").length > 0', 'Suggested areas');
    expect(await page!.evaluate('window.orangeButtons()')).toEqual(['Keep area']);
    expect(await page!.evaluate('document.querySelectorAll("[data-slot=suggested-area-card][data-state=approval-requested]").length')).toBe(1);
    await page!.evaluate('window.buttonsNamed("^Keep area$")[0].click()');
    // Kept: a one-line result above the next suggestion, whose Keep area is the orange one now.
    await waitFor(`document.querySelector("[data-slot=suggested-area-card][data-decision=${KEPT}]")`, 'the kept result');
    expect(await page!.evaluate('window.orangeButtons()')).toEqual(['Keep area']);
    await page!.evaluate('history.pushState(null, "", "?source=sample&view=past-focus"); dispatchEvent(new PopStateEvent("popstate"))');
    await waitFor('document.querySelector("[data-slot=month-row]")', 'Past focus');
    expect(await page!.evaluate('window.orangeButtons()')).toEqual([]);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('Suggestions: every decision of the visit keeps its result line with a working Undo, newest first, and a status line says each one; Show it opens the approved rule on In use; the tab counts move and come back', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await desktop();
    await waitFor('window.buttonsNamed("^Approve$").length > 0', 'the current suggestion');
    const heard = 'document.querySelector("[data-slot=rules-heard]")';
    expect(await page!.evaluate(`[${heard}.getAttribute("role"), ${heard}.classList.contains("sr-only"), ${heard}.textContent]`)).toEqual(['status', true, '']);
    const before = await page!.evaluate('window.rulesTabCounts()') as Record<RulesTab, number>;
    // The card: its scope, where it sits, the rule as one statement, how often it was said and one quote.
    const card = await page!.evaluate(`(() => { const card = document.querySelector("[data-slot=rule-suggestion-card]"); return { position: card.querySelector("[data-slot=rule-scope]").nextElementSibling.textContent, statement: card.querySelector("h2").textContent, facts: card.querySelector("[data-slot=suggestion-facts]").textContent, quotes: card.querySelectorAll("blockquote").length }; })()`) as { position: string; statement: string; facts: string; quotes: number };
    expect(card.position).toBe(`1 of ${before[SUGGESTIONS_TAB]} suggestions`);
    expect(card.statement).toBe('When you show numbers: use the real rollup data. Leave it empty rather than simulate or forecast.');
    // What its record counts: a request-progress rule, the requests that showed it.
    expect(card.facts).toMatch(/^Steady4 requests · Last seen /);
    expect(card.quotes).toBe(1);
    // Approve the first, then Reject the next: both results stay, newest first, each with Undo; the status line says each.
    const approved = await page!.evaluate('window.currentRuleId()') as string;
    await page!.evaluate('window.clickNamed("^Approve$")');
    await waitFor(`window.currentRuleId() !== ${JSON.stringify(approved)} && ${heard}.textContent.startsWith("Approved")`, 'the approval');
    const rejected = await page!.evaluate('window.currentRuleId()') as string;
    await page!.evaluate('window.clickNamed("^Reject$")');
    await waitFor(`window.currentRuleId() !== ${JSON.stringify(rejected)} && ${heard}.textContent.startsWith("Rejected")`, 'the rejection');
    expect(await page!.evaluate('[...document.querySelectorAll("[data-slot=decision-result]")].map((result) => result.dataset.decision)')).toEqual([REJECTED, APPROVED]);
    // Each result's buttons are described by its rule's words, so two results' Undo are told apart.
    expect(await page!.evaluate(`[...document.querySelectorAll("[data-slot=decision-result]")].map((result) => [...result.querySelectorAll("button")].map((button) =>
      document.getElementById(button.getAttribute("aria-describedby")).textContent === result.querySelector("[data-slot=decided-rule]").textContent))`)).toEqual([[true], [true, true]]);
    expect(await page!.evaluate('window.rulesTabCounts()')).toEqual({ ...before, [IN_USE_TAB]: before[IN_USE_TAB] + 1, [SUGGESTIONS_TAB]: before[SUGGESTIONS_TAB] - 2, [DISMISSED_TAB]: before[DISMISSED_TAB] + 1 });
    expect(await page!.evaluate('window.rulesTabsShown().map((tab) => tab.count)')).toEqual(RULES_TABS.map((tab) => ({ ...before, [IN_USE_TAB]: before[IN_USE_TAB] + 1, [SUGGESTIONS_TAB]: before[SUGGESTIONS_TAB] - 2, [DISMISSED_TAB]: before[DISMISSED_TAB] + 1 })[tab]));
    // The older one's Undo still works: the approved rule is the card again; the rejected keeps its line.
    await page!.evaluate('[...document.querySelector("[data-slot=decision-result][data-decision=approved]").querySelectorAll("button")].find((button) => window.nameOf(button) === "Undo").click()');
    await waitFor(`window.currentRuleId() === ${JSON.stringify(approved)}`, 'the approved rule back as the card');
    expect(await page!.evaluate(`${heard}.textContent`)).toMatch(/^Put “.+” back in Suggestions$/);
    expect(await page!.evaluate('[...document.querySelectorAll("[data-slot=decision-result]")].map((result) => result.dataset.decision)')).toEqual([REJECTED]);
    // Approved again, then Show it: In use, at the bar's address, with that rule scrolled to.
    await page!.evaluate('window.clickNamed("^Approve$")');
    await waitFor('document.querySelector("[data-slot=decision-result][data-decision=approved]")', 'approved again');
    await page!.evaluate('[...document.querySelector("[data-slot=decision-result][data-decision=approved]").querySelectorAll("button")].find((button) => window.nameOf(button) === "Show it").click()');
    await waitFor(`${rulesTabDrawn(IN_USE_TAB)} && document.getElementById(${JSON.stringify(`rule-${approved}`)})`, 'the approved rule on In use');
    expect(await page!.evaluate('new URLSearchParams(location.search).has("tab")')).toBe(false);
    await waitFor(`(() => { const box = document.getElementById(${JSON.stringify(`rule-${approved}`)}).getBoundingClientRect(); return box.top >= 0 && box.top < innerHeight; })()`, 'the approved rule in view');
    // Show it went with Suggestions: the shown rule's row has focus, not the page body.
    await waitFor(`document.activeElement === document.getElementById(${JSON.stringify(`rule-${approved}`)}).querySelector(":scope > button")`, 'focus on the shown rule');
    // The results go with the tab, as Suggested's do (Phase 7); the decisions stay saved.
    const counts = await page!.evaluate('window.rulesTabCounts()');
    await page!.evaluate('history.back()');
    await waitFor(rulesTabDrawn(SUGGESTIONS_TAB), 'Suggestions again');
    expect(await page!.evaluate('document.querySelectorAll("[data-slot=decision-result]").length')).toBe(0);
    expect(await page!.evaluate('window.rulesTabCounts()')).toEqual(counts);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('Dismissed lists the rejected rules whole, an earlier visit\'s too, each with Undo, which puts it back in Suggestions with a receipt whose Undo rejects it again', async () => {
  try {
    await openPage(rulesAt(DISMISSED_TAB));
    await desktop();
    await waitFor(rulesTabDrawn(DISMISSED_TAB), 'Dismissed');
    expect(await page!.evaluate('document.querySelector("[data-rules-content]").innerText')).toContain('No rejected rules.');
    // Rejected on Suggestions (the sample's own save), then put back from Dismissed.
    await page!.evaluate(`document.querySelector('[data-rules-tab="${SUGGESTIONS_TAB}"]').click()`);
    await waitFor('window.buttonsNamed("^Reject$").length > 0', 'Suggestions');
    const rejected = await page!.evaluate('window.currentRuleId()') as string;
    const counts = await page!.evaluate('window.rulesTabCounts()') as Record<RulesTab, number>;
    await page!.evaluate('window.clickNamed("^Reject$")');
    await waitFor(`window.currentRuleId() !== ${JSON.stringify(rejected)}`, 'the rejection');
    await page!.evaluate(`document.querySelector('[data-rules-tab="${DISMISSED_TAB}"]').click()`);
    const row = `document.querySelector('[data-dismissed-rule="${rejected}"]')`;
    await waitFor(row, 'the rejected rule on Dismissed');
    expect(await page!.evaluate(`window.showsWhole(${row}.querySelector("span span"))`)).toBe(true);
    // Its Undo is described by its words (each row's Undo is told apart).
    expect(await page!.evaluate(`document.getElementById(${row}.querySelector("button").getAttribute("aria-describedby").split(" ")[0]).innerText`)).toContain('the real rollup data');
    await pressEnterOn(`${row}.querySelector("button")`);
    await waitFor(`!${row} && document.querySelector("[data-slot=rule-receipt]")`, 'the rule back in Suggestions');
    expect(await page!.evaluate('window.rulesTabCounts()')).toEqual(counts);
    // Its Undo went with its row and no row is left: the line saying so has focus, with the ring.
    await waitFor('document.activeElement.hasAttribute("data-dismissed-focus")', 'focus on the empty line');
    expect(await page!.evaluate('window.focusInfo()')).toMatchObject({ focusVisible: true, ring: true });
    expect(await page!.evaluate('document.querySelector("[data-slot=rule-receipt]").innerText')).toMatch(/Put “.+” back in Suggestions\./);
    // The receipt's Undo rejects it again; the receipt goes, and the rule's own Undo has focus.
    await pressEnterOn('[...document.querySelector("[data-slot=rule-receipt]").querySelectorAll("button")].find((button) => window.nameOf(button) === "Undo")');
    await waitFor(`${row} && !document.querySelector("[data-slot=rule-receipt]")`, 'rejected again');
    await waitFor(`document.activeElement === ${row}.querySelector("button")`, 'focus on the rule\'s Undo');
    // A second rejected rule; Undo on the first of the two rows: the Undo of the row that took its place has focus.
    await page!.evaluate(`document.querySelector('[data-rules-tab="${SUGGESTIONS_TAB}"]').click()`);
    await waitFor('window.buttonsNamed("^Reject$").length > 0', 'Suggestions again');
    const another = await page!.evaluate('window.currentRuleId()') as string;
    await page!.evaluate('window.clickNamed("^Reject$")');
    await waitFor(`window.currentRuleId() !== ${JSON.stringify(another)}`, 'the second rejection');
    await page!.evaluate(`document.querySelector('[data-rules-tab="${DISMISSED_TAB}"]').click()`);
    await waitFor('document.querySelectorAll("[data-dismissed-rule]").length === 2', 'two rejected rules');
    const [first, second] = await page!.evaluate('[...document.querySelectorAll("[data-dismissed-rule]")].map((entry) => entry.dataset.dismissedRule)') as string[];
    await pressEnterOn(`document.querySelector('[data-dismissed-rule="${first}"] button')`);
    await waitFor(`!document.querySelector('[data-dismissed-rule="${first}"]') && document.activeElement === document.querySelector('[data-dismissed-rule="${second}"] button')`, 'focus on the next row\'s Undo');
    // Rejected before this visit: dismissed in the saved rules, with no decision made on this page.
    await addToModel({ rules: `[{ ...${waitingRule('rejected-earlier', 'Ask before deleting a branch that has no pull request.', 2, 9)}, status: ${JSON.stringify(DISMISSED_STATUS)} }]` });
    await waitFor('document.querySelector("[data-dismissed-rule=rejected-earlier]")', 'the earlier rejection');
    expect(await page!.evaluate('document.querySelector("[data-dismissed-rule=rejected-earlier]").innerText')).toContain('Ask before deleting a branch that has no pull request.');
    expect(await page!.evaluate('[...document.querySelector("[data-dismissed-rule=rejected-earlier]").querySelectorAll("button")].map((button) => window.nameOf(button))')).toEqual(['Undo']);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('Preview rules file opens MY-RULES.md with Copy path, Copy and its lines; Evidence strength says what the three bars mean', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await desktop();
    await waitFor('window.buttonsNamed("^Approve$").length > 0', 'Suggestions');
    expect(await page!.evaluate('[...document.querySelectorAll("[role=group][aria-label=\'More about your rules\'] button")].map((button) => window.nameOf(button))')).toEqual(['Evidence strength', 'Preview rules file']);
    await page!.evaluate('window.clickNamed("^Evidence strength$")');
    await waitFor('document.querySelector("[role=dialog]")', 'Evidence strength');
    const strength = await page!.evaluate('document.querySelector("[role=dialog]").innerText') as string;
    for (const words of ['Evidence strength', 'half after a week', 'Strong', 'Steady', 'Light']) expect(strength).toContain(words);
    await press('Escape');
    await waitFor('!document.querySelector("[role=dialog]")', 'the dialog to close');
    await page!.evaluate(`document.querySelector('[data-rules-tab="${IN_USE_TAB}"]').click()`);
    await waitFor(rulesTabDrawn(IN_USE_TAB), 'In use');
    // In use has only the preview.
    expect(await page!.evaluate('[...document.querySelectorAll("[role=group][aria-label=\'More about your rules\'] button")].map((button) => window.nameOf(button))')).toEqual(['Preview rules file']);
    await page!.evaluate('window.clickNamed("^Preview rules file$")');
    await waitFor('document.querySelector("[role=dialog] ol li")', 'the file preview');
    const dialog = 'document.querySelector("[role=dialog]")';
    expect(await page!.evaluate(`${dialog}.querySelector("h2").textContent`)).toBe('~/.claude-mem/MY-RULES.md');
    expect(await page!.evaluate(`[...${dialog}.querySelectorAll("button")].map((button) => window.nameOf(button)).filter((name) => /^Copy/.test(name))`)).toEqual(['Copy path', 'Copy']);
    expect(await page!.evaluate(`${dialog}.querySelector("ol li").innerText`)).toContain('# My Rules');
    // The file holds the rules in use that are on: one line per rule, under its scope's heading.
    const loaded = await page!.evaluate('document.querySelectorAll("[data-rule-row][data-rule-status=on]").length') as number;
    expect(await page!.evaluate(`[...${dialog}.querySelectorAll("ol li")].filter((line) => /^\\d+\\s*- /.test(line.innerText)).length`)).toBe(loaded);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('the bottom bar never covers Approve or Reject at 390, at any scroll position through Suggestions', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await phone();
    await waitFor('window.buttonsNamed("^Approve$").length > 0 && window.bottomBar()', 'the current rule and the bottom bar');
    // Nothing scrolls sideways, at the width named: the window is that wide, the page that wide or a classic scrollbar
    // narrower (Linux CI draws a 15px one; a touch phone none), and nothing runs past it.
    expect(pageFitsTheWindow(await page!.evaluate(PAGE_WIDTHS), 390, { touch: true })).toMatchObject(FITS_THE_WINDOW);
    // From the top of the page to past the end of the tab, in 8px steps (finer than the 44px buttons, so no position
    // where the bar could cover one is skipped). Each step waits a frame for layout and sticky offsets.
    const covered = await page!.evaluate(`(async () => {
      const end = Math.min(document.querySelector('[data-rules-content]').getBoundingClientRect().bottom + scrollY, document.documentElement.scrollHeight - innerHeight);
      const covered = [];
      let positions = 0;
      for (let y = 0; y <= end; y += 8) {
        scrollTo(0, y);
        await new Promise(requestAnimationFrame);
        positions++;
        const under = window.decisionButtonsUnderBar();
        if (under.length) covered.push(y + ': ' + under.join(', '));
      }
      return { positions, covered };
    })()`);
    expect(covered.positions).toBeGreaterThan(20);
    expect(covered.covered).toEqual([]);
    // And with either button focused (the scroll padding keeps a focused control clear of the bar).
    for (const name of ['Approve', 'Reject']) {
      await page!.evaluate(`window.scrollTo(0, 0); window.buttonsNamed("^${name}$")[0].focus()`);
      await page!.settle();
      expect(await page!.evaluate('window.decisionButtonsUnderBar()')).toEqual([]);
    }
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

// The longest waiting rule on the owner's data is 180 characters (one sentence, no "when"); this one is as long.
const LONG_RULE = 'Carry each agreed change through review, merge and release on your own, check the result on the real install afterwards, and report what shipped instead of stopping to ask again later.';

it.skipIf(!chromeExecutablePath)('at 390 a long rule’s statement is whole on the first screen and while Approve or Reject has focus; decided, it still shows whole, on Dismissed too', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await waitFor('window.buttonsNamed("^Approve$").length > 0', 'the current rule');
    expect(LONG_RULE.length).toBeGreaterThanOrEqual(180);
    // The strongest waiting rule, drawn first when the tab mounts.
    await addToModel({ rules: `[${waitingRule('long-rule', LONG_RULE, 40, 0)}]` });
    await remount(`rules&tab=${SUGGESTIONS_TAB}`);
    await waitFor('window.currentRuleId() === "long-rule"', 'the long rule as the card');
    await phone();
    const statement = 'document.querySelector("[data-slot=rule-suggestion-card] h2")';
    expect(await page!.evaluate(`window.hiddenParts(${statement})`)).toEqual([]);
    for (const name of ['Approve', 'Reject']) {
      await page!.evaluate(`window.scrollTo(0, 0); window.buttonsNamed("^${name}$")[0].focus()`);
      await page!.settle();
      expect(await page!.evaluate(`window.hiddenParts(${statement})`)).toEqual([]);
      expect(await page!.evaluate('window.decisionButtonsUnderBar()')).toEqual([]);
    }
    // Rejected, the whole rule shows in its result and on Dismissed. The sample source saves only its own rules, so this
    // save answers as the worker does: the model with the rule dismissed.
    await page!.evaluate(`window.store.setState({ saveRuleChange: async (change) => {
      const state = window.store.getState();
      const model = state.work.load.model;
      const saved = { ...model, rules: model.rules.map((rule) => rule.id === change.ruleId ? { ...rule, status: 'dismissed' } : rule) };
      state.receiveWorkModel(saved);
      return { model: saved, savedRuleId: null };
    } })`);
    await page!.evaluate('window.clickNamed("^Reject$")');
    await waitFor(`document.querySelector("[data-slot=decision-result][data-decision=${REJECTED}] [data-slot=decided-rule]")`, 'the rejected result');
    const result = `document.querySelector("[data-slot=decision-result] [data-slot=decided-rule]")`;
    expect(await page!.evaluate(`${result}.textContent`)).toBe(LONG_RULE);
    expect(await page!.evaluate(`window.showsWhole(${result})`)).toBe(true);
    await page!.evaluate(`document.querySelector('[data-rules-tab="${DISMISSED_TAB}"]').click()`);
    await waitFor('document.querySelector("[data-dismissed-rule=long-rule]")', 'the rule on Dismissed');
    expect(await page!.evaluate('window.showsWhole(document.querySelector("[data-dismissed-rule=long-rule] span span"))')).toBe(true);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('the rule editor’s Save waits with its reason until “Then” has words, saves nothing meanwhile, and opens clean after a save', async () => {
  try {
    await openPage(rulesAt(IN_USE_TAB));
    await desktop();
    await waitFor('window.buttonsNamed("Add rule").length > 0', 'Add rule');
    const rulesBefore = await page!.evaluate('window.store.getState().work.load.model.rules.length');
    await page!.evaluate('window.clickNamed("Add rule")');
    await waitFor('document.querySelector("[role=dialog] #rule-then")', 'the rule editor');
    const save = () => page!.evaluate(`(() => {
      const button = [...document.querySelectorAll('[role=dialog] button')].find((element) => /^Save rule/.test(window.nameOf(element)));
      const reason = button.getAttribute('aria-describedby') ? document.getElementById(button.getAttribute('aria-describedby')) : null;
      return { ariaDisabled: button.getAttribute('aria-disabled'), cursor: getComputedStyle(button).cursor, reason: reason?.textContent ?? null, reasonVisible: !!reason && reason.getBoundingClientRect().height > 0 };
    })()`);
    expect(await save()).toEqual({ ariaDisabled: 'true', cursor: 'not-allowed', reason: 'Save waits for the “Then” part: what the agent should do.', reasonVisible: true });
    // "Then" is marked required, has Cancel beside Save, and its example sits under the field.
    expect(await page!.evaluate('document.querySelector("[role=dialog] label[for=rule-then] [data-slot=label-required]") !== null')).toBe(true);
    expect(await page!.evaluate('[...document.querySelectorAll("[role=dialog] button")].some((button) => window.nameOf(button) === "Cancel")')).toBe(true);
    expect(await page!.evaluate('document.getElementById(document.getElementById("rule-then").getAttribute("aria-describedby")).textContent')).toMatch(/^Example: /);
    // Pressing the waiting Save does nothing: the dialog stays and no rule is added.
    await page!.evaluate('[...document.querySelectorAll("[role=dialog] button")].find((element) => /^Save rule/.test(window.nameOf(element))).click()');
    await page!.settle();
    expect(await page!.evaluate('!!document.querySelector("[role=dialog]")')).toBe(true);
    expect(await page!.evaluate('window.store.getState().work.load.model.rules.length')).toBe(rulesBefore);
    // Words in "Then": Save is ready, the reason line is gone, and "Reads as" shows the finished rule.
    await page!.evaluate('document.getElementById("rule-then").focus()');
    await page!.send('Input.insertText', { text: 'look up how we did that last time' });
    await page!.settle();
    expect(await save()).toEqual({ ariaDisabled: null, cursor: 'pointer', reason: null, reasonVisible: false });
    expect(await page!.evaluate('document.querySelector("[data-slot=rule-reads-as]")?.textContent')).toBe('look up how we did that last time');
    // Saved with a real press (the mouse moves focus off "Then", which used to mark it as left empty), then opened
    // again: no error yet. The new rule is in use, and the receipt names it.
    const saveAt = await page!.evaluate('(() => { const box = [...document.querySelectorAll("[role=dialog] button")].find((element) => /^Save rule/.test(window.nameOf(element))).getBoundingClientRect(); return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }; })()');
    for (const type of ['mousePressed', 'mouseReleased']) await page!.send('Input.dispatchMouseEvent', { type, x: saveAt.x, y: saveAt.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    await waitFor('!document.querySelector("[role=dialog]")', 'the editor to close after saving');
    expect(await page!.evaluate('window.store.getState().work.load.model.rules.length')).toBe(rulesBefore + 1);
    expect(await page!.evaluate('document.querySelector("[data-slot=rule-receipt]").innerText')).toContain('Added “look up how we did that last time” under Everywhere.');
    expect(await page!.evaluate('[...document.querySelectorAll("[data-rule-row] > button")].some((button) => button.innerText.startsWith("look up how we did that last time"))')).toBe(true);
    await page!.evaluate('window.clickNamed("Add rule")');
    await waitFor('document.querySelector("[role=dialog] #rule-then")', 'the rule editor again');
    expect(await page!.evaluate('document.getElementById("rule-then").value')).toBe('');
    expect(await page!.evaluate('document.getElementById("rule-then").getAttribute("aria-invalid")')).toBeNull();
    expect(await page!.evaluate('document.querySelector("[role=dialog]").textContent.includes("This part is required")')).toBe(false);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('See all suggestions lists every other waiting one, 50 at a time, and says how many are left (G4, the shared rows)', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await desktop();
    await waitFor('window.buttonsNamed("^Approve$").length > 0', 'the current rule');
    // 60 waiting rules: the sample's first waiting rule, copied with new ids.
    await page!.evaluate(`(() => {
      const state = window.store.getState();
      const model = state.work.load.model;
      const waiting = model.rules.find((rule) => rule.status === 'suggested');
      const extra = Array.from({ length: 60 - model.rules.filter((rule) => rule.status === 'suggested').length }, (_, index) => ({ ...waiting, id: 'copy-' + index, then: waiting.then + ' (' + index + ')' }));
      state.receiveWorkModel({ ...model, rules: [...model.rules, ...extra] });
    })()`);
    await waitFor('document.querySelectorAll("[data-up-next] [data-slot=queue-row]").length === 2', 'Up next');
    await page!.evaluate('window.clickNamed("^See all suggestions")');
    await waitFor('document.querySelector("[data-up-next] [data-list-row]")', 'every other suggestion');
    // 50 rows drawn of the 59 besides the card, and how many are left.
    expect(await page!.evaluate('document.querySelector("[data-up-next] h2").textContent')).toBe('All other suggestions · 59');
    expect(await page!.evaluate('document.querySelectorAll("[data-up-next] [data-list-row]").length')).toBe(50);
    await page!.evaluate('window.clickNamed("^Show 9 more · 9 left$")');
    await waitFor('document.querySelectorAll("[data-up-next] [data-list-row]").length === 59', 'all 59 rows');
    // A row pressed is the card; Show fewer brings Up next back.
    const [, pick] = await page!.evaluate('[...document.querySelectorAll("[data-up-next] [data-slot=queue-row]")].map((row) => row.dataset.ruleId)') as string[];
    await page!.evaluate(`document.querySelector('[data-up-next] [data-slot=queue-row][data-rule-id="${pick}"]').click()`);
    await waitFor(`window.currentRuleId() === "${pick}"`, 'the picked rule as the card');
    await page!.evaluate('window.clickNamed("^Show fewer")');
    await waitFor('document.querySelector("[data-up-next] h2").textContent === "Up next"', 'Up next again');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('a quote’s time opens its sources on press and closes with its close button or Escape, back on the chip (G10)', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await desktop();
    await waitFor('document.querySelector("[data-slot=rule-suggestion-card] blockquote [aria-haspopup=dialog]")', 'the quote chip');
    const chip = 'document.querySelector("[data-slot=rule-suggestion-card] blockquote [aria-haspopup=dialog]")';
    expect(await page!.evaluate(`${chip}.tagName`)).toBe('BUTTON');
    // Under the quote: where it was said, then its time.
    expect(await page!.evaluate(`${chip}.closest("footer").innerText.split("\\n")[0]`)).toMatch(/^Your prompt/);
    await pressEnterOn(chip);
    await waitFor('document.querySelector("[data-slot=popover-content] table")', 'the sources panel');
    // This quote's row is marked, and its words are whole (no "…").
    expect(await page!.evaluate('document.querySelector("[data-slot=popover-content] tr[aria-current=true] td").textContent.includes("…")')).toBe(false);
    await page!.evaluate('[...document.querySelectorAll("[data-slot=popover-content] button")].find((button) => window.nameOf(button) === "Close").click()');
    await waitFor('!document.querySelector("[data-slot=popover-content]")', 'the panel to close');
    expect(await page!.evaluate(`document.activeElement === ${chip}`)).toBe(true);
    await press('Enter');
    await waitFor('document.querySelector("[data-slot=popover-content]")', 'the panel to open again');
    await press('Escape');
    await waitFor('!document.querySelector("[data-slot=popover-content]")', 'Escape to close the panel');
    expect(await page!.evaluate(`document.activeElement === ${chip}`)).toBe(true);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('swiping the current rule sideways shows what letting go does and decides past 96px; a drag up the card shows nothing', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await phone();
    await waitFor('document.querySelector("[data-slot=swipe-to-decide]")', 'the swipeable rule');
    const startOf = `(() => { document.querySelector("[data-rules-content]").scrollIntoView({ block: "start" }); const box = document.querySelector("[data-slot=swipe-to-decide] [data-slot=suggestion-facts]").getBoundingClientRect(); return { x: Math.round(box.left + 40), y: Math.round(box.top + box.height / 2) }; })()`;
    const start = await page!.evaluate(startOf) as { x: number; y: number };
    await page!.settle();
    // A mostly vertical drag is the page's: the card lets the browser pan vertically, and shows no strip on the way.
    expect(await page!.evaluate('getComputedStyle(document.querySelector("[data-slot=swipe-to-decide] .transform-3d")).touchAction')).toBe('pan-y');
    const touch = (type: string, x: number, y: number) => page!.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await touch('touchStart', start.x, start.y);
    const stripsOnTheWayUp: number[] = [];
    for (let step = 1; step <= 10; step++) {
      await touch('touchMove', start.x + step * 2, start.y - step * 16);
      if (await page!.evaluate('!!document.querySelector("[data-slot=swipe-strip]")')) stripsOnTheWayUp.push(step);
    }
    // The finger rests before it lifts, so the drag leaves no fling. A fling kept the page scrolling into the sideways
    // drag below (on a busy machine scrollY went 257, 274, 327 through it), and Chrome then took that touch for the
    // scroll: no strip. Five rests of four frames each (settle), about a third of a second at 60Hz: measured on this Mac
    // under ten busy processes, 1 run in 4 failed without them and 8 of 8 passed with them (2026-11-28).
    for (let rest = 0; rest < 5; rest++) { await touch('touchMove', start.x + 20, start.y - 160); await page!.settle(); }
    await touch('touchEnd', start.x + 20, start.y - 160);
    await page!.settle();
    expect(stripsOnTheWayUp).toEqual([]);
    expect(await page!.evaluate('document.querySelector("[data-slot=decision-result]")')).toBeNull();
    // A sideways drag shows the strip, then "Let go to …" past the distance, and decides on release.
    const side = await page!.evaluate(startOf) as { x: number; y: number };
    await page!.settle();
    await touch('touchStart', side.x, side.y);
    for (let x = side.x + 10; x <= side.x + 60; x += 10) await touch('touchMove', x, side.y);
    await page!.settle();
    expect(await page!.evaluate('document.querySelector("[data-slot=swipe-strip]")?.textContent')).toBe('Approve');
    expect(await page!.evaluate('document.querySelector("[data-slot=swipe-progress] p")?.textContent')).toBe('Swipe further to approve');
    for (let x = side.x + 70; x <= side.x + 130; x += 10) await touch('touchMove', x, side.y);
    await page!.settle();
    expect(await page!.evaluate('document.querySelector("[data-slot=swipe-progress] p")?.textContent')).toBe('Let go to approve');
    // Nothing scrolls sideways, at the width named: the window is that wide, the page that wide or a classic scrollbar
    // narrower (Linux CI draws a 15px one; a touch phone none), and nothing runs past it.
    expect(pageFitsTheWindow(await page!.evaluate(PAGE_WIDTHS), 390, { touch: true })).toMatchObject(FITS_THE_WINDOW);
    await touch('touchEnd', side.x + 130, side.y);
    await waitFor(`document.querySelector("[data-slot=decision-result][data-decision=${APPROVED}]")`, 'the decision from the swipe');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('a swipe the browser cancels past 96px decides nothing, either way; the next swipe still decides', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await phone();
    await waitFor('document.querySelector("[data-slot=swipe-to-decide]")', 'the swipeable rule');
    const start = await page!.evaluate('(() => { document.querySelector("[data-rules-content]").scrollIntoView({ block: "start" }); const box = document.querySelector("[data-slot=swipe-to-decide] [data-slot=suggestion-facts]").getBoundingClientRect(); return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }; })()') as { x: number; y: number };
    await page!.settle();
    const touch = (type: string, x?: number) => page!.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: start.y }] });
    const swipePastTheDistance = async (way: 1 | -1, words: string) => {
      await touch('touchStart', start.x);
      for (let distance = 10; distance <= 130; distance += 10) await touch('touchMove', start.x + way * distance);
      await waitFor(`document.querySelector("[data-slot=swipe-progress] p")?.textContent === ${JSON.stringify(words)}`, words);
    };
    const waiting = 'document.querySelector("[data-slot=swipe-to-decide] [data-slot=rule-suggestion-card]").textContent';
    const rule = await page!.evaluate(waiting);
    for (const [way, words] of [[1, 'Let go to approve'], [-1, 'Let go to reject']] as const) {
      await swipePastTheDistance(way, words);
      // The system took the touch (an incoming call, an app switch): the finger never let go.
      await touch('touchCancel');
      await waitFor('!document.querySelector("[data-slot=swipe-strip]")', 'the strip to leave');
      await page!.settle();
      expect(await page!.evaluate('document.querySelector("[data-slot=decision-result]")?.dataset.decision ?? null')).toBeNull();
      expect(await page!.evaluate(waiting)).toBe(rule);
    }
    await swipePastTheDistance(1, 'Let go to approve');
    await touch('touchEnd');
    await waitFor(`document.querySelector("[data-slot=decision-result][data-decision=${APPROVED}]")`, 'the decision from the swipe');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('a tap on the current rule leaves its card flat and fully opaque; a mouse over it still tilts it until it leaves', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await phone();
    await waitFor('document.querySelector("[data-slot=swipe-to-decide]")', 'the swipeable rule');
    // Near the card's left edge, where the tilt is strongest.
    const point = await page!.evaluate('(() => { const box = document.querySelector("[data-slot=swipe-to-decide] [data-slot=suggestion-facts]").getBoundingClientRect(); return { x: Math.round(box.left + 5), y: Math.round(box.top + box.height / 2) }; })()') as { x: number; y: number };
    const look = '(() => { const { transform, opacity } = getComputedStyle(document.querySelector("[data-slot=swipe-to-decide] .transform-3d")); return `${transform} ${opacity}`; })()';
    const FLAT = 'none 1';
    expect(await page!.evaluate(look)).toBe(FLAT);
    await page!.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page!.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    // Thirty frames, about half a second: the browser sends a mousemove after a tap, and no mouseleave until another tap.
    expect(await page!.evaluate(`new Promise((resolve) => { const seen = new Set(); let left = 30; const step = () => { seen.add(${look}); if (--left) requestAnimationFrame(step); else resolve([...seen]); }; requestAnimationFrame(step); })`)).toEqual([FLAT]);
    const mouse = (x: number, y: number) => page!.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await mouse(point.x, point.y);
    await waitFor(`${look} !== ${JSON.stringify(FLAT)}`, 'the card to tilt under a mouse');
    await mouse(point.x, 2);
    await waitFor(`${look} === ${JSON.stringify(FLAT)}`, 'the card to level once the mouse leaves');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('a failed save reads in plain words with the cause under Details, and focus stays where the person can go on (G17, M5)', async () => {
  try {
    await openPage(`${rulesAt(SUGGESTIONS_TAB)}&sample-state=${sampleState('rule-saves-fail')}`);
    await desktop();
    await waitFor('window.buttonsNamed("^Approve$").length > 0', 'the current rule');
    const cardBefore = await page!.evaluate('window.currentRuleId()');
    await pressEnterOn('window.buttonsNamed("^Approve$")[0]');
    await waitFor('document.querySelector("[data-slot=rule-change-failed]")', 'the failure line');
    const failure = 'document.querySelector("[data-slot=rule-change-failed]")';
    expect(await page!.evaluate(`${failure}.querySelector("p").textContent`)).toBe('The rule change was not saved.');
    // The raw cause is folded until Details opens, and nowhere else on the page.
    expect(await page!.evaluate('document.body.innerText.includes("SQLITE_BUSY")')).toBe(false);
    expect(await page!.evaluate('window.currentRuleId()')).toBe(cardBefore);
    expect(await page!.evaluate('window.focusInfo().name')).toBe('Approve');
    expect(await page!.evaluate('document.querySelector("[data-slot=rule-receipt], [data-slot=decision-result]")')).toBeNull();
    await page!.evaluate(`${failure}.querySelector("[data-slot=collapsible-fold-trigger]").click()`);
    await page!.settle();
    expect(await page!.evaluate(`${failure}.textContent`)).toContain('SQLITE_BUSY');
    // The rule editor's failure and "Load my rules into Claude Code" read the same way.
    await page!.evaluate(`document.querySelector('[data-rules-tab="${IN_USE_TAB}"]').click()`);
    await waitFor('window.buttonsNamed("Add rule").length > 0', 'In use');
    await page!.evaluate('window.clickNamed("Add rule")');
    await waitFor('document.querySelector("[role=dialog] #rule-then")', 'the rule editor');
    await page!.evaluate('document.getElementById("rule-then").focus()');
    await page!.send('Input.insertText', { text: 'say which file a change lives in' });
    await page!.settle();
    await page!.evaluate('[...document.querySelectorAll("[role=dialog] button")].find((element) => /^Save rule/.test(window.nameOf(element))).click()');
    await waitFor('document.querySelector("[role=dialog] [data-slot=rule-save-failed]")', 'the editor’s failure line');
    expect(await page!.evaluate('document.querySelector("[role=dialog] [data-slot=rule-save-failed]").innerText.includes("SQLITE_BUSY")')).toBe(false);
    expect(await page!.evaluate('document.querySelector("[role=dialog] [data-slot=rule-save-failed]").textContent')).toContain('The rule was not saved.');
    // Closing with typed words asks first (D b8 M173): discard them.
    await press('Escape');
    await waitFor('window.buttonsNamed("^Discard$").length > 0', 'the discard question');
    await page!.evaluate('window.clickNamed("^Discard$")');
    await waitFor('!document.querySelector("[role=dialog]")', 'the editor to close');
    await page!.evaluate('window.clickNamed("^Preview rules file$")');
    await waitFor('window.buttonsNamed("^Load my rules into Claude Code$").length > 0', 'the preview with Load');
    await page!.evaluate('window.clickNamed("^Load my rules into Claude Code$")');
    await waitFor('document.querySelector("[data-slot=rules-load-failed]")', 'the load failure line');
    expect(await page!.evaluate('document.querySelector("[data-slot=rules-load-failed] p").textContent')).toBe('Your rules were not loaded into Claude Code.');
    expect(await page!.evaluate('document.body.innerText.includes("EACCES")')).toBe(false);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('focus after a press lands where the person can go on, with the focus ring, never on the page body (M5)', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await desktop();
    await waitFor('window.buttonsNamed("^Approve$").length > 0', 'the current rule');
    // The first rule's extra quotes, opened. The next rule's card opens with its own folds closed (quality L5).
    const moreQuotes = 'document.querySelector("[data-slot=rule-suggestion-card] [data-slot=more-quotes] [data-slot=collapsible-fold-trigger]")';
    await page!.evaluate(`${moreQuotes}.click()`);
    await waitFor(`${moreQuotes}.dataset.state === "open"`, 'the quotes fold to open');
    // A row of Up next pressed: its rule is the card and its statement has focus.
    const first = await page!.evaluate('window.currentRuleId()');
    await pressEnterOn('document.querySelector("[data-up-next] [data-slot=queue-row]")');
    await waitFor(`window.currentRuleId() !== "${first}" && document.activeElement.hasAttribute("data-suggestion-focus")`, 'the picked rule');
    expect(await page!.evaluate('window.focusInfo()')).toMatchObject({ suggestionTarget: true, focusVisible: true, ring: true });
    expect(await page!.evaluate(`${moreQuotes}?.dataset.state ?? "closed"`)).toBe('closed');
    // Approve: the next rule's statement has focus.
    const second = await page!.evaluate('window.currentRuleId()');
    await pressEnterOn('window.buttonsNamed("^Approve$")[0]');
    await waitFor(`window.currentRuleId() !== "${second}" && document.activeElement.hasAttribute("data-suggestion-focus")`, 'focus on the next statement');
    expect(await page!.evaluate('window.focusInfo()')).toMatchObject({ suggestionTarget: true, focusVisible: true, ring: true });
    // Decide every rule left: the newest result takes focus.
    for (let left = 0; left < 10 && await page!.evaluate('!!window.currentRuleId()'); left++) {
      const shown = await page!.evaluate('window.currentRuleId()');
      await pressEnterOn('window.buttonsNamed("^Approve$")[0]');
      await waitFor(`window.currentRuleId() !== "${shown}"`, 'the decision to land');
    }
    await waitFor('document.activeElement.dataset.slot === "decision-result"', 'focus on the newest result');
    expect(await page!.evaluate('window.focusInfo()')).toMatchObject({ slot: 'decision-result', suggestionTarget: true, focusVisible: true, ring: true });
    expect(await page!.evaluate('document.activeElement === document.querySelector("[data-slot=decision-result]")')).toBe(true);
    // Undo on that result: the rule is the card again, and its statement has focus.
    await pressEnterOn('[...document.querySelector("[data-slot=decision-result]").querySelectorAll("button")].find((button) => window.nameOf(button) === "Undo")');
    await waitFor('window.currentRuleId() && document.activeElement.hasAttribute("data-suggestion-focus")', 'focus on the undone rule');
    expect(await page!.evaluate('window.focusInfo()')).toMatchObject({ suggestionTarget: true, focusVisible: true });
    // Edit first, then Save and approve: the button that opened the editor went with its card, so focus lands on the
    // tab's target (here the newest result), not the page body.
    await pressEnterOn('window.buttonsNamed("^Edit first$")[0]');
    await waitFor('document.querySelector("[role=dialog] #rule-then")', 'the editor');
    await page!.evaluate('[...document.querySelectorAll("[role=dialog] button")].find((element) => /^Save and approve/.test(window.nameOf(element))).click()');
    await waitFor('!document.querySelector("[role=dialog]")', 'the editor to close');
    await waitFor('document.activeElement !== document.body', 'focus to land');
    expect(await page!.evaluate('window.focusInfo()')).toMatchObject({ suggestionTarget: true });
    expect(await page!.evaluate('document.querySelector("[data-slot=rules-heard]").textContent')).toMatch(/^Edited and approved “.+”$/);
    // A rule in use edited into another scope is drawn again there, closed, so its Edit rule went with it: the rule's
    // row has focus.
    const edited = 'document.getElementById("rule-decide-not-counts")';
    await page!.evaluate(`document.querySelector('[data-rules-tab="${IN_USE_TAB}"]').click()`);
    await waitFor(edited, 'In use');
    await page!.evaluate(`${edited}.querySelector("button").click()`);
    await waitFor(`${edited}.querySelector("[role=switch]")`, 'the row opened');
    await pressEnterOn(`[...${edited}.querySelectorAll("button")].find((button) => window.nameOf(button) === "Edit rule")`);
    await waitFor('document.querySelector("[role=dialog] #rule-scope")', 'the editor');
    await mousePress('document.getElementById("rule-scope")');
    await waitFor('document.querySelector("[role=listbox]")', 'the scopes');
    await mousePress('[...document.querySelectorAll("[role=option]")].find((option) => option.textContent.trim() === "claude-mem")');
    await waitFor('!document.querySelector("[role=listbox]")', 'the scope chosen');
    await page!.evaluate('[...document.querySelectorAll("[role=dialog] button")].find((element) => /^Save rule/.test(window.nameOf(element))).click()');
    await waitFor('!document.querySelector("[role=dialog]")', 'the editor to close');
    await waitFor(`${edited}.closest("[data-rules-scope]").dataset.rulesScope === "claude-mem" && document.activeElement === ${edited}.querySelector(":scope > button")`, 'focus on the edited rule\'s row');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('a failed review is one line under My Rules\' title; Review details opens Machine and sync, with the cause and the last good run marked as earlier', async () => {
  try {
    await openPage(`${rulesAt(IN_USE_TAB)}&sample-state=${sampleState('refresh-failed')}`);
    await desktop();
    await waitFor('document.querySelector("[data-review-failed-line]") && document.querySelector("[data-rule-row]")', 'the failure line and the rules in use');
    // One line, right under the page's title (design pass Phase 4): no refresh box, no refresh line, no button for it.
    expect(await page!.evaluate('document.querySelectorAll("[data-review-failed-line]").length')).toBe(1);
    expect(await page!.evaluate('document.querySelector("main h1").nextElementSibling.matches("[data-review-failed-line]")')).toBe(true);
    const line = await page!.evaluate('document.querySelector("[data-review-failed-line]").innerText');
    expect(line).toContain('Review failed at');
    expect(line).toContain('Last reviewed at');
    expect(line).not.toContain('preferences[3]');
    expect(await page!.evaluate('[document.querySelectorAll("[data-slot=learning-run-failed], [data-focus-review], [data-refresh-line]").length, document.querySelectorAll("[data-slot=learning-run-numbers]").length]')).toEqual([0, 0]);
    expect(await page!.evaluate('window.buttonsNamed("^(Try again|Try review again|Refresh|Review now)").map((button) => window.nameOf(button))')).toEqual([]);
    // Review details is a real link to Machine and sync, and a press moves there in the page.
    const details = '[...document.querySelectorAll("[data-review-failed-line] a[href]")].find((link) => link.textContent.trim() === "Review details")';
    expect(await page!.evaluate(`new URL(${details}.href).searchParams.get('view')`)).toBe('machine');
    await page!.evaluate(`${details}.click()`);
    await waitFor('new URLSearchParams(location.search).get("view") === "machine" && document.querySelector("[data-focus-review=failed]")', 'Machine and sync with the failed review');
    const review = 'document.querySelector("[data-focus-review=failed]").closest("section")';
    expect(await page!.evaluate(`${review}.textContent`)).toMatch(/The .+ review failed\./);
    // Its raw cause is folded under Technical details; the sample cannot start a review, so its pretend run keeps its own
    // button, in the review's words.
    expect(await page!.evaluate(`${review}.innerText.includes("preferences[3]")`)).toBe(false);
    expect(await page!.evaluate(`[...${review}.querySelectorAll("button")].map((button) => window.nameOf(button))`)).toEqual(['Review now', 'Technical details']);
    // The last good run's numbers, named as that earlier run's.
    expect(await page!.evaluate(`${review}.querySelector("[data-slot=learning-run-numbers]") !== null`)).toBe(true);
    expect(await page!.evaluate(`${review}.textContent`)).toContain('The last learning run that finished, ');
    expect(await page!.evaluate(`${review}.textContent`)).toContain('Waiting for your decision after it');
    // The failure line is not repeated on the page that shows the review itself.
    expect(await page!.evaluate('document.querySelectorAll("[data-review-failed-line]").length')).toBe(0);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('the card stays on the rule being read: a stronger new suggestion joins Up next, and a rule decided elsewhere hands over to the next one (M1)', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await desktop();
    await waitFor('window.buttonsNamed("^Approve$").length > 0', 'the current rule');
    const reading = await page!.evaluate('window.currentRuleId()');
    // A live update lands a rule stronger than any: it waits first in Up next, and the card does not change.
    await addToModel({ rules: `[${waitingRule('stronger', 'Check the real install before saying a fix shipped.', 99, 0)}]` });
    expect(await page!.evaluate('window.currentRuleId()')).toBe(reading);
    expect((await page!.evaluate('window.upNextIds()') as string[])[0]).toBe('stronger');
    // The person moves to a middle rule; another computer approves it: the card moves to the rule after it.
    const [, middle] = await page!.evaluate('window.upNextIds()') as string[];
    await page!.evaluate(`document.querySelector('[data-up-next] [data-slot=queue-row][data-rule-id="${middle}"]').click()`);
    await waitFor(`window.currentRuleId() === "${middle}"`, 'the middle rule as the card');
    const [after] = await page!.evaluate('window.upNextIds()') as string[];
    await page!.evaluate(`(() => {
      const state = window.store.getState();
      const model = state.work.load.model;
      state.receiveWorkModel({ ...model, rules: model.rules.map((rule) => rule.id === ${JSON.stringify(middle)} ? { ...rule, status: 'on', setBy: 'approved' } : rule) });
    })()`);
    await waitFor(`window.currentRuleId() !== "${middle}"`, 'the card to move on');
    expect(await page!.evaluate('window.currentRuleId()')).toBe(after);
    // Every rule left is approved elsewhere while focus is on the card: with no rule and no result of this visit to
    // show, focus lands on the line saying none waits (quality M5), not the page body.
    await page!.evaluate('window.buttonsNamed("^Approve$")[0].focus()');
    await page!.evaluate(`(() => {
      const state = window.store.getState();
      const model = state.work.load.model;
      state.receiveWorkModel({ ...model, rules: model.rules.map((rule) => rule.status === 'suggested' ? { ...rule, status: 'on', setBy: 'approved' } : rule) });
    })()`);
    await waitFor('!window.currentRuleId()', 'every rule decided elsewhere');
    await waitFor('document.activeElement !== document.body', 'focus to land');
    expect(await page!.evaluate('document.activeElement.hasAttribute("data-suggestions-empty")')).toBe(true);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('In use draws a section for a scope whose id has spaces, under its situation, with its rule (M4)', async () => {
  try {
    await openPage(rulesAt(IN_USE_TAB));
    await desktop();
    await waitFor('document.querySelector("[data-rule-row]")', 'In use');
    const scopeId = 'situation:When I’m tired';
    await addToModel({
      ruleScopes: `[...model.ruleScopes, { id: ${JSON.stringify(scopeId)}, tier: 'situation', name: 'When I’m tired' }]`,
      rules: `[{ ...window.store.getState().work.load.model.rules.find((rule) => rule.status === ${JSON.stringify(ON)}), id: 'spaced-scope-rule', scopeId: ${JSON.stringify(scopeId)}, then: 'Slow down and say what you will check.' }]`,
    });
    const section = `[...document.querySelectorAll("[data-rules-scope]")].find((entry) => entry.dataset.rulesScope === ${JSON.stringify(scopeId)})`;
    await waitFor(section, 'the spaced scope\'s section');
    expect(await page!.evaluate(`${section}.innerText`)).toMatch(/^In a situation\s+When I’m tired\s+1 active rule\s/);
    expect(await page!.evaluate(`[...${section}.querySelectorAll("[data-rule-row]")].map((row) => row.id)`)).toEqual(['rule-spaced-scope-rule']);
    // Named by its heading: aria-labelledby is a list of ids split at spaces, so its one id has none.
    const labelledBy = await page!.evaluate(`${section}.getAttribute("aria-labelledby")`) as string;
    expect(labelledBy).not.toMatch(/\s/);
    expect(await page!.evaluate(`document.getElementById(${JSON.stringify(labelledBy)}).textContent`)).toBe('When I’m tired');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('in French: the learning run’s numbers (on Machine and sync), a record’s words and the machine list follow the language (rule 4, rule 9)', async () => {
  try {
    await openPage(rulesAt(IN_USE_TAB));
    await desktop();
    await waitFor('document.querySelector("[data-rule-row]")', 'In use');
    await page!.evaluate('window.setLocale("fr")');
    await addToModel({
      rulesLearning: '({ preferencesFound: 2345, newSuggestions: 3, reviewsRead: 12345 })',
      rules: `[{ ...window.store.getState().work.load.model.rules.find((rule) => rule.status === ${JSON.stringify(ON)}), id: 'worded-records', then: 'Keep the first screen short.',
        records: [{ kind: 'Review', label: 'request-progress · build story', at: 'Oct 20', fact: 'build-story' }, { kind: 'Instructions', label: 'Saved in My Rules on this computer', at: 'Oct 21', fact: 'saved-here' }] }]`,
    });
    // The numbers in the reader's format: French groups thousands with a narrow space, not a comma. They are on
    // Machine and sync since the design pass (Phase 4) took My Rules' learning-run box away.
    await page!.evaluate('window.store.getState().goToPage("machine")');
    await waitFor('document.querySelector("[data-slot=learning-run-numbers]")', 'the learning run numbers');
    const numbers = await page!.evaluate('document.querySelector("[data-slot=learning-run-numbers]").textContent');
    expect(numbers).toMatch(/12\s345/u);
    expect(numbers).not.toContain('12,345');
    await page!.evaluate('window.store.getState().goToPage("rules")');
    await waitFor('document.getElementById("rule-worded-records")', 'My Rules again');
    // The tabs and a record's words: what it is, in French, not the mapper's English label.
    expect(await page!.evaluate('window.rulesTabWords()')).toEqual(RULES_TABS.map((tab) => RULES_TAB_WORDS[tab]((text) => {
      const words = myworkFr[text];
      if (!words) throw new Error(`No French words for ${text}`);
      return words;
    })));
    const row = 'document.getElementById("rule-worded-records")';
    await page!.evaluate(`${row}.querySelector("button").click()`);
    await waitFor(`${row}.dataset.state === "open"`, 'the row opened');
    await page!.evaluate(`[...${row}.querySelectorAll("[data-slot=collapsible-fold-trigger]")].find((trigger) => trigger.textContent.includes("Enregistrements sources")).click()`);
    await page!.settle();
    const records = await page!.evaluate(`${row}.querySelector("table").textContent`);
    expect(records).toContain('request-progress · récit de réalisation');
    expect(records).toContain('Enregistrée dans Mes règles sur cet ordinateur');
    expect(records).not.toContain('Saved in My Rules on this computer');
    // The sample receipt names the other machines as one French list (a sample rule's switch: the sample saves its own).
    await page!.evaluate('document.getElementById("rule-autonomy").querySelector("button").click()');
    await waitFor('document.querySelector("#rule-autonomy [role=switch]")', 'a sample rule opened');
    await page!.evaluate('document.querySelector("#rule-autonomy [role=switch]").click()');
    await waitFor('document.querySelector("[data-slot=rule-receipt]")?.textContent.includes("Mac Studio")', 'the receipt');
    const receipt = await page!.evaluate('document.querySelector("[data-slot=rule-receipt]").textContent');
    expect(receipt).toContain('Mac Studio et Cloud agent');
    expect(receipt).not.toContain(' and ');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('Past focus: the months newest first, then busiest first with an opened month still open; the areas marked done after them; a read failure offers Try again only when pressed; lines stay under 75 characters', async () => {
  try {
    await openPage('&view=past-focus');
    await desktop();
    await waitFor('document.querySelector("[data-slot=month-row]")', 'Past focus');
    expect(await page!.evaluate('window.tabsShown()')).toEqual(FOCUS_AREAS_TABS.map((tab) => ({ tab, current: tab === PAST_FOCUS_TAB })));
    const titles = '[...document.querySelectorAll("[data-slot=month-row] [data-slot=row-title]")].map((title) => title.textContent)';
    const monthRow = (label: string) => `[...document.querySelectorAll("[data-slot=month-row]")].find((row) => row.querySelector("[data-slot=row-title]").textContent === ${JSON.stringify(label)})`;
    // Newest first: the current run, then the saved months as the worker sends them. Only the months saved show.
    expect(await page!.evaluate(titles)).toEqual([SAMPLE_CURRENT_PERIOD.label, ...SAMPLE_PAST_PERIODS.map((period) => period.label)]);
    // In French the months' days are French too, not the mapper's English ones.
    await page!.evaluate('window.setLocale("fr")');
    await waitFor(`${titles}[0] === "18 sept. – 18 oct."`, 'the months in French');
    await page!.evaluate('window.setLocale("en")');
    await waitFor(`${titles}[0] === ${JSON.stringify(SAMPLE_CURRENT_PERIOD.label)}`, 'the months in English again');
    const [newestSaved] = SAMPLE_PAST_PERIODS;
    const opened = newestSaved.label;
    await page!.evaluate(`${monthRow(opened)}.click()`);
    await waitFor(`${monthRow(opened)}.getAttribute("aria-expanded") === "true"`, 'the month to open');
    // Opened, the month shows its asks, and an ask opens the owner's quote.
    const monthText = `${monthRow(opened)}.closest("li").innerText`;
    for (const ask of newestSaved.areas.slice(0, ASKS_SHOWN_FIRST)) expect(await page!.evaluate(monthText)).toContain(ask.title);
    await chooseSort('Busiest first');
    const busiest = monthsInOrder(SAMPLE_CURRENT_PERIOD, SAMPLE_PAST_PERIODS, BUSIEST_FIRST).map((month) => month.label);
    await waitFor(`${titles}.join() === ${JSON.stringify(busiest.join())}`, 'the busiest order');
    // The order is in the address, so Back brings it again (store.test.ts proves the round trip).
    expect(await page!.evaluate('new URLSearchParams(location.search).get("order")')).toBe(BUSIEST_FIRST);
    // The opened month moved, so a state kept by position would now show on another month.
    expect(busiest.indexOf(opened)).not.toBe(1);
    expect(await page!.evaluate(`${monthRow(opened)}.getAttribute("aria-expanded")`)).toBe('true');
    expect(await page!.evaluate(`[...document.querySelectorAll("[data-slot=month-row][aria-expanded=true]")].length`)).toBe(1);
    // The areas marked done come after the months, the sample's one with the day it was marked done.
    const done = SAMPLE_FOCUS_AREAS.filter((area) => area.status === 'done');
    expect(await page!.evaluate(`document.querySelector("#monthly-history-heading").compareDocumentPosition(document.querySelector("#done-areas-heading")) & Node.DOCUMENT_POSITION_FOLLOWING`)).toBeGreaterThan(0);
    expect(await page!.evaluate('[...document.querySelectorAll("[data-slot=done-area-card] [data-slot=row-title]")].map((title) => title.textContent)')).toEqual(done.map((area) => area.name));
    // Reading text keeps to 75 characters a line (plan Phase 7): the opened month's summary.
    const measured = 'Math.max(...[...document.querySelectorAll("main p")].filter((p) => getComputedStyle(p).maxWidth !== "none").flatMap((p) => window.lineLengths(p)))';
    expect(await page!.evaluate('[...document.querySelectorAll("main p")].filter((p) => getComputedStyle(p).maxWidth !== "none").length')).toBeGreaterThanOrEqual(1);
    expect(await page!.evaluate(measured)).toBeLessThanOrEqual(75);
    await page!.evaluate('history.pushState(null, "", "?source=sample&view=suggested"); dispatchEvent(new PopStateEvent("popstate"))');
    await waitFor('window.buttonsNamed("^Keep area$").length > 0', 'Suggested areas');
    // Suggested: the goal and the "Why it's suggested" line.
    expect(await page!.evaluate('[...document.querySelectorAll("main p")].filter((p) => getComputedStyle(p).maxWidth !== "none").length')).toBeGreaterThanOrEqual(2);
    expect(await page!.evaluate(measured)).toBeLessThanOrEqual(75);
    await closePage();
    // The months cannot be read: plain words, Try again, the raw cause folded; a read happens only on the press.
    await openPage(`&view=past-focus&sample-state=${sampleState('months-unreadable')}`);
    await desktop();
    await waitFor('document.querySelector("[data-slot=months-read-failed]")', 'the read failure');
    expect(await page!.evaluate('document.body.innerText.includes("Unexpected token")')).toBe(false);
    await page!.evaluate(`(() => {
      window.readsAgain = 0;
      const read = window.store.getState().retryWorkRead;
      window.store.setState({ retryWorkRead: () => { window.readsAgain++; return read(); } });
    })()`);
    // No automatic retry: nothing reads again over a second of waiting (the worker's own refresh is not this page's).
    await page!.evaluate('new Promise((resolve) => setTimeout(resolve, 1000))');
    expect(await page!.evaluate('window.readsAgain')).toBe(0);
    await page!.evaluate('window.clickNamed("^Try again$")');
    await page!.settle();
    expect(await page!.evaluate('window.readsAgain')).toBe(1);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('Focus areas\' Current: its tabs with their counts, a card per kept area in the owner\'s order with its number, a find box, Needs you first, then Other and the requests still being sorted; Back from an area brings the words and the order again; each tab is its own address', async () => {
  try {
    await openPage('&view=focus');
    await desktop();
    await waitFor('document.querySelector("[data-focus-area-card]")', 'Current');
    expect(await page!.evaluate('window.tabsShown()')).toEqual(FOCUS_AREAS_TABS.map((tab) => ({ tab, current: tab === CURRENT_TAB })));
    const kept = keptFocusAreas(SAMPLE_FOCUS_AREAS);
    const suggested = SAMPLE_FOCUS_AREAS.filter((area) => area.status === 'suggested');
    // The page's own model, read through the app's own rules (focusOverview counts needsYou, Other and the unsorted).
    const model: { focusAreas: FocusArea[]; requests: Request[] } = await page!.evaluate('(() => { const model = window.store.getState().work.load.model; return { focusAreas: model.focusAreas, requests: model.requests }; })()');
    const overview = focusOverview(model.focusAreas, model.requests);
    // The counts beside Current and Suggested; Past focus has none.
    expect(await page!.evaluate('[...document.querySelectorAll("[data-focus-areas-tab]")].map((tab) => tab.querySelector("span")?.textContent ?? null)')).toEqual([String(kept.length), String(suggested.length), null]);
    const cards = '[...document.querySelectorAll("[data-focus-area-card]")].map((card) => ({ id: card.dataset.focusAreaCard, position: card.querySelector("[data-area-position]").textContent }))';
    expect(await page!.evaluate(cards)).toEqual(kept.map((area, index) => ({ id: area.id, position: String(index + 1).padStart(2, '0') })));
    // A press anywhere on a card lands on its one link (it replaced the board's card, which once opened only from its
    // name): its number, its picture's box, its name, its count and its arrow are each inside the link.
    expect(await page!.evaluate(`(() => {
      const card = document.querySelector('[data-focus-area-card]');
      return [...card.children].map((part) => { const box = part.getBoundingClientRect(); return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('[data-focus-area-card]') === card; });
    })()`)).toEqual([true, true, true, true]);
    // No more than the page's one heading block: the bigger-picture heading and the old board are gone.
    expect(await page!.evaluate('[...document.querySelectorAll("main h2")].map((heading) => heading.textContent)')).toEqual([]);
    // After the cards, Other with its open requests, and the requests not sorted into an area yet, each a link: Other
    // to its page, the unsorted to Requests filtered to them.
    const otherOpen = overview.other.filter((request) => !request.closed).length;
    const sortingOpen = overview.sorting.filter((request) => !request.closed).length;
    expect([otherOpen, sortingOpen].every((count) => count > 0)).toBe(true);
    const more = await page!.evaluate(`(() => {
      const nav = document.querySelector('main nav[aria-label="More of your work"]');
      const grid = document.querySelector('[data-focus-area-card]').closest('ul');
      return { afterCards: !!(grid.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING), links: [...nav.querySelectorAll('a')].map((link) => ({ words: link.textContent, href: new URL(link.href).search })) };
    })()`);
    expect(more).toEqual({ afterCards: true, links: [
      { words: `Other · ${otherOpen} ${otherOpen === 1 ? 'request' : 'requests'}`, href: `?source=sample&focus=${OTHER_FOCUS_AREA_ID}` },
      { words: `${sortingOpen} still being sorted`, href: `?source=sample&view=requests&area=${NOT_SORTED_AREA}` },
    ] });
    // Needs you first: the areas holding a request that waits on the owner first, each keeping its number.
    await chooseSort('Needs you first');
    const needing = overview.areas.filter((row) => row.needsYou > 0).map((row) => row.area.id);
    expect(needing.length).toBeGreaterThan(0);
    const ordered = await page!.evaluate(cards);
    expect(ordered.slice(0, needing.length).map((card: { id: string }) => card.id).sort()).toEqual([...needing].sort());
    expect(ordered.find((card: { id: string }) => card.id === kept[0].id).position).toBe('01');
    // The find box keeps the areas whose name or goal holds the words.
    await page!.evaluate(`(() => { const box = document.querySelector('main input[type=search]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(box, ${JSON.stringify(kept[1].name)}); box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await waitFor(`document.querySelectorAll("[data-focus-area-card]").length === 1`, 'one area found');
    expect(await page!.evaluate('document.querySelector("[data-focus-area-card]").dataset.focusAreaCard')).toBe(kept[1].id);
    // The words and the order are in the address (store.test.ts proves the round trip).
    expect(await page!.evaluate('[new URLSearchParams(location.search).get("q"), new URLSearchParams(location.search).get("order")]')).toEqual([kept[1].name, NEEDS_YOU_FIRST]);
    // A card is a link to its area's page; pressed, it opens there. Back draws Current with the same words and order.
    expect(await page!.evaluate('new URL(document.querySelector("[data-focus-area-card]").href).searchParams.get("focus")')).toBe(kept[1].id);
    await mousePress('document.querySelector("[data-focus-area-card]")');
    await waitFor(`new URLSearchParams(location.search).get('focus') === ${JSON.stringify(kept[1].id)} && !document.querySelector('[data-focus-areas-tab]')`, 'the area\'s page');
    await page!.evaluate('history.back()');
    await waitFor(`document.querySelector('main input[type=search]')?.value === ${JSON.stringify(kept[1].name)} && document.querySelectorAll("[data-focus-area-card]").length === 1`, 'Current again with its words');
    expect(await page!.evaluate('document.querySelector("[data-sort-select]").textContent')).toContain('Needs you first');
    expect(await page!.evaluate('document.querySelector("[data-focus-area-card]").dataset.focusAreaCard')).toBe(kept[1].id);
    // Each tab is a link to its own page; pressed, the page shows that tab under the bar's Focus areas.
    await page!.evaluate(`document.querySelector('[data-focus-areas-tab="${SUGGESTED_TAB}"]').click()`);
    await waitFor(`new URLSearchParams(location.search).get('view') === '${SUGGESTED_TAB}' && document.querySelector('main h1').textContent === 'Suggested focus areas'`, 'Suggested');
    expect(await page!.evaluate('window.tabsShown()')).toEqual(FOCUS_AREAS_TABS.map((tab) => ({ tab, current: tab === SUGGESTED_TAB })));
    expect(await page!.evaluate('document.querySelector("header [aria-current=page]")?.textContent')).toBe('Focus areas');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('Suggested shows one suggestion at a time: every decision of the visit keeps its result line with a working Undo, newest first, and a status line says each one; a pick from the others shows that one', async () => {
  try {
    await openPage('&view=suggested');
    await desktop();
    await waitFor('window.buttonsNamed("^Keep area$").length > 0', 'Suggested areas');
    const shown = 'document.querySelector("[data-slot=suggested-area-card][data-state=approval-requested] h2")?.textContent ?? null';
    const others = '[...document.querySelectorAll("[data-other-suggestion]")].map((row) => row.dataset.otherSuggestion)';
    const counts = '[...document.querySelectorAll("[data-focus-areas-tab]")].map((tab) => tab.querySelector("span")?.textContent ?? null)';
    // Every result line shown, top to bottom: its area's name and what was decided.
    const results = '[...document.querySelectorAll("[data-slot=suggested-area-card][data-decision]")].map((card) => ({ name: card.querySelector("[data-slot=decided-area-name]").textContent, decision: card.dataset.decision }))';
    // The one status line: out of sight, polite (role status), saying the last decision.
    const heard = '(() => { const line = document.querySelector("[data-slot=suggested-heard]"); return { role: line.getAttribute("role"), hidden: line.classList.contains("sr-only"), words: line.textContent }; })()';
    const undoOf = (name: string) => `[...document.querySelectorAll("[data-slot=suggested-area-card][data-decision]")].find((card) => card.querySelector("[data-slot=decided-area-name]").textContent === ${JSON.stringify(name)}).querySelector("button:last-of-type")`;
    const suggested = await page!.evaluate('window.store.getState().work.load.model.focusAreas.filter((area) => area.status === "suggested").map((area) => area.id)');
    expect(suggested.length).toBeGreaterThanOrEqual(3);
    const before = await page!.evaluate(counts);
    const first = await page!.evaluate(shown);
    // One shown, every other one waiting beside it under its own heading, and where it sits among them.
    expect((await page!.evaluate(others)).length).toBe(suggested.length - 1);
    expect(await page!.evaluate('document.querySelector("[data-slot=suggested-area-card][data-state=approval-requested]").innerText')).toContain(`1 of ${suggested.length}`);
    expect(await page!.evaluate('[...document.querySelectorAll("main h2")].map((heading) => heading.textContent)')).toEqual([first, 'Other suggestions']);
    expect(await page!.evaluate(heard)).toEqual({ role: 'status', hidden: true, words: '' });
    // The helper sentence appears once on the page.
    expect(await page!.evaluate('document.querySelector("main").innerText.split("Both can be undone.").length - 1')).toBe(1);
    // Keep area: a one-line result with Undo, the next suggestion shown, and the counts moved by one each way.
    await page!.evaluate('window.clickNamed("^Keep area$")');
    await waitFor(`document.querySelector("[data-slot=suggested-area-card][data-decision=${KEPT}]")`, 'the kept result');
    expect(await page!.evaluate(results)).toEqual([{ name: first, decision: KEPT }]);
    expect(await page!.evaluate(heard)).toEqual({ role: 'status', hidden: true, words: `Kept “${first}”` });
    expect(await page!.evaluate(shown)).not.toBe(first);
    expect(await page!.evaluate(counts)).toEqual([String(Number(before[0]) + 1), String(Number(before[1]) - 1), null]);
    // Focus moved to the next suggestion's name, with its ring; the result's name is no heading of its own.
    expect(await page!.evaluate('document.activeElement.textContent')).toBe(await page!.evaluate(shown));
    expect(await page!.evaluate('document.querySelector("[data-slot=decided-area-name]").tagName')).toBe('P');
    // Undo: the decision is taken back, the same suggestion shown again, the counts as they were.
    await page!.evaluate('window.clickNamed("^Undo$")');
    await waitFor(`!document.querySelector("[data-slot=suggested-area-card][data-decision]") && (${shown}) === ${JSON.stringify(first)}`, 'the undone suggestion shown again');
    expect(await page!.evaluate(counts)).toEqual(before);
    expect((await page!.evaluate(heard)).words).toBe(`Put “${first}” back in Suggested`);
    // Dismiss it, then Keep the next: both results stay, the newest first, each with its own Undo.
    await page!.evaluate('window.clickNamed("^Dismiss$")');
    await waitFor(`document.querySelector("[data-slot=suggested-area-card][data-decision=${DISMISSED}]")`, 'the dismissed result');
    expect(await page!.evaluate(`document.querySelector("[data-decision=${DISMISSED}]").innerText`)).toContain('It won’t be suggested again');
    expect((await page!.evaluate(heard)).words).toBe(`Dismissed “${first}”`);
    const second = await page!.evaluate(shown);
    expect(second).not.toBe(first);
    await page!.evaluate('window.clickNamed("^Keep area$")');
    await waitFor(`(${results}).length === 2`, 'both results');
    expect(await page!.evaluate(results)).toEqual([{ name: second, decision: KEPT }, { name: first, decision: DISMISSED }]);
    expect((await page!.evaluate(heard)).words).toBe(`Kept “${second}”`);
    expect(await page!.evaluate(counts)).toEqual([String(Number(before[0]) + 1), String(Number(before[1]) - 2), null]);
    // The first decision's Undo still works after the second: the dismissed area is shown again, the kept one stays kept.
    expect(await page!.evaluate(`${undoOf(first)}.textContent`)).toBe('Undo');
    await page!.evaluate(`${undoOf(first)}.click()`);
    await waitFor(`(${shown}) === ${JSON.stringify(first)} && (${results}).length === 1`, 'the dismissed area undone after a later decision');
    expect(await page!.evaluate(results)).toEqual([{ name: second, decision: KEPT }]);
    expect(await page!.evaluate(counts)).toEqual([String(Number(before[0]) + 1), String(Number(before[1]) - 1), null]);
    expect((await page!.evaluate(heard)).words).toBe(`Put “${first}” back in Suggested`);
    // And the kept one's Undo still works too.
    await page!.evaluate(`${undoOf(second)}.click()`);
    await waitFor(`(${results}).length === 0 && (${shown}) === ${JSON.stringify(second)}`, 'the kept area undone');
    expect(await page!.evaluate(counts)).toEqual(before);
    // A pick from the others shows that one, its folds closed.
    const [picked] = await page!.evaluate(others);
    await page!.evaluate(`document.querySelector('[data-other-suggestion="${picked}"]').click()`);
    const pickedName = await page!.evaluate(`window.store.getState().work.load.model.focusAreas.find((area) => area.id === ${JSON.stringify(picked)}).name`);
    await waitFor(`(${shown}) === ${JSON.stringify(pickedName)}`, 'the picked suggestion');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

/** A saved story with an opening paragraph, four dated entries and a closing chapter with no date, as request-progress writes it. */
const DATED_STORY: BuildStory = {
  recap: 'Opening paragraph.', paragraphs: ['Opening paragraph.'], writtenAt: '3:10 pm', writtenAtIso: '2026-11-17T23:10:00.000Z',
  chapters: [
    { heading: null, paragraphs: ['The opening paragraph of the saved recap.'] },
    { heading: 'Nov 13-14: first entry', paragraphs: ['a.'] }, { heading: 'Nov 15 22:05: second entry', paragraphs: ['b.'] },
    { heading: 'Nov 16 01:56: third entry', paragraphs: ['c.'] }, { heading: 'Nov 16 13:20: fourth entry', paragraphs: ['d.'] },
    { heading: 'What the record teaches', paragraphs: ['e.'] },
  ],
};

it.skipIf(!chromeExecutablePath)('Past focus\'s Build story opens its page: from the saved recap with when it was written, its latest entries, the full recap and every entry; its crumb goes back to Past focus', async () => {
  try {
    await openPage('&view=past-focus');
    await desktop();
    await waitFor('document.querySelector("[data-slot=month-row]")', 'Past focus');
    await page!.evaluate(`(() => { const state = window.store.getState(); state.receiveWorkModel({ ...state.work.load.model, buildStory: ${JSON.stringify(DATED_STORY)} }); })()`);
    await page!.settle();
    await page!.evaluate('[...document.querySelectorAll("main nav a")].find((link) => link.textContent.trim() === "Build story").click()');
    await waitFor(`new URLSearchParams(location.search).get('view') === 'build-story' && document.querySelector('[data-story-latest]')`, 'the Build story page');
    const story = await page!.evaluate(`({
      h1: document.querySelector('main h1').textContent,
      crumb: document.querySelector('main nav[aria-label] a')?.textContent ?? null,
      place: document.querySelector('header [aria-current=page]')?.textContent ?? null,
      headings: [...document.querySelectorAll('main h2')].map((heading) => heading.textContent),
      from: document.querySelector('[data-story-latest] p').textContent,
      latest: [...document.querySelectorAll('[data-story-latest] li')].map((entry) => entry.innerText.split('\\n')[1]),
      recap: document.querySelector('[data-story-recap]')?.innerText ?? null,
      byDate: document.querySelectorAll('[data-story-by-date] li').length,
    })`);
    const chapters = storyChapters(DATED_STORY);
    expect(story).toMatchObject({ h1: 'Build story', crumb: 'Past focus', place: 'Focus areas' });
    expect(story.headings).toEqual(['Latest entries', 'Full recap', 'The work still open', 'What it learned about how you work', 'By date']);
    // The panel says it is from the saved recap and when that was written, then the newest dated entries, newest first.
    expect(story.from).toStartWith('From the saved recap');
    expect(story.from).toContain('written ');
    expect(story.latest).toEqual(datedChaptersNewestFirst(chapters).slice(0, LATEST_ENTRIES).map((chapter) => datedHeading(chapter.heading).title));
    expect(story.latest.length).toBe(LATEST_ENTRIES);
    // The full recap holds the opening; By date every chapter with a heading, the undated closing one included.
    expect(story.recap).toContain('The opening paragraph of the saved recap.');
    expect(story.byDate).toBe(chapters.filter((chapter) => chapter.heading !== null).length);
    await page!.evaluate(`document.querySelector('main nav[aria-label] a').click()`);
    await waitFor(`new URLSearchParams(location.search).get('view') === '${PAST_FOCUS_TAB}' && document.querySelector('[data-slot=month-row]')`, 'back on Past focus');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('quote folds are the shared fold row; decided names show whole; buttons dimmed during a save say what they wait for (G5, G16)', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await desktop();
    await waitFor('window.buttonsNamed("^Approve$").length > 0', 'the current rule');
    // The card's extra quotes fold under the one fold row (44px, chevron), opening below it.
    const rulesFold = 'document.querySelector("[data-slot=rule-suggestion-card] [data-slot=more-quotes] [data-slot=collapsible-fold-trigger]")';
    expect(await page!.evaluate(`${rulesFold}.getBoundingClientRect().height`)).toBeGreaterThanOrEqual(44);
    // A save under way: Approve, Edit first and Reject wait (still reachable), and a line says what for.
    await page!.evaluate('window.store.setState({ saveRuleChange: () => new Promise(() => {}) })');
    await pressEnterOn('window.buttonsNamed("^Approve$")[0]');
    await waitFor('document.querySelector("[data-slot=rule-suggestion-card] [data-slot=decision-waits-for]")', 'the waiting line');
    const waiting = await page!.evaluate(`['Approve', 'Edit first', 'Reject'].map((name) => {
      const button = window.buttonsNamed('^' + name + '$')[0];
      const reason = document.getElementById(button.getAttribute('aria-describedby'));
      return { name, ariaDisabled: button.getAttribute('aria-disabled'), disabled: button.disabled, reason: reason?.textContent, reasonVisible: !!reason && reason.getBoundingClientRect().height > 0 };
    })`);
    for (const button of waiting) expect(button).toMatchObject({ ariaDisabled: 'true', disabled: false, reason: 'Saving your last change. These buttons work again once it’s saved.', reasonVisible: true });
    expect(await page!.evaluate('window.focusInfo().name')).toBe('Approve');
    await closePage();
    await openPage('&view=suggested');
    await desktop();
    await waitFor('window.buttonsNamed("^Keep area$").length > 0', 'Suggested areas');
    // The sample suggestion with more than one quote of the owner's, picked from the other suggestions.
    const quoted = SAMPLE_FOCUS_AREAS.find((area) => area.status === 'suggested' && area.quotes.length > 1)!;
    await page!.evaluate(`document.querySelector('[data-other-suggestion="${quoted.id}"]')?.click()`);
    await waitFor(`document.querySelector("[data-slot=suggested-area-card][data-state=approval-requested] h2")?.textContent === ${JSON.stringify(quoted.name)}`, 'the quoted suggestion');
    expect(await page!.evaluate('document.querySelector("[data-slot=suggested-area-card] [data-slot=more-quotes] [data-slot=collapsible-fold-trigger]").getBoundingClientRect().height')).toBeGreaterThanOrEqual(44);
    await page!.evaluate('window.buttonsNamed("^Keep area$")[0].click()');
    await waitFor(`document.querySelector("[data-slot=suggested-area-card][data-decision=${KEPT}] [data-slot=decided-area-name]")`, 'the kept result');
    expect(await page!.evaluate('window.showsWhole(document.querySelector("[data-slot=decided-area-name]"))')).toBe(true);
    // Rename and Merge wait under More actions; opened, all four buttons wait during a save and say what for.
    await page!.evaluate('window.clickNamed("^More actions$")');
    await waitFor('window.buttonsNamed("^Rename$").length > 0', 'Rename and Merge');
    await page!.evaluate('window.store.setState({ saveFocusChange: () => new Promise(() => {}) })');
    await page!.evaluate('window.buttonsNamed("^Keep area$")[0].click()');
    await waitFor('document.querySelector("[data-slot=suggested-area-card] [data-slot=decision-waits-for]")', 'the waiting line on Suggested');
    const card = 'document.querySelector("[data-slot=decision-waits-for]").closest("[data-slot=suggested-area-card]")';
    const suggestedWaiting = await page!.evaluate(`[...${card}.querySelectorAll('button')].filter((button) => /^(Keep area|Rename|Merge|Dismiss)$/.test(window.nameOf(button))).map((button) => ({ name: window.nameOf(button), ariaDisabled: button.getAttribute('aria-disabled'), describedBy: document.getElementById(button.getAttribute('aria-describedby'))?.textContent }))`);
    expect(suggestedWaiting).toHaveLength(4);
    for (const button of suggestedWaiting) expect(button).toMatchObject({ ariaDisabled: 'true', describedBy: 'Saving your last change. These buttons work again once it’s saved.' });
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('under reduced motion a sideways swipe on a phone still shows the strip’s word and icon, says “Let go to keep” past 96px, and keeps the area on release', async () => {
  try {
    await openPage('&view=suggested');
    await phone();
    await page!.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    expect(await page!.evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches')).toBe(true);
    await waitFor('document.querySelector("[data-slot=swipe-to-decide] [data-slot=suggested-area-card]")', 'a swipeable suggested area');
    const card = 'document.querySelector("[data-slot=swipe-to-decide]")';
    await page!.evaluate(`${card}.scrollIntoView({ block: "center" })`);
    await page!.settle();
    const start = await page!.evaluate(`(() => { const box = ${card}.querySelector("h2").getBoundingClientRect(); return { x: Math.round(box.left + 40), y: Math.round(box.top + box.height / 2) }; })()`);
    const touch = (type: string, x: number, y: number) => page!.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    // The strip's label (icon and word): which of its left, middle and right points show the strip, not the card over it.
    const stripShows = `(() => {
      const strip = document.querySelector('[data-slot=swipe-strip]');
      if (!strip) return null;
      const label = strip.querySelector('span');
      const box = label.getBoundingClientRect();
      const shown = [box.left + 2, box.left + box.width / 2, box.right - 2].map((x) => { const hit = document.elementFromPoint(x, box.top + box.height / 2); return !!hit && strip.contains(hit); });
      return { word: label.textContent, icon: label.querySelector('svg') !== null, shown, cardMoved: Math.round(new DOMMatrix(getComputedStyle(document.querySelector('[data-slot=swipe-to-decide] .transform-3d')).transform).m41) };
    })()`;
    const progressLine = 'document.querySelector("[data-slot=swipe-progress] p")?.textContent ?? null';
    await touch('touchStart', start.x, start.y);
    for (let x = start.x + 10; x <= start.x + 60; x += 10) await touch('touchMove', x, start.y);
    await page!.settle();
    expect(await page!.evaluate(progressLine)).toBe('Swipe further to keep');
    expect(await page!.evaluate(stripShows)).toMatchObject({ word: 'Keep', icon: true, cardMoved: 0 });
    // Past the 96px decide distance: "Let go to keep", and the strip's whole label shows.
    for (let x = start.x + 70; x <= start.x + 130; x += 10) await touch('touchMove', x, start.y);
    await page!.settle();
    expect(await page!.evaluate(progressLine)).toBe('Let go to keep');
    expect(await page!.evaluate(stripShows)).toEqual({ word: 'Keep', icon: true, shown: [true, true, true], cardMoved: 0 });
    // Nothing scrolls sideways, at the width named: the window is that wide, the page that wide or a classic scrollbar
    // narrower (Linux CI draws a 15px one; a touch phone none), and nothing runs past it.
    expect(pageFitsTheWindow(await page!.evaluate(PAGE_WIDTHS), 390, { touch: true })).toMatchObject(FITS_THE_WINDOW);
    await touch('touchEnd', start.x + 130, start.y);
    await waitFor(`document.querySelector("[data-slot=suggested-area-card][data-decision=${KEPT}]")`, 'the area kept on release');
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);

it.skipIf(!chromeExecutablePath)('on a phone Up next rows, quote chips and In use\'s rows are ≥44px, and section labels ≥12px; a touch screen as wide as a desktop keeps the brand link\'s 44px (Phase 12)', async () => {
  try {
    await openPage(rulesAt(SUGGESTIONS_TAB));
    await phone();
    await waitFor('document.querySelector("[data-up-next] [data-slot=queue-row]") && document.querySelector("[data-slot=rule-suggestion-card] blockquote [aria-haspopup=dialog]")', 'Up next and a quote chip');
    // Touch size (rule 6): the Button primitive's 44px holds; a page's own min-h must not shrink it on a phone.
    const heights = await page!.evaluate(`[...document.querySelectorAll("[data-up-next] [data-slot=queue-row], [data-slot=rule-suggestion-card] blockquote [aria-haspopup=dialog], [role=group][aria-label='More about your rules'] button")]
      .map((element) => ({ name: window.nameOf(element).slice(0, 40), height: element.getBoundingClientRect().height }))`) as Array<{ name: string; height: number }>;
    expect(heights.length).toBeGreaterThan(2);
    expect(heights.filter((target) => target.height < 44)).toEqual([]);
    await page!.evaluate(`document.querySelector('[data-rules-tab="${IN_USE_TAB}"]').click()`);
    await waitFor('document.querySelector("[data-rule-row]")', 'In use');
    const rows = await page!.evaluate('[...document.querySelectorAll("[data-rule-row] > button, [data-rules-tab]")].map((element) => element.getBoundingClientRect().height)') as number[];
    expect(rows.filter((height) => height < 44)).toEqual([]);
    // An opened row's "Why" label: the review's Keep line "card text ≥12px", at the 16px phone root.
    await page!.evaluate('document.querySelector("[data-rule-row] > button").click()');
    await waitFor('document.querySelector("[data-rule-row] .section-label")', 'the opened row');
    expect(await page!.evaluate('parseFloat(getComputedStyle(document.querySelector("[data-rule-row] .section-label")).fontSize)')).toBeGreaterThanOrEqual(12);
    // A touch screen as wide as a desktop shows the top bar: its brand link keeps the 44px touch size too; a mouse
    // keeps the 34px mark's height (the rail this checked before went in the design pass, Phase 3).
    const brandLink = 'document.querySelector("[data-slot=\\"app-bar\\"] a[href]")';
    await desktop();
    expect(await page!.evaluate(`${brandLink}.getBoundingClientRect().height`)).toBeLessThan(44);
    await page!.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page!.settle();
    expect(await page!.evaluate('matchMedia("(pointer: coarse)").matches')).toBe(true);
    expect(await page!.evaluate(`${brandLink}.getBoundingClientRect().height`)).toBeGreaterThanOrEqual(44);
    expect(fixtureErrors).toEqual([]);
  } finally {
    await closePage();
  }
}, TEST_LIMIT_MS);
