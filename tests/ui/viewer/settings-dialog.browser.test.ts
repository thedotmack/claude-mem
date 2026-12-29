import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, connectToPage, failOnCiWithoutChrome, type DevToolsPage, type OwnedChrome,
} from '../../helpers/chrome-devtools';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager';
const DEFAULT_SETTINGS = SettingsDefaultsManager.getAllDefaults();
import { SECTION_WORDS, categoryLabel } from '../../../src/ui/viewer/components/ContextSettingsModal';
import { SETTINGS_SECTIONS } from '../../../src/ui/viewer/utils/settings-form';
import { contextPreviewHash, settingsHash, timelineHash } from '../../../src/ui/viewer/utils/memory-route';
import { SETTINGS_START_HASH, connectLoadedSettings, launchSettingsFixture, serveSettingsFixture, showSection } from './settings-fixture';

// Memory settings is a page (#/settings/<category>) and the saved context preview another (#/context-preview), design
// pass Phase 11. These were the settings dialog's regressions; the file keeps its name so its history stays readable.
failOnCiWithoutChrome('CI requires Chrome or Chromium for the settings page regressions.');

const ESC = '\x1b';
/** A preview as the worker writes it: ANSI codes, three observation rows, and its shortened note above the oldest row kept. */
const PREVIEW = [
  `${ESC}[2mAccess Claude-Mem Rules + Tools: ~/.claude-mem/RULES-AND-TOOLS.md${ESC}[0m`, '',
  `${ESC}[1m${ESC}[36mNov 15, 2026${ESC}[0m`, '',
  `${ESC}[0m\n\n[Terminal preview truncated. The model received the full selected context; additional observations are not shown here.]\n`,
  `  ${ESC}[2m#11${ESC}[0m  ${ESC}[2m5:21 PM${ESC}[0m  🔵  First kept row `,
  `  ${ESC}[2m#12${ESC}[0m           🔵  Second kept row `,
  `  ${ESC}[2m#13${ESC}[0m  ${ESC}[2m5:22 PM${ESC}[0m  🔵  Third kept row `, '',
].join('\n');

const field = (label: string) =>
  `[...document.querySelectorAll('.form-field')].find(x => x.querySelector('.form-field-label')?.textContent === ${JSON.stringify(label)})`;
const setValue = (selector: string, value: string) => `(() => {
  const input = ${selector};
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
})()`;

