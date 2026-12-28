import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import {
  DESKTOP_MOUSE_FLAGS, REPOSITORY_ROOT, UNTHROTTLED_TIMER_FLAGS, compileBrowserFixture, connectToPage,
  htmlResponse, launchChrome, scriptResponse, withTimeout, type DevToolsPage, type OwnedChrome,
} from '../../../helpers/chrome-devtools';

let compiled: { bundle: string; styles: string } | undefined;

export async function compileSetupPage() {
  if (compiled) return compiled;
  // Compile the application's real stylesheet and candidates, plus setup's own stylesheet.
  const app = resolve(REPOSITORY_ROOT, 'src/ui/my-work');
  const appRequire = createRequire(resolve(app, 'package.json'));
  const { compile } = appRequire('@tailwindcss/node');
  const { Scanner } = appRequire('@tailwindcss/oxide');
  const css = await compile(readFileSync(resolve(app, 'src/index.css'), 'utf8'), { base: app, onDependency() {} });
  const scanner = new Scanner({ sources: [{ base: resolve(app, 'src'), pattern: '**/*.{ts,tsx}', negated: false }] });
  const styles = css.build(scanner.scan()) + '\n' + readFileSync(resolve(app, 'src/setup/setup.css'), 'utf8').replace(/@font-face\s*{[^}]*}/, '');
  const bundle = compileBrowserFixture(`
    import React from './src/ui/my-work/node_modules/react';
    import { createRoot } from './src/ui/my-work/node_modules/react-dom/client';
    import SetupPage from './src/ui/my-work/src/setup/setup-page';
    import { LaunchScreen } from './src/ui/my-work/src/setup/screens/launch-screen';
    import { InstallScreen } from './src/ui/my-work/src/setup/screens/install-screen';
    window.React = React;
    // Record the actual click's outbound navigation without ever reaching
    // production or creating a subscription in a browser fixture.
    window.trialTabs = [];
    window.open = (url, target, features) => { window.trialTabs.push({url, target, features}); return null; };
    // The install screen alone with DeepSeek Harness picked, which the sample's catalog has not: the profile field.
    window.mountInstall = () => {
      const host = document.createElement('div');
      host.id = 'install-fixture';
      document.body.append(host);
      const defaults = { agents: ['dsh'], skills: ['how-it-works'], installClaudeCode: false, disableAutoMemory: false, telemetryEnabled: true, claudeModel: 'haiku', dshProfile: 'web' };
      const install = { status: 'waiting', selection: null, error: null, catalog: {
        agents: [{ id: 'dsh', label: 'DeepSeek Harness', hint: 'Plugin integration', detected: true }],
        skills: [{ id: 'how-it-works', label: 'How it works', description: 'Understand how claude-mem remembers your work.', required: true }],
        defaults, reinstall: false, emailEnabled: true } };
      // In the page's own frame, so setup's stylesheet sizes it as on the page. Every install it sends is recorded.
      window.installs = [];
      createRoot(host).render(<div className="cmem-setup"><main className="setup-main step-install"><InstallScreen install={install} onInstall={async (selection) => { window.installs.push(selection); }} onContinue={() => {}} /></main></div>);
    };
    // The launch alone, with \`count\` picked tools: when it hands over to the workspace (ms after it was mounted) and
    // how long its animations run. \`rerender\` gives it a new tools list, as a worker update during the launch does.
    window.mountLaunch = (count) => {
      const host = document.createElement('div');
      host.id = 'launch-fixture';
      document.body.append(host);
      const root = createRoot(host);
      const tools = (n) => Array.from({ length: n }, (_, index) => ({ id: 'tool-' + index, name: 'Tool ' + index, kind: 'local' }));
      const started = performance.now();
      const render = (n) => root.render(<LaunchScreen tools={tools(n)} onDone={() => window.launch.handedOver.push(performance.now() - started)} />);
      window.launch = { handedOver: [], rerender: render, unmount: () => { root.unmount(); host.remove(); } };
      render(count);
    };
    window.launchAnimations = () => document.getAnimations().filter((animation) => animation.effect?.target?.closest?.('#launch-fixture'))
      .map((animation) => ({ end: animation.effect.getComputedTiming().endTime, start: animation.startTime }));
    window.measure = () => {
      const root = document.querySelector('.cmem-setup');
      const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && !el.closest('.sr-only, [hidden]'); };
      const name = (el) => (el.innerText || el.getAttribute('aria-label') || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 40);
      const controls = [...root.querySelectorAll('button, a[href], select, summary, input:not([type=checkbox]):not([type=radio]), textarea')].filter(visible);
      const texts = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const el = node.parentElement;
        if (!node.textContent.trim() || !el || !visible(el) || el.closest('option, select')) continue;
        texts.push({ text: node.textContent.trim().slice(0, 40), size: parseFloat(getComputedStyle(el).fontSize) });
      }
      return {
        step: root.dataset.step,
        coarse: matchMedia('(pointer: coarse)').matches,
        barSteps: root.querySelectorAll('nav[aria-label="Setup progress"] li').length,
        back: controls.filter((el) => el.classList.contains('setup-back')).length,
        navy: controls.filter((el) => el.classList.contains('primary')).map(name),
        short: controls.filter((el) => el.getBoundingClientRect().height < 44).map((el) => name(el) + ' ' + Math.round(el.getBoundingClientRect().height)),
        small: texts.filter((entry) => entry.size < 14).map((entry) => entry.size + 'px ' + entry.text),
      };
    };
    // What the bottom row offers: Back (and whether it is dimmed), its waiting line and the forward buttons.
    window.row = () => {
      const row = [...document.querySelectorAll('.setup-actions')].pop();
      const back = row?.querySelector('.setup-back');
      return {
        back: back ? (back.getAttribute('aria-disabled') === 'true' ? 'dimmed' : 'on') : 'none',
        waiting: row?.querySelector('.setup-waiting')?.textContent ?? null,
        forward: [...(row?.querySelectorAll('.setup-actions-forward button') ?? [])].map((el) => el.textContent.trim()),
      };
    };
    window.alerts = () => [...document.querySelectorAll('[role=alert]')].map((el) => el.querySelector('[data-slot=alert-title]')?.textContent.trim() ?? el.textContent.trim());
    window.press = (selector, text) => {
      const target = [...document.querySelectorAll(selector)].find((el) => !text || el.textContent.trim().startsWith(text));
      if (!target) throw new Error('nothing to press: ' + selector + ' ' + (text || ''));
      target.click();
      return true;
    };
    createRoot(document.getElementById('root')).render(<SetupPage onComplete={() => {}} />);
    fetch('/fixture-ready');
  `, ['--loader:.css=empty', '--loader:.webp=dataurl', '--loader:.ttf=empty']);
  compiled = { bundle, styles };
  return compiled;
}

