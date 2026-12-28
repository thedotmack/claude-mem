import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { choosePaintingKey, codexEnvironment, createPainter, isPainting, PAINTING_MODEL, PAINTING_STOPS, PAINTING_STYLE, paintingPrompt, type CodexRunner, type PainterDependencies, type PaintingKey } from '../../src/services/personal-ai/painting.js';
import type { PictureStore } from '../../src/services/personal-ai/pictures.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
const WEBP = Buffer.from('RIFF1234WEBP');
const NAMES = ['Theo', 'Grandma June'];
const scene = (look: string) => ({ look, deep: '#102030', pop: '#FFAA00' });
const SECRET = 'She burned the first one';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'pictures-test-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function storeOf() {
  const looks = { found: {} as Record<string, unknown>, painted: {} as Record<string, unknown> }, pictures = new Map<string, Uint8Array>();
  const store: PictureStore = { readLooks: () => looks, saveLook: (kind, look, value) => { looks[kind as 'painted'][look] = value; }, savePicture: (name, bytes) => { pictures.set(name, bytes); } };
  return { store, looks, pictures };
}

type Call = { executable: string; args: string[]; options: Parameters<CodexRunner>[2] };
const said = (stdout = '', exitCode: number | null = 0, stderr = '') => ({ exitCode, stdout, stderr });
const started = (id: string) => `${JSON.stringify({ type: 'thread.started', thread_id: id })}\n${JSON.stringify({ type: 'item.completed', item: { id: 'item_0', type: 'tool_call', tool: 'image_generation' } })}\n`;
/** What Codex does: writes generated_images/<thread id>/<call id>.png and names the thread. */
const draws = (bytes: Uint8Array = PNG) => (_call: Call, n: number) => {
  mkdirSync(join(home, 'generated_images', `thread-${n}`), { recursive: true });
  writeFileSync(join(home, 'generated_images', `thread-${n}`, 'call_1.png'), bytes);
  return said(started(`thread-${n}`));
};

function withCodex(exec: (call: Call, n: number) => Awaited<ReturnType<CodexRunner>> | Promise<Awaited<ReturnType<CodexRunner>>>, over: Partial<PainterDependencies> = {}, status = said('', 0, 'Logged in using ChatGPT\n')) {
  const s = storeOf(), runs: Call[] = [], checks: Call[] = [];
  const painter = createPainter({
    store: s.store, codexExecutable: () => 'codex-for-tests', readKey: () => null, shrink: async () => { throw new Error('no converter'); },
    environment: () => ({ PATH: '/bin', CODEX_HOME: home, OPENAI_API_KEY: 'sk-1', CODEX_API_KEY: 'sk-2', CODEX_ACCESS_TOKEN: 't', OPENAI_BASE_URL: 'https://example.com' }),
    runCodex: async (executable, args, options) => {
      const call = { executable, args, options };
      if (args[0] === 'login') { checks.push(call); return status; }
      runs.push(call);
      return exec(call, runs.length);
    },
    fetch: async () => { throw new Error('no network here'); },
    ...over,
  });
  return { ...s, painter, runs, checks };
}
const finish = async (painter: ReturnType<typeof createPainter>, looks: string[], source: 'chatgpt' | 'key') => {
  await painter.start(looks.map(scene), source, NAMES);
  await painter.ended();
  return painter.state();
};

