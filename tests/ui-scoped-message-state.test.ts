import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { interpolate } from '../src/ui/i18n/locale.ts';
import { myworkZh } from '../src/ui/i18n/mywork-zh.ts';
import { setupZh } from '../src/ui/i18n/setup-zh.ts';
import { viewerZh } from '../src/ui/i18n/viewer-zh.ts';

const require = createRequire(import.meta.url);
const catalog = { ...myworkZh, ...setupZh, ...viewerZh };

// Exercise real handlers and state across rerenders without a DOM or global module mocks.
async function fixture(path: string, exportName: string) {
  let cursor = 0;
  let locale = 'en';
  let state: any[] = [];
  const componentStates = new Map<Function, any[]>();
  const runtime = {
    useState(initial: any) {
      const slot = cursor++;
      const slots = state;
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
      return [slots[slot], (value: any) => { slots[slot] = typeof value === 'function' ? value(slots[slot]) : value; }];
    },
    useRef: (value: any) => runtime.useState(() => ({ current: value }))[0],
    useEffect() {},
    useMemo: (compute: () => unknown) => compute(),
    useCallback: (callback: unknown) => callback,
    useI18n: () => ({ t: runtimeT, locale }),
    // The viewer's shared formatters (utils/formatters.ts) import t and getLocale from the same module.
    t: (s: string) => runtimeT(s),
    getLocale: () => locale,
    interpolate,
  };
  function runtimeT(s: string) { return locale === 'en' ? s : catalog[s] ?? s; }
  const compiled = await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    tsconfig: fileURLToPath(new URL('../src/ui/my-work/tsconfig.app.json', import.meta.url)),
    bundle: true, write: false, platform: 'node', format: 'cjs',
    loader: { '.webp': 'dataurl' }, external: ['__runtime', '__react'],
    plugins: [{ name: 'isolated-hooks', setup(build) {
      build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'fixture' }));
      build.onResolve({ filter: /\/i18n$/ }, () => ({ path: 'i18n', namespace: 'fixture' }));
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: path === 'react'
        ? `export * from '__react'; export {default} from '__react'; export const {useState,useRef,useEffect,useMemo,useCallback}=require('__runtime');`
        : `export const {useI18n,getLocale,interpolate,t}=require('__runtime');` }));
    } }],
  });
  const module = { exports: {} as any };
  new Function('module', 'exports', 'require', 'window', 'requestAnimationFrame', compiled.outputFiles[0].text)(module, module.exports,
    (id: string) => id === '__runtime' ? runtime : require(id === '__react' ? 'react' : id), { innerHeight: 900 }, () => 0);
  return {
    language(value: string) { locale = value; },
    render(props: any, component = module.exports[exportName]) {
      cursor = 0;
      if (!componentStates.has(component)) componentStates.set(component, []);
      state = componentStates.get(component)!;
      return component(props);
    },
  };
}

function find(tree: any, predicate: (element: any) => boolean): any {
  if (!tree || typeof tree !== 'object') return;
  if (predicate(tree)) return tree;
  for (const child of [tree.props?.children].flat(Infinity)) {
    const found = find(child, predicate);
    if (found) return found;
  }
}
const byClass = (tree: any, name: string) => find(tree, e => e.props?.className === name);
/** The logs page's "Log actions" draws its items from a function (MenuButton's children); this calls it to reach them. */
const logAction = (tree: any, predicate: (element: any) => boolean) =>
  find(find(tree, e => typeof e.props?.children === 'function').props.children(() => {}), predicate);

test('workspace search and save statuses rerender in the selected language; raw errors stay verbatim', async () => {
  const ui = await fixture('../src/ui/my-work/src/setup/screens/workspace-screen.tsx', 'WorkspaceScreen');
  const record = { id: 1, title: 'Other {count}', body: '$& {error}', project: 'Other', agent: 'Agent', session: 'Session', date: '2026-11-03' };
  let fail = false;
  const props = { suggestions: ['Other'], search: async () => {
    if (fail) throw new Error('Note saved.');
    return [record];
  }, keepNote: async () => 2, forgetNote: async () => {}, onContinue() {} };
  let tree = ui.render(props);
  const search = find(tree, e => e.type === 'button' && e.props.children === 'Other').props.onClick;
  await search();
  // Suggestion clicks intentionally fire-and-forget the asynchronous search.
  await new Promise(resolve => setImmediate(resolve));
  tree = ui.render(props);
  assert.equal(byClass(tree, 'workspace-status').props.children, '1 memory found across your projects.');
  ui.language('zh-CN');
  tree = ui.render(props);
  assert.equal(byClass(tree, 'workspace-status').props.children, setupZh['1 memory found across your projects.']);
  const card = find(tree, e => e.props?.record?.id === 1);
  assert.equal(card.props.record.body, '$& {error}');
  await card.props.onKeep();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byClass(ui.render(props), 'workspace-status').props.children, setupZh['Kept as a note in your memory.']);
  ui.language('en');
  assert.equal(byClass(ui.render(props), 'workspace-status').props.children, 'Kept as a note in your memory.');
  fail = true;
  search();
  await new Promise(resolve => setImmediate(resolve));
  ui.language('zh-CN');
  // A failure says what failed in the selected language; the raw error stays verbatim under Details (plan G17).
  const failure = find(ui.render(props), e => e.type?.name === 'SetupError');
  assert.equal(failure.props.title, setupZh['Couldn’t search your memory.']);
  assert.equal(failure.props.failure.detail, 'Note saved.');
});

