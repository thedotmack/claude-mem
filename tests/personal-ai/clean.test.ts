import { describe, expect, it } from 'bun:test';
// @ts-expect-error a page script, with no types of its own
import { draft, finished, heads } from '../../plugin/ui/personal-ai/clean.mjs';

const PEOPLE = [{ name: 'Theo', who: 'a friend from the band', person: true }, { name: 'June', who: 'my sister', person: true }];
const STORY = {
  id: 'one-show', title: 'The band that played once', when: '2005 to 2006', deep: '#3b0f35', pop: '#ff8a5c', cover: 'stage lights',
  cards: [
    { look: 'drum kit', when: 'Spring 2005', text: 'You and your friend Theo have two songs.' },
    { look: 'stage lights', when: 'July 14, 2006', text: 'Your sister June films it. Theo drops a stick.', quote: 'best night of my life', by: 'you' },
    { words: 'same time next year?', when: 'Theo, the next morning', by: 'Theo' },
  ],
  thanks: { before: 'With ', name: 'Theo', after: ', who kept the tape.', link: 'https://github.com/theo' },
};
const shared = (kind: string, change?: (d: any) => void, story: object = STORY) => { const d = draft(story, PEOPLE, kind); change?.(d); return { d, out: finished(d) }; };

describe('a cleaned story', () => {
  it('names nobody, anywhere in what goes out', () => {
    const { d, out } = shared('cleaned');
    expect(JSON.stringify(out)).not.toMatch(/theo|june|14/i);
    expect(out.cards).toHaveLength(2);
    expect(out.cards[1].quote).toBe('best night of my life');
    expect(heads(d).people).toEqual([]);
  });
  it('still reads like a sentence when the name follows who they are', () => {
    const { out } = shared('cleaned');
    expect(out.cards[0].text).toBe('You and your friend have two songs.');
    expect(out.cards[1].text).toStartWith('Your sister films it.');
    const told = (text: string) => shared('cleaned', undefined, { ...STORY, cards: [{ look: 'drum kit', when: '2005', text }] }).out.cards[0].text;
    expect(told('You call your sister, June.')).toBe('You call your sister.');
    expect(told('Your sister, June, hums along.')).toBe('Your sister hums along.');
    expect(told('Your friend, June and Theo hum along.')).not.toMatch(/june|theo/i);
  });
  it('leaves the thanks out until the owner puts them back', () => {
    expect(shared('cleaned').out).not.toHaveProperty('thanks');
    const { d, out } = shared('cleaned', d => { d.thanks.on = true; });
    expect(out.thanks).toEqual(STORY.thanks);
    expect(heads(d).people).toEqual(['Theo']);
  });
  it('puts a name back exactly as it was', () => {
    const { out } = shared('cleaned', d => d.cards[0].text.forEach((p: any) => { if (p.kind) p.on = false; }));
    expect(out.cards[0].text).toBe('You and your friend Theo have two songs.');
  });
});

describe('a story as it is', () => {
  it('keeps every word and says who is named, thanks included', () => {
    const { d, out } = shared('as-is', undefined, { ...STORY, cards: [{ look: 'drum kit', when: 'Spring 2005', text: 'Two songs.' }] });
    expect(out.thanks).toEqual(STORY.thanks);
    expect(heads(d).people).toEqual(['Theo']);
  });
  it('takes a password out for good, and thanks that hold one', () => {
    const { out } = shared('as-is', undefined, { ...STORY, cards: [{ look: 'drum kit', when: 'Spring 2005', text: 'Two songs. The password is hunter2! Nobody comes.' }], thanks: { before: 'Password: hunter2 ', name: 'Theo', after: '' } });
    expect(JSON.stringify(out)).not.toContain('hunter2');
    expect(out).not.toHaveProperty('thanks');
  });
  it('takes out a password made of letters, and keeps a sentence that only mentions one', () => {
    const told = (text: string) => JSON.stringify(shared('as-is', undefined, { ...STORY, cards: [{ look: 'drum kit', when: '2005', text }] }).out.cards);
    expect(told('Two songs. The password is swordfish.')).not.toContain('swordfish');
    expect(told('Two songs. Password: swordfish')).not.toContain('swordfish');
    expect(told('The password was changed twice.')).toContain('changed twice');
    expect(told('Someone drops the pin.')).toContain('drops the pin');
  });
});

describe('a quote nobody is named for', () => {
  const story = { ...STORY, cards: [{ look: 'drum kit', when: '2005', text: 'Your boss writes to you.', quote: 'best hire I ever made' }] };
  it('stays out of a cleaned story until the owner says it is theirs', () => {
    const { d, out } = shared('cleaned', undefined, story);
    expect(out.cards[0]).not.toHaveProperty('quote');
    expect(d.cards[0]).toMatchObject({ theirs: true, sure: false }); // the page asks
    expect(shared('as-is', undefined, story).out.cards[0].quote).toBe('best hire I ever made');
  });
});
