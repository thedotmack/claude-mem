import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeChoices } from '../../plugin/ui/personal-ai/core.mjs';
import { draft, finished, hasSecret, heads } from '../../plugin/ui/personal-ai/clean.mjs';
import { readSharing, readState, startFolder, writeSharing } from '../../src/services/personal-ai/folder.js';
import { createPersonalAiService, PERSONAL_AI_MENU } from '../../src/services/personal-ai/service.js';
import { createSharing, refOf, type Live } from '../../src/services/personal-ai/sharing.js';
// @ts-expect-error a page script, with no types of its own
import { partOf } from '../../plugin/ui/personal-ai/share-rules.mjs';

const ME = `# Me

## Food

- **Plum jam:** still true. <!-- id: plum-jam -->

## People across the years

- **Theo Marsh:** 2005 to 2024. Friend. <!-- id: theo -->
`;
const STORY = { id: 'one-show', title: 'The band that played once', when: '2005 to 2006', deep: '#3b0f35', pop: '#ff8a5c', people: ['theo'], parts: ['Work and projects'], cover: 'stage lights', cards: [
  { look: 'drum kit', when: 'March 4, 2005', text: 'You and Theo Marsh meet in Tucson.', quote: 'best night of my life', by: 'you' },
  { words: 'same time next year?', when: 'Theo, the next morning', by: 'Theo' },
  { look: 'letter', when: '2006', text: 'You write it down. The password is hunter22! and nobody knows.' },
] };
let dir: string, up: Live, asked: Array<{ method: string; key: string | null; body: any }>, reachable: boolean;
const fetcher = (async (_url: string, init: RequestInit) => {
  if (!reachable) throw new Error('offline');
  const body = init.body ? JSON.parse(String(init.body)) : null;
  asked.push({ method: init.method!, key: new Headers(init.headers).get('authorization'), body });
  if (body?.stories) up.stories = up.stories.filter(s => !body.stories.includes(s.ref));
  if (body?.likes) up.shelves = up.shelves.map(s => ({ ...s, items: s.items.filter(i => !body.likes.some((l: any) => l.title === s.title && l.names.includes(i.name))) }));
  return Response.json(up);
}) as unknown as typeof fetch;
const make = () => createSharing({ file: { read: () => readSharing(dir), write: next => writeSharing(dir, next) }, state: () => readState(dir), menu: PERSONAL_AI_MENU, fetcher });
const choose = (answers: Record<string, string>) => writeFileSync(join(dir, 'choices.md'), writeChoices('', PERSONAL_AI_MENU, { parts: answers } as never));
const post = (id: string) => { const key = readSharing(dir)!.key!; up.stories.push({ ref: refOf(key, id), id: 'x', url: 'https://my-space.ai/x', title: 'x', hidden: false }); };

beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), 'pai-share-')), 'mine');
  startFolder(dir); writeFileSync(join(dir, 'me.md'), ME); writeFileSync(join(dir, 'stories.json'), JSON.stringify([STORY]));
  choose({ Friends: 'yes', 'Work and projects': 'yes', 'Food and drink': 'yes' });
  up = { name: null, stories: [], shelves: [] }; asked = []; reachable = true;
});
afterEach(() => rmSync(join(dir, '..'), { recursive: true, force: true }));

describe('before anything is shared', () => {
  it('makes no key, no file and no request', async () => {
    const sharing = make();
    expect(await sharing.keepInStep()).toBe(true);
    expect(await sharing.look()).toMatchObject({ key: null, live: { stories: [] } });
    expect(asked).toEqual([]);
    expect(existsSync(join(dir, 'sharing.json'))).toBe(false);
  });
  it('keeps the key out of a shared folder, for the owner only', () => {
    make().ready({ story: 'one-show' });
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('sharing.json');
    if (process.platform !== 'win32') expect(statSync(join(dir, 'sharing.json')).mode & 0o777).toBe(0o600);
  });
  it('adds the file to the .gitignore of a folder from before sharing, once, and leaves the owner’s own alone', () => {
    const ignore = join(dir, '.gitignore');
    writeFileSync(ignore, 'me.md\npage.json\nmine/');
    make().ready({ story: 'one-show' }); make().ready({ story: 'one-show' });
    expect(readFileSync(ignore, 'utf8')).toBe('me.md\npage.json\nmine/\nsharing.json\n');
    writeFileSync(ignore, '*\n');
    make().ready({ story: 'one-show' });
    expect(readFileSync(ignore, 'utf8')).toBe('*\n');
  });
});

