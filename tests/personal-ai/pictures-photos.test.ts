import { describe, expect, it } from 'bun:test';
import { createPhotoSearch, photographer } from '../../src/services/personal-ai/photo-search.js';
import type { PictureStore } from '../../src/services/personal-ai/pictures.js';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const NAMES = ['Theo', 'Grandma June'];

/** A page in the shape Commons sent on Dec 27, 2026. */
function page(name: string, index: number, over: Record<string, unknown> = {}, title = `File:${name} (Unsplash).jpg`) {
  const file = `${name.replace(/ /g, '_')}_(Unsplash).jpg`;
  return { pageid: 100 + index, ns: 6, title, index, imageinfo: [{
    size: 900_000, width: 3000, height: 2000, mime: 'image/jpeg',
    thumburl: `https://thumb.wikimedia.org/wikipedia/commons/thumb/4/4a/${file}/960px-${file}?utm_source=commons&utm_medium=api`,
    url: `https://upload.wikimedia.org/wikipedia/commons/4/4a/${file}?utm_source=commons`,
    descriptionurl: `https://commons.wikimedia.org/wiki/File:${file}`,
    extmetadata: { Artist: { value: 'Ada Example <a rel="nofollow" class="external text" href="https://unsplash.com/@ada">ada</a>' }, LicenseShortName: { value: 'CC0' } },
    ...over,
  }] };
}
const answer = (...pages: unknown[]) => () => Response.json(pages.length ? { query: { pages } } : { batchcomplete: true });

function setup(search: (words: string, call: number) => Response | Promise<Response>, photo: (url: string) => Response | Promise<Response> = () => new Response(JPEG), now = () => 0) {
  const looks = { found: {} as Record<string, unknown>, painted: {} }, pictures = new Map<string, Uint8Array>();
  const calls: Array<{ url: string; init: RequestInit }> = [], searches: string[] = [];
  const store: PictureStore = { readLooks: () => looks, saveLook: (kind, look, value) => { looks[kind as 'found'][look] = value; }, savePicture: (name, bytes) => { pictures.set(name, bytes); } };
  const { find } = createPhotoSearch({ store, now, fetch: async (url, init) => {
    calls.push({ url, init });
    if (!url.startsWith('https://commons.wikimedia.org/w/api.php?')) return photo(url);
    const words = new URL(url).searchParams.get('gsrsearch')!;
    searches.push(words);
    return search(words, searches.length);
  } });
  return { find: (look: unknown, wanted?: () => boolean) => find(look, NAMES, wanted), looks, pictures, calls, searches };
}

