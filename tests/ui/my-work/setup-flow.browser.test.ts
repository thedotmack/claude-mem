import { expect, it } from 'bun:test';
import { chromeExecutablePath, failOnCiWithoutChrome } from '../../helpers/chrome-devtools';
import { CONTENT_BODY_MAX_BYTES } from '../../../src/shared/cloud-sync-limits';
import { SETUP_DSH_PROFILE_MAX_CHARACTERS } from '../../../src/shared/setup-install';
import { install, withSetupPage } from './helpers/setup-flow-fixture';

failOnCiWithoutChrome('CI requires Chrome for the setup flow touch-size, type-size and Back regressions.');

/**
 * Plan Phase 8 claims about the setup flow, measured in a real browser on the app's real stylesheets, walking the
 * sample fixtures (`?source=sample`: every button changes the page's own data, nothing is sent):
 * - every screen shows the five-step bar, and Back on every screen but the first;
 * - at most one navy button per screen;
 * - every control on the page is at least 44px tall on a phone (plan rule 6, touch-target-size);
 * - no visible text is under 14px;
 * - a finished scan moves on to the Reveal by itself, and Back goes where the flow says, pressed for real;
 * - the Reveal's pictures stay 64px on a phone;
 * - the DeepSeek Harness profile keeps the worker's limit and says when a paste is cut;
 * - setup offers installation preferences and submits them without collecting a signup.
 *
 * Sibling suites cover history import/stop/reconnect (`setup-flow-import.browser.test.ts`) and trial/plan/launch/
 * handoff flows (`setup-flow-plans.browser.test.ts`) so bun's `--shard` can balance browser walks across runners.
 */

(chromeExecutablePath ? it : it.skip)('starting with new work still offers the monthly trial without an upload', async () => {
  await withSetupPage('&scan=consent', { width: 390, height: 844, phone: true }, async page => {
    await install(page);
    await page.atStep('scan');
    await page.until(`!!document.querySelector('.scan-consent .install-option input')`, 'the scan consent');
    const primary = '.setup-actions .primary';
    expect(await page.browser.evaluate(`document.querySelector('${primary}').textContent.trim()`)).toBe('Continue with new work');
    expect(await page.browser.evaluate(`document.querySelector('.scan-consent .install-option input').checked`)).toBe(false);
    expect(await page.browser.evaluate(`document.querySelector('.scan-consent').textContent`)).toContain('full text of your messages from the last 30 days');
    await page.press(primary, 'Continue with new work');
    await page.atStep('reveal');
    expect(await page.browser.evaluate(`document.querySelector('#reveal-title').textContent`)).toBe('Start with your next session');
    expect(await page.browser.evaluate(`document.querySelector('.reveal-trial p').textContent`)).toContain('your next session');
    await page.press(primary, 'Try Cloud Sync free for 30 days');
    await page.atStep('checkout');
  });
}, 45_000);

