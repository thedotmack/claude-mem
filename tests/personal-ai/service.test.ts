import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPersonalAiService, peopleNames, PERSONAL_AI_MENU, scenesOf } from '../../src/services/personal-ai/service.js';
import { readState } from '../../src/services/personal-ai/folder.js';
import { writeChoices } from '../../plugin/ui/personal-ai/core.mjs';
import type { PictureStore } from '../../src/services/personal-ai/pictures.js';

const ME = `# Me

## Food

- **Plum jam:** still true. <!-- id: plum-jam -->
  - May 2, 2011: made nine jars.
- **Toast:** guess. <!-- id: toast -->

## Bandmates

- **Dana Wells:** drums. <!-- id: dana-wells -->
- **Lexington:** a street. <!-- id: lexington -->

## Health notes

- **Bad knee:** better now. <!-- id: bad-knee -->

## Family

- **Wendeline:** my aunt. <!-- id: wendeline -->

## People across the years

- **Osric:** 2009 to 2024. Friend. <!-- id: osric -->
`;
const STORIES = [{ id: 'jam', title: 'Jam', deep: '#102030', pop: '#ffcc00', cover: 'jam jars', cards: [{ look: 'copper pot' }, { look: 'osric kitchen' }, { words: 'more' }] }];

let dir: string, calls: string[], left: number | null, paintsNow: boolean;
const photo = { src: '/api/me/pictures/found-jam.jpg', by: 'Someone', link: 'https://commons.wikimedia.org/x' };
function make(over: { can?: () => Promise<{ photos: true; chatgpt: boolean; key: null }> } = {}) {
  return createPersonalAiService({
    dir: () => dir,
    refreshWaitMs: 5,
    hidePasswords: () => { calls.push('hide'); }, hidesPasswords: () => true,
    topOfMind: {
      isOn: () => false, sync: () => { calls.push('sync'); return { entries: 1, leftOut: [], changed: 1 }; }, refresh: () => { calls.push('refresh'); },
      off: () => 2, opened: id => { calls.push(`opened ${id}`); }, said: () => { throw new Error('- **Plum jam** secret'); },
    },
    photoSearch: () => ({ find: async (words: unknown) => { calls.push(`find ${words}`); return photo; } }) as never,
    planPictures: () => ({ left: async () => left, draw: async (scene: { look: string; deep: string; pop: string }) => { calls.push(`draw ${scene.look} ${scene.deep} ${scene.pop}`); return paintsNow ? { src: `/api/me/pictures/painted-${scene.look}.webp` } : null; } }) as never,
    painter: (_store: PictureStore) => ({
      state: () => null, cancel: async () => {}, ended: async () => {}, can: over.can ?? (async () => ({ photos: true, chatgpt: true, key: null })),
      start: async (scenes: Array<{ look: string }>, source: string) => { calls.push(`paint ${source}: ${scenes.map(s => s.look).join(', ')}`); return { done: 0, total: 1 }; },
    }) as never,
  });
}
const choose = (pictures: string) => writeFileSync(join(dir, 'choices.md'), writeChoices('', PERSONAL_AI_MENU, { pictures }));
const fill = () => {
  writeFileSync(join(dir, 'me.md'), ME);
  writeFileSync(join(dir, 'stories.json'), JSON.stringify(STORIES));
  writeFileSync(join(dir, 'looks.json'), JSON.stringify({ words: { osric: 'drum kit' }, found: {}, painted: {} }));
};
beforeEach(() => { dir = join(mkdtempSync(join(tmpdir(), 'pai-service-')), 'mine'); calls = []; left = null; paintsNow = true; });
afterEach(() => rmSync(join(dir, '..'), { recursive: true, force: true }));

describe('starting', () => {
  it('has no state until the folder is made, and hides passwords once', async () => {
    const service = make();
    expect(await service.state()).toEqual({ exists: false });
    expect(service.start()).toMatchObject({ ok: true, dir, hidesPasswords: true });
    expect(service.start()).toEqual({ ok: true, dir, made: [], hidesPasswords: true });
    expect(calls).toEqual(['hide']);
    expect(await service.state()).toMatchObject({ exists: true, can: { chatgpt: true }, painting: null, missing: 0 });
  });

  it('does not make the page wait for a slow answer about ChatGPT, and tells it later', async () => {
    let answer!: (can: { photos: true; chatgpt: boolean; key: null }) => void;
    const service = make({ can: () => new Promise(resolve => { answer = resolve; }) });
    service.start();
    let told = 0;
    const stop = service.watch(() => { told++; })!;
    const state = await service.state();
    expect(state).toMatchObject({ exists: true, can: { chatgpt: false } });
    // On a Mac the watch has by now also reported the files start() made just before it began.
    const before = told;
    answer({ photos: true, chatgpt: true, key: null });
    await Bun.sleep(5);
    expect(told).toBe(before + 1);
    stop();
    await service.close();
  });
});

