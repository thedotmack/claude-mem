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
  it('takes out phone numbers from any country', () => {
    const told = (text: string) => shared('cleaned', undefined, { ...STORY, cards: [{ look: 'drum kit', when: '2005', text }] }).out.cards[0].text;
    for (const number of ['+44 20 7946 0958', '+44 (0)20 7946 0958', '+33 6 12 34 56 78', '+49 30 901820', '+91 98765 43210', '+1 (212) 555-0123', '212-555-0123']) expect(told(`Call ${number} after lunch.`)).toBe('Call a phone number after lunch.');
    expect(told('You called +44 20 7946 0958. 2 friends came.')).toBe('You called a phone number. 2 friends came.');
    for (const text of ['You were +5 at the turn.', 'It was +12.5 degrees.', 'You won 3+4 points.']) expect(told(text)).toBe(text);
  });
  it('turns 24-hour and 12-hour times into the right part of day', () => {
    const told = (text: string) => shared('cleaned', undefined, { ...STORY, cards: [{ look: 'drum kit', when: '2005', text }] }).out.cards[0].text;
    expect(told('We met at 00:30.')).toBe('We met in the middle of the night.');
    expect(told('We met at 08:30.')).toBe('We met in the morning.');
    expect(told('We met at 12:30.')).toBe('We met in the afternoon.');
    expect(told('We met at 13:00.')).toBe('We met in the afternoon.');
    expect(told('Dinner was at 19:00.')).toBe('Dinner was in the evening.');
    expect(told('It ended around 22:15.')).toBe('It ended in late evening.');
    expect(told('We met at 23:59.')).toBe('We met in late evening.');
    expect(told('We met at 24:00.')).toBe('We met in the middle of the night.');
    expect(told('We met at 12:00 a.m.')).toBe('We met in the middle of the night.');
    expect(told('We met at 9:00 a.m.')).toBe('We met in the morning.');
    expect(told('We met at 12:30 p.m.')).toBe('We met in the afternoon.');
    expect(told('We met at 2:30 p.m.')).toBe('We met in the afternoon.');
    expect(told('We met at 2:30 p.m. on Tuesday.')).toBe('We met in the afternoon on Tuesday.');
    expect(told('We met at 8:00 p.m.')).toBe('We met in the evening.');
    expect(told('We met at 10:30 p.m.')).toBe('We met in late evening.');
  });
  it('turns time ranges into the right part of day and keeps sentence stops', () => {
    const told = (text: string) => shared('cleaned', undefined, { ...STORY, cards: [{ look: 'drum kit', when: '2005', text }] }).out.cards[0].text;
    expect(told('It happened between 01:00 and 03:00.')).toBe('It happened in the middle of the night.');
    expect(told('It happened between 9:00 and 11:00 a.m.')).toBe('It happened in one morning.');
    expect(told('It happened between 14:00 and 16:30.')).toBe('It happened in one afternoon.');
    expect(told('It happened between 18:00 and 20:00.')).toBe('It happened in one evening.');
    expect(told('It happened between 2:00 and 4:00 p.m.')).toBe('It happened in one afternoon.');
    expect(told('It happened between 2:00 and 4:00 p.m. on Tuesday.')).toBe('It happened in one afternoon on Tuesday.');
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
    const cleanedColon = told('Two songs. My password is: cobalt. Next.');
    expect(cleanedColon).not.toContain('cobalt');
    expect(cleanedColon).toContain('Two songs. Next.');
    expect(told('Two songs. Her password was: maple.')).not.toContain('maple');
    expect(told('Two songs. Passcode is: openup.')).not.toContain('openup');
    expect(told('Two songs. My password is: "swordfish".')).not.toContain('swordfish');
    expect(told("Two songs. My password is: 'cobalt'.")).not.toContain('cobalt');
    expect(told('Two songs. My password is=cobalt.')).not.toContain('cobalt');
    expect(told('Two songs. My password is = cobalt.')).not.toContain('cobalt');
    expect(shared('as-is', undefined, { ...STORY, cards: [{ look: 'drum kit', when: '2005', text: 'Two songs.' }], thanks: { before: 'Password is: cobalt ', name: 'Theo', after: '' } }).out).not.toHaveProperty('thanks');
    expect(told('My password is : ')).toContain('password is:');
    expect(told('My password is = ')).toContain('password is =');
    expect(told('The password was changed twice.')).toContain('changed twice');
    expect(told('The password is wrong again.')).toContain('wrong again');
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
