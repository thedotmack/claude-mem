import { afterAll, beforeAll, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import {
  REPOSITORY_ROOT, UNTHROTTLED_TIMER_FLAGS, chromeExecutablePath, compileBrowserFixture, connectToPage,
  failOnCiWithoutChrome, htmlResponse, launchChrome, myWorkFontResponse, scriptResponse, withTimeout, type DevToolsPage, type OwnedChrome,
} from '../../helpers/chrome-devtools';
import { REFRESH_LINE_STATES, type RefreshLineState } from '../../../src/ui/my-work/src/live/refresh-line';
import { STORY_LEARNED_NAMED } from '../../../src/ui/my-work/src/live/build-story';
import { SAMPLE_REQUESTS, requestTitle } from '../../../src/ui/my-work/src/data';

failOnCiWithoutChrome('CI requires Chrome for the My Work home page regressions.');

/**
 * Phase 3 of the pro-max-v16 plan, on the real components with the app's compiled stylesheet:
 * - the focus review's four states (Machine and sync, design pass Phase 4; it replaced the refresh line on six pages):
 *   what each says, that a failure says when it failed and how old the review on screen is in plain words with its raw
 *   cause folded under Technical details, that the worker's own sentences show as they are, that Try review again shows
 *   wherever this page can start a review, and that every press shows its outcome (a fake source, never a worker);
 *   Technical details is 44px on a touch phone;
 * - the home page (design pass Phase 6, Codex D01 and D03, Claude D02 and D03) on the sample: its first line counts
 *   the requests marked as waiting on the owner; the first of them leads with its recorded sentence and the page's one
 *   primary button (G1), or, with none, the working request with the newest review leads with its percent and review
 *   time; the others and the working ones sit beside it with their Requests tabs, three rows each, then a See all that
 *   counts what its tab holds once rows are cut; the first three focus areas follow, with See all wherever a card is
 *   left out; nothing at all leaves no lead card; nothing is said under the alert when nothing could be read; on a phone
 *   the lists are one link each, named for screen readers by their headings;
 * - a focus area's page (split from the home page in Phase 6): Shipped is one folded line until opened (G4), the build
 *   story's recap tells times in the page's one clock and links to the Build story page, and a suggested area's page has
 *   one orange button;
 * - the Build story page (design pass Phase 7, Codex D12; it replaced the story's sheet): its entries' times in the
 *   reader's clock, four learned rules with the rest counted, and every entry under the shared fold row;
 * - Reply (G2) on a request whose conversation cannot be continued lands on the drawer's line saying so.
 */

const app = resolve(REPOSITORY_ROOT, 'src/ui/my-work');
let styles = '';
let bundle = '';
let server: ReturnType<typeof Bun.serve> | undefined;
let chrome: OwnedChrome | undefined;
let page: DevToolsPage | undefined;
const fixtureErrors: string[] = [];
let markReady: () => void = () => {};

/** The refresh record behind each of the review's states (RefreshLineState is the one list; the fixture draws one each). */
const CAUSE = 'Claude Code: reviews: g_8f5a02b65d34: database is locked';
const NO_AGENT = 'No logged-in Claude Code, Codex or Gemini on this computer yet.';
const REFRESH_CASES: Record<RefreshLineState, object> = {
  'up-to-date': { state: 'ok', finishedAt: 'Nov 16 at 12:19 pm', finishedAtIso: '2026-11-16T20:19:00.000Z', error: null },
  updating: { state: 'running', finishedAt: null, error: null },
  failed: { state: 'failed', finishedAt: 'Nov 16 at 12:19 pm', finishedAtIso: '2026-11-16T20:19:00.000Z', error: CAUSE },
  'waiting-for-agent': { state: 'waiting-for-agent', finishedAt: null, error: NO_AGENT },
};

beforeAll(async () => {
  if (!chromeExecutablePath) return;
  // Compile the application's real stylesheet and candidates; hand-written fixture CSS could hide a regression.
  const appRequire = createRequire(resolve(app, 'package.json'));
  const { compile } = appRequire('@tailwindcss/node');
  const { Scanner } = appRequire('@tailwindcss/oxide');
  const css = await compile(readFileSync(resolve(app, 'src/index.css'), 'utf8'), { base: app, onDependency() {} });
  const scanner = new Scanner({ sources: [{ base: resolve(app, 'src'), pattern: '**/*.{ts,tsx}', negated: false }] });
  styles = css.build(scanner.scan());
  // The page imports its focus artwork (.webp) and the artwork's stylesheet (components/focus-artwork.css); neither is
  // measured here.
  bundle = compileBrowserFixture(`
    import React from './src/ui/my-work/node_modules/react';
    import { createRoot } from './src/ui/my-work/node_modules/react-dom/client';
    import { MotionConfig } from './src/ui/my-work/node_modules/motion/react';
    import { TooltipProvider } from './src/ui/my-work/src/components/ui/tooltip';
    import { FocusReview } from './src/ui/my-work/src/pages/machine-sync';
    import { RequestDetail } from './src/ui/my-work/src/components/request-detail';
    import { MyWork } from './src/ui/my-work/src/pages/my-work';
    import { FocusAreaPage } from './src/ui/my-work/src/pages/focus-area';
    import { BuildStory } from './src/ui/my-work/src/pages/build-story';
    import { RefreshNotStartedError, SAMPLE_REQUESTS } from './src/ui/my-work/src/data';
    import { REFRESH_LINE_STATES } from './src/ui/my-work/src/live/refresh-line';
    import { sampleSource } from './src/ui/my-work/src/live/sample-source';
    import { useStore } from './src/ui/my-work/src/store';
    window.React = React;
    window.store = useStore;
    const report = (message) => fetch('/fixture-error', { method: 'POST', body: String(message) });
    window.addEventListener('error', (event) => report(event.error?.stack ?? event.message));
    window.addEventListener('unhandledrejection', (event) => report(event.reason?.stack ?? event.reason));
    const view = new URLSearchParams(location.search).get('view');
    // The sample, with its refresh counted instead of run, and answered as the test says (window.nextAnswer): Try again
    // starts one refresh and nothing else. A page this computer's worker serves ('local') is the one that can start
    // one; the views that need it say so.
    const local = view === 'refresh' || view === 'refresh-default' || view === 'reply';
    const source = Object.create(sampleSource, local ? { sourceKind: { value: 'local' } } : {});
    window.refreshStarts = 0;
    window.nextAnswer = { state: 'running' };
    source.refreshWork = () => {
      window.refreshStarts++;
      const answer = window.nextAnswer;
      return answer.refuse ? Promise.reject(new RefreshNotStartedError(answer.status, answer.refuse)) : Promise.resolve(answer);
    };
    if (view === 'reply') {
      // A page that can continue conversations (live/conversation-continuation.ts canContinueConversations); none of
      // these is reached for a conversation that cannot be continued.
      source.loadConversationContinuation = () => new Promise(() => {});
      source.continueConversation = () => Promise.reject(new Error('not in this fixture'));
      source.stopConversationContinuation = () => Promise.reject(new Error('not in this fixture'));
      source.subscribeToConversationContinuations = () => () => {};
    }
    useStore.getState().startWorkSource(source);
    const ignore = () => {};
    const run = { label: 'request-progress', lastRunAt: 'Nov 16 at 1:32 am', deviceName: 'this computer' };
    const cases = ${JSON.stringify(REFRESH_CASES)};
    const root = createRoot(document.getElementById('root'));
    const Providers = ({ children }) => <MotionConfig reducedMotion="user"><TooltipProvider delayDuration={150}>{children}</TooltipProvider></MotionConfig>;
    if (view === 'refresh') {
      root.render(<Providers><main style={{ padding: 16, display: 'grid', gap: 24, maxWidth: 900 }}>
        {REFRESH_LINE_STATES.map((name) => <section key={name} data-case={name}><FocusReview refresh={cases[name]} run={run} learning={null} goalsRun={null} goalsReadError={null} /></section>)}
      </main></Providers>);
    } else if (view === 'refresh-default') {
      // The record changes when the test says (window.setRefresh), as the worker's refresh.json does.
      function DefaultLine() {
        const [refresh, setRefresh] = React.useState(cases.failed);
        window.setRefresh = setRefresh;
        return <FocusReview refresh={refresh} run={run} learning={null} goalsRun={null} goalsReadError={null} />;
      }
      const raw = { state: 'waiting-for-agent', finishedAt: null, error: 'None of the allowed agents (Codex) is logged in on this computer.' };
      root.render(<Providers><main style={{ padding: 16, display: 'grid', gap: 24, maxWidth: 900 }}>
        <section data-case="default"><DefaultLine /></section>
        <section data-case="waiting-other"><FocusReview refresh={raw} run={run} learning={null} goalsRun={null} goalsReadError={null} /></section>
      </main></Providers>);
    } else if (view === 'story') {
      // The Build story page on the sample's model; a test gives it the story it needs (window.useDatedStory, useLongStory).
      root.render(<Providers><main style={{ padding: 16, maxWidth: 900, margin: '0 auto' }}><BuildStory /></main></Providers>);
    } else if (view === 'suggested') {
      // A suggested area (its header holds Keep) with a request that needs you filed under it, once the sample is read.
      (function fileUnderSuggestedArea() {
        if (useStore.getState().work.load.state !== 'loaded') return requestAnimationFrame(fileUnderSuggestedArea);
        useStore.setState((state) => { state.work.load.model.requests.find((request) => request.id === 'r3').focusAreaId = 'fa-team'; });
      })();
      root.render(<Providers><main style={{ padding: 16 }}><FocusAreaPage focusAreaId="fa-team" /></main></Providers>);
    } else if (view === 'reply') {
      // Reply on a request whose one conversation is Gemini's, which cannot be continued from here, or on one with none.
      const conversations = new URLSearchParams(location.search).get('conversations') === 'none' ? []
        : [{ tool: 'Gemini', at: 'Oct 20, 12:40 pm', title: 'Forecast choices', platform: 'gemini', conversationSessionId: '0f6c9c38-6a63-4f5e-9d39-2f2b0b6c1a11' }];
      const request = { ...SAMPLE_REQUESTS.find((entry) => entry.id === 'r5'), conversations };
      // Reply's open drawer (store openRequestDrawer with reply), set without writing the address, so the DevTools
      // target keeps the URL the test looks it up by.
      useStore.setState((state) => { state.view.openRequest = { id: request.id, fromLiveFeed: null, fallback: request, replyAsked: true }; });
      root.render(<Providers><RequestDetail request={request} onClose={ignore} onOpenFocus={ignore} /></Providers>);
    } else {
      root.render(<Providers><main style={{ padding: 16, maxWidth: 1296, margin: '0 auto' }}><MyWork /></main></Providers>);
    }
    (function waitForPage() {
      const drawn = view === 'refresh' ? document.querySelectorAll('[data-focus-review]').length === REFRESH_LINE_STATES.length
        : view === 'refresh-default' ? document.querySelectorAll('[data-focus-review]').length === 2
              : view === 'story' ? document.querySelector('[data-story-latest]')
                : view === 'suggested' ? document.querySelector('[data-slot="button"]') && document.querySelector('[data-focus-header] h1')
                  : view === 'reply' ? document.querySelector('[role="dialog"]')
                      : document.querySelector('[data-home-first-line]');
      if (drawn) document.fonts.ready.then(() => fetch('/fixture-ready'));
      else requestAnimationFrame(waitForPage);
    })();
    window.lineOf = (name) => document.querySelector('[data-case="' + name + '"]');
    // The sample's requests changed in place, as a live model would bring them (the home page's cases).
    window.setRequests = (change) => useStore.setState((state) => { const load = state.work.load; if (load.state === 'loaded') load.model.requests = change(load.model.requests); });
    // Any other part of the model changed in place (its focus areas, whether the worker could read its store).
    window.setModel = (change) => useStore.setState((state) => { const load = state.work.load; if (load.state === 'loaded') change(load.model); });
    // What the home page shows: its first line, its lead card, the lists beside it and the focus areas.
    window.homeFacts = () => {
      // Drawn for the eye: a screen-reader-only element is a 1px box.
      const shown = (element) => { const box = element.getBoundingClientRect(); return box.width > 1 && box.height > 1 && getComputedStyle(element).visibility !== 'hidden'; };
      const words = (element) => element ? element.innerText.replace(/\\s+/g, ' ').trim() : null;
      const lead = document.querySelector('[data-lead-card]');
      return {
        firstLine: words(document.querySelector('[data-home-first-line]')),
        lead: lead ? {
          kind: lead.dataset.leadCard, label: words(lead.querySelector('p')), title: words(lead.querySelector('h2')),
          sentence: words(lead.querySelector('[data-lead-sentence]')), progress: words(lead.querySelector('[data-lead-progress]')),
          opens: lead.querySelector('a[data-request-opener]')?.dataset.requestOpener ?? null,
        } : null,
        beside: [...document.querySelectorAll('[data-beside-lead]')].map((section) => ({
          kind: section.dataset.besideLead, heading: words([...section.querySelectorAll('h2')].find(shown) ?? null),
          // The section's name, from its heading (aria-labelledby), the only one it has.
          name: section.hasAttribute('aria-label') ? 'aria-label: ' + section.getAttribute('aria-label') : document.getElementById(section.getAttribute('aria-labelledby'))?.textContent ?? null,
          rows: [...section.querySelectorAll('[data-requests-row]')].filter(shown).map((row) => words(row.querySelector('[data-row-title]'))),
          states: section.querySelectorAll('[data-state-words]').length,
          links: [...section.querySelectorAll('a:not([data-requests-row])')].filter(shown).map((link) => ({ words: words(link), href: new URL(link.href).search })),
        })),
        areas: [...document.querySelectorAll('[data-home-area]')].filter(shown).map((card) => ({ id: card.dataset.homeArea, words: words(card), picture: !!card.querySelector('img'), href: new URL(card.href).search })),
        seeAllAreas: [...document.querySelectorAll('[data-home-areas] h2 + a')].filter(shown).map(words)[0] ?? null,
        empty: words(document.querySelector('[data-slot="empty"]')),
        quiet: [...document.querySelectorAll('nav[aria-label="More of your work"] a, nav[aria-label="More of your work"] button')].map(words),
      };
    };
    window.visibleText = (element) => element.innerText;
    // The build story with dated chapters as request-progress writes their headings (24-hour times), for the recap.
    // The headings' days and times are UTC, as request-progress writes them; writtenAtIso dates them (Nov 17, 02:12 UTC).
    // Written just now: the page words "written …" from that instant in the reader's clock (Phase 6 fix V3), never the
    // words beside it, here an older model's 24-hour words, which would show as written.
    window.useDatedStory = () => useStore.setState((state) => { const load = state.work.load; if (load.state === 'loaded') load.model.buildStory = {
      recap: 'Opening paragraph.', paragraphs: ['Opening paragraph.'], writtenAt: '15:10', writtenAtIso: new Date().toISOString(),
      chapters: [{ heading: null, paragraphs: ['Opening paragraph.'] }, { heading: 'Nov 13-14: first entry', paragraphs: ['a.'] },
        { heading: 'Nov 15 22:05: second entry', paragraphs: ['b.'] }, { heading: 'Nov 16 01:56: third entry', paragraphs: ['c.'] },
        { heading: 'Nov 16 13:20: fourth entry', paragraphs: ['d.'] }],
    }; });
    // A story as long as the owner's (24 dated entries on Nov 16).
    window.useLongStory = (entries) => useStore.setState((state) => { const load = state.work.load; if (load.state === 'loaded') load.model.buildStory = {
      recap: 'Opening paragraph.', paragraphs: ['Opening paragraph.'], writtenAt: '3:10 pm',
      chapters: [{ heading: null, paragraphs: ['Opening paragraph, long enough to wrap past three lines in the sheet so its Read all fold has something to fold. '.repeat(4)] },
        ...Array.from({ length: entries }, (_, index) => ({ heading: 'Nov ' + (index + 1) + ': entry ' + (index + 1), paragraphs: ['What happened that day, in a sentence or two.'] }))],
    }; });
    window.orangeOnFirstScreen = () => [...document.querySelectorAll('[data-slot="button"][data-variant="default"]')].filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < innerHeight && rect.width > 0 && rect.height > 0;
    }).map((button) => button.textContent);
  `, ['--loader:.webp=empty', '--loader:.css=empty']);
  // The stylesheet's @font-face rules ask for ./files/<name>.woff2 (Geist and Geist Mono); widths depend on the font,
  // so the real files are served (myWorkFontResponse).
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/') return htmlResponse(`<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/fixture.js"></script>`);
    if (path === '/fixture.js') return scriptResponse(bundle);
    if (path === '/app.css') return new Response(styles, { headers: { 'Content-Type': 'text/css' } });
    const font = myWorkFontResponse(path);
    if (font) return font;
    if (path === '/fixture-ready') { markReady(); return new Response('ready'); }
    if (path === '/fixture-error') { fixtureErrors.push(await request.text()); return new Response('noted'); }
    return new Response('not found', { status: 404 });
  } });
});