describe('finding a photo', () => {
  it('asks for the look alone, takes the best match by rank and keeps it', async () => {
    const t = setup(answer(page('Second kitchen', 2), page('Kitchen table', 1)));
    const found = await t.find('kitchen table');
    expect(found).toEqual({ src: '/api/me/pictures/photo-kitchen-table.jpg', by: 'Ada Example', link: 'https://commons.wikimedia.org/wiki/File:Kitchen_table_(Unsplash).jpg' });
    expect(t.looks.found).toEqual({ 'kitchen table': found });
    expect(t.pictures.get('photo-kitchen-table.jpg')).toEqual(Buffer.from(JPEG));
    expect(t.searches).toEqual(['kitchen table Unsplash haslicense:unrestricted']);
    // No query on the picture's address, and nothing sent but the client's name.
    expect(t.calls[1].url).toBe('https://thumb.wikimedia.org/wikipedia/commons/thumb/4/4a/Kitchen_table_(Unsplash).jpg/960px-Kitchen_table_(Unsplash).jpg');
    for (const { init } of t.calls) {
      expect(init.headers).toEqual({ 'user-agent': expect.stringMatching(/^claude-mem\/\S+ \(https:\/\/github\.com\/thedotmack\/claude-mem\)$/) });
      expect(init.body).toBeUndefined();
      expect(init.redirect).toBe('manual');
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
    // Asked once, then remembered.
    expect(await t.find('kitchen table')).toEqual(found);
    expect(t.calls.length).toBe(2);
  });
  it('stops when the owner chooses something else, also for looks already in line', async () => {
    let wanted = true;
    const t = setup(answer(page('Kitchen table', 1)), () => { wanted = false; return new Response(JPEG); });
    const [first, ...rest] = await Promise.all(['kitchen table', 'garden gate', 'old van'].map(look => t.find(look, () => wanted)));
    expect(first).not.toBeNull();
    expect(rest).toEqual([null, null]);
    expect(t.searches).toHaveLength(1);
  });
  it('remembers for a day that nothing fits', async () => {
    let clock = 0;
    const t = setup(answer(), undefined, () => clock);
    await t.find('teapot');
    await t.find('teapot');
    expect(t.searches).toHaveLength(1);
    clock = 25 * 60 * 60 * 1000;
    await t.find('teapot');
    expect(t.searches).toHaveLength(2);
  });
  it('sends nothing for a look with a name in it', async () => {
    const t = setup(answer(page('Drum kit', 1)));
    expect(await t.find('theo drum kit')).toBeNull();
    expect(await t.find('my secret, told at length')).toBeNull();
    expect(t.calls).toEqual([]);
  });
  it('prefers a tall one', async () => {
    const t = setup(answer(page('Banjo', 1), page('Banjo wall', 2, { width: 2000, height: 3000 })));
    expect((await t.find('banjo'))?.link).toContain('Banjo_wall');
  });
  it('leaves out other licenses, other files, small ones and other hosts', async () => {
    const t = setup(answer(
      page('A', 1, { extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' } } }), page('B', 2, { mime: 'image/svg+xml' }), page('C', 3, { width: 3000, height: 700 }),
      page('D', 4, { thumburl: 'https://example.com/d.jpg' }), page('E', 5, { thumburl: 'http://upload.wikimedia.org/e.jpg' }), page('F', 6, { thumburl: 'https://upload.wikimedia.org.example.com/f.jpg' }),
      page('G', 7, { descriptionurl: 'javascript:alert(1)' }), page('H', 8, {}, 'File:H.jpg')));
    expect(await t.find('banjo')).toBeNull();
    expect(t.calls.length).toBe(1);
  });
  it('never uses a stranger: skips people, and gives none when there are only people', async () => {
    const mixed = setup(answer(page('Woman with banjo', 1), page('Man-made banjo', 2), page('Banjo on a chair', 3)));
    expect((await mixed.find('banjo'))?.link).toContain('Banjo_on_a_chair');
    const only = setup(answer(page('Portrait of a girl', 1), page('Couple on a green bicycle', 2)));
    expect(await only.find('green bicycle')).toBeNull();
    expect(only.searches).toHaveLength(2); // two searches, no picture
    expect(only.calls).toHaveLength(2);
    expect(only.looks.found).toEqual({});
  });
  it('takes the photo whose name fits best, not the first or the tallest', async () => {
    const tall = { width: 2000, height: 3000 };
    const pick = async (look: string, ...names: Array<[string, object?]>) => (await setup(answer(...names.map(([name, over], n) => page(name, n + 1, over)))).find(look))?.link.split('File:')[1] ?? null;
    expect(await pick('green bicycle', ['White bicycle', tall], ['Garden', tall], ['Bicycle, green and old'])).toBe('Bicycle,_green_and_old_(Unsplash).jpg');
    expect(await pick('green bicycle', ['White bicycle', tall], ['Old bicycles'])).toBe('Old_bicycles_(Unsplash).jpg');
    expect(await pick('green bicycle', ['White bicycle', tall])).toBeNull();
    expect(await pick('pot on stove', ['Street food', tall], ['Stove'])).toBe('Stove_(Unsplash).jpg');
    expect(await pick('stage lights', ['Lost in the lights'])).toBe('Lost_in_the_lights_(Unsplash).jpg');
    expect(await pick('glass', ['Glasses'], ['Glass'])).toBe('Glasses_(Unsplash).jpg');
    for (const [look, title] of [['chocolate chip cookies', 'Cookie'], ['red roses', 'Red rose'], ['old houses', 'Old house'], ['wild horses', 'Wild horse'], ['potatoes', 'Potato'], ['movies', 'Movie'], ['berry', 'Berries'], ['old bus', 'Buses'], ['box', 'Boxes']]) {
      expect(await pick(look, [title])).toContain(title.replace(/ /g, '_'));
    }
  });
  it('tries the last word once when nothing comes back, then gives up and remembers nothing', async () => {
    const t = setup((_words, call) => call === 1 ? answer()() : answer(page('Bakery', 1))());
    expect((await t.find('morning bakery'))?.src).toBe('/api/me/pictures/photo-morning-bakery.jpg');
    expect(t.searches.map(words => words.split(' Unsplash')[0])).toEqual(['morning bakery', 'bakery']);
    const none = setup(answer());
    expect(await none.find('morning bakery')).toBeNull();
    expect(await none.find('banjo')).toBeNull();
    expect(none.searches.length).toBe(3);
    expect(none.looks.found).toEqual({});
  });
  it('refuses bytes that are not a picture, and too many of them', async () => {
    for (const body of ['<html>', new Uint8Array(8 * 1024 * 1024 + 1).fill(0xff)]) {
      const t = setup(answer(page('Banjo', 1)), () => new Response(body));
      expect(await t.find('banjo')).toBeNull();
      expect(t.pictures.size).toBe(0);
      expect(t.looks.found).toEqual({});
    }
  });
  it('follows a redirect only to the same hosts', async () => {
    const to = (location: string) => (url: string) => url.includes('960px') ? new Response(null, { status: 302, headers: { location } }) : new Response(JPEG);
    const good = setup(answer(page('Banjo', 1)), to('https://upload.wikimedia.org/banjo.jpg'));
    expect(await good.find('banjo')).not.toBeNull();
    for (const elsewhere of ['https://example.com/banjo.jpg', 'http://upload.wikimedia.org/banjo.jpg', 'https://127.0.0.1/']) {
      const bad = setup(answer(page('Banjo', 1)), to(elsewhere));
      expect(await bad.find('banjo')).toBeNull();
      expect(bad.calls.length).toBe(2);
    }
    const loop = setup(answer(page('Banjo', 1)), url => new Response(null, { status: 302, headers: { location: url } }));
    expect(await loop.find('banjo')).toBeNull();
    expect(loop.calls.length).toBe(5);
  });
  it('stays away for as long as Commons asks, with no second try', async () => {
    let clock = 1_000_000;
    const t = setup((_words, call) => call === 1 ? new Response('slow down', { status: 429, headers: { 'retry-after': '120' } }) : answer(page('Banjo', 1))(), undefined, () => clock);
    expect(await t.find('old banjo')).toBeNull();
    clock += 119_000;
    expect(await t.find('old banjo')).toBeNull();
    expect(t.calls.length).toBe(1);
    clock += 1_000;
    expect(await t.find('old banjo')).not.toBeNull();
  });
  it('asks one thing at a time, and the same look only once', async () => {
    let open = 0, most = 0;
    const slow = async (response: Response) => { most = Math.max(most, ++open); await Bun.sleep(3); open--; return response; };
    const t = setup(() => slow(answer(page('Banjo', 1), page('Drum kit', 2))()), () => slow(new Response(JPEG)));
    const [one, two, other] = await Promise.all([t.find('banjo'), t.find('banjo'), t.find('drum kit')]);
    expect(two).toEqual(one!);
    expect(other).not.toBeNull();
    expect(most).toBe(1);
    expect(t.calls.length).toBe(4);
  });
  it('gives none when the network or the answer is broken, and works again after', async () => {
    const t = setup((_words, call) => { if (call === 1) throw new TypeError('offline'); if (call === 2) return new Response('<html>'); if (call === 3) return new Response('', { status: 503 }); return answer(page('Banjo', 1))(); });
    for (let i = 0; i < 3; i++) expect(await t.find('banjo')).toBeNull();
    expect(await t.find('banjo')).not.toBeNull();
  });
});

it('reads the photographer’s name out of the credit', () => {
  expect(photographer('Clem Example <a rel="nofollow" href="https://unsplash.com/@clem">clem</a>')).toBe('Clem Example');
  expect(photographer('<a href="https://unsplash.com/@clem">Clem &amp; Co</a>')).toBe('Clem & Co');
  expect(photographer('Jos&#233; &#x4e;. <b>Example</b>')).toBe('José N. Example');
  expect(photographer('&lt;script&gt;x&lt;/script&gt;')).not.toMatch(/[<>]/);
  expect(photographer('é'.repeat(300))).toHaveLength(80);
  expect(photographer(undefined)).toBe('');
});
