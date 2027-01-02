import { afterEach, describe, expect, it } from 'bun:test';
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { RevealSets } from '../../../src/ui/my-work/src/setup/setup-reveal';

// Compile the real component and source together: no DOM package or paid service is needed.
const compiled = buildSync({
  stdin: {
    resolveDir: resolve(import.meta.dir, '../../../src/ui/my-work'), loader: 'tsx', contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ScanScreen } from './src/setup/screens/scan-screen';
      import { RevealScreen } from './src/setup/screens/reveal-screen';
      import { InstallScreen } from './src/setup/screens/install-screen';
      import { FinishSetupScreen } from './src/setup/screens/finish-setup-screen';
      export const renderReveal = (agents, reveal, extraction, uploadedAgents = null, hostedNotice = null, skipped = false, options = {}) => renderToStaticMarkup(<RevealScreen agents={agents} reveal={reveal} extraction={extraction} uploadedAgents={uploadedAgents} recentPrompts={[]} hostedNotice={hostedNotice} skipped={skipped} onContinue={() => {}} {...options} />);
      export { localSetupSource, createLocalSetupSource, SETUP_LOOPBACK_RETRY_DELAYS_MS, EMPTY_SETUP_DATA, setupPending, setupToolsForInstall, toSetupFailure, SetupRequestError, connectionFailureAbove } from './src/setup/setup-data';
      export { skipScanToChoice, guardStep, initialFlowState } from './src/setup/setup-flow';
      export const renderInstall = (install) => renderToStaticMarkup(<InstallScreen install={install} onInstall={async () => {}} />);
      export const renderFinishSetup = (props = {}) => renderToStaticMarkup(
        <FinishSetupScreen branch="go" tools={[]} selected={[]} onSelect={() => {}} history={null} importStatus="none" importResult={null} stoppingImport={false} onImport={() => {}} onStopImport={() => {}} back={null} onContinue={() => {}} {...props} />
      );
      export { SAMPLE_REQUESTS } from './src/data';
      export { SAMPLE_FOCUS_AREAS } from './src/data-goals';
      export const renderScan = (scan, preferenceError = null, retrying = false, retryError = null, consentError = null, consentSending = false, extra = {}) => renderToStaticMarkup(
        <ScanScreen scan={scan} onImproveProductChange={() => {}} onConfirmUpload={() => {}} consentError={consentError} consentSending={consentSending} preferenceError={preferenceError} onRetry={() => {}} retrying={retrying} retryError={retryError} {...extra} />
      );
    `,
  },
  tsconfig: resolve(import.meta.dir, '../../../src/ui/my-work/tsconfig.app.json'),
  bundle: true, write: false, format: 'cjs', platform: 'node',
  loader: { '.webp': 'dataurl', '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
}).outputFiles[0].text;

function fixture() {
  const module = { exports: {} as any };
  new Function('module', 'exports', 'require', compiled)(module, module.exports, createRequire(import.meta.url));
  return module.exports;
}

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;
afterEach(() => { globalThis.fetch = originalFetch; globalThis.EventSource = originalEventSource; });

class Stream extends EventTarget {
  static latest: Stream;
  closed = false;
  constructor() { super(); Stream.latest = this; }
  close() { this.closed = true; }
  send(name: string, data: unknown) { this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) })); }
}
const scan = (changes = {}) => ({ agents: [], percent: 0, phase: 'idle', done: false, error: null, improveProduct: false, ...changes });
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
async function settle() { await new Promise<void>((resolve) => setImmediate(resolve)); }
async function until(check: () => boolean) {
  // Bound fixture waits so a missing source callback fails the test instead of hanging the suite.
  const deadline = Date.now() + 2000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Expected setup source update was not received.');
    await settle();
  }
}
function useNetwork(handle: (url: string, init: RequestInit) => Promise<Response> | Response) {
  globalThis.EventSource = Stream as unknown as typeof EventSource;
  globalThis.fetch = ((url, init = {}) => handle(String(url), init)) as typeof fetch;
}

const installState = (status = 'waiting') => ({
  status, error: null, selection: null,
  catalog: {
    agents: [
      { id: 'claude-code', label: 'Claude Code', hint: 'recommended', detected: false },
      { id: 'cursor', label: 'Cursor', hint: 'Hooks and MCP', detected: true },
      { id: 'codex-cli', label: 'Codex CLI', hint: 'Native hooks', detected: true },
    ],
    skills: [{ id: 'how-it-works', label: 'How it works', description: 'Understand your memory.', required: true }],
    defaults: { agents: ['cursor', 'codex-cli'], skills: ['how-it-works'], installClaudeCode: false, disableAutoMemory: false, telemetryEnabled: true, claudeModel: 'haiku' },
    reinstall: false,
  },
});

describe('browser installation', () => {
  it('shows actual agents, optional preferences and a selectable installation before scanning', () => {
    const app = fixture();
    const html = app.renderInstall(installState());
    expect(html).toContain('Give your agents memory');
    expect(html).toContain('Cursor');
    expect(html).toContain('Codex CLI');
    expect(html).toContain('Skills and preferences');
    expect(html).toContain('Claude model');
    expect(html).toContain('Set up my agents');
    expect(html).toContain('Link this install ID to my cmem.ai Cloud Sync account');
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="cursor"/);
    expect(html).not.toMatch(/<input[^>]*checked=""[^>]*name="telemetry-account-link"/);
    expect(html).not.toContain('Install Claude Code too');
  });

  it('keeps configured integration ids and marks every installed agent connected', () => {
    const app = fixture();
    const state = installState('ready');
    state.selection = state.catalog.defaults as any;
    const tools = app.setupToolsForInstall(state);
    expect(tools.filter((tool: any) => tool.installed).map((tool: any) => tool.id)).toEqual(['cursor', 'codex-cli']);
    expect(tools.some((tool: any) => tool.id === 'chatgpt')).toBe(true);
  });

  it('shows install failures with an explicit retry and respects environment skill controls', () => {
    const app = fixture();
    const state = installState('failed');
    state.error = 'Cursor configuration could not be saved.' as any;
    Object.assign(state.catalog, { skillsLocked: true });
    const html = app.renderInstall(state);
    expect(html).toContain('Cursor configuration could not be saved.');
    expect(html).toContain('Try installation again');
    expect(html).toContain('Your environment controls skill selection.');
    expect(html).toContain('<fieldset disabled="">');
  });

  it('does not replace ready integrations with a stale initial state response', async () => {
    const app = fixture();
    const initialState = deferred<Response>();
    let started = 0;
    useNetwork((url, init) => {
      if (url === '/api/setup/state') return initialState.promise;
      if (url === '/api/setup/scan') {
        if (init.method === 'POST') started++;
        return Response.json(scan(init.method === 'POST' ? { phase: 'reading' } : {}));
      }
      return Response.json({});
    });
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    Stream.latest.send('setup-state', { status: 'pending', alreadyPro: false, install: { ...installState('ready'), selection: installState().catalog.defaults } });
    initialState.resolve(Response.json({ status: 'pending', alreadyPro: false, install: installState() }));
    await until(() => started === 1);
    expect(latest.install.status).toBe('ready');
    stop();
  });

  it('retains the saved Home choice and recovers a failed resume without failing the scan', async () => {
    const app = fixture();
    const home = { branch: 'home', memoryBilling: 'existing' };
    let failResume = true;
    let scansStarted = 0;
    let latest: any;
    useNetwork((url, init) => {
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false, choice: home, install: installState() });
      if (url === '/api/setup/resume') return failResume ? Response.json({ error: 'Could not start setup.' }, { status: 503 }) : Response.json({ success: true });
      if (url === '/api/setup/scan') {
        if (init.method === 'POST') scansStarted++;
        return Response.json(scan(init.method === 'POST' ? { phase: 'reading' } : {}));
      }
      return Response.json({ success: true });
    });
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    await until(() => latest?.connectionError === 'Could not start setup.');
    // The worker answered the resume with a refusal: the page words it as one, not as "can't reach".
    expect(latest.connectionErrorKind).toBe('refused');
    expect(latest.choice).toEqual(home);
    expect(latest.scan.phase).toBe('idle');
    expect(latest.scan.error).toBeNull();
    failResume = false;
    await app.localSetupSource.resume();
    expect(latest.connectionError).toBeNull();
    expect(latest.connectionErrorKind).toBeNull();
    expect(latest.scan.phase).toBe('idle');
    Stream.latest.send('setup-state', { status: 'pending', alreadyPro: false, choice: home, install: { ...installState('ready'), selection: installState().catalog.defaults } });
    await until(() => scansStarted === 1 && latest.scan.phase === 'reading');
    expect(latest.scan.phase).toBe('reading');
    stop();
  });

  it('clears a failed startup connection when saving the installation succeeds', async () => {
    const app = fixture();
    let latest: any;
    useNetwork((url, init) => {
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false, install: installState() });
      if (url === '/api/setup/resume') return Response.json({ error: 'Installer unavailable.' }, { status: 503 });
      if (url === '/api/setup/scan') return Response.json(scan());
      return Response.json({ success: true });
    });
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    await until(() => latest?.connectionError === 'Installer unavailable.');
    await app.localSetupSource.configureInstall(installState().catalog.defaults);
    expect(latest.connectionError).toBeNull();
    expect(latest.scan.phase).toBe('idle');
    stop();
  });

  it('opens first-use setup only for an explicit unfinished install handoff', async () => {
    const app = fixture();
    for (const [state, expected] of [[{ status: 'pending' }, false], [{ status: 'pending', install: installState() }, true], [{ status: 'complete', install: installState('ready') }, false]] as const) {
      useNetwork(() => Response.json(state));
      expect(await app.setupPending()).toBe(expected);
    }
  });

  it('defers scanning until the selected integrations are ready and resumes a detached installer', async () => {
    const app = fixture();
    const calls: string[] = [];
    const resumeRequests: unknown[] = [];
    const selection = installState().catalog.defaults;
    let latest: any;
    useNetwork((url, init) => {
      calls.push(`${init.method ?? 'GET'} ${url}`);
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false, install: installState() });
      if (url === '/api/setup/resume') { resumeRequests.push(JSON.parse(String(init.body))); return Response.json({ success: true }); }
      if (url === '/api/setup/install') {
        expect(JSON.parse(String(init.body))).toEqual(selection);
        return Response.json({ success: true });
      }
      if (url === '/api/setup/scan') return Response.json(scan(init.method === 'POST' ? { phase: 'reading' } : {}));
      return Response.json({});
    });
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    await until(() => calls.includes('POST /api/setup/resume'));
    await settle();
    expect(calls).not.toContain('POST /api/setup/scan');
    expect(resumeRequests).toEqual([{}]);
    await app.localSetupSource.resume();
    expect(resumeRequests).toEqual([{}, { retry: true }]);
    await app.localSetupSource.configureInstall(selection);
    Stream.latest.send('setup-state', { status: 'pending', alreadyPro: false, install: { ...installState('ready'), selection } });
    await until(() => calls.includes('POST /api/setup/scan'));
    expect(latest.install.selection.agents).toEqual(['cursor', 'codex-cli']);
    stop();
  });
});

describe('hosted setup scan control', () => {
  it('leaves usage statistics and conversation upload unchecked, and shows what an upload would send', () => {
    const app = fixture();
    const initial = app.renderScan(app.EMPTY_SETUP_DATA.scan);
    const checkbox = initial.match(/<input[^>]+type="checkbox"[^>]*>/)?.[0] ?? '';
    expect(checkbox).not.toContain('checked=""');
    expect(checkbox).not.toContain('disabled');
    expect(initial).toContain('Allow cmem.ai to use uploaded conversations to improve Claude-Mem');
    expect(initial).toContain('Tied to this install’s identifier, not anonymous. Sent only when you include conversations.');
    expect(initial).not.toContain('Share anonymous usage statistics');
    expect(initial.indexOf('<progress')).toBeLessThan(initial.indexOf(checkbox));
    expect(app.renderScan(scan({ phase: 'reading', improveProduct: true }))).toContain('checked=""');
    expect(app.renderScan(scan({ phase: 'reading', improveProduct: false }))).not.toContain('checked=""');
    expect(initial).not.toContain('Find my focus areas');
    const consent = app.renderScan(scan({ phase: 'awaiting-consent', agents: [{ id: 'codex', label: 'Codex', detected: true, prompts: 3 }] }));
    expect(consent).toContain('Continue with new work');
    expect(consent).not.toMatch(/<button[^>]*>Find my focus areas/);
    expect(consent).toContain('Include recent conversations');
    expect(consent).toMatch(/<input[^>]*type="checkbox"[^>]*>[\s\S]*Include recent conversations/);
    expect(consent).not.toMatch(/Include recent conversations[\s\S]*checked=""|checked=""[\s\S]*Include recent conversations/);
    expect(consent).not.toContain('Skip the scan');
    expect(consent).not.toContain('Codex (3 messages)');
    const sending = app.renderScan(scan({ phase: 'awaiting-consent', agents: [{ id: 'codex', label: 'Codex', detected: true, prompts: 3, canRunSetup: null, cannotRunReason: null }] }), null, false, null, null, true);
    expect(sending).toContain('Sending your choice');
    const continueWhileSending = sending.match(/<button[^>]*>Continue with new work[^<]*</)?.[0];
    if (!continueWhileSending) throw new Error('The Continue button is missing');
    expect(continueWhileSending).toContain('aria-disabled="true"');
    const refusedConsent = app.renderScan(scan({ phase: 'awaiting-consent' }), null, false, null, { kind: 'refused', detail: 'Could not send your choice' });
    expect(refusedConsent).toContain('role="alert"');
    expect(refusedConsent).toContain('Couldn’t send your choice.');
    expect(refusedConsent).toContain('your prompts may already have been uploaded');
    expect(refusedConsent).toContain('<pre>Could not send your choice</pre>');
    expect(consent).toContain('Nothing is uploaded unless you include conversations and choose to upload them.');
    expect(consent).toContain('the full text of your messages from the last 30 days');
    expect(consent).toContain('session IDs, project names, folder paths and timestamps');
    expect(consent).toContain('cmem.ai and an AI provider');
    expect(consent).toContain('The upload is identified by this install.');
    expect(consent).not.toContain('What gets uploaded?');
    expect(app.renderScan(scan({ phase: 'saving' }))).not.toContain('disabled=""');
    expect(app.renderScan(scan({ phase: 'uploading' }))).toContain('disabled=""');
  });

  it('offers a secondary Continue at 98% and words the part of the refresh that has not landed', () => {
    const app = fixture();
    const organizing = app.renderScan(scan({ phase: 'organizing', percent: 98 }), null, false, null, null, false, {
      organizingStep: 'work', onContinueScan: () => {},
    });
    expect(organizing).toContain('Finding the context behind your work.');
    const continueButton = organizing.match(/<button[^>]*>Continue[^<]*</)?.[0];
    if (!continueButton) throw new Error('The 98% Continue is missing');
    // The scan's one filled button stays the consent action; Continue is the outlined way forward.
    expect(continueButton).toContain('secondary');
    expect(organizing).not.toContain('Find my focus areas');

    const continuing = app.renderScan(scan({ phase: 'organizing', percent: 98 }), null, false, null, null, false, {
      organizingStep: 'work', onContinueScan: () => {}, continuing: true,
    });
    expect(continuing).toContain('aria-busy="true"');
    expect(continuing).toContain('Continuing…');

    const failed = app.renderScan(scan({ phase: 'organizing', percent: 98 }), null, false, null, null, false, {
      organizingStep: 'work', onContinueScan: () => {}, continueError: { kind: 'refused', detail: 'The worker refused.' },
    });
    expect(failed).toContain('Couldn’t end the wait.');
    expect(failed).toContain('The worker refused.');

    // Below 98% the action is not offered: the page still moves on by itself. The button's label is followed by its
    // arrow, so match the opening instead of a closing '>Continue<'.
    expect(app.renderScan(scan({ phase: 'saving', percent: 96 }), null, false, null, null, false, { onContinueScan: () => {} })).not.toContain('>Continue');
  });

  it('shows one forward action for the selected conversations and for starting with new work', () => {
    const app = fixture();
    const populated = app.renderScan(scan({ phase: 'awaiting-consent', agents: [{ id: 'codex', label: 'Codex', detected: true, prompts: 3 }] }));
    expect(populated).toMatch(/<button[^>]*class="[^"]*primary"[^>]*>Continue with new work/);
    expect(populated).not.toMatch(/<button[^>]*>Find my focus areas/);
    expect(populated).not.toContain('Skip the scan');
    const empty = app.renderScan(scan({ phase: 'awaiting-consent', agents: [] }));
    expect(empty).toMatch(/<button[^>]*class="[^"]*primary"[^>]*>Continue with new work/);
  });

  it('lets an oversized history continue with new work until the person opts in', () => {
    const app = fixture();
    const agent = (id: string, uploadBytes: number) => ({ id, label: id, detected: true, prompts: 3, canRunSetup: null, cannotRunReason: null, uploadBytes });
    const button = (html: string, label: string) => {
      const found = html.match(new RegExp(`<button[^>]*>${label}[^<]*<`))?.[0];
      if (!found) throw new Error(`The ${label} button is missing`);
      return found;
    };
    const halfCap = 1024 * 1024;
    const fits = app.renderScan(scan({ phase: 'awaiting-consent', agents: [agent('codex', halfCap), agent('claude-code', halfCap)] }));
    expect(fits).not.toContain('Choose fewer tools');
    expect(button(fits, 'Continue with new work')).not.toContain('aria-disabled="true"');
    expect(fits).not.toMatch(/<button[^>]*>Find my focus areas/);
    const over = app.renderScan(scan({ phase: 'awaiting-consent', agents: [agent('codex', halfCap), agent('claude-code', halfCap + 1)] }));
    expect(over).not.toContain('Choose fewer tools');
    expect(button(over, 'Continue with new work')).not.toContain('aria-disabled="true"');
    expect(over).toContain('Include recent conversations');
    // The over-cap line appears only after tools are ticked, which this static render cannot do.
    // Continue stays available, so the line must not say setup itself is blocked.
    const scanScreen = readFileSync(resolve(import.meta.dir, '../../../src/ui/my-work/src/setup/screens/scan-screen.tsx'), 'utf8');
    expect(scanScreen).toContain('Choose fewer tools to upload.');
    expect(scanScreen).toContain('This selection is larger than the hosted setup limit.');
    expect(scanScreen).not.toContain('Choose fewer tools or turn off recent conversations to upload.');
    expect(scanScreen).not.toContain('Choose fewer tools or turn off recent conversations to continue.');
  });

  it('shows the skipped-step message only when the person actually skipped', () => {
    const app = fixture();
    const agents = [{ id: 'codex', label: 'Codex', detected: true, prompts: 3, canRunSetup: null, cannotRunReason: null }];
    const empty = { goals: [], work: [], rules: [] };
    const local = app.renderReveal(agents, empty, { state: 'ok', step: null }, []);
    expect(local).toContain('Your agents can build memory as you work.');
    expect(local).not.toContain('Your recent work');
    // An upload that came back with nothing must never be described as "nothing was uploaded".
    const uploadedEmpty = app.renderReveal(agents, empty, { state: 'ok', step: null }, ['codex']);
    expect(uploadedEmpty).not.toContain('Your agents can build memory as you work.');
    expect(uploadedEmpty).not.toContain('Nothing was uploaded');
    expect(app.renderReveal(agents, { goals: null, work: null, rules: null }, { state: 'running', step: 'goals' }, ['codex'])).toContain('Your recent work');
  });

  it('shows installed agents and the trial on a completed empty scan, and preserves saved or unreadable work', () => {
    const app = fixture();
    const ready = { scanComplete: true, installedAgentCount: 6, onStartTrial: () => {} };
    const empty = { goals: [], work: [], rules: [], focusAreas: [], requests: [] };
    const render = (reveal: RevealSets = empty, state = 'ok', options = ready) =>
      app.renderReveal([], reveal, { state, step: null }, [], null, false, options);
    expect(render()).toContain('6 agents are set up');
    expect(render(empty, 'ok', { ...ready, installedAgentCount: 1 })).toContain('1 agent is set up');
    expect(render()).toContain('Try Cloud Sync free for 30 days');
    expect(render()).toContain('Card required. $0 today, then $12/month after 30 days. Cancel anytime.');
    expect(render()).not.toContain('No card needed');
    const cardFree = render(empty, 'ok', { ...ready, noCardWording: true } as typeof ready);
    expect(cardFree).toContain('No card needed for your first 30 days.');
    expect(cardFree).toContain('Continue for $12/month if you choose.');
    expect(render()).not.toContain('No focus areas found');
    expect(render()).not.toContain('What else came through');
    expect(render({ ...empty, focusAreas: app.SAMPLE_FOCUS_AREAS })).toContain('Your recent work');
    expect(render({ ...empty, requestReadErrorCount: 1 })).toContain('Some requests could not be read');
    expect(render(empty, 'failed')).toContain('Couldn’t finish connecting your work');
    expect(render(empty, 'running')).toContain('Your recent work');
  });

  it('counts requests already linked to an area while other work is still connecting or unreadable', () => {
    const app = fixture();
    const agents = [{ id: 'codex', label: 'Codex', detected: true, prompts: 3, canRunSetup: null, cannotRunReason: null }];
    const running = { state: 'running', step: 'work' };
    const linked = app.renderReveal(agents, { goals: [], work: null, rules: null, focusAreas: app.SAMPLE_FOCUS_AREAS, requests: app.SAMPLE_REQUESTS, requestReadErrorCount: 1 }, running, ['codex']);
    expect(linked).toMatch(/>[1-9]\d* requests?</);
    expect(linked).toContain('Some work could not be read');
    const unlinked = app.renderReveal(agents, { goals: [], work: null, rules: null, focusAreas: app.SAMPLE_FOCUS_AREAS, requests: [], requestReadErrorCount: 0 }, running, ['codex']);
    expect(unlinked).toContain('Connecting work…');
    expect(unlinked).not.toContain('Some work could not be read');
  });

  it('lets people continue after capacity refusal without claiming results or a voluntary skip', () => {
    const app = fixture();
    const agents = [{ id: 'codex', label: 'Codex', detected: true, prompts: 3 }];
    const notice = 'Automatic organization is temporarily unavailable. You can continue setting up Claude-Mem.';
    for (const uploaded of [[], ['codex']]) {
      const html = app.renderReveal(agents, { goals: [], work: [], rules: [] }, { state: 'ok', step: null }, uploaded, notice);
      expect(html).toContain(notice);
      expect(html).toContain('Start with your next session');
      expect(html).not.toContain('already knows your work');
      expect(html).not.toContain('Your agents can build memory as you work.');
      expect(html).not.toContain('daily budget');
    }
  });

  it('does not credit saved results to messages when this upload was refused', () => {
    const app = fixture();
    const agents = [{ id: 'codex', label: 'Codex', detected: true, prompts: 3 }];
    const notice = 'Automatic organization is temporarily unavailable. You can continue setting up Claude-Mem.';
    const saved = { goals: null, work: null, rules: [{ id: 'saved', text: 'Test the change.', quote: 'an earlier quote', quotedAt: '2026-10-01T00:00:00.000Z' }] };
    const html = app.renderReveal(agents, saved, { state: 'ok', step: null }, ['codex'], notice);
    expect(html).toContain(notice);
    expect(html).toContain('an earlier quote');
    expect(html).not.toContain('From 3 messages');
  });

  it('credits the results only to the tools that were uploaded', () => {
    const app = fixture();
    const agents = [
      { id: 'codex', label: 'Codex', detected: true, prompts: 3, canRunSetup: null, cannotRunReason: null },
      { id: 'claude-code', label: 'Claude Code', detected: true, prompts: 7, canRunSetup: null, cannotRunReason: null },
    ];
    const html = app.renderReveal(agents, { goals: null, work: null, rules: null }, { state: 'running', step: 'goals' }, ['codex']);
    expect(html).toContain('3 messages from Codex');
    expect(html).not.toContain('Claude Code');
  });

  it('renders hosted failures and preference failures as alerts in plain words, with the raw words under Details', () => {
    const app = fixture();
    const html = app.renderScan(scan({ phase: 'failed', percent: 40, error: 'Hosted extraction exceeded the upload limit.' }), { kind: 'unreachable', detail: 'Failed to fetch' });
    expect(html.match(/role="alert"/g)).toHaveLength(2);
    expect(html).toContain('The scan stopped.');
    expect(html).toContain('<pre>Hosted extraction exceeded the upload limit.</pre>');
    expect(html).toContain('Couldn’t save this choice.');
    expect(html).toContain('Can’t reach claude-mem on this computer.');
    expect(html).toContain('<pre>Failed to fetch</pre>');
  });

  it('shows the server message from a failed anonymous upload on the scan screen', async () => {
    const app = fixture();
    useNetwork(url => url === '/api/setup/state'
      ? Response.json({ status: 'pending', alreadyPro: false })
      : Response.json(scan({ phase: 'uploading', percent: 99, uploadedAgents: ['codex'] })));
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    await until(() => latest.scan.phase === 'uploading');
    expect(latest.scan.uploadedAgents).toEqual(['codex']);
    const message = 'Hosted setup failed (HTTP 503): The anonymous daily budget has been reached.';
    Stream.latest.send('setup-scan', scan({ phase: 'failed', error: message }));
    const stopped = app.renderScan(latest.scan);
    expect(stopped).toContain('role="alert"');
    expect(stopped).toContain(`<pre>${message}</pre>`);
    stop();
  });

  it('offers an explicit retry after a failed extraction and keeps a retry refusal visible', () => {
    const app = fixture();
    const failed = scan({ phase: 'failed', done: true, error: 'The anonymous daily budget has been reached.' });
    const html = app.renderScan(failed);
    expect(html).toContain('Try again');
    expect(html).toContain('The anonymous daily budget has been reached.');
    expect(app.renderScan(scan({ phase: 'uploading' }))).not.toContain('Try again');
    const retrying = app.renderScan(failed, null, true);
    expect(retrying).toContain('aria-busy="true"');
    expect(retrying).toContain('Starting again…');
    const refused = app.renderScan(failed, null, false, { kind: 'refused', detail: 'The setup service is unavailable.' });
    expect(refused).toContain('Couldn’t start the scan again.');
    expect(refused).toContain('<pre>The setup service is unavailable.</pre>');
  });

  it('does not repeat a failed extraction until requested, then applies retry progress and results', async () => {
    const app = fixture();
    const posts: unknown[] = [];
    useNetwork((url, init) => {
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false });
      if (init.method) {
        posts.push(JSON.parse(String(init.body)));
        return Response.json(scan({ phase: 'reading', improveProduct: false }));
      }
      return Response.json(scan({ phase: 'failed', done: true, improveProduct: false, error: 'Please try again.' }));
    });
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    await until(() => latest.scan.phase === 'failed');
    await settle();
    expect(posts).toEqual([]);
    await app.localSetupSource.retryScan();
    expect(posts).toEqual([{}]);
    expect(latest.scan).toMatchObject({ phase: 'reading', done: false, error: null, improveProduct: false });
    Stream.latest.send('setup-scan', scan({ phase: 'done', done: true, percent: 100, improveProduct: false }));
    expect(latest.scan.phase).toBe('done');
    stop();
  });

  it('preserves newer streamed progress if it arrives before the retry response and returns server refusals', async () => {
    const app = fixture();
    let refused = false;
    useNetwork((url, init) => {
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false });
      if (!init.method) return Response.json(scan({ phase: 'failed', done: true, error: 'Please try again.' }));
      if (refused) return Response.json({ error: 'The setup service is unavailable.' }, { status: 503 });
      Stream.latest.send('setup-scan', scan({ phase: 'uploading', percent: 99 }));
      return Response.json(scan({ phase: 'reading' }));
    });
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    await until(() => latest.scan.phase === 'failed');
    await app.localSetupSource.retryScan();
    expect(latest.scan.phase).toBe('uploading');
    refused = true;
    Stream.latest.send('setup-scan', scan({ phase: 'failed', done: true, error: 'Please try again.' }));
    await expect(app.localSetupSource.retryScan()).rejects.toThrow('The setup service is unavailable.');
    stop();
  });

  it('buffers early unchecking without delaying the scan, sends false, and still receives upload/results', async () => {
    const app = fixture();
    const initial = deferred<Response>();
    const calls: Array<{ url: string; body: any }> = [];
    useNetwork((url, init) => {
      calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false });
      if (url === '/api/setup/scan' && !init.method) return initial.promise;
      if (url === '/api/setup/scan/preferences') return Response.json({ error: 'The setup upload has already started.' }, { status: 409 });
      if (url === '/api/setup/scan') {
        // A newer event can beat the older start response; it must keep upload locked.
        Stream.latest.send('setup-scan', scan({ phase: 'uploading', percent: 99, improveProduct: false }));
        return Response.json(scan({ phase: 'reading', improveProduct: false }));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    const changed = app.localSetupSource.setImproveProduct(false);
    await settle();
    expect(calls.some((call) => call.url.endsWith('/preferences'))).toBe(false);
    initial.resolve(Response.json(scan()));
    await changed;
    expect(calls.find((call) => call.url === '/api/setup/scan' && call.body)?.body).toEqual({ improveProduct: false });
    expect(calls.some((call) => call.url.endsWith('/preferences'))).toBe(false);
    expect(latest.scan.phase).toBe('uploading');
    expect(latest.scan.improveProduct).toBe(false);
    Stream.latest.send('work-view', {
      humanRequests: [], agents: [], source: { connected: true }, goals: null, rules: [], story: null,
      setup: { extraction: { state: 'ok', step: null }, work: [{ groupId: 'g1', title: 'Ship the upload', platform: 'codex', lastActiveAt: null, progressPercent: null }] },
    });
    Stream.latest.send('setup-scan', scan({ phase: 'done', done: true, percent: 100, improveProduct: false }));
    expect(latest.scan.done).toBe(true);
    expect(latest.reveal.work[0].title).toBe('Ship the upload');
    expect(latest.scan.phase).toBe('done');
    stop();
  });

  it('keeps the latest early toggle in the scan body and never sends an older queued choice', async () => {
    const app = fixture();
    const initial = deferred<Response>();
    const bodies: any[] = [];
    useNetwork((url, init) => {
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false });
      if (!init.method) return initial.promise;
      bodies.push(JSON.parse(String(init.body)));
      return Response.json(scan({ phase: 'reading', improveProduct: true }));
    });
    const stop = app.localSetupSource.subscribe(() => {});
    const first = app.localSetupSource.setImproveProduct(false);
    const last = app.localSetupSource.setImproveProduct(true);
    await settle();
    expect(bodies).toEqual([]);
    initial.resolve(Response.json(scan()));
    await Promise.all([first, last]);
    expect(bodies).toEqual([{ improveProduct: true }]);
    stop();
  });

  it('sends an unchecked preference for an active scan without waiting for it before upload/results', async () => {
    const app = fixture();
    const preference = deferred<Response>();
    const bodies: any[] = [];
    useNetwork((url, init) => {
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false });
      if (url.endsWith('/preferences')) {
        bodies.push(JSON.parse(String(init.body)));
        return preference.promise;
      }
      return Response.json(scan({ phase: 'reading', improveProduct: true }));
    });
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    await until(() => latest.scan.phase === 'reading');
    const changed = app.localSetupSource.setImproveProduct(false);
    await until(() => bodies.length > 0);
    expect(bodies).toEqual([{ improveProduct: false }]);
    Stream.latest.send('setup-scan', scan({ phase: 'uploading', percent: 99, improveProduct: false }));
    Stream.latest.send('work-view', { humanRequests: [], agents: [], source: { connected: true }, goals: null, rules: [], story: null, setup: { extraction: { state: 'ok', step: null }, work: [] } });
    Stream.latest.send('setup-scan', scan({ phase: 'done', percent: 100, done: true, improveProduct: false }));
    expect(latest.scan.done).toBe(true);
    expect(latest.scan.improveProduct).toBe(false);
    expect(latest.extraction.state).toBe('ok');
    preference.resolve(Response.json(scan({ phase: 'reading', improveProduct: false })));
    await changed;
    expect(latest.scan.phase).toBe('done');
    stop();
  });

  it('ignores a stale initial GET after a newer scan event', async () => {
    const app = fixture();
    const initial = deferred<Response>();
    const posts: string[] = [];
    useNetwork((url, init) => {
      if (init.method) posts.push(url);
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false });
      return initial.promise;
    });
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    Stream.latest.send('setup-scan', scan({ phase: 'uploading', percent: 99, improveProduct: false }));
    initial.resolve(Response.json(scan()));
    await settle();
    expect(latest.scan.phase).toBe('uploading');
    expect(latest.scan.improveProduct).toBe(false);
    expect(posts).toEqual([]);
    stop();
  });

  it('does not start a scan after unsubscribe or overwrite streamed progress with a late request failure', async () => {
    for (const unsubscribe of [true, false]) {
      const app = fixture();
      const initial = deferred<Response>();
      const posts: string[] = [];
      useNetwork((url, init) => {
        if (init.method) posts.push(url);
        if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false });
        return initial.promise;
      });
      let latest: any;
      const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
      if (unsubscribe) { stop(); initial.resolve(Response.json(scan())); }
      else {
        Stream.latest.send('setup-scan', scan({ phase: 'uploading', percent: 99 }));
        initial.reject(new Error('Old GET failed'));
      }
      await settle();
      expect(posts).toEqual([]);
      expect(latest.scan.phase).toBe(unsubscribe ? 'idle' : 'uploading');
      stop();
    }
  });

  it('reports a failed preference save while leaving scan and results free to complete', async () => {
    const app = fixture();
    useNetwork((url) => {
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false });
      if (url.endsWith('/preferences')) return Response.json({ error: 'The setup upload has already started.' }, { status: 409 });
      return Response.json(scan({ phase: 'reading', improveProduct: true }));
    });
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    await until(() => latest.scan.phase === 'reading');
    await expect(app.localSetupSource.setImproveProduct(false)).rejects.toThrow('The setup upload has already started.');
    expect(latest.scan.phase).toBe('reading');
    expect(latest.scan.error).toBe(null);
    Stream.latest.send('setup-scan', scan({ phase: 'done', done: true, percent: 100 }));
    expect(latest.scan.done).toBe(true);
    stop();
  });
});
 

describe('setup failures in plain words', () => {
  const failureOf = async (app: any, attempt: () => Promise<unknown>) => {
    try { await attempt(); } catch (error) { return app.toSetupFailure(error); }
    throw new Error('Expected the request to fail');
  };

  it('tells a request that got no answer from one the worker refused, and never credits the worker with a page error', async () => {
    const app = fixture();
    useNetwork(() => { throw new TypeError('Failed to fetch'); });
    expect(await failureOf(app, () => app.localSetupSource.choose({ branch: 'go', memoryBilling: 'hosted' }))).toEqual({ kind: 'unreachable', detail: 'Failed to fetch' });
    useNetwork(() => Response.json({ error: 'The installer already applied the earlier choice.' }, { status: 409 }));
    expect(await failureOf(app, () => app.localSetupSource.choose({ branch: 'home', memoryBilling: 'existing' }))).toEqual({ kind: 'refused', detail: 'The installer already applied the earlier choice.' });
    // A refusal without a JSON reason still names the status, under Details.
    useNetwork(() => new Response('Bad gateway', { status: 502 }));
    expect(await failureOf(app, () => app.localSetupSource.checkout())).toEqual({ kind: 'refused', detail: 'The worker answered 502 for /api/setup/checkout.' });
    // An answer without a saved note is a refusal too.
    useNetwork(() => Response.json({ success: false, reason: 'Text is empty.' }));
    expect((await failureOf(app, () => app.localSetupSource.keepNote({ id: 'm1', title: 'T', body: 'B', project: 'p', agent: 'a', session: 's', date: '2026-10-21' }, 'text'))).kind).toBe('refused');
    // Nothing went out: a retry with no connection to the worker, or any other error of the page's own.
    const notConnected = await failureOf(app, () => app.localSetupSource.retryScan());
    expect(notConnected.kind).toBe('page');
    expect(notConnected.detail).toContain('not connected');
    expect(app.toSetupFailure(new Error('Cannot read properties of undefined'))).toEqual({ kind: 'page', detail: 'Cannot read properties of undefined' });
    expect(app.toSetupFailure(new app.SetupRequestError('unreachable', 'Load failed')).kind).toBe('unreachable');
  });

  it('keeps a first load that never reached the worker in connectionError after bounded retries, without falsely marking scan.phase failed or claiming installation', async () => {
    const app = fixture();
    expect(app.SETUP_LOOPBACK_RETRY_DELAYS_MS).toEqual([250, 750, 2000]);
    let scanGets = 0;
    let stateGets = 0;
    useNetwork((url) => {
      if (url === '/api/setup/scan') scanGets++;
      if (url === '/api/setup/state') stateGets++;
      throw new TypeError('Failed to fetch');
    });
    const source = app.createLocalSetupSource({ retryDelaysMs: [1, 1, 1], jitter: false });
    let latest: any;
    const stop = source.subscribe((data: any) => { latest = data; });
    await until(() => latest?.connectionError === 'Failed to fetch' && scanGets === 4 && stateGets === 4);
    expect(latest.connectionErrorKind).toBe('unreachable');
    // Frontend loopback blips stay in connectionError — never overwrite scan.phase to 'failed'.
    expect(latest.scan.phase).toBe('idle');
    expect(latest.scan.error).toBeNull();
    // 1 initial attempt + 3 retries = 4 attempts each.
    expect(scanGets).toBe(4);
    expect(stateGets).toBe(4);
    // The worker never said whether anything was installed (the step bar must not tick Tools on a guess).
    expect(latest.install).toBeUndefined();
    stop();
  });

  it('retries transient loopback errors on initial load and scan start, recovers cleanly, and never auto-retries upload=true consent', async () => {
    const app = fixture();
    let scanGetAttempts = 0;
    let scanPostAttempts = 0;
    let consentPostAttempts = 0;
    useNetwork((url, init) => {
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false, install: null });
      if (url === '/api/setup/scan' && !init.method) {
        scanGetAttempts++;
        if (scanGetAttempts < 3) throw new TypeError('Failed to fetch');
        return Response.json(scan());
      }
      if (url === '/api/setup/scan' && init.method === 'POST') {
        scanPostAttempts++;
        if (scanPostAttempts < 2) return new Response('Starting', { status: 503 });
        return Response.json(scan({ phase: 'reading', percent: 12 }));
      }
      if (url === '/api/setup/scan/consent' && init.method === 'POST') {
        consentPostAttempts++;
        throw new TypeError('Failed to fetch');
      }
      return Response.json({});
    });
    const source = app.createLocalSetupSource({ retryDelaysMs: [1, 1, 1], jitter: false });
    let latest: any;
    const stop = source.subscribe((data: any) => { latest = data; });
    await until(() => latest?.scan.phase === 'reading');
    expect(scanGetAttempts).toBe(3);
    expect(scanPostAttempts).toBe(2);
    expect(latest.connectionError).toBeNull();
    await expect(source.confirmUpload(true, ['claude-code'])).rejects.toThrow('Failed to fetch');
    // Consent upload=true is NEVER auto-retried on transient errors.
    expect(consentPostAttempts).toBe(1);
    stop();
  });

  it('surfaces an unreachable scan start in connectionError while marking a non-transient refusal as scan.phase failed', async () => {
    const app = fixture();
    useNetwork((url, init) => {
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false, install: null });
      if (url === '/api/setup/scan' && init.method === 'POST') throw new TypeError('Failed to fetch');
      return Response.json(scan());
    });
    const sourceUnreachable = app.createLocalSetupSource({ retryDelaysMs: [1, 1, 1], jitter: false });
    let latestUnreachable: any;
    const stop1 = sourceUnreachable.subscribe((data: any) => { latestUnreachable = data; });
    await until(() => latestUnreachable?.connectionError === 'Failed to fetch');
    expect(latestUnreachable.connectionErrorKind).toBe('unreachable');
    expect(latestUnreachable.scan.phase).toBe('idle');
    stop1();

    useNetwork((url, init) => {
      if (url === '/api/setup/state') return Response.json({ status: 'pending', alreadyPro: false, install: null });
      if (url === '/api/setup/scan' && init.method === 'POST') return Response.json({ error: 'The prompt scan is unavailable.' }, { status: 503 });
      return Response.json(scan());
    });
    const sourceRefused = app.createLocalSetupSource({ retryDelaysMs: [1, 1, 1], jitter: false });
    let latestRefused: any;
    const stop2 = sourceRefused.subscribe((data: any) => { latestRefused = data; });
    await until(() => latestRefused?.scan.phase === 'failed');
    expect(latestRefused.scan.errorKind).toBe('refused');
    expect(latestRefused.connectionError).toBeNull();
    expect(latestRefused.connectionErrorKind).toBeNull();
    stop2();
  });

  it('re-syncs scan and setup state when EventSource reconnects and clears connectionError', async () => {
    const app = fixture();
    let workerUp = false;
    let stateGets = 0;
    let scanGets = 0;
    useNetwork((url, init) => {
      if (!workerUp) throw new TypeError('Failed to fetch');
      if (url === '/api/setup/state') {
        stateGets++;
        return Response.json({ status: 'pending', alreadyPro: true, hasMcpToken: true, install: null });
      }
      if (url === '/api/setup/scan' && !init.method) {
        scanGets++;
        return Response.json(scan({ phase: 'done', done: true, percent: 100 }));
      }
      if (url === '/api/setup/remote-agents' && init.method === 'POST') {
        return Response.json({ results: [{ id: 'cursor', status: 'connected', path: '/tmp/mcp.json' }] });
      }
      return Response.json({});
    });
    const source = app.createLocalSetupSource({ retryDelaysMs: [1, 1, 1], jitter: false });
    let latest: any;
    const stop = source.subscribe((data: any) => { latest = data; });
    await until(() => latest?.connectionError === 'Failed to fetch');
    expect(latest.scan.phase).toBe('idle');

    // Worker comes back online and EventSource emits 'open' (reconnect).
    workerUp = true;
    Stream.latest.dispatchEvent(new Event('open'));
    await until(() => latest?.connectionError === null && latest?.scan.phase === 'done');
    expect(stateGets).toBeGreaterThanOrEqual(1);
    expect(scanGets).toBeGreaterThanOrEqual(1);
    expect(latest.hasMcpToken).toBe(true);
    expect(latest.teambrainSeat).toBe(false);

    // connectRemoteAgents posts cleanly to /api/setup/remote-agents and returns receipts.
    const receipts = await source.connectRemoteAgents!(['cursor']);
    expect(receipts).toEqual([{ id: 'cursor', status: 'connected', path: '/tmp/mcp.json' }]);
    stop();
  });

  it('offers Skip scan & choose plan on scan failures and transport errors, routing directly to choice', () => {
    const app = fixture();
    const skippedFlow = app.skipScanToChoice(app.initialFlowState(false));
    expect(skippedFlow.scanSkipped).toBe(true);
    expect(skippedFlow.revealContinued).toBe(true);
    expect(app.guardStep('choice', skippedFlow)).toBe('choice');

    const failedHtml = app.renderScan(scan({ phase: 'failed', error: 'Local scan error' }), null, false, null, null, false, {
      onSkipToChoice: () => {},
    });
    expect(failedHtml).toContain('Skip scan &amp; choose plan');

    const transportHtml = app.renderScan(scan({ phase: 'reading' }), null, false, null, null, false, {
      hasConnectionError: true,
      onReconnect: () => {},
      onSkipToChoice: () => {},
    });
    expect(transportHtml).toContain('Reconnect');
    expect(transportHtml).toContain('Skip scan &amp; choose plan');
  });

  it('shows the connection failure above the screen once: not again while the stopped scan says it', () => {
    const app = fixture();
    const failedScan = (error: string) => ({ ...app.EMPTY_SETUP_DATA.scan, phase: 'failed', error, errorKind: 'unreachable' });
    const data = (changes: object) => ({ ...app.EMPTY_SETUP_DATA, ...changes });
    expect(app.connectionFailureAbove(data({}), 'scan')).toBeNull();
    const firstLoad = data({ connectionError: 'Failed to fetch', connectionErrorKind: 'unreachable', scan: failedScan('Failed to fetch') });
    expect(app.connectionFailureAbove(firstLoad, 'scan')).toBeNull();
    // On any other screen, or once the scan stopped for its own reason, the page says it above the screen.
    expect(app.connectionFailureAbove(firstLoad, 'reveal')).toEqual({ kind: 'unreachable', detail: 'Failed to fetch' });
    const resumeRefused = data({ connectionError: 'Could not start setup.', connectionErrorKind: 'refused', scan: failedScan('The anonymous daily budget has been reached.') });
    expect(app.connectionFailureAbove(resumeRefused, 'scan')).toEqual({ kind: 'refused', detail: 'Could not start setup.' });
    const running = data({ connectionError: 'Could not start setup.', connectionErrorKind: 'refused', scan: { ...app.EMPTY_SETUP_DATA.scan, phase: 'reading' } });
    expect(app.connectionFailureAbove(running, 'scan')).toEqual({ kind: 'refused', detail: 'Could not start setup.' });
  });

  it('reports "<sent> of <total>" only when the worker sends both as real counts', async () => {
    const app = fixture();
    useNetwork((url) => url === '/api/setup/state' ? Response.json({ status: 'pending', alreadyPro: false }) : Response.json(scan({ phase: 'done', done: true })));
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    const run = { state: 'running', percent: 40, imported: 12, error: null };
    const progress = (frame: object) => { Stream.latest.send('setup-import', { ...run, ...frame }); return latest.historyImport; };
    expect(progress({ sent: 51, total: 128 })).toMatchObject({ percent: 40, sent: 51, total: 128 });
    // An older worker sends neither; a total of 0, a negative or a fractional count is no count at all.
    for (const frame of [{}, { sent: 0, total: 0 }, { sent: -1, total: 10 }, { sent: 1.5, total: 10 }, { sent: 5, total: '10' }, { sent: 5 }]) {
      const shown = progress(frame);
      expect(shown, JSON.stringify(frame)).not.toHaveProperty('sent');
      expect(shown, JSON.stringify(frame)).not.toHaveProperty('total');
    }
    expect(progress({ state: 'idle' })).toBeNull();
    expect(progress({ state: 'failed', error: 'cmem.ai refused the import (HTTP 503).', sent: 51, total: 128 })).toMatchObject({ error: 'cmem.ai refused the import (HTTP 503).', sent: 51, total: 128 });
    // The skipped count (what Finish Setup's receipt says the other memories were) is kept when it is a real count.
    expect(progress({ state: 'done', percent: 100, imported: 28, skipped: 100, sent: 128, total: 128 })).toMatchObject({ imported: 28, skipped: 100, sent: 128 });
    expect(progress({ state: 'done', percent: 100, imported: 0, skipped: 0, sent: 128, total: 128 })).toMatchObject({ skipped: 0 });
    for (const skipped of [undefined, -1, 1.5, '100']) expect(progress({ state: 'done', skipped }), String(skipped)).not.toHaveProperty('skipped');
    stop();
  });

  it('keeps a start\'s answer when a setup-state frame built before the start lands while the start is on its way', async () => {
    const app = fixture();
    const posts: string[] = [];
    let answerStart!: (response: Response) => void;
    const stopped = { state: 'stopped', percent: 78, imported: 100, error: null, sent: 100, total: 128, skipped: 0, unconfirmed: 28 };
    const setupState = { status: 'pending', alreadyPro: true, history: { projects: 3, sessions: 24, observations: 128 }, historyImport: stopped };
    useNetwork((url, init) => {
      if (init.method === 'POST') { posts.push(url); return new Promise<Response>((resolve) => { answerStart = resolve; }); }
      return url === '/api/setup/state' ? Response.json(setupState) : Response.json(scan({ phase: 'done', done: true }));
    });
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    await until(() => latest.historyImport?.state === 'stopped');
    // The person's Continue is on its way.
    const starting = app.localSetupSource.startHistoryImport();
    await until(() => posts.length === 1);
    expect(posts).toEqual(['/api/setup/import']);
    // A setup-state frame the worker built before it took the start (another setup write): it still has the stopped run.
    Stream.latest.send('setup-state', setupState);
    // The start's answer, the new run, comes before the event stream's first frame about it.
    answerStart(Response.json({ state: 'running', percent: 0, imported: 0, error: null, sent: 0, total: 128, skipped: 0, unconfirmed: 0 }, { status: 202 }));
    await starting;
    // The page knows the upload runs, so its import screen stays up instead of going back to Finish Setup.
    expect(latest.historyImport).toMatchObject({ state: 'running', sent: 0, total: 128 });
    stop();
  });

  it('sends the 98% Continue to the worker and shows its finished scan', async () => {
    const app = fixture();
    const organizing = scan({ phase: 'organizing', percent: 98, agents: [] });
    const done = { ...organizing, phase: 'done', done: true, percent: 100 };
    const posts: string[] = [];
    useNetwork((url, init) => {
      if (url === '/api/setup/scan/continue') { posts.push(url); return Response.json(done); }
      if (url === '/api/setup/scan' && init.method === 'POST') return Response.json(organizing);
      return url === '/api/setup/state' ? Response.json({ status: 'pending', alreadyPro: false }) : Response.json(organizing);
    });
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    await until(() => latest?.scan.phase === 'organizing');
    await app.localSetupSource.continueScan();
    expect(posts).toEqual(['/api/setup/scan/continue']);
    // The answer is what makes scanComplete true, so the page can leave the scan on the same click.
    expect(latest.scan).toMatchObject({ phase: 'done', done: true, percent: 100 });
    stop();
  });

  it('starts nothing again after a Stop when the event stream reconnects or the worker restarts', async () => {
    const app = fixture();
    const posts: Array<{ url: string; body: unknown }> = [];
    const run = { state: 'running', percent: 78, imported: 100, error: null, sent: 100, total: 128, skipped: 0, unconfirmed: 0 };
    const stopped = { ...run, state: 'stopped', unconfirmed: 28 };
    const setupState = (historyImport: object) => ({ status: 'pending', alreadyPro: true, history: { projects: 3, sessions: 24, observations: 128 }, historyImport });
    useNetwork((url, init) => {
      if (init.method === 'POST') { posts.push({ url, body: JSON.parse(String(init.body)) }); return Response.json(stopped); }
      return url === '/api/setup/state' ? Response.json(setupState(run)) : Response.json(scan({ phase: 'done', done: true }));
    });
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    await until(() => latest.historyImport?.state === 'running');
    await app.localSetupSource.stopHistoryImport();
    expect(latest.historyImport).toMatchObject({ state: 'stopped', unconfirmed: 28 });
    // A reconnect: a new connection's first words are where setup stands (WorkViewRoutes.ts `events`), the stopped run.
    Stream.latest.send('setup-scan', scan({ phase: 'done', done: true }));
    Stream.latest.send('setup-state', setupState(stopped));
    expect(latest.historyImport).toMatchObject({ state: 'stopped' });
    // A restarted worker has no run at all.
    Stream.latest.send('setup-state', setupState({ state: 'idle', percent: 0, imported: 0, error: null, sent: 0, total: 0, skipped: 0, unconfirmed: 0 }));
    expect(latest.historyImport).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The one request the page sent is the person's Stop.
    expect(posts).toEqual([{ url: '/api/setup/import/stop', body: {} }]);
    stop();
  });

  it('stops the upload with its own request and shows the stopped run at once, never an older word over a newer one', async () => {
    const app = fixture();
    const posts: Array<{ url: string; body: unknown }> = [];
    const answers: Record<string, ReturnType<typeof deferred<Response>>> = {};
    useNetwork((url, init) => {
      if (init.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        answers[url] = deferred<Response>();
        return answers[url].promise;
      }
      return url === '/api/setup/state' ? Response.json({ status: 'pending', alreadyPro: false }) : Response.json(scan({ phase: 'done', done: true }));
    });
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    // The page's first load is in (a person presses Stop long after it).
    await until(() => latest.scan.phase === 'done');
    const run = { state: 'running', percent: 40, imported: 51, error: null, sent: 51, total: 128, unconfirmed: 0 };
    Stream.latest.send('setup-import', run);
    expect(latest.historyImport).toMatchObject({ state: 'running', sent: 51 });
    expect(latest.historyImport).not.toHaveProperty('unconfirmed');

    // The stop's answer arrives before the event stream says anything: the page shows it from the answer.
    const stopping = app.localSetupSource.stopHistoryImport();
    await until(() => posts.length === 1);
    expect(posts).toEqual([{ url: '/api/setup/import/stop', body: {} }]);
    answers['/api/setup/import/stop'].resolve(Response.json({ ...run, state: 'stopped', unconfirmed: 77 }));
    await stopping;
    expect(latest.historyImport).toEqual({ state: 'stopped', percent: 40, imported: 51, error: null, sent: 51, total: 128, unconfirmed: 77 });

    // An answer that comes after a newer frame is older than that frame: the frame stays.
    const starting = app.localSetupSource.startHistoryImport();
    await until(() => posts.length === 2);
    Stream.latest.send('setup-import', { ...run, sent: 0, percent: 0, imported: 0 });
    answers['/api/setup/import'].resolve(Response.json({ ...run, state: 'stopped', unconfirmed: 77 }));
    await starting;
    expect(posts[1]).toEqual({ url: '/api/setup/import', body: {} });
    expect(latest.historyImport).toMatchObject({ state: 'running', sent: 0 });

    // A refused stop throws for the page to show, and changes nothing.
    const refused = app.localSetupSource.stopHistoryImport();
    await until(() => posts.length === 3);
    answers['/api/setup/import/stop'].resolve(Response.json({ error: 'No import is running, so there is nothing to stop.' }, { status: 409 }));
    expect(await refused.then(() => null, (error: unknown) => app.toSetupFailure(error))).toEqual({ kind: 'refused', detail: 'No import is running, so there is nothing to stop.' });
    expect(latest.historyImport).toMatchObject({ state: 'running', sent: 0 });

    // A failed run keeps its structured refusal status and message, while non-failed runs drop them.
    Stream.latest.send('setup-import', { ...run, state: 'failed', error: 'cmem.ai refused the import (HTTP 402: Your CMEM Pro subscription has ended.).', errorStatus: 402, errorMessage: 'Your CMEM Pro subscription has ended.' });
    expect(latest.historyImport).toEqual({
      state: 'failed',
      percent: 40,
      imported: 51,
      error: 'cmem.ai refused the import (HTTP 402: Your CMEM Pro subscription has ended.).',
      errorStatus: 402,
      errorMessage: 'Your CMEM Pro subscription has ended.',
      sent: 51,
      total: 128,
    });

    // A state this page has no words for (a newer worker's) is not shown as anything, so it is never called running.
    Stream.latest.send('setup-import', { ...run, state: 'paused' });
    expect(latest.historyImport).toBeNull();
    stop();
  });

  it('says the scan was skipped only when the person skipped it and nothing came back', () => {
    const app = fixture();
    const agents = [{ id: 'codex', label: 'Codex', detected: true, prompts: 3, canRunSetup: null, cannotRunReason: null }];
    const nothing = { goals: null, work: null, rules: null, focusAreas: null, requests: [] };
    const skipped = app.renderReveal(agents, nothing, null, null, null, true);
    expect(skipped).toContain('Your agents can build memory as you work.');
    expect(skipped).toContain('Start with your next session');
    // Results from an earlier run still show after a skip, and the page does not call them skipped.
    const earlier = app.renderReveal(agents, { ...nothing, focusAreas: app.SAMPLE_FOCUS_AREAS, requests: app.SAMPLE_REQUESTS }, null, null, null, true);
    expect(earlier).not.toContain('Your agents can build memory as you work.');
    expect(earlier).toContain('Your focus areas');
    expect(app.renderReveal(agents, nothing, { state: 'running', step: 'goals' }, ['codex'])).not.toContain('Your agents can build memory as you work.');
  });
});

// The page reads the device code from the origin-guarded route each time a setup-state frame says one waits
// (setup-data.ts readDeviceCode): the newest read wins, a 404 takes the code away, and frames keep the shown code.
describe('setup page device code', () => {
  const waitingFrame = { status: 'pending', alreadyPro: false, checkout: { state: 'waiting', error: null, deviceCodeWaiting: true } };
  function codeNetwork() {
    const reads: Array<ReturnType<typeof deferred<Response>>> = [];
    useNetwork((url) => {
      if (url === '/api/setup/checkout/device-code') { const read = deferred<Response>(); reads.push(read); return read.promise; }
      // The initial reads stay unanswered, so only the frames below drive the setup state.
      return new Promise<Response>(() => {});
    });
    return reads;
  }

  it('keeps the shown code between frames until the next read answers', async () => {
    const app = fixture();
    const reads = codeNetwork();
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    Stream.latest.send('setup-state', waitingFrame);
    await until(() => reads.length === 1);
    reads[0].resolve(Response.json({ userCode: 'K7QM-4XPT', expiresAt: '2099-01-01T00:00:00.000Z' }));
    await until(() => latest.checkout?.userCode === 'K7QM-4XPT');
    expect(latest.checkout.expiresAt).toBe('2099-01-01T00:00:00.000Z');
    Stream.latest.send('setup-state', waitingFrame);
    await until(() => reads.length === 2);
    expect(latest.checkout).toMatchObject({ state: 'waiting', userCode: 'K7QM-4XPT', expiresAt: '2099-01-01T00:00:00.000Z' });
    stop();
  });

  it('discards a late answer to an older read', async () => {
    const app = fixture();
    const reads = codeNetwork();
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    Stream.latest.send('setup-state', waitingFrame);
    Stream.latest.send('setup-state', waitingFrame);
    await until(() => reads.length === 2);
    reads[1].resolve(Response.json({ userCode: 'CCCC-DDDD', expiresAt: null }));
    await until(() => latest.checkout?.userCode === 'CCCC-DDDD');
    reads[0].resolve(Response.json({ userCode: 'AAAA-BBBB', expiresAt: null }));
    await settle();
    await settle();
    expect(latest.checkout.userCode).toBe('CCCC-DDDD');
    stop();
  });

  it('takes the code away only when the route answers that none waits, and keeps it on any other failure', async () => {
    const app = fixture();
    const reads = codeNetwork();
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    Stream.latest.send('setup-state', waitingFrame);
    await until(() => reads.length === 1);
    reads[0].resolve(Response.json({ userCode: 'K7QM-4XPT', expiresAt: null }));
    await until(() => latest.checkout?.userCode === 'K7QM-4XPT');
    Stream.latest.send('setup-state', waitingFrame);
    await until(() => reads.length === 2);
    reads[1].reject(new TypeError('Failed to fetch'));
    await settle();
    await settle();
    expect(latest.checkout.userCode).toBe('K7QM-4XPT');
    // Any other refusal (a 500 or 403) keeps the shown code too; only a 404 says none waits.
    Stream.latest.send('setup-state', waitingFrame);
    await until(() => reads.length === 3);
    reads[2].resolve(Response.json({ error: 'Something broke.' }, { status: 500 }));
    await settle();
    await settle();
    expect(latest.checkout.userCode).toBe('K7QM-4XPT');
    Stream.latest.send('setup-state', waitingFrame);
    await until(() => reads.length === 4);
    reads[3].resolve(Response.json({ error: 'No device code is waiting.' }, { status: 404 }));
    await until(() => latest.checkout?.userCode === null);
    expect(latest.checkout).toMatchObject({ state: 'waiting', userCode: null, expiresAt: null });
    stop();
  });

  it('tries the read again while the checkout waits and no code is shown yet', async () => {
    const app = fixture();
    const reads = codeNetwork();
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    Stream.latest.send('setup-state', waitingFrame);
    await until(() => reads.length === 1);
    reads[0].reject(new TypeError('Failed to fetch'));
    // No new frame arrives; the page asks again on its own after a short wait.
    const deadline = Date.now() + 5000;
    while (reads.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads.length).toBe(2);
    reads[1].resolve(Response.json({ userCode: 'K7QM-4XPT', expiresAt: null }));
    await until(() => latest.checkout?.userCode === 'K7QM-4XPT');
    stop();
  }, 10_000);

  it('keeps the closed reason a checkout failed for, which setup telemetry sends', async () => {
    const app = fixture();
    codeNetwork();
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => { latest = data; });
    Stream.latest.send('setup-state', { status: 'pending', alreadyPro: false, checkout: { state: 'failed', error: 'Checkout did not finish.', failure: 'timed_out' } });
    await until(() => latest?.checkout?.state === 'failed');
    expect(latest.checkout.failure).toBe('timed_out');
    Stream.latest.send('setup-state', { status: 'pending', alreadyPro: false, checkout: { state: 'requested', error: null } });
    await until(() => latest.checkout?.state === 'requested');
    expect(latest.checkout.failure).toBeUndefined();
    stop();
  });

  it('keeps asking however many reads fail, until the checkout no longer waits', async () => {
    const app = fixture();
    const reads = codeNetwork();
    const stop = app.localSetupSource.subscribe(() => {});
    // The page's wait between tries runs at once here, so the test does not sit through each one.
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((run: () => void, ms?: number) => realSetTimeout(run, ms && ms >= 1000 ? 0 : ms)) as typeof setTimeout;
    try {
      Stream.latest.send('setup-state', waitingFrame);
      // More failed reads than any small count of tries would allow: the page still asks again.
      for (let failed = 0; failed < 8; failed++) {
        await until(() => reads.length === failed + 1);
        reads[failed].reject(new TypeError('Failed to fetch'));
      }
      await until(() => reads.length === 9);
      // The checkout stopped waiting (the installer reported it failed): the failed read is not tried again.
      Stream.latest.send('setup-state', { status: 'pending', alreadyPro: false, checkout: { state: 'failed', error: 'Checkout did not finish.' } });
      reads[8].reject(new TypeError('Failed to fetch'));
      await new Promise((resolve) => realSetTimeout(resolve, 100));
      expect(reads.length).toBe(9);
    } finally {
      globalThis.setTimeout = realSetTimeout;
      stop();
    }
  });

  it('keeps the visible device code and live pairing url intact across a Reopen (waiting -> requested -> waiting)', async () => {
    const app = fixture();
    const reads = codeNetwork();
    const liveUrl = 'https://cmem.ai/api/pro/trial/claim?pairing=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&product=cloud_sync&offer=cloud_sync_monthly';
    const seenCodes: Array<string | null | undefined> = [];
    let latest: any;
    const stop = app.localSetupSource.subscribe((data: any) => {
      latest = data;
      if (data.checkout) seenCodes.push(data.checkout.userCode);
    });
    Stream.latest.send('setup-state', {
      status: 'pending', alreadyPro: false,
      checkout: { state: 'waiting', error: null, deviceCodeWaiting: true, url: liveUrl },
    });
    await until(() => reads.length === 1);
    reads[0].resolve(Response.json({ userCode: 'K7QM-4XPT', expiresAt: null }));
    await until(() => latest.checkout?.userCode === 'K7QM-4XPT');
    expect(latest.checkout.url).toBe(liveUrl);
    seenCodes.length = 0;

    // Reopen transitions state to 'requested' with deviceCodeWaiting: true and the same url: userCode must never drop!
    Stream.latest.send('setup-state', {
      status: 'pending', alreadyPro: false,
      checkout: { state: 'requested', error: null, deviceCodeWaiting: true, url: liveUrl },
    });
    expect(latest.checkout).toMatchObject({ state: 'requested', userCode: 'K7QM-4XPT', url: liveUrl });
    await until(() => reads.length === 2);
    reads[1].resolve(Response.json({ userCode: 'K7QM-4XPT', expiresAt: null }));
    await settle();
    Stream.latest.send('setup-state', {
      status: 'pending', alreadyPro: false,
      checkout: { state: 'waiting', error: null, deviceCodeWaiting: true, url: liveUrl },
    });
    await until(() => reads.length === 3);
    reads[2].resolve(Response.json({ userCode: 'K7QM-4XPT', expiresAt: null }));
    await settle();
    expect(seenCodes.every(code => code === 'K7QM-4XPT')).toBe(true);
    stop();
  });
});

describe('Finish Setup Wave 2B cards', () => {
  const navyButtons = (html: string) => html.match(/<button[^>]*class="[^"]*\bprimary\b[^"]*"[^>]*>/g) ?? [];

  it('renders pre-checked coding agent auto-connect card for personal Cloud Sync with live receipts and fallback only on failure/jsonc', () => {
    const app = fixture();
    const detected = [
      { id: 'claude-code', name: 'Claude Code' },
      { id: 'cursor', name: 'Cursor' },
      { id: 'copilot-vscode', name: 'Copilot in VS Code' },
    ];
    const html = app.renderFinishSetup({
      branch: 'go',
      hasMcpToken: true,
      teambrainSeat: false,
      detectedCodingAgents: detected,
      onConnectRemoteAgents: () => {},
      remoteConnectResults: [
        { id: 'claude-code', status: 'connected', path: '/Users/me/.claude.json' },
        { id: 'cursor', status: 'updated', path: '/Users/me/.cursor/mcp.json' },
        {
          id: 'copilot-vscode',
          status: 'skipped_jsonc',
          reason: 'Contains comments',
          fallbackCommand: 'code --add-mcp https://cmem.ai/api/mcp',
        },
      ],
    });
    expect(html).toContain('Connect all detected coding agents (3 found)');
    expect(html).toContain('Claude Code');
    expect(html).toContain('Cursor');
    expect(html).toContain('Copilot in VS Code');
    expect(html).toContain('Connected');
    expect(html).toContain('Updated');
    // Fallback command appears ONLY for skipped_jsonc / failed, never for connected/updated.
    expect(html).toContain('code --add-mcp https://cmem.ai/api/mcp');
    expect(html).not.toContain('claude mcp add');
    // Clean single Cloud AI card replacing collapsed accordions.
    expect(html).toContain('Connect Claude.ai &amp; ChatGPT');
    expect(html).toContain('https://cmem.ai/connect?from=finish_setup');
    expect(html).not.toContain('<details');
    // Never leak tokens and preserve at most 1 navy primary button.
    expect(html).not.toContain('cm_pro_');
    expect(navyButtons(html).length).toBeLessThanOrEqual(1);
    // Because copilot-vscode had skipped_jsonc, Connect now stays visible for retry.
    expect(html).toContain('Connect now');

    // When all checked detected agents are connected, Connect now disappears (true 0-click).
    const allConnectedHtml = app.renderFinishSetup({
      branch: 'go',
      hasMcpToken: true,
      teambrainSeat: false,
      detectedCodingAgents: detected.slice(0, 2),
      onConnectRemoteAgents: () => {},
      remoteConnectResults: [
        { id: 'claude-code', status: 'connected', path: '/Users/me/.claude.json' },
        { id: 'cursor', status: 'updated', path: '/Users/me/.cursor/mcp.json' },
      ],
    });
    expect(allConnectedHtml).not.toContain('Connect now');
    expect(allConnectedHtml).toContain('Connected');
    expect(allConnectedHtml).toContain('Updated');
  });

  it('hides auto-connect card for TeamBrain seats and links to TeamBrain OAuth connect', () => {
    const app = fixture();
    const html = app.renderFinishSetup({
      branch: 'go',
      hasMcpToken: false,
      teambrainSeat: true,
      detectedCodingAgents: [{ id: 'cursor', name: 'Cursor' }],
      selectedRemoteAgents: ['cursor'],
    });
    expect(html).not.toContain('Connect all detected coding agents');
    expect(html).toContain('TeamBrain seats connect via OAuth');
    expect(html).toContain('https://cmem.ai/teambrain/connect');
    expect(html).toContain('https://cmem.ai/connect?from=finish_setup');
    expect(navyButtons(html).length).toBeLessThanOrEqual(1);
  });
});
