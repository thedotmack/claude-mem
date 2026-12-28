import { expect, it } from 'bun:test';
import { chromeExecutablePath, failOnCiWithoutChrome } from '../../helpers/chrome-devtools';
import { HISTORY_IMPORT_BATCH } from '../../../src/shared/setup-funnel';
import {
  fakeWorker, install, toFinishSetup, toFinishSetupOnTheWorker, uploadRun, withSetupPage,
} from './helpers/setup-flow-fixture';

failOnCiWithoutChrome('CI requires Chrome for the setup flow import, scan retry and reconnect regressions.');

(chromeExecutablePath ? it : it.skip)('uploading conversations requires including them and ticking a tool', async () => {
  await withSetupPage('&scan=consent', { width: 390, height: 844, phone: true }, async page => {
    await install(page);
    await page.atStep('scan');
    await page.until(`!!document.querySelector('.scan-consent .install-option input')`, 'the scan consent');
    const primary = '.setup-actions .primary';
    expect(await page.browser.evaluate(`document.querySelector('${primary}').textContent.trim()`)).toBe('Continue with new work');
    await page.press('.scan-consent .install-option input');
    await page.until(`!!document.querySelector('.scan-consent-agents input')`, 'the tool list');
    expect(await page.browser.evaluate(`[...document.querySelectorAll('.scan-consent-agents input')].every(input => !input.checked)`)).toBe(true);
    expect(await page.browser.evaluate(`document.querySelector('${primary}').textContent.trim()`)).toBe('Continue with new work');
    await page.press('.scan-consent-agents input');
    await page.until(`document.querySelector('${primary}').textContent.includes('Find my focus areas')`, 'the upload action');
    await page.press(primary, 'Find my focus areas');
    await page.atStep('reveal');
    expect(await page.browser.evaluate(`document.querySelector('#reveal-title').textContent`)).not.toBe('Start with your next session');
  });
}, 45_000);

(chromeExecutablePath ? it : it.skip)('"Continue with new work" does nothing while "Try again" is starting the scan', async () => {
  // `&scan=failed` stops the sample scan at 40% (3.2s). Its Try again answers after 1.2s (setup-sample.ts ANSWER_MS),
  // as a worker does after its round trip, so the walk presses Skip inside that time.
  await withSetupPage('&scan=failed', { width: 1440, height: 900, phone: false }, async (page) => {
    const skip = `[...document.querySelectorAll('.setup-actions button')].find((el) => el.textContent.trim() === 'Continue with new work')`;
    await install(page);
    await page.atStep('scan');
    await page.until(`!!(${skip})`, 'the stopped scan');
    expect(await page.browser.evaluate(`${skip}.getAttribute('aria-disabled')`)).toBeNull();
    await page.press('.setup-actions .primary', 'Try again');
    expect(await page.browser.evaluate(`${skip}.getAttribute('aria-disabled')`)).toBe('true');
    await page.press('.setup-actions .secondary', 'Continue with new work');
    expect(await page.step()).toBe('scan');
    // The new scan runs to the end and opens the Reveal by itself, with no word of a skip: it was never skipped.
    await page.atStep('reveal');
    expect(await page.browser.evaluate(`document.querySelector('main').textContent.includes('Start with your next session')`)).toBe(false);
  });
// About 14s: the scan stops at 3.2s, Try again answers in 1.2s, then the new scan plays for 8s; 90s allows a slow shared runner.
}, 90_000);

