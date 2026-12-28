import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { cleanLook, lookSlug, PICTURE_SOURCES, readCapped, savedLook } from '../../src/services/personal-ai/pictures.js';

const NAMES = ['Theo', 'Grandma June', 'My neighbor Zoë'];

describe('picture sources', () => {
  it('are the ones the page offers', () => {
    const menu = JSON.parse(readFileSync(new URL('../../plugin/ui/personal-ai/menu.json', import.meta.url), 'utf8'));
    expect(menu.pictures.map((picture: { id: string }) => picture.id).sort()).toEqual([...PICTURE_SOURCES].sort());
  });
});

describe('cleanLook', () => {
  it('keeps plain words', () => {
    for (const look of ['grilled cheese', 'drum kit', 'Black coffee', 'well-worn shoes', '35mm camera', 'red']) expect(cleanLook(look, NAMES)).toBe(look);
    expect(cleanLook('  quiet   morning ', NAMES)).toBe('quiet morning');
  });
  it('refuses anything longer, odd or that a search would read as more than words', () => {
    for (const look of ['', 'a', 'x'.repeat(41), 'one two three four five six', 'one-two-three four five six', 'cheese!', 'a "quote"', 'june@example.com', 'https://x.y', 'cat -dog', '-dog', 'insource:x', 'new\nline', 'café', '../pictures', null, 7, {}]) {
      expect(cleanLook(look, NAMES)).toBeNull();
    }
  });
  it('refuses every word of a person’s name, in any case or joined by a hyphen', () => {
    for (const look of ['theo drum kit', 'THEO', 'recipe-june', 'grandma recipe', 'junes recipe', 'zoe garden', 'neighbor fence']) expect(cleanLook(look, NAMES)).toBeNull();
    expect(cleanLook('salt and pepper', ['Theo and June'])).toBe('salt and pepper');
    expect(cleanLook('garden gate', ['June’s cousin'])).toBe('garden gate');
    expect(cleanLook('june garden', ['June’s cousin'])).toBeNull();
  });
});

it('a look that is also a property of every object is not taken as saved', () => {
  expect(savedLook({}, 'constructor')).toBeUndefined();
  expect(savedLook({ banjo: 1 }, 'banjo')).toBe(1);
  expect(lookSlug('Well-worn Shoes')).toBe('well-worn-shoes');
});

it('readCapped stops a body that is too long, said up front or not', async () => {
  expect((await readCapped(new Response(new Uint8Array(10)), 10))?.length).toBe(10);
  expect(await readCapped(new Response(new Uint8Array(11)), 10)).toBeNull();
  expect(await readCapped(new Response('x', { headers: { 'content-length': '999' } }), 10)).toBeNull();
});