describe('a story that is up', () => {
  it('comes down when its part is locked or closed, and stays up otherwise', async () => {
    const sharing = make();
    for (const answer of ['never', 'not now']) {
      choose({ Friends: 'yes', 'Work and projects': 'yes' });
      sharing.ready({ story: 'one-show' }); post('one-show');
      expect(await sharing.keepInStep()).toBe(true);
      expect(up.stories).toHaveLength(1);
      choose({ Friends: answer, 'Work and projects': 'yes' });
      expect(await sharing.keepInStep()).toBe(true);
      expect(up.stories).toHaveLength(0);
    }
  });
  it('comes down when it is gone from the folder, and not over a typo', async () => {
    const sharing = make(); sharing.ready({ story: 'one-show' }); post('one-show');
    writeFileSync(join(dir, 'stories.json'), '[{ oops');
    await sharing.keepInStep(); expect(up.stories).toHaveLength(1);
    writeFileSync(join(dir, 'stories.json'), '[]');
    await sharing.keepInStep(); expect(up.stories).toHaveLength(0);
  });
  it('says when my-space.ai could not be reached', async () => {
    const sharing = make(); sharing.ready({ story: 'one-show' }); post('one-show'); choose({ Friends: 'never' });
    reachable = false; expect(await sharing.keepInStep()).toBe(false); expect(await sharing.takeDown('one-show')).toBe(false);
    reachable = true; expect(await sharing.keepInStep()).toBe(true); expect(up.stories).toHaveLength(0);
  });
  it('is not handed over at all when it is locked', () => {
    choose({ Friends: 'never' });
    expect(make().ready({ story: 'one-show' })).toBeNull();
    expect(make().ready({ story: 'no-such-story' })).toBeNull();
    expect(existsSync(join(dir, 'sharing.json'))).toBe(false);
  });
  it('comes down for a lock even when page.json or looks.json has a typo', async () => {
    const sharing = make(); sharing.ready({ story: 'one-show' }); post('one-show'); choose({ Friends: 'never' });
    writeFileSync(join(dir, 'page.json'), '{ oops'); writeFileSync(join(dir, 'looks.json'), '{ oops');
    await sharing.keepInStep(); expect(up.stories).toHaveLength(0);
  });
  it('still follows the parts it went up with after it is opened again and not posted', async () => {
    const sharing = make(); sharing.ready({ story: 'one-show' }); post('one-show');
    writeFileSync(join(dir, 'stories.json'), JSON.stringify([{ ...STORY, people: [], parts: ['Food and drink'] }]));
    sharing.ready({ story: 'one-show' });
    choose({ Friends: 'yes', 'Work and projects': 'not now', 'Food and drink': 'yes' });
    await sharing.keepInStep(); expect(up.stories).toHaveLength(0);
    // Shared again on purpose with that part closed, it stays up.
    sharing.ready({ story: 'one-show' }); post('one-show');
    await sharing.keepInStep(); expect(up.stories).toHaveLength(1);
  });
  it('comes down with any part that closes when it does not say what it touches', async () => {
    const { parts: _, ...old } = STORY; writeFileSync(join(dir, 'stories.json'), JSON.stringify([old]));
    const sharing = make(); sharing.ready({ story: 'one-show' }); post('one-show');
    choose({ Friends: 'yes', 'Work and projects': 'yes', 'Food and drink': 'never' });
    await sharing.keepInStep(); expect(up.stories).toHaveLength(0);
  });
  it('is still followed when it is shared again while it is coming down', async () => {
    let during = () => {};
    const slow = (async (url: string, init: RequestInit) => { const answer = await fetcher(url, init); during(); return answer; }) as unknown as typeof fetch;
    const sharing = createSharing({ file: { read: () => readSharing(dir), write: next => writeSharing(dir, next) }, state: () => readState(dir), menu: PERSONAL_AI_MENU, fetcher: slow });
    sharing.ready({ story: 'one-show' }); post('one-show');
    during = () => { during = () => {}; sharing.ready({ story: 'one-show' }); post('one-show'); };
    expect(await sharing.takeDown('one-show')).toBe(true);
    choose({ Friends: 'never' });
    await sharing.keepInStep(); expect(up.stories).toHaveLength(0);
    // Taken down with nothing in between, it's off the list.
    choose({ Friends: 'yes' }); sharing.ready({ story: 'one-show' }); await sharing.takeDown('one-show');
    expect(readSharing(dir)!.shared).toEqual({});
  });
  it('never puts a new key over a file it cannot read', async () => {
    writeFileSync(join(dir, 'sharing.json'), '{ "key": "space_old",');
    const sharing = make();
    expect(sharing.ready({ story: 'one-show' })).toBeNull();
    expect(await sharing.like('plum-jam', true)).toBe(false);
    expect(await sharing.look()).toBeNull();
    // It may say what is up, so it isn't taken for nothing.
    expect(sharing.any()).toBe(true); expect(await sharing.keepInStep()).toBe(false); expect(asked).toEqual([]);
    expect(readFileSync(join(dir, 'sharing.json'), 'utf8')).toBe('{ "key": "space_old",');
  });
});