(chromeExecutablePath ? it : it.skip)('"Stop import" ends the upload, says what was sent, and only the person starts it again', async () => {
  const seen: Record<string, any> = {};
  await withSetupPage('', { width: 390, height: 844, phone: true }, async (page) => {
    const row = () => page.browser.evaluate('window.row()');
    const stoppedText = () => page.browser.evaluate(`document.querySelector('.history-stopped')?.innerText ?? null`);
    const startImport = async () => {
      await page.press('.history-permission input');
      await page.press('.history-actions .import-button', 'Add saved memories');
      await page.atStep('import');
    };
    await toFinishSetup(page);
    await startImport();
    // Pressed at once: the sample import sends its two batches 1.8s apart and its Stop answers after 1.2s
    // (setup-sample.ts IMPORT_MS, ANSWER_MS), so the stop lands while the import still runs.
    expect(await row()).toEqual({ back: 'dimmed', waiting: 'Back waits while the import runs.', forward: ['Stop import'] });
    await page.press('.setup-actions .secondary', 'Stop import');
    // Stopping: the button says so and takes no second press until the worker answers.
    expect(await row()).toEqual({ back: 'dimmed', waiting: 'Back waits while the import runs.', forward: ['Stopping…'] });
    expect(await page.browser.evaluate(`document.querySelector('.setup-actions .secondary').getAttribute('aria-busy')`)).toBe('true');
    seen.import = await page.browser.evaluate('window.measure()');

    // The stopped run takes the page back to Finish Setup, which says how far it got and what was on its way. The sample
    // sends whole batches, as the worker does (HISTORY_IMPORT_BATCH), so a Stop finds 0 or 100 of 128 sent.
    await page.atStep('finish-setup');
    const stopped = await stoppedText();
    expect(stopped).toContain('You stopped the import.');
    const sent = Number(/(\d+) of 128 memories were sent before you stopped\./.exec(stopped)?.[1]);
    expect([0, HISTORY_IMPORT_BATCH]).toContain(sent);
    const onItsWay = Math.min(HISTORY_IMPORT_BATCH, 128 - sent);
    expect(stopped).toContain(`${onItsWay} more were on their way when you stopped. cmem.ai may have saved some of them.`);
    expect(stopped).toContain('Nothing was deleted on this computer or in your account. Importing again skips memories already there.');
    expect(await page.browser.evaluate('window.alerts()')).toEqual([]);
    seen['finish-setup stopped'] = await page.browser.evaluate('window.measure()');

    // Nothing starts it again by itself: 2s is longer than the sample's answer delay and its batch time.
    await Bun.sleep(2_000);
    expect(await page.step()).toBe('finish-setup');
    expect(await stoppedText()).toBe(stopped);
    // Continue is the person's choice: the offer waits for its tick box, then runs to the end.
    expect(await page.browser.evaluate(`document.querySelector('.history-actions .import-button').getAttribute('aria-disabled')`)).toBe('true');
    await startImport();
    await page.atStep('finish-setup');
    // The new run sends all 128 again; the sample's cmem.ai kept the batch that was on its way, so the run gets those
    // back as skipped and adds the rest, the numbers the worker gives (history-import-stop.test.ts, the batch saved).
    const already = sent + onItsWay;
    expect(await page.browser.evaluate(`[...document.querySelectorAll('.history-done p')].map((line) => line.innerText)`))
      .toEqual([`This import added ${128 - already} of 128 memories to your CMEM account · Ready to search.`, `The other ${already} were already there, or cmem.ai couldn’t read them.`]);
  });

  for (const [label, result] of Object.entries(seen)) {
    expect(result.step, label).toBe(label.split(' ')[0]);
    expect(result.coarse, label).toBe(true);
    expect(result.barSteps, label).toBe(5);
    expect(result.back, label).toBe(1);
    expect(result.navy.length, label).toBeLessThanOrEqual(1);
    expect(result.short, label).toEqual([]);
    expect(result.small, label).toEqual([]);
  }
  expect(Object.keys(seen)).toEqual(['import', 'finish-setup stopped']);
// About 25s: the 8s scan, the checkout's 1.5s, a stop, a 2s wait and a full 3.6s import; 90s allows a slow shared runner.
}, 90_000);

