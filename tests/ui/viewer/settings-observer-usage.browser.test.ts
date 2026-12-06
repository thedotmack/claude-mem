import { expect, it } from 'bun:test';
import type { ObserverUsageSummary, ObserverUsageWindow } from '../../../src/shared/observer-usage-types.js';
import { LANGUAGE_STORAGE_KEY } from '../../../src/ui/i18n/locale.js';
import {
  chromeExecutablePath, connectToPage, failOnCiWithoutChrome, type DevToolsPage, type OwnedChrome,
} from '../../helpers/chrome-devtools.js';
import { connectLoadedSettings, launchSettingsFixture, serveSettingsFixture, SETTINGS_START_HASH, showSection } from './settings-fixture.js';

failOnCiWithoutChrome('CI requires Chrome or Chromium for the observer usage settings tests.');
const browserTest = chromeExecutablePath ? it : it.skip;

const short: ObserverUsageWindow = {
  days: 7, calls: 3, incompleteCalls: 1, unpricedCalls: 2, subscriptionCalls: 1, estimatedUsd: 0.001,
  tokens: { inputTokens: 1000, cacheCreationTokens: 20, cacheReadTokens: 200, outputTokens: 14 },
  legacy: { discoveryTokens: 300, unpricedTokens: 50, estimatedUsd: 0.12 },
};
const summary: ObserverUsageSummary = {
  asOfMs: 1796515200000, trackedSinceMs: 1796515100000, currency: 'USD',
  windows: { 7: short, 30: { ...short, days: 30, tokens: { ...short.tokens, inputTokens: 2000 } } },
};
const visibleUsage = '.settings-category-panel:not([hidden]) [data-observer-usage]';

async function waitFor(page: DevToolsPage, condition: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!await page.evaluate(condition)) {
    if (Date.now() > end) throw new Error(`Observer usage condition failed: ${condition}`);
    await Bun.sleep(15);
  }
}