export interface SetupWalk {
  browser: DevToolsPage;
  until(expression: string, label: string): Promise<void>;
  atStep(step: string): Promise<void>;
  press(selector: string, text?: string): Promise<void>;
  step(): Promise<string>;
}

/**
 * Opens the setup page with `query` and runs `walk` in it, at the given size: on its sample fixtures, or, given a
 * `worker`, on the page's own source with that fake worker answering `/api/*`.
 */
export async function withSetupPage(
  query: string,
  viewport: { width: number; height: number; phone: boolean },
  walk: (page: SetupWalk) => Promise<void>,
  worker?: FakeWorker,
) {
  const { bundle, styles } = await compileSetupPage();
  let markReady!: () => void;
  const ready = new Promise<void>((resolveReady) => { markReady = resolveReady; });
  // The fake worker's event stream stays open for a whole walk; 120s is past the longest walk (60s), where Bun's default
  // 10s idle limit would drop it mid-walk.
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 120, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/') return htmlResponse('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/fixture.js"></script>');
    if (path === '/fixture.js') return scriptResponse(bundle);
    if (path === '/app.css') return new Response(styles, { headers: { 'Content-Type': 'text/css' } });
    if (path === '/fixture-ready') { markReady(); return new Response('ready'); }
    return await worker?.handle(request) ?? new Response('not found', { status: 404 });
  } });
  const pageUrl = `${server.url.href}?${worker ? '' : 'source=sample&'}setup=1${query}`;
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    // A desktop walk gets a mouse on every platform (DESKTOP_MOUSE_FLAGS): without one, Linux's headless Chrome keeps
    // the 44px touch sizes that setup.css lifts only under (pointer: fine), and the Reveal's bottom row ended at 932px
    // of 900 on CI. A phone walk turns touch emulation on instead.
    chrome = launchChrome(pageUrl, { profilePrefix: 'claude-mem-setup-', remoteDebugging: true,
      extraFlags: [...UNTHROTTLED_TIMER_FLAGS, ...(viewport.phone ? [] : DESKTOP_MOUSE_FLAGS)] });
    // Same allowance as the primitive fixture: Chrome starts in under a second here, 15s covers a cold shared runner.
    await withTimeout(ready, 15_000, 'Setup fixture did not start');
    page = await connectToPage(chrome, pageUrl);
    const browser = page;
    await browser.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: viewport.phone });
    if (viewport.phone) await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await browser.settle();
    // Polls a page condition every 100ms (fine enough to catch each screen, cheap for Chrome). The sample scan plays
    // for 8s and checkout and install answer within 1.5s, so 20s means the walk is stuck (sample timings: SCAN_MS, the
    // checkout and install timeouts in setup-sample.ts).
    const until = async (expression: string, label: string) => {
      const deadline = Date.now() + 20_000;
      while (!(await browser.evaluate(expression))) {
        if (Date.now() > deadline) throw new Error(`Setup walk stuck waiting for ${label}`);
        await Bun.sleep(100);
      }
      await browser.settle();
    };
    const step = () => browser.evaluate(`document.querySelector('.cmem-setup')?.dataset.step`);
    await walk({
      browser, until, step,
      atStep: (name: string) => until(`document.querySelector('.cmem-setup')?.dataset.step === ${JSON.stringify(name)}`, name),
      press: async (selector: string, text?: string) => { await browser.evaluate(`window.press(${JSON.stringify(selector)}, ${JSON.stringify(text ?? '')})`); await browser.settle(); },
    });
  } finally {
    page?.close();
    await chrome?.close();
    server.stop(true);
  }
}

