import { expect, it } from 'bun:test';
import { chromeExecutablePath, connectToPage, failOnCiWithoutChrome } from '../../helpers/chrome-devtools';
import { connectLoadedSettings, launchSettingsFixture, serveSettingsFixture, SETTINGS_START_HASH } from './settings-fixture';

failOnCiWithoutChrome('CI requires Chrome or Chromium for the settings form.');

const count = 'CLAUDE_MEM_CONTEXT_OBSERVATIONS';
const key = 'CLAUDE_MEM_OPENROUTER_API_KEY';
const locked = 'CLAUDE_MEM_SEARCH_RECENCY_DAYS';
const sessionsDefault = '10';
const sessionsKey = 'CLAUDE_MEM_CONTEXT_SESSION_COUNT';
const endpoint = 'CLAUDE_MEM_OPENROUTER_BASE_URL';
const metadata = {
  defaults: { [count]: '37', [locked]: '90' },
  envOverriddenKeys: [locked],
  fileOnlyKeys: [], restartRequiredKeys: [locked], configuredSecretKeys: [key], restartPendingKeys: [],
};

(chromeExecutablePath ? it : it.skip)('waits for metadata, resets to the server default and searches without exposing credentials', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const posts: unknown[] = [];
  const probes: string[] = [];
  const { server, ready } = serveSettingsFixture({
    settings: {
      [count]: '7', [sessionsKey]: sessionsDefault, [key]: '******MASK', [locked]: '30',
      [endpoint]: 'https://example.invalid/v1', CLAUDE_MEM_PROVIDER: 'openrouter',
    },
    post: async request => { posts.push(await request.json()); return Response.json({ success: true }); },
    route: async request => {
      const url = new URL(request.url);
      if (url.pathname === '/api/settings/metadata') {
        await held;
        return Response.json({ ...metadata, defaults: { ...metadata.defaults, [sessionsKey]: sessionsDefault, [endpoint]: '' } });
      }
      if (url.pathname === '/api/chroma/status') {
        probes.push(url.search);
        return Response.json({ status: 'healthy', connected: true });
      }
    },
  });
  const chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-clarity-');
  const page = await connectToPage(chrome, server.url.href + SETTINGS_START_HASH);
  const { evaluate, settle } = page;
  const until = async (expression: string) => {
    const deadline = Date.now() + 5000;
    while (!await evaluate(expression)) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${expression}`);
      await Bun.sleep(15);
    }
  };
  const field = (name: string) => `document.getElementById(${JSON.stringify(name)})`;
  const reset = (name: string) => `${field(name)}.closest('.form-field').querySelector('.settings-field-reset')`;
  const choose = (name: string) => evaluate(`document.querySelector('.settings-categories a[href="#/settings/${name}"]').click()`);
  const input = (selector: string, value: string) => evaluate(`
    { const field = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true })); }
  `);
  try {
    await settle();
    expect(await evaluate('document.querySelector(".save-btn").disabled')).toBe(true);
    release();
    await until('!document.querySelector(".save-btn").disabled');
    await choose('next-session');
    await settle();
    expect(await evaluate(`!!${reset(sessionsKey)}`)).toBe(false);
    await evaluate(`${reset(count)}.click()`);
    expect(await evaluate(`${field(count)}.value`)).toBe('37');
    expect(await evaluate(`!!${reset(count)}`)).toBe(false);
    expect(posts).toEqual([]);
    for (const query of ['Observations', count, '記録']) {
      if (query === '記録') {
        await evaluate("localStorage.setItem('claude-mem-ui-language', 'ja'); window.dispatchEvent(new StorageEvent('storage'));");
        await settle();
      }
      await input('input[type="search"]', query);
      await settle();
      expect(await evaluate(`!!document.querySelector('[data-setting-result="${count}"]')`)).toBe(true);
      await evaluate(`document.querySelector('[data-setting-result="${count}"]').click()`);
      await settle();
      expect(await evaluate('document.activeElement.id')).toBe(count);
    }
    await input('input[type="search"]', '');
    await choose('record-and-summarize');
    await settle();
    expect(await evaluate(`${field(key)}.value`)).toBe('');
    expect(await evaluate(`!!${reset(endpoint)}`)).toBe(false);
    expect(await evaluate('document.body.textContent.includes("******MASK")')).toBe(false);
    await choose('search');
    await settle();
    expect(await evaluate(`${field(locked)}.disabled`)).toBe(true);
    expect(await evaluate(`!!${reset(locked)}`)).toBe(false);
    expect(probes.length).toBeGreaterThan(0);
    expect([...new Set(probes)]).toEqual(['']);
    await evaluate('document.querySelector(".save-btn").click()');
    await until('!!document.querySelector(".save-status .success")');
    expect(posts).toEqual([{ [count]: '37' }]);
  } finally {
    release();
    page.close();
    await chrome.close();
    server.stop(true);
  }
}, 60_000);

(chromeExecutablePath ? it : it.skip)('uses short Japanese sidebar text and shows the saved provider and model option labels', async () => {
  const { server, ready } = serveSettingsFixture({
    script: "localStorage.setItem('claude-mem-ui-language', 'ja'); fetch('/ready');",
    settings: { CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_MODEL: 'haiku' },
    post: () => Response.json({ success: true }),
  });
  const chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-labels-');
  const page = await connectLoadedSettings(chrome, server.url.href);
  const { evaluate, settle } = page;
  try {
    await page.send('Emulation.setDeviceMetricsOverride', { width: 768, height: 844, deviceScaleFactor: 1, mobile: false });
    await settle();
    expect(await evaluate(`document.querySelector('.settings-categories [aria-current="page"]').textContent`)).toBe('引き継ぐ内容');
    expect(await evaluate(`document.querySelector('.settings-category-panel:not([hidden]) h2').textContent`)).toBe('次のセッションに引き継ぐ内容');
    expect(await evaluate(`
      document.querySelector('.settings-preview-link').getBoundingClientRect().top >
      document.querySelector('.settings-categories').getBoundingClientRect().bottom
    `)).toBe(true);
    const choices = await evaluate(`['CLAUDE_MEM_PROVIDER', 'CLAUDE_MEM_MODEL'].map(
      id => document.getElementById(id).selectedOptions[0].textContent
    )`);
    expect(choices).toEqual(['Claude（アカウント認証）', 'haiku（最速）']);
    await evaluate(`document.querySelector('.settings-categories a[href="#/settings/start"]').click()`);
    await settle();
    expect(await evaluate(`[...document.querySelectorAll('.settings-summary dd')].slice(0, 2).map(dd => dd.textContent)`)).toEqual(choices);
  } finally {
    page.close();
    await chrome.close();
    server.stop(true);
  }
}, 60_000);

(chromeExecutablePath ? it : it.skip)('localizes refusals and keeps other edits when a stale edit is discarded', async () => {
  let writes = 0;
  let reads = 0;
  const { server, ready } = serveSettingsFixture({
    script: "localStorage.setItem('claude-mem-ui-language', 'ja'); fetch('/ready');",
    settings: { [count]: '7', [locked]: '90' },
    route: request => new URL(request.url).pathname === '/api/settings/metadata'
      ? Response.json({ ...metadata, envOverriddenKeys: ++reads === 1 ? [] : [locked] }) : undefined,
    post: async request => {
      const draft = await request.json();
      writes++;
      if (writes === 1) return Response.json({ error: 'Legacy range error', issues: [
        { key: count, code: 'range', params: { min: 0, max: 200 } },
      ] }, { status: 400 });
      if (writes === 2) return Response.json({ error: 'Legacy env error', issues: [
        { key: locked, code: 'env-overridden', params: {} },
      ] }, { status: 400 });
      expect(draft).toEqual({ [count]: '13' });
      return Response.json({ success: true });
    },
  });
  const chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-issues-');
  const page = await connectToPage(chrome, server.url.href + SETTINGS_START_HASH);
  const { evaluate, settle } = page;
  const wait = async (expression: string) => {
    const deadline = Date.now() + 5000;
    while (!await evaluate(expression)) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${expression}`);
      await Bun.sleep(15);
    }
  };
  const edit = (key: string, value: string) => evaluate(`
    { const field = document.getElementById(${JSON.stringify(key)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true })); }
  `);
  const save = () => evaluate('document.querySelector(".save-btn").click()');
  try {
    await wait('!document.querySelector(".save-btn").disabled');
    await edit(count, '201');
    await settle();
    await save();
    await wait(`document.getElementById('${count}-error')?.textContent.includes('200 の範囲')`);
    await edit(count, '13');
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/search"]\').click()');
    await settle();
    await edit(locked, '30');
    await settle();
    await save();
    await wait(`document.getElementById('${locked}-error')?.textContent.includes('環境変数')`);
    expect(await evaluate("document.querySelector('.save-btn').getAttribute('aria-disabled')")).toBe('true');
    await evaluate(`document.querySelector('[data-setting-key="${locked}"] .settings-field-reset').click()`);
    await settle();
    expect(await evaluate(`document.getElementById('${count}').value`)).toBe('13');
    await save();
    await wait('!!document.querySelector(".save-status .success")');
    expect(writes).toBe(3);
  } finally {
    page.close();
    await chrome.close();
    server.stop(true);
  }
}, 60_000);

