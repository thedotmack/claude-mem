import { afterAll, beforeAll, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { LOCALES } from '../../../src/ui/i18n/locale';
import {
  REPOSITORY_ROOT, UNTHROTTLED_TIMER_FLAGS, chromeExecutablePath, compileBrowserFixture, connectToPage,
  failOnCiWithoutChrome, htmlResponse, launchChrome, myWorkFontResponse, scriptResponse, scrollbarStyleFor, withTimeout,
  type DevToolsPage, type OwnedChrome,
} from '../../helpers/chrome-devtools';
import { CONTINUATION_STATE_WORDS, REPLY_CARD_STATES } from '../../../src/ui/my-work/src/live/conversation-continuation';
import { requestPart } from '../../helpers/request-parts';
import { REQUEST_RECORD_LIMIT } from '../../../src/services/work-view/request-limits.mjs';
import { STATEFUL_BUTTON_STATE } from '../../../src/ui/my-work/src/components/aceternity/stateful-button-state';
import { saveButtonLooks, type SaveButtonLook } from './save-button-looks';

failOnCiWithoutChrome('CI requires Chrome for the My Work request page regressions.');

/**
 * A request's own page and its three doors (design pass Phase 9: Codex D07 to D09, Claude D12), on the real page with
 * the app's compiled stylesheet and a fake source that answers every conversation read, save and grouping decision by
 * hand. No worker is reached: Send, Stop, Open, Move, checks and joins go to the fake source, which counts them.
 * - each state's lead box (your move, done and not checked, the agent's move with and without a recorded step, shipped)
 *   and the doors in their order, Deliverables only when the request made any;
 * - each door's page (Deliverables, Records, Conversation) and one session's page; the reply box exists on a session's
 *   page only, so with several sessions nothing can be sent before one is chosen; with one session its door opens it;
 *   Back goes to the door, then to the request;
 * - the parts kept from the drawer: the reply box's states and failures (M1, M2, R1, R2, V2), Join and the check (Q2,
 *   Q3, Q5, V1, V7, V8, V12), Move to a focus area and its refusal (G15, R1), the shared check's one line (R1).
 * State values and the doors come from their one definitions (state-machines.md), never typed again here.
 */
const [READING, IDLE, SENDING, TURN_RUNNING, CANNOT_CONTINUE, READ_FAILURE] = REPLY_CARD_STATES;
const CONVERSATION = requestPart('conversation');
const RECORDS = requestPart('records');
const DELIVERABLES = requestPart('deliverables');

const app = resolve(REPOSITORY_ROOT, 'src/ui/my-work');
let styles = '';
let bundle = '';
let server: ReturnType<typeof Bun.serve> | undefined;
let chrome: OwnedChrome | undefined;
let page: DevToolsPage | undefined;
const fixtureErrors: string[] = [];
let markReady: () => void = () => {};

/** The suggested request's title: long, with one long word, as real titles carry file and branch names (V1). */
const SUGGESTED_TITLE = 'Spec and wireframe the new work viewer, then trace every element back to it in the requirement ledger: pro-max-ui-v16-drawer-request-detail-suggestion';

beforeAll(async () => {
  if (!chromeExecutablePath) return;
  // The application's real stylesheet and candidates; hand-written fixture CSS could hide a regression.
  const appRequire = createRequire(resolve(app, 'package.json'));
  const { compile } = appRequire('@tailwindcss/node');
  const { Scanner } = appRequire('@tailwindcss/oxide');
  const css = await compile(readFileSync(resolve(app, 'src/index.css'), 'utf8'), { base: app, onDependency() {} });
  const scanner = new Scanner({ sources: [{ base: resolve(app, 'src'), pattern: '**/*.{ts,tsx}', negated: false }] });
  styles = css.build(scanner.scan());
  bundle = compileBrowserFixture(`
    import React from './src/ui/my-work/node_modules/react';
    import { createRoot } from './src/ui/my-work/node_modules/react-dom/client';
    import { MotionConfig } from './src/ui/my-work/node_modules/motion/react';
    import { TooltipProvider } from './src/ui/my-work/src/components/ui/tooltip';
    import { Button } from './src/ui/my-work/src/components/ui/button';
    import { RequestPage } from './src/ui/my-work/src/pages/request';
    import { SAMPLE_REQUESTS } from './src/ui/my-work/src/data';
    import { sampleSource } from './src/ui/my-work/src/live/sample-source';
    import { useStore } from './src/ui/my-work/src/store';
    import { setLocale, t } from './src/ui/my-work/src/lib/i18n';
    window.React = React;
    const report = (message) => fetch('/fixture-error', { method: 'POST', body: String(message) });
    window.addEventListener('error', (event) => report(event.error?.stack ?? event.message));
    window.addEventListener('unhandledrejection', (event) => report(event.reason?.stack ?? event.reason));
    const params = new URLSearchParams(location.search);
    // The page's language (lang=, else English), and its words for what a test looks for (R2, R4: other languages).
    if (params.get('lang')) setLocale(params.get('lang'));
    window.setLocale = setLocale;
    window.t = t;
    window.store = useStore;
    const conversationCount = Number(params.get('conversations') ?? '2');
    const state = params.get('state') ?? 'your-move';
    // How the page opens: in one frame, or with its detail read in flight first.
    const stages = params.get('stages') ?? 'one';
    // Session ids that are UUIDs, so each conversation can be continued (isContinuableConversation), and that differ in
    // their first eight characters, as Claude Code's random ids do.
    const sessionId = (index) => index.toString(16).padStart(8, '0') + '-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    window.sessionId = sessionId;
    window.sessionKey = (index) => JSON.stringify(['claude', sessionId(index)]);
    // A conversation's title as the worker sends it: none recorded (null, as the mapper writes it since fix round R2),
    // the English "Conversation <first eight>" that workers before 16.0.0 wrote instead (titles=legacy, G19), or a
    // saved title on the first one (titles=first).
    const titles = params.get('titles') ?? 'missing';
    const conversations = Array.from({ length: conversationCount }, (_, index) => ({
      tool: 'Claude Code', at: 'Time not recorded', platform: 'claude', conversationSessionId: sessionId(index),
      title: titles === 'legacy' ? 'Conversation ' + sessionId(index).slice(0, 8) : titles === 'first' && index === 0 ? 'Sweep CS-2026-11-17' : null }));
    const BASE_OF_STATE = { 'your-move': 'r5', 'needs-check': 'r3', working: 'r1', shipped: 'r4', idle: 'r9' };
    const sample = SAMPLE_REQUESTS.find((entry) => entry.id === BASE_OF_STATE[state]);
    // r1's sample images stay out unless asked for (images=1): most of this file is about the page's own parts.
    const images = params.get('images') === '1';
    const base = images ? sample : { ...sample, media: undefined, granular: sample.granular.map(({ media, ...record }) => record) };
    // latest=<n>: the request's newest record was written in its n-th session (Codex D09's latest work update).
    const latest = params.get('latest');
    const granular = latest === null ? base.granular : [{ kind: 'work', text: 'LATEST_UPDATE: sweep saved', at: '2:43 pm' }, ...base.granular];
    const latestRecordConversation = latest === null ? undefined : { platform: 'claude', conversationSessionId: sessionId(Number(latest)) };
    // records=<n>: the request lists n records, as many as the worker keeps (atLimit=1) or not.
    const recordCount = params.get('records');
    const listed = recordCount === null ? granular : Array.from({ length: Number(recordCount) }, (_, index) => ({ kind: 'work', text: 'Update ' + index, at: '2:43 pm' }));
    const recordsAtLimit = params.get('atLimit') === '1' ? { recordsAtLimit: true } : {};
    // history=1: the request also pushed a branch and made a commit, which are Records', never Deliverables'.
    const history = params.get('history') === '1' ? [{ kind: 'Branch', label: 'feature/cards' }, { kind: 'Commit', label: 'abc1234 fix the card' }] : [];
    // reviewable=1: a PR and a branch with real addresses, which Review Stack's form could take as an original.
    const reviewable = params.get('reviewable') === '1' ? [{ kind: 'Branch', label: 'feature/cards', href: 'https://github.com/o/r/tree/feature/cards' },
      { kind: 'PR', label: 'Phase 9 fixes', href: 'https://github.com/o/r/pull/7' }, { kind: 'Commit', label: 'abc1234 fix the card', href: 'https://github.com/o/r/commit/abc1234' }] : [];
    const workProduct = [...base.workProduct, ...history, ...reviewable];
    // A shared review whose viewers disagree (Q3, Q5): Mark checked and Keep unchecked both show. With the worker's own
    // words beside it (shared-reviews.mjs readSharedReview), a review it cannot offer yet and one whose viewers disagree (R1).
    const REVIEWS = {
      'shared-conflict': { mode: 'shared', hash: 'review-read', available: true, conflict: true },
      unavailable: { mode: 'shared', hash: 'review-read', available: false,
        message: 'UNAVAILABLE_MESSAGE: Some recorded evidence has not arrived on this viewer. Sync it before sharing a review.' },
      'conflict-message': { mode: 'shared', hash: 'review-read', available: true, conflict: true,
        message: 'CONFLICT_MESSAGE: Two devices saved different review decisions. Read the latest evidence and choose again.' },
    };
    const review = REVIEWS[params.get('review')] ?? base.review;
    const SUGGESTED_GROUP = 'group-suggested';
    const suggestion = params.get('suggestion') === '1' ? { conversationKey: 'conversation-read', requestId: SUGGESTED_GROUP,
      requestTitle: ${JSON.stringify(SUGGESTED_TITLE)}, evidence: 'Same feature, same files, asked a day apart', confidence: 0.74, expectedSuggestionHash: 'suggestion-read' } : undefined;
    const request = { ...base, id: 'page-request', conversations, granular: listed, ...(latestRecordConversation ? { latestRecordConversation } : {}), ...recordsAtLimit, workProduct, evidence: [{ title: 'Observation: where it started', href: '#' }],
      prompts: [{ at: '10-04 21:19', quote: 'OWNER_WORDS: run tonight’s community sweep, every PR and issue, then the release' }],
      contentFingerprint: 'a'.repeat(64), review, ...(suggestion ? { suggestion } : {}) };
    // The suggested request is in today's work, so its title is a link that opens its page (SuggestionAction).
    const suggestedRequest = { ...SAMPLE_REQUESTS.find((entry) => entry.id === 'r1'), id: JSON.stringify(['overall-request', SUGGESTED_GROUP]), title: ${JSON.stringify(SUGGESTED_TITLE)}, media: undefined };
    const shown = stages === 'detail' ? { ...request, detailLoaded: false, detailRevision: 'a'.repeat(64) } : request;
    /** The request as the fake worker has it now; a check or a join changes it, as the worker's answer would. */
    let current = shown;
    const modelWith = async () => ({ ...(await sampleSource.loadWorkModel()), sourceKind: 'local', requests: suggestion && current.suggestion ? [current, suggestedRequest] : [current] });
    // A long recorded folder, so the folder line has to cut it.
    window.folderOf = (id) => '/Users/owner/.paradev/worktrees/CM-OSS/a-long-worktree-folder-name-' + id.slice(0, 8);
    window.answers = {};
    window.reads = [];
    window.sends = [];
    window.stops = [];
    window.opens = [];
    window.focusSaves = [];
    window.checks = [];
    window.suggestionAnswers = [];
    window.pendingSend = null;
    window.pendingCheck = null;
    window.pendingSuggestion = null;
    window.stopAnswer = 'ok';
    // How "Open in Claude" goes: it opens and the CLI prints nothing ('ok'), it opens and prints a line ('printed'), or
    // the CLI fails ('fail').
    window.openAnswer = 'ok';
    // How a focus change goes: saved ('ok'), or refused with the words local-source puts the worker's answer in ('fail').
    window.focusAnswer = 'ok';
    // The browser's clipboard, as the test sets it: it takes the command ('ok'), or refuses with the browser's own words.
    window.clipboardAnswer = 'ok';
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => {
      if (window.clipboardAnswer === 'fail') throw new Error('CLIPBOARD_REFUSED: Write permission denied.');
      window.copied.push(text);
    } } });
    const listeners = new Set();
    const answerFor = (id) => window.answers[id] ?? {
      target: { canContinue: true, recordedFolder: window.folderOf(id), runsInFolder: window.folderOf(id), recordedFolderIsGone: false, opensInAppNamed: 'Claude' }, exchanges: [] };
    const source = Object.create(sampleSource, {
      sourceKind: { value: 'local' },
      loadWorkModel: { value: modelWith },
      loadRequestDetail: { value: () => new Promise((resolve) => { window.releaseDetail = () => resolve(request); }) },
      saveFocusChange: { value: async (change) => {
        window.focusSaves.push(change);
        if (window.focusAnswer === 'fail') throw new Error('FOCUS_REFUSED: The focus change was not saved: the worker answered 409 Conflict.');
        return modelWith();
      } },
      setRequestChecked: { value: (requestId, fingerprint, checked) => { window.checks.push({ requestId, checked }); return new Promise((resolve, reject) => { window.pendingCheck = { resolve, reject, checked }; }); } },
      answerRequestSuggestion: { value: (answered, action) => { window.suggestionAnswers.push(action); return new Promise((resolve, reject) => { window.pendingSuggestion = { resolve, reject }; }); } },
      loadConversationContinuation: { value: (platform, id) => {
        window.reads.push(id);
        const answer = answerFor(id);
        if (answer === 'fail') return Promise.reject(new Error('READ_FAILED: the worker could not be reached'));
        return Promise.resolve(JSON.parse(JSON.stringify(answer)));
      } },
      continueConversation: { value: (platform, id, message) => { window.sends.push({ id, message }); return new Promise((resolve, reject) => { window.pendingSend = { resolve, reject }; }); } },
      stopConversationContinuation: { value: (platform, id) => {
        window.stops.push(id);
        return window.stopAnswer === 'fail' ? Promise.reject(new Error('STOP_FAILED: Nothing sent from here is running in this conversation.')) : Promise.resolve({});
      } },
      subscribeToConversationContinuations: { value: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } },
      openConversationInApp: { value: (platform, id) => {
        window.opens.push(id);
        if (window.openAnswer === 'fail') return Promise.reject(new Error('OPEN_FAILED: Claude Code exited with code 1.'));
        return Promise.resolve({ printedText: window.openAnswer === 'printed' ? 'CLI_PRINTED: Opening session ' + id + ' in Claude Desktop' : null });
      } },
    });
    /**
     * How the fake worker answers the check in flight: saved (the request is checked and back to you to ship), saved
     * while the shared review still conflicts, saved with the request as this view has it until its next refresh (so the
     * pressed button stays and says "Saved"), refused (409, the version as it is), or no answer at all.
     */
    window.settleCheck = async (kind) => {
      const { resolve, reject, checked } = window.pendingCheck;
      window.pendingCheck = null;
      if (kind === 'throws') return reject(new Error('CHECK_THREW: the connection closed before the worker answered'));
      if (kind === 'saved-unchanged') return resolve({ outcome: 'saved', model: await modelWith() });
      if (kind === 'refused') return resolve({ outcome: 'refused', serverMessage: 'REFUSED_BY_WORKER: This request has not been reported complete.', model: await modelWith() });
      if (kind === 'unavailable') return resolve({ outcome: 'unavailable', serverMessage: 'UNAVAILABLE_BY_WORKER: Local review storage is unavailable.' });
      if (kind === 'saved-with-conflict') {
        current = { ...current, review: { ...current.review, conflict: true, pending: true } };
        return resolve({ outcome: 'saved', model: await modelWith(), save: { scope: 'shared', state: 'queued' } });
      }
      current = checked ? { ...current, state: 'your-move', checkedAt: 'Nov 16, 3:10 pm', next: { who: 'human', kind: 'ship' } } : shown;
      resolve({ outcome: 'saved', model: await modelWith() });
    };
    /**
     * How the fake worker answers the grouping decision in flight: saved (the suggestion is answered), saved with the
     * suggestion still in this view until its next refresh (so the pressed button stays and says "Saved"), or no answer.
     */
    window.settleSuggestion = async (kind) => {
      const { resolve, reject } = window.pendingSuggestion;
      window.pendingSuggestion = null;
      if (kind === 'throws') return reject(new Error('SUGGESTION_THREW: the worker could not be reached'));
      if (kind === 'saved-unchanged') return resolve({ model: await modelWith(), save: { scope: 'local', state: 'saved' } });
      const { suggestion: answered, ...withoutSuggestion } = current;
      current = withoutSuggestion;
      resolve({ model: await modelWith(), save: { scope: 'local', state: 'saved' } });
    };
    // A notice about every conversation, as a reopened live stream gives: each open box reads again.
    window.notifyAll = () => listeners.forEach((listener) => listener('live-updates-reconnected'));
    window.exchangeOf = (id, fields) => ({ exchangeId: 1, platform: 'claude', conversationSessionId: id, state: 'running', ownerMessage: 'A message', startedAtEpochMs: 1000, ranInFolder: window.folderOf(id), ...fields });
    window.runningExchange = (id, message) => ({ target: answerFor(id).target, exchanges: [window.exchangeOf(id, { ownerMessage: message })] });
    useStore.getState().startWorkSource(source);
    function Fixture() {
      const open = useStore((store) => store.view.openRequest);
      // The page shows the request as the model has it, as App.tsx passes it, so a check or a join shows its result.
      const inModel = useStore((store) => store.work.load.state === 'loaded' && open ? store.work.load.model.requests.find((entry) => entry.id === open.id) ?? null : null);
      return (
        <main style={{ padding: 24, maxWidth: 1064, margin: '0 auto', display: 'grid', gap: 12 }}>
          <Button data-testid="opener" onClick={() => useStore.getState().openRequestPage(shown)}>Open the request</Button>
          {inModel && <RequestPage key={inModel.id} request={inModel} />}
        </main>
      );
    }
    createRoot(document.getElementById('root')).render(<MotionConfig reducedMotion="user"><TooltipProvider delayDuration={150}><Fixture /></TooltipProvider></MotionConfig>);
    (function waitForModel() {
      if (useStore.getState().work.load.state === 'loaded') document.fonts.ready.then(() => fetch('/fixture-ready'));
      else requestAnimationFrame(waitForModel);
    })();
    window.requestPage = () => document.querySelector('[data-request-page]');
    window.part = () => document.querySelector('[data-request-part]')?.dataset.requestPart ?? null;
    window.door = (part) => document.querySelector('[data-request-door="' + part + '"]');
    window.leadBox = () => document.querySelector('[data-lead-box]');
    window.replyBox = () => document.querySelector('[data-session-reply]');
    window.box = () => window.replyBox()?.querySelector('textarea') ?? null;
    window.send = () => window.replyBox()?.querySelector('button[aria-keyshortcuts]') ?? null;
    window.sessionRow = (index) => [...document.querySelectorAll('[data-session-row]')].find((row) => row.dataset.sessionRow === window.sessionKey(index)) ?? null;
    window.visible = (element) => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight; };
    // A save button lays every state's label in one place and shows one (aceternity/stateful-button.tsx): read that one.
    window.shownSaveLabel = (button) => button.querySelector('[data-stateful-label]:not(.invisible)')?.textContent ?? button.textContent;
    window.buttonNamed = (words, within) => [...((within ?? window.requestPage())?.querySelectorAll('button') ?? [])].find((button) => window.shownSaveLabel(button).trim().startsWith(words));
    window.foldRow = (words, within) => [...((within ?? window.requestPage())?.querySelectorAll('[data-slot="collapsible-fold-trigger"]') ?? [])].find((row) => row.textContent.startsWith(words));
    // Solid orange buttons: the Button's default variant, also when a save button borrows its classes (buttonVariants()).
    window.orangeButtons = () => [...(window.requestPage()?.querySelectorAll('button') ?? [])].filter((button) => button.className.includes('from-primary-bright') && window.visible(button)).map((button) => window.shownSaveLabel(button).trim());
    // A save button by the label it rests with, whatever it shows now (its rest label comes first in its text).
    window.saveButton = (words) => [...(window.requestPage()?.querySelectorAll('button[data-save-state]') ?? [])].find((button) => button.textContent.trim().startsWith(words)) ?? null;
    // An alert that holds these words, and the raw cause it folds under Details (G17): null until Details is opened.
    window.alertSaying = (words, within) => [...((within ?? window.requestPage())?.querySelectorAll('[role="alert"]') ?? [])].find((alert) => alert.textContent.includes(words)) ?? null;
    window.openDetails = (container) => { const details = window.foldRow('Details', container); if (details && details.getAttribute('aria-expanded') !== 'true') details.click(); return Boolean(details); };
    /**
     * What moves on the page (plan rule 8: at most two per view): every running animation's element, and the shimmer's
     * sweep, which motion runs in JavaScript (a gradient on the words), so it is counted from the page too. A transition
     * (a fold's chevron turning, a button's colour) ends in a moment, so it is not one of the moving things.
     */
    window.movingThings = () => {
      const scope = window.requestPage();
      const moving = new Set();
      for (const animation of document.getAnimations()) {
        const target = animation.effect?.target;
        if (animation instanceof CSSTransition) continue;
        if (animation.playState === 'running' && target instanceof Element && scope.contains(target)) moving.add(target);
      }
      for (const swept of scope.querySelectorAll('[data-slot="shimmer-text"]')) if (getComputedStyle(swept).backgroundImage !== 'none') moving.add(swept);
      return [...moving].map((element) => element.getAttribute('data-slot') ?? element.getAttribute('class')?.slice(0, 60));
    };
    // The regions a screen reader hears updates from that say these words.
    window.liveRegionsSaying = (words) => [...window.requestPage().querySelectorAll('[aria-live]')].filter((region) => region.textContent.includes(words)).length;
  `, ['--loader:.webp=empty', '--loader:.css=empty']);
  // The stylesheet's @font-face rules ask for ./files/<name>.woff2 (Geist and Geist Mono); widths depend on the font,
  // so the real files are served (myWorkFontResponse).
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/') return htmlResponse(`<meta name="viewport" content="width=device-width,initial-scale=1">${scrollbarStyleFor(request.url)}<link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/fixture.js"></script>`);
    if (path === '/fixture.js') return scriptResponse(bundle);
    if (path === '/app.css') return new Response(styles, { headers: { 'Content-Type': 'text/css' } });
    const font = myWorkFontResponse(path);
    if (font) return font;
    if (path === '/fixture-ready') { markReady(); return new Response('ready'); }
    if (path === '/fixture-error') { fixtureErrors.push(await request.text()); return new Response('noted'); }
    return new Response('not found', { status: 404 });
  } });