describe('the prompt', () => {
  it('is the look, two colors and the style', () => {
    expect(paintingPrompt(scene('drum kit'))).toBe(`drum kit. Main colors #102030 and #ffaa00. ${PAINTING_STYLE}`);
    expect(paintingPrompt({ look: 'drum kit', deep: SECRET, pop: 'url(x)' })).toMatch(/^drum kit\. Main colors #[0-9a-f]{6} and #[0-9a-f]{6}\. Painted scene/);
  });
});

describe('painting through Codex', () => {
  it('paints each look once and saves it', async () => {
    let changes = 0;
    const t = withCodex(draws(), { onChange: () => { changes++; } });
    const first = await t.painter.start([scene('drum kit'), scene('grilled cheese'), scene('drum kit')], 'chatgpt', NAMES);
    expect(first).toEqual({ done: 0, total: 2 });
    expect(isPainting(first)).toBe(true);
    await t.painter.ended();
    expect(t.painter.state()).toEqual({ done: 2, total: 2 });
    expect(isPainting(t.painter.state())).toBe(false);
    expect(t.looks.painted).toEqual({ 'drum kit': { src: '/api/me/pictures/painted-drum-kit.png' }, 'grilled cheese': { src: '/api/me/pictures/painted-grilled-cheese.png' } });
    expect(t.pictures.get('painted-drum-kit.png')).toEqual(PNG);
    expect(changes).toBeGreaterThanOrEqual(3);
    // What's painted isn't painted again.
    expect(await t.painter.start([scene('drum kit')], 'chatgpt', NAMES)).toEqual({ done: 0, total: 0 });
    expect(t.runs.length).toBe(2);
  });
  it('gives Codex the look alone, an empty folder, no key and no way to write', async () => {
    let inside: string[] | null = null;
    const t = withCodex((call, n) => { inside = readdirSync(call.options.cwd); return draws()(call, n); });
    await t.painter.start([{ ...scene('drum kit'), text: SECRET, quote: SECRET } as never, scene('theo smiling')], 'chatgpt', NAMES);
    await t.painter.ended();
    expect(t.runs.length).toBe(1);
    const [{ args, options }] = t.runs;
    expect(options.input).toStartWith('$imagegen ');
    expect(options.input).toContain(paintingPrompt(scene('drum kit')));
    expect(JSON.stringify([args, options.input])).not.toMatch(/burned|theo/i);
    expect(inside).toEqual([]);
    expect(options.cwd).not.toStartWith(home);
    expect(existsSync(options.cwd)).toBe(false);
    for (const call of [...t.runs, ...t.checks]) {
      expect(Object.keys(call.options.env).filter(name => /^(OPENAI_|CODEX_API|CODEX_ACCESS)/.test(name))).toEqual([]);
      expect(call.options.env.CLAUDE_MEM_INTERNAL).toBe('1');
      expect(call.options.env.CODEX_HOME).toBe(home);
    }
    expect(args).toContain('--json');
    expect(args).toContain('--ephemeral');
    expect(args).toContain('--ignore-user-config');
    expect(args.join(' ')).toContain('":root"="deny"');
    expect(args.join(' ')).not.toMatch(/"write"|danger|bypass|full-auto/);
  });
  it('runs only on a ChatGPT sign-in', async () => {
    for (const status of [said('', 0, 'API key configured - sk-***\n'), said('', 0, 'Logged in using access token\n'), said('', 1, 'Not logged in\n'), said('', 1, 'Logged in using ChatGPT\n')]) {
      const t = withCodex(draws(), {}, status);
      expect(await finish(t.painter, ['drum kit'], 'chatgpt')).toEqual({ done: 0, total: 1, error: PAINTING_STOPS['not-chatgpt'] });
      expect(t.runs).toEqual([]);
      expect((await t.painter.can()).chatgpt).toBe(false);
    }
    const none = withCodex(draws(), {}, { ...said('', null), spawnError: new Error('ENOENT') } as never);
    expect((await finish(none.painter, ['drum kit'], 'chatgpt'))?.error).toBe(PAINTING_STOPS['no-codex']);
  });
  it('takes only a picture this run made', async () => {
    mkdirSync(join(home, 'generated_images', 'thread-old'), { recursive: true });
    writeFileSync(join(home, 'generated_images', 'thread-old', 'old.png'), PNG);
    const elsewhere = (id: string) => { mkdirSync(join(home, 'generated_images', id), { recursive: true }); writeFileSync(join(home, 'generated_images', id, 'new.png'), PNG); };
    const cases: Array<(call: Call) => Awaited<ReturnType<CodexRunner>>> = [
      () => said(started('thread-old')), // was there before
      () => { elsewhere('someone-else'); return said(started('mine')); }, // the owner's own Codex, at the same moment
      () => { elsewhere('no-id'); return said(''); },
      () => { mkdirSync(join(home, 'generated_images', 'linked')); symlinkSync(join(home, 'generated_images', 'thread-old', 'old.png'), join(home, 'generated_images', 'linked', 'a.png')); return said(started('linked')); },
      () => said(started('../..')),
    ];
    for (const exec of cases) {
      const t = withCodex(exec);
      expect((await finish(t.painter, ['drum kit'], 'chatgpt'))?.error).toBe(PAINTING_STOPS['codex-no-picture']);
      expect(t.pictures.size).toBe(0);
    }
    const workspace = withCodex(call => { mkdirSync(join(call.options.cwd, 'generated_images')); writeFileSync(join(call.options.cwd, 'generated_images', 'a.png'), PNG); return said(started('x')); });
    expect(await finish(workspace.painter, ['drum kit'], 'chatgpt')).toEqual({ done: 1, total: 1 });
  });
  it('stops at the first failure and never goes on by itself', async () => {
    const t = withCodex((call, n) => n === 1 ? draws()(call, n) : said(`${started('b')}{"type":"turn.failed","error":{"message":"You’ve hit your usage limit. Visit https://example.com"}}`, 1));
    const state = await finish(t.painter, ['drum kit', 'grilled cheese', 'banjo'], 'chatgpt');
    expect(state).toEqual({ done: 1, total: 3, error: PAINTING_STOPS['plan-limit'] });
    expect(isPainting(state)).toBe(false);
    await Bun.sleep(10);
    expect(t.runs.length).toBe(2);
    expect(Object.keys(t.looks.painted)).toEqual(['drum kit']);
    // Asked again, it goes on with what's left.
    expect((await t.painter.start([scene('drum kit'), scene('banjo')], 'chatgpt', NAMES)).total).toBe(1);
    await t.painter.ended();
  });
  it('says plainly when Codex breaks, and refuses what is not a picture', async () => {
    expect((await finish(withCodex(() => said('', 2, 'error: unknown configuration field')).painter, ['banjo'], 'chatgpt'))?.error).toBe(PAINTING_STOPS['codex-failed']);
    for (const bytes of [Buffer.from('GIF89a----'), Buffer.alloc(12 * 1024 * 1024 + 1, 0x89)]) {
      rmSync(join(home, 'generated_images'), { recursive: true, force: true });
      const t = withCodex(draws(bytes));
      expect((await finish(t.painter, ['banjo'], 'chatgpt'))?.error).toBe(PAINTING_STOPS['not-a-picture']);
      expect(t.pictures.size).toBe(0);
    }
  });
  const untilStopped = (call: Call) => new Promise<ReturnType<typeof said>>(done => call.options.signal.addEventListener('abort', () => done(said('', null))));
  it('gives one picture only so long', async () => {
    const t = withCodex(untilStopped, { pictureLimitMs: 15 });
    expect(await finish(t.painter, ['banjo', 'drum kit'], 'chatgpt')).toEqual({ done: 0, total: 2, error: PAINTING_STOPS['too-long'] });
    expect(t.runs.length).toBe(1);
    expect(existsSync(t.runs[0].options.cwd)).toBe(false);
  });
  it('has one run at a time, and can be stopped', async () => {
    const t = withCodex(untilStopped);
    await t.painter.start([scene('banjo'), scene('drum kit')], 'chatgpt', NAMES);
    expect(await t.painter.start([scene('grilled cheese')], 'chatgpt', NAMES)).toEqual({ done: 0, total: 2 });
    while (!t.runs.length) await Bun.sleep(1);
    await t.painter.cancel();
    expect(t.painter.state()).toBeNull();
    expect(t.runs.length).toBe(1);
    await t.painter.cancel();
  });
  it('really starts and stops a command', async () => {
    if (process.platform === 'win32') return;
    // A stand-in for Codex: answers the sign-in question, then draws or hangs.
    const fake = join(home, 'fake-codex');
    writeFileSync(fake, `#!/bin/sh
if [ "$1" = login ]; then echo "Logged in using ChatGPT" >&2; exit 0; fi
read -r words; case "$words" in '$imagegen '*) ;; *) exit 9;; esac
if [ -e "$CODEX_HOME/hang" ]; then sleep 60; fi
mkdir -p "$CODEX_HOME/generated_images/t-$$"; printf '\\211PNG\\r\\n\\032\\nxx' > "$CODEX_HOME/generated_images/t-$$/c.png"
echo "{\\"type\\":\\"thread.started\\",\\"thread_id\\":\\"t-$$\\"}"
`, { mode: 0o755 });
    const s = storeOf();
    const painter = createPainter({ store: s.store, codexExecutable: () => fake, readKey: () => null, shrink: async bytes => bytes, environment: () => ({ PATH: process.env.PATH, CODEX_HOME: home }) });
    expect((await painter.can()).chatgpt).toBe(true);
    expect(await finish(painter, ['banjo'], 'chatgpt')).toEqual({ done: 1, total: 1 });
    writeFileSync(join(home, 'hang'), '');
    await painter.start([scene('drum kit')], 'chatgpt', NAMES);
    await Bun.sleep(150);
    const asked = Date.now();
    await painter.cancel();
    expect(Date.now() - asked).toBeLessThan(4_000);
    expect(painter.state()).toBeNull();
  });
});

describe('painting with an image key', () => {
  const b64 = PNG.toString('base64');
  function withKey(key: PaintingKey | null, answer: (n: number) => Response | Promise<Response>, over: Partial<PainterDependencies> = {}) {
    const requests: Array<{ url: string; init: RequestInit; body: any }> = [];
    return { requests, ...withCodex(() => { throw new Error('no Codex here'); }, {
      readKey: () => key, fetch: async (url, init) => { requests.push({ url, init, body: JSON.parse(String(init.body)) }); return answer(requests.length); }, ...over,
    }) };
  }
  it('asks OpenRouter for the look and nothing else', async () => {
    const t = withKey({ service: 'openrouter', key: 'sk-or-1' }, () => Response.json({ created: 1, data: [{ b64_json: b64, media_type: 'image/png' }] }));
    expect(await finish(t.painter, ['drum kit'], 'key')).toEqual({ done: 1, total: 1 });
    expect(t.requests[0].url).toBe('https://openrouter.ai/api/v1/images');
    expect(t.requests[0].body).toEqual({ model: `google/${PAINTING_MODEL}`, prompt: paintingPrompt(scene('drum kit')), aspect_ratio: '9:16', resolution: '1K' });
    expect((t.requests[0].init.headers as Record<string, string>).authorization).toBe('Bearer sk-or-1');
    expect(t.requests[0].init.redirect).toBe('manual');
    expect(t.pictures.get('painted-drum-kit.png')).toEqual(PNG);
    expect(await t.painter.can()).toEqual({ photos: true, chatgpt: true, key: 'openrouter' });
  });
  it('asks Gemini, and takes the picture, not a sketch', async () => {
    const t = withKey({ service: 'gemini', key: 'g-1' }, () => Response.json({ candidates: [{ content: { parts: [
      { thought: true, inlineData: { mimeType: 'image/png', data: Buffer.from('sketch').toString('base64') } }, { text: 'Here' }, { inlineData: { mimeType: 'image/png', data: b64 } },
    ] } }] }));
    expect(await finish(t.painter, ['drum kit'], 'key')).toEqual({ done: 1, total: 1 });
    expect(t.requests[0].url).toBe(`https://generativelanguage.googleapis.com/v1/models/${PAINTING_MODEL}:generateContent`);
    expect(t.requests[0].body).toEqual({ contents: [{ role: 'user', parts: [{ text: paintingPrompt(scene('drum kit')) }] }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '9:16', imageSize: '1K' } } });
    expect(t.requests[0].url).not.toContain('g-1');
  });
  it('stops at the first refusal, in plain words, without asking twice', async () => {
    const cases: Array<[Response | Error, string]> = [
      [new Response('', { status: 401 }), PAINTING_STOPS['key-refused']], [new Response('{"error":{"message":"API key not valid."}}', { status: 400 }), PAINTING_STOPS['key-refused']],
      [new Response('', { status: 402 }), PAINTING_STOPS['key-money']], [new Response('', { status: 429, headers: { 'retry-after': '1' } }), PAINTING_STOPS['key-limit']],
      [new Response('', { status: 500 }), PAINTING_STOPS['key-failed']], [new Response(null, { status: 302, headers: { location: 'https://example.com' } }), PAINTING_STOPS['key-failed']],
      [new TypeError('offline'), PAINTING_STOPS['key-failed']], [Response.json({ data: [] }), PAINTING_STOPS['key-no-picture']],
      [Response.json({ data: [{ b64_json: Buffer.from('hello there').toString('base64') }] }), PAINTING_STOPS['not-a-picture']],
    ];
    for (const [answer, error] of cases) {
      const t = withKey({ service: 'openrouter', key: 'sk-or-1' }, () => { if (answer instanceof Error) throw answer; return answer; });
      expect(await finish(t.painter, ['drum kit', 'banjo'], 'key')).toEqual({ done: 0, total: 2, error });
      expect(t.requests.length).toBe(1);
    }
  });
  it('never sends a cmem.ai key, or a key that belongs to another address', async () => {
    const own = 'https://openrouter.ai/api/v1/chat/completions', cmem = 'https://cmem.ai/api/v1/chat/completions';
    expect(choosePaintingKey({ openRouter: { apiKey: 'sk-or-1', apiUrl: own }, gemini: ['g-1'] })).toEqual({ service: 'openrouter', key: 'sk-or-1' });
    expect(choosePaintingKey({ openRouter: { apiKey: 'cm_pro_1', apiUrl: cmem }, gemini: [] })).toBeNull();
    expect(choosePaintingKey({ openRouter: { apiKey: 'cm_pro_1', apiUrl: own }, gemini: ['cm_pro_2', 'g-1'] })).toEqual({ service: 'gemini', key: 'g-1' });
    for (const apiUrl of ['https://gateway.example.com/v1/chat/completions', 'https://openrouter.ai.example.com/v1']) expect(choosePaintingKey({ openRouter: { apiKey: 'sk-1', apiUrl }, gemini: [] })).toBeNull();
    for (const key of [null, { service: 'openrouter', key: 'cm_pro_1' }, { service: 'gemini', key: 'cm_pro_1' }] as const) {
      const t = withKey(key, () => new Response());
      expect((await finish(t.painter, ['banjo'], 'key'))?.error).toBe(PAINTING_STOPS['no-key']);
      expect(t.requests).toEqual([]);
    }
  });
  it('reads the key from Claude-Mem’s own settings', async () => {
    const names = ['CLAUDE_MEM_OPENROUTER_API_KEY', 'CLAUDE_MEM_OPENROUTER_BASE_URL', 'CLAUDE_MEM_GEMINI_API_KEY'] as const;
    const before = names.map(name => process.env[name]);
    const which = async (...values: Array<string | undefined>) => {
      names.forEach((name, i) => { if (values[i] === undefined) delete process.env[name]; else process.env[name] = values[i]; });
      return (await createPainter({ store: storeOf().store, runCodex: async () => said('', 1) }).can()).key;
    };
    try {
      expect(await which()).toBeNull();
      expect(await which('sk-or-1')).toBe('openrouter');
      expect(await which(undefined, undefined, 'g-1')).toBe('gemini');
      expect(await which('sk-1', 'https://gateway.example.com/v1')).toBeNull();
      expect(await which('cm_pro_1', undefined, 'cm_pro_2')).toBeNull();
    } finally {
      names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
    }
  });
  it('keeps the smaller copy when there is one', async () => {
    const reply = () => Response.json({ data: [{ b64_json: b64 }] }), key = { service: 'openrouter', key: 'sk-or-1' } as const;
    const smaller = withKey(key, reply, { shrink: async (_bytes, mime) => { expect(mime).toBe('image/png'); return WEBP; } });
    await finish(smaller.painter, ['banjo'], 'key');
    expect([...smaller.pictures.keys()]).toEqual(['painted-banjo.webp']);
    const broken = withKey(key, reply, { shrink: async () => Buffer.from('?') });
    await finish(broken.painter, ['banjo'], 'key');
    expect([...broken.pictures.keys()]).toEqual(['painted-banjo.png']);
  });
  it('says so when the folder can’t be written', async () => {
    const t = withKey({ service: 'openrouter', key: 'sk-or-1' }, () => Response.json({ data: [{ b64_json: b64 }] }));
    t.store.savePicture = () => { throw new Error('disk full'); };
    expect((await finish(t.painter, ['banjo', 'drum kit'], 'key'))?.error).toBe(PAINTING_STOPS['not-saved']);
    expect(t.requests.length).toBe(1);
  });
});

it('takes the keys out whatever their case', () => {
  expect(codexEnvironment({ Openai_Api_Key: 'x', codex_api_key: 'y', HOME: '/h' })).toEqual({ HOME: '/h', CLAUDE_MEM_INTERNAL: '1' });
});