(chromeExecutablePath ? it : it.skip)('setup screens keep the step bar, Back, one navy button, 44px controls and 14px text on a phone', async () => {
  const seen: Record<string, any> = {};
  let thumbs: string[] = [];
  let keptNote: { kept: number; bytes: number; line: string | null } | undefined;
  await withSetupPage('', { width: 390, height: 844, phone: true }, async (page) => {
    // Measured at rest: an entrance (the workspace's search box grows in over 650ms) would read as a smaller box.
    // Launch is measured while it plays (its controls do not move; its moving tool tiles keep their computed type size).
    const measure = async (label: string, atRest = true) => {
      if (atRest) await page.until(`document.getAnimations().every((animation) => animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity)`, `${label} at rest`);
      seen[label] = await page.browser.evaluate('window.measure()');
    };
    await page.until(`!!document.querySelector('.install-reinstall input')`, 'install options');
    await measure('install');
    await page.press('.install-agents button', 'Show all agents');
    const visibleSetupAction = await page.browser.evaluate<boolean>(`(() => {
      const action = document.querySelector('.install-form button[type=submit]');
      const rect = action.getBoundingClientRect();
      return window.scrollY === 0 && rect.top >= 0 && rect.bottom <= window.innerHeight
        && action.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })()`);
    expect(visibleSetupAction).toBe(true);
    await install(page);
    await page.atStep('scan');
    await measure('scan running');
    // The finished scan moves on by itself; its done state is the one Back from the Reveal shows.
    await page.atStep('reveal');
    // The areas land 900ms after the scan (setup-sample.ts REVEAL_GAP_MS); each row's picture stays 64px on a phone (E4).
    await page.until(`!!document.querySelector('.reveal-thumb')`, 'the focus area rows');
    thumbs = await page.browser.evaluate(`[...document.querySelectorAll('.reveal-thumb')].map((el) => { const box = el.getBoundingClientRect(); return Math.round(box.width) + 'x' + Math.round(box.height); })`);
    await measure('reveal');
    await page.press('.setup-back');
    await page.atStep('scan');
    await measure('scan done');
    await page.press('.setup-actions .primary', 'Continue');
    await page.atStep('reveal');
    await page.press('.setup-actions .text-action', 'Annual or local setup');
    await page.atStep('choice');
    await measure('choice');
    await page.press('.setup-actions .primary', 'Try Cloud Sync free for 30 days');
    await page.atStep('checkout');
    await measure('checkout');
    await page.atStep('finish-setup');
    await measure('finish setup');
    await page.press('.setup-actions .primary', 'Finish setup');
    await page.until(`['launch', 'workspace'].includes(document.querySelector('.cmem-setup')?.dataset.step)`, 'launch');
    if (await page.step() === 'launch') await measure('launch', false);
    await page.atStep('workspace');
    await measure('workspace');

    // A kept note holds only what one synced record can (setup-search.ts keptNoteText), and the box says so. The
    // sample search finds its signup record; the paste is CJK text (3 bytes a character) past that limit.
    await page.browser.evaluate(`(() => { const input = document.querySelector('#workspace-query');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'signup screens');
      input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.press('.workspace-search button', 'Search');
    await page.until(`!!document.querySelector('.workspace-card')`, 'a search result');
    await page.press('.workspace-card button', 'Keep as note');
    await page.until(`!!document.querySelector('.kept-notes textarea')`, 'the kept note');
    await page.browser.evaluate(`(() => { const box = document.querySelector('.kept-notes textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, '日本語の記録'.repeat(20000));
      box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.browser.settle();
    keptNote = await page.browser.evaluate(`(() => { const box = document.querySelector('.kept-notes textarea');
      return { kept: box.value.length, bytes: new TextEncoder().encode(box.value).length,
        line: document.getElementById(box.getAttribute('aria-describedby') ?? '')?.textContent ?? null }; })()`);
  });

  for (const [label, result] of Object.entries(seen)) {
    expect(result.step, label).toBe(label === 'finish setup' ? 'finish-setup' : label.split(' ')[0]);
    expect(result.coarse, label).toBe(true);
    expect(result.barSteps, label).toBe(5);
    expect(result.back, label).toBe(label === 'install' || label === 'checkout' ? 0 : 1);
    expect(result.navy.length, label).toBeLessThanOrEqual(1);
    expect(result.short, label).toEqual([]);
    expect(result.small, label).toEqual([]);
  }
  expect(Object.keys(seen)).toEqual(expect.arrayContaining(['install', 'scan running', 'scan done', 'reveal', 'choice', 'checkout', 'finish setup', 'workspace']));
  expect(thumbs.length).toBeGreaterThan(0);
  expect([...new Set(thumbs)]).toEqual(['64x64']);
  // Cut below the 120,000 characters pasted, to within one synced record (CONTENT_BODY_MAX_BYTES), and the line under
  // the box says how many characters were kept.
  expect(keptNote!.kept).toBeGreaterThan(80_000);
  expect(keptNote!.kept).toBeLessThan(120_000);
  expect(keptNote!.bytes).toBeLessThanOrEqual(CONTENT_BODY_MAX_BYTES);
  expect(keptNote!.line).toBe(`Only the first ${keptNote!.kept.toLocaleString('en-US')} characters are kept.`);
// The sample walk takes about 20s (an 8s scan plus each screen's sample delays); 90s allows a slow shared runner.
}, 90_000);

(chromeExecutablePath ? it : it.skip)('Back goes where the flow says, the scan moves on by itself, and a failed hand-off stays on its own screen', async () => {
  // `&installer=on`: the sample installer applies the storage choice, which locks it. `&fail=choice`: the first
  // storage choice is refused once.
  await withSetupPage('&installer=on&fail=choice', { width: 1440, height: 900, phone: false }, async (page) => {
    const row = () => page.browser.evaluate('window.row()');
    const alerts = (): Promise<string[]> => page.browser.evaluate('window.alerts()');
    await install(page);
    await page.atStep('scan');
    // While the scan runs: Back dimmed with its reason, nothing to press forward.
    expect(await row()).toEqual({ back: 'dimmed', waiting: 'Back waits while the scan runs.', forward: [] });
    // Nothing is pressed: the finished scan opens the Reveal by itself.
    await page.atStep('reveal');
    // With the sample's four areas the bottom row stays on the first 1440×900 screen (Phase 8 checklist; the areas land
    // 900ms after the scan, setup-sample.ts REVEAL_GAP_MS).
    await page.until(`document.querySelectorAll('.reveal-area').length === 4`, 'the focus area rows');
    expect(await page.browser.evaluate(`Math.round([...document.querySelectorAll('.setup-actions')].pop().getBoundingClientRect().bottom + scrollY)`)).toBeLessThan(900);

    // Back from the Reveal shows the finished scan and stays there; Back again shows the finished installation.
    await page.press('.setup-back');
    await page.atStep('scan');
    expect((await row()).forward).toEqual(['Continue']);
    await page.press('.setup-back');
    await page.atStep('install');
    expect(await page.browser.evaluate(`document.querySelector('h1').textContent`)).toBe('Your agents and integrations are ready.');
    await page.press('.setup-actions .primary', 'Continue');
    await page.atStep('scan');
    // The page moves on during render, so the four frames atStep waits after the step would already show a move.
    await page.browser.settle();
    expect(await page.step()).toBe('scan');
    await page.press('.setup-actions .primary', 'Continue');
    await page.atStep('reveal');
    await page.press('.setup-actions .text-action', 'Annual or local setup');
    await page.atStep('choice');
    await page.press('.setup-back');
    await page.atStep('reveal');
    await page.press('.setup-actions .text-action', 'Annual or local setup');
    await page.atStep('choice');
    await page.press('.setup-actions .primary', 'Try Cloud Sync free for 30 days');
    await page.until(`window.alerts().includes('Couldn’t save your storage choice.')`, 'the refused choice');
    expect(await page.step()).toBe('choice');
    expect(await page.browser.evaluate(`[...document.querySelectorAll('.setup-error button')].some(el => el.textContent.trim() === 'Try again')`)).toBe(true);
    await page.press('.setup-back');
    await page.atStep('reveal');
    expect(await alerts()).toEqual([]);
    await page.press('.setup-back');
    await page.atStep('scan');
    expect(await alerts()).toEqual([]);
    await page.press('.setup-actions .primary', 'Continue');
    await page.atStep('reveal');
    await page.press('.setup-actions .text-action', 'Annual or local setup');
    await page.atStep('choice');
    await page.press('.setup-actions .primary', 'Try Cloud Sync free for 30 days');
    await page.atStep('checkout');
    expect(await alerts()).toEqual([]);
    await page.atStep('finish-setup');
    await page.press('.setup-back');
    await page.atStep('checkout');
    expect(await row()).toEqual({ back: 'none', waiting: null, forward: ['Continue'] });
    await page.press('.setup-actions .primary', 'Continue');
    await page.atStep('finish-setup');
  });
// About 15s: the 8s sample scan, then each press; 90s allows a slow shared runner.
}, 90_000);

(chromeExecutablePath ? it : it.skip)('a refused hand-off is sent again only when the person presses Try again', async () => {
  // `&scan=failed` stops the sample scan at 40% (3.2s), the quickest way past it; `&fail=choice` refuses the first choice.
  await withSetupPage('&scan=failed&fail=choice', { width: 1440, height: 900, phone: false }, async (page) => {
    await install(page);
    await page.atStep('scan');
    await page.until(`!!document.querySelector('.setup-actions .secondary')`, 'the stopped scan');
    await page.press('.setup-actions .secondary', 'Continue with new work');
    await page.atStep('reveal');
    await page.press('.setup-actions .text-action', 'Annual or local setup');
    await page.atStep('choice');
    await page.press('.setup-actions .primary', 'Try Cloud Sync free for 30 days');
    await page.until(`window.alerts().includes('Couldn’t save your storage choice.')`, 'the refused choice');
    // Nothing retries by itself: 2s is longer than any sample delay (checkout answers in 1.5s, setup-sample.ts), so a
    // timed retry would have moved the page by now.
    await Bun.sleep(2_000);
    expect(await page.step()).toBe('choice');
    await page.press('.setup-error button', 'Try again');
    await page.atStep('checkout');
    expect(await page.browser.evaluate('window.alerts()')).toEqual([]);
  });
// About 6s: the scan stops at 3.2s; 90s allows a slow shared runner.
}, 90_000);

(chromeExecutablePath ? it : it.skip)('the DeepSeek Harness profile keeps the worker\'s limit and says when a paste is cut', async () => {
  const seen: Record<string, any> = {};
  await withSetupPage('', { width: 390, height: 844, phone: true }, async (page) => {
    await page.browser.evaluate('window.mountInstall()');
    await page.until(`!!document.querySelector('#install-fixture .install-host input[type=text]')`, 'the profile field');
    // A paste: the value set as the browser sets it, then the input event React listens for.
    const paste = (selector: string, length: number) => page.browser.evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, 'p'.repeat(${length}));
      box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const field = (selector: string) => page.browser.evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)});
      const line = document.getElementById(box.getAttribute('aria-describedby') ?? '');
      return { kept: box.value.length, line: line?.textContent ?? null, role: line?.getAttribute('role') ?? null,
        size: line ? parseFloat(getComputedStyle(line).fontSize) : null }; })()`);
    const profile = '#install-fixture .install-host input[type=text]';
    await paste(profile, SETUP_DSH_PROFILE_MAX_CHARACTERS);
    await page.browser.settle();
    seen.profileWithin = await field(profile);
    await paste(profile, SETUP_DSH_PROFILE_MAX_CHARACTERS + 50);
    await page.browser.settle();
    seen.profileCut = await field(profile);
  });
  expect(seen.profileWithin).toEqual({ kept: SETUP_DSH_PROFILE_MAX_CHARACTERS, line: null, role: null, size: null });
  expect(seen.profileCut).toEqual({ kept: SETUP_DSH_PROFILE_MAX_CHARACTERS, line: `Only the first ${SETUP_DSH_PROFILE_MAX_CHARACTERS} characters are kept.`, role: 'status', size: 15 });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('the GUI submits installation preferences without asking for the terminal signup', async () => {
  await withSetupPage('', { width: 1440, height: 900, phone: false }, async (page) => {
    await page.browser.evaluate('window.mountInstall()');
    await page.until(`!!document.querySelector('#install-fixture .install-options')`, 'the install fixture');
    await page.press('#install-fixture .install-options button', 'Skills and preferences');
    await page.until(`!!document.querySelector('#install-fixture .install-model select')`, 'the expanded preferences');
    const form = '#install-fixture form';
    expect(await page.browser.evaluate(`document.querySelector('${form}').textContent`)).not.toMatch(/email|product updates|anything you’d like us to know/i);
    expect(await page.browser.evaluate(`document.querySelectorAll('${form} input[type=email], ${form} textarea').length`)).toBe(0);
    await page.press('#install-fixture button[type=submit]', 'Set up my agents');
    const submitted = await page.browser.evaluate('window.installs');
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({ agents: ['dsh'], skills: ['how-it-works'], telemetryEnabled: true });
    expect(submitted[0]).not.toHaveProperty('email');
    expect(submitted[0]).not.toHaveProperty('note');
  });
}, 60_000);
