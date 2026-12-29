import { expect, it } from 'bun:test';
import { chromeExecutablePath, failOnCiWithoutChrome } from '../../helpers/chrome-devtools';
import { fakeWorker, uploadRun, withSetupPage } from './helpers/setup-flow-fixture';

failOnCiWithoutChrome('CI requires Chrome for the setup flow plans, checkout, launch and handoff regressions.');

(chromeExecutablePath ? it : it.skip)('one monthly trial click has the installer open the trial with this computer attached and uses the original scan after activation', async () => {
  const worker = fakeWorker(uploadRun({ state: 'idle' }), { alreadyPro: false });
  await withSetupPage('', { width: 390, height: 844, phone: true }, async page => {
    await page.atStep('reveal');
    const copy = await page.browser.evaluate<string>(`document.querySelector('.reveal-trial').textContent`);
    expect(copy).toContain('Your first 30 days are free, then $12/month. Cancel anytime.');
    await page.browser.evaluate(`(() => { const button = document.querySelector('.reveal-trial .primary'); button.click(); button.click(); })()`);
    await page.atStep('checkout');
    // The installer opens the trial through this computer's device link (openCheckout); the page opens no bare tab.
    expect(worker.choices()).toEqual([{ branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_monthly', shareWorkView: true, openCheckout: true }]);
    expect(await page.browser.evaluate('window.trialTabs')).toEqual([]);
    expect(await page.browser.evaluate(`!!document.querySelector('.setup-actions a.primary')`)).toBe(false);
    worker.reportSetup({ checkout: { state: 'failed', error: 'Device unavailable' } });
    await page.until(`document.querySelector('.setup-error')?.textContent.includes('Cloud Sync setup didn’t finish')`, 'optional device failure');
    expect(await page.browser.evaluate(`document.querySelector('.setup-actions a.primary').href`)).toContain('flow=account_first');
    expect(await page.browser.evaluate(`!!document.querySelector('a[href="https://cmem.ai/hosted-tokens"]')`)).toBe(false);
    worker.reportSetup({ checkout: { state: 'paid', error: null }, alreadyPro: true });
    // The page advances immediately. Keep approval and the first memory instruction on the next screen.
    await page.atStep('finish-setup');
    const finish = await page.browser.evaluate<string>('document.body.innerText');
    expect(finish).toContain('Device approved. Finish setup, then save a memory with your agent.');
    expect(finish).not.toContain('Cloud Sync connected.');
    expect(await page.browser.evaluate(`!!document.querySelector('a[href="https://cmem.ai/hosted-tokens"]')`)).toBe(false);
    expect(worker.posts()).toEqual(['/api/setup/resume', '/api/setup/choice']);
    expect(worker.telemetry().filter(e => e.event === 'setup_step_viewed').map(e => e.step)).not.toContain('choice');
  }, worker);
}, 30_000);

(chromeExecutablePath ? it : it.skip)('shows the live trial code and pricing together in a short desktop window and copies without reopening', async () => {
  const worker = fakeWorker(uploadRun({ state: 'idle' }), { alreadyPro: false });
  await withSetupPage('', { width: 1024, height: 640, phone: false }, async page => {
    await page.atStep('reveal');
    await page.press('.reveal-trial .primary');
    await page.atStep('checkout');
    worker.reportSetup({ checkout: { state: 'waiting', error: null, deviceCodeWaiting: true } });
    await page.until(`document.querySelector('.device-code-value')?.textContent === 'K7QM-4XPT'`, 'active code');
    const visible = await page.browser.evaluate(`['.receipt .due', '.checkout-notes', '.device-code-value', '.device-code button'].every(selector => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
    })`);
    expect(visible).toBe(true);
    await page.browser.evaluate(`(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async code => { window.copiedCode = code } } });
      return true;
    })()`);
    await page.press('.device-code button');
    expect(await page.browser.evaluate('window.copiedCode')).toBe('K7QM-4XPT');
    // Let the original popup grace period elapse. A bare trial loses this approval.
    await new Promise(resolve => setTimeout(resolve, 15_200));
    expect(await page.browser.evaluate("document.body.innerText.includes('No new tab? Select Reopen Cloud Sync setup')")).toBe(true);
    expect(await page.browser.evaluate("document.querySelector('a[href*=account_first]') === null")).toBe(true);
    expect(await page.browser.evaluate("document.querySelector('.device-code-value')?.textContent")).toBe('K7QM-4XPT');
    expect(worker.posts()).toEqual(['/api/setup/resume', '/api/setup/choice']);
    expect(await page.browser.evaluate('window.trialTabs')).toEqual([]);
    worker.reportSetup({ checkout: { state: 'paid', error: null }, alreadyPro: true });
    await page.atStep('finish-setup');
    expect(await page.browser.evaluate(`document.body.innerText.includes('K7QM-4XPT')`)).toBe(false);
  }, worker);
}, 30_000);

(chromeExecutablePath ? it : it.skip)('starting the trial after the terminal closed starts the installer again first', async () => {
  const worker = fakeWorker(uploadRun({ state: 'idle' }), { alreadyPro: false });
  await withSetupPage('', { width: 1280, height: 900, phone: false }, async page => {
    await page.atStep('reveal');
    worker.closeTerminal();
    await page.press('.reveal-trial .primary');
    await page.atStep('checkout');
    expect(worker.posts()).toEqual(['/api/setup/resume', '/api/setup/choice']);
    // The restarted installer reads the next press, so nothing says setup stopped.
    await page.press('.setup-actions button', 'Reopen Cloud Sync setup');
    await page.until(`document.querySelector('.checkout-handoff').textContent.includes('Opening Cloud Sync…')`, 'the checkout request to a live installer');
    expect(await page.browser.evaluate(`!!document.querySelector('.setup-error')`)).toBe(false);
  }, worker);
}, 30_000);

(chromeExecutablePath ? it : it.skip)('a checkout press after the terminal closed shows Setup stopped, and Retry setup opens the trial again', async () => {
  const worker = fakeWorker(uploadRun({ state: 'idle' }), { alreadyPro: false });
  await withSetupPage('', { width: 1280, height: 900, phone: false }, async page => {
    await page.atStep('reveal');
    await page.press('.reveal-trial .primary');
    await page.atStep('checkout');
    worker.closeTerminal();
    await page.press('.setup-actions button', 'Reopen Cloud Sync setup');
    await page.until(`document.querySelector('.setup-error')?.textContent.includes('Setup stopped.')`, 'the stopped installer alert');
    // Nothing spins on a request no installer will read, and the direct trial link is there at once.
    expect(await page.browser.evaluate(`!!document.querySelector('[data-slot="spinner"]')`)).toBe(false);
    expect(await page.browser.evaluate(`document.querySelector('.setup-actions a.primary').href`)).toContain('flow=account_first');
    await page.press('.setup-error button', 'Retry setup');
    await page.until(`[...document.querySelectorAll('.setup-actions button')].some(button => button.textContent.trim() === 'Reopen Cloud Sync setup' && !button.disabled)`, 'the trial button after Retry setup');
    expect(await page.browser.evaluate(`!!document.querySelector('.setup-error')`)).toBe(false);
    expect(worker.posts()).toEqual(['/api/setup/resume', '/api/setup/choice', '/api/setup/checkout', '/api/setup/resume', '/api/setup/choice']);
    expect(worker.state().checkout).toMatchObject({ state: 'waiting' });
  }, worker);
}, 30_000);

(chromeExecutablePath ? it : it.skip)('the annual Cloud choice reaches checkout with its price and existing-provider intent intact', async () => {
  const worker = fakeWorker(uploadRun({ state: 'idle' }), { alreadyPro: false });
  await withSetupPage('', { width: 390, height: 844, phone: true }, async page => {
    await page.atStep('reveal');
    await page.press('.setup-actions .text-action', 'Annual or local setup');
    await page.atStep('choice');
    expect(await page.browser.evaluate(`document.querySelector('input[name="cloud-sync-offer"]:checked').value`)).toBe('cloud_sync_monthly');
    await page.press('input[value="cloud_sync_annual"]');
    expect(await page.browser.evaluate(`document.querySelector('.is-go .card-price').textContent`)).toBe('$99 today · $99/year · No trial');
    expect(await page.browser.evaluate(`[...document.querySelectorAll('.cloud-sync-offer')].every(label => label.getBoundingClientRect().height >= 44)`)).toBe(true);
    await page.press('.setup-actions .primary', 'Get annual Cloud Sync for $99');
    await page.atStep('checkout');
    const receipt = await page.browser.evaluate<string>(`document.querySelector('.checkout-receipt').textContent`);
    expect(receipt).toContain('Due today$99');
    expect(receipt).toContain('$99 / year');
    expect(receipt).toContain('No trial.');
    expect(receipt).not.toContain('30 days');
    expect(receipt).not.toContain('$30');
    expect(worker.choices()).toEqual([{ branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_annual', shareWorkView: true, openCheckout: true }]);
    expect(await page.browser.evaluate('window.trialTabs')).toEqual([]);
    expect(await page.browser.evaluate(`!!document.querySelector('a[href="https://cmem.ai/hosted-tokens"]')`)).toBe(false);
    worker.reportSetup({ checkout: { state: 'failed', error: 'Checkout cancelled' } });
    await page.until(`document.querySelector('.setup-error')?.textContent.includes('Checkout didn’t finish')`, 'the failed checkout');
    expect(await page.step()).toBe('checkout');
    worker.reportSetup({ alreadyPro: true, checkout: { state: 'paid', error: null } });
    await page.atStep('finish-setup');
    expect(await page.browser.evaluate(`!!document.querySelector('a[href="https://cmem.ai/hosted-tokens"]')`)).toBe(false);
    expect(worker.posts()).toEqual(['/api/setup/resume', '/api/setup/choice']);
  }, worker);
}, 30_000);

(chromeExecutablePath ? it : it.skip)('an explicit At Home choice finishes locally without checkout or a hosted offer', async () => {
  const worker = fakeWorker(uploadRun({ state: 'idle' }), { alreadyPro: false });
  await withSetupPage('', { width: 1440, height: 900, phone: false }, async page => {
    await page.atStep('reveal');
    await page.press('.setup-actions .text-action', 'Annual or local setup');
    await page.atStep('choice');
    await page.press('input[name="memory-option"][value="home"]');
    await page.press('.setup-actions .primary', 'Use this computer');
    await page.atStep('finish-setup');
    expect(worker.choices()).toEqual([{ branch: 'home', memoryBilling: 'existing' }]);
    expect(worker.posts()).toEqual(['/api/setup/choice']);
  }, worker);
}, 30_000);

// A reload resumes the original plan without dispatching a choice or opening another browser tab.
for (const plan of [
  { name: 'annual Cloud Sync', choice: { branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_annual' }, stage: 'go-awaiting-checkout', alreadyPro: false, next: 'checkout' },
  { name: 'legacy hosted Pro', choice: { branch: 'go', memoryBilling: 'hosted' }, stage: 'go-awaiting-checkout', alreadyPro: false, next: 'checkout' },
  { name: 'confirmed monthly trial', choice: { branch: 'go', memoryBilling: 'existing', cloudSyncOffer: 'cloud_sync_monthly' }, stage: 'go-awaiting-checkout', alreadyPro: true, checkout: { state: 'paid' }, next: 'finish-setup' },
  // The worker restarted and lost its in-memory scan: the confirmed trial still reopens on Finish Setup, not the scan.
  { name: 'confirmed trial after the worker lost its scan', choice: { branch: 'go', memoryBilling: 'existing' }, stage: 'go-awaiting-checkout', alreadyPro: true, checkout: { state: 'paid' }, scan: { phase: 'idle', done: false, agents: [] }, next: 'finish-setup' },
  { name: 'existing Cloud access', choice: { branch: 'go', memoryBilling: 'existing' }, stage: 'go-kept-existing-pro', alreadyPro: true, next: 'finish-setup' },
  { name: 'existing credentials with interrupted checkout', choice: { branch: 'go', memoryBilling: 'existing' }, stage: 'go-kept-existing-pro', alreadyPro: true, checkout: { state: 'waiting' }, next: 'finish-setup' },
  { name: 'existing credentials with confirmed trial', choice: { branch: 'go', memoryBilling: 'existing' }, stage: 'go-kept-existing-pro', alreadyPro: true, checkout: { state: 'paid' }, next: 'finish-setup' },
  { name: 'At Home', choice: { branch: 'home', memoryBilling: 'existing' }, stage: 'home-ready', alreadyPro: false, next: 'finish-setup' },
]) {
  (chromeExecutablePath ? it : it.skip)(`reloading setup preserves the applied ${plan.name} choice`, async () => {
    const worker = fakeWorker(uploadRun({ state: 'idle' }), { alreadyPro: plan.alreadyPro, choice: plan.choice, installer: { stage: plan.stage }, checkout: plan.checkout ?? null }, plan.scan);
    await withSetupPage('', { width: 390, height: 844, phone: true }, async page => {
      await page.atStep(plan.next);
      expect(worker.posts()).toEqual([]);
    }, worker);
  }, 30_000);
}

(chromeExecutablePath ? it : it.skip)('a restarted installer that finds connected credentials releases the waiting checkout screen', async () => {
  const worker = fakeWorker(uploadRun({ state: 'idle' }), {
    alreadyPro: false, choice: { branch: 'go', memoryBilling: 'existing' },
    installer: { stage: 'go-awaiting-checkout' }, checkout: { state: 'waiting' },
  });
  await withSetupPage('', { width: 390, height: 844, phone: true }, async page => {
    await page.atStep('checkout');
    worker.reportSetup({ alreadyPro: true, installer: { stage: 'go-kept-existing-pro' } });
    await page.atStep('finish-setup');
    expect(worker.posts()).toEqual([]);
  }, worker);
}, 30_000);

(chromeExecutablePath ? it : it.skip)('the launch hands over to the workspace when it did before Phase 8, and plays once', async () => {
  await withSetupPage('', { width: 1440, height: 900, phone: false }, async (page) => {
    const animations = () => page.browser.evaluate('window.launchAnimations()');
    // Before Phase 8 the workspace opened when the last launch animation ended (HEAD launch-screen.tsx:43-45): the logo
    // after 1,950 ms, or the last of n tools after 1,500 + 80 × (n − 1) ms.
    for (const [count, expected] of [[6, 1950], [7, 1980], [10, 2220]]) {
      await page.browser.evaluate(`window.mountLaunch(${count})`);
      await page.until('window.launchAnimations().length === 2', `the launch with ${count} tools`);
      expect((await animations()).map((animation: { end: number }) => animation.end), `${count} tools`).toEqual([expected, expected]);
      await page.until('window.launch.handedOver.length === 1', `the handover with ${count} tools`);
      const handedOver = await page.browser.evaluate('window.launch.handedOver[0]');
      // Never earlier; later only by the frames it takes to mount and to report the end.
      expect(handedOver, `${count} tools`).toBeGreaterThanOrEqual(expected);
      expect(handedOver, `${count} tools`).toBeLessThan(expected + 1_000);
      await page.browser.evaluate('window.launch.unmount()');
    }

    // A worker update while it plays gives the screen a new tools list (here also a longer one): the launch keeps its
    // animations and its length, and hands over once.
    await page.browser.evaluate('window.mountLaunch(7)');
    await page.until('window.launchAnimations().length === 2 && window.launchAnimations().every((animation) => animation.start !== null)', 'the launch with 7 tools');
    const playing = await animations();
    await Bun.sleep(400);
    await page.browser.evaluate('window.launch.rerender(7); window.launch.rerender(10)');
    await page.browser.settle();
    expect(await animations()).toEqual(playing);
    await page.until('window.launch.handedOver.length === 1', 'the handover after an update');
    await Bun.sleep(500);
    const handovers: number[] = await page.browser.evaluate('window.launch.handedOver');
    expect(handovers).toHaveLength(1);
    expect(handovers[0]).toBeGreaterThanOrEqual(1980);
    expect(handovers[0]).toBeLessThan(1980 + 1_000);
  });
// About 10s: three launches of up to 2.2s and one with an update; 60s allows a slow shared runner.
}, 60_000);

for (const branch of ['home', 'go']) {
  (chromeExecutablePath ? it : it.skip)(`a fresh ${branch} workspace saves an explicit handoff and copies only the lookup prompt`, async () => {
    const worker = fakeWorker(uploadRun({ state: 'idle' }), {
      history: null, alreadyPro: branch === 'go', choice: { branch, memoryBilling: 'existing' },
      installer: { stage: branch === 'go' ? 'go-kept-existing-pro' : 'home-ready' },
    }, { agents: [] });
    await withSetupPage('', { width: 390, height: 844, phone: true }, async page => {
      await page.atStep('finish-setup');
      await page.press('input[name="finish-tools"][value="claude-code"]');
      await page.browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await page.press('.setup-actions .primary', 'Finish setup');
      await page.atStep('workspace');
      await page.press('.workspace-handoff summary');
      const read = (selector: string) => page.browser.evaluate(`document.querySelector('.workspace-handoff ${selector}').value`);
      const fill = (selector: string, value: string) => page.browser.evaluate(`(() => {
        const field = document.querySelector('.workspace-handoff ${selector}');
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${JSON.stringify(value)});
        field.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      expect(await read('textarea')).toBe('');
      expect(await read('input')).toBe('');
      expect(await page.browser.evaluate('window.measure().short')).toEqual([]);
      // The worker needs the full checkout path to check exclusions and resolve the stored project.
      const excluded = '/deep'.repeat(55) + '/excluded/path';
      await fill('input', excluded);
      await fill('textarea', '日'.repeat(90_000));
      await page.until(`document.querySelector('.workspace-handoff button').disabled && !!document.querySelector('.workspace-handoff [role=alert]')`, 'oversized draft warning');
      await fill('textarea', 'Private decision. Next step.');
      const revisit = async () => {
        await page.press('.setup-back');
        await page.atStep('finish-setup');
        await page.press('.setup-actions .primary', 'Finish setup');
        await page.atStep('workspace');
        expect(await page.browser.evaluate(`document.querySelector('.workspace-handoff').open`)).toBe(true);
      };
      await revisit();
      expect(await read('input')).toBe(excluded);
      expect(await read('textarea')).toBe('Private decision. Next step.');
      expect(worker.posts()).toEqual([]);
      expect(await page.browser.evaluate(`document.querySelector('.workspace-handoff button').disabled`)).toBe(false);
      await page.press('.workspace-handoff button', 'Save');
      await page.until(`!!document.querySelector('.workspace-handoff [role=alert]')`, 'refusal');
      const refusal = await page.browser.evaluate(`document.querySelector('.workspace-handoff [role=alert]').textContent`);
      expect(refusal).toContain('This project is excluded. You can finish setup without saving a note.');
      expect(refusal).not.toContain('reload');
      expect(worker.notes()[0].project).toBe(excluded);
      await revisit();
      expect(await read('input')).toBe(excluded);
      expect(await read('textarea')).toBe('Private decision. Next step.');
      expect(await page.browser.evaluate(`!!document.querySelector('.workspace-handoff code')`)).toBe(false);
      // The search index accepts 256 raw UTF-8 bytes. The quote costs one byte here but two in the sync JSON.
      const project = 'private-project' + (branch === 'home' ? 'a'.repeat(240) : '日'.repeat(80)) + '"';
      expect(Buffer.byteLength(project, 'utf8')).toBe(256);
      await fill('input', project + 'x');
      await page.browser.settle();
      expect(await page.browser.evaluate(`document.querySelector('.workspace-handoff button').disabled`)).toBe(true);
      expect(await page.browser.evaluate(`!!document.querySelector('.workspace-handoff [role=alert]')`)).toBe(true);
      await page.browser.evaluate(`document.querySelector('.workspace-handoff form').requestSubmit()`);
      await page.browser.settle();
      expect(worker.notes()).toHaveLength(1);
      expect(await read('input')).toBe(project + 'x');
      expect(await read('textarea')).toBe('Private decision. Next step.');
      await fill('input', '  ' + project + '  ');
      await page.browser.settle();
      expect(await page.browser.evaluate(`document.querySelector('.workspace-handoff button').disabled`)).toBe(false);
      const checkout = branch === 'home' ? '/deep'.repeat(55) + '/private-project' : 'C:' + '\\deep'.repeat(55) + '\\private-project';
      await fill('input', '  ' + checkout + '  ');
      await page.browser.settle();
      expect(await page.browser.evaluate(`document.querySelector('.workspace-handoff button').disabled`)).toBe(false);
      await page.browser.evaluate(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } })`);
      await page.browser.evaluate(`(() => { const form = document.querySelector('.workspace-handoff form'); form.requestSubmit(); form.requestSubmit(); })()`);
      await page.until(`!!document.querySelector('.workspace-handoff code')`, 'lookup prompt');
      expect(worker.notes()).toHaveLength(2);
      expect(worker.notes()[1]).toEqual({ title: expect.stringMatching(/^Handoff cmem[a-f0-9]{12}$/), project: checkout, text: 'Private decision. Next step.' });
      await page.press('.workspace-handoff button', 'Copy prompt');
      const copy = await page.browser.evaluate('window.copied');
      expect(copy).toContain(worker.notes()[1].title.split(' ')[1]);
      expect(copy).toContain('cite its source');
      expect(copy).not.toMatch(/private|next step/i);
      await revisit();
      expect(await page.browser.evaluate(`document.querySelector('.workspace-handoff code')?.textContent`)).toBe(copy);
      expect(JSON.stringify(worker.telemetry())).not.toMatch(/private|cmem[a-f0-9]{12}/i);
      expect(await page.browser.evaluate(`document.querySelector('.workspace-handoff').textContent.includes('After sync')`)).toBe(branch === 'go');
      expect(await page.browser.evaluate(`document.querySelector('.workspace-handoff').textContent.includes('Open My Work')`)).toBe(branch === 'go');
      expect(await page.browser.evaluate(`!!document.querySelector('.handoff-agents a[href="https://chatgpt.com/"]')`)).toBe(branch === 'go');
      expect(await page.browser.evaluate('window.trialTabs')).toEqual([]);
      expect(worker.posts()).toEqual(['/api/memory/save', '/api/memory/save']);
    }, worker);
  }, 30_000);
}

(chromeExecutablePath ? it : it.skip)('workspace search keeps the newest results and status when older requests finish last', async () => {
  const worker = fakeWorker(uploadRun({ state: 'idle' }), {
    history: null, alreadyPro: false, choice: { branch: 'home', memoryBilling: 'existing' }, installer: { stage: 'home-ready' },
  }, { agents: [] });
  await withSetupPage('', { width: 1280, height: 900, phone: false }, async page => {
    await page.atStep('finish-setup');
    await page.press('input[name="finish-tools"][value="claude-code"]');
    await page.browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.press('.setup-actions .primary', 'Finish setup');
    await page.atStep('workspace');
    // Hold only searches. Resolve the newest one first, then an older result and an older error.
    await page.browser.evaluate(`(() => {
      const fetch = window.fetch;
      window.searches = {};
      window.fetch = (url, init) => String(url).startsWith('/api/search?')
        ? new Promise(resolve => { window.searches[new URL(url, location.href).searchParams.get('query')] = resolve; })
        : fetch(url, init);
    })()`);
    for (const query of ['old', 'failed', 'latest']) {
      await page.browser.evaluate(`(() => {
        const input = document.querySelector('#workspace-query');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${query}');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await page.press('.workspace-search button', 'Search');
    }
    await page.browser.evaluate(`window.searches.latest(Response.json({ observations: [{ id: 3, title: 'Latest' }] }))`);
    await page.until(`document.querySelector('.workspace-card h2')?.textContent === 'Latest'`, 'newest search');
    await page.browser.evaluate(`window.searches.old(Response.json({ observations: [{ id: 1, title: 'Old' }] }))`);
    await page.browser.settle();
    await page.browser.evaluate(`window.searches.failed(Response.json({ error: 'Earlier failure' }, { status: 500 }))`);
    await page.browser.settle();
    expect(await page.browser.evaluate(`['.workspace-card h2', '.workspace-status'].map(s => document.querySelector(s)?.textContent)`))
      .toEqual(['Latest', '1 memory found across your projects.']);
  }, worker);
}, 60_000);