/** Waits until `expression` is true in the page, or fails saying what did not happen. */
async function until(page: DevToolsPage, expression: string, what: string, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (!await page.evaluate(expression)) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen`);
    await Bun.sleep(10);
  }
}

/** Chooses `value` in a <select> as a reader does (the change event React listens to). */
const choose = (selector: string, value: string) => `(() => {
  const select = ${selector};
  select.value = ${JSON.stringify(value)};
  select.dispatchEvent(new Event('change', { bubbles: true }));
})()`;

async function pressEscape(page: DevToolsPage) {
  const key = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  await page.settle();
}

async function setWidth(page: DevToolsPage, width: number) {
  await page.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
  await page.settle(); await page.settle();
}

const OBSERVATIONS = `${field('Observations')}.querySelector('input')`;
const QUESTION = `document.querySelector('.inline-confirm-question')?.textContent ?? null`;
const DISCARD = `[...document.querySelectorAll('.inline-confirm button')].find(b => b.textContent === 'Discard changes').click()`;
/** True when the page's beforeunload listener stops a full page load (the browser then asks in its own words). */
const BEFOREUNLOAD_STOPS = `(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; })()`;
const visible = (selector: string) => `(() => { const element = document.querySelector(${JSON.stringify(selector)}); return !!element && element.getClientRects().length > 0; })()`;
/** The preview link inside the window and clear of the sticky footer. */
const PREVIEW_IN_VIEW = `(() => {
  const link = document.querySelector('.settings-preview-link a').getBoundingClientRect();
  const footer = document.querySelector('.settings-footer').getBoundingClientRect();
  return link.height > 0 && link.top >= 0 && link.bottom <= Math.min(innerHeight, footer.top);
})()`;
/** Words as the source writes them: the test reads the page's own word tables (SECTION_WORDS) with no translation. */
const english = (words: string) => words;

(chromeExecutablePath ? it : it.skip)('says whether anything is unsaved, keeps Save dimmed until something is, and asks in the page however the settings are left, with history kept on Cancel', async () => {
  const posts: unknown[] = [];
  const { server, ready } = serveSettingsFixture({
    settings: { CLAUDE_MEM_PROVIDER: 'codex', CLAUDE_MEM_CONTEXT_OBSERVATIONS: '40' },
    post: async request => { posts.push(await request.json()); return Response.json({ success: true }); },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-page-');
    page = await connectLoadedSettings(chrome, server.url.href);
    const { evaluate, settle, send } = page;
    // Headless Chrome hides the page on a native Escape, which stops the frames settle() waits for.
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const footer = () => evaluate(`({
      changes: document.querySelector('.settings-changes')?.textContent ?? null,
      saveDimmed: document.querySelector('.save-btn').getAttribute('aria-disabled'),
      saveDisabled: document.querySelector('.save-btn').disabled,
    })`);
    /** Where the page is: the address, how many history entries there are, the question (if asked) and the page shown. */
    const where = () => evaluate(`({ hash: location.hash, entries: history.length, question: ${QUESTION},
      onPage: !!document.querySelector('.settings-page'), left: document.querySelector('#left-settings')?.textContent ?? null })`);
    const answerCancel = `[...document.querySelectorAll('.inline-confirm button')].find(b => b.textContent === 'Cancel').click()`;
    await until(page, `${OBSERVATIONS}.value === '40'`, 'Settings load');
    const layout = await evaluate(`({
      title: document.querySelector('h1').textContent,
      crumb: document.querySelector('.mem-crumbs a').textContent,
      crumbHref: document.querySelector('.mem-crumbs a').getAttribute('href'),
      categories: [...document.querySelectorAll('.settings-categories a')].map(link => link.getAttribute('href')),
      current: document.querySelector('.settings-categories a[aria-current="page"]').firstElementChild.textContent,
      shownPanels: [...document.querySelectorAll('.settings-category-panel')].filter(panel => !panel.hidden).map(panel => panel.querySelector('h2').textContent),
      dialogs: document.querySelectorAll('[role="dialog"], .modal-backdrop').length,
    })`);
    const clean = await footer();
    const unloadWhenClean = await evaluate(BEFOREUNLOAD_STOPS);
    await evaluate('document.querySelector(".save-btn").click()'); await settle();
    const postsAfterDimmedSave = posts.length;

    await evaluate(setValue(OBSERVATIONS, '41')); await settle();
    const dirty = await footer();

    // The fields stay editable while the question is open. Undo the last edit in place.
    const beforeUndo = await where();
    await evaluate(`document.querySelector('.mem-crumbs a').click()`);
    await until(page, `!!document.querySelector('.inline-confirm')`, 'The question before undo');
    await evaluate(setValue(OBSERVATIONS, '40')); await settle();
    const undone = await footer();
    expect(await where()).toEqual(beforeUndo);

    // In the page: the breadcrumb asks before the address moves (no history entry), the question takes focus, Escape
    // keeps editing.
    await evaluate(setValue(OBSERVATIONS, '42')); await settle();
    expect(await evaluate(`document.querySelector('.settings-footer-acts').hidden`)).toBe(false);
    const unloadWhenDirty = await evaluate(BEFOREUNLOAD_STOPS);
    const opened = await where();
    await evaluate(`${OBSERVATIONS}.focus()`);
    await evaluate(`document.querySelector('.mem-crumbs a').click()`);
    await until(page, `!!document.querySelector('.inline-confirm')`, 'The breadcrumb question');
    await settle();
    const askedFromCrumb = { ...(await where()), focus: await evaluate('document.activeElement?.textContent'),
      saveHidden: await evaluate(`document.querySelector('.settings-footer-acts').hidden`) };
    await pressEscape(page);
    const keptEditing = await evaluate(`({ question: !!document.querySelector('.inline-confirm'), hash: location.hash, entries: history.length,
      value: ${OBSERVATIONS}.value, focusBack: document.activeElement === ${OBSERVATIONS} })`);

    // Cancel, and the bar's "…" > Memory logs, ask the same, before the address moves.
    await evaluate(`document.querySelector('.settings-cancel').click()`);
    await until(page, `!!document.querySelector('.inline-confirm')`, 'The Cancel question');
    const askedFromCancel = await where();
    await evaluate(answerCancel); await settle();
    await evaluate(`document.querySelector('.mem-bar .header-more').click()`); await settle();
    await evaluate(`[...document.querySelectorAll('.header-menu [role="menuitem"]')].find(item => item.textContent === 'Memory logs').click()`);
    await until(page, `!!document.querySelector('.inline-confirm')`, 'The menu question');
    const askedFromMenu = await where();
    await evaluate(answerCancel); await settle();
    const cancelledMenu = { ...(await where()), focus: await evaluate(`document.activeElement === document.querySelector('.mem-bar .header-more')`) };
    await evaluate(`document.querySelector('.mem-bar .header-more').click()`); await settle();
    await evaluate(`[...document.querySelectorAll('.header-menu [role="menuitem"]')].find(item => item.textContent === 'Memory logs').click()`);
    await until(page, `!!document.querySelector('.inline-confirm')`, 'The menu question again');
    await evaluate(DISCARD);
    await until(page, `!!document.querySelector('#left-settings')`, 'Leaving for the logs');
    const discarded = await where();

    // Browser Back: history is [settings, logs, timeline, settings]. Change something, go Back, answer Cancel.
    await evaluate(`location.hash = ${JSON.stringify(timelineHash())}`);
    await until(page, `document.querySelector('#left-settings')?.textContent === 'timeline'`, 'Going to the timeline');
    await evaluate(`location.hash = ${JSON.stringify(SETTINGS_START_HASH)}`);
    await until(page, `!!document.querySelector('fieldset.settings-fields:not(:disabled)')`, 'Coming back to the settings');
    const reopened = { value: await evaluate(`${OBSERVATIONS}.value`), ...(await footer()) };
    const settingsEntries = await evaluate('history.length');
    await evaluate(setValue(OBSERVATIONS, '43')); await settle();
    await evaluate('history.back()');
    await until(page, `!!document.querySelector('.inline-confirm') && location.hash === ${JSON.stringify(SETTINGS_START_HASH)}`, 'The Back question');
    const askedFromBack = { ...(await where()), value: await evaluate(`${OBSERVATIONS}.value`) };
    await evaluate(answerCancel); await settle();
    const cancelledBack = { ...(await where()), value: await evaluate(`${OBSERVATIONS}.value`) };
    // Back, Cancel, Back lands on the timeline: the entry Back reached was never rewritten. (Edited back to the saved
    // value first, so this Back does not ask.)
    await evaluate(setValue(OBSERVATIONS, '40')); await settle();
    await evaluate('history.back()');
    await until(page, `document.querySelector('#left-settings')?.textContent === 'timeline'`, 'Back after a cancelled Back');
    const backAfterCancel = await where();
    await evaluate('history.forward()');
    await until(page, `!!document.querySelector('fieldset.settings-fields:not(:disabled)')`, 'Forward to the settings');

    // Back, then "Discard changes": history as it was without the question; forward is the settings page, its draft
    // back to the saved value.
    await evaluate(setValue(OBSERVATIONS, '44')); await settle();
    await evaluate('history.back()');
    await until(page, `!!document.querySelector('.inline-confirm') && location.hash === ${JSON.stringify(SETTINGS_START_HASH)}`, 'The second Back question');
    await evaluate(DISCARD);
    await until(page, `document.querySelector('#left-settings')?.textContent === 'timeline'`, 'Going Back');
    const discardedBack = await where();
    await evaluate('history.forward()');
    await until(page, `!!document.querySelector('fieldset.settings-fields:not(:disabled)')`, 'Going forward');
    const forward = { hash: await evaluate('location.hash'), value: await evaluate(`${OBSERVATIONS}.value`), ...(await footer()) };

    // A link answered with Cancel leaves no entry behind: the next Back still reaches the timeline.
    await evaluate(setValue(OBSERVATIONS, '45')); await settle();
    await evaluate(`document.querySelector('.mem-crumbs a').click()`);
    await until(page, `!!document.querySelector('.inline-confirm')`, 'The breadcrumb question again');
    await evaluate(answerCancel); await settle();
    const cancelledCrumb = await where();
    await evaluate(setValue(OBSERVATIONS, '40')); await settle();
    await evaluate('history.back()');
    await until(page, `document.querySelector('#left-settings')?.textContent === 'timeline'`, 'Back after a cancelled link');
    const backAfterCrumb = await where();

    expect(layout).toEqual({
      title: 'Memory settings', crumb: 'Memory', crumbHref: timelineHash(),
      categories: SETTINGS_SECTIONS.map(section => settingsHash(section)), current: 'Next session', shownPanels: ['What the next session receives'], dialogs: 0,
    });
    expect(clean).toEqual({ changes: 'No changes to save.', saveDimmed: 'true', saveDisabled: false });
    expect(unloadWhenClean).toBe(false);
    expect(postsAfterDimmedSave).toBe(0);
    expect(dirty).toEqual({ changes: '1 unsaved change', saveDimmed: null, saveDisabled: false });
    expect(undone).toEqual(clean);
    expect(unloadWhenDirty).toBe(true);
    const question = 'Leave without saving? Your 1 unsaved change will be lost.';
    const asked = { hash: SETTINGS_START_HASH, entries: opened.entries, question, onPage: true, left: null };
    expect(askedFromCrumb).toEqual({ ...asked, focus: 'Cancel', saveHidden: true });
    expect(keptEditing).toEqual({ question: false, hash: SETTINGS_START_HASH, entries: opened.entries, value: '42', focusBack: true });
    expect(askedFromCancel).toEqual(asked);
    expect(askedFromMenu).toEqual(asked);
    expect(cancelledMenu).toEqual({ ...asked, question: null, focus: true });
    expect(discarded).toEqual({ hash: '#/logs', entries: opened.entries + 1, question: null, onPage: false, left: 'logs' });
    expect(reopened).toEqual({ value: '40', ...clean });
    const onSettings = { hash: SETTINGS_START_HASH, entries: settingsEntries, onPage: true, left: null };
    expect(askedFromBack).toEqual({ ...onSettings, question, value: '43' });
    expect(cancelledBack).toEqual({ ...onSettings, question: null, value: '43' });
    const onTimeline = { hash: timelineHash(), entries: settingsEntries, question: null, onPage: false, left: 'timeline' };
    expect(backAfterCancel).toEqual(onTimeline);
    expect(discardedBack).toEqual(onTimeline);
    expect(forward).toEqual({ hash: SETTINGS_START_HASH, value: '40', ...clean });
    expect(cancelledCrumb).toEqual({ ...onSettings, question: null });
    expect(backAfterCrumb).toEqual(onTimeline);
    expect(posts).toEqual([]);
  } finally {
    page?.close(); await chrome?.close(); server.stop(true);
  }
}, 80000);

(chromeExecutablePath ? it : it.skip)('gives each category its own address: a column on a desktop, a select on a phone, replacing the address, never a sideways strip', async () => {
  const { server, ready } = serveSettingsFixture({
    settings: { CLAUDE_MEM_PROVIDER: 'openai-compatible', CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: 'https://owned-gateway.example.invalid/a/very/long/path/v1' },
    post: () => Response.json({ success: true }),
    projects: { projects: ['owned/a-project-name-long-enough-to-run-past-a-phone-screen-edge'], sources: ['claude'],
      projectsBySource: { claude: ['owned/a-project-name-long-enough-to-run-past-a-phone-screen-edge'] } },
    route: request => new URL(request.url).pathname === '/api/context/preview' ? new Response(PREVIEW) : undefined,
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-categories-');
    page = await connectLoadedSettings(chrome, server.url.href);
    const { evaluate } = page;
    const shown = () => evaluate(`({
      hash: location.hash,
      panel: [...document.querySelectorAll('.settings-category-panel')].filter(panel => !panel.hidden).map(panel => panel.querySelector('h2').textContent),
      select: document.querySelector('.settings-category-select select').value,
      current: document.querySelector('.settings-categories a[aria-current="page"]')?.firstElementChild.textContent ?? null,
    })`);
    const controls = () => evaluate(`({ column: ${visible('.settings-categories')}, select: ${visible('.settings-category-select')},
      preview: ${PREVIEW_IN_VIEW}, previewHref: document.querySelector('.settings-preview-link a').getAttribute('href') })`);
    /** The page's scroll and where the shown category's heading sits against the window. */
    const scrolled = () => evaluate(`(() => {
      const heading = [...document.querySelectorAll('.settings-category-panel')].find(panel => !panel.hidden).querySelector('h2').getBoundingClientRect();
      return { top: document.querySelector('.mem-scroll').scrollTop, headingInView: heading.top >= 0 && heading.bottom <= innerHeight };
    })()`);
    /** The page's widths against the window: nothing runs past the right edge. */
    const sideways = () => evaluate(`(() => {
      const scroller = document.querySelector('.mem-scroll');
      return { page: document.documentElement.scrollWidth > innerWidth, box: scroller.scrollWidth > scroller.clientWidth + 1 };
    })()`);

    const widths: Record<number, unknown> = {};
    for (const width of [1440, 1024, 768]) {
      await setWidth(page, width);
      await evaluate(`document.querySelector('.settings-preview-link a').scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await page.settle();
      widths[width] = await controls();
    }
    await setWidth(page, 1440);
    const historyBefore = await evaluate('history.length');
    await evaluate(showSection('Search'));
    await until(page, `location.hash === ${JSON.stringify(settingsHash('search'))}`, 'Choosing Search');
    const fromColumn = { ...(await shown()), history: await evaluate('history.length') };
    // Deep in a long category, another one opens at its heading, not part-way down.
    await evaluate(showSection('Record and summarize'));
    await until(page, `location.hash === ${JSON.stringify(settingsHash('record-and-summarize'))}`, 'Choosing Record and summarize');
    await evaluate(`(() => { const box = document.querySelector('.mem-scroll'); box.scrollTop = box.scrollHeight; })()`); await page.settle();
    const deepInProvider = await scrolled();
    await evaluate(showSection('Advanced'));
    await until(page, `location.hash === ${JSON.stringify(settingsHash('advanced'))}`, 'Choosing Advanced');
    await page.settle();
    const advancedOpened = await scrolled();

    await setWidth(page, 390);
    const phone = await controls();
    const label = await evaluate(`document.querySelector('label[for="' + CSS.escape(document.querySelector('.settings-category-select select').id) + '"]').textContent`);
    const options = await evaluate(`[...document.querySelector('.settings-category-select select').options].map(option => option.textContent)`);
    await evaluate(choose(`document.querySelector('.settings-category-select select')`, 'backups'));
    await until(page, `location.hash === ${JSON.stringify(settingsHash('backups'))}`, 'Choosing Backups');
    const fromSelect = { ...(await shown()), history: await evaluate('history.length') };
    // Every category at 390px, the longest fields and help included, then the preview page.
    const runsPast: string[] = [];
    for (const section of SETTINGS_SECTIONS) {
      await evaluate(choose(`document.querySelector('.settings-category-select select')`, section));
      await until(page, `location.hash === ${JSON.stringify(settingsHash(section))}`, `Choosing ${section}`);
      await page.settle();
      const result = await sideways();
      if (result.page || result.box) runsPast.push(section);
    }
    await evaluate(`document.querySelector('.settings-preview-link a').click()`);
    await until(page, `!!document.querySelector('.context-preview-text')`, 'The preview at 390px');
    const previewSideways = await sideways();
    await evaluate(`document.querySelector('.context-preview-wrap').click()`); await page.settle();
    const unwrappedSideways = await sideways();
    const unwrappedText = await evaluate(`(() => { const pre = document.querySelector('.context-preview-text'); return { scrolls: pre.scrollWidth > pre.clientWidth, focusable: pre.tabIndex === 0 }; })()`);

    // An address names its category; an unknown one opens the first.
    await evaluate(`location.hash = '#/settings/advanced'`);
    await until(page, `!!document.querySelector('.settings-page')`, 'Opening Advanced by its address');
    const byAddress = await shown();
    const entriesBeforeUnknown = await evaluate('history.length');
    await evaluate(`location.hash = '#/settings/no-such-category'`);
    await until(page, `document.querySelector('.settings-category-select select')?.value === 'start'`, 'Opening an unknown category');
    await page.settle();
    const unknown = { ...(await shown()), history: await evaluate('history.length') };
    // From the first category itself (the category shown does not change), the address is still put right.
    await evaluate(`location.hash = '#/settings/another-unknown-one'`);
    await until(page, `location.hash === ${JSON.stringify(settingsHash(SETTINGS_SECTIONS[0]))}`, 'Correcting a second unknown category');
    const unknownAgain = { ...(await shown()), history: await evaluate('history.length') };

    const desktop = { column: true, select: false, preview: true, previewHref: contextPreviewHash() };
    expect(widths).toEqual({ 1440: desktop, 1024: desktop, 768: desktop });
    expect(fromColumn).toEqual({ hash: settingsHash('search'), panel: ['Search'], select: 'search', current: 'Search', history: historyBefore });
    expect(deepInProvider.top).toBeGreaterThan(0);
    expect(advancedOpened).toEqual({ top: 0, headingInView: true });
    expect(phone).toEqual({ column: false, select: true, preview: true, previewHref: contextPreviewHash() });
    expect(label).toBe('Settings category');
    // Every category by its own words, Images with whether images are kept (the saved settings keep them by default).
    expect(options).toEqual(SETTINGS_SECTIONS.map(section => categoryLabel(section, true, english)));
    expect(options).not.toEqual(SETTINGS_SECTIONS.map(section => SECTION_WORDS[section].title));
    expect(fromSelect).toEqual({ hash: settingsHash('backups'), panel: ['Backups'], select: 'backups', current: 'Backups', history: historyBefore });
    expect(runsPast).toEqual([]);
    expect(previewSideways).toEqual({ page: false, box: false });
    // Unwrapped, the text scrolls inside its own box (keyboard-focusable), never the page.
    expect(unwrappedSideways).toEqual({ page: false, box: false });
    expect(unwrappedText).toEqual({ scrolls: true, focusable: true });
    expect(byAddress).toMatchObject({ hash: '#/settings/advanced', panel: ['Advanced'] });
    // An unknown category opens the first, and the address is put right in place (no new history entry).
    const corrected = { hash: settingsHash(SETTINGS_SECTIONS[0]), panel: [SECTION_WORDS[SETTINGS_SECTIONS[0]].title], select: SETTINGS_SECTIONS[0] };
    expect(unknown).toMatchObject({ ...corrected, history: entriesBeforeUnknown + 1 });
    expect(unknownAgain).toMatchObject({ ...corrected, history: entriesBeforeUnknown + 2 });
  } finally {
    page?.close(); await chrome?.close(); server.stop(true);
  }
}, 80000); // This file's bound for every test: Chrome's 30 s start, then the page's 10 s waits (until), each under it.

