import { expect, it, mock } from 'bun:test';
import { chromeExecutablePath, connectToPage, failOnCiWithoutChrome, type DevToolsPage, type OwnedChrome } from '../../helpers/chrome-devtools';
import { connectLoadedSettings, launchSettingsFixture, serveSettingsFixture, SETTINGS_START_HASH, withSettingsFixture } from './settings-fixture';
import { MEANING_SEARCH_STATES, MEANING_SEARCH_STATE_WORDS, type MeaningSearchState, type MeaningSearchStatus } from '../../../src/ui/meaning-search-state';
import { DEFAULT_THEME_APPEARANCE, THEME_APPEARANCE_STORAGE_KEY } from '../../../src/ui/theme-appearance';

failOnCiWithoutChrome('CI requires Chrome or Chromium for the settings form.');

const count = 'CLAUDE_MEM_CONTEXT_OBSERVATIONS';
const key = 'CLAUDE_MEM_OPENROUTER_API_KEY';
const locked = 'CLAUDE_MEM_SEARCH_RECENCY_DAYS';
const sessionsDefault = '10';
const sessionsKey = 'CLAUDE_MEM_CONTEXT_SESSION_COUNT';
const endpoint = 'CLAUDE_MEM_OPENROUTER_BASE_URL';
const openRouterModel = 'CLAUDE_MEM_OPENROUTER_MODEL';
const metadata = {
  defaults: { [count]: '37', [locked]: '90' },
  envOverriddenKeys: [locked],
  fileOnlyKeys: [], restartRequiredKeys: [locked], configuredSecretKeys: [key], restartPendingKeys: [],
  clearableSecretKeys: [], remainingSecretKeys: [key],
};