(chromeExecutablePath ? it : it.skip)('previews a preset without editing then saves only confirmed unlocked fields', async () => {
  const posts: unknown[] = [];
  const sessions = 'CLAUDE_MEM_CONTEXT_SESSION_COUNT';
  const output = 'CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS';
  const { server, ready } = serveSettingsFixture({
    settings: { [count]: '50', [sessions]: '10', [output]: '4096', CLAUDE_MEM_PROVIDER: 'gemini' },
    route: request => new URL(request.url).pathname === '/api/settings/metadata' ? Response.json({
      ...metadata, defaults: { ...metadata.defaults, [sessions]: '10', [output]: '4096' }, envOverriddenKeys: [count],
    }) : undefined,
    post: async request => { posts.push(await request.json()); return Response.json({ success: true }); },
  });
  const chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-preset-');
  const page = await connectToPage(chrome, server.url.href + SETTINGS_START_HASH);
  const { evaluate, settle } = page;
  try {
    await settle();
    await evaluate('document.getElementById("CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY").click()');
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/start"]\').click()');
    await settle();
    const preview = () => evaluate('document.querySelector(\'[data-settings-preset="lower-cost"]\').click()');
    await preview();
    await settle();
    const rows = await evaluate('Array.from(document.querySelectorAll(".settings-preset-diff li"), li => li.textContent)');
    expect(rows).toEqual(['Sessions 10 → 5', 'Observer output cap 4,096 → 3,072']);
    expect(await evaluate('document.querySelector(".settings-changes").textContent')).toBe('1 unsaved change');
    await evaluate('document.querySelector(".inline-confirm-cancel").click()');
    await settle();
    expect(await evaluate('document.querySelector(".settings-changes").textContent')).toBe('1 unsaved change');
    await preview();
    await settle();
    await evaluate('document.querySelector(".inline-confirm-danger").click()');
    await settle();
    expect(posts).toEqual([]);
    expect(await evaluate('document.querySelector(".settings-changes").textContent')).toBe('3 unsaved changes');
    await evaluate('document.querySelector(".save-btn").click()');
    await settle();
    expect(posts).toEqual([{ [sessions]: '5', [output]: '3072', CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY: 'false' }]);
  } finally {
    page.close();
    await chrome.close();
    server.stop(true);
  }
}, 60_000);

