import { expect, it } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { SETTINGS_SCHEMA, type SettingKey } from '../../../src/shared/settings-schema.js';
import type { ObserverUsageSummary, ObserverUsageWindow } from '../../../src/shared/observer-usage-types.js';
import { LANGUAGE_STORAGE_KEY } from '../../../src/ui/i18n/locale.js';
import { ObserverUsagePanel } from '../../../src/ui/viewer/components/ObserverUsagePanel.js';
import { parseViewRoute } from '../../../src/ui/viewer/utils/memory-route.js';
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
const savingsSettings: SettingKey[] = ['CLAUDE_MEM_PROVIDER', 'CLAUDE_MEM_FIELD_CONDENSE_ENABLED', 'CLAUDE_MEM_SKIP_TOOLS', 'CLAUDE_MEM_EXCLUDED_PROJECTS'];
// The fixture opens on "Next session"; Start shows the compact readout and "Record and summarize" the full one.
const navLinkReady = `[...document.querySelectorAll('.settings-categories a')].length > 0`;

it('renders links to settings defaults when a window has a current or legacy cost estimate or used allowance', () => {
  const empty: ObserverUsageWindow = {
    days: 30, calls: 0, incompleteCalls: 0, unpricedCalls: 0, subscriptionCalls: 0, estimatedUsd: null,
    tokens: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    legacy: { discoveryTokens: 0, unpricedTokens: 0, estimatedUsd: null },
  };
  const render = (long: ObserverUsageWindow) => renderToStaticMarkup(createElement(ObserverUsagePanel, {
    usage: { state: 'ready', summary: { ...summary, windows: { 7: { ...empty, days: 7 }, 30: long } }, reload: () => {} },
    compact: true,
  }));

  expect(render(empty)).not.toContain('Ways to lower this');
  expect(render({ ...empty, calls: 1, unpricedCalls: 1 })).not.toContain('Ways to lower this');
  const defaults = SettingsDefaultsManager.getAllDefaults();
  for (const window of [
    { ...empty, calls: 1, estimatedUsd: 0 },
    { ...empty, legacy: { discoveryTokens: 300, unpricedTokens: 0, estimatedUsd: 0.12 } },
    { ...empty, calls: 1, unpricedCalls: 1, subscriptionCalls: 1 },
  ]) {
    const markup = render(window);
    expect(markup).toContain('Ways to lower this');
    const links = Array.from(markup.matchAll(/href="([^"]+)"/g), ([, hash]) => parseViewRoute(hash));
    expect(links).toEqual(savingsSettings.map(setting => ({ view: 'settings', section: SETTINGS_SCHEMA[setting].group, setting })));
    for (const link of links) {
      expect(link.view === 'settings' && !!link.setting && Object.hasOwn(defaults, link.setting)).toBe(true);
    }
  }
});

it('labels a subscription estimate as the API list-price equivalent', () => {
  const apiOnly = { ...short, days: 30 as const, subscriptionCalls: 0, estimatedUsd: 0.42 };
  const markup = renderToStaticMarkup(createElement(ObserverUsagePanel, {
    usage: { state: 'ready', summary: { ...summary, windows: { 7: { ...short, estimatedUsd: 0.42 }, 30: apiOnly } },
      reload: () => {} },
    compact: true,
  }));
  expect(markup).toContain('<dt>Estimated cost (API list-price equivalent)</dt><dd>$0.42');
  expect(markup).toContain('<dt>Estimated cost</dt><dd>$0.42');
});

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
    await page.evaluate(showSection('はじめに'));
    await waitFor(page, `${panel}?.textContent.includes('読み込み中')`);
    expect(await page.evaluate(`${panel}.textContent`)).not.toContain('推定費用');
    expect(await page.evaluate(`${panel}.textContent`)).not.toContain('費用を抑える方法');
    await page.evaluate(showSection('記録と要約'));
    await waitFor(page, `${panel}?.dataset.observerUsage === 'full'`);
    release();
    await waitFor(page, `${panel}?.textContent.includes('1,234')`);
    const full = await page.evaluate(`${panel}.textContent`) as string;
    for (const label of ['過去7日間', '過去30日間', '1,234', '2,234', '入力トークン', 'キャッシュ作成',
      'キャッシュ読み込み', '出力トークン', '推定費用（API の定価換算）', '一部の推定', '利用枠', '概算', '300', '$0.01未満', '$0.12',
      '推定費用は API の定価で換算しています。', '費用を抑える方法', '長いツール出力の要約', '記録から除外するツール',
      '記録から除外するプロジェクト']) {
      expect(full).toContain(label);
    }
    await page.evaluate(showSection('はじめに'));
    await waitFor(page, `${panel}?.dataset.observerUsage === 'compact' && !${panel}.querySelector('[role=status]')`);
    const compact = await page.evaluate(`${panel}.textContent`) as string;
    for (const label of ['過去7日間', '過去30日間', '1,234', '2,234', '推定費用', '概算', '費用を抑える方法']) expect(compact).toContain(label);
    expect(compact).not.toContain('入力トークン');
    expect(requests).toBe(3);
  } finally {
    release();
    page?.close();
    await chrome?.close();
    server.stop(true);
  }
}, 45000);

