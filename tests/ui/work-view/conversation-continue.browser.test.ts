import { expect, it } from 'bun:test';
import {
  FIXTURE_PAGE_HTML, UNTHROTTLED_TIMER_FLAGS, chromeExecutablePath, compileBrowserFixture,
  failOnCiWithoutChrome, htmlResponse, launchChrome, scriptResponse, withTimeout, type OwnedChrome,
} from '../../helpers/chrome-devtools';

failOnCiWithoutChrome('CI requires Chrome or Chromium for the conversation row retry regression.');

// The conversation row in a real page, with a data source whose every read the fixture answers by hand: the first read
// fails, "Try again" is pressed and its read never answers, it is pressed again and that read fails too, and the next read
// brings the conversation back. A failed read says so in plain words, with the raw reason folded under Details (G17,
// fix round M1); the reason is read there, Details open. Once the box shows, Send stays outlined until words are typed
// (L1: this export mounts one box under each row, so a list of them is not a column of orange).
(chromeExecutablePath ? it : it.skip)('keeps a failed read\'s reason and "Try again" until a read answers and recovers a lost Send acknowledgement', async () => {
  const bundle = compileBrowserFixture(`
    import React from './src/ui/my-work/node_modules/react';
    import { createRoot } from './src/ui/my-work/node_modules/react-dom/client';
    import { ConversationContinue } from './src/ui/my-work/src/components/conversation-continue';
    import { createLocalSource } from './src/ui/my-work/src/live/local-source';
    import { sampleSource } from './src/ui/my-work/src/live/sample-source';
    import { useStore } from './src/ui/my-work/src/store';
    // The shared fixture compiler uses classic JSX; the app's Vite build uses automatic JSX.
    window.React = React;
    window.addEventListener('error', event => fetch('/result', { method: 'POST', body: JSON.stringify({ error: event.message }) }));
    let phase = 'initial';
    async function until(test) {
      const end = Date.now() + 7000;
      while (!test()) {
        if (Date.now() > end) throw new Error('Conversation row fixture did not settle (' + phase + '): ' + document.body.textContent);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    const text = () => document.body.textContent;
    const tryAgainButton = () => [...document.querySelectorAll('button')].find(button => button.getAttribute('aria-describedby'));
    /** The label the button shows: of labels laid in one place (LabelsInOnePlace), the one not made invisible; else its text. */
    const shownLabel = () => {
      const button = tryAgainButton();
      if (!button) return null;
      const labelsInOnePlace = [...button.querySelectorAll('span > span')];
      if (labelsInOnePlace.length === 0) return button.textContent;
      return labelsInOnePlace.find(label => !label.classList.contains('invisible'))?.textContent ?? null;
    };
    (async () => {
      try {
        const reads = [];
        const sends = [];
        let notify;
        const sendScope = 'a'.repeat(64);
        const source = { ...sampleSource, sourceKind: 'local',
          loadConversationContinuation: () => new Promise((resolve, reject) => { reads.push({ resolve, reject }); }),
          continueConversation: (platform, conversationSessionId, ownerMessage, send) => new Promise((resolve, reject) => {
            sends.push({ platform, conversationSessionId, ownerMessage, send, resolve, reject });
            if (sends.length <= 2) reject(new Error('ACKNOWLEDGEMENT_LOST'));
          }),
          stopConversationContinuation: () => Promise.reject(new Error('No turn runs here.')),
          subscribeToConversationContinuations: (listener) => { notify = listener; return () => {}; },
        };
        const stop = useStore.getState().startWorkSource(source);
        createRoot(document.getElementById('root')).render(
          <ConversationContinue platform="claude" conversationSessionId="0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d" toolName="Claude Code" conversationTitle="Fix the login flow" />,
        );
        await until(() => reads.length === 1);
        reads[0].reject(new Error('FIRST_READ_FAILED'));
        phase = 'first-failure';
        await until(() => text().includes('Could not read this conversation.') && shownLabel() === 'Try again');
        const reasonFolded = !text().includes('FIRST_READ_FAILED');
        [...document.querySelectorAll('[data-slot="collapsible-fold-trigger"]')].find(row => row.textContent === 'Details').click();
        phase = 'details-opened';
        await until(() => text().includes('FIRST_READ_FAILED'));

        tryAgainButton().click();
        phase = 'trying-again';
        await until(() => reads.length === 2 && shownLabel() === 'Trying again…');
        const whileTryingAgain = { reason: text().includes('FIRST_READ_FAILED'), button: shownLabel() };

        // The second read never answers. The button can still be pressed, and asks for a newer read.
        tryAgainButton().click();
        phase = 'pressed-again';
        await until(() => reads.length === 3);
        reads[2].reject(new Error('SECOND_READ_FAILED'));
        phase = 'second-failure';
        await until(() => text().includes('SECOND_READ_FAILED') && shownLabel() === 'Try again');
        const afterTheNewFailure = { oldReasonGone: !text().includes('FIRST_READ_FAILED'), button: shownLabel() };

        // The read that never answered answers late: only the newest read is shown, so nothing changes. Had the row taken
        // it, React would draw it in its next scheduler task after this promise job, well within this wait.
        reads[1].resolve({ target: { canContinue: false, refusalText: 'LATE_STALE_ANSWER', recordedFolder: null }, exchanges: [] });
        await new Promise(resolve => setTimeout(resolve, 50));
        // Taken, it would show the plain words for a conversation that cannot be continued, with its reason under Details
        // (fix round R1), and the failure would be gone.
        const lateAnswerIgnored = !text().includes('LATE_STALE_ANSWER') && !text().includes('can’t be continued from here') && text().includes('SECOND_READ_FAILED');

        tryAgainButton().click();
        phase = 'answered';
        await until(() => reads.length === 4);
        const snapshot = {
          target: { canContinue: true, recordedFolder: '/work/example', runsInFolder: '/work/example', recordedFolderIsGone: false, opensInAppNamed: null },
          exchanges: [], sendScope,
        };
        reads[3].resolve(snapshot);
        await until(() => document.querySelector('textarea') !== null);
        const afterTheAnswer = { reasonGone: !text().includes('SECOND_READ_FAILED'), tryAgainGone: tryAgainButton() === undefined };
        // Send: outlined while the box is empty, solid once it has words (HEAD's rule for this export).
        const send = () => document.querySelector('button[aria-keyshortcuts]');
        const sendWhileEmpty = send().dataset.variant;
        const box = document.querySelector('textarea');
        const edit = (words) => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, words);
          box.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const typeDraft = async (words) => {
          edit(words);
          await until(() => send() && send().getAttribute('aria-disabled') === null);
        };
        phase = 'typed';
        await typeDraft('Carry on');
        const sendWithWords = send().dataset.variant;

        // Neither the POST nor the first recovery read gets an answer. No automatic retry. An explicit retry
        // uses the same id, and a guarded read confirms the turn even if its acknowledgement is lost again.
        phase = 'uncertain-send';
        send().click();
        await until(() => reads.length === 5 && !box.readOnly);
        const draftKept = box.value === 'Carry on' && sends.length === 1 && text().includes('Your reply may already have been sent.');
        send().click();
        phase = 'manual-retry';
        await until(() => reads.length === 6);
        const { platform, conversationSessionId, ownerMessage, send: click } = sends[0];
        const reused = Boolean(click?.id) && click.scope === sendScope && sends[1].send.id === click.id;
        let delivered = { ...snapshot, exchanges: [{
          platform, conversationSessionId, ownerMessage, sendId: click.id, exchangeId: 1, state: 'replied',
          startedAtEpochMs: 1000, endedAtEpochMs: 2000, ranInFolder: '/work/example', replyText: 'Delivery confirmed',
        }] };
        reads[5].resolve(delivered);
        phase = 'confirmed';
        await until(() => box.value === '' && text().includes('Delivery confirmed') && !document.querySelector('[role="alert"]'));

        // Confirm the next two deliveries via the live stream and guarded read while both POSTs are pending.
        // Their late success and failure must leave the newest Send alone.
        const confirmBeforePost = async (words, exchangeId) => {
          await typeDraft(words);
          send().click();
          await until(() => box.readOnly);
          const pending = sends.at(-1);
          const notice = { platform, conversationSessionId, exchangeId, state: 'replied' };
          const exchange = { ...delivered.exchanges[0], ...notice, ownerMessage: words, sendId: pending.send.id,
            replyText: 'Reply ' + exchangeId };
          notify(notice);
          delivered = { ...delivered, exchanges: [...delivered.exchanges, exchange] };
          reads.at(-1).resolve(delivered);
          await until(() => !box.readOnly && box.value === '' && text().includes(exchange.replyText));
          return { pending, exchange };
        };
        phase = 'confirmed-before-POST';
        const earlier = await confirmBeforePost('Carry on', 2);
        const newClick = sends.length === 3 && earlier.pending.send.id !== click.id;
        const later = await confirmBeforePost('Review the changes', 3);
        phase = 'newer-send-in-progress';
        await typeDraft('Keep this draft');
        send().click();
        await until(() => box.readOnly);
        earlier.pending.resolve(earlier.exchange);
        later.pending.reject(new Error('STALE_SEND_FAILURE'));
        // Let both promise continuations and the React render they could schedule run before checking the draft.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const newerSendPreserved = box.value === 'Keep this draft' && box.readOnly &&
          document.querySelector('[data-reply-state="sending"]') !== null &&
          !document.querySelector('[role="alert"]') && sends.length === 5;

        // The old worker may have run this message. Reconnecting and the normal Send shortcut must not
        // start it again. Only the separate choice can send these same words under the new worker's scope.
        phase = 'worker-replaced';
        const uncertain = sends.at(-1);
        uncertain.reject(new Error('ACKNOWLEDGEMENT_LOST'));
        await until(() => reads.length === 9 && !box.readOnly);
        const replacement = { ...snapshot, sendScope: 'b'.repeat(64) };
        reads.at(-1).resolve(replacement);
        const newTurn = () => [...document.querySelectorAll('button')].find(button => button.textContent === 'Send as a new turn');
        await until(() => newTurn() && text().includes('Your reply may already have been sent.'));
        notify('live-updates-reconnected');
        reads.at(-1).resolve(replacement);
        // Editing then undoing, or changing only whitespace, restores the same message the worker accepts.
        await typeDraft('A different draft');
        edit(uncertain.ownerMessage + ' ');
        phase = 'restored-message';
        await until(() => newTurn());
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
        edit(uncertain.ownerMessage);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const noRepeat = sends.length === 5 && box.value === uncertain.ownerMessage &&
          !send() && !text().includes('Your reply was not sent.');
        newTurn().click();
        await until(() => sends.length === 6 && box.readOnly);
        const repeat = sends.at(-1);
        const deliberateRepeat = repeat.ownerMessage === uncertain.ownerMessage && repeat.platform === platform &&
          repeat.conversationSessionId === conversationSessionId && repeat.send.scope === replacement.sendScope &&
          Boolean(repeat.send.id) && repeat.send.id !== uncertain.send.id;
        // Losing the replacement's answer again does not grant a third id.
        repeat.reject(new Error('ACKNOWLEDGEMENT_LOST'));
        await until(() => reads.length === 11 && !box.readOnly);
        send().click();
        await until(() => sends.length === 7);
        const repeatReused = sends.at(-1).send.id === repeat.send.id && sends.at(-1).send.scope === replacement.sendScope;

        // A delayed receipt for that retry must not clear different words typed after the response was lost.
        phase = 'different-draft';
        sends.at(-1).reject(new Error('ACKNOWLEDGEMENT_LOST'));
        await until(() => reads.length === 12 && !box.readOnly);
        await typeDraft('A different draft');
        reads.at(-1).resolve({ ...replacement, exchanges: [{ ...earlier.exchange, sendId: repeat.send.id,
          ownerMessage: repeat.ownerMessage, replyText: 'Replacement confirmed' }] });
        await until(() => text().includes('Replacement confirmed') && !document.querySelector('[role="alert"]'));
        const editedDraftKept = box.value === 'A different draft' && sends.length === 7;
        // Use the real adapter so an HTTP refusal must survive all the way to the composer. A refused
        // retry says nothing about the original attempt. A refused first Send never needs a new-turn choice.
        phase = 'refused-send';
        const refuse = createLocalSource({ hostname: 'localhost', fetchImpl: async () =>
          Response.json({ error: 'Already answering.' }, { status: 409 }) }).continueConversation;
        const refuseLast = () => {
          const last = sends.at(-1);
          refuse(last.platform, last.conversationSessionId, last.ownerMessage, last.send).catch(last.reject);
        };
        send().click();
        await until(() => sends.length === 8);
        refuseLast();
        await until(() => reads.length === 13 && !box.readOnly);
        reads.at(-1).resolve(replacement);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const refusalShown = box.value === 'A different draft' && text().includes('Your reply was not sent.') &&
          !text().includes('Your reply may already have been sent.');
        send().click();
        await until(() => sends.length === 9);
        const freshClick = sends[8].send.id !== sends[7].send.id;
        sends[8].reject(new Error('ACKNOWLEDGEMENT_LOST'));
        await until(() => reads.length === 14 && !box.readOnly);
        send().click();
        await until(() => sends.length === 10);
        refuseLast();
        await until(() => reads.length === 15 && !box.readOnly);
        const stillUnconfirmed = sends[9].send.id === sends[8].send.id &&
          text().includes('Your reply may already have been sent.') && !text().includes('Your reply was not sent.');
        // A refused edit must not discard the preceding uncertain click when the draft is restored.
        phase = 'refused-edit';
        await typeDraft('An edit');
        send().click();
        await until(() => sends.length === 11);
        refuseLast();
        await until(() => reads.length === 16 && !box.readOnly);
        const editRefused = box.value === 'An edit' && text().includes('Your reply was not sent.') &&
          !text().includes('Your reply may already have been sent.');
        await typeDraft('A different draft');
        reads.at(-1).resolve(snapshot);
        await until(() => newTurn());
        const guardedRetry = !send() && box.value === 'A different draft' && sends.length === 11 &&
          !text().includes('Your reply was not sent.');
        // Refusing the explicit new turn still leaves the old worker's delivery unresolved.
        phase = 'refused-on-replacement';
        newTurn().click();
        await until(() => sends.length === 12);
        refuseLast();
        await until(() => reads.length === 17 && !box.readOnly);
        reads.at(-1).resolve(snapshot);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const replacementGuarded = !!newTurn() && !send() && !text().includes('Your reply was not sent.') &&
          sends[11].send.id !== sends[8].send.id && sends[11].send.scope === sendScope;
        // If the original worker confirms the restored draft, no refusal from the edit should remain.
        phase = 'restored-draft-confirmed';
        notify('live-updates-reconnected');
        reads.at(-1).resolve({ ...replacement, exchanges: [{ ...earlier.exchange, sendId: sends[8].send.id,
          ownerMessage: sends[8].ownerMessage, replyText: 'Restored draft confirmed' }] });
        await until(() => text().includes('Restored draft confirmed') && box.value === '');
        const staleRefusalGone = !document.querySelector('[role="alert"]');
        // A read can confirm the first Send while the refused edit is still in the box. The refusal stays with the edit:
        // typing the delivered words again must not say they were not sent.
        phase = 'original-confirmed-beside-refused-edit';
        await typeDraft('Ship it');
        send().click();
        await until(() => sends.length === 13);
        sends[12].reject(new Error('ACKNOWLEDGEMENT_LOST'));
        await until(() => reads.length === 19 && !box.readOnly);
        await typeDraft('Ship it today');
        send().click();
        await until(() => sends.length === 14);
        refuseLast();
        await until(() => reads.length === 20 && !box.readOnly);
        reads.at(-1).resolve({ ...replacement, exchanges: [{ ...earlier.exchange, sendId: sends[12].send.id,
          ownerMessage: sends[12].ownerMessage, replyText: 'Original confirmed' }] });
        await until(() => text().includes('Original confirmed'));
        const refusalStaysWithEdit = box.value === 'Ship it today' && text().includes('Your reply was not sent.');
        edit('Ship it');
        await until(() => box.value === 'Ship it');
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const deliveredWordsNotRefused = !text().includes('Your reply was not sent.') && !document.querySelector('[role="alert"]') &&
          sends.length === 14;
        // Two Sends in a row can lose their answers while reads fail too. Each keeps its own id until a read settles it.
        phase = 'two-lost-sends';
        const loseSend = async (words, sendCount, readCount) => {
          await typeDraft(words);
          send().click();
          await until(() => sends.length === sendCount);
          sends.at(-1).reject(new Error('ACKNOWLEDGEMENT_LOST'));
          await until(() => reads.length === readCount && !box.readOnly);
          return sends.at(-1).send.id;
        };
        const firstId = await loseSend('First words', 15, 21);
        const secondId = await loseSend('Second words', 16, 22);
        const firstRetryId = await loseSend('First words', 17, 23);
        await typeDraft('Second words');
        reads.at(-1).resolve({ ...replacement, exchanges: [{ ...earlier.exchange, sendId: firstId,
          ownerMessage: 'First words', replyText: 'First confirmed' }] });
        await until(() => text().includes('First confirmed'));
        const secondKept = box.value === 'Second words';
        send().click();
        await until(() => sends.length === 18);
        const bothIdsKept = secondKept && firstRetryId === firstId && secondId !== firstId && sends.at(-1).send.id === secondId;
        stop();
        await fetch('/result', { method: 'POST', body: JSON.stringify({ reasonFolded, whileTryingAgain, afterTheNewFailure, lateAnswerIgnored, afterTheAnswer, sendWhileEmpty, sendWithWords, draftKept, reused, newClick, newerSendPreserved, noRepeat, deliberateRepeat, repeatReused, editedDraftKept, refusalShown, freshClick, stillUnconfirmed, editRefused, guardedRetry, replacementGuarded, staleRefusalGone, refusalStaysWithEdit, deliveredWordsNotRefused, bothIdsKept, reads: reads.length }) });
      } catch (error) {
        await fetch('/result', { method: 'POST', body: JSON.stringify({ error: String(error) }) });
      }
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
    chrome = launchChrome(server.url.href, { profilePrefix: 'claude-mem-conversation-retry-', extraFlags: UNTHROTTLED_TIMER_FLAGS });
    expect(await withTimeout(result, 30000, 'Conversation row browser did not report')).toEqual({
      reasonFolded: true,
      whileTryingAgain: { reason: true, button: 'Trying again…' },
      afterTheNewFailure: { oldReasonGone: true, button: 'Try again' },
      lateAnswerIgnored: true,
      afterTheAnswer: { reasonGone: true, tryAgainGone: true },
      sendWhileEmpty: 'outline',
      sendWithWords: 'default',
      draftKept: true, reused: true, newClick: true,
      newerSendPreserved: true,
      noRepeat: true, deliberateRepeat: true, repeatReused: true,
      editedDraftKept: true,
      refusalShown: true, freshClick: true, stillUnconfirmed: true,
      editRefused: true, guardedRetry: true, replacementGuarded: true, staleRefusalGone: true,
      refusalStaysWithEdit: true, deliveredWordsNotRefused: true, bothIdsKept: true,
      reads: 23,
    });
  } finally {
    await chrome?.close();
    server.stop(true);
  }
}, 60000);