// Compiling the app's stylesheet and the fixture took 2-4s here, and over bun's 5s default for a hook once while other
// agents' tests ran on this Mac (2026-11-16, esbuild killed mid-compile); 60s covers a loaded machine or CI runner.
}, 60_000);

afterAll(() => { server?.stop(true); });

/** A touch phone (plan rule 6's coarse pointer): 390×844 with touch events, as app-shell.browser.test.ts emulates it. */
const PHONE = { width: 390, height: 844, touch: true };
const DESKTOP = { width: 1440, height: 900 };

async function openFixture(query: string, viewport: { width: number; height: number; touch?: boolean }) {
  const ready = new Promise<void>((resolveReady) => { markReady = resolveReady; });
  const url = `${server!.url.href}?${query}`;
  chrome = launchChrome(url, { profilePrefix: 'claude-mem-request-page-', remoteDebugging: true, extraFlags: UNTHROTTLED_TIMER_FLAGS });
  // The sample model loads in about 1s here, like the home-board fixture; 20s is for a cold Chrome on a shared CI runner.
  await withTimeout(ready, 20_000, `request page fixture (${query}) did not draw`);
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
 * Waits for `expression` to be true in the page. A press's result draws within a frame or two (17–33ms), so the default
 * 5s only covers a loaded CI runner. Each check is one DevTools round trip, every 50ms: about three frames.
 */
async function waitFor(expression: string, what: string, timeoutMs = 5_000, shown?: string) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page!.evaluate(`Boolean(${expression})`)) return;
    await Bun.sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}${shown ? `; the page showed ${JSON.stringify(await page!.evaluate(shown))}` : ''}`);
}

/** Opens the request's page as a keyboard user would: focus on the opener, then a press. */
async function openRequest() {
  await page!.evaluate(`(() => { const opener = document.querySelector('[data-testid="opener"]'); opener.focus(); opener.click(); })()`);
  await waitFor(`window.part() === 'request'`, 'the request page', 5_000, `document.querySelector('main').innerText.slice(0, 300)`);
}

/** Opens one of the request's doors with a press on it. */
async function openDoor(part: string) {
  await page!.evaluate(`window.door(${JSON.stringify(part)}).click()`);
  await waitFor(`window.part() === ${JSON.stringify(part === CONVERSATION ? CONVERSATION : part)} || window.part() === 'session'`, `the ${part} page`);
}

/**
 * Opens the request's `index`-th session as a person does: the Conversation door, then its row (in the fold of
 * sessions without a saved title when it is there), and waits for its reply box when the session can take one.
 */
async function openSession(index: number, { box = true } = {}) {
  await openDoor(CONVERSATION);
  await page!.evaluate(`(() => { const fold = document.querySelector('[data-untitled-sessions]'); if (fold && !window.sessionRow(${index}) && fold.getAttribute('aria-expanded') !== 'true') fold.click(); })()`);
  await waitFor(`window.sessionRow(${index})`, `the row of session ${index}`);
  await page!.evaluate(`window.sessionRow(${index}).click()`);
  await waitFor(`window.part() === 'session' && document.querySelector('[data-session]').dataset.session === window.sessionKey(${index})`, `the page of session ${index}`);
  if (box) await waitFor(`window.box()`, 'the reply box');
}

async function pressKey(key: string, code = key, keyCode = 0) {
  await page!.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode });
  await page!.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
}

/** Types into the reply box, as a person does: focus in the box, then the words. */
async function typeInTheBox(words: string) {
  await page!.evaluate('window.box().focus()');
  await page!.send('Input.insertText', { text: words });
}

/** What a screen reader hears for the element `expression` finds, from Chrome's own accessibility tree. */
async function accessibleNode(expression: string): Promise<{ name: string; value: string; description: string }> {
  const { result } = await page!.send('Runtime.evaluate', { expression });
  if (!result.objectId) throw new Error(`no element for ${expression}`);
  const { nodes } = await page!.send('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false });
  return { name: nodes[0]?.name?.value ?? '', value: String(nodes[0]?.value?.value ?? ''), description: nodes[0]?.description?.value ?? '' };
}
const accessibleName = async (expression: string) => (await accessibleNode(expression)).name;

/** The request page's lead box and doors, as they read: its kind, its label and sentence, each door's words in order. */
const HEAD_AND_DOORS = `({
  lead: window.leadBox()?.dataset.leadBox ?? null,
  leadWords: window.leadBox()?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
  doors: [...document.querySelectorAll('[data-request-door]')].map((door) => door.dataset.requestDoor + ': ' + door.innerText.replace(/\\s+/g, ' ').trim()),
  noDeliverables: Boolean(document.querySelector('[data-no-deliverables]')),
  // Reply boxes (components/conversation-continue.tsx marks each with its state); Review Stack's form is not one.
  replyBoxes: document.querySelectorAll('[data-reply-state]').length,
})`;

for (const [state, expected] of [
  ['your-move', { lead: 'your-move', leadWords: 'Your move Pick which forecast to keep Open conversation', doors: [`${CONVERSATION}: Conversation 2 sessions`, `${RECORDS}: Records 0 records`], noDeliverables: true }],
  ['working', { lead: 'agent', leadWords: 'Agent’s move Finish the My Rules screens', doors: [`${CONVERSATION}: Conversation 2 sessions`, `${RECORDS}: Records 7 records`, `${DELIVERABLES}: Deliverables 2 work products`], noDeliverables: false }],
  ['idle', { lead: 'agent', leadWords: 'Agent’s move A next step hasn’t been recorded.', doors: [`${CONVERSATION}: Conversation 2 sessions`, `${RECORDS}: Records 0 records`], noDeliverables: true }],
  ['shipped', { lead: 'shipped', leadWords: 'Shipped Oct 18 1 PR, 1 deck ready to open. Open 2 deliverables', doors: [`${DELIVERABLES}: Deliverables 2 work products`, `${CONVERSATION}: Conversation 2 sessions`, `${RECORDS}: Records 0 records`], noDeliverables: false }],
] as const) {
  (chromeExecutablePath ? it : it.skip)(`a ${state} request leads with whose move it is, then its doors in order (Codex D07, D08)`, async () => {
    await openFixture(`state=${state}`, DESKTOP);
    try {
      await openRequest();
      expect(await page!.evaluate(HEAD_AND_DOORS)).toEqual({ ...expected, replyBoxes: 0 });
      // The request's own facts beside it, with no running time (Codex D07).
      const facts: string[] = await page!.evaluate(`[...document.querySelectorAll('[data-request-facts] dt')].map((term) => term.textContent)`);
      expect(facts.slice(0, 1)).toEqual(['Progress']);
      expect(facts).toContain('Agent');
      expect(facts).toContain('Started');
      expect(facts.includes('Shipped')).toBe(state === 'shipped');
      expect(fixtureErrors).toEqual([]);
    } finally { await closeFixture(); }
  // About 3s here (2026-11-28); 60s for a slow CI runner.
  }, 60_000);
}

(chromeExecutablePath ? it : it.skip)('done, not checked: the check block leads, Mark checked the one orange button, and the page holds no reply box (G1, Codex D09)', async () => {
  await openFixture('state=needs-check', DESKTOP);
  try {
    await openRequest();
    await waitFor(`window.buttonNamed('Mark checked')`, 'Mark checked');
    expect(await page!.evaluate(`window.leadBox().dataset.leadBox`)).toBe('check');
    expect(await page!.evaluate(`window.orangeButtons()`)).toEqual(['Mark checked']);
    expect(await page!.evaluate(`document.querySelectorAll('[data-reply-state]').length`)).toBe(0);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('while its detail is read the page shows the request\'s head and its shape, then the request (D b18)', async () => {
  await openFixture('stages=detail', DESKTOP);
  try {
    await page!.evaluate(`document.querySelector('[data-testid="opener"]').click()`);
    await waitFor(`document.querySelector('[data-request-loading]')`, 'the loading shape');
    expect(await page!.evaluate(`document.querySelector('[data-request-loading] [role="status"]').textContent`)).toBe('Loading request detail…');
    expect(await page!.evaluate(`document.querySelector('main h1').textContent`)).toBe('Fix the admin model price page');
    await page!.evaluate(`window.releaseDetail()`);
    await waitFor(`window.part() === 'request'`, 'the loaded request');
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('Deliverables lists what a person opens, never a branch or a commit, and Records holds those under Repository with the records, sources and workstreams (Codex D08, Claude D12)', async () => {
  await openFixture('state=working&history=1&images=1', DESKTOP);
  try {
    await openRequest();
    await openDoor(DELIVERABLES);
    const deliverables = await page!.evaluate(`({
      h1: document.querySelector('main h1').textContent,
      lead: document.querySelector('[data-request-head] p').textContent,
      rows: [...document.querySelectorAll('[data-slot="deliverable-list"] li')].map((row) => row.innerText.replace(/\\s+/g, ' ').trim()),
      strip: Boolean(document.querySelector('.obs-media')),
      legend: document.querySelector('main').innerText.includes('A ring in the corner'),
      replyBoxes: document.querySelectorAll('[data-reply-state]').length,
    })`);
    expect(deliverables).toEqual({ h1: 'Deliverables', lead: '2 work products from this request.', rows: [expect.stringMatching(/^Page /), expect.stringMatching(/^Page /)], strip: true, legend: false, replyBoxes: 0 });
    // Back goes to the request.
    await page!.evaluate('history.back()');
    await waitFor(`window.part() === 'request'`, 'the request again');
    await openDoor(RECORDS);
    const folds: string[] = await page!.evaluate(`[...document.querySelectorAll('[data-request-part=${JSON.stringify(RECORDS)}] h2 [data-slot="collapsible-fold-trigger"]')].map((row) => row.innerText.replace(/\\s+/g, ' ').trim())`);
    expect(folds).toEqual(['Sources 1 source', 'Workstreams 4 of 5 done', 'Repository 1 branch, 1 commit']);
    expect(await page!.evaluate(`document.querySelectorAll('[data-record-kind]').length`)).toBe(5);
    expect(await page!.evaluate(`window.foldRow('2 earlier records') !== undefined`)).toBe(true);
    await page!.evaluate(`window.foldRow('Repository').click()`);
    await waitFor(`document.querySelector('[data-request-part=${JSON.stringify(RECORDS)}] [data-slot="deliverable-list"]')`, 'the repository list');
    expect(await page!.evaluate(`document.querySelector('[data-request-part=${JSON.stringify(RECORDS)}] [data-slot="deliverable-list"]').innerText`)).toContain('feature/cards');
    expect(await page!.evaluate(`document.querySelectorAll('[data-reply-state]').length`)).toBe(0);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('a request with as many records as the worker keeps says "Latest 40 records", never a total, and Records says older ones are not listed (anti-pattern finding 1)', async () => {
  for (const [count, atLimit, door, note] of [
    [REQUEST_RECORD_LIMIT, true, `Records Latest ${REQUEST_RECORD_LIMIT} records`, true],
    [REQUEST_RECORD_LIMIT - 1, false, `Records ${REQUEST_RECORD_LIMIT - 1} records`, false],
  ] as const) {
    await openFixture(`state=working&records=${count}&atLimit=${atLimit ? 1 : 0}`, DESKTOP);
    try {
      await openRequest();
      expect(await page!.evaluate(`window.door(${JSON.stringify(RECORDS)}).innerText.replace(/\\s+/g, ' ').trim()`)).toBe(door);
      await openDoor(RECORDS);
      expect(await page!.evaluate(`Boolean(document.querySelector('[data-records-at-limit]'))`)).toBe(note);
      expect(fixtureErrors).toEqual([]);
    } finally { await closeFixture(); }
  }
// About 6s here for both (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('"Add a deliverable to Review Stack" offers only the deliverables the page lists, by their names, and prints no raw address (anti-pattern finding 4)', async () => {
  await openFixture('state=working&reviewable=1', PHONE);
  try {
    await openRequest();
    await openDoor(DELIVERABLES);
    const form = `[...document.querySelectorAll('[data-request-part=${JSON.stringify(DELIVERABLES)}] details')].find((details) => details.querySelector('summary').textContent === 'Add a deliverable to Review Stack')`;
    await waitFor(form, 'the Review Stack form');
    await page!.evaluate(`${form}.querySelector('summary').click()`);
    await waitFor(`${form}.open`, 'the form open');
    const shown: { choices: string[]; listed: string; links: number; rawAddress: boolean } = await page!.evaluate(`({
      choices: [...${form}.querySelectorAll('option')].map((option) => option.textContent),
      listed: document.querySelector('[data-request-part=${JSON.stringify(DELIVERABLES)}] [data-slot="deliverable-list"]').innerText,
      links: ${form}.querySelectorAll('a').length,
      rawAddress: ${form}.innerText.includes('https://'),
    })`);
    // The PR by the name the list gives it, each choice a deliverable the page lists; never the branch or the commit,
    // though both have a real address.
    expect(shown.choices).toContain('#7 · Phase 9 fixes');
    for (const choice of shown.choices) expect(shown.listed).toContain(choice);
    expect(shown.choices.filter((choice) => /feature\/cards|abc1234/.test(choice))).toEqual([]);
    expect({ links: shown.links, rawAddress: shown.rawAddress }).toEqual({ links: 0, rawAddress: false });
    // 44px on a touch phone, by the one touch rule.
    expect(await page!.evaluate(`${form}.querySelector('summary').getBoundingClientRect().height`)).toBeGreaterThanOrEqual(44);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('with several sessions nothing can be sent before one is chosen: Conversation lists them, the latest work update\'s first, the rest folded; a find box narrows them (Codex D09)', async () => {
  await openFixture('conversations=12&latest=4&titles=first', DESKTOP);
  try {
    await openRequest();
    await openDoor(CONVERSATION);
    expect(await page!.evaluate(`({ lead: document.querySelector('[data-request-head] p').textContent, boxes: document.querySelectorAll('textarea, [data-reply-state]').length, sends: document.querySelectorAll('button[aria-keyshortcuts]').length })`))
      .toEqual({ lead: 'Choose one of the 12 linked sessions to open or reply.', boxes: 0, sends: 0 });
    // The session the newest record names leads, labelled; then the one with a saved title; the rest are folded.
    expect(await page!.evaluate(`document.querySelector('[data-latest-session]').dataset.latestSession`)).toBe(await page!.evaluate('window.sessionKey(4)'));
    expect(await page!.evaluate(`document.querySelector('[data-latest-session]').innerText.split('\\n')[0]`)).toBe('Session linked to the latest work update');
    expect(await page!.evaluate(`[...document.querySelectorAll('[data-session-row]')].map((row) => row.dataset.sessionRow)`)).toEqual([await page!.evaluate('window.sessionKey(0)')]);
    expect(await page!.evaluate(`document.querySelector('[data-untitled-sessions]').innerText.trim()`)).toBe('10 other sessions without a saved title');
    // Words in the find box list every match.
    await page!.evaluate(`document.querySelector('[data-request-part=${JSON.stringify(CONVERSATION)}] input[type="search"]').focus()`);
    await page!.send('Input.insertText', { text: '0000000a' });
    await waitFor(`document.querySelectorAll('[data-session-row]').length === 1 && window.sessionRow(10)`, 'the one session whose id matches');
    expect(await page!.evaluate(`document.querySelectorAll('textarea, [data-reply-state]').length`)).toBe(0);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('a chosen session\'s page shows the owner\'s words and the one reply box, named for where it goes; Send goes to that session; Back goes to the door, then the request (Codex D09)', async () => {
  await openFixture('conversations=2', DESKTOP);
  try {
    await openRequest();
    await openSession(1);
    const session = await page!.evaluate(`({
      h1: document.querySelector('main h1').textContent,
      crumbs: [...document.querySelectorAll('[data-request-crumb] a')].map((link) => link.textContent),
      words: document.querySelector('[data-session-words]').innerText.includes('OWNER_WORDS: run tonight’s community sweep, every PR and issue, then the release'),
      heading: document.querySelector('[data-session-reply] h2').textContent,
      boxes: document.querySelectorAll('textarea').length,
    })`);
    expect(session).toEqual({ h1: 'Claude Code conversation', crumbs: ['Fix the admin model price page', 'Conversation'], words: true, heading: 'Reply to session 00000001 in Claude Code', boxes: 1 });
    expect(await accessibleName('window.box()')).toBe('Your reply to Claude Code conversation 00000001');
    await typeInTheBox('SENT_TO_B: carry on');
    await waitFor(`window.send().getAttribute('aria-disabled') === null`, 'Send ready once there are words');
    await page!.evaluate(`window.send().click()`);
    await waitFor(`window.sends.length === 1`, 'one send');
    expect(await page!.evaluate(`window.sends[0]`)).toEqual({ id: await page!.evaluate('window.sessionId(1)'), message: 'SENT_TO_B: carry on' });
    await page!.evaluate(`window.pendingSend.resolve({})`);
    // Back: the Conversation door, then the request.
    await page!.evaluate('history.back()');
    await waitFor(`window.part() === ${JSON.stringify(CONVERSATION)}`, 'the Conversation door again');
    await page!.evaluate('history.back()');
    await waitFor(`window.part() === 'request'`, 'the request again');
    expect(await page!.evaluate(`new URL(location.href).searchParams.has('part')`)).toBe(false);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('with exactly one session the Conversation door opens that session, and "Open conversation" in the lead box does too', async () => {
  await openFixture('conversations=1', DESKTOP);
  try {
    await openRequest();
    await page!.evaluate(`window.door(${JSON.stringify(CONVERSATION)}).click()`);
    await waitFor(`window.part() === 'session' && window.box()`, 'the one session\'s page with its box');
    await page!.evaluate('history.back()');
    await waitFor(`window.part() === 'request'`, 'the request again');
    await page!.evaluate(`[...window.leadBox().querySelectorAll('a')].find((link) => link.textContent.includes('Open conversation')).click()`);
    await waitFor(`window.part() === 'session'`, 'the session from the lead box');
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

for (const viewport of [DESKTOP, PHONE]) {
  (chromeExecutablePath ? it : it.skip)(`a session's reply box is on its page's first screen at ${viewport.width}, with its folder line under it; Send is outlined until words are typed (G1)`, async () => {
    await openFixture('conversations=2', viewport);
    try {
      await openRequest();
      await openSession(0);
      const box = await page!.evaluate(`(() => { window.box().scrollIntoView({ block: 'nearest' }); const rect = window.box().getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom, height: rect.height, screen: innerHeight }; })()`);
      console.log(`[request-page] reply box at ${viewport.width}: ${JSON.stringify(box)}`);
      // The Textarea's own height (D b21 M 441: about three lines, min-h-20), not a one-line box.
      expect(box.height).toBeGreaterThanOrEqual(80);
      // A visible "Your reply" label stands over the box (F 270, M 440).
      expect(await page!.evaluate(`document.querySelector('label[for="' + window.box().id + '"]')?.textContent`)).toBe('Your reply');
      expect(await accessibleName('window.send()')).toBe('Send to Claude Code conversation 00000000');
      expect(await page!.evaluate(`window.send().dataset.variant`)).toBe('outline');
      expect(await page!.evaluate(`window.orangeButtons()`)).toEqual([]);
      await typeInTheBox('Please carry on');
      await waitFor(`window.send().dataset.variant === 'default'`, 'Send solid once there are words');
      expect(await page!.evaluate(`window.orangeButtons()`)).toEqual([expect.stringContaining('Send')]);
      const folder = await page!.evaluate(`(() => {
        const button = window.replyBox().querySelector('[data-slot="field-helper-text"] button[aria-label]');
        const line = button.querySelector('span');
        return { name: button.getAttribute('aria-label'), shown: button.textContent, fits: line.scrollWidth <= line.clientWidth + 1,
          below: button.getBoundingClientRect().top >= window.box().getBoundingClientRect().bottom, height: button.getBoundingClientRect().height };
      })()`);
      expect(folder.below).toBe(true);
      expect(folder.name).toBe(await page!.evaluate(`window.folderOf(window.sessionId(0))`));
      expect(folder.shown.endsWith('a-long-worktree-folder-name-00000000')).toBe(true);
      expect(folder.fits).toBe(true);
      // WCAG 2.5.8 at the desktop size; 44px on touch.
      expect(folder.height).toBeGreaterThanOrEqual(viewport.touch ? 44 : 24);
      expect(await page!.evaluate(`document.documentElement.scrollWidth <= innerWidth`)).toBe(true);
      expect(fixtureErrors).toEqual([]);
    } finally { await closeFixture(); }
  // About 3s here (2026-11-28); 60s for a slow CI runner.
  }, 60_000);
}

(chromeExecutablePath ? it : it.skip)('on a touch phone Move to a focus area is at least 44px, a searchable grouped list that saves one move; the doors are 44px rows (G15, rule 6)', async () => {
  await openFixture('conversations=2', PHONE);
  try {
    await openRequest();
    await waitFor(`window.buttonNamed('Move to a focus area')`, 'Move to a focus area');
    const sizes = await page!.evaluate(`({ move: window.buttonNamed('Move to a focus area').getBoundingClientRect().height,
      doors: [...document.querySelectorAll('[data-request-door]')].map((door) => door.getBoundingClientRect().height), wide: document.documentElement.scrollWidth <= innerWidth })`);
    console.log(`[request-page] sizes at 390: ${JSON.stringify(sizes)}`);
    expect(sizes.move).toBeGreaterThanOrEqual(44);
    for (const height of sizes.doors) expect(height).toBeGreaterThanOrEqual(44);
    expect(sizes.wide).toBe(true);
    await page!.evaluate(`window.buttonNamed('Move to a focus area').click()`);
    await waitFor(`document.querySelector('[data-slot="command-input"]')`, 'the search field');
    const list = await page!.evaluate(`({
      headings: [...document.querySelectorAll('[cmdk-group-heading]')].map((heading) => heading.textContent),
      count: document.querySelector('[data-slot="popover-content"] p')?.textContent,
      focused: document.activeElement?.getAttribute('data-slot'),
    })`);
    expect(list.headings).toEqual(['Your focus areas', 'Suggested']);
    expect(list.count).toMatch(/^\d+ areas · type to narrow$/);
    expect(list.focused).toBe('command-input');
    await page!.send('Input.insertText', { text: 'team' });
    await waitFor(`[...document.querySelectorAll('[data-slot="command-item"]')].map((item) => item.textContent).join('|') === 'Team workspaces'`, 'the list narrowed to one area', 5_000,
      `[...document.querySelectorAll('[data-slot="command-item"]')].map((item) => item.textContent)`);
    await page!.evaluate(`document.querySelector('[data-slot="command-item"]').click()`);
    await waitFor(`window.focusSaves.length === 1`, 'one move saved');
    expect(await page!.evaluate(`window.focusSaves[0]`)).toEqual({ action: 'move-request', requestId: 'page-request', focusAreaId: 'fa-team' });
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('a session\'s box: idle, sending (one press starts one turn), a running turn with Stop, cannot continue and a read failure on another session', async () => {
  await openFixture('conversations=2', DESKTOP);
  try {
    await openRequest();
    await openSession(0);
    const stateLine = `window.replyBox().querySelector('[data-reply-state] p[role="status"]')?.textContent ?? null`;
    // Idle: Send is dimmed and focusable, and the line under it says what it waits for (G16).
    expect(await page!.evaluate(`({ state: window.replyBox().querySelector('[data-reply-state]').dataset.replyState, disabled: window.send().getAttribute('aria-disabled'), line: ${stateLine} })`))
      .toEqual({ state: IDLE, disabled: 'true', line: CONTINUATION_STATE_WORDS[IDLE] });
    await typeInTheBox('Please carry on with the next step');
    await waitFor(`window.send().getAttribute('aria-disabled') === null`, 'Send ready once there are words');
    expect(await page!.evaluate(stateLine)).toBe(null);
    // Sending: one press starts one turn; a second press while it is on its way starts nothing.
    await page!.evaluate(`window.send().click()`);
    await waitFor(`window.sends.length === 1 && window.replyBox().querySelector('[data-reply-state=${JSON.stringify(SENDING)}]')`, 'sending');
    await page!.evaluate(`window.send().click()`);
    expect(await page!.evaluate(`({ sends: window.sends.length, readOnly: window.box().readOnly, line: ${stateLine} })`))
      .toEqual({ sends: 1, readOnly: true, line: CONTINUATION_STATE_WORDS[SENDING] });
    expect(await page!.evaluate(`window.sends[0]`)).toEqual({ id: await page!.evaluate(`window.sessionId(0)`), message: 'Please carry on with the next step' });
    // The worker started the turn: the box stays, dimmed, and Stop sits on the running line.
    await page!.evaluate(`(() => { window.answers[window.sessionId(0)] = window.runningExchange(window.sessionId(0), 'Please carry on with the next step'); window.pendingSend.resolve({}); })()`);
    await waitFor(`window.replyBox().querySelector('[data-reply-state=${JSON.stringify(TURN_RUNNING)}]')`, 'the running turn');
    const stop = `window.replyBox().querySelector('button[aria-label^="Stop"]')`;
    expect(await page!.evaluate(`({ readOnly: window.box().readOnly, value: window.box().value, line: ${stateLine}, stop: Boolean(${stop}), sendDisabled: window.send().getAttribute('aria-disabled') })`))
      .toEqual({ readOnly: true, value: '', line: CONTINUATION_STATE_WORDS[TURN_RUNNING], stop: true, sendDisabled: 'true' });
    expect(await accessibleName(stop)).toBe('Stop the turn in Claude Code conversation 00000000');
    await page!.evaluate(`${stop}.click()`);
    await waitFor(`window.stops.length === 1 && ${stop}.disabled`, 'one Stop sent, and Stop waiting for the turn to end');
    // Another session that cannot be continued: plain words, the worker's reason folded under Details, and no box.
    await page!.evaluate(`window.answers[window.sessionId(1)] = { target: { canContinue: false, refusalText: 'NO_FOLDER: no folder was recorded for this conversation.', recordedFolder: null }, exchanges: [] }`);
    await page!.evaluate('history.back()');
    await waitFor(`window.part() === ${JSON.stringify(CONVERSATION)}`, 'the Conversation door');
    await page!.evaluate('history.back()');
    await waitFor(`window.part() === 'request'`, 'the request');
    await openSession(1, { box: false });
    await waitFor(`window.replyBox().querySelector('[data-reply-state=${JSON.stringify(CANNOT_CONTINUE)}]')`, 'the session saying it cannot be continued');
    expect(await page!.evaluate(`({ box: window.box(), words: window.replyBox().textContent.includes('This conversation can’t be continued from here.'), raw: window.replyBox().textContent.includes('NO_FOLDER') })`))
      .toEqual({ box: null, words: true, raw: false });
    expect(await page!.evaluate(`window.openDetails(window.replyBox())`)).toBe(true);
    await waitFor(`window.replyBox().textContent.includes('NO_FOLDER: no folder was recorded for this conversation.')`, 'the worker’s reason under Details');
    // A read that fails: the plain reason and Try again, the raw cause folded under Details (G17, M1); once a read
    // answers, the box shows.
    await page!.evaluate(`(() => { window.answers[window.sessionId(1)] = 'fail'; window.notifyAll(); })()`);
    const failure = `window.alertSaying('Could not read this conversation.', window.replyBox())`;
    await waitFor(failure, 'the read failure');
    expect(await page!.evaluate(`${failure}.textContent.includes('READ_FAILED')`)).toBe(false);
    expect(await page!.evaluate(`window.openDetails(${failure})`)).toBe(true);
    await waitFor(`${failure}.textContent.includes('READ_FAILED: the worker could not be reached')`, 'the raw cause under Details');
    await page!.evaluate(`(() => { delete window.answers[window.sessionId(1)]; [...window.replyBox().querySelectorAll('button')].find((button) => button.textContent.includes('Try again')).click(); })()`);
    await waitFor(`window.box()`, 'the box once a read answers');
    // A recorded folder that is gone: one line under the box with its own icon, saying where the turn will run instead.
    await page!.evaluate(`(() => { window.answers[window.sessionId(1)] = { target: { canContinue: true, recordedFolder: window.folderOf(window.sessionId(1)),
      runsInFolder: '/Users/owner/work', recordedFolderIsGone: true, opensInAppNamed: null }, exchanges: [] }; window.notifyAll(); })()`);
    await waitFor(`window.replyBox().querySelector('[data-folder-gone]')`, 'the folder-gone line');
    expect(await page!.evaluate(`(() => { const line = window.replyBox().querySelector('[data-folder-gone]');
      return { words: line.textContent, icon: Boolean(line.querySelector('svg.lucide-folder-x')) }; })()`))
      .toEqual({ words: 'Its folder is gone, so this turn will run in /Users/owner/work.', icon: true });
    // Every state above came from the one definition, and none was left unseen.
    expect([READING, IDLE, SENDING, TURN_RUNNING, CANNOT_CONTINUE, READ_FAILURE].length).toBe(REPLY_CARD_STATES.length);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 4s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('the box says why Send, Stop or Open did not happen and why a turn did not finish in plain words, the raw cause under Details (M1, G17)', async () => {
  await openFixture('conversations=2', DESKTOP);
  try {
    await openRequest();
    await openSession(0);
    // Send: the worker refuses. The plain sentence shows; the worker's own sentence is folded; the words stay in the box.
    await typeInTheBox('One more thing');
    await page!.evaluate(`window.send().click()`);
    await waitFor(`window.pendingSend`, 'the Send on its way');
    await page!.evaluate(`window.pendingSend.reject(new Error('SEND_FAILED: This conversation is still answering your last message from here.'))`);
    const sendFailure = `window.alertSaying('Your reply was not sent.', window.replyBox())`;
    await waitFor(sendFailure, 'the Send failure in plain words');
    expect(await page!.evaluate(`${sendFailure}.textContent.includes('SEND_FAILED')`)).toBe(false);
    await page!.evaluate(`window.openDetails(${sendFailure})`);
    await waitFor(`${sendFailure}.textContent.includes('SEND_FAILED: This conversation is still answering your last message from here.')`, 'the worker’s sentence under Details');
    expect(await page!.evaluate(`window.box().value`)).toBe('One more thing');
    // Stop: the worker refuses it.
    await page!.evaluate(`(() => { window.answers[window.sessionId(0)] = window.runningExchange(window.sessionId(0), 'One more thing'); window.stopAnswer = 'fail'; window.notifyAll(); })()`);
    await waitFor(`window.replyBox().querySelector('button[aria-label^="Stop"]')`, 'the running turn’s Stop');
    await page!.evaluate(`window.replyBox().querySelector('button[aria-label^="Stop"]').click()`);
    const stopFailure = `window.alertSaying('Could not stop this turn.', window.replyBox())`;
    await waitFor(stopFailure, 'the Stop failure in plain words');
    expect(await page!.evaluate(`${stopFailure}.textContent.includes('STOP_FAILED')`)).toBe(false);
    // A turn that did not finish: its state words, and what the CLI printed folded under Details.
    await page!.evaluate(`(() => { window.answers[window.sessionId(0)] = { target: window.runningExchange(window.sessionId(0), '').target, exchanges: [
      window.exchangeOf(window.sessionId(0), { state: 'failed', ownerMessage: 'One more thing', endedAtEpochMs: 2000, failureText: 'CLI_OUTPUT: error: the session file is locked by another process' })] }; window.notifyAll(); })()`);
    await waitFor(`window.replyBox().textContent.includes('Did not finish')`, 'the turn that did not finish');
    expect(await page!.evaluate(`window.replyBox().textContent.includes('CLI_OUTPUT')`)).toBe(false);
    // Open in Claude: the CLI did not open it.
    await page!.evaluate(`(() => { window.openAnswer = 'fail'; [...window.replyBox().querySelectorAll('button')].find((button) => button.textContent.includes('Open in Claude')).click(); })()`);
    const openFailure = `window.alertSaying('Could not open this conversation in its app.', window.replyBox())`;
    await waitFor(openFailure, 'the Open failure in plain words');
    expect(await page!.evaluate(`${openFailure}.textContent.includes('OPEN_FAILED')`)).toBe(false);
    await page!.evaluate(`window.openDetails(${openFailure})`);
    await waitFor(`${openFailure}.textContent.includes('OPEN_FAILED: Claude Code exited with code 1.')`, 'what the CLI printed under Details');
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 4s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('a running turn on a session\'s page: at most two moving things, one live region (M2, plan rule 8)', async () => {
  await openFixture('conversations=2', DESKTOP);
  try {
    await page!.evaluate(`window.answers[window.sessionId(0)] = window.runningExchange(window.sessionId(0), 'RUNNING_MESSAGE: finish the forecast')`);
    await openRequest();
    await openSession(0);
    await waitFor(`window.replyBox().querySelector('[data-reply-state=${JSON.stringify(TURN_RUNNING)}]')`, 'the running turn');
    await page!.settle();
    const moving: string[] = await page!.evaluate(`window.movingThings()`);
    console.log(`[request-page] moving things with a running turn: ${JSON.stringify(moving)}`);
    expect(moving.length).toBeLessThanOrEqual(2);
    expect(await page!.evaluate(`window.liveRegionsSaying('RUNNING_MESSAGE')`)).toBe(1);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('Join keeps its question open while it saves and keeps focus; a failure stays in the question; a saved join puts focus on its result (Q2)', async () => {
  await openFixture('conversations=2&suggestion=1', DESKTOP);
  try {
    await openRequest();
    await waitFor(`window.buttonNamed('Join that request')`, 'the suggestion');
    await page!.evaluate(`window.buttonNamed('Join that request').click()`);
    const joinButton = `window.saveButton('Join')`;
    await waitFor(`${joinButton} && !${joinButton}.closest('[hidden]')`, 'the question with Join');
    await page!.evaluate(`(() => { const button = ${joinButton}; button.focus(); button.click(); })()`);
    await waitFor(`window.pendingSuggestion`, 'the join on its way');
    // While it saves: the question stays open, Join keeps focus and says it is saving.
    expect(await page!.evaluate(`({ open: !${joinButton}.closest('[hidden]'), focused: document.activeElement === ${joinButton}, busy: ${joinButton}.getAttribute('aria-busy'), label: window.shownSaveLabel(${joinButton}) })`))
      .toEqual({ open: true, focused: true, busy: 'true', label: 'Saving…' });
    // It fails: the question stays open with the failure in it, and Join keeps focus.
    await page!.evaluate(`window.settleSuggestion('throws')`);
    await waitFor(`${joinButton}.dataset.saveState === 'not-saved'`, 'Join not saved');
    const question = `${joinButton}.closest('[id]')`;
    expect(await page!.evaluate(`({ open: !${joinButton}.closest('[hidden]'), focused: document.activeElement === ${joinButton}, failure: ${question}.textContent.includes('Your grouping decision was not saved.') })`))
      .toEqual({ open: true, focused: true, failure: true });
    // Pressed again, it saves: the suggestion is answered and its result line takes focus.
    await page!.evaluate(`${joinButton}.click()`);
    await waitFor(`window.pendingSuggestion`, 'the second join on its way');
    await page!.evaluate(`window.settleSuggestion('saved')`);
    await waitFor(`!window.buttonNamed('Join that request')`, 'the suggestion answered');
    await waitFor(`document.activeElement?.textContent.includes('Joined the request.')`, 'focus on the result line', 5_000, `document.activeElement?.outerHTML.slice(0, 160)`);
    expect(await page!.evaluate(`window.requestPage().contains(document.activeElement)`)).toBe(true);
    expect(await page!.evaluate(`window.suggestionAnswers`)).toEqual(['join', 'join']);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('a save keeps focus on the button pressed, which waits busy while its sibling waits; saved with a caveat says Saved, never "Not saved" (Q3, Q5)', async () => {
  await openFixture('conversations=2&state=needs-check&review=shared-conflict', DESKTOP);
  try {
    await openRequest();
    await waitFor(`window.saveButton('Mark checked') && window.saveButton('Keep unchecked')`, 'the conflicting review’s two decisions');
    await page!.evaluate(`(() => { const button = window.saveButton('Mark checked'); button.focus(); button.click(); })()`);
    await waitFor(`window.pendingCheck`, 'the check on its way');
    const waiting = (label: string) => `(() => { const button = window.saveButton(${JSON.stringify(label)});
      return { focused: document.activeElement === button, disabled: button.disabled, busy: button.getAttribute('aria-busy'), waits: button.getAttribute('aria-disabled') }; })()`;
    expect(await page!.evaluate(waiting('Mark checked'))).toEqual({ focused: true, disabled: false, busy: 'true', waits: 'true' });
    expect(await page!.evaluate(waiting('Keep unchecked'))).toEqual({ focused: false, disabled: false, busy: null, waits: 'true' });
    await page!.evaluate(`window.settleCheck('saved-with-conflict')`);
    const markChecked = `window.saveButton('Mark checked')`;
    await waitFor(`${markChecked}.dataset.saveState === 'saved'`, 'Mark checked saved');
    expect(await page!.evaluate(`window.shownSaveLabel(${markChecked}).trim()`)).toBe('Saved');
    expect(await page!.evaluate(`window.requestPage().textContent.includes('Your review decision was saved here, but your viewers still have conflicting decisions.')`)).toBe(true);
    expect(await page!.evaluate(`[...window.requestPage().querySelectorAll('[role="alert"]')].some((alert) => alert.textContent.trim() === 'Not saved')`)).toBe(false);
    expect(await page!.evaluate(`document.activeElement === ${markChecked}`)).toBe(true);
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

for (const [answer, plainWords, cause] of [
  ['refused', 'Your review decision was not saved. The worker refused this version as it is.', 'REFUSED_BY_WORKER: This request has not been reported complete.'],
  ['unavailable', 'Your review decision was not saved. Local work is unavailable right now.', 'UNAVAILABLE_BY_WORKER: Local review storage is unavailable.'],
] as const) {
  (chromeExecutablePath ? it : it.skip)(`a check the worker answers ${answer} says "Not saved" and why in plain words, its reason under Details (V7, M1)`, async () => {
    await openFixture('conversations=2&state=needs-check', DESKTOP);
    try {
      await openRequest();
      await waitFor(`window.saveButton('Mark checked')`, 'Mark checked');
      await page!.evaluate(`(() => { const button = window.saveButton('Mark checked'); button.focus(); button.click(); })()`);
      await waitFor(`window.pendingCheck`, 'the check on its way');
      await page!.evaluate(`window.settleCheck(${JSON.stringify(answer)})`);
      const button = `window.saveButton('Mark checked')`;
      await waitFor(`${button}.dataset.saveState === 'not-saved'`, 'Mark checked not saved');
      expect(await page!.evaluate(`[...window.requestPage().querySelectorAll('[role="alert"]')].some((alert) => alert.textContent.trim() === 'Not saved')`)).toBe(true);
      const reason = `window.alertSaying(${JSON.stringify(plainWords)})`;
      expect(await page!.evaluate(`Boolean(${reason})`)).toBe(true);
      expect(await page!.evaluate(`${reason}.textContent.includes(${JSON.stringify(cause.slice(0, 12))})`)).toBe(false);
      await page!.evaluate(`window.openDetails(${reason})`);
      await waitFor(`${reason}.textContent.includes(${JSON.stringify(cause)})`, 'the worker’s reason under Details');
      expect(fixtureErrors).toEqual([]);
    } finally { await closeFixture(); }
  // About 3s here (2026-11-28); 60s for a slow CI runner.
  }, 60_000);
}

(chromeExecutablePath ? it : it.skip)('right after Mark checked the page says when and where it was checked, and focus lands on that line (V8)', async () => {
  await openFixture('conversations=2&state=needs-check', DESKTOP);
  try {
    await openRequest();
    await waitFor(`window.buttonNamed('Mark checked')`, 'Mark checked');
    await page!.evaluate(`(() => { const button = window.buttonNamed('Mark checked'); button.focus(); button.click(); })()`);
    await waitFor(`window.pendingCheck`, 'the check on its way');
    await page!.evaluate(`window.settleCheck('saved')`);
    await waitFor(`window.buttonNamed('Undo')`, 'the checked block with Undo');
    const receipt = await page!.evaluate(`[...window.buttonNamed('Undo').parentElement.querySelectorAll('p')].map((line) => line.textContent.trim())`);
    expect(receipt).toEqual(['Checked Nov 16, 3:10 pm.', 'Saved on this machine only. Shipping is still your call.']);
    await waitFor(`document.activeElement?.textContent.includes('Checked Nov 16, 3:10 pm.')`, 'focus on the checked line', 5_000, `document.activeElement?.outerHTML.slice(0, 160)`);
    // Checked, it is the owner's move again: the lead box says so.
    expect(await page!.evaluate(`window.leadBox().dataset.leadBox`)).toBe('your-move');
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

/** The save buttons pages/request.tsx draws, counted from its source: every one of them is on the page. */
const PAGE_SAVE_BUTTON_CALLERS = (readFileSync(resolve(app, 'src/pages/request.tsx'), 'utf8').match(/<SaveButton\b/g) ?? []).length;

(chromeExecutablePath ? it : it.skip)('every save button on the page draws an icon in its slot at rest, and keeps one width resting, saving and saved (V12)', async () => {
  const { rest: REST, saving: SAVING, saved: SAVED } = STATEFUL_BUTTON_STATE;
  /** Each save button, by the block it is in and its words: at rest, while its save is held, and saved when that look shows. */
  const seen: Record<string, { rest: SaveButtonLook; saving: SaveButtonLook; saved: SaveButtonLook | null }> = {};
  const read = async (button: string) => await page!.evaluate(saveButtonLooks(button)) as SaveButtonLook;
  /** Presses `button`, reads it while the fake worker holds its save, then has the worker answer saved and reads it again. */
  const pressAndRead = async (name: string, button: string, pending: 'pendingCheck' | 'pendingSuggestion', settle: 'settleCheck' | 'settleSuggestion') => {
    const rest = await read(button);
    await page!.evaluate(`${button}.click()`);
    await waitFor(`window.${pending}`, `${name} on its way`);
    const saving = await read(button);
    await page!.evaluate(`window.${settle}('saved-unchanged')`);
    await waitFor(`${button}.dataset.saveState !== ${JSON.stringify(SAVING)}`, `${name} answered`);
    seen[name] = { rest, saving, saved: await page!.evaluate(`!${button}.closest('[hidden]')`) ? await read(button) : null };
  };
  // Done, not checked: Mark checked. Checked: Undo, once a check is saved.
  await openFixture('conversations=2&state=needs-check', DESKTOP);
  try {
    await openRequest();
    await waitFor(`window.saveButton('Mark checked')`, 'Mark checked');
    await page!.evaluate('document.fonts.ready.then(() => true)');
    await pressAndRead('done, not checked: Mark checked', `window.saveButton('Mark checked')`, 'pendingCheck', 'settleCheck');
    await page!.evaluate(`window.saveButton('Mark checked').click()`);
    await waitFor(`window.pendingCheck`, 'the check that is saved as checked');
    await page!.evaluate(`window.settleCheck('saved')`);
    await waitFor(`window.saveButton('Undo')`, 'the checked block with Undo');
    await pressAndRead('checked: Undo', `window.saveButton('Undo')`, 'pendingCheck', 'settleCheck');
  } finally { await closeFixture(); }
  // A shared review whose viewers disagree: Mark checked and Keep unchecked.
  await openFixture('conversations=2&state=needs-check&review=shared-conflict', DESKTOP);
  try {
    await openRequest();
    await waitFor(`window.saveButton('Mark checked') && window.saveButton('Keep unchecked')`, 'the conflicting review’s two decisions');
    await page!.evaluate('document.fonts.ready.then(() => true)');
    await pressAndRead('viewers disagree: Mark checked', `window.saveButton('Mark checked')`, 'pendingCheck', 'settleCheck');
    await pressAndRead('viewers disagree: Keep unchecked', `window.saveButton('Keep unchecked')`, 'pendingCheck', 'settleCheck');
  } finally { await closeFixture(); }
  // The suggestion: Join, in the question "Join that request" opens, and Keep separate.
  await openFixture('conversations=2&suggestion=1', DESKTOP);
  try {
    await openRequest();
    await waitFor(`window.buttonNamed('Join that request')`, 'the suggestion');
    await page!.evaluate('document.fonts.ready.then(() => true)');
    await page!.evaluate(`window.buttonNamed('Join that request').click()`);
    await waitFor(`window.saveButton('Join') && !window.saveButton('Join').closest('[hidden]')`, 'the question with Join');
    await pressAndRead('suggestion: Join', `window.saveButton('Join')`, 'pendingSuggestion', 'settleSuggestion');
    await pressAndRead('suggestion: Keep separate', `window.saveButton('Keep separate')`, 'pendingSuggestion', 'settleSuggestion');
  } finally { await closeFixture(); }
  console.log(`[request-page] save buttons: ${JSON.stringify(seen)}`);

  // Every save button pages/request.tsx draws was seen.
  expect(Object.keys(seen).length).toBe(PAGE_SAVE_BUTTON_CALLERS);
  for (const [name, { rest, saving, saved }] of Object.entries(seen)) {
    // At rest the slot draws an icon that says what the button does, never an empty gap.
    expect({ name, state: rest.state, icon: rest.cells[REST].drawsIcon }).toEqual({ name, state: REST, icon: true });
    // Every look's words are laid out in the button at rest, so it is as wide as the widest of them in every look.
    for (const [state, cell] of Object.entries(rest.cells)) expect({ name, state, laidOut: cell.contentWidth > 0 }).toEqual({ name, state, laidOut: true });
    // One width resting, saving and saved.
    expect({ name, state: saving.state, sameWidth: Math.abs(saving.width - rest.width) <= 0.5 }).toEqual({ name, state: SAVING, sameWidth: true });
    if (saved) expect({ name, state: saved.state, sameWidth: Math.abs(saved.width - rest.width) <= 0.5 }).toEqual({ name, state: SAVED, sameWidth: true });
  }
  // A saved join closes its question, so Join's saved look never shows; every other button showed it.
  expect(Object.entries(seen).filter(([, looks]) => looks.saved === null).map(([name]) => name)).toEqual(['suggestion: Join']);
  expect(fixtureErrors).toEqual([]);
// Three pages, about 3s each here (2026-11-28); 120s for a slow CI runner.
}, 120_000);

for (const viewport of [DESKTOP, PHONE]) {
  (chromeExecutablePath ? it : it.skip)(`the suggestion's linked title wraps inside its section at ${viewport.width} (V1)`, async () => {
    await openFixture('conversations=2&suggestion=1', viewport);
    try {
      await openRequest();
      await waitFor(`window.buttonNamed('Join that request')`, 'the suggestion');
      const edges = await page!.evaluate(`(() => {
        const link = [...window.requestPage().querySelectorAll('button')].find((button) => button.textContent === ${JSON.stringify(SUGGESTED_TITLE)});
        const section = link.closest('section').getBoundingClientRect();
        const rect = link.getBoundingClientRect();
        return { left: rect.left, right: rect.right, sectionLeft: section.left, sectionRight: section.right };
      })()`);
      expect(edges.right).toBeLessThanOrEqual(edges.sectionRight + 0.5);
      expect(edges.left).toBeGreaterThanOrEqual(edges.sectionLeft - 0.5);
      expect(fixtureErrors).toEqual([]);
    } finally { await closeFixture(); }
  // About 3s here (2026-11-28); 60s for a slow CI runner.
  }, 60_000);
}