describe('what may leave', () => {
  it('keeps the names of people and family in', () => expect(peopleNames(ME)).toEqual(['Wendeline', 'Osric']));

  it('asks for a photo only for words the page shows, never a person or a private part', async () => {
    const service = make();
    service.start(); fill(); choose('photos');
    for (const look of ['jam jars', 'copper pot', 'Plum jam', 'drum kit']) expect(await service.look(look)).toEqual(photo);
    for (const look of ['Bad knee', 'Dana Wells', 'Lexington', 'Osric', 'Wendeline', 'osric kitchen', 'made nine jars', 'anything else', '', null]) expect(await service.look(look)).toBeNull();
    expect(calls.filter(call => call.startsWith('find'))).toEqual(['find jam jars', 'find copper pot', 'find Plum jam', 'find drum kit']);
  });

  it('takes the plan’s painting first, and a matching photo without one', async () => {
    const service = make();
    left = 12;
    service.start(); fill(); choose('cmem');
    expect((await service.state() as { can: { cmem: number } }).can.cmem).toBe(12);
    expect(await service.look('jam jars')).toEqual({ src: '/api/me/pictures/painted-jam jars.webp' });
    expect(await service.look('drum kit')).toEqual({ src: '/api/me/pictures/painted-drum kit.webp' });
    expect(calls).toEqual(['hide', 'draw jam jars #102030 #ffcc00', 'draw drum kit #3b2a20 #f2b45a']);
    // A name from me.md is looked up, never painted. The rest of the rules are the photos'.
    expect(await service.look('Plum jam')).toEqual(photo);
    for (const look of ['Bad knee', 'Osric', 'osric kitchen', 'made nine jars']) expect(await service.look(look)).toBeNull();
    paintsNow = false;
    expect(await service.look('copper pot')).toEqual(photo);
    expect(calls.slice(3)).toEqual(['find Plum jam', 'draw copper pot #102030 #ffcc00', 'find copper pot']);
    expect(await service.paint()).toBeNull();
  });

  it('asks nobody when the owner chose something else, or nothing yet', async () => {
    const service = make();
    service.start(); fill();
    expect(await service.look('jam jars')).toBeNull();
    choose('shapes');
    expect(await service.look('jam jars')).toBeNull();
    expect(await service.paint()).toBeNull();
    expect(calls).toEqual(['hide']);
  });

  it('paints stories and named pictures, not an entry with a photo of its own', async () => {
    const service = make();
    service.start(); fill(); choose('chatgpt');
    expect(await service.state()).toMatchObject({ missing: 3 });
    await service.paint();
    expect(calls.at(-1)).toBe('paint chatgpt: jam jars, copper pot, osric kitchen, drum kit');
    service.patchPage({ photos: { osric: '/api/me/pictures/me-osric.jpg' } });
    expect(await service.state()).toMatchObject({ missing: 2 });
  });

  it('takes strange stories as they come', () => {
    make().start(); fill();
    writeFileSync(join(dir, 'stories.json'), JSON.stringify([null, 4, { cover: 7, cards: 'no' }, { cards: [null, { look: {} }] }]));
    const state = readState(dir);
    if (!state.exists) throw new Error('no folder');
    expect(scenesOf(state).painted.map(scene => scene.look)).toEqual(['drum kit']);
  });
});

describe('top of mind', () => {
  it('follows a saved file, once for a few picks in a row', async () => {
    const service = make();
    service.start();
    for (const text of ['a', 'b', 'c']) expect(service.writeFile('me', { text, rev: service.readFile('me')!.rev }).ok).toBe(true);
    await Bun.sleep(30);
    expect(calls.filter(call => call === 'refresh')).toHaveLength(1);
    expect(readFileSync(join(dir, 'me.md'), 'utf8')).toBe('c');
  });

  it('does not lose a change made just before closing', async () => {
    const service = make();
    service.start();
    service.writeFile('me', { text: 'a', rev: service.readFile('me')!.rev });
    await service.close();
    expect(calls.filter(call => call === 'refresh')).toHaveLength(1);
  });

  it('never fails the page', () => {
    const service = make();
    service.start();
    service.used('plum-jam', 'opened');
    expect(() => service.used('plum-jam', 'said')).not.toThrow();
    service.used('plum-jam', 'important');
    expect(calls).toEqual(['hide', 'opened plum-jam']);
  });
});
