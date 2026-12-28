import { expect, it } from 'bun:test';
import { chromeExecutablePath, failOnCiWithoutChrome, type DevToolsPage } from '../../helpers/chrome-devtools';
import { connectLoadedSettings, serveSettingsFixture, showSection, withSettingsFixture } from './settings-fixture';

failOnCiWithoutChrome('CI requires Chrome or Chromium for the native settings-save regression tests.');

(chromeExecutablePath ? it : it.skip)('shows the configured Claude auth method in both dropdowns through save and reopen', async () => {
  const settings = {
    CLAUDE_MEM_PROVIDER: 'claude',
    CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER: 'claude',
    CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'subscription',
  };
  const posts: unknown[] = [];
  const selects = (label: string) =>
    `[...document.querySelectorAll('.form-field')].filter(field => field.textContent.startsWith('${label}')).map(field => field.querySelector('select'))`;
  const auth = selects('Claude Auth Method');
  const openSettings = (run: (page: DevToolsPage) => Promise<void>) => withSettingsFixture(serveSettingsFixture({
    settings,
    post: async request => {
      const patch = await request.json();
      posts.push(patch);
      Object.assign(settings, patch);
      return Response.json({ success: true });
    },
  }), 'claude-mem-auth-method-', async page => {
    await page.evaluate(showSection('Record and summarize'));
    await page.settle();
    await run(page);
  }, { connect: connectLoadedSettings });

  async function check(page: DevToolsPage, method: string, label: string) {
    expect(await page.evaluate(`${auth}.map(select => select.value)`)).toEqual([method]);
    for (const field of ['AI Provider', 'Quota Fallback']) {
      expect(await page.evaluate(`${selects(field)}.map(select => select.selectedOptions[0].textContent)`)).toEqual([label]);
    }
  }

  await openSettings(async page => {
    await check(page, 'subscription', 'Claude (configured for account login)');
    for (const [method, label] of [
      ['api-key', 'Claude (configured for an API key)'],
      ['cli', 'Claude (configured for Claude Code CLI)'],
      ['gateway', 'Claude (configured for a gateway)'],
    ]) {
      await page.evaluate(`(() => {
        const auth = ${auth}[0];
        auth.value = '${method}';
        auth.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await page.settle();
      await check(page, method, label);
    }
    await page.evaluate('document.querySelector(".save-btn").click()');
    const deadline = Date.now() + 10000;
    while (!posts.length) {
      if (Date.now() > deadline) throw new Error('Save did not reach owned endpoint');
      await Bun.sleep(10);
    }
    expect(posts).toEqual([{ CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'gateway' }]);
  });
  await openSettings(page => check(page, 'gateway', 'Claude (configured for a gateway)'));
}, 80000);