/**
 * A removed worktree, real-shaped: the folder the turn runs in is as long as the owner's own (43 characters in a
 * monospace face, so as wide), which left the sentence's full stop alone on its last line at 390.
 */
const GONE_WORKTREE = { recorded: '/Users/maintainer/.paradev/worktrees/CM-OSS/pollen-direction-ea27d252', runsIn: '/Users/maintainer/.paradev/worktrees/CM-OSS' };

/**
 * Where the folder-gone line's ends are drawn: the sentence's last character (its full stop) and the one before it (the
 * folder's last, or a word's), and the first character written right against the folder's end, if any ("." in English,
 * "에" in Korean), each with the middle of the line it is on.
 */
const FOLDER_LINE_ENDS = `(() => {
  const helper = window.replyBox().querySelector('[data-folder-gone]');
  const button = helper.querySelector('button[aria-label]');
  const characters = [];
  const walker = document.createTreeWalker(helper, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let index = 0; index < node.textContent.length; index++) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      const box = range.getBoundingClientRect();
      characters.push({ text: node.textContent[index], folder: button.contains(node), middle: (box.top + box.bottom) / 2, height: box.height });
    }
  }
  const drawn = characters.filter((character) => character.text.trim() !== '');
  const sameLine = (a, b) => Math.abs(a.middle - b.middle) < Math.min(a.height, b.height) / 2;
  const folderEnd = characters.findLastIndex((character) => character.folder);
  const joined = characters[folderEnd + 1];
  const joinedText = joined && joined.text.trim() !== '' ? joined.text : null;
  const shown = button.querySelector('span');
  return { text: helper.textContent, shown: button.textContent, name: button.getAttribute('aria-label'), fits: shown.scrollWidth <= shown.clientWidth + 1,
    stop: drawn.at(-1).text, stopWithTheOneBefore: sameLine(drawn.at(-1), drawn.at(-2)),
    joined: joinedText, joinedWithTheFolder: joinedText === null ? null : sameLine(joined, characters[folderEnd]) };
})()`;

