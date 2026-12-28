import { describe, expect, it } from 'bun:test';
import { chooseAccountKey, createPlanPictures } from '../../src/services/personal-ai/plan-pictures.js';
import type { PictureStore } from '../../src/services/personal-ai/pictures.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const KEY = 'cm_pro_0123456789abcdef01234567';
const SCENE = { look: 'green bicycle', deep: '#3b2a20', pop: '#f2b45a' };
const painted = (remaining = 9) => () => Response.json({ image: `data:image/jpeg;base64,${JPEG.toString('base64')}`, limit: 60, remaining, resets_at: '2027-01-01T00:00:00.000Z' });
const has = (remaining: number) => () => Response.json({ limit: 60, remaining, resets_at: '2027-01-01T00:00:00.000Z' });
const NONE = () => Response.json({ error: 'paid_plan_only' }, { status: 402 });

function setup({ plan = has(10), picture = painted(), key = KEY as string | null }: { plan?: () => Response | Promise<Response>; picture?: () => Response | Promise<Response>; key?: string | null } = {}) {
  const looks = { found: {}, painted: {} as Record<string, unknown> }, files = new Map<string, Uint8Array>();
  const calls: Array<{ url: string; init: RequestInit }> = [], clock = { now: Date.parse('2026-12-28T12:00:00Z') }, use = { plan, picture, key };
  const store: PictureStore = { readLooks: () => looks, saveLook: (kind, look, value) => { looks[kind as 'painted'][look] = value; }, savePicture: (name, bytes) => { files.set(name, bytes); } };
  const mine = createPlanPictures({ store, readKey: () => use.key, now: () => clock.now, shrink: async bytes => bytes,
    fetch: async (url, init) => { calls.push({ url, init }); return init.method === 'POST' ? use.picture() : use.plan(); } });
  return { ...mine, draw: (scene = SCENE, wanted?: () => boolean) => mine.draw(scene, ['Theo'], wanted), looks, files, calls, clock, use, sent: () => calls.map(({ init }) => init.method) };
}

describe('pictures that come with a paid plan', () => {
  it('sends the look, two colors and the account’s key, nothing else, and paints it once', async () => {
    const t = setup();
    expect(await t.draw()).toEqual({ src: '/api/me/pictures/painted-green-bicycle.jpg' });
    expect(t.looks.painted).toEqual({ 'green bicycle': { src: '/api/me/pictures/painted-green-bicycle.jpg' } });
    expect(t.files.get('painted-green-bicycle.jpg')).toEqual(JPEG);
    expect(t.sent()).toEqual(['GET', 'POST']);
    for (const { url, init } of t.calls) {
      expect(url).toBe('https://cmem.ai/api/images/v1/scenes');
      expect(init.redirect).toBe('manual');
    }
    expect(t.calls[1].init.headers).toEqual({ authorization: `Bearer ${KEY}`, 'content-type': 'application/json' });
    expect(JSON.parse(String(t.calls[1].init.body))).toEqual({ scene: 'green bicycle', colors: ['#3b2a20', '#f2b45a'], consumer: 'personal-ai' });
    expect(await t.left()).toBe(9);
    await t.draw();
    expect(t.calls).toHaveLength(2);
  });

  it('asks for the same look once, however many pages want it', async () => {
    const t = setup();
    const [one, two] = await Promise.all([t.draw(), t.draw()]);
    expect(one).toEqual(two!);
    expect(t.sent()).toEqual(['GET', 'POST']);
  });

  it('sends nothing without a cmem.ai key, or for words that may not leave', async () => {
    for (const key of [null, '', 'sk-or-v1-someone-elses']) {
      const t = setup({ key });
      expect(await t.left()).toBeNull();
      expect(await t.draw()).toBeNull();
      expect(t.calls).toEqual([]);
    }
    const t = setup();
    for (const look of ['theo drum kit', 'my secret, told at length', '']) expect(await t.draw({ ...SCENE, look })).toBeNull();
    expect(await t.draw({ ...SCENE, deep: 'red; my secret' })).toBeNull();
    expect(await t.draw(SCENE, () => false)).toBeNull();
    expect(t.calls).toEqual([]);
  });

  it('gives nothing on a trial, and asks for no picture', async () => {
    const t = setup({ plan: NONE });
    expect(await t.draw()).toBeNull();
    expect(await t.left()).toBeNull();
    expect(t.sent()).toEqual(['GET']);
    // A plan that starts later is noticed.
    t.use.plan = has(60);
    t.clock.now += 11 * 60_000;
    expect(await t.left()).toBe(60);
  });

  it('stops at the month’s number and starts again with the next month', async () => {
    const t = setup({ picture: () => Response.json({ error: 'monthly_limit', remaining: 0, resets_at: '2027-01-01T00:00:00.000Z' }, { status: 429 }) });
    expect(await t.draw()).toBeNull();
    expect(await t.left()).toBe(0);
    await t.draw({ ...SCENE, look: 'old van' });
    expect(t.sent()).toEqual(['GET', 'POST']);
    t.clock.now = Date.parse('2027-01-01T00:00:01Z');
    t.use.picture = painted(59);
    expect(await t.draw()).not.toBeNull();
    expect(await t.left()).toBe(59);
  });

  it('stays quiet for a while after a failure, never repeats a picture by itself, and works again', async () => {
    for (const picture of [() => { throw new TypeError('offline'); }, () => new Response('<html>'), () => new Response('', { status: 502 }), () => new Response('', { status: 302, headers: { location: 'https://example.com' } }), () => Response.json({ image: 'data:text/html;base64,AAAA' }), () => Response.json({ image: 'data:image/png;base64,AAAA', remaining: 5 })]) {
      const t = setup({ picture });
      expect(await t.draw()).toBeNull();
      expect(await t.draw({ ...SCENE, look: 'old van' })).toBeNull();
      expect(t.sent().filter(method => method === 'POST')).toHaveLength(1);
      expect(t.files.size).toBe(0);
      t.use.picture = painted();
      t.clock.now += 11 * 60_000;
      expect(await t.draw()).not.toBeNull();
    }
  });

  it('keeps what it knew about the plan while cmem.ai is away', async () => {
    const t = setup();
    expect(await t.left()).toBe(10);
    t.clock.now += 11 * 60_000;
    t.use.plan = () => new Response('', { status: 503 });
    expect(await t.left()).toBe(10);
    t.use.key = KEY.replace('0', 'f'); // another account knows nothing of it
    expect(await t.left()).toBeNull();
  });
});

it('finds the account’s key and never takes another service’s', () => {
  expect(chooseAccountKey({ CLAUDE_MEM_CLOUD_SYNC_TOKEN: ` ${KEY} ` })).toBe(KEY);
  expect(chooseAccountKey({ CLAUDE_MEM_CLOUD_SYNC_TOKEN: '', CLAUDE_MEM_OPENROUTER_API_KEY: KEY })).toBe(KEY);
  expect(chooseAccountKey({ CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-v1-x', CLAUDE_MEM_PRO_MEMORY_KEY: KEY })).toBe(KEY);
  expect(chooseAccountKey({ CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-v1-x' })).toBeNull();
});