test('logs fetch and clear errors translate at render time without refetching', async () => {
  const ui = await fixture('../src/ui/viewer/components/LogsPage.tsx', 'LogsPage');
  const originalFetch = globalThis.fetch;
  const originalConfirm = globalThis.confirm;
  let requests = 0;
  // One read that works, then refusals. A file read once keeps "Clear logs…" offered after a later read is refused (a
  // file never read is not offered for clearing).
  const answers: unknown[] = [{ ok: true, json: async () => ({ logs: '', path: '/x/claude-mem.log', totalLines: 0 }) }];
  globalThis.fetch = (async () => { requests++; return answers.shift() ?? { ok: false, statusText: '$& {reason}' }; }) as any;
  // The page asks in place before clearing (16.0); the browser's confirm box must never be called.
  globalThis.confirm = () => { throw new Error('the logs page must not use the browser confirm box'); };
  const props = {};
  const errorText = () => byClass(ui.render(props), 'mem-logs-error').props.children.join('');
  try {
    await logAction(ui.render(props), e => e.props?.children === 'Refresh').props.onSelect();
    await logAction(ui.render(props), e => e.props?.children === 'Refresh').props.onSelect();
    assert.match(errorText(), /Failed to fetch logs: \$& \{reason\}/);
    ui.language('zh-CN');
    assert.match(errorText(), /获取日志失败：\$& \{reason\}/);
    assert.equal(requests, 2);
    // "Clear logs…" (in Log actions) opens the in-page question; its red button sends the clear.
    logAction(ui.render(props), e => String(e.props?.className ?? '').split(' ').includes('mem-logs-clear')).props.onClick();
    await find(ui.render(props), e => typeof e.props?.onConfirm === 'function').props.onConfirm();
    assert.match(errorText(), /清除日志失败：\$& \{reason\}/);
    ui.language('en');
    assert.match(errorText(), /Failed to clear logs: \$& \{reason\}/);
    assert.equal(requests, 3);
  } finally { globalThis.fetch = originalFetch; globalThis.confirm = originalConfirm; }
});