/** A run of the history upload as the worker reports it (history-import.ts HistoryImportState). */
export const uploadRun = (changes: object = {}) => ({
  state: 'running', total: 128, sent: 0, unconfirmed: 0, imported: 0, skipped: 0, percent: 0, error: null,
  startedAt: '2026-11-16T10:00:00.000Z', finishedAt: null, ...changes,
});

export type FakeWorker = ReturnType<typeof fakeWorker>;

/**
 * A worker for the page's own source (no `?source=sample`), in this process: setup's reads, its event stream (`send`
 * writes a frame, `drop` ends every stream so the page's EventSource reconnects), telemetry, the storage choice, and the
 * upload's start and stop, which play `run` the way the worker does: every change goes out as a `setup-import` frame
 * before the request's answer. Every request is recorded. Nothing here reaches a real worker or cmem.ai.
 */
export function fakeWorker(initialRun: object, setupChanges: object = {}, scanChanges: object = {}) {
  const requests: Array<{ method: string; path: string; body: any }> = [];
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  let connections = 0;
  let run: any = initialRun;
  let persisted = setupChanges;
  // Whether the installer's terminal still runs (the worker reads its setup session).
  let installerAlive = true;
  const state = () => ({
    status: 'pending', alreadyPro: true, choice: null, install: null, checkout: null, installer: null,
    history: { projects: 3, sessions: 24, observations: 128 }, historyImport: run, backgroundWorkRunning: [],
    ...persisted,
  });
  const frame = (event: string, data: unknown) => encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const send = (event: string, data: unknown) => {
    for (const stream of [...streams]) {
      try { stream.enqueue(frame(event, data)); } catch { streams.delete(stream); /* The page closed that stream. */ }
    }
  };
  const reportSetup = (changes: object) => {
    persisted = { ...persisted, ...changes };
    send('setup-state', state());
  };
  const update = (changes: object) => { run = { ...run, ...changes }; send('setup-import', run); };
  const handle = async (request: Request): Promise<Response | null> => {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith('/api/')) return null;
    const body = request.method === 'POST' ? await request.json().catch(() => null) : null;
    requests.push({ method: request.method, path: pathname, body });
    const route = `${request.method} ${pathname}`;
    if (route === 'GET /api/work-view/events') {
      connections++;
      let own!: ReadableStreamDefaultController<Uint8Array>;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          own = controller;
          streams.add(controller);
          // Reconnect 200ms after a drop; then, as the worker does on every connect, say where setup stands.
          controller.enqueue(encoder.encode('retry: 200\n\n'));
          controller.enqueue(frame('setup-state', state()));
        },
        cancel() { streams.delete(own); },
      }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
    }
    if (route === 'POST /api/memory/save') {
      if (new URL(request.url).searchParams.get('setupHandoff') !== 'true') return Response.json({ error: 'Missing handoff validation' }, { status: 400 });
      if (body.project.endsWith('/excluded/path')) return Response.json({ success: false, skipped: true, reason: 'project_excluded' });
      return Response.json({ success: true, id: 17 });
    }
    if (route === 'GET /api/setup/checkout/device-code' && (state() as any).checkout?.deviceCodeWaiting) {
      return Response.json({ userCode: 'K7QM-4XPT', expiresAt: null });
    }
    if (route === 'GET /api/setup/state') return Response.json(state());
    if (route === 'GET /api/setup/scan') return Response.json({ agents: [{ id: 'claude-code', label: 'Claude Code', detected: true, prompts: 3 }], percent: 100, phase: 'done', done: true, error: null, improveProduct: true, uploadedAgents: [], ...scanChanges });
    if (route === 'GET /api/setup/telemetry') return Response.json({ context: { setup_flow_id: '0f8fad5b-d9cb-469f-a165-70867728950e', already_pro: true } });
    if (route === 'POST /api/setup/telemetry') return Response.json({ ok: true });
    if (route === 'POST /api/setup/choice') {
      const { openCheckout, ...choice } = body;
      const stage = choice.branch === 'home' ? 'home-ready' : state().alreadyPro ? 'go-kept-existing-pro' : 'go-awaiting-checkout';
      // As the worker does: the same choice keeps the checkout it already has, so a stale one would never reopen.
      const { chosenAt: _chosenAt, ...saved } = (state() as any).choice ?? {};
      const kept = Bun.deepEquals(saved, choice) ? state().checkout : null;
      reportSetup({ choice, installer: { stage }, checkout: kept ?? (openCheckout ? { state: 'waiting', error: null } : null) });
      return Response.json(state());
    }
    if (route === 'POST /api/setup/checkout') {
      // As the worker does: with no live installer it records the stop instead of a request nothing would read.
      if (!installerAlive) reportSetup({ checkout: null, installer: { stage: 'failed', error: 'The setup program is no longer running, so it cannot open Cloud Sync.' } });
      else reportSetup({ checkout: { state: 'requested', requests: ((state() as any).checkout?.requests ?? 0) + 1, error: null } });
      return Response.json(state());
    }
    if (route === 'POST /api/setup/resume') { installerAlive = true; return Response.json(state(), { status: 202 }); }
    if (route === 'POST /api/setup/import') {
      // One run at a time: a start while one runs answers with that run and starts nothing.
      if (run.state === 'running') return Response.json(run, { status: 202 });
      // The person's Continue after a Stop at 100 of 128 sent: cmem.ai has the first 100 and skips them, then writes the
      // 28 it never saved (the worker's numbers, history-import-stop.test.ts). 400ms a batch, so the import screen shows.
      update(uploadRun({ startedAt: '2026-11-16T10:05:00.000Z' }));
      setTimeout(() => update({ sent: 100, skipped: 100, percent: 78 }), 400);
      setTimeout(() => update({ state: 'done', sent: 128, imported: 28, skipped: 100, percent: 100, finishedAt: '2026-11-16T10:05:01.000Z' }), 800);
      return Response.json(run, { status: 202 });
    }
    if (route === 'POST /api/setup/import/stop') {
      if (run.state !== 'running') return Response.json({ error: 'No import is running, so there is nothing to stop.' }, { status: 409 });
      update({ state: 'stopped', unconfirmed: run.total - run.sent, finishedAt: '2026-11-16T10:01:00.000Z' });
      return Response.json(run);
    }
    return Response.json({ error: `The fake worker has no ${route}.` }, { status: 404 });
  };
  return {
    handle, send, state, reportSetup,
    setRun(next: object) { run = next; },
    closeTerminal() { installerAlive = false; },
    connections: () => connections,
    drop() { for (const stream of [...streams]) { streams.delete(stream); stream.close(); } },
    /** The page's POSTs other than telemetry, in order. */
    posts: () => requests.filter((entry) => entry.method === 'POST' && entry.path !== '/api/setup/telemetry').map((entry) => entry.path),
    telemetry: () => requests.filter((entry) => entry.method === 'POST' && entry.path === '/api/setup/telemetry').map((entry) => entry.body),
    notes: () => requests.filter(entry => entry.path === '/api/memory/save').map(entry => entry.body),
    choices: () => requests.filter((entry) => entry.method === 'POST' && entry.path === '/api/setup/choice').map((entry) => entry.body),
  };
}

/** The fake worker's scan is complete and its existing plan needs no checkout. */
export async function toFinishSetupOnTheWorker(page: SetupWalk) {
  await page.atStep('reveal');
  await page.press('.setup-actions .primary', 'Continue');
  await page.atStep('choice');
  await page.press('.setup-actions .primary', 'Continue with my plan');
  await page.atStep('finish-setup');
}

/** Ticks the reinstall box and installs, the way into the scan on the sample fixtures. */
export async function install(page: SetupWalk) {
  await page.until(`!!document.querySelector('.install-reinstall input')`, 'install options');
  await page.press('.install-reinstall input');
  await page.press('.setup-actions .primary', 'Set up my agents');
}

/** From the install screen to Finish Setup on On The Go (the sample's default storage choice), through its checkout. */
export async function toFinishSetup(page: SetupWalk) {
  await install(page);
  // The sample scan plays for 8s, then opens the Reveal by itself.
  await page.atStep('reveal');
  await page.press('.setup-actions .primary', 'Try Cloud Sync free for 30 days');
  await page.atStep('checkout');
  await page.atStep('finish-setup');
}