afterAll(() => { server?.stop(true); });

/** A touch phone (plan rule 6's coarse pointer): 390×844 with touch events, as app-shell.browser.test.ts emulates it. */
const PHONE = { width: 390, height: 844, touch: true };

async function openFixture(query: string, viewport: { width: number; height: number; touch?: boolean }) {
  const ready = new Promise<void>((resolveReady) => { markReady = resolveReady; });
  const url = `${server!.url.href}?${query}`;
  chrome = launchChrome(url, { profilePrefix: 'claude-mem-home-board-', remoteDebugging: true, extraFlags: UNTHROTTLED_TIMER_FLAGS });
  // The sample page draws in about 1s here (2026-11-16, like the toggle-width fixture's 0.78–0.85s); 20s is for a cold
  // Chrome on a shared CI runner.
  await withTimeout(ready, 20_000, `home board fixture (${query}) did not draw`);
  page = await connectToPage(chrome, url);
  await page.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: !!viewport.touch });
  if (viewport.touch) {
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    expect(await page.evaluate("matchMedia('(pointer: coarse)').matches")).toBe(true);
  }
  await page.settle();
}
async function closeFixture() {
  page?.close();
  page = undefined;
  await chrome?.close();
  chrome = undefined;
}

/**
 * Waits for `expression` to be true in the page. A click's result draws within a frame or two (17–33ms), so the default
 * 5s only covers a loaded CI runner; a wait on something slower passes its own deadline. Each check is one DevTools
 * round trip, every 50ms: about three frames, so a change is seen soon after it draws without a stream of evaluations.
 */