test('workspace pending, plural and empty results translate without repeating the search', async () => {
  const ui = await fixture('../src/ui/my-work/src/setup/screens/workspace-screen.tsx', 'WorkspaceScreen');
  let complete!: (records: any[]) => void;
  let requests = 0;
  const props = { suggestions: ['query'], search: () => {
    requests++;
    return new Promise<any[]>(resolve => { complete = resolve; });
  }, keepNote: async () => 1, forgetNote: async () => {}, onContinue() {} };
  const search = find(ui.render(props), e => e.type === 'button' && e.props.children === 'query').props.onClick;
  const status = () => byClass(ui.render(props), 'workspace-status').props.children;
  search();
  assert.equal(status(), 'Searching your memory…');
  ui.language('zh-CN');
  assert.equal(status(), setupZh['Searching your memory…']);
  complete([{ id: 1 }, { id: 2 }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(status(), interpolate(setupZh['{count} memories found across your projects.'], { count: 2 }));
  ui.language('en');
  assert.equal(status(), '2 memories found across your projects.');
  assert.equal(requests, 1);
  search();
  complete([]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(status(), 'No matching memories found.');
  ui.language('zh-CN');
  assert.equal(status(), setupZh['No matching memories found.']);
  assert.equal(requests, 2);
});

test('a stale log failure cannot overwrite a newer response after switching languages', async () => {
  const ui = await fixture('../src/ui/viewer/components/LogsPage.tsx', 'LogsPage');
  const originalFetch = globalThis.fetch;
  const pending: ((value: any) => void)[] = [];
  globalThis.fetch = (() => new Promise(resolve => pending.push(resolve))) as any;
  const props = {};
  const refresh = () => logAction(ui.render(props), e => e.props?.children === (uiLocale === 'en' ? 'Refresh' : viewerZh['Refresh'])).props.onSelect();
  let uiLocale = 'en';
  try {
    const older = refresh();
    uiLocale = 'zh-CN';
    ui.language(uiLocale);
    const newer = refresh();
    pending[1]({ ok: false, statusText: 'NEW {reason} $&' });
    await newer;
    pending[0]({ ok: false, statusText: 'OLD' });
    await older;
    assert.equal(pending.length, 2);
    assert.match(byClass(ui.render(props), 'mem-logs-error').props.children.join(''), /获取日志失败：NEW \{reason\} \$&/);
    ui.language('en');
    assert.match(byClass(ui.render(props), 'mem-logs-error').props.children.join(''), /Failed to fetch logs: NEW \{reason\} \$&/);
  } finally { globalThis.fetch = originalFetch; }
});

test('setup Copy URL words a copy as a copy (Copying…, Copied, Not copied), never as a save, in the reader’s language', async () => {
  const ui = await fixture('../src/ui/my-work/src/setup/screens/finish-setup-screen.tsx', 'FinishSetupScreen');
  const props = {
    branch: 'go',
    hasMcpToken: true,
    teambrainSeat: false,
    detectedCodingAgents: [{ id: 'cursor', name: 'Cursor' }],
    remoteConnectResults: [{ id: 'cursor', normalizedId: 'cursor', status: 'skipped_jsonc', fallbackCommand: 'npx claude-mem connect' }],
    tools: [],
    selected: [],
    history: null,
    importStatus: 'none',
    importResult: null,
  };
  const card = find(ui.render(props), e => e.type?.name === 'AutoConnectCodingAgentsCard');
  // Fallback receipt renders the shared CopyText (screens/shared.tsx), which draws the button.
  const copyText = find(ui.render(card.props, card.type), e => e.type?.name === 'CopyText');
  // The SaveButton's words for its three states other than rest: the screen gives its own, so its defaults
  // ("Saving…", "Saved", "Not saved") never show or speak there.
  const words = () => {
    const button = find(ui.render(copyText.props, copyText.type), e => typeof e.props?.onClick === 'function').props;
    return [button.savingLabel, button.savedLabel, button.notSavedLabel];
  };
  try {
    assert.deepEqual(words(), ['Copying…', 'Copied', 'Not copied']);
    ui.language('zh-CN');
    assert.deepEqual(words(), [setupZh['Copying…'], setupZh['Copied'], setupZh['Not copied']]);
    for (const word of words()) assert.ok(word && !/Copying|Copied|copied/.test(word), `${word} is Chinese`);
  } finally {
    ui.language('en');
  }
});

for (const copied of [true, false]) {
  test(`setup clipboard ${copied ? 'success' : 'failure'} status switches languages`, async () => {
    const ui = await fixture('../src/ui/my-work/src/setup/screens/finish-setup-screen.tsx', 'FinishSetupScreen');
    const props = {
      branch: 'go',
      hasMcpToken: true,
      teambrainSeat: false,
      detectedCodingAgents: [{ id: 'cursor', name: 'Cursor' }],
      remoteConnectResults: [{ id: 'cursor', normalizedId: 'cursor', status: 'skipped_jsonc', fallbackCommand: 'npx claude-mem connect' }],
      tools: [],
      selected: [],
      history: null,
      importStatus: 'none',
      importResult: null,
    };
    const card = find(ui.render(props), e => e.type?.name === 'AutoConnectCodingAgentsCard');
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { async writeText() { if (!copied) throw Error('denied'); } } } });
    try {
      // AutoConnectCodingAgentsCard words the shared CopyText in the current language, and CopyText draws the button and status line.
      const render = () => {
        const copyText = find(ui.render(card.props, card.type), e => e.type?.name === 'CopyText');
        return ui.render(copyText.props, copyText.type);
      };
      assert.equal(await find(render(), e => typeof e.props?.onClick === 'function').props.onClick(), copied);
      const key = copied ? 'Command copied.' : 'Select and copy the command above.';
      assert.equal(byClass(render(), 'connection-status').props.children, key);
      ui.language('zh-CN');
      assert.equal(byClass(render(), 'connection-status').props.children, catalog[key]);
      ui.language('en');
      assert.equal(byClass(render(), 'connection-status').props.children, key);
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  });
}