for (const language of LOCALES) {
  (chromeExecutablePath ? it : it.skip)(`at 390 a session's "folder is gone" line keeps its folder whole on one cut line and its full stop with what is before it (V2, ${language})`, async () => {
    await openFixture(`conversations=2&lang=${language}`, PHONE);
    try {
      await page!.evaluate(`window.answers[window.sessionId(0)] = { target: { canContinue: true, recordedFolder: ${JSON.stringify(GONE_WORKTREE.recorded)},
        runsInFolder: ${JSON.stringify(GONE_WORKTREE.runsIn)}, recordedFolderIsGone: true, opensInAppNamed: 'Claude' }, exchanges: [] }`);
      await openRequest();
      await openSession(0);
      await waitFor(`window.replyBox().querySelector('[data-folder-gone] button[aria-label]')`, 'the folder-gone line');
      // 390, where it was seen; in English also every 6px from 360 to 480, the phone widths V2 measures.
      const widths = language === 'en' ? [390, ...Array.from({ length: 21 }, (_, step) => 360 + step * 6)] : [390];
      for (const width of widths) {
        await page!.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
        // The folder line measures itself on resize (ResizeObserver), then draws the cut that fits: two frames or so.
        await page!.settle();
        await page!.settle();
        const line = await page!.evaluate(FOLDER_LINE_ENDS);
        expect(line.name).toBe(GONE_WORKTREE.runsIn);
        expect(line.shown.endsWith('CM-OSS')).toBe(true);
        expect({ language, width, fits: line.fits }).toEqual({ language, width, fits: true });
        expect(['.', '。']).toContain(line.stop);
        // The full stop is never alone at the start of a line: it shares one with the character before it.
        expect({ language, width, stopWithTheOneBefore: line.stopWithTheOneBefore }).toEqual({ language, width, stopWithTheOneBefore: true });
        if (line.joined !== null) expect({ language, width, joined: line.joined, withTheFolder: line.joinedWithTheFolder }).toEqual({ language, width, joined: line.joined, withTheFolder: true });
      }
      expect(fixtureErrors).toEqual([]);
    } finally { await closeFixture(); }
  // About 3s here, 6s with English's 22 widths (2026-11-28); 60s for a slow CI runner.
  }, 60_000);
}

