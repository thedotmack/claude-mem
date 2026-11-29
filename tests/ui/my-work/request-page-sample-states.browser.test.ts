import { afterAll, beforeAll, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { LOCALES } from '../../../src/ui/i18n/locale';
import {
  REPOSITORY_ROOT, UNTHROTTLED_TIMER_FLAGS, chromeExecutablePath, compileBrowserFixture, connectToPage,
  failOnCiWithoutChrome, htmlResponse, launchChrome, myWorkFontResponse, scriptResponse, withTimeout, type DevToolsPage, type OwnedChrome,
} from '../../helpers/chrome-devtools';
import { THEME_PRE_PAINT_SCRIPT } from '../../../src/ui/my-work/src/lib/theme-pre-paint';
import { REPLY_CARD_STATES } from '../../../src/ui/my-work/src/live/conversation-continuation';
import { requestPart } from '../../helpers/request-parts';
import { SAMPLE_STATES } from '../../../src/ui/my-work/src/live/sample-source';

failOnCiWithoutChrome('CI requires Chrome for the request page sample states.');

/**
 * The request page's states the owner's real data does not have, each seen from ?source=sample without writing
 * anything (plan rule 10; design pass Phase 9: the reply flow is proven with `&source=sample`), on the real App with the
 * app's stylesheet and fonts:
 * - `&sample-state=reply-card`: the sample your-move request's Conversation lists its four sessions; each one's page has
 *   the reply box: a running turn with Stop and the exchanges sent before it, a conversation that cannot be continued, a
 *   read that fails, and one ready for a reply (whose recorded folder is gone); a Send there is a demonstration that
 *   sends nothing;
 * - a request is a page in place of the page it was opened from, which stays drawn under it, hidden and inert: the
 *   bar marks Requests, its heading takes focus, a door and a session are pages of their own, and Back goes to the
 *   door (focus on the door left, or the session's row left), the request, then exactly the list it was opened from,
 *   its row focused again;
 * - Find work in the bar, on a request opened from Find work, opens Find work with the cursor in its box, and only one
 *   place is marked current;
 * - `&sample-state=check-save-waits`: Mark checked is on its way and stays "Saving…";
 * - `&sample-state=check-save-fails`: Mark checked is refused: "Not saved", the reason in plain words, the cause folded.
 * State values come from their one definitions (state-machines.md), never typed again here.
 */
const [, IDLE, , TURN_RUNNING, CANNOT_CONTINUE, READ_FAILURE] = REPLY_CARD_STATES;
const CONVERSATION = requestPart('conversation');
const RECORDS = requestPart('records');
const sampleState = (name: (typeof SAMPLE_STATES)[number]) => {
  const state = SAMPLE_STATES.find((entry) => entry === name);
  if (!state) throw new Error(`No sample state ${name} in SAMPLE_STATES`);
  return state;
};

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
    import { setLocale, t } from './src/ui/my-work/src/lib/i18n';
    window.React = React;
    // The page's language, as a test sets it, and its words for what a test looks for.
    window.setLocale = setLocale;
    window.t = t;
    const report = (message) => fetch('/fixture-error', { method: 'POST', body: String(message) });
    window.addEventListener('error', (event) => report(event.error?.stack ?? event.message));
    window.addEventListener('unhandledrejection', (event) => report(event.reason?.stack ?? event.reason));
    // The star count would come from GitHub; a test never calls out. Nothing else leaves the page: the sample source
    // answers every read and save in memory.
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => String(input).startsWith('https://api.github.com/')
      ? Promise.resolve(new Response(JSON.stringify({ stargazers_count: 1 }), { headers: { 'Content-Type': 'application/json' } }))
      : realFetch(input, init);
    window.store = useStore;
    createRoot(document.getElementById('root')).render(<App />);
    (function waitForPage() {
      if (document.querySelector('[data-slot="work-shell"] main section, [data-slot="work-shell"] main [data-slot="empty"]')) document.fonts.ready.then(() => fetch('/fixture-ready'));
      else requestAnimationFrame(waitForPage);
    })();
    window.requestPage = () => document.querySelector('[data-request-page]');
    window.part = () => document.querySelector('[data-request-part]')?.dataset.requestPart ?? null;
    window.replyBox = () => document.querySelector('[data-session-reply]');
    window.replyState = () => window.replyBox()?.querySelector('[data-reply-state]')?.dataset.replyState ?? null;
    window.sessionRow = (words) => [...document.querySelectorAll('[data-session-row]')].find((row) => row.textContent.includes(words)) ?? null;
    window.foldRow = (words, within) => [...((within ?? window.requestPage())?.querySelectorAll('[data-slot="collapsible-fold-trigger"]') ?? [])].find((row) => row.textContent.startsWith(words));
    window.saveButton = (words) => [...(window.requestPage()?.querySelectorAll('button[data-save-state]') ?? [])].find((button) => button.textContent.trim().startsWith(words)) ?? null;
    window.alertSaying = (words, within) => [...((within ?? window.requestPage())?.querySelectorAll('[role="alert"]') ?? [])].find((alert) => alert.textContent.includes(words)) ?? null;
    window.openDetails = (container) => { const details = window.foldRow('Details', container); if (details && details.getAttribute('aria-expanded') !== 'true') details.click(); return Boolean(details); };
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
// Compiling the App and its stylesheet took 4-8s here while other agents' tests ran (2026-11-16); 60s for a CI runner.
}, 60_000);