(chromeExecutablePath ? it : it.skip)('keeps the draft and the save state through a trip to the preview, which is not leaving', async () => {
  const posts: Record<string, unknown>[] = [];
  const { server, ready } = serveSettingsFixture({
    settings: { CLAUDE_MEM_PROVIDER: 'codex', CLAUDE_MEM_CONTEXT_FULL_COUNT: '3', CLAUDE_MEM_CONTEXT_OBSERVATIONS: '40' },
    post: async request => { posts.push(await request.json()); return Response.json({ success: true }); },
    projects: { projects: ['owned-project'], sources: ['claude'], projectsBySource: { claude: ['owned-project'] } },
    route: request => new URL(request.url).pathname === '/api/context/preview' ? new Response(PREVIEW) : undefined,
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-trip-');
    page = await connectLoadedSettings(chrome, server.url.href);
    const { evaluate, settle } = page;
    const count = `${field('Full observations count')}.querySelector('input')`;
    const footerLine = () => evaluate(`document.querySelector('.settings-changes')?.textContent ?? document.querySelector('.save-status').textContent`);
    await evaluate(showSection('Next session'));
    await until(page, `location.hash === ${JSON.stringify(settingsHash('next-session'))}`, 'Choosing Display');
    await evaluate(setValue(count, '5')); await settle();
    const before = await footerLine();

    await evaluate(`document.querySelector('.settings-preview-link a').click()`);
    await until(page, `!!document.querySelector('.context-preview-page')`, 'Opening the preview');
    const onPreview = await evaluate(`({ hash: location.hash, question: !!document.querySelector('.inline-confirm'),
      title: document.querySelector('h1').textContent, crumb: document.querySelector('.mem-crumbs a').textContent,
      crumbHref: document.querySelector('.mem-crumbs a').getAttribute('href') })`);
    // A full page load from the preview still asks: the draft is unsaved.
    const unloadOnPreview = await evaluate(BEFOREUNLOAD_STOPS);
    await evaluate(`document.querySelector('.mem-crumbs a').click()`);
    await until(page, `location.hash === ${JSON.stringify(settingsHash('next-session'))} && !!document.querySelector('.settings-page')`, 'Going back to Display');
    const back = { value: await evaluate(`${count}.value`), line: await footerLine(), question: await evaluate(`!!document.querySelector('.inline-confirm')`) };

    await evaluate('document.querySelector(".save-btn").click()');
    await until(page, `!!document.querySelector('.save-status .success')`, 'The save');
    const saved = await footerLine();
    await evaluate(`document.querySelector('.settings-preview-link a').click()`);
    await until(page, `!!document.querySelector('.context-preview-page')`, 'Opening the preview again');
    await evaluate(`document.querySelector('.mem-crumbs a').click()`);
    await until(page, `!!document.querySelector('.settings-page')`, 'Going back again');
    const savedAfterTrip = { line: await footerLine(), value: await evaluate(`${count}.value`) };

    // With unsaved changes, the preview's "Show all in the timeline" asks first, then sets the project and leaves.
    await evaluate(setValue(count, '6')); await settle();
    await evaluate(`document.querySelector('.settings-preview-link a').click()`);
    await until(page, `!!document.querySelector('.context-preview-note button')`, 'The shortened preview');
    await evaluate(`document.querySelector('.context-preview-note button').click()`);
    await until(page, `!!document.querySelector('.inline-confirm')`, 'The question on the preview');
    const askedOnPreview = await evaluate(`({ question: ${QUESTION}, projects: window.timelineProjects, hash: location.hash })`);
    await evaluate(DISCARD);
    await until(page, `document.querySelector('#left-settings')?.textContent === 'timeline'`, 'Leaving for the timeline');
    const leftForTimeline = await evaluate(`({ projects: window.timelineProjects, hash: location.hash })`);

    expect(before).toBe('1 unsaved change');
    expect(onPreview).toEqual({ hash: contextPreviewHash(), question: false, title: 'Saved context preview', crumb: 'Memory settings', crumbHref: settingsHash('next-session') });
    expect(unloadOnPreview).toBe(true);
    expect(back).toEqual({ value: '5', line: '1 unsaved change', question: false });
    expect(saved).toMatch(/^Saved at /);
    expect(savedAfterTrip).toEqual({ line: saved, value: '5' });
    expect(posts).toEqual([{ CLAUDE_MEM_CONTEXT_FULL_COUNT: '5' }]);
    expect(askedOnPreview).toEqual({ question: 'Leave without saving? Your 1 unsaved change will be lost.', projects: [], hash: contextPreviewHash() });
    expect(leftForTimeline).toEqual({ projects: ['owned-project'], hash: timelineHash() });
  } finally {
    page?.close(); await chrome?.close(); server.stop(true);
  }
}, 80000); // This file's bound for every test: Chrome's 30 s start, then the page's 10 s waits (until), each under it.

(chromeExecutablePath ? it : it.skip)('reports a configured secret without showing its value, locks read-only fields, and sizes the preview from what it returned', async () => {
  const { server, ready } = serveSettingsFixture({
    settings: { CLAUDE_MEM_PROVIDER: 'gemini', CLAUDE_MEM_GEMINI_API_KEY: 'owned-secret', CLAUDE_CODE_PATH: '/opt/owned/claude' },
    post: () => Response.json({ success: true }),
    projects: { projects: ['owned-project'], sources: ['claude'], projectsBySource: { claude: ['owned-project'] } },
    route: request => new URL(request.url).pathname === '/api/context/preview' ? new Response(PREVIEW) : undefined,
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-fields-');
    page = await connectLoadedSettings(chrome, server.url.href);
    const { evaluate } = page;

    await evaluate(showSection('Record and summarize'));
    await until(page, `!!${field('Gemini API Key')}`, 'Choosing AI provider');
    const key = `${field('Gemini API Key')}.querySelector('input')`;
    const credential = await evaluate(`({ type: ${key}.type, value: ${key}.value,
      configured: ${field('Gemini API Key')}.textContent.includes('Credential configured'),
      leaked: document.body.textContent.includes('owned-secret') })`);

    await evaluate(showSection('Advanced'));
    await until(page, `location.hash === ${JSON.stringify(settingsHash('advanced'))}`, 'Choosing Advanced');
    const cliPath = `${field('Claude executable')}.querySelector('input')`;
    await evaluate(`${cliPath}.focus()`);
    const readOnly = await evaluate(`({
      readOnly: ${cliPath}.readOnly, value: ${cliPath}.value, lock: !!${cliPath}.parentElement.querySelector('svg'),
      focused: document.activeElement === ${cliPath},
      labelled: document.querySelector('label[for="' + CSS.escape(${cliPath}.id) + '"]')?.textContent,
    })`);

    await evaluate(`document.querySelector('.settings-preview-link a').click()`);
    await until(page, `/characters$/.test(document.querySelector('.context-preview-size')?.textContent ?? '')`, 'The preview');
    const preview = await evaluate(`({
      size: document.querySelector('.context-preview-size').textContent,
      note: document.querySelector('.context-preview-note span')?.textContent,
      noteInText: document.querySelector('.context-preview-text').textContent.includes('Terminal preview truncated'),
      shownText: document.querySelector('.context-preview-text').textContent,
      name: document.querySelector('.context-preview-text').getAttribute('aria-label'),
      wrap: document.querySelector('.context-preview-wrap').getAttribute('aria-pressed'),
      copy: document.querySelector('.context-preview-tools .copy-button').textContent,
      dots: document.querySelectorAll('.context-preview [style*="50%"]').length,
      labelledSelects: [...document.querySelectorAll('.context-preview-choices select')].map(select => document.querySelector('label[for="' + CSS.escape(select.id) + '"]')?.textContent),
      showAll: [...document.querySelectorAll('.context-preview-note button')].map(button => button.textContent),
    })`);
    // Nothing unsaved: "Show all in the timeline" goes straight there with the project.
    await evaluate(`document.querySelector('.context-preview-note button').click()`);
    await until(page, `!!document.querySelector('#left-settings')`, 'Showing all in the timeline');
    const afterShowAll = await evaluate(`({ projects: window.timelineProjects, hash: location.hash })`);

    expect(credential).toEqual({ type: 'password', value: '', configured: true, leaked: false });
    expect(readOnly).toEqual({ readOnly: true, value: '/opt/owned/claude', lock: true, focused: true, labelled: 'Claude executable' });
    // Exact counts of what the preview returned: its three rows and the text as shown (no ANSI codes, no note).
    expect(preview.size).toBe(`3 observations shown · ${[...preview.shownText].length} characters`);
    expect(preview).toMatchObject({
      note: 'Preview shortened. The model receives the full context; older observations are not shown here.',
      noteInText: false, name: 'Saved context preview: claude · owned-project', wrap: 'true', copy: 'Copy preview', dots: 0,
      labelledSelects: ['Source', 'Project'], showAll: ['Show all in the timeline'],
    });
    expect(afterShowAll).toEqual({ projects: ['owned-project'], hash: timelineHash() });
  } finally {
    page?.close(); await chrome?.close(); server.stop(true);
  }
}, 80000);

/** A preview of `rows` observation rows for `project`, as the worker writes them. */
const previewOf = (project: string, rows: number) => [
  `${ESC}[1m${ESC}[36mNov 15, 2026${ESC}[0m`, '',
  ...Array.from({ length: rows }, (_, index) => `  ${ESC}[2m#${index + 1}${ESC}[0m  ${ESC}[2m5:2${index} PM${ESC}[0m  🔵  ${project} row ${index + 1} `), '',
].join('\n');

(chromeExecutablePath ? it : it.skip)('keeps the preview name, counts and copied text with the selected source and project', async () => {
  let releaseAlpha!: () => void;
  const alphaHeld = new Promise<void>(resolve => { releaseAlpha = resolve; });
  let releaseBeta!: () => void;
  const betaHeld = new Promise<void>(resolve => { releaseBeta = resolve; });
  const previewReads: string[] = [];
  const projects = ['alpha', 'beta', 'unavailable'];
  const { server, ready } = serveSettingsFixture({
    settings: { CLAUDE_MEM_PROVIDER: 'codex' },
    post: () => Response.json({ success: true }),
    projects: { projects, sources: ['claude'], projectsBySource: { claude: projects } },
    route: async request => {
      const url = new URL(request.url);
      if (url.pathname !== '/api/context/preview') return undefined;
      const project = url.searchParams.get('project') ?? '';
      previewReads.push(`${url.searchParams.get('platformSource') ?? 'all'}:${project}`);
      if (project === 'alpha') await alphaHeld;
      if (project === 'beta') await betaHeld;
      if (project === 'unavailable') return new Response('Unavailable', { status: 503 });
      return new Response(previewOf(project, project === 'beta' ? 3 : 2));
    },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-preview-choice-');
    page = await connectLoadedSettings(chrome, server.url.href);
    const { evaluate, settle } = page;
    const words = await evaluate(`({
      help: [...document.querySelectorAll('.form-field')].find(f => f.querySelector('.form-field-label')?.textContent === 'Observations').querySelector('.field-help').textContent,
      link: document.querySelector('.settings-preview-link p').textContent,
    })`);
    await evaluate(`document.querySelector('.settings-preview-link a').click()`);
    await until(page, `!!document.querySelector('.context-preview-page')`, 'Opening the preview');
    const selects = `document.querySelectorAll('.context-preview-choices select')`;
    const look = () => evaluate(`({
      name: document.querySelector('.context-preview-text')?.getAttribute('aria-label') ?? null,
      choice: [...${selects}].map(select => select.value),
      size: /characters$/.test(document.querySelector('.context-preview-size').textContent) ? document.querySelector('.context-preview-size').textContent : null,
      loading: document.querySelector('.context-preview-loading')?.textContent ?? null,
    })`);
    const waiting = await evaluate(`document.querySelector('.context-preview-size').textContent`);
    releaseAlpha();
    await until(page, `/^2 observations · /.test(document.querySelector('.context-preview-size').textContent)`, 'The first preview');
    const pageWords = await evaluate(`({
      firstSource: ${selects}[0].options[0].textContent,
      labels: [...document.querySelectorAll('.context-preview-choices label')].map(label => label.textContent),
    })`);
    const first = await look();
    await evaluate(`
      window.previewCopies = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
        window.previewCopies.push(text);
        if (window.previewCopies.length === 1) await new Promise(resolve => { window.finishAlphaCopy = resolve; });
      } } });
    `);
    const copyButton = `document.querySelector('.context-preview-tools .copy-button')`;
    const copyPreview = () => evaluate(`(() => {
      const button = ${copyButton};
      button.focus();
      button.click();
      return { disabled: button.disabled, copies: window.previewCopies };
    })()`);

    // Leave the button for the project picker before alpha's copy completes.
    const alphaText = await evaluate(`document.querySelector('.context-preview-text').textContent`);
    expect(await copyPreview()).toEqual({ disabled: false, copies: [alphaText] });
    await evaluate(`${selects}[1].focus()`);

    // Neither the debounce nor the pending read should let Copy pick up alpha under beta's name.
    await evaluate(choose(`${selects}[1]`, 'beta'));
    await settle();
    const justChosen = await look();
    expect(await copyPreview()).toEqual({ disabled: true, copies: [alphaText] });
    const deadline = Date.now() + 10000;
    while (!previewReads.includes('claude:beta')) {
      if (Date.now() > deadline) throw new Error('The beta preview was never read');
      await Bun.sleep(10);
    }
    await settle();
    const whileRead = await look();
    expect(await copyPreview()).toEqual({ disabled: true, copies: [alphaText] });
    releaseBeta();
    await until(page, `/^3 observations · /.test(document.querySelector('.context-preview-size').textContent)`, 'The beta preview');
    const arrived = await look();
    const betaText = await evaluate(`document.querySelector('.context-preview-text').textContent`);
    await evaluate('window.finishAlphaCopy()');
    await settle();
    expect(await evaluate(`${copyButton}.textContent`)).toBe('Copy preview');
    expect(await copyPreview()).toEqual({ disabled: false, copies: [alphaText, betaText] });
    await settle();
    expect(await evaluate(`${copyButton}.textContent`)).toBe('Copied');

    // "All sources" is the empty choice; the preview's name says it rather than dropping it.
    await evaluate(choose(`${selects}[0]`, ''));
    await until(page, `document.querySelector('.context-preview-text')?.getAttribute('aria-label') === 'Saved context preview: All sources · beta'`, 'The all-sources preview');
    const allSources = await look();
    await evaluate(choose(`${selects}[1]`, 'unavailable'));
    await until(page, `!!document.querySelector('.context-preview-error')`, 'The failed preview');
    expect(await evaluate(`!!document.querySelector('.context-preview-text, .context-preview-tools .copy-button')`)).toBe(false);

    expect(words).toEqual({
      // The bounds come from SETTING_RANGES (0 to 200 for this field).
      help: 'Number of recent observations to include in context (0-200)',
      link: 'See what the saved settings include for a source and project.',
    });
    expect(waiting).toBe('Preview the saved configuration for the selected source and project.');
    expect(pageWords).toEqual({ firstSource: 'All sources', labels: ['Source', 'Project'] });
    expect(first).toEqual({ name: 'Saved context preview: claude · alpha', choice: ['claude', 'alpha'], size: expect.stringMatching(/^2 observations · \d+ characters$/), loading: null });
    expect(justChosen).toEqual({ name: null, choice: ['claude', 'beta'], size: null, loading: 'Loading preview...' });
    expect(whileRead).toEqual(justChosen);
    expect(arrived).toEqual({ name: 'Saved context preview: claude · beta', choice: ['claude', 'beta'], size: expect.stringMatching(/^3 observations · \d+ characters$/), loading: null });
    expect(allSources).toEqual({ name: 'Saved context preview: All sources · beta', choice: ['', 'beta'], size: expect.stringMatching(/^3 observations · \d+ characters$/), loading: null });
  } finally {
    releaseAlpha();
    releaseBeta(); page?.close(); await chrome?.close(); server.stop(true);
  }
}, 80000);

(chromeExecutablePath ? it : it.skip)('keeps cleared numbers blank for retyping and blocks Save until they are valid', async () => {
  const posts: Record<string, unknown>[] = [];
  const { server, ready } = serveSettingsFixture({
    settings: {
      CLAUDE_MEM_PROVIDER: 'openrouter', CLAUDE_MEM_OPENROUTER_MODEL: 'owned/model', CLAUDE_MEM_OPENROUTER_APP_NAME: 'owned-app',
      CLAUDE_MEM_BACKUP_INTERVAL_HOURS: '48', CLAUDE_MEM_BACKUP_RETAIN_COUNT: '9', CLAUDE_MEM_WORKER_PORT: '41234',
    },
    post: async request => { posts.push(await request.json()); return Response.json({ success: true }); },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-cleared-');
    page = await connectLoadedSettings(chrome, server.url.href);
    const { evaluate, settle } = page;
    const input = (label: string) => `${field(label)}.querySelector('input')`;
    const cleared: Record<string, unknown> = {};
    for (const [section, label] of [['Backups', 'Interval (hours)'], ['Backups', 'Snapshots to keep'],
      ['Record and summarize', 'OpenRouter Model'], ['Record and summarize', 'App Name (Optional)']] as const) {
      await evaluate(showSection(section)); await settle();
      await evaluate(setValue(input(label), '')); await settle();
      cleared[label] = await evaluate(`({ value: ${input(label)}.value, placeholder: ${input(label)}.placeholder })`);
    }
    const changes = await evaluate(`document.querySelector('.settings-changes').textContent`);
    const save = 'document.querySelector(".save-btn")';
    await evaluate(`${save}.click()`);
    expect(await evaluate(`${save}.getAttribute('aria-disabled')`)).toBe('true');
    expect(posts).toEqual([]);
    await evaluate(showSection('Backups'));
    const interval = input('Interval (hours)');
    const retain = input('Snapshots to keep');
    expect(await evaluate(`[${interval}.getAttribute('aria-invalid'), ${retain}.getAttribute('aria-invalid')]`)).toEqual(['true', 'true']);
    await evaluate(`${field('Interval (hours)')}.querySelector('.settings-field-reset').click()`);
    await evaluate(`${retain}.focus()`);
    await page.send('Input.insertText', { text: '12' });
    expect(await evaluate(`${retain}.value`)).toBe('12');
    await evaluate(`${save}.click()`);
    await until(page, `!!document.querySelector('.save-status .success')`, 'The save');

    expect(cleared).toEqual({
      'Interval (hours)': { value: '', placeholder: '' },
      'Snapshots to keep': { value: '', placeholder: '' },
      // A text field stays empty, with the default the worker will use as its placeholder.
      'OpenRouter Model': { value: '', placeholder: `e.g., ${DEFAULT_SETTINGS.CLAUDE_MEM_OPENROUTER_MODEL}` },
      'App Name (Optional)': { value: '', placeholder: DEFAULT_SETTINGS.CLAUDE_MEM_OPENROUTER_APP_NAME },
      // The Worker Port field is read-only now (bind-time setting, file/env only — see
      // FILE_ONLY_SETTING_KEYS), so it no longer belongs in a cleared-fields save test.
    });
    expect(changes).toBe('4 unsaved changes');
    expect(posts).toEqual([{
      CLAUDE_MEM_BACKUP_INTERVAL_HOURS: DEFAULT_SETTINGS.CLAUDE_MEM_BACKUP_INTERVAL_HOURS,
      CLAUDE_MEM_BACKUP_RETAIN_COUNT: '12',
      CLAUDE_MEM_OPENROUTER_MODEL: '',
      CLAUDE_MEM_OPENROUTER_APP_NAME: '',
    }]);
  } finally {
    page?.close(); await chrome?.close(); server.stop(true);
  }
}, 80000);

(chromeExecutablePath ? it : it.skip)('a refused save says so with its reason under Details, and the words go once the form is back to no changes or the settings are opened again', async () => {
  let refusals = 0;
  const { server, ready } = serveSettingsFixture({
    settings: { CLAUDE_MEM_PROVIDER: 'codex', CLAUDE_MEM_CONTEXT_OBSERVATIONS: '40' },
    post: () => { refusals++; return Response.json({ error: `Owned refusal ${refusals} ✓` }, { status: 400, statusText: 'Bad Request' }); },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-refused-');
    page = await connectLoadedSettings(chrome, server.url.href);
    const { evaluate, settle } = page;
    await until(page, `${OBSERVATIONS}.value === '40'`, 'Settings load');
    const footer = () => evaluate(`({
      changes: document.querySelector('.settings-changes')?.textContent ?? null,
      failure: document.querySelector('.save-status .error')?.firstChild?.textContent ?? null,
      reason: document.querySelector('.save-status .error pre')?.textContent ?? null,
      folded: document.querySelector('.save-status .error details') ? !document.querySelector('.save-status .error details').open : null,
      saved: !!document.querySelector('.save-status .success'),
    })`);
    const saveAndWait = async (count: number) => {
      await evaluate('document.querySelector(".save-btn").click()');
      const deadline = Date.now() + 10000;
      while (refusals < count || await evaluate('document.querySelector(".save-btn").disabled')) {
        if (Date.now() > deadline) throw new Error('The refused save did not finish');
        await Bun.sleep(10);
      }
      await settle();
    };

    await evaluate(setValue(OBSERVATIONS, '41')); await settle();
    await saveAndWait(1);
    const refused = await footer();
    await evaluate(setValue(OBSERVATIONS, '40')); await settle();
    const editedBack = await footer();
    await evaluate(setValue(OBSERVATIONS, '42')); await settle();
    const editedAgain = await footer();
    await saveAndWait(2);
    const refusedAgain = await footer();
    await evaluate(`document.querySelector('.settings-cancel').click()`);
    await until(page, `!!document.querySelector('.inline-confirm')`, 'The Cancel question');
    await evaluate(DISCARD);
    await until(page, `!!document.querySelector('#left-settings')`, 'Leaving');
    await evaluate(`location.hash = ${JSON.stringify(SETTINGS_START_HASH)}`);
    await until(page, `!!document.querySelector('fieldset.settings-fields:not(:disabled)')`, 'Opening the settings again');
    const reopened = await footer();

    expect(refused).toEqual({ changes: '1 unsaved change', failure: 'Could not save settings.', reason: '✗ Error: Owned refusal 1 ✓', folded: true, saved: false });
    expect(editedBack).toEqual({ changes: 'No changes to save.', failure: null, reason: null, folded: null, saved: false });
    expect(editedAgain).toEqual({ changes: '1 unsaved change', failure: null, reason: null, folded: null, saved: false });
    expect(refusedAgain).toEqual({ ...refused, reason: '✗ Error: Owned refusal 2 ✓' });
    expect(reopened).toEqual(editedBack);
  } finally {
    page?.close(); await chrome?.close(); server.stop(true);
  }
}, 80000);

// The Fly host's gate refuses GET /api/settings (services/viewer-host/src/gate.ts BLOCKED_READ_PREFIXES) with a 403. The
// page keeps what the viewer showed for a refused read: it says it could not load the settings (the cause under
// Details, then Retry) in a footer that stays in view, and the fields stay disabled on their defaults, never presented
// as loaded and never saved. The category list says nothing worked out from those defaults (Images is not "On").
(chromeExecutablePath ? it : it.skip)('a refused settings read says so in a footer that stays in view, and never offers the defaults as loaded', async () => {
  let loads = 0;
  const posts: unknown[] = [];
  const { server, ready } = serveSettingsFixture({
    settings: () => { loads++; return Response.json({ error: 'This works only on your own computer.' }, { status: 403 }); },
    post: async request => { posts.push(await request.json()); return Response.json({ success: true }); },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-refused-read-');
    page = await connectToPage(chrome, server.url.href + SETTINGS_START_HASH);
    const { evaluate, settle } = page;
    await until(page, `!!document.querySelector('.save-status .error')`, 'The refused read');
    const look = () => evaluate(`(() => {
      const footer = document.querySelector('.settings-footer').getBoundingClientRect();
      return {
        status: document.querySelector('.save-status').textContent,
        alert: document.querySelector('.save-status [role="alert"]')?.firstChild?.textContent ?? null,
        changes: document.querySelector('.settings-changes')?.textContent ?? null,
        fieldsDisabled: document.querySelector('fieldset.settings-fields').disabled,
        saveDisabled: document.querySelector('.save-btn').disabled,
        footerInView: footer.top >= 0 && footer.bottom <= innerHeight,
        preview: document.querySelector('.settings-preview-link a').getAttribute('href'),
        hints: [...document.querySelectorAll('.settings-category-hint')].map(hint => hint.textContent),
        options: [...document.querySelector('.settings-category-select select').options].map(option => option.textContent),
      };
    })()`);
    await setWidth(page, 1440);
    const desktop = await look();
    // The longest category on a phone: the footer still sits at the foot of the window.
    await setWidth(page, 390);
    await evaluate(choose(`document.querySelector('.settings-category-select select')`, 'record-and-summarize'));
    await until(page, `location.hash === ${JSON.stringify(settingsHash('record-and-summarize'))}`, 'Choosing AI provider');
    await settle();
    const longPhone = { ...(await look()), pageTaller: await evaluate(`(() => { const box = document.querySelector('.mem-scroll'); return box.scrollHeight > box.clientHeight; })()`) };
    await evaluate(`document.querySelector('.save-btn').click()`); await settle();
    await evaluate(`[...document.querySelectorAll('.save-status button')].find(button => button.textContent === 'Retry').click()`);
    const retryDeadline = Date.now() + 10000;
    while (loads < 2) {
      if (Date.now() > retryDeadline) throw new Error('Retry did not read the settings again');
      await Bun.sleep(10);
    }
    await until(page, `!!document.querySelector('.save-status .error')`, 'The second refusal');
    const afterRetry = await look();

    const refused = {
      status: 'Could not load settings.DetailsHTTP 403Retry', alert: 'Could not load settings.', changes: null,
      fieldsDisabled: true, saveDisabled: true, footerInView: true, preview: contextPreviewHash(),
      hints: [], options: SETTINGS_SECTIONS.map(section => SECTION_WORDS[section].title),
    };
    expect(desktop).toEqual(refused);
    expect(longPhone).toEqual({ ...refused, pageTaller: true });
    expect(afterRetry).toEqual(refused);
    expect(loads).toBe(2);
    expect(posts).toEqual([]);
  } finally {
    page?.close(); await chrome?.close(); server.stop(true);
  }
}, 80000); // This file's bound for every test: Chrome's 30 s start, then the page's 10 s waits (until), each under it.