describe('a like on the page', () => {
  it('belongs to a part by the words of its heading, not by letters inside a word', () => {
    for (const [heading, part] of [['Work', 'Work and projects'], ['Working life', 'Work and projects'], ['Workplace', 'Work and projects'], ['TV shows', 'Music, books, shows, games, art'], ['Art', 'Music, books, shows, games, art'], ['Places', 'Places and trips'], ['Road trips', 'Places and trips'], ['Roadtrips', 'Places and trips'], ['Pets', 'Pets'], ['Pet names', 'Pets']]) expect(partOf(heading)).toBe(part);
    for (const heading of ['Workouts', 'Work-outs', 'Networking', 'Smart home', 'Heart', 'Showers', 'Competitions', 'Hip replacement', 'Placebo']) expect(partOf(heading)).toBeNull();
  });
  it('starts off, and comes off with its switch or its lock', async () => {
    const sharing = make(), page = [{ title: 'Food', name: 'Plum jam', id: 'plum-jam' }], shelf = () => { up.shelves = [{ title: 'Food', items: [{ name: 'Plum jam', now: 'still true.' }] }]; };
    expect((await sharing.look())!.likes).toEqual({});
    await sharing.like('plum-jam', true); sharing.ready({ page }); shelf();
    await sharing.keepInStep(); expect(up.shelves[0].items).toHaveLength(1);
    expect(await sharing.like('plum-jam', false)).toBe(true); expect(up.shelves[0].items).toHaveLength(0);
    await sharing.like('plum-jam', true); shelf(); choose({ 'Food and drink': 'never' });
    await sharing.keepInStep(); expect(up.shelves[0].items).toHaveLength(0);
  });
  it('still comes off after the page is opened again without it and not posted', async () => {
    const sharing = make(); await sharing.like('plum-jam', true);
    sharing.ready({ page: [{ title: 'Food', name: 'Plum jam', id: 'plum-jam' }] }); up.shelves = [{ title: 'Food', items: [{ name: 'Plum jam', now: 'still true.' }] }];
    sharing.ready({ page: [] });
    choose({ 'Food and drink': 'never' });
    await sharing.keepInStep(); expect(up.shelves[0].items).toHaveLength(0);
  });
});

const worker = () => createPersonalAiService({
  dir: () => dir, hidePasswords: () => {}, hidesPasswords: () => true, refreshWaitMs: 5,
  topOfMind: { isOn: () => false, sync: () => ({ entries: 0, leftOut: [], changed: 0 }), refresh: () => {}, off: () => 0, opened: () => {}, said: () => {} },
  painter: () => ({ state: () => null, cancel: async () => {}, can: async () => ({ photos: true, chatgpt: false, key: null }) }) as never,
  planPictures: () => ({ left: async () => null, draw: async () => null }) as never,
  sharing: options => createSharing({ ...options, fetcher }),
});
describe('the worker', () => {
  it('checks the locks when the page looks, so one made just before Post counts', async () => {
    const service = worker(); service.sharing.ready({ story: 'one-show' });
    choose({ Friends: 'never' }); post('one-show');
    expect((await service.sharing.look())!.live).toMatchObject({ stories: [] });
    await service.close();
  });
  it('takes a story down after a lock saved in the app', async () => {
    writeSharing(dir, { key: null, likes: {}, shared: {}, page: [] });
    const service = worker();
    expect(service.sharing.ready({ story: 'one-show' })).toMatchObject({ key: expect.stringMatching(/^space_/) });
    post('one-show');
    const before = service.readFile('choices')!;
    service.writeFile('choices', { text: writeChoices(before.text, PERSONAL_AI_MENU, { parts: { Friends: 'never' } } as never), rev: before.rev });
    for (let i = 0; i < 100 && up.stories.length; i++) await Bun.sleep(5);
    expect(up.stories).toHaveLength(0);
    await service.close();
  });
});

describe('cleaning', () => {
  const people = [{ name: 'Theo Marsh', who: 'Friend.', person: true }];
  it('takes out names, places, days, other people’s words and photos', () => {
    const out = JSON.stringify(finished(draft(STORY, people, 'cleaned')));
    for (const gone of ['Theo', 'Marsh', 'Tucson', 'March 4', 'same time next year']) expect(out).not.toContain(gone);
    expect(out).toContain('best night of my life'); // their own words stay
    expect(out).toContain('a friend');
  });
  it('keeps every word as it is, points out who is named, and never lets a password out', () => {
    const asIs = draft(STORY, people, 'as-is'), out = JSON.stringify(finished(asIs));
    expect(out).toContain('Theo Marsh'); expect(out).toContain('same time next year');
    expect(heads(asIs).people.length).toBeGreaterThan(0);
    for (const mode of ['as-is', 'cleaned'] as const) expect(JSON.stringify(finished(draft(STORY, people, mode)))).not.toContain('hunter22');
    expect(hasSecret('The password is hunter22!')).toBe(true);
  });
});