async function waitFor(page: DevToolsPage, expression: string) {
  const deadline = Date.now() + 5000;
  while (!await page.evaluate(expression)) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${expression}`);
    await Bun.sleep(15);
  }
}

(chromeExecutablePath ? it : it.skip)('shows worker settings read-only at a non-loopback viewer address', async () => {
  const post = mock(() => Response.json({ success: true }));
  const fixture = serveSettingsFixture({
    settings: { [count]: '37' }, post,
    route: request => new URL(request.url).pathname === '/api/settings/metadata'
      ? Response.json({ ...metadata, restartPendingKeys: [locked] }) : undefined,
  });
  const remoteUrl = fixture.server.url.href.replace('127.0.0.1', 'viewer.example.test');
  await withSettingsFixture(fixture, 'claude-mem-settings-remote-', async page => {
    const { evaluate } = page;
    const field = `document.getElementById('${count}')`;
    await waitFor(page, `${field}?.value === '37' && !!document.querySelector(".settings-category-hint")`);
    expect(await evaluate(`${field}.matches(':disabled')`)).toBe(true);
    expect(await evaluate('document.querySelector(".save-btn").disabled')).toBe(true);
    expect(await evaluate('!!document.querySelector(".settings-restart")')).toBe(false);
    expect(await evaluate('document.querySelector(".settings-footer-state").textContent')).toContain('Open the viewer on the worker machine');
    await evaluate('document.querySelector(".save-btn").click()');
    expect(post).not.toHaveBeenCalled();
  }, {
    launch: (_url, ready, prefix) => launchSettingsFixture(remoteUrl, ready, prefix, [
      '--no-proxy-server', '--host-resolver-rules=MAP viewer.example.test 127.0.0.1',
    ]),
    connect: chrome => connectToPage(chrome, remoteUrl + SETTINGS_START_HASH),
  });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('shows capture and file-read gating enabled unless settings explicitly turn them off', async () => {
  const capture = 'CLAUDE_MEM_OBSERVER_ENABLED';
  const fileRead = 'CLAUDE_MEM_FILE_READ_GATE_ENABLED';
  const posts: unknown[] = [];
  const fixture = serveSettingsFixture({
    settings: { [capture]: 'False', [fileRead]: 0 },
    post: async request => { posts.push(await request.json()); return Response.json({ success: true }); },
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-switches-', async page => {
    for (const id of [fileRead, capture]) {
      if (id === capture) await page.evaluate('document.querySelector(\'.settings-categories a[href="#/settings/record-and-summarize"]\').click()');
      const field = `document.getElementById('${id}')`;
      await waitFor(page, `${field} && !${field}.closest('section').hidden`);
      expect(await page.evaluate(`${field}.getAttribute('aria-checked')`)).toBe('true');
      await page.evaluate(`${field}.click()`);
      expect(await page.evaluate(`${field}.getAttribute('aria-checked')`)).toBe('false');
    }
    await page.evaluate('document.querySelector(".save-btn").click()');
    await waitFor(page, '!!document.querySelector(".save-status .success")');
    expect(posts).toEqual([{ [fileRead]: 'false', [capture]: 'false' }]);
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('shows empty, absent, and noncanonical switches according to their runtime predicates', async () => {
  const switches = [
    ['CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY', 'next-session', 'False', 'true'],
    ['CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED', 'next-session', 'False', 'true'],
    ['CLAUDE_MEM_FILE_READ_GATE_ENABLED', 'next-session', '', 'true'],
    ['CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY', 'next-session', undefined, 'true'],
    ['CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT', 'next-session', null, 'false'],
    ['CLAUDE_MEM_WELCOME_HINT_ENABLED', 'next-session', 'TRUE', 'true'],
    ['CLAUDE_MEM_OBSERVER_ENABLED', 'record-and-summarize', '', 'true'],
    ['CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED', 'record-and-summarize', 'False', 'true'],
    ['CLAUDE_MEM_MEDIA_CAPTURE_ENABLED', 'privacy', '', 'false'],
  ] as const;
  const fixture = serveSettingsFixture({
    settings: () => Response.json({
      ...Object.fromEntries(switches.map(([key, , value]) => [key, value])),
      CLAUDE_MEM_PROVIDER: 'gemini',
    }),
    post: () => Response.json({ success: true }),
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-empty-switches-', async page => {
    for (const [key, section, , checked] of switches) {
      await page.evaluate(`document.querySelector('.settings-categories a[href="#/settings/${section}"]').click()`);
      const field = `document.getElementById('${key}')`;
      await waitFor(page, `${field} && !${field}.closest('section').hidden`);
      expect({ key, checked: await page.evaluate(`${field}.getAttribute('aria-checked')`) }).toEqual({ key, checked });
    }
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('loads settings with a malformed welcome hint value and shows the switch off', async () => {
  const hint = 'CLAUDE_MEM_WELCOME_HINT_ENABLED';
  const fixture = serveSettingsFixture({
    settings: { [hint]: { toString: null } },
    post: () => Response.json({ success: true }),
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-malformed-switch-', async page => {
    expect(await page.evaluate(`document.getElementById('${hint}').getAttribute('aria-checked')`)).toBe('false');
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('explains hidden search matches and focuses named read-only credentials', async () => {
  const compatKey = 'CLAUDE_MEM_OPENAI_COMPAT_API_KEY';
  const reasoning = 'CLAUDE_MEM_OPENROUTER_REASONING_EFFORT';
  const gemini = 'CLAUDE_MEM_GEMINI_MODEL';
  const fixture = serveSettingsFixture({
    settings: {
      CLAUDE_MEM_PROVIDER: 'openrouter', CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER: 'openai-compatible',
      [endpoint]: 'https://cmem.ai/v1', [key]: 'fixture-hosted', [compatKey]: 'fixture-compat',
    },
    post: () => Response.json({ success: true }),
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-field-search-', async page => {
    const search = async (id: string, focusId: string) => {
      await page.evaluate(`{
        const input = document.querySelector('input[type="search"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${id}');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }`);
      await page.evaluate(`document.querySelector('[data-setting-result="${id}"]').click()`);
      await waitFor(page, `document.activeElement.id === '${focusId}'`);
    };
    await search(reasoning, `${reasoning}-condition`);
    expect(await page.evaluate('document.activeElement.textContent')).toContain('Unavailable with the hosted claude-mem observer.');
    await search(gemini, `${gemini}-condition`);
    expect(await page.evaluate('document.activeElement.textContent')).toContain('Available for Gemini (uses API key).');
    for (const [id, label] of [[key, 'OpenRouter API Key'], [compatKey, 'Compatible endpoint API key']]) {
      await search(id, id);
      expect(await page.evaluate(`[document.activeElement.readOnly, document.activeElement.value, document.activeElement.labels?.[0]?.textContent]`))
        .toEqual([true, 'Credential configured', label]);
    }
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('keeps settings and locks visible after a metadata refresh fails', async () => {
  let metadataReads = 0;
  const fixture = serveSettingsFixture({
    settings: { [count]: '7' },
    route: request => {
      if (new URL(request.url).pathname !== '/api/settings/metadata') return;
      if (++metadataReads === 2) return new Response(null, { status: 503 });
      return Response.json(metadataReads === 1 ? metadata : { ...metadata, envOverriddenKeys: [] });
    },
    post: () => Response.json({ success: true }),
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-metadata-refresh-', async page => {
    const { evaluate } = page;
    const status = 'document.querySelector(".save-status")';
    const notice = `${status}.textContent.includes('Could not refresh settings details')`;
    await evaluate('document.getElementById("CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY").click()');
    await evaluate('document.querySelector(".save-btn").click()');
    await waitFor(page, notice);
    expect(await evaluate(`document.getElementById('${count}').value`)).toBe('7');
    expect(await evaluate('!document.querySelector(".save-btn").disabled')).toBe(true);
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/search"]\').click()');
    expect(await evaluate(`document.getElementById('${locked}').disabled`)).toBe(true);
    await evaluate(`${status}.querySelector('button').click()`);
    await waitFor(page, `!document.getElementById('${locked}').disabled`);
    expect(await evaluate(notice)).toBe(false);
    expect(metadataReads).toBe(3);
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('shows each search state, with the index count unless search by meaning is off', async () => {
  let state: MeaningSearchState;
  const fixture = serveSettingsFixture({
    settings: {}, post: () => Response.json({ success: true }),
    route: request => new URL(request.url).pathname === '/api/search/status'
      ? Response.json({ state, model: null, indexed: 2, total: 3 } satisfies MeaningSearchStatus) : undefined,
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-search-', async page => {
    for (state of MEANING_SEARCH_STATES) {
      const text = MEANING_SEARCH_STATE_WORDS[state] + (state === 'off' ? '' : ' · 2 of 3 records indexed');
      await page.evaluate('document.querySelector(\'.settings-categories a[href="#/settings/search"]\').click()');
      await waitFor(page, `document.querySelector('.settings-search-status')?.textContent === ${JSON.stringify(text)}`);
      await page.evaluate('document.querySelector(\'.settings-categories a[href="#/settings/next-session"]\').click()');
      await waitFor(page, '!document.querySelector(".settings-search-status")');
    }
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('resets appearance without changing the shared reading size', async () => {
  const storageKey = JSON.stringify(THEME_APPEARANCE_STORAGE_KEY);
  const fixture = serveSettingsFixture({
    settings: {}, post: () => Response.json({ success: true }),
    script: `localStorage.setItem(${storageKey}, JSON.stringify({ preset: 'warm-cream', font: 'serif', reading: 'comfortable' }));
      fetch('/ready');`,
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-appearance-', async page => {
    await page.evaluate('document.querySelector(\'.settings-categories a[href="#/settings/appearance"]\').click()');
    await waitFor(page, 'document.documentElement.dataset.reading === "comfortable"');
    await page.evaluate('document.querySelector(".appearance-settings button").click()');
    expect(await page.evaluate(`JSON.parse(localStorage.getItem(${storageKey}))`))
      .toEqual({ ...DEFAULT_THEME_APPEARANCE, reading: 'comfortable' });
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('shows backup defaults as placeholders and keeps blank saved values editable', async () => {
  const interval = 'CLAUDE_MEM_BACKUP_INTERVAL_HOURS';
  const retention = 'CLAUDE_MEM_BACKUP_RETAIN_COUNT';
  const posts: unknown[] = [];
  const post = async (request: Request) => {
    posts.push(await request.json());
    return Response.json({ success: true });
  };
  const fixture = serveSettingsFixture({ settings: { [interval]: '', [retention]: '' }, post });
  await withSettingsFixture(fixture, 'claude-mem-settings-backup-defaults-', async page => {
    const { evaluate, send } = page;
    const save = 'document.querySelector(".save-btn")';
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/backups"]\').click()');
    await waitFor(page, `!!document.getElementById('${interval}')`);
    expect(await evaluate(`${save}.getAttribute('aria-disabled')`)).toBe('true');
    for (const [key, fallback, replacement] of [[interval, '24', '6'], [retention, '7', '3']]) {
      const input = `document.getElementById('${key}')`;
      expect(await evaluate(`[${input}.value, ${input}.placeholder]`)).toEqual(['', fallback]);
      await evaluate(`${input}.focus()`);
      await send('Input.insertText', { text: '9' });
      await evaluate(`${input}.select()`);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
      expect(await evaluate(`${input}.value`)).toBe('');
      await send('Input.insertText', { text: replacement });
      expect(await evaluate(`${input}.value`)).toBe(replacement);
    }
    await evaluate(`${save}.click()`);
    await waitFor(page, '!!document.querySelector(".save-status .success")');
    expect(posts).toEqual([{ [interval]: '6', [retention]: '3' }]);
  }, { connect: connectLoadedSettings });
}, 60_000);

it.each(['launch', 'connect'] as const)('releases the settings fixture after a %s failure', async stage => {
  const fixture = serveSettingsFixture({ settings: {}, post: () => Response.json({ success: true }) });
  const url = fixture.server.url.href;
  const failure = new Error('fixture unavailable');
  const close = mock(async () => {});
  const chrome = { close } as OwnedChrome;
  const run = mock(async () => {});
  try {
    await expect(withSettingsFixture(fixture, 'claude-mem-settings-cleanup-', run, {
      launch: async () => {
        if (stage === 'launch') throw failure;
        return chrome;
      },
      connect: async () => { throw failure; },
    })).rejects.toThrow(failure.message);
    expect(run).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(stage === 'launch' ? 0 : 1);
    await expect(fetch(url)).rejects.toThrow();
  } finally {
    fixture.server.stop(true);
  }
});

(chromeExecutablePath ? it : it.skip)('waits for metadata, resets to the server default and searches without exposing credentials', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let releaseStatus!: () => void;
  const statusHeld = new Promise<void>(resolve => { releaseStatus = resolve; });
  const posts: unknown[] = [];
  const probes: string[] = [];
  let storedSingleKey = false;
  const fixture = serveSettingsFixture({
    settings: {
      [count]: '7', [sessionsKey]: sessionsDefault, [key]: '******MASK', [locked]: '30',
      [endpoint]: 'https://example.invalid/v1', CLAUDE_MEM_PROVIDER: 'openrouter',
      [openRouterModel]: ['vendor/primary-model', 'vendor/fallback-model'],
    },
    post: async request => {
      const body = await request.json();
      posts.push(body);
      storedSingleKey = body[key] !== '';
      return Response.json({ success: true });
    },
    route: async request => {
      const url = new URL(request.url);
      if (url.pathname === '/api/settings/metadata') {
        await held;
        return Response.json({
          ...metadata,
          clearableSecretKeys: storedSingleKey ? [key] : [],
          defaults: { ...metadata.defaults, [sessionsKey]: sessionsDefault, [endpoint]: '' },
        });
      }
      if (url.pathname === '/api/search/status') {
        probes.push(url.search);
        await statusHeld;
        return Response.json({ state: 'ready', model: null, indexed: 3, total: 3 } satisfies MeaningSearchStatus);
      }
    },
  });
  try {
    await withSettingsFixture(fixture, 'claude-mem-settings-clarity-', async page => {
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
      await until('!!document.querySelector(".settings-category-hint")');
      expect(await evaluate('document.querySelector(".save-btn").disabled')).toBe(true);
      await input('input[type="search"]', count);
      const result = `document.querySelector('[data-setting-result="${count}"]')`;
      await evaluate(`${result}.focus(); ${result}.click();`);
      release();
      await until('!document.querySelector(".save-btn").disabled');
      await until(`document.activeElement.id === "${count}"`);
      expect(await evaluate('document.querySelector(".settings-search-results") === null')).toBe(true);
      await evaluate('document.querySelector(\'input[type="search"]\').focus()');
      await until(`!!${result}`);
      await evaluate(`${result}.focus(); ${result}.click();`);
      await settle();
      expect(await evaluate('document.activeElement.id')).toBe(count);
      expect(await evaluate('document.querySelector(".settings-search-results") === null')).toBe(true);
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
      expect(await evaluate(`${field(openRouterModel)}.value`)).toBe('vendor/primary-model, vendor/fallback-model');
      expect(await evaluate(`${field(key)}.closest('.form-field').querySelector('button') === null`)).toBe(true);
      expect(await evaluate(`${field(key)}.closest('.form-field').textContent.includes("キープール")`)).toBe(true);
      expect(await evaluate(`!!${reset(endpoint)}`)).toBe(false);
      expect(await evaluate('document.body.textContent.includes("******MASK")')).toBe(false);
      await choose('search');
      await settle();
      const status = 'document.querySelector(".settings-search-status [role=status]")';
      expect(await evaluate(`${status}?.textContent ?? ''`)).toBe('');
      releaseStatus();
      await until(`${status}?.textContent.includes('「意味で探す」を利用できます')`);
      expect(await evaluate('document.querySelector(".settings-search-status").textContent')).not.toContain('all-MiniLM-L6-v2');
      expect(await evaluate('document.querySelector(".settings-search-status").children.length')).toBe(1);
      expect(await evaluate(`${field(locked)}.disabled`)).toBe(true);
      expect(await evaluate(`!!${reset(locked)}`)).toBe(false);
      expect(probes.length).toBeGreaterThan(0);
      expect([...new Set(probes)]).toEqual(['']);
      await evaluate('document.querySelector(".save-btn").click()');
      await until('!!document.querySelector(".save-status .success")');
      expect(posts).toEqual([{ [count]: '37' }]);
      await choose('record-and-summarize');
      const credentialField = `${field(key)}.closest('.form-field')`;
      const clear = `${credentialField}.querySelector('button')`;
      await until(`${clear}?.textContent === 'キーを消去'`);
      await evaluate(`${clear}.click()`);
      await settle();
      await evaluate(`${credentialField}.querySelector('.inline-confirm-danger').click()`);
      await settle();
      expect(await evaluate(`${credentialField}.textContent.includes('キープール')`)).toBe(true);
      expect(posts).toHaveLength(1);
      await evaluate('document.querySelector(".save-btn").click()');
      await until('!!document.querySelector(".save-status .success")');
      expect(posts).toEqual([{ [count]: '37' }, { [key]: '' }]);
    });
  } finally {
    release();
    releaseStatus();
  }
}, 60_000);

(chromeExecutablePath ? it : it.skip)('blocks an incomplete number, accepts an intentional blank, and describes custom model errors on the input', async () => {
  const contextWindow = 'CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW';
  const model = 'CLAUDE_MEM_MODEL';
  const posts: unknown[] = [];
  const fixture = serveSettingsFixture({
    settings: { [contextWindow]: '16384' },
    post: async request => {
      const body = await request.json();
      posts.push(body);
      return Object.hasOwn(body, model)
        ? Response.json({ issues: [{ key: model, code: 'format', params: {} }] }, { status: 400 })
        : Response.json({ success: true });
    },
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-numeric-', async page => {
    const { send, evaluate, settle } = page;
    const input = `document.getElementById('${contextWindow}')`;
    const save = 'document.querySelector(".save-btn")';
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/record-and-summarize"]\').click()');
    await settle();
    await evaluate(`${input}.focus()`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, commands: ['selectAll'] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
    await send('Input.insertText', { text: '1e' });
    await settle();
    expect(await evaluate(`${input}.getAttribute('aria-invalid')`)).toBe('true');
    expect(await evaluate(`${save}.getAttribute('aria-disabled')`)).toBe('true');
    await evaluate(`${save}.click()`);
    await settle();
    expect(posts).toEqual([]);

    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, commands: ['selectAll'] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    await settle();
    expect(await evaluate(`${input}.value`)).toBe('');
    expect(await evaluate(`${input}.hasAttribute('aria-invalid')`)).toBe(false);
    await evaluate(`${save}.click()`);
    await waitFor(page, '!!document.querySelector(".save-status .success")');
    expect(posts).toEqual([{ [contextWindow]: '' }]);

    const custom = `document.querySelector('[data-setting-key="${model}"] input')`;
    await evaluate(`${custom}.focus()`);
    await send('Input.insertText', { text: 'fixture/custom-model' });
    await evaluate(`${save}.click()`);
    await waitFor(page, `${custom}.getAttribute('aria-invalid') === 'true'`);
    expect(await evaluate(`${custom}.id`)).toBe(`${model}-custom`);
    expect(await evaluate(`${custom}.getAttribute('aria-invalid')`)).toBe('true');
    expect(await evaluate(`${custom}.getAttribute('aria-describedby').split(' ')`)).toContain(`${model}-error`);
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('can discard a hidden draft edit locked by metadata alone and save other edits', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let metadataReads = 0;
  let savedCount = '7';
  let isLocked = false;
  const posts: unknown[] = [];
  const fixture = serveSettingsFixture({
    settings: () => Response.json({ [count]: savedCount, [locked]: isLocked ? '45' : '90' }),
    post: async request => {
      const body = await request.json();
      posts.push(body);
      savedCount = body[count];
      return Response.json({ success: true });
    },
    route: async request => {
      if (new URL(request.url).pathname !== '/api/settings/metadata') return;
      if (++metadataReads === 2) {
        await held;
        isLocked = true;
      }
      return Response.json({ ...metadata, envOverriddenKeys: isLocked ? [locked] : [] });
    },
  });
  try {
    await withSettingsFixture(fixture, 'claude-mem-settings-metadata-lock-', async page => {
      const { evaluate, settle } = page;
      const section = (name: string) => evaluate(`document.querySelector('.settings-categories a[href="#/settings/${name}"]').click()`);
      const edit = (id: string, value: string) => evaluate(`{
        const field = document.getElementById('${id}');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '${value}');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }`);
      const save = () => evaluate('document.querySelector(".save-btn").click()');
      const until = async (expression: string) => {
        const deadline = Date.now() + 5000;
        while (!await evaluate(expression)) {
          if (Date.now() > deadline) throw new Error(`Timed out: ${expression}`);
          await Bun.sleep(15);
        }
      };
      await edit(count, '8');
      await save();
      await until('!!document.querySelector(".save-status .success")');
      await section('search');
      await settle();
      await edit(locked, '30');
      await section('next-session');
      await settle();
      await edit(count, '9');
      release();
      await until(`document.getElementById('${locked}').disabled`);
      expect(await evaluate("document.querySelector('.save-btn').getAttribute('aria-disabled')")).toBe('true');
      const discard = 'document.querySelector(".settings-footer .settings-issue-summary button")';
      expect(await evaluate(`${discard}?.textContent`)).toBe('Discard edit');
      await evaluate(`${discard}.click()`);
      await settle();
      expect(await evaluate(`document.getElementById('${locked}').value`)).toBe('45');
      expect(await evaluate(`document.getElementById('${count}').value`)).toBe('9');
      await save();
      await until('!!document.querySelector(".save-status .success")');
      expect(posts).toEqual([{ [count]: '8' }, { [count]: '9' }]);
    }, { connect: connectLoadedSettings });
  } finally {
    release();
  }
}, 60_000);

(chromeExecutablePath ? it : it.skip)('uses short Japanese sidebar text and shows the saved provider and model option labels', async () => {
  const fixture = serveSettingsFixture({
    script: "localStorage.setItem('claude-mem-ui-language', 'ja'); fetch('/ready');",
    settings: { CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_MODEL: 'haiku' },
    post: () => Response.json({ success: true }),
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-labels-', async page => {
    const { evaluate, settle } = page;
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
    expect(choices).toEqual(['Claude（アカウントログインに設定）', 'haiku（最速）']);
    await evaluate(`document.querySelector('.settings-categories a[href="#/settings/start"]').click()`);
    await settle();
    expect(await evaluate(`[...document.querySelectorAll('.settings-summary dd')].slice(0, 2).map(dd => dd.textContent)`)).toEqual(choices);
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('localizes refusals and keeps other edits when a stale edit is discarded', async () => {
  let writes = 0;
  let reads = 0;
  const fixture = serveSettingsFixture({
    script: "localStorage.setItem('claude-mem-ui-language', 'ja'); fetch('/ready');",
    settings: () => Response.json({ [count]: '7', [locked]: reads > 1 ? '45' : '90' }),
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
  await withSettingsFixture(fixture, 'claude-mem-settings-issues-', async page => {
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
    await wait('!document.querySelector(".save-btn").disabled');
    await edit(count, '20');
    await settle();
    await save();
    await wait(`document.getElementById('${count}-error')?.textContent.includes('200 の範囲')`);
    await edit(count, '13');
    await settle();
    expect(await evaluate(`document.getElementById('${count}').hasAttribute('aria-invalid')`)).toBe(false);
    expect(await evaluate(`!!document.getElementById('${count}-error')`)).toBe(false);
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/search"]\').click()');
    await settle();
    await edit(locked, '30');
    await settle();
    await save();
    await wait(`document.getElementById('${locked}-error')?.textContent.includes('環境変数')`);
    expect(await evaluate("document.querySelector('.save-btn').getAttribute('aria-disabled')")).toBe('true');
    await evaluate(`document.querySelector('[data-setting-key="${locked}"] .settings-field-reset').click()`);
    await wait(`document.getElementById('${locked}').value === '45'`);
    expect(await evaluate(`document.getElementById('${count}').value`)).toBe('13');
    await save();
    await wait('!!document.querySelector(".save-status .success")');
    expect(writes).toBe(3);
  });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('keeps typing a custom Claude model through a listed alias', async () => {
  const model = 'CLAUDE_MEM_MODEL';
  const posts: unknown[] = [];
  const fixture = serveSettingsFixture({
    settings: { [model]: 'sonnet' },
    post: async request => { posts.push(await request.json()); return Response.json({ success: true }); },
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-custom-model-', async page => {
    const { evaluate, send, settle } = page;
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/record-and-summarize"]\').click()');
    await settle();
    await evaluate(`document.getElementById('${model}-custom').focus()`);
    await send('Input.insertText', { text: 'haiku' });
    await send('Input.insertText', { text: '-custom' });
    await settle();
    expect(await evaluate(`document.getElementById('${model}-custom').value`)).toBe('haiku-custom');
    await evaluate('document.querySelector(".save-btn").click()');
    await waitFor(page, '!!document.querySelector(".save-status .success")');
    expect(posts).toEqual([{ [model]: 'haiku-custom' }]);
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('refreshes a formerly overridden setting when the worker unlocks it', async () => {
  let overridden = true;
  const posts: unknown[] = [];
  const fixture = serveSettingsFixture({
    settings: () => Response.json({ [count]: '7', [locked]: overridden ? '30' : '90' }),
    route: request => new URL(request.url).pathname === '/api/settings/metadata'
      ? Response.json({ ...metadata, envOverriddenKeys: overridden ? [locked] : [] }) : undefined,
    post: async request => {
      posts.push(await request.json());
      overridden = false;
      return Response.json({ success: true });
    },
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-unlocked-', async ({ evaluate, settle }) => {
    const recencyField = `document.getElementById('${locked}')`;
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/search"]\').click()');
    await settle();
    expect(await evaluate(`[${recencyField}.disabled, ${recencyField}.value]`)).toEqual([true, '30']);
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/next-session"]\').click()');
    await settle();
    await evaluate(`{
      const input = document.getElementById('${count}');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '8');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }`);
    await evaluate('document.querySelector(".save-btn").click()');
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/search"]\').click()');
    const deadline = Date.now() + 5000;
    while (await evaluate(`${recencyField}.disabled`)) {
      if (Date.now() > deadline) throw new Error('Worker override did not clear');
      await Bun.sleep(15);
    }
    expect(await evaluate(`${recencyField}.value`)).toBe('90');
    expect(posts).toEqual([{ [count]: '8' }]);
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('previews a preset without editing then saves only confirmed unlocked fields', async () => {
  const posts: unknown[] = [];
  const sessions = 'CLAUDE_MEM_CONTEXT_SESSION_COUNT';
  const output = 'CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS';
  const fixture = serveSettingsFixture({
    settings: { [count]: '50', [sessions]: '10', [output]: '3.072e3', CLAUDE_MEM_PROVIDER: 'gemini' },
    route: request => new URL(request.url).pathname === '/api/settings/metadata' ? Response.json({
      ...metadata, defaults: { ...metadata.defaults, [sessions]: '10', [output]: '4096' }, envOverriddenKeys: [count],
    }) : undefined,
    post: async request => { posts.push(await request.json()); return Response.json({ success: true }); },
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-preset-', async page => {
    const { evaluate, settle } = page;
    await evaluate('document.getElementById("CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY").click()');
    await evaluate('document.querySelector(\'.settings-categories a[href="#/settings/start"]\').click()');
    await waitFor(page, '!!document.querySelector("[data-settings-preset]:not(:disabled)")');
    expect(await evaluate(`Array.from(document.querySelectorAll('[data-settings-preset]'), button => button.getAttribute('aria-label'))`))
      .toEqual(['Preview preset (Standard)', 'Preview preset (Lower cost)', 'Preview preset (Thorough)']);
    const preview = () => evaluate('document.querySelector(\'[data-settings-preset="lower-cost"]\').click()');
    await preview();
    await settle();
    const rows = await evaluate('Array.from(document.querySelectorAll(".settings-preset-diff li"), li => li.textContent)');
    expect(rows).toEqual(['Sessions 10 → 5', 'Full observations count 5 → 0', 'Observer output cap 3.072e3 → 3,072']);
    expect(await evaluate('document.querySelector(".settings-changes").textContent')).toBe('1 unsaved change');
    await evaluate('document.querySelector(".inline-confirm-cancel").click()');
    await settle();
    expect(await evaluate('document.querySelector(".settings-changes").textContent')).toBe('1 unsaved change');
    await preview();
    await settle();
    await evaluate('document.querySelector(".inline-confirm-danger").click()');
    await settle();
    expect(posts).toEqual([]);
    expect(await evaluate('document.querySelector(".settings-changes").textContent')).toBe('4 unsaved changes');
    await evaluate('document.querySelector(".save-btn").click()');
    await waitFor(page, '!!document.querySelector(".save-status .success")');
    expect(posts).toEqual([{
      [sessions]: '5', CLAUDE_MEM_CONTEXT_FULL_COUNT: '0',
      [output]: '3072', CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY: 'false',
    }]);
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('restores a cleared required count with the Standard preset', async () => {
  const fixture = serveSettingsFixture({ settings: { [count]: '7' }, post: () => Response.json({ success: true }) });
  await withSettingsFixture(fixture, 'claude-mem-settings-blank-preset-', async page => {
    const field = `document.getElementById('${count}')`;
    await page.evaluate(`{
      const input = ${field};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }`);
    expect(await page.evaluate(`${field}.getAttribute('aria-invalid')`)).toBe('true');
    await page.evaluate('document.querySelector(\'.settings-categories a[href="#/settings/start"]\').click()');
    await waitFor(page, '!!document.querySelector(\'[data-settings-preset="standard"]\')');
    await page.evaluate('document.querySelector(\'[data-settings-preset="standard"]\').click()');
    expect(await page.evaluate('document.querySelector(".settings-preset-diff li")?.textContent'))
      .toMatch(/^Observations — → \d+/);
    await page.evaluate('document.querySelector(".inline-confirm-danger").click()');
    await page.evaluate('document.querySelector(\'.settings-categories a[href="#/settings/next-session"]\').click()');
    await waitFor(page, `!!${field}`);
    expect(await page.evaluate(`${field}.value`)).toBe('50');
    expect(await page.evaluate(`${field}.hasAttribute('aria-invalid')`)).toBe(false);
  }, { connect: connectLoadedSettings });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('offers restart only after a saved effective startup change', async () => {
  let pending = false;
  let restartPageReads = 0;
  let restartWrites = 0;
  let writes = 0;
  const fixture = serveSettingsFixture({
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
  await withSettingsFixture(fixture, 'claude-mem-settings-restart-', async page => {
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
  });
}, 60_000);

(chromeExecutablePath ? it : it.skip)('finds English settings by search under Turkish locale', async () => {
  const fixture = serveSettingsFixture({
    script: "localStorage.setItem('claude-mem-ui-language', 'tr'); fetch('/ready');",
    settings: { CLAUDE_MEM_PROVIDER: 'openrouter', [key]: 'fixture-key' },
    post: () => Response.json({ success: true }),
  });
  await withSettingsFixture(fixture, 'claude-mem-settings-tr-search-', async page => {
    await page.evaluate(`{
      const input = document.querySelector('input[type="search"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'api');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }`);
    await waitFor(page, `!!document.querySelector('[data-setting-result="${key}"]')`);
    await page.evaluate(`document.querySelector('[data-setting-result="${key}"]').click()`);
    await waitFor(page, `document.activeElement.id === '${key}'`);
    expect(await page.evaluate('document.activeElement.id')).toBe(key);
  }, { connect: connectLoadedSettings });
}, 60_000);
