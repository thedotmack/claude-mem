import { afterEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import dots from '../../plugin/skills/2026/assets/picture-cards.json';
import campaigns from '../../plugin/skills/2026/scripts/campaigns.json';
import { openPersonalAi } from '../../src/cli/personal-ai-open.ts';
import { now, page, profile, putBack, skills } from './fixture.ts';

afterEach(putBack);

const scripts = join(skills, '2026/scripts');

/**
 * Runs the real helper with stand-ins for PowerShell and rundll32 that write
 * down what they were asked. On a real Windows or Mac this would open windows.
 */
function windows(choice: string, over: { pageUrl?: string; opens?: boolean; compact?: boolean; film?: string } = {}) {
  const app = profile({ panel: '', ...(over.pageUrl === undefined ? {} : { pageUrl: over.pageUrl }) });
  if (over.film !== undefined) {
    mkdirSync(join(app.home, 'ui/personal-ai'), { recursive: true });
    writeFileSync(join(app.home, 'ui/personal-ai/film.json'), JSON.stringify({ youtube: over.film }));
  }
  const system = join(app.home, 'System32');
  mkdirSync(join(system, 'WindowsPowerShell/v1.0'), { recursive: true });
  const stand = (path: string, body: string) => { writeFileSync(path, `#!/bin/sh\n${body}`); chmodSync(path, 0o755); };
  stand(join(system, 'WindowsPowerShell/v1.0/powershell.exe'),
    `printf '%s\\n' "$@" > '${app.home}/panel'\necho ready\nread go\necho visible\necho ${choice}\n`);
  stand(join(system, 'rundll32.exe'), `printf '%s\\n' "$@" > '${app.home}/browser'\n`);
  const child = Bun.spawnSync([process.execPath, '--no-env-file', '-e', `
    Object.defineProperty(process, 'platform', { value: 'win32' });
    Date.now = () => ${now};
    const { showPanel } = await import(${JSON.stringify(join(app.scripts, 'announcement-panel.mjs'))});
    const seen = [];
    let opened = 0;
    const result = await showPanel(['Claude','/me','','',${JSON.stringify(over.compact ? 'compact' : '')},'prepare'],
      (what, layout) => { seen.push([what, layout ?? null]); return true; }, undefined,
      async () => { opened++; return ${over.opens !== false}; }, () => 4100);
    console.log(JSON.stringify({ result, seen, opened }));
  `], { env: { ...process.env, SystemRoot: app.home, PATH: process.env.PATH } as any, stderr: 'pipe' });
  expect(child.stderr.toString()).toBe('');
  const read = (name: string) => existsSync(join(app.home, name)) ? readFileSync(join(app.home, name), 'utf8').trimEnd().split('\n') : null;
  const kinds = app.mine.ledger(app.root, (db: any) => db.query('SELECT kind FROM events ORDER BY kind').all().map((e: any) => e.kind));
  return { ...JSON.parse(child.stdout.toString()), args: read('panel'), browser: read('browser'), kinds, app };
}

test.skipIf(process.platform === 'win32')('each action does its one thing, and only Watch and close end the reminders', () => {
  const watch = windows('thread');
  expect(watch).toMatchObject({ result: 'visible', opened: 0, browser: ['url.dll,FileProtocolHandler', page], kinds: ['stop', 'welcome'] });
  // No layout is compared here, so none is reported.
  expect(watch.seen).toEqual([['visible', null], ['thread', null]]);
  expect(windows('open')).toMatchObject({ opened: 1, browser: null, kinds: ['welcome'] });
  expect(windows('dismiss')).toMatchObject({ opened: 0, browser: null, kinds: ['stop', 'welcome'] });
  expect(windows('shown')).toMatchObject({ opened: 0, browser: null, kinds: ['welcome'] });
  // A button that can't start anything still leads somewhere.
  expect(windows('open', { opens: false })).toMatchObject({ opened: 1, browser: ['url.dll,FileProtocolHandler', page] });
}, 30000);

test.skipIf(process.platform === 'win32')('Windows gets the words, the size and the look as separate arguments', () => {
  const { args } = windows('shown');
  expect(args.slice(args.indexOf('-Client'))).toEqual(['-Client', 'Claude', '-Headline', 'Your AI can know you now.',
    '-Summary', 'Your stories. Private, on your computer.', '-Layout', 'startup', '-Look', 'personal-ai']);
  expect(windows('shown', { compact: true }).args.slice(-6)).toEqual(['-Summary', 'A private memory of you, on your computer.', '-Layout', 'compact', '-Look', 'personal-ai']);
  expect(windows('shown', { pageUrl: '' })).toMatchObject({ result: 'suppressed', args: null, kinds: [] });
}, 30000);

test.skipIf(process.platform === 'win32')('a film that played in place opens no page after it, and counts as watched', () => {
  const watched = windows('watched', { film: 'abcdefghi-_' });
  expect(watched).toMatchObject({ result: 'visible', opened: 0, browser: null, kinds: ['stop', 'welcome'] });
  expect(watched.seen).toEqual([['visible', null], ['thread', null]]);
  expect(watched.args.slice(-4)).toEqual(['-Film', 'abcdefghi-_', '-WorkerPort', '4100']);
  for (const film of ['', 'https://x.io', 'abcdefghi-_ ', '../../x'])
    expect(windows('thread', { film })).toMatchObject({ browser: ['url.dll,FileProtocolHandler', page], args: expect.not.arrayContaining(['-Film']) });
}, 30000);

test('one YouTube id everywhere, and the player takes nothing else', () => {
  const root = join(skills, '..', '..'), read = (path: string) => readFileSync(join(root, path), 'utf8');
  const { youtube } = JSON.parse(read('plugin/ui/personal-ai/film.json'));
  expect(youtube).toMatch(/^[\w-]{11}$/);
  for (const path of ['README.md', 'docs/public/usage/personal-ai.mdx'])
    expect(new Set([...read(path).matchAll(/youtube(?:-nocookie)?\.com\/(?:watch\?v=|embed\/)([\w-]+)/g)].map(match => match[1]))).toEqual(new Set([youtube]));
  const player = read('plugin/ui/personal-ai/film.html');
  expect(player.split('FILM_ID')).toHaveLength(2);
  const script = player.match(/<script>([\s\S]*)<\/script>/)![1];
  const open = (hash: string, onLine = true) => {
    const made: any[] = [], document = { title: '', createElement: () => ({}), body: { append: (one: any) => made.push(one), innerHTML: '' } };
    runInNewContext(script, { location: { hash }, navigator: { onLine }, document, addEventListener() {}, setTimeout() {} });
    return made[0]?.src ?? document.title;
  };
  expect(open('#' + youtube)).toStartWith(`https://www.youtube-nocookie.com/embed/${youtube}?`);
  for (const bad of ['', '#', '#https://x.io', `#${youtube}?x`, '#../../../ab']) expect(open(bad)).toEndWith('load');
  expect(open('#' + youtube, false)).toEndWith('load');
});

test('a film that never starts moves on after ten seconds, and one that plays gets its ending', () => {
  const root = join(skills, '..', '..'), read = (path: string) => readFileSync(join(root, path), 'utf8');
  const script = read('plugin/ui/personal-ai/film.html').match(/<script>([\s\S]*)<\/script>/)![1];
  const youtube = JSON.parse(read('plugin/ui/personal-ai/film.json')).youtube, host = 'https://www.youtube-nocookie.com';
  const play = (states: number[], origin = host) => {
    const said: any[] = [], clocks: [() => void, number][] = [], went: string[] = [];
    let hear: any;
    const document = { title: '', createElement: () => ({ contentWindow: { postMessage: (text: string, to: string) => said.push([JSON.parse(text), to]) } }), body: { append() {}, innerHTML: '' } };
    runInNewContext(script, { location: { hash: '#' + youtube, replace: (to: string) => went.push(to) }, navigator: { onLine: true }, document,
      addEventListener: (_: string, fn: any) => { hear = fn; }, setTimeout: (fn: () => void, ms: number) => clocks.push([fn, ms]) });
    for (const playerState of states) hear({ origin, data: JSON.stringify({ event: 'infoDelivery', info: { playerState } }) });
    clocks.toSorted((a, b) => a[1] - b[1]).forEach(([fn]) => fn());
    return { said, went, clocks: clocks.map(clock => clock[1]), shows: document.body.innerHTML };
  };
  // Loading forever, back and forth, is one wait from the first answer.
  expect(play([-1, 3, -1, 3, -1])).toMatchObject({ went: ['https://cmem.ai/me'], clocks: [15000, 10000] });
  expect(play([])).toMatchObject({ went: ['https://cmem.ai/me'], clocks: [15000] });
  expect(play([1], 'https://x.io')).toMatchObject({ went: ['https://cmem.ai/me'], said: [] });
  const playing = play([-1, 3, 1, 3, 1]);
  expect(playing).toMatchObject({ went: [], shows: '' });
  expect(playing.said).toEqual([[expect.objectContaining({ func: 'unloadModule', args: ['captions'] }), host]]);
  expect(play([-1, 1, 0])).toMatchObject({ went: [], shows: expect.stringContaining('Use /me') });
});

/** Runs the real macOS script against an AppKit that only remembers the words it was given. */
function mac(look: string | undefined, dry: string, compact = '', width = 738) {
  const said: string[] = [];
  const node = (known: Record<string, unknown> = {}): any => new Proxy(function () {}, {
    get: (_t, key) => key === Symbol.toPrimitive ? () => 0
      : key === 'setString' ? (text: string) => { said.push(text); }
      : key in known ? known[key as string] : (known[key as string] = node()),
    set: (_t, key, value) => { known[key as string] = value; if (key === 'toolTip') said.push(value); return true; },
    apply: () => node(),
  });
  const appKit = node({
    NSMakeRect: (x: number, y: number, w: number, h: number) => ({ origin: { x, y }, size: { width: w, height: h } }),
    NSMakePoint: (x: number, y: number) => ({ x, y }),
    NSString: { stringWithContentsOfFileEncodingError: (path: string) => readFileSync(path, 'utf8') },
  });
  const source = readFileSync(join(scripts, 'desktop-panel.js'), 'utf8') +
    `\npanelFrame = (_, compact) => placement({x:0,y:0,width:${width + 40},height:1000},null,compact);\nrun(args)`;
  const result = runInNewContext(source, { ObjC: node({ unwrap: (value: unknown) => value }), $: appKit,
    args: ['com.openai.codex', look ? '$claude-mem:me' : '$claude-mem:2026', 'HEAD', 'LINE', compact, dry,
      join(skills, '2026/assets', look ? 'picture-cards.json' : 'winter-mark.json'), 'dual', '1', ...(look ? [look] : [])] });
  return { result, said };
}

test('the macOS panel has its own words and keys, and Wrapped keeps every one of its own', () => {
  for (const compact of ['', 'compact']) for (const width of [738, 520, 372]) {
    const mine = mac('personal-ai', 'layout', compact, width);
    expect(JSON.parse(mine.result)).toEqual(['Open mine', false, false, 'thread', '', 'dismiss']);
    expect(mine.said).toEqual(expect.arrayContaining(['Open mine', 'Open  /me ↵', 'Watch  ↗', 'Watch  ↵', '×', 'Esc']));
    expect(mine.said.join('\n')).not.toMatch(/Wrapped|2026|❄|recap| X/);
    const wrapped = mac(undefined, 'layout', compact, width);
    expect(JSON.parse(wrapped.result)).toEqual(['View recap', false, false, 'thread', 'open', 'dismiss']);
    expect(wrapped.said).toEqual(expect.arrayContaining(['View recap', 'Recap  /2026 ↵', 'Our year on X  ↗', 'Open X  ↵',
      'Hide Wrapped for good on this profile (Esc)', compact ? '❄  Wrapped' : '❄'].slice(0, width < 440 && !compact ? 5 : 6)));
    expect(wrapped.said.join('\n')).not.toMatch(/\/me|Personal AI|Watch/);
  }
  // Enter, the Wrapped command, Esc, half a command, and the host's own command.
  expect(JSON.parse(mac('personal-ai', 'keys').result)).toEqual(['thread', '', 'dismiss', '', 'open']);
  expect(JSON.parse(mac(undefined, 'keys').result)).toEqual(['thread', 'open', 'dismiss', '', 'open']);
});

test('the Windows script and its markup hold both looks', () => {
  const script = readFileSync(join(scripts, 'windows-panel.ps1'), 'utf8');
  // Windows PowerShell would misread anything else in a file without a BOM.
  expect(script).toMatch(/^[\x00-\x7f]*$/);
  for (const { claude, codex } of Object.values(campaigns)) expect(script).toContain(`Command = '${claude}'; Codex = '${codex}'`);
  const markup = readFileSync(join(scripts, 'windows-panel.xaml'), 'utf8');
  for (const [, key] of script.matchAll(/(?:Resources\['|Accent = ')(\w+)'/g)) expect(markup).toContain(`x:Key="${key}"`);
  for (const [, mark] of script.matchAll(/Mark = '([^']+)'/g)) expect(existsSync(join(skills, '2026/assets', mark))).toBe(true);
  expect(dots.every(([x, y, kind]) => x >= 0 && x < 64 && y >= 0 && y < 64 && [0, 1, 2, 3].includes(kind))).toBe(true);
});

test('Open mine makes the folder through the worker, then opens the page', async () => {
  delete process.env.CMEM_REVIEW_NO_OPEN;
  const run = async (over: Parameters<typeof openPersonalAi>[0] = {}) => {
    const calls: unknown[] = [];
    const result = await openPersonalAi({
      ready: async () => true, port: () => 4100, open: url => { calls.push(url); },
      request: async (path, options) => { calls.push([path, options?.method, options?.headers?.['x-personal-ai']]); return new Response('{}'); }, ...over });
    return [result, ...calls];
  };
  expect(await run()).toEqual([true, ['/api/me/start', 'POST', '1'], 'http://localhost:4100/me']);
  expect(await run({ ready: async () => false })).toEqual([false]);
  expect(await run({ request: async () => new Response('{}', { status: 404 }) })).toEqual([false]);
  expect(await run({ request: async () => { throw Error('closed'); } })).toEqual([false]);
});

test.skipIf(process.platform !== 'win32')('Windows builds this look in both sizes, with room for its words, and routes clicks and keys', () => {
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  for (const [layout, height, action] of [['startup', 96, 'open'], ['startup', 96, 'thread'], ['startup', 96, 'dismiss'],
    ['compact', 52, 'open'], ['compact', 52, 'thread'], ['compact', 52, 'dismiss']] as const) {
    const child = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-STA', '-File', join(import.meta.dir, '../year-review-2026/wpf-live.ps1'),
      '-Client', 'Claude', '-Layout', layout, '-Action', action, '-Look', 'personal-ai'], { encoding: 'utf8', timeout: 60000 });
    if (child.status !== 0) throw Error(`${layout} ${action}: ${child.error || child.status}\n${child.stdout}\n${child.stderr}`);
    expect(child.stdout.trim().split(/\r?\n/).pop()).toBe(`ready ${height} ${action}`);
  }
}, 150000);

for (const compact of ['', 'compact']) test.skipIf(process.platform !== 'darwin' || !!process.env.CI)(`AppKit builds this look ${compact || 'at startup'} and routes clicks and keys`, () => {
  for (const [dry, answer] of [['1', 'open'], ['2', 'dismiss'], ['3', 'thread'], ['keys', '["thread","","dismiss","","open"]'],
    ['layout', '["Open mine",false,false,"thread","","dismiss"]']]) {
    const child = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', join(scripts, 'desktop-panel.js'), 'test', '$claude-mem:me',
      'Want your AI to know you?', 'A private memory of you, on your computer.', compact, dry, join(skills, '2026/assets/picture-cards.json'), 'dual', '0', 'personal-ai'],
      { encoding: 'utf8', timeout: 5000 });
    expect(child.stderr).toBe('');
    expect(child.stdout.trim()).toBe(answer);
  }
}, 30000);