afterAll(async () => {
  await closePage();
  server?.stop(true);
});

async function openPage(query: string) {
  const ready = new Promise<void>((resolveReady) => { markReady = resolveReady; });
  const url = `${fixtureUrl}${query}`;
  chrome = launchChrome(url, { profilePrefix: 'claude-mem-request-page-sample-', remoteDebugging: true, extraFlags: UNTHROTTLED_TIMER_FLAGS });
  // The App with sample data drew its first page in 1.0–2.0s in app-shell.browser.test.ts (2026-11-16); 20s is for a
  // cold Chrome on a CI runner.
  await withTimeout(ready, 20_000, 'My Work fixture did not draw its page');
  page = await connectToPage(chrome, url);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.settle();
}

async function closePage() {
  page?.close();
  page = undefined;
  await chrome?.close();
  chrome = undefined;
}

/** Waits for `expression` to be true; a press's result draws in a frame or two, and 5s covers a loaded CI runner. */
async function waitFor(expression: string, what: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page!.evaluate(`Boolean(${expression})`)) return;
    await Bun.sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}; the page showed ${JSON.stringify(await page!.evaluate(`document.querySelector('main')?.innerText.slice(0, 400) ?? null`))}`);
}

/**
 * Opens the session whose row holds `words` from the request's Conversation, as a person does: Back to the list when a
 * session is shown, the fold of sessions without a saved title when the row is in it, then the row.
 */
async function chooseSession(words: string) {
  if (await page!.evaluate(`window.part() === 'session'`)) {
    await page!.evaluate('history.back()');
    await waitFor(`window.part() === ${JSON.stringify(CONVERSATION)}`, 'the Conversation door again');
  }
  await page!.evaluate(`(() => { const fold = document.querySelector('[data-untitled-sessions]'); if (fold && !window.sessionRow(${JSON.stringify(words)}) && fold.getAttribute('aria-expanded') !== 'true') fold.click(); })()`);
  await waitFor(`window.sessionRow(${JSON.stringify(words)})`, `the row of ${words}`);
  await page!.evaluate(`window.sessionRow(${JSON.stringify(words)}).click()`);
  await waitFor(`window.part() === 'session' && document.querySelector('main h1').textContent.includes(${JSON.stringify(words)}) && window.replyState()`, `the page of ${words}`);
}

(chromeExecutablePath ? it : it.skip)('reply-card: choose a session first; each one\'s page has its box: a running turn with Stop and its exchanges, cannot continue, a read failure, one ready for a reply, without sending anything', async () => {
  await openPage(`&sample-state=${sampleState('reply-card')}&request=r5&part=${CONVERSATION}`);
  try {
    await waitFor(`window.part() === ${JSON.stringify(CONVERSATION)}`, 'the sample your-move request\'s Conversation');
    // Four sessions to choose from, and no box before one is chosen.
    expect(await page!.evaluate(`({ lead: document.querySelector('[data-request-head] p').textContent, boxes: document.querySelectorAll('textarea, [data-reply-state]').length })`))
      .toEqual({ lead: 'Choose one of the 4 linked sessions to open or reply.', boxes: 0 });
    // The first session runs a turn: Stop on its running line, and every exchange sent from here.
    await chooseSession('Price page: usage table first');
    expect(await page!.evaluate(`window.replyState()`)).toBe(TURN_RUNNING);
    expect(await page!.evaluate(`Boolean(window.replyBox().querySelector('button[aria-label^="Stop"]'))`)).toBe(true);
    expect(await page!.evaluate(`window.replyBox().querySelectorAll('[data-exchange-state]').length`)).toBe(2);
    // Cannot continue: the worker's reason, and no box.
    await chooseSession('Codex conversation');
    await waitFor(`window.replyState() === ${JSON.stringify(CANNOT_CONTINUE)}`, 'the conversation that cannot be continued');
    expect(await page!.evaluate(`window.replyBox().querySelector('textarea')`)).toBe(null);
    // A read that fails: plain words, the cause under Details, Try again.
    await chooseSession('Forecast drafts');
    await waitFor(`window.replyState() === ${JSON.stringify(READ_FAILURE)}`, 'the read failure');
    const failure = `window.alertSaying('Could not read this conversation.', window.replyBox())`;
    expect(await page!.evaluate(`Boolean(${failure})`)).toBe(true);
    await page!.evaluate(`window.openDetails(${failure})`);
    await waitFor(`${failure}.textContent.includes('503')`, 'the read failure’s cause under Details');
    // Ready for a reply, in a folder that is gone: the box, and the line saying where the turn would run instead.
    await chooseSession('Scaling estimates below');
    await waitFor(`window.replyState() === ${JSON.stringify(IDLE)}`, 'the conversation ready for a reply');
    expect(await page!.evaluate(`Boolean(window.replyBox().querySelector('textarea') && window.replyBox().querySelector('[data-folder-gone]'))`)).toBe(true);
    expect(await page!.evaluate(`window.replyBox().querySelector('h2').textContent`)).toBe('Reply to Scaling estimates below in Claude Code');
    // A Send is a demonstration: nothing is sent, and the box says so.
    await page!.evaluate(`window.replyBox().querySelector('textarea').focus()`);
    await page!.send('Input.insertText', { text: 'Keep the usage table first' });
    await waitFor(`window.replyBox().querySelector('button[aria-keyshortcuts]').getAttribute('aria-disabled') === null`, 'Send ready once there are words');
    await page!.evaluate(`window.replyBox().querySelector('button[aria-keyshortcuts]').click()`);
    await waitFor(`window.alertSaying('Your reply was not sent.', window.replyBox())`, 'the sample Send saying nothing was sent');
    expect(fixtureErrors).toEqual([]);
  } finally { await closePage(); }
// About 4s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('a request opened from a list is a page in its place: the bar marks Requests, its heading takes focus; Back goes to the door, the request, then exactly that list, its row focused (design pass Phase 9)', async () => {
  const list = '&view=requests&q=wireframe';
  await openPage('');
  try {
    // Requests, and words typed in its find box, as a person gets there.
    await page!.evaluate(`(() => { window.store.getState().goToPage('requests'); window.store.getState().setRequestsWords('wireframe'); })()`);
    await waitFor(`document.querySelector('[data-request-opener="r1"]')`, 'the list with r1');
    // Opened from its row, as a keyboard user does.
    await page!.evaluate(`(() => { const row = document.querySelector('[data-request-opener="r1"]'); row.focus(); row.click(); })()`);
    await waitFor(`window.part() === 'request'`, 'r1\'s page');
    // The list stays drawn under the request's page, hidden and inert, so Back brings it back as it was left.
    expect(await page!.evaluate(`({ listKept: Boolean(document.querySelector('[data-request-opener="r1"]')),
      listHidden: Boolean(document.querySelector('[data-request-opener="r1"]')?.closest('[hidden][inert]')),
      marked: [...document.querySelectorAll('[data-slot="app-bar"] a[aria-current]')].map((link) => link.textContent.trim()),
      focused: document.activeElement === document.querySelector('main h1'), h1: document.querySelector('main h1').textContent,
      crumbs: [...document.querySelectorAll('[data-request-crumb] a')].map((link) => link.textContent),
      address: location.search })`)).toEqual({ listKept: true, listHidden: true, marked: ['Requests'], focused: true, h1: 'Spec and wireframe the new work viewer',
      crumbs: ['Focus areas', 'Viewer', 'Live updates'], address: `?source=sample${list}&request=r1` });
    // A door, then Back to the request: focus on the door left, so the next Tab carries on from there.
    const door = (part: string) => `document.querySelector('[data-request-door=${JSON.stringify(part)}]')`;
    await page!.evaluate(`${door(RECORDS)}.click()`);
    await waitFor(`window.part() === ${JSON.stringify(RECORDS)} && document.activeElement === document.querySelector('main h1')`, 'Records with its heading focused');
    await page!.evaluate('history.back()');
    await waitFor(`window.part() === 'request' && document.activeElement === ${door(RECORDS)}`, 'the request again, focus on the Records door');
    // A session, then Back to Conversation: focus on that session's row.
    await page!.evaluate(`${door(CONVERSATION)}.click()`);
    await waitFor(`window.part() === ${JSON.stringify(CONVERSATION)} && window.sessionRow('Home and on the go')`, 'r1\'s Conversation');
    await page!.evaluate(`window.sessionRow('Home and on the go').click()`);
    await waitFor(`window.part() === 'session'`, 'the session\'s page');
    await page!.evaluate('history.back()');
    await waitFor(`window.part() === ${JSON.stringify(CONVERSATION)} && document.activeElement === window.sessionRow('Home and on the go')`, 'Conversation again, focus on the session\'s row');
    await page!.evaluate('history.back()');
    await waitFor(`window.part() === 'request' && document.activeElement === ${door(CONVERSATION)}`, 'the request again, focus on the Conversation door');
    await page!.evaluate('history.back()');
    await waitFor(`!window.requestPage() && document.querySelector('[data-request-opener="r1"]')`, 'the list again');
    expect(await page!.evaluate(`({ address: location.search, words: document.querySelector('main input[type="search"]').value,
      focused: document.activeElement === document.querySelector('[data-request-opener="r1"]') })`)).toEqual({ address: `?source=sample${list}`, words: 'wireframe', focused: true });
    expect(fixtureErrors).toEqual([]);
  } finally { await closePage(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('on a request opened from Find work, Find work in the bar opens Find work with the cursor in its box, and only one place is marked current (quality finding M1)', async () => {
  await openPage('');
  try {
    await page!.evaluate(`(() => { window.store.getState().goToPage('find'); window.store.getState().setFindQuery('wireframe'); })()`);
    const result = `[...document.querySelectorAll('main [data-find-result="requests"]')].find((row) => row.textContent.includes('Spec and wireframe the new work viewer'))`;
    await waitFor(result, 'Find work listing r1');
    await page!.evaluate(`${result}.click()`);
    await waitFor(`window.part() === 'request'`, 'r1\'s page');
    const marked = `[...document.querySelectorAll('[aria-current="page"]')].map((link) => link.getAttribute('aria-label') ?? link.textContent.trim())`;
    // The page under the request is Find work's, but the request's page is the one shown: the bar marks Requests alone.
    expect([...new Set(await page!.evaluate(marked) as string[])]).toEqual(['Requests']);
    await page!.evaluate(`document.querySelector('[data-slot="app-bar"] a[aria-label="Find work"]').click()`);
    await waitFor(`!window.requestPage() && document.activeElement?.hasAttribute('data-find-work-input')`, 'Find work with the cursor in its box');
    expect([...new Set(await page!.evaluate(marked) as string[])]).toEqual(['Find work']);
    // And Cmd K from a request opened there does the same.
    await page!.evaluate(`(() => { window.store.getState().setFindQuery('wireframe'); })()`);
    await waitFor(result, 'Find work listing r1 again');
    await page!.evaluate(`${result}.click()`);
    await waitFor(`window.part() === 'request'`, 'r1\'s page again');
    await page!.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', modifiers: 4, windowsVirtualKeyCode: 75 });
    await page!.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', modifiers: 4, windowsVirtualKeyCode: 75 });
    await waitFor(`!window.requestPage() && document.activeElement?.hasAttribute('data-find-work-input')`, 'Find work with the cursor in its box, by Cmd K');
    expect(fixtureErrors).toEqual([]);
  } finally { await closePage(); }
// About 4s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('check-save-waits: Mark checked stays "Saving…", busy, and keeps focus', async () => {
  await openPage(`&sample-state=${sampleState('check-save-waits')}&request=r3`);
  try {
    await waitFor(`window.saveButton('Mark checked')`, 'Mark checked on the sample done-not-checked request\'s page');
    await page!.evaluate(`(() => { const button = window.saveButton('Mark checked'); button.focus(); button.click(); })()`);
    await waitFor(`window.saveButton('Mark checked').dataset.saveState === 'saving'`, 'the save on its way');
    await page!.settle();
    expect(await page!.evaluate(`(() => { const button = window.saveButton('Mark checked');
      return { state: button.dataset.saveState, busy: button.getAttribute('aria-busy'), focused: document.activeElement === button }; })()`))
      .toEqual({ state: 'saving', busy: 'true', focused: true });
    expect(fixtureErrors).toEqual([]);
  } finally { await closePage(); }
// About 3s here (2026-11-16); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('check-save-fails: Mark checked says "Not saved", the reason in plain words and the cause under Details', async () => {
  await openPage(`&sample-state=${sampleState('check-save-fails')}&request=r3`);
  try {
    await waitFor(`window.saveButton('Mark checked')`, 'Mark checked on the sample done-not-checked request\'s page');
    await page!.evaluate(`(() => { const button = window.saveButton('Mark checked'); button.focus(); button.click(); })()`);
    await waitFor(`window.saveButton('Mark checked').dataset.saveState === 'not-saved'`, 'the refused save');
    expect(await page!.evaluate(`[...window.requestPage().querySelectorAll('[role="alert"]')].some((alert) => alert.textContent.trim() === 'Not saved')`)).toBe(true);
    const reason = `window.alertSaying('Your review decision was not saved.')`;
    expect(await page!.evaluate(`Boolean(${reason})`)).toBe(true);
    await page!.evaluate(`window.openDetails(${reason})`);
    await waitFor(`${reason}.textContent.includes('reported complete')`, 'the refusal under Details');
    // Nothing was written: the request is still done and not checked.
    expect(await page!.evaluate(`window.store.getState().work.load.model.requests.find((request) => request.id === 'r3').state`)).toBe('needs-check');
    expect(fixtureErrors).toEqual([]);
  } finally { await closePage(); }
// About 3s here (2026-11-16); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('the sample’s check receipt has a full stop between its two sentences, at home and on the web, in every language', async () => {
  await openPage('&request=r3');
  try {
    await waitFor(`window.saveButton('Mark checked')`, 'Mark checked on the sample done-not-checked request\'s page');
    // Sample mode saves the check in the page; nothing leaves it.
    await page!.evaluate(`(() => { const button = window.saveButton('Mark checked'); button.focus(); button.click(); })()`);
    // The receipt: the line that ends with "Shipping is still your call." in the page's language.
    const receipt = `[...window.requestPage().querySelectorAll('p')].find((line) => line.textContent.endsWith(window.t('Shipping is still your call.')))`;
    await waitFor(receipt, 'the check receipt');
    const read: Record<string, { receipt: string; second: string }> = {};
    for (const language of LOCALES) {
      // At home (the local worker) and on the web (cmem.ai): the wireframe strip's switch in sample mode.
      for (const mode of ['home', 'web'] as const) {
        await page!.evaluate(`(() => { window.setLocale(${JSON.stringify(language)}); window.store.getState().setWorkspace({ mode: ${JSON.stringify(mode)} }); })()`);
        await page!.settle();
        await waitFor(receipt, `the receipt in ${language}, ${mode}`);
        read[`${language} ${mode}`] = await page!.evaluate(`({ receipt: ${receipt}.textContent, second: window.t('Shipping is still your call.') })`);
      }
    }
    console.log(`[request-page-sample-states] check receipts: ${JSON.stringify(read)}`);

    expect(read['en home'].receipt).toBe('Saved on this machine (demonstration). Shipping is still your call.');
    expect(read['en web'].receipt).toMatch(/^Saved from the web · syncing to \d+ machines \(demonstration\)\. Shipping is still your call\.$/);
    // In every language the first sentence ends with its full stop before the second begins.
    for (const [where, { receipt: words, second }] of Object.entries(read)) {
      const first = words.slice(0, words.length - second.length).trimEnd();
      expect({ where, endsWithTheSecond: words.endsWith(second), firstEndsWithAStop: /[.。]$/.test(first), first })
        .toEqual({ where, endsWithTheSecond: true, firstEndsWithAStop: true, first });
    }
    expect(fixtureErrors).toEqual([]);
  } finally { await closePage(); }
// About 3s here (2026-11-17); 60s for a slow CI runner.
}, 60_000);