browserTest('shows measured and approximate usage separately in both settings sections', async () => {
  let requests = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const { server, ready } = serveSettingsFixture({
    settings: {},
    post: () => Response.json({ success: true }),
    script: `localStorage.setItem(${JSON.stringify(LANGUAGE_STORAGE_KEY)}, 'ja'); fetch('/ready');`,
    route: async request => {
      if (new URL(request.url).pathname !== '/api/observer/usage') return;
      requests++;
      await pending;
      return Response.json(summary);
    },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-usage-ja-', ['--window-size=1280,900']);
    page = await connectLoadedSettings(chrome, server.url.href);
    const panel = `document.querySelector(${JSON.stringify(visibleUsage)})`;
    await waitFor(page, `${panel}?.textContent.includes('読み込み中')`);
    expect(await page.evaluate(`${panel}.textContent`)).not.toContain('推定費用');
    await page.evaluate(showSection('AI の提供元'));
    await waitFor(page, `${panel}?.dataset.observerUsage === 'full'`);
    release();
    await waitFor(page, `${panel}?.textContent.includes('1,234')`);
    const full = await page.evaluate(`${panel}.textContent`) as string;
    for (const label of ['過去7日間', '過去30日間', '1,234', '2,234', '入力トークン', 'キャッシュ作成',
      'キャッシュ読み込み', '出力トークン', '推定費用', '一部の推定', '利用枠', '概算', '300', '$0.01未満', '$0.12',
      '推定費用は API の定価で換算しています。']) {
      expect(full).toContain(label);
    }
    await page.evaluate(showSection('読み込み'));
    await waitFor(page, `${panel}?.dataset.observerUsage === 'compact' && !${panel}.querySelector('[role=status]')`);
    const compact = await page.evaluate(`${panel}.textContent`) as string;
    for (const label of ['過去7日間', '過去30日間', '1,234', '2,234', '推定費用', '概算']) expect(compact).toContain(label);
    expect(compact).not.toContain('入力トークン');
    expect(requests).toBe(3);
  } finally {
    release();
    page?.close();
    await chrome?.close();
    server.stop(true);
  }
}, 45000);

browserTest('refreshes measured usage on re-entry and on a direct switch between usage sections', async () => {
  let requests = 0;
  const { server, ready } = serveSettingsFixture({
    settings: {},
    post: () => Response.json({ success: true }),
    route: request => {
      if (new URL(request.url).pathname !== '/api/observer/usage') return;
      const window = { ...short, tokens: { ...short.tokens, inputTokens: 1000 * ++requests } };
      return Response.json({ ...summary, windows: { 7: window, 30: { ...window, days: 30 } } });
    },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-usage-refresh-', ['--window-size=1280,900']);
    page = await connectLoadedSettings(chrome, server.url.href);
    const total = `document.querySelector(${JSON.stringify(`${visibleUsage} .observer-usage-total`)})`;
    await waitFor(page, `${total}?.textContent.includes('1,234')`);
    await page.evaluate(showSection('Display'));
    await waitFor(page, `!${total}`);
    expect(requests).toBe(1);

    await page.evaluate(showSection('Loading'));
    await waitFor(page, `${total}?.textContent.includes('2,234')`);
    await page.evaluate(showSection('AI provider'));
    await waitFor(page, `${total}?.textContent.includes('3,234')`);
    expect(requests).toBe(3);
  } finally {
    page?.close();
    await chrome?.close();
    server.stop(true);
  }
}, 45000);

browserTest('lets usage retry when loading settings failed', async () => {
  let requests = 0;
  const { server, ready } = serveSettingsFixture({
    settings: () => new Response(null, { status: 503 }),
    post: () => Response.json({ success: true }),
    route: request => {
      if (new URL(request.url).pathname !== '/api/observer/usage') return;
      return ++requests === 1 ? new Response(null, { status: 503 }) : Response.json(summary);
    },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-usage-retry-', ['--window-size=1280,900']);
    page = await connectToPage(chrome, server.url.href + SETTINGS_START_HASH);
    const retry = `document.querySelector(${JSON.stringify(`${visibleUsage} button`)})`;
    await waitFor(page, `!!${retry} && !!document.querySelector('.save-status button')`);
    expect(await page.evaluate(`${retry}.matches(':disabled')`)).toBe(false);
    await page.evaluate(`${retry}.click()`);
    await waitFor(page, `!!document.querySelector(${JSON.stringify(`${visibleUsage} .observer-usage-total`)})`);
    expect(requests).toBe(2);
    expect(await page.evaluate(`document.querySelector('.settings-category-panel:not([hidden]) input').matches(':disabled')`)).toBe(true);
  } finally {
    page?.close();
    await chrome?.close();
    server.stop(true);
  }
}, 45000);

browserTest('handles missing rates or an older worker without blocking Save', async () => {
  let requests = 0;
  let missingEndpoint = false;
  let saved: unknown;
  const { server, ready } = serveSettingsFixture({
    settings: { CLAUDE_MEM_CONTEXT_OBSERVATIONS: '12' },
    post: async request => {
      saved = await request.json();
      return Response.json({ success: true });
    },
    route: request => {
      if (new URL(request.url).pathname !== '/api/observer/usage') return;
      requests++;
      if (missingEndpoint) return new Response(null, { status: 404 });
      if (requests === 1) return new Response(null, { status: 503 });
      const unknown = { ...short, estimatedUsd: null, unpricedCalls: short.calls };
      return Response.json({ ...summary, windows: { 7: unknown, 30: { ...unknown, days: 30 } } });
    },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-usage-older-', ['--window-size=1280,900']);
    page = await connectLoadedSettings(chrome, server.url.href);
    const panel = `document.querySelector(${JSON.stringify(visibleUsage)})`;
    await waitFor(page, `${panel}?.textContent.includes('Observer usage is unavailable.')`);
    await page.evaluate(`${panel}.querySelector('button').click()`);
    await waitFor(page, `${panel}?.textContent.includes('Unknown')`);
    expect(await page.evaluate(`${panel}.textContent`)).not.toContain('$0.00');

    missingEndpoint = true;
    await page.send('Page.reload', {});
    await waitFor(page, `${panel}?.textContent.includes('Observer usage is unavailable.')`);
    expect(requests).toBe(3);
    const observerCount = 'document.querySelector(".settings-category-panel:not([hidden]) input[type=number]")';
    await waitFor(page, `${observerCount}?.value === '12' && !${observerCount}.matches(':disabled')`);
    await page.evaluate(`${observerCount}.focus()`);
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, commands: ['selectAll'] });
    await page.send('Input.insertText', { text: '13' });
    await waitFor(page, 'document.querySelector(".save-btn")?.getAttribute("aria-disabled") !== "true"');
    await page.evaluate('document.querySelector(".save-btn").click()');
    await waitFor(page, '!!document.querySelector(".save-status .success")');
    expect(saved).toEqual({ CLAUDE_MEM_CONTEXT_OBSERVATIONS: '13' });
  } finally {
    page?.close();
    await chrome?.close();
    server.stop(true);
  }
}, 45000);