(chromeExecutablePath ? it : it.skip)('what the browser or the CLI wrote shows only under Details, beside plain words: a refused copy, an open that worked (R1, G17)', async () => {
  await openFixture('conversations=2', DESKTOP);
  try {
    await openRequest();
    await openSession(0);
    // The clipboard refuses the resume command: a plain sentence, then where to copy it from by hand; the browser's words
    // are folded under Details.
    await page!.evaluate(`(() => { window.clipboardAnswer = 'fail'; window.buttonNamed('Copy resume command', window.replyBox()).click(); })()`);
    const copyFailure = `window.alertSaying('Could not copy the command.', window.replyBox())`;
    await waitFor(copyFailure, 'the refused copy in plain words', 5_000, `window.replyBox().textContent`);
    expect(await page!.evaluate(`window.replyBox().textContent.includes('CLIPBOARD_REFUSED')`)).toBe(false);
    expect(await page!.evaluate(`window.replyBox().textContent.includes('Copy it from here:') && window.replyBox().textContent.includes('claude --resume ' + window.sessionId(0))`)).toBe(true);
    expect(await page!.evaluate(`window.openDetails(${copyFailure})`)).toBe(true);
    await waitFor(`${copyFailure}.textContent.includes('CLIPBOARD_REFUSED: Write permission denied.')`, 'the browser’s words under Details');
    // "Open in Claude" works and the CLI prints a line: what happened, in plain words; what it printed, under Details.
    await page!.evaluate(`(() => { window.openAnswer = 'printed'; window.buttonNamed('Open in Claude', window.replyBox()).click(); })()`);
    const opened = `[...window.replyBox().querySelectorAll('[role="status"]')].find((line) => line.textContent.includes('Opened in Claude.'))`;
    await waitFor(opened, 'the open in plain words', 5_000, `window.replyBox().textContent`);
    expect(await page!.evaluate(`window.replyBox().textContent.includes('CLI_PRINTED')`)).toBe(false);
    expect(await page!.evaluate(`window.openDetails(${opened})`)).toBe(true);
    await waitFor(`${opened}.textContent.includes('CLI_PRINTED: Opening session ' + window.sessionId(0) + ' in Claude Desktop')`, 'what the CLI printed under Details');
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 4s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('a shared check the worker cannot offer yet is one line under the doors, the worker\'s words under Details (R1, G17, Codex release-request)', async () => {
  await openFixture('conversations=2&state=needs-check&review=unavailable', DESKTOP);
  try {
    await openRequest();
    const line = `document.querySelector('[data-shared-check-unavailable]')`;
    await waitFor(line, 'the shared check line');
    expect(await page!.evaluate(`${line}.innerText.split('\\n')[0]`)).toBe('Checking this shared version is unavailable until its evidence has synced.');
    // Under the doors, not in the lead's place; nothing offers a check it cannot save.
    expect(await page!.evaluate(`document.querySelector('[data-request-door]').getBoundingClientRect().bottom < ${line}.getBoundingClientRect().top`)).toBe(true);
    expect(await page!.evaluate(`window.buttonNamed('Mark checked') ?? null`)).toBe(null);
    expect(await page!.evaluate(`window.requestPage().textContent.includes('UNAVAILABLE_MESSAGE')`)).toBe(false);
    expect(await page!.evaluate(`window.openDetails(${line})`)).toBe(true);
    await waitFor(`${line}.textContent.includes('UNAVAILABLE_MESSAGE: Some recorded evidence has not arrived on this viewer. Sync it before sharing a review.')`, 'the worker’s words under Details');
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('a shared review whose viewers disagree shows the page\'s plain words, the worker\'s under Details (R1, G17)', async () => {
  await openFixture('conversations=2&state=needs-check&review=conflict-message', DESKTOP);
  try {
    await openRequest();
    const plainWords = 'Your viewers recorded different review decisions. Read this version, then choose the decision to keep.';
    const line = `[...window.requestPage().querySelectorAll('[role="status"]')].find((status) => status.textContent.includes(${JSON.stringify(plainWords)}))`;
    await waitFor(line, 'the review’s plain words');
    expect(await page!.evaluate(`window.requestPage().textContent.includes('CONFLICT_MESSAGE')`)).toBe(false);
    expect(await page!.evaluate(`window.openDetails(${line})`)).toBe(true);
    await waitFor(`${line}.textContent.includes('CONFLICT_MESSAGE: Two devices saved different review decisions. Read the latest evidence and choose again.')`, 'the worker’s words under Details');
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('a move the worker refuses says so in plain words, with the words it was refused in under Details (R1, G17)', async () => {
  await openFixture('conversations=2', DESKTOP);
  try {
    await openRequest();
    await waitFor(`window.buttonNamed('Move to a focus area')`, 'Move to a focus area');
    await page!.evaluate(`(() => { window.focusAnswer = 'fail'; window.buttonNamed('Move to a focus area').click(); })()`);
    await waitFor(`document.querySelector('[data-slot="command-input"]')`, 'the search field');
    await page!.send('Input.insertText', { text: 'team' });
    await waitFor(`[...document.querySelectorAll('[data-slot="command-item"]')].map((item) => item.textContent).join('|') === 'Team workspaces'`, 'the list narrowed to one area');
    await page!.evaluate(`document.querySelector('[data-slot="command-item"]').click()`);
    // The page's own change row names the move it did not save, in the saved note's words (Phase 6 fix Q-M1).
    const refused = `window.alertSaying('Not saved: Moved “Fix the admin model price page” to Team workspaces.')`;
    await waitFor(refused, 'the refused move in plain words', 5_000, `[...window.requestPage().querySelectorAll('[role="alert"]')].map((alert) => alert.textContent)`);
    expect(await page!.evaluate(`window.requestPage().textContent.includes('FOCUS_REFUSED')`)).toBe(false);
    expect(await page!.evaluate(`window.openDetails(${refused})`)).toBe(true);
    await waitFor(`${refused}.textContent.includes('FOCUS_REFUSED: The focus change was not saved: the worker answered 409 Conflict.')`, 'the refusal’s words under Details');
    expect(fixtureErrors).toEqual([]);
  } finally { await closeFixture(); }
// About 3s here (2026-11-28); 60s for a slow CI runner.
}, 60_000);

for (const titles of ['missing', 'legacy'] as const) {
  (chromeExecutablePath ? it : it.skip)(`in another language no session is named in English, on screen or for a screen reader, when the worker sends ${titles === 'missing' ? 'no title (16.0.0)' : 'the English title workers before 16.0.0 wrote (G19)'} (R2)`, async () => {
    await openFixture(`conversations=2&titles=${titles}&lang=zh-CN`, DESKTOP);
    try {
      await openRequest();
      await openDoor(CONVERSATION);
      await page!.evaluate(`document.querySelector('[data-untitled-sessions]').click()`);
      await waitFor(`document.querySelectorAll('[data-session-row]').length === 2`, 'both rows');
      const list = await page!.evaluate(`({ shown: window.requestPage().innerText, rows: [...document.querySelectorAll('[data-session-row]')].map((row) => row.querySelector('span span').innerText.trim()) })`);
      await page!.evaluate(`window.sessionRow(0).click()`);
      await waitFor(`window.box()`, 'the reply box');
      await page!.settle();
      const session = await page!.evaluate(`(() => {
        const scope = window.requestPage();
        const names = [...scope.querySelectorAll('[aria-label], [title], [placeholder]')].flatMap((element) =>
          ['aria-label', 'title', 'placeholder'].map((name) => element.getAttribute(name)).filter(Boolean));
        return { shown: scope.innerText, names, h1: document.querySelector('main h1').innerText };
      })()`);
      const { nodes } = await page!.send('Accessibility.getFullAXTree', {}) as { nodes: { name?: { value?: string } }[] };
      const heard = nodes.map((node) => node.name?.value ?? '').filter(Boolean);
      const box = await accessibleName('window.box()');
      const send = await accessibleName('window.send()');
      console.log(`[request-page] session names in Chinese (${titles}): ${JSON.stringify({ rows: list.rows, h1: session.h1, box, send })}`);
      const english = /conversation/i;
      expect(list.shown).not.toMatch(english);
      expect(session.shown).not.toMatch(english);
      expect(session.names.filter((name: string) => english.test(name))).toEqual([]);
      expect(heard.filter((name) => english.test(name))).toEqual([]);
      // Each is named in Chinese: the tool's words for a conversation with no recorded title.
      expect(list.rows).toEqual(['Claude Code 对话', 'Claude Code 对话']);
      expect(session.h1).toBe('Claude Code 对话');
      expect({ box, send }).toEqual({ box: '您的回复：Claude Code 对话 00000000', send: '发送到 Claude Code 对话 00000000' });
      expect(fixtureErrors).toEqual([]);
    } finally { await closeFixture(); }
  // About 3s here (2026-11-28); 60s for a slow CI runner.
  }, 60_000);
}
