import { describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readMe } from '../../plugin/ui/personal-ai/core.mjs';
import { cleanLook } from '../../src/services/personal-ai/pictures.js';

const dir = process.env.PERSONAL_AI_EXAMPLE || join(import.meta.dir, '../../plugin/ui/personal-ai/example');
const json = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
const me = readFileSync(join(dir, 'me.md'), 'utf8'), stories = json('stories.json'), looks = json('looks.json');
const file = (src: string) => src.split('?')[0].split('/').pop()!;

describe('the example everyone sees first', () => {
  it('has whole stories about people who are in its me.md', () => {
    const ids = new Set(readMe(me).sections.flatMap(section => section.entries.map(entry => entry.id)));
    expect(new Set(stories.map((story: any) => story.id)).size).toBe(stories.length);
    for (const story of stories) {
      for (const key of ['id', 'title', 'when', 'deep', 'pop', 'cover']) expect(story[key]).toBeString();
      for (const id of story.people ?? []) expect(ids).toContain(id);
      expect(story.cards.length).toBeGreaterThan(0);
      for (const card of story.cards) expect([!!card.look, !!card.photos, !!card.words].filter(Boolean)).toHaveLength(1);
      if (story.thanks?.link) expect(story.thanks.link).toStartWith('https://');
    }
    for (const id of Object.keys(looks.words)) expect(ids).toContain(id);
  });

  it('ships every picture it names, small, and no other', () => {
    const named = new Set([...Object.values<any>(looks.painted).map(one => file(one.src)), ...stories.flatMap((story: any) => story.cards.flatMap((card: any) => (card.photos ?? []).map((photo: any) => file(photo.src))))]);
    const pictures = join(dir, 'pictures'), shipped = existsSync(pictures) ? readdirSync(pictures) : [];
    expect(shipped.sort()).toEqual([...named].sort());
    for (const name of shipped) {
      expect(name).toMatch(/^[a-z0-9-]+\.(webp|jpg)$/);
      expect(statSync(join(pictures, name)).size).toBeLessThan(200_000);
    }
  });

  it('says who it is about, and links to nobody’s mail', () => {
    expect(me.split('\n').find(line => /^[A-Za-z]/.test(line))).toMatch(/\.$/);
    expect(me + JSON.stringify(stories)).not.toMatch(/mail\.google|@[a-z0-9-]+\.[a-z]/i);
    for (const look of [...Object.values<string>(looks.words), ...stories.flatMap((story: any) => story.cards.map((card: any) => card.look).filter(Boolean))]) expect(cleanLook(look, [])).toBe(look);
  });
});
