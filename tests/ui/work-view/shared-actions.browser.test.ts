import { expect, it } from 'bun:test';
import {
  FIXTURE_PAGE_HTML, UNTHROTTLED_TIMER_FLAGS, chromeExecutablePath, compileBrowserFixture,
  failOnCiWithoutChrome, htmlResponse, launchChrome, scriptResponse, withTimeout, type OwnedChrome,
} from '../../helpers/chrome-devtools';
import { requestPart } from '../../helpers/request-parts';

/** The door this file opens, from the one list (live/request-page.ts REQUEST_PARTS). */
const DELIVERABLES = requestPart('deliverables');

failOnCiWithoutChrome('CI requires Chrome or Chromium for the shared action regression.');

(chromeExecutablePath ? it : it.skip)('renders origin-only files and actionable conflicts, sends clicked versions, and reports queued saves', async () => {
  const bundle = compileBrowserFixture(`
    import React from './src/ui/my-work/node_modules/react';
    import { createRoot } from './src/ui/my-work/node_modules/react-dom/client';
    import { RequestPage } from './src/ui/my-work/src/pages/request';
    import { TooltipProvider } from './src/ui/my-work/src/components/ui/tooltip';
    import { sampleSource } from './src/ui/my-work/src/live/sample-source';
    import { useStore } from './src/ui/my-work/src/store';
    window.React = React;
    const report = value => fetch('/result', { method: 'POST', body: JSON.stringify(value) });
    const until = async predicate => {
      const deadline = Date.now() + 7000;
      while (!predicate()) { if (Date.now() > deadline) throw new Error('Shared action fixture timed out: ' + document.body.textContent); await new Promise(resolve => setTimeout(resolve, 10)); }
    };
    (async () => {
      try {
        const base = await sampleSource.loadWorkModel();
        let model = { ...base, sourceKind: 'cloud', requests: [{ ...base.requests[0], title: 'Shared request', state: 'needs-check', checkedAt: undefined,
          contentFingerprint: 'evidence-read', review: { mode: 'shared', hash: 'review-read', available: true, conflict: true },
          workProduct: [{ kind: 'Doc', label: 'origin-report.pdf', availability: 'origin-only' }, { kind: 'PR', label: 'Published PR', href: 'https://github.com/example/repo/pull/1' }],
          suggestion: { conversationKey: 'conversation-read', requestId: 'group-read', requestTitle: 'Related request', evidence: 'Same feature', expectedSuggestionHash: 'suggestion-read', sharedConflict: true } }] };
        let reviewArgs, reviewCalls = 0;
        const suggestionCalls = [];
        const source = { ...sampleSource, sourceKind: 'cloud', loadWorkModel: async () => model,
          setRequestChecked: async (...args) => { reviewCalls++; reviewArgs ??= args; model = { ...model, requests: [{ ...model.requests[0], state: reviewCalls === 1 ? 'your-move' : 'needs-check', checkedAt: reviewCalls === 1 ? 'now' : undefined, contentFingerprint: reviewCalls === 1 ? 'evidence-read' : 'new-evidence', review: { mode: 'shared', hash: 'new-review', available: true, pending: true, conflict: reviewCalls === 3 } }] }; return { outcome: 'saved', model, save: { scope: 'shared', state: 'queued' } }; },
          answerRequestSuggestion: async (...args) => { suggestionCalls.push(args); if (suggestionCalls.length === 2) model = { ...model, requests: [{ ...model.requests[0], suggestion: { ...model.requests[0].suggestion, sharedConflict: false } }] }; return { model, save: { scope: 'shared', state: 'queued', ...(suggestionCalls.length === 2 ? { localMaterialization: 'pending' } : {}) } }; } };
        const stop = useStore.getState().startWorkSource(source);
        // The request's page is open (design pass Phase 9), so its doors lead to their own pages.
        useStore.getState().openRequestPage(model.requests[0]);
        function Fixture() {
          const load = useStore(state => state.work.load);
          return load.state === 'loaded' ? <TooltipProvider><RequestPage request={load.model.requests[0]} /></TooltipProvider> : null;
        }
        createRoot(document.getElementById('root')).render(<Fixture />);
        // Deliverables is one of the request's doors: its page lists the files.
        await until(() => document.querySelector('[data-request-door=${JSON.stringify(DELIVERABLES)}]'));
        document.querySelector('[data-request-door=${JSON.stringify(DELIVERABLES)}]').click();
        await until(() => document.body.textContent.includes('origin-report.pdf'));
        const file = [...document.querySelectorAll('span')].find(node => node.textContent === 'origin-report.pdf');
        const originHasNoLink = !file.closest('a');
        const publicLink = [...document.querySelectorAll('a')].find(node => node.textContent.includes('Published PR'))?.getAttribute('href');
        const originalComputerShown = document.body.textContent.includes('check the original computer');
        // Back to the request, where its decisions are.
        history.back();
        await until(() => document.querySelector('[data-request-part="request"]'));
        // A save button lays every state's label in one place and shows one (aceternity/stateful-button.tsx): read that one.
        const shownLabel = button => button.querySelector('[data-stateful-label]:not(.invisible)')?.textContent ?? button.textContent;
        const findButton = label => [...document.querySelectorAll('button')].find(button => shownLabel(button) === label);
        // A button that waits keeps focus and says so with aria-disabled (G16), not native disabled: either one means it waits.
        const waits = button => button.disabled || button.getAttribute('aria-disabled') === 'true';
        const conflictsActionable = !waits(findButton('Mark checked')) && !waits(findButton('Keep unchecked')) && !waits(findButton('Join that request'));
        const conflictGuidanceShown = document.body.textContent.includes('Read this suggestion, then choose again to resolve them.');
        findButton('Mark checked').click();
        await until(() => document.body.textContent.includes('waiting to sync to your other viewers'));
        findButton('Keep separate').click();
        await until(() => document.body.textContent.includes('Your decision was saved here, but grouping decisions still conflict. Read this suggestion and choose again. The saved decision is waiting to sync.'));
        const suggestionConflictReceiptExplained = !document.body.textContent.includes('Kept these requests separate.');
        // Joining asks once more (the worker cannot undo a join): the question shows only after "Join that request".
        const joinAskedFirst = findButton('Join').closest('[hidden]') !== null;
        findButton('Join that request').click();
        await until(() => findButton('Join').closest('[hidden]') === null);
        findButton('Join').click();
        await until(() => document.body.textContent.includes('Joined the request. Saved here; waiting to sync to your other viewers.'));
        const pendingLocalCopyExplained = document.body.textContent.includes("This viewer's local work copy is still updating.");
        const falseSyncClaim = document.body.textContent.includes('Checked locally.') || document.body.textContent.includes('Checks do not sync');
        findButton('Undo').click();
        await until(() => document.body.textContent.includes('The current work changed; review it again.'));
        const lateReceiptExplained = !!findButton('Mark checked');
        findButton('Mark checked').click();
        await until(() => document.body.textContent.includes('Your review decision was saved here, but your viewers still have conflicting decisions. Read this version and choose again. The saved decision is waiting to sync.'));
        const reviewConflictReceiptExplained = !document.body.textContent.includes('Checked for this shared version.');
        stop();
        await report({ originHasNoLink, publicLink, originalComputerShown, conflictsActionable, conflictGuidanceShown, reviewArgs, suggestionCalls, suggestionConflictReceiptExplained, joinAskedFirst, reviewConflictReceiptExplained, pendingLocalCopyExplained, falseSyncClaim, lateReceiptExplained });
      } catch (error) { await report({ error: String(error) }); }
    })();
  `);
  let report!: (value: unknown) => void;
  const result = new Promise<unknown>(resolve => { report = resolve; });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/') return htmlResponse(FIXTURE_PAGE_HTML);
    if (path === '/fixture.js') return scriptResponse(bundle);
    if (path === '/result') { report(await request.json()); return new Response('received'); }
    return new Response('not found', { status: 404 });
  } });
  let chrome: OwnedChrome | undefined;
  try {
    chrome = launchChrome(server.url.href, { profilePrefix: 'claude-mem-shared-actions-', extraFlags: UNTHROTTLED_TIMER_FLAGS });
    expect(await withTimeout(result, 30000, 'Shared action browser did not report')).toEqual({
      originHasNoLink: true, publicLink: 'https://github.com/example/repo/pull/1', originalComputerShown: true, conflictsActionable: true, conflictGuidanceShown: true,
      reviewArgs: ['r1', 'evidence-read', true, 'review-read'],
      suggestionCalls: [
        [{ conversationKey: 'conversation-read', requestId: 'group-read', requestTitle: 'Related request', evidence: 'Same feature', expectedSuggestionHash: 'suggestion-read', sharedConflict: true }, 'not-this'],
        [{ conversationKey: 'conversation-read', requestId: 'group-read', requestTitle: 'Related request', evidence: 'Same feature', expectedSuggestionHash: 'suggestion-read', sharedConflict: true }, 'join'],
      ],
      suggestionConflictReceiptExplained: true, joinAskedFirst: true, reviewConflictReceiptExplained: true, pendingLocalCopyExplained: true,
      falseSyncClaim: false, lateReceiptExplained: true,
    });
  } finally { await chrome?.close(); server.stop(true); }
}, 60000);