(chromeExecutablePath ? it : it.skip)('after a reload during a run, Finish Setup stops it without the tick box, and a reconnect starts nothing again', async () => {
  // As the page finds it after a reload: the first batch answered, the second on its way.
  const worker = fakeWorker(uploadRun({ sent: 100, imported: 100, percent: 78 }));
  await withSetupPage('', { width: 1440, height: 900, phone: false }, async (page) => {
    await toFinishSetupOnTheWorker(page);
    expect(await page.browser.evaluate(`document.querySelector('.history-running')?.innerText ?? null`)).toContain('An import is already running.');
    // Stop is on beside that line, while the tick box below it, which is for a start, is still empty.
    expect(await page.browser.evaluate(`document.querySelector('.history-permission input').checked`)).toBe(false);
    expect(await page.browser.evaluate(`document.querySelector('.history-running button').getAttribute('aria-disabled')`)).toBeNull();
    await page.press('.history-running button', 'Stop import');
    await page.until(`!!document.querySelector('.history-stopped')`, 'the stopped notice');
    expect(await page.step()).toBe('finish-setup');
    const stopped = await page.browser.evaluate(`document.querySelector('.history-stopped').innerText`);
    expect(stopped).toContain('100 of 128 memories were sent before you stopped.');
    expect(stopped).toContain('28 more were on their way when you stopped. cmem.ai may have saved some of them.');
    expect(worker.posts()).toEqual(['/api/setup/choice', '/api/setup/import/stop']);

    // The event stream drops. The page's EventSource opens a new one, whose first words are the stopped run (the worker
    // says where setup stands on every connect); then a restarted worker, with no run at all.
    const connected = worker.connections();
    worker.drop();
    const deadline = Date.now() + 10_000;
    while (worker.connections() === connected) {
      if (Date.now() > deadline) throw new Error('The page did not reconnect its event stream');
      await Bun.sleep(50);
    }
    await Bun.sleep(300);
    worker.setRun(uploadRun({ state: 'idle', total: 0, startedAt: null }));
    worker.send('setup-state', worker.state());
    // Nothing starts the upload again: 2s is ten times the stream's 200ms retry.
    await Bun.sleep(2_000);
    expect(worker.posts()).toEqual(['/api/setup/choice', '/api/setup/import/stop']);
    expect(await page.step()).toBe('finish-setup');
  }, worker);
// About 8s: no scan to wait for, a reconnect and a 2s wait; 60s allows a slow shared runner.
}, 60_000);

(chromeExecutablePath ? it : it.skip)('Add saved memories on a run already running shows it and counts no start; after Stop, Continue says what it added and what was already there', async () => {
  const worker = fakeWorker(uploadRun({ sent: 100, imported: 100, percent: 78 }));
  await withSetupPage('', { width: 390, height: 844, phone: true }, async (page) => {
    const importFullHistory = async () => {
      await page.press('.history-permission input');
      await page.press('.history-actions .import-button', 'Add saved memories');
      await page.atStep('import');
    };
    await toFinishSetupOnTheWorker(page);
    await importFullHistory();
    // The worker answered with the run it has: its progress, and Stop.
    expect(await page.browser.evaluate(`document.querySelector('.import-count')?.innerText`)).toBe('100 of 128');
    await page.press('.setup-actions .secondary', 'Stop import');
    await page.atStep('finish-setup');
    await page.until(`!!document.querySelector('.history-stopped')`, 'the stopped notice');
    // The person's Continue: the worker sends all 128 again and cmem.ai skips the 100 it has.
    await importFullHistory();
    await page.atStep('finish-setup');
    expect(await page.browser.evaluate(`[...document.querySelectorAll('.history-done p')].map((line) => line.innerText)`))
      .toEqual(['This import added 28 of 128 memories to your CMEM account · Ready to search.', 'The other 100 were already there, or cmem.ai couldn’t read them.']);
    expect(worker.posts()).toEqual(['/api/setup/choice', '/api/setup/import', '/api/setup/import/stop', '/api/setup/import']);
    // Telemetry goes out one event after another; once the third Finish Setup visit is in, so is every action before it.
    const deadline = Date.now() + 10_000;
    while (worker.telemetry().filter((event) => event.event === 'setup_step_viewed' && event.step === 'finish-setup').length < 3) {
      if (Date.now() > deadline) throw new Error('The setup telemetry did not arrive');
      await Bun.sleep(50);
    }
    // One start counted, for the Continue; the press on the run that was already running counted none.
    expect(worker.telemetry().filter((event) => event.event === 'setup_step_action' && event.action === 'start_import'))
      .toEqual([expect.objectContaining({ step: 'finish-setup' })]);
  }, worker);
// About 8s: no scan to wait for, two imports of under a second each; 60s allows a slow shared runner.
}, 60_000);