(chromeExecutablePath ? it : it.skip)('offers restart only after a saved effective startup change', async () => {
  let pending = false;
  let restartPageReads = 0;
  let restartWrites = 0;
  let writes = 0;
  const { server, ready } = serveSettingsFixture({
    settings: () => Response.json({ [count]: '7', [locked]: pending ? '30' : '90' }),
    route: request => {
      const url = new URL(request.url);
      if (url.pathname === '/api/settings/metadata') return Response.json({
        ...metadata, envOverriddenKeys: [], restartPendingKeys: pending ? [locked] : [],
      });
      if (url.pathname === '/restart') { restartPageReads++; return new Response('inert restart page'); }
      if (url.pathname === '/api/admin/restart') { restartWrites++; return Response.json({ success: true }); }
    },
    post: async request => {
      const changes = await request.json();
      writes++;
      if (writes === 2) return Response.json({ error: 'Owned refusal' }, { status: 400 });
      if (locked in changes) pending = changes[locked] === '30';
      return Response.json({ success: true });
    },
  });
  const chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-settings-restart-');
  const page = await connectToPage(chrome, server.url.href + SETTINGS_START_HASH);
  const { evaluate, settle } = page;
  const wait = async (expression: string) => {
    const deadline = Date.now() + 5000;
    while (!await evaluate(expression)) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${expression}`);
      await Bun.sleep(10);
    }
  };
  const edit = (key: string, value: string) => evaluate(`
    { const field = document.getElementById(${JSON.stringify(key)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true })); }
  `);
  const save = () => evaluate('document.querySelector(".save-btn").click()');
  const link = 'document.querySelector(\'.settings-footer .settings-restart\')';
  try {
    await wait('!document.querySelector(".save-btn").disabled');
    expect(await evaluate(`!!${link}`)).toBe(false);
    await edit(count, '8');
    await save();
    await wait('!!document.querySelector(".save-status .success")');
    expect(await evaluate(`!!${link}`)).toBe(false);
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/search"]\').click()');
    await settle();
    await edit(locked, '30');
    await save();
    await wait('!!document.querySelector(".save-status .error")');
    expect(await evaluate(`!!${link}`)).toBe(false);
    await save();
    await wait(`!!${link}`);
    expect(restartPageReads).toBe(0);
    await page.send('Page.reload');
    await wait(`!!${link}`);
    await edit(locked, '90');
    await settle();
    expect(await evaluate(`${link}.getAttribute('aria-disabled')`)).toBe('true');
    await save();
    await wait(`!${link} && !!document.querySelector(".save-status .success")`);
    await edit(locked, '30');
    await save();
    await wait(`!!${link}`);
    await evaluate(`${link}.click()`);
    await wait('location.pathname === "/restart"');
    expect(restartPageReads).toBe(1);
    expect(restartWrites).toBe(0);
  } finally {
    page.close();
    await chrome.close();
    server.stop(true);
  }
}, 60_000);