browserTest('links allowance-only usage to existing editable settings', async () => {
  const allowance = { ...short, estimatedUsd: null, legacy: { discoveryTokens: 0, unpricedTokens: 0, estimatedUsd: null } };
  const { server, ready } = serveSettingsFixture({
    settings: {},
    post: () => Response.json({ success: true }),
    route: request => {
      if (new URL(request.url).pathname === '/api/observer/usage') {
        return Response.json({ ...summary, windows: { 7: allowance, 30: { ...allowance, days: 30 } } });
      }
    },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-usage-links-', ['--window-size=1280,900']);
    page = await connectLoadedSettings(chrome, server.url.href);
    const panel = `document.querySelector(${JSON.stringify(visibleUsage)})`;
    await page.evaluate(showSection('Start'));
    await waitFor(page, `${panel}?.textContent.includes('Some calls used subscription allowance.')`);
    const links = `${panel}.querySelectorAll('.observer-usage-savings li > a')`;
    const targets = await page.evaluate(`Array.from(${links}, link => new URLSearchParams(link.hash.split('?')[1]).get('setting'))`) as string[];
    expect(targets).toEqual(savingsSettings);
    for (const [index, key] of targets.entries()) {
      await page.evaluate(`${links}[${index}].click()`);
      await waitFor(page, `document.activeElement.id === ${JSON.stringify(key)} && !document.activeElement.matches(':disabled')`);
    }
  } finally {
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
      requests++;
      if (requests === 3) return new Response(null, { status: 503 });
      const window = { ...short, tokens: { ...short.tokens, inputTokens: 1000 * requests } };
      return Response.json({ ...summary, windows: { 7: window, 30: { ...window, days: 30 } } });
    },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-usage-refresh-', ['--window-size=1280,900']);
    page = await connectLoadedSettings(chrome, server.url.href);
    const total = `document.querySelector(${JSON.stringify(`${visibleUsage} .observer-usage-total`)})`;
    await page.evaluate(showSection('Start'));
    await waitFor(page, `${total}?.textContent.includes('1,234')`);
    await page.evaluate(showSection('Search'));
    await waitFor(page, `!${total}`);
    expect(requests).toBe(1);

    await page.evaluate(showSection('Start'));
    await waitFor(page, `${total}?.textContent.includes('2,234')`);
    await page.evaluate(showSection('Record and summarize'));
    const panel = `document.querySelector(${JSON.stringify(visibleUsage)})`;
    await waitFor(page, `${panel}?.textContent.includes('Observer usage is unavailable.')`);
    expect(await page.evaluate(`!!${total}`)).toBe(false);
    expect(requests).toBe(3);
    await page.evaluate(`${panel}.querySelector('button').click()`);
    await waitFor(page, `${total}?.textContent.includes('4,234')`);
    expect(requests).toBe(4);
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
    await waitFor(page, navLinkReady);
    await page.evaluate(showSection('Start'));
    const retry = `document.querySelector(${JSON.stringify(`${visibleUsage} button`)})`;
    await waitFor(page, `!!${retry} && !!document.querySelector('.save-status button')`);
    expect(await page.evaluate(`${retry}.matches(':disabled')`)).toBe(false);
    await page.evaluate(`${retry}.click()`);
    await waitFor(page, `!!document.querySelector(${JSON.stringify(`${visibleUsage} .observer-usage-total`)})`);
    expect(requests).toBe(2);
    expect(await page.evaluate(`document.querySelector('.settings-category-panel:not([hidden]) fieldset.settings-fields').disabled`)).toBe(true);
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
      const unknown = { ...short, estimatedUsd: null, subscriptionCalls: 0, unpricedCalls: short.calls,
        legacy: { ...short.legacy, estimatedUsd: null } };
      return Response.json({ ...summary, windows: { 7: unknown, 30: { ...unknown, days: 30 } } });
    },
  });
  let chrome: OwnedChrome | undefined;
  let page: DevToolsPage | undefined;
  try {
    chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-usage-older-', ['--window-size=1280,900']);
    page = await connectLoadedSettings(chrome, server.url.href);
    const panel = `document.querySelector(${JSON.stringify(visibleUsage)})`;
    await page.evaluate(showSection('Start'));
    await waitFor(page, `${panel}?.textContent.includes('Observer usage is unavailable.')`);
    await page.evaluate(`${panel}.querySelector('button').click()`);
    await waitFor(page, `${panel}?.textContent.includes('Unknown')`);
    expect(await page.evaluate(`${panel}.textContent`)).not.toContain('$0.00');
    expect(await page.evaluate(`${panel}.textContent`)).not.toContain('Ways to lower this');

    missingEndpoint = true;
    await page.send('Page.reload', {});
    await waitFor(page, `${panel}?.textContent.includes('Observer usage is unavailable.')`);
    expect(requests).toBe(3);
    await page.evaluate(showSection('Next session'));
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