async function waitFor(expression: string, what: string, timeoutMs = 5_000, shown?: string) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page!.evaluate(`Boolean(${expression})`)) return;
    await Bun.sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}${shown ? `; the page showed ${JSON.stringify(await page!.evaluate(shown))}` : ''}`);
}

/** What one focus review shows, read in the page. */
const readLine = (name: string) => page!.evaluate(`(() => {
  const line = window.lineOf(${JSON.stringify(name)});
  const root = line.querySelector('[data-focus-review]');
  const button = [...line.querySelectorAll('button')].find((element) => /Review now|Try review again/.test(element.textContent));
  return {
    state: root?.getAttribute('data-focus-review'),
    text: window.visibleText(line),
    status: line.querySelector('[data-focus-review] [role="status"]')?.innerText ?? null,
    alerts: [...line.querySelectorAll('[role="alert"]')].map((alert) => alert.innerText),
    button: button ? { text: button.textContent, ariaDisabled: button.getAttribute('aria-disabled') } : null,
    details: [...line.querySelectorAll('button[aria-expanded]')].filter((trigger) => trigger.textContent.trim() === 'Technical details')
      .map((trigger) => ({ expanded: trigger.getAttribute('aria-expanded'), height: trigger.getBoundingClientRect().height })),
    spinning: [...line.querySelectorAll('svg')].filter((svg) => getComputedStyle(svg).animationName !== 'none').length,
  };
})()`);
const pressTryAgain = (name: string) => page!.evaluate(`[...window.lineOf(${JSON.stringify(name)}).querySelectorAll('button')].find((element) => element.textContent === 'Try review again').click()`);

(chromeExecutablePath ? it : it.skip)('the focus review says each of its four states; a failure says when, how old the review is, and folds its cause under Technical details', async () => {
  await openFixture('source=sample&view=refresh', { width: 1100, height: 900 });
  try {
    expect(await page!.evaluate('document.querySelectorAll("[data-focus-review]").length')).toBe(REFRESH_LINE_STATES.length);
    const upToDate = await readLine('up-to-date');
    expect(upToDate.state).toBe('up-to-date');
    expect(upToDate.status).toContain('Last reviewed at');
    expect(upToDate.alerts).toEqual([]);
    expect(upToDate.button).toEqual({ text: 'Review now', ariaDisabled: null });

    const updating = await readLine('updating');
    expect(updating.state).toBe('updating');
    expect(updating.status).toContain('Reviewing your goals and progress now');
    // The worker runs it: the button waits and the line above says why; one spinner turns, not two (rule 8).
    expect(updating.button?.ariaDisabled).toBe('true');
    expect(updating.spinning).toBe(1);

    // The worker's own sentence for why it waits is the visible line (#5535), nothing folded.
    const waiting = await readLine('waiting-for-agent');
    expect(waiting.state).toBe('waiting-for-agent');
    expect(waiting.status).toBe(`Waiting to review: ${NO_AGENT}`);
    expect(waiting.text).toContain('Configure My Work to use an API provider');
    expect(waiting.alerts).toEqual([]);
    expect(waiting.details).toEqual([]);

    const failed = await readLine('failed');
    expect(failed.state).toBe('failed');
    // When it failed and how old the review on screen is, in plain words; no internal id, no database message.
    expect(failed.status).toMatch(/^The .+ review failed\.$/);
    expect(failed.text).toContain('Your last reviewed view is from');
    expect(failed.text).not.toContain('g_8f5a02b65d34');
    expect(failed.text).not.toContain('database is locked');
    expect(failed.button?.text).toBe('Try review again');
    expect(failed.details.map((detail: { expanded: string }) => detail.expanded)).toEqual(['false']);
    // Technical details opens on the raw cause, in monospace.
    await page!.evaluate(`[...window.lineOf('failed').querySelectorAll('button[aria-expanded]')].find((button) => button.textContent.trim() === 'Technical details').click()`);
    await waitFor(`window.visibleText(window.lineOf('failed')).includes('database is locked')`, 'the raw cause under Technical details');
    const cause = await page!.evaluate(`(() => { const shown = [...window.lineOf('failed').querySelectorAll('p')].find((element) => element.textContent.includes('database is locked')); return getComputedStyle(shown).fontFamily })()`);
    expect(cause).toMatch(/mono|Menlo|Courier/i);
    // Try review again starts one review through the page's source (a counting fake here, never a worker).
    expect(await page!.evaluate('window.refreshStarts')).toBe(0);
    await pressTryAgain('failed');
    await waitFor('window.refreshStarts === 1', 'Try review again to start a review');
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // The whole test takes about 2s here (2026-11-16); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('every press of Try review again shows its outcome: nothing new, a run, a newer failure, a refused start', async () => {
  await openFixture('view=refresh-default', { width: 1100, height: 900 });
  try {
    // This page's worker can start a review, so the failure carries Try review again.
    expect((await readLine('default')).button).toEqual({ text: 'Try review again', ariaDisabled: null });
    // Nothing was due: the worker keeps its failed record, and the panel says so instead of looking dead.
    await page!.evaluate(`window.nextAnswer = { state: 'idle' }`);
    await pressTryAgain('default');
    await waitFor(`window.visibleText(window.lineOf('default')).includes('Nothing new to review')`, 'the nothing-new outcome');
    expect((await readLine('default')).state).toBe('failed');
    // A run started: the panel reads updating at once, before the worker's record says so.
    await page!.evaluate(`window.nextAnswer = { state: 'running' }`);
    await pressTryAgain('default');
    await waitFor(`window.lineOf('default').querySelector('[data-focus-review="updating"]')`, 'the panel to read updating');
    expect((await readLine('default')).status).toContain('Reviewing your goals and progress now');
    // The worker's record catches up with a new failure: the panel shows it, at its own time.
    await page!.evaluate(`window.setRefresh({ state: 'failed', finishedAt: 'Nov 16 at 2:36 pm', finishedAtIso: '2026-11-16T22:36:00.000Z', error: 'a newer cause' })`);
    await waitFor(`window.lineOf('default').querySelector('[data-focus-review="failed"]')`, 'the newer failure');
    const newer = await readLine('default');
    expect(newer.status).toContain(await page!.evaluate(`new Date('2026-11-16T22:36:00.000Z').toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\\s?(AM|PM)$/, (_, half) => ' ' + half.toLowerCase())`));
    // A start the worker refused with a raw error: a plain line, the raw text folded under Details (G17).
    const raw = "EACCES: permission denied, open '/Users/someone/.claude-mem/work-view/refresh.json'";
    await page!.evaluate(`window.nextAnswer = { refuse: ${JSON.stringify(raw)}, status: 500 }`);
    await pressTryAgain('default');
    await waitFor(`window.lineOf('default').querySelectorAll('[role="alert"]').length === 1`, 'the refusal alert');
    const refused = await readLine('default');
    expect(refused.alerts[0]).toContain('The review could not start. The worker refused it.');
    expect(refused.text).not.toContain('EACCES');
    // A refusal sentence the route sends on purpose shows as it is.
    await page!.evaluate(`window.nextAnswer = { refuse: 'Refresh is unavailable until setup finishes.', status: 409 }`);
    await pressTryAgain('default');
    await waitFor(`window.visibleText(window.lineOf('default')).includes('The review could not start: Refresh is unavailable until setup finishes.')`, 'the known refusal');
    // A waiting reason that is not one of the worker's fixed sentences goes under Technical details below the plain line.
    const other = await readLine('waiting-other');
    expect(other.status).toContain('Waiting for an agent to run the review');
    expect(other.text).not.toContain('Codex');
    expect(other.details.map((detail: { expanded: string }) => detail.expanded)).toEqual(['false']);
    expect(await page!.evaluate('window.refreshStarts')).toBe(4);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 3s here (2026-11-16); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('on a touch phone Technical details is 44px tall, as the Button\'s touch rule makes it', async () => {
  await openFixture('view=refresh-default', PHONE);
  try {
    const heights = await page!.evaluate(`[...document.querySelectorAll('button[aria-expanded]')].filter((trigger) => trigger.textContent.trim() === 'Technical details').map((trigger) => trigger.getBoundingClientRect().height)`);
    // The failed review's and the waiting review's (a reason not shown as it is).
    expect(heights).toHaveLength(2);
    for (const height of heights) expect(height).toBeGreaterThanOrEqual(44);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 1s here (2026-11-16); 60s for a slow CI runner.
}, 60_000);

/**
 * The sample's titles by request id, as the page words them (data.ts SAMPLE_REQUESTS, requestTitle): r5 your move
 * (Other), r3 done and waiting for a check (Cloud sync), r1 and r2 working, r4 and r8 shipped, r6, r7 and r9 idle. r2 has
 * no title of its own: it shows the title of the request it resolves to.
 */
const SAMPLE_TITLES: Record<string, string> = Object.fromEntries(SAMPLE_REQUESTS.map((request) => [request.id, requestTitle(request, (english) => english)]));
/** The sample Viewer area's open requests, as its card on Home counts them. */
const VIEWER_OPEN = SAMPLE_REQUESTS.filter((request) => request.focusAreaId === 'fa-viewer' && !request.closed).length;

(chromeExecutablePath ? it : it.skip)('home, several waiting: the first line counts them; the first leads with its recorded sentence and the one primary button; the others and the working requests sit beside it with their Requests tabs; then the first three focus areas', async () => {
  await openFixture('source=sample', { width: 1440, height: 900 });
  try {
    const home = await page!.evaluate('window.homeFacts()');
    expect(home.firstLine).toBe('2 requests are waiting on you.');
    // Your move before done-and-waiting-for-a-check (data.ts byAttention): r5 leads, with the owner's move as recorded.
    expect(home.lead).toEqual({ kind: 'waiting', label: 'Waiting on you in Other', title: SAMPLE_TITLES.r5, sentence: 'Pick which forecast to keep', progress: null, opens: 'r5' });
    // Beside it, the other one waiting, then the working ones (no review time recorded in the sample: the newest start
    // first), each list with its Requests tab; the rows carry no state words (the heading names it).
    expect(home.beside).toEqual([
      { kind: 'waiting', heading: 'Also waiting on you', name: 'Also waiting on you', rows: [SAMPLE_TITLES.r3], states: 0, links: [{ words: 'See all requests waiting on you', href: '?source=sample&view=requests&status=needs-you' }] },
      { kind: 'working', heading: 'Also working', name: 'Also working', rows: [SAMPLE_TITLES.r2, SAMPLE_TITLES.r1], states: 0, links: [{ words: 'See all working requests', href: '?source=sample&view=requests&status=working' }] },
    ]);
    // The first three kept areas in the owner's order, each with its picture, name, goal and open requests.
    expect(home.areas.map((area: { id: string }) => area.id)).toEqual(['fa-viewer', 'fa-sync', 'fa-search']);
    expect(home.areas[0]).toEqual({ id: 'fa-viewer', words: `Viewer Ship My Work LIVE as claude-mem 14. ${VIEWER_OPEN} requests`, picture: true, href: '?source=sample&focus=fa-viewer' });
    expect(home.seeAllAreas).toMatch(/^See all \d+$/);
    expect(home.quiet).toEqual([`All ${SAMPLE_REQUESTS.filter((request) => !request.closed).length} requests`, 'Build story']);
    // The lead card's Open request is the first screen's one primary button (G1).
    expect(await page!.evaluate('window.orangeOnFirstScreen()')).toEqual(['Open request']);
    // Nothing of the old home page is left: no Needs you block, no Moving now, no board, no ticker, no recap.
    expect(await page!.evaluate(`[document.querySelector('[data-board-view]'), document.querySelector('[data-ticker]'), document.querySelector('section.focus-overview'),
      [...document.querySelectorAll('h2')].find((heading) => /^(Needs you|Moving now|Build story)/i.test(heading.textContent))].filter(Boolean).length`)).toBe(0);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 2s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('home, one waiting: the line says so in the singular and nothing else waits beside it; none waiting: the working request with the newest review leads, with its percent and review time', async () => {
  await openFixture('source=sample', { width: 1440, height: 900 });
  try {
    await page!.evaluate(`window.setRequests((requests) => requests.filter((request) => request.id !== 'r3'))`);
    await waitFor(`window.homeFacts().firstLine === '1 request is waiting on you.'`, 'the singular line');
    let home = await page!.evaluate('window.homeFacts()');
    expect(home.lead.opens).toBe('r5');
    expect(home.beside.map((list: { kind: string }) => list.kind)).toEqual(['working']);
    // None waiting: r1 has the newest review (r2, which started later, has none recorded), so r1 leads and says why.
    await page!.evaluate(`window.setRequests((requests) => requests.filter((request) => request.id !== 'r5').map((request) => request.id === 'r1'
      ? { ...request, progress: { ...request.progress, reviewedAtIso: new Date(Date.now() - 60_000).toISOString() } } : request))`);
    await waitFor(`window.homeFacts().firstLine === 'No request is marked as waiting on you.'`, 'the line for none waiting');
    home = await page!.evaluate('window.homeFacts()');
    expect(home.lead).toMatchObject({ kind: 'working', label: 'Working in Viewer', title: SAMPLE_TITLES.r1, opens: 'r1',
      sentence: 'Turn your prompts into a spec, then a React wireframe that traces every element back to it.' });
    // Its reviewed percent and the review's time today, in the reader's clock.
    expect(home.lead.progress).toMatch(/^70% · Latest review at \d{1,2}:\d{2} (am|pm)$/);
    expect(home.beside).toEqual([{ kind: 'working', heading: 'Also working', name: 'Also working', rows: [SAMPLE_TITLES.r2], states: 0, links: [{ words: 'See all working requests', href: '?source=sample&view=requests&status=working' }] }]);
    expect(await page!.evaluate('window.orangeOnFirstScreen()')).toEqual(['Open request']);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 2s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('home with nothing waiting or working has no lead card; with no request at all it says none is recorded yet', async () => {
  await openFixture('source=sample', { width: 1440, height: 900 });
  try {
    await page!.evaluate(`window.setRequests((requests) => requests.filter((request) => request.id === 'r4'))`);
    await waitFor(`!document.querySelector('[data-lead-card]')`, 'no lead card');
    let home = await page!.evaluate('window.homeFacts()');
    expect(home).toMatchObject({ firstLine: 'No request is marked as waiting on you.', lead: null, beside: [], empty: null, quiet: ['All requests', 'Build story'] });
    expect(home.areas).toHaveLength(3);
    await page!.evaluate(`window.setRequests(() => [])`);
    await waitFor(`document.querySelector('[data-slot="empty"]')`, 'the empty state');
    home = await page!.evaluate('window.homeFacts()');
    expect(home).toMatchObject({ firstLine: 'No request is marked as waiting on you.', lead: null, beside: [],
      empty: 'No requests recorded yet. Ask an agent for something and it appears here.', quiet: ['Build story'] });
    expect(await page!.evaluate('window.orangeOnFirstScreen()')).toEqual([]);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 2s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('home names three rows beside the lead card; past them its See all says how many the Requests tab it opens holds', async () => {
  await openFixture('source=sample', { width: 1440, height: 900 });
  try {
    // Five more of the owner's moves and three more working requests: six wait beside the lead card, five work.
    await page!.evaluate(`window.setRequests((requests) => [...requests,
      ...[1, 2, 3, 4, 5].map((index) => ({ ...requests.find((request) => request.id === 'r5'), id: 'r5-' + index, title: 'Another move ' + index, contentFingerprint: 'r5-' + index })),
      ...[1, 2, 3].map((index) => ({ ...requests.find((request) => request.id === 'r1'), id: 'r1-' + index, title: 'Another working request ' + index, contentFingerprint: 'r1-' + index }))])`);
    await waitFor(`window.homeFacts().firstLine === '7 requests are waiting on you.'`, 'seven waiting');
    const home = await page!.evaluate('window.homeFacts()');
    // The cap is hit in both lists: three rows each, and the link counts every request of that kind, the lead's too.
    expect(home.beside.map((list: { kind: string; rows: string[]; links: { words: string }[] }) => ({ kind: list.kind, rows: list.rows.length, links: list.links.map((link) => link.words) }))).toEqual([
      { kind: 'waiting', rows: 3, links: ['See all 7 requests waiting on you'] },
      { kind: 'working', rows: 3, links: ['See all 5 working requests'] },
    ]);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 2s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('home with exactly three focus areas links to them all wherever it leaves one out: from 768 to 1024px, where the third card waits', async () => {
  for (const [width, cards, seeAll] of [[1440, 3, null], [900, 2, 'See all 3'], [390, 3, null]] as const) {
    await openFixture('source=sample', { width, height: 900 });
    try {
      // The sample's first three kept areas only.
      await page!.evaluate(`window.setModel((model) => { const kept = model.focusAreas.filter((area) => area.status === 'kept').slice(0, 3).map((area) => area.id); model.focusAreas = model.focusAreas.filter((area) => kept.includes(area.id)); })`);
      // The link is on the page at every width once a card can be left out, drawn only where one is.
      await waitFor(`document.querySelector('[data-home-areas] h2 + a')?.textContent === 'See all 3'`, 'three focus areas');
      const home = await page!.evaluate('window.homeFacts()');
      expect({ width, cards: home.areas.length, seeAll: home.seeAllAreas }).toEqual({ width, cards, seeAll });
      expect(fixtureErrors).toEqual([]);
    } finally { await closeFixture(); }
  }
  // About 3s here, three widths (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('home says nothing under the alert when the worker could not read its saved work and nothing was read', async () => {
  await openFixture('source=sample', { width: 1440, height: 900 });
  try {
    await page!.evaluate(`window.setModel((model) => { model.requests = []; model.sourceHealth = { connected: false, error: 'database is locked' }; })`);
    await waitFor(`document.querySelector('main').innerText.includes("Can't read local work right now")`, 'the alert');
    // As on Requests: no first line claims nothing waits, and no empty state claims nothing was recorded.
    expect(await page!.evaluate(`[!!document.querySelector('[data-home-first-line]'), !!document.querySelector('[data-slot="empty"]')]`)).toEqual([false, false]);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 1s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('home\'s links go where they say: Open request opens its request, See all its Requests tab, a focus area card its page, Build story its page', async () => {
  await openFixture('source=sample', { width: 1440, height: 900 });
  try {
    const view = () => page!.evaluate(`(({ section, focusChoice, requestsStatus, openRequest }) => ({ section, focusChoice, requestsStatus, request: openRequest?.id ?? null }))(window.store.getState().view)`);
    await page!.evaluate(`document.querySelector('[data-lead-card] a[data-request-opener]').click()`);
    expect(await view()).toEqual({ section: 'work', focusChoice: null, requestsStatus: null, request: 'r5' });
    await page!.evaluate(`window.store.getState().closeRequestDrawer()`);
    await page!.evaluate(`document.querySelector('[data-beside-lead="working"] [data-requests-row]').click()`);
    expect((await view()).request).toBe('r2');
    await page!.evaluate(`window.store.getState().closeRequestDrawer()`);
    await page!.evaluate(`[...document.querySelectorAll('[data-beside-lead="working"] a')].find((link) => link.textContent === 'See all working requests').click()`);
    expect(await view()).toEqual({ section: 'requests', focusChoice: null, requestsStatus: 'working', request: null });
    await page!.evaluate(`window.store.getState().goToPage('work')`);
    await page!.evaluate(`document.querySelector('[data-home-area="fa-sync"]').click()`);
    expect(await view()).toEqual({ section: 'work', focusChoice: 'fa-sync', requestsStatus: null, request: null });
    await page!.evaluate(`window.store.getState().goToPage('work')`);
    // Build story is a link to its page (design pass Phase 7), no longer a sheet over Home.
    const story = `[...document.querySelectorAll('nav[aria-label="More of your work"] a')].find((link) => link.textContent === 'Build story')`;
    expect(await page!.evaluate(`new URL(${story}.href).searchParams.get('view')`)).toBe('build-story');
    await page!.evaluate(`${story}.click()`);
    expect(await view()).toEqual({ section: 'build-story', focusChoice: null, requestsStatus: null, request: null });
    expect(await page!.evaluate(`document.querySelectorAll('[role="dialog"]').length`)).toBe(0);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 2s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('home on a touch phone: each list beside the lead card is one link with its count, a focus area card a small picture, its name and count; every control is 44px or more and nothing scrolls sideways', async () => {
  await openFixture('source=sample', PHONE);
  try {
    const home = await page!.evaluate('window.homeFacts()');
    expect(home.lead.opens).toBe('r5');
    expect(home.beside).toEqual([
      // Each list keeps its name for screen readers; its heading is not drawn.
      { kind: 'waiting', heading: null, name: 'Also waiting on you', rows: [], states: 0, links: [{ words: '1 more waiting on you', href: '?source=sample&view=requests&status=needs-you' }] },
      { kind: 'working', heading: null, name: 'Also working', rows: [], states: 0, links: [{ words: '2 working requests', href: '?source=sample&view=requests&status=working' }] },
    ]);
    // The goal waits on the area's page: the card is its picture, its name and its count.
    expect(home.areas[0]).toMatchObject({ id: 'fa-viewer', words: `Viewer ${VIEWER_OPEN} requests`, picture: true });
    const layout = await page!.evaluate(`({
      width: document.documentElement.scrollWidth,
      small: [...document.querySelectorAll('main a[href], main button')].filter((element) => { const box = element.getBoundingClientRect(); return box.width > 0 && (box.height < 44 || box.width < 44); }).map((element) => element.textContent.trim()),
    })`);
    expect(layout).toEqual({ width: 390, small: [] });
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 2s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('the Build story page reads its UTC times in the reader’s own zone, in the page’s twelve-hour notation; a range of days stays as written', async () => {
  // The page's entries: a UTC time in the reader's zone, and the range of days as written. (An area's recap read them
  // too until design pass Phase 8 took the recap off the area's page.)
  await openFixture('source=sample&view=story', { width: 1440, height: 900 });
  try {
    await page!.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
    await page!.evaluate('window.useDatedStory()');
    await waitFor(`document.querySelector('[data-story-by-date]')`, 'the story\'s entries');
    // Opened, every entry shows its words.
    await page!.evaluate(`document.querySelectorAll('[data-story-by-date] [data-slot="collapsible-fold-trigger"][aria-expanded="false"]').forEach((trigger) => trigger.click())`);
    await page!.settle();
    const story: string = await page!.evaluate(`document.querySelector('main').innerText`);
    expect(story).toContain('Nov 16, 5:20 am');
    expect(story).toContain('Nov 13-14');
    expect(story).not.toContain('13:20');
    // The panel names the newest three dated entries, newest first.
    expect(await page!.evaluate(`[...document.querySelectorAll('[data-story-latest] li')].map((entry) => entry.innerText.split('\\n')[1])`)).toEqual(['fourth entry', 'third entry', 'second entry']);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('a suggested area that has a request needing you has one solid orange button: its Keep', async () => {
  await openFixture('source=sample&view=suggested', { width: 1440, height: 900 });
  try {
    await waitFor(`[...document.querySelectorAll('button')].some((button) => button.textContent.includes('Keep'))`, 'the suggested area\'s head');
    await waitFor(`document.querySelector('[data-request-opener="r3"]')`, 'the request that needs you, in the area\'s list');
    const orange: string[] = await page!.evaluate('window.orangeOnFirstScreen()');
    expect(orange).toHaveLength(1);
    expect(orange[0]).toContain('Keep');
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 2s here (2026-11-16); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('Reply on a request whose conversation cannot be continued lands on the drawer’s line saying so (G2)', async () => {
  await openFixture('view=reply', { width: 1200, height: 900 });
  try {
    // The line itself, not the drawer around it (whose text holds the line too).
    await waitFor(`document.activeElement && document.activeElement.textContent.trim() === 'This conversation can’t be continued from here.'`, 'focus on the line saying the conversation cannot be continued', 5_000, `document.activeElement && document.activeElement.tagName + ': ' + document.activeElement.textContent.slice(0, 60)`);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // With no conversation recorded, Reply lands on the "Where this came from" row it opened.
  await openFixture('view=reply&conversations=none', { width: 1200, height: 900 });
  try {
    await waitFor(`document.activeElement && document.activeElement.textContent.startsWith('Where this came from')`, 'focus on the opened section');
    expect(await page!.evaluate(`document.activeElement.getAttribute('aria-expanded')`)).toBe('true');
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
  // About 2s here (2026-11-16); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('the Build story page: four learned rules with the rest counted, a way to My Rules, and every entry under the shared fold row with the newest open', async () => {
  for (const theme of ['light', 'dark'] as const) {
    await openFixture('source=sample&view=story', { width: 1440, height: 900 });
    try {
      if (theme === 'dark') await page!.evaluate(`document.documentElement.classList.add('dark')`);
      await page!.evaluate('window.useLongStory(24)');
      await waitFor(`document.querySelectorAll('[data-story-by-date] li').length === 24`, 'every entry');
      const story = await page!.evaluate(`(() => {
        const learned = document.querySelector('[data-story-learned]');
        const triggers = [...document.querySelectorAll('[data-story-by-date] [data-slot="collapsible-fold-trigger"]')];
        return {
          learnedNamed: learned.querySelectorAll('li').length,
          learnedMore: (learned.textContent.match(/(\\d+) more in My Rules/) ?? [null, null])[1],
          review: [...learned.querySelectorAll('button')].some((button) => button.textContent === 'Review in My Rules'),
          // The fold row's 44px (G5), and only the newest dated entry open.
          shortest: Math.min(...triggers.map((trigger) => trigger.getBoundingClientRect().height)),
          open: triggers.filter((trigger) => trigger.getAttribute('aria-expanded') === 'true').map((trigger) => trigger.textContent),
          recap: document.querySelector('[data-story-recap]')?.innerText ?? null,
        };
      })()`);
      expect(story.learnedNamed).toBe(STORY_LEARNED_NAMED);
      expect(Number(story.learnedMore)).toBeGreaterThan(0);
      expect(story.review).toBe(true);
      expect(story.shortest).toBeGreaterThanOrEqual(44);
      expect(story.open).toEqual(['Nov 24entry 24']);
      // The opening paragraph is whole on the page: a page has the room the sheet's three lines did not.
      expect(story.recap).toContain('Opening paragraph, long enough to wrap past three lines');
      // Review in My Rules opens My Rules.
      await page!.evaluate(`[...document.querySelectorAll('[data-story-learned] button')].find((button) => button.textContent === 'Review in My Rules').click()`);
      expect(await page!.evaluate('window.store.getState().view.section')).toBe('rules');
      expect(fixtureErrors).toEqual([]);
    } finally { await closeFixture(); }
  }
  // About 4s here, both themes (2026-11-28); 60s for a slow CI runner.
}, 60_000);
