// SPDX-License-Identifier: Apache-2.0
// The page, the skill and the command all edit me.md and choices.md through
// core.mjs. An edit may only touch its own lines, and a bulk reply may never
// open a private part the owner didn't name.
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  PEOPLE, addEntry, addLine, asked, bulk, parts, plain, readChoices, readMe, receipt, setImportant, setNow, slug, writeChoices, type Menu,
} from '../../plugin/ui/personal-ai/core.mjs';

const menu = JSON.parse(readFileSync(new URL('../../plugin/ui/personal-ai/menu.json', import.meta.url), 'utf8')) as Menu;
const everyPart = parts(menu);
const privateParts = everyPart.filter(part => part.group === 'private').map(part => part.name);
const day = new Date(2027, 0, 4);

// An example life. Nobody here is real.
const ME = `# Me

A line I wrote myself.

## Food

- **Grilled cheese with pickles:** yes, still. <!-- id: grilled-cheese-with-pickles -->
  - March 9, 2004: "it is the only sandwich."
- **Black coffee:** changed. It used to be half milk.
  - June 2008: "coffee milkshake, basically."

## ${PEOPLE}

- **Theo:** 2005 to 2012. Drums, and a van that never started. <!-- id: theo -->
  - July 2006: the one show.
`;
const entry = (text: string, id: string) => readMe(text).sections.flatMap(section => section.entries).find(found => found.id === id);

describe('me.md', () => {
  it('reads entries, with an id from the name where none is written', () => {
    expect(readMe(ME).sections.map(section => [section.title, section.entries.map(found => found.id)])).toEqual([
      ['Food', ['grilled-cheese-with-pickles', 'black-coffee']], [PEOPLE, ['theo']],
    ]);
    expect(entry(ME, 'theo')).toMatchObject({ name: 'Theo', now: '2005 to 2012. Drums, and a van that never started.', important: false });
  });

  it('adds one line and changes one line, and leaves the rest', () => {
    const next = addLine(setNow(ME, 'theo', { now: 'Drums.' }), 'theo', 'I said so.', day);
    const before = ME.split('\n'), after = next.split('\n');
    expect(after).toHaveLength(before.length + 1);
    expect(after.filter(line => !before.includes(line))).toEqual(['- **Theo:** Drums. <!-- id: theo -->', '  - January 4, 2027: I said so.']);
  });

  it('takes the last word on what is important', () => {
    const on = setImportant(ME, 'theo', true, day);
    expect(entry(on, 'theo')?.important).toBe(true);
    expect(entry(setImportant(on, 'theo', false, day), 'theo')?.important).toBe(false);
  });

  it('gives a second entry of the same name its own id, and takes no markup from a name', () => {
    const added = addEntry(ME, PEOPLE, { name: 'Theo', now: 'Another one. <b>' });
    expect(added.id).toBe('theo-2');
    expect(added.text).not.toContain('<b>');
    expect(entry(added.text, 'theo-2')?.section).toBe(PEOPLE);
  });

  it('ends an entry at a heading of any size, and files nothing under one', () => {
    for (const mark of ['#', '###', '######']) {
      const text = `## Food\n\n- **Toast:** yes.\n  - May 2001: once.\n\n${mark} Guesses\n\nMy own words.\n\n- **Figs:** maybe.\n`;
      expect(entry(text, 'toast')?.lines).toEqual(['  - May 2001: once.']);
      expect(addLine(text, 'toast', 'Still.', day)).toBe(text.replace('once.\n', 'once.\n  - January 4, 2027: Still.\n'));
      expect(addEntry(text, 'Food', { name: 'Rice' }).text).toContain('once.\n- **Rice:**  <!-- id: rice -->\n\n' + mark);
    }
  });

  it('adds a first entry under the words already in its section, so they stay nobody\'s lines', () => {
    const text = `# Me\n\n## Food\n\nI am picky. Ask before you order.\n\n## ${PEOPLE}\n\nIn no order.\n`;
    const food = addEntry(text, 'Food', { name: 'Plum jam', now: 'yes.' });
    expect(food.text).toBe(text.replace('order.\n\n## ', 'order.\n\n- **Plum jam:** yes. <!-- id: plum-jam -->\n\n## '));
    expect(entry(food.text, 'plum-jam')?.lines).toEqual([]);
    const people = addEntry(text, PEOPLE, { name: 'Theo' });
    expect(people.text).toBe(`${text}\n- **Theo:**  <!-- id: theo -->\n`);
    expect(entry(setImportant(people.text, 'theo', true, day), 'theo')?.lines).toEqual(['  - January 4, 2027: I marked this important.']);
  });

  it('gives names in any script an id of their own, the same one each time', () => {
    const names = ['音楽', '映画', 'Дима', 'Мила', '🎸', '🎹', '音楽 2', '映画 2'];
    expect(new Set(names.map(slug)).size).toBe(names.length);
    for (const name of names) expect(slug(name)).toMatch(/^[a-z0-9]+-[a-z0-9-]+$/);
    expect(names.map(slug)).toEqual(names.map(slug));
    expect([slug('1984'), slug('Theo’s van'), slug('')]).toEqual(['1984', 'theos-van', 'entry']);
    const text = '## Food\n\n- **音楽:** a.\n- **映画:** b.\n';
    expect(entry(setNow(text, slug('映画'), { now: 'c.' }), slug('映画'))).toMatchObject({ name: '映画', now: 'c.' });
    expect(entry(text, slug('音楽'))?.now).toBe('a.');
  });

  it('numbers names that are there twice, after the ids already written', () => {
    const text = '## A\n\n- **Theo:** one.\n- **Theo:** two.\n\n## B\n\n- **Theo:** three. <!-- id: theo -->\n- **Theo:** four. <!-- id: theo -->\n';
    const ids = (from: string) => readMe(from).sections.flatMap(section => section.entries.map(found => `${found.id} ${found.now}`));
    expect(ids(text)).toEqual(['theo-2 one.', 'theo-3 two.', 'theo three.', 'theo-4 four.']);
    const next = setNow(text, 'theo-3', { now: 'changed.' });
    expect(ids(next)).toEqual(['theo-2 one.', 'theo-3 changed.', 'theo three.', 'theo-4 four.']);
    expect(addEntry(next, 'A', { name: 'Theo' }).id).toBe('theo-5');
  });

  it('keeps Windows line ends, and changes nothing else', () => {
    const windows = (text: string) => text.replaceAll('\n', '\r\n');
    const edits: Array<(text: string) => string> = [
      text => addLine(text, 'theo', 'Hi.', day), text => setNow(text, 'black-coffee', { now: 'no.' }), text => setImportant(text, 'theo', true, day),
      text => addEntry(text, 'Food', { name: 'Rice' }).text, text => addEntry(text, 'New', { name: 'Rice' }).text,
    ];
    for (const edit of edits) {
      expect(edit(windows(ME))).toBe(windows(edit(ME)));
      expect(edit(windows(ME.trimEnd()))).toBe(windows(edit(ME.trimEnd())));
    }
  });

  it('hides nothing for a top of mind block that never ends', () => {
    const start = '<!-- top of mind: start -->', end = '<!-- top of mind: end -->', block = '## Top of mind\n\n- **Theo:** hi.\n';
    expect(readMe(`${start}\n${block}${end}\n\n${ME}`)).toMatchObject({ top: ['Theo'], sections: [{ title: 'Food' }, { title: PEOPLE }] });
    expect(readMe(`${start}\n\n${ME}`)).toMatchObject({ top: [], sections: [{ title: 'Food' }, { title: PEOPLE }] });
    expect(readMe(`${ME}\n${start}\n${start}\n${block}${end}\n## Last\n`).sections.map(section => section.title)).toEqual(['Food', PEOPLE, 'Last']);
  });

  it.each([
    ['I <3 pie', 'I <3 pie'], ['2 < 3 and 5 > 4', '2 < 3 and 5 > 4'], ['<b>bold</b> <img src=x onerror=y> <!DOCTYPE html>', 'bold'],
    ['a <!-- id: x --> b', 'a id: x b'], ['<<b>!-- x --<b>>', 'x'], ['<sam@example.com>', '<sam@example.com>'], ['two\n  lines\r\nhere', 'two lines here'],
    ['5 * 3', '5 * 3'], ['<script>x</script>', 'x'],
  ])('writes %j safely', (words, safe) => {
    expect(plain(words)).toBe(safe);
  });

  it('keeps an entry on one line that reads back', () => {
    const odd = addEntry(ME, 'Food', { name: '**Pie**\n- **x:** <!-- id: theo -->', now: 'I <3 it\n\n## Money <!-- top of mind: start -->' });
    expect(readMe(odd.text).sections.map(section => section.title)).toEqual(['Food', PEOPLE]);
    expect(entry(odd.text, odd.id)).toMatchObject({ name: 'Pie - x: id: theo', now: 'I <3 it ## Money top of mind: start' });
    expect(entry(addEntry(ME, 'Food', { name: '<b>' }).text, 'entry')?.name).toBe('entry');
  });
});

describe('choices.md', () => {
  const picture = menu.pictures[0];
  it('writes dated answers and keeps every line it does not know', () => {
    const first = writeChoices('', menu, { parts: { Friends: 'yes', Money: 'never' }, places: { Email: 'yes' }, pictures: picture.id }, day);
    expect(first).toEndWith(`- Friends: yes (2027-01-04)
- Money: never (2027-01-04)

## Where to look

- Email: yes (2027-01-04)

## Pictures

- ${picture.name} (2027-01-04)
`);
    const mine = first.replace('## Where', 'My own note.\n\n## Where').replace('## Pictures', '## Mine\n\n- keep: yes\n\n## Pictures');
    const next = writeChoices(mine, menu, { parts: { Friends: 'never', Pets: 'yes' }, pictures: 'shapes' }, day);
    expect(readChoices(next, menu)).toEqual({ parts: { Friends: 'never', Money: 'never', Pets: 'yes' }, places: { Email: 'yes' }, pictures: 'shapes' });
    expect(next).toContain('My own note.');
    expect(next).toContain('- keep: yes');
    expect(next.match(/Friends/g)).toHaveLength(1);
    expect(asked(next, menu)).toBe(false);
    expect(writeChoices(next, menu, { parts: { Pets: 'yes' } })).toBe(next);
  });

  it('keeps Windows line ends, with each part of the file there once', () => {
    const windows = (text: string) => text.replaceAll('\n', '\r\n');
    const text = writeChoices('', menu, { parts: { Friends: 'yes' }, places: { Email: 'yes' }, pictures: picture.id }, day);
    const more = { parts: { Friends: 'never', Money: 'never' }, places: { 'Old chats': 'yes', Email: 'not now' }, pictures: 'shapes' } as const;
    const next = writeChoices(windows(text), menu, more, day);
    expect(next).toBe(windows(writeChoices(text, menu, more, day)));
    expect(next.match(/^## /gm)).toHaveLength(2);
  });

  it('changes the answer that counts when a part is there twice', () => {
    const text = '- Money: never (2027-01-01)\n- Money: yes (2027-01-02)\n\n## Where to look\n\n## Where to look\n\n- Email: yes\n';
    const next = writeChoices(text, menu, { parts: { Money: 'never' }, places: { Email: 'not now' } }, day);
    expect(readChoices(next, menu)).toMatchObject({ parts: { Money: 'never' }, places: { Email: 'not now' } });
  });
});

describe('a bulk reply', () => {
  const count = (reply: string, answer: string) => Object.values(bulk(menu, reply).answers).filter(given => given === answer).length;

  it.each([
    ['everyday', 14, 0], ['sure', 21, 0], ['everything', 21, 0], ['everyday, no family, never money', 13, 1],
    ['just food and music', 2, 0], ['love and loss are fine', 2, 0],
    ['everyday and patterns but not promises, lock the private stuff', 20, 14],
    ['private: love, loss yes; never the rest', 2, 12], ['everyday, kids are off limits', 14, 1],
    ['skip', 0, 0], ['no', 0, 0], ['nothing yet', 0, 0],
  ])('%s', (reply, yes, never) => {
    expect([count(reply, 'yes'), count(reply, 'never')]).toEqual([yes, never]);
  });

  it.each(['everything', 'yes to all of it', 'everything private too', 'open the private stuff', 'everyday and private'])(
    'opens no private part for "%s"', reply => {
      const { answers, showPrivate } = bulk(menu, reply);
      expect(privateParts.filter(name => answers[name] === 'yes')).toEqual([]);
      expect(showPrivate).toBe(true);
    });

  // Said in passing, or taken back at the end. Each names a private part, and none of them is a yes.
  it.each(["I'm private about money", 'private about health and love', 'everyday and private about money', 'everyday; private money', 'keep private my health', 'health, thanks but no',
    'health excluded', 'keep health to yourself', 'health plus money are closed', 'check with me about health', 'health only with me', 'health but only the good parts', 'is health included',
    'everyday, private: health, love', 'can you see money', 'health only if I ask'])('opens no private part for "%s"', reply => {
    const { answers } = bulk(menu, reply);
    expect(privateParts.filter(name => answers[name] === 'yes')).toEqual([]);
  });

  // What each reply means, whole: "ask" is a private part left without an answer, "huh" is that something was not
  // understood, and "only" is that every other part is not now. `shows` is that the private list is shown next.
  const short: Record<string, string> = { Food: 'Food and drink', Music: 'Music, books, shows, games, art', Work: 'Work and projects', Photos: 'Photos, songs and files' };
  const place: Record<string, string> = { Web: 'Old web pages and GitHub', Notes: 'Notes, documents and calendars', Drives: 'Photos and old drives' };
  const inGroup = (id: string) => everyPart.filter(part => part.group === id).map(part => part.name);
  const meaning = (words: string, shows?: string) => {
    const said = Object.fromEntries(words.split(' | ').map(piece => piece.split(': ')).map(([key, names = '']) => [key, names.split(', ').filter(Boolean)]));
    const answers: Record<string, string> = {}, groups: string[] = menu.groups.map(group => group.id);
    if (said.only) for (const part of everyPart) answers[part.name] = 'not now';
    const given = [['no', 'not now'], ['never', 'never'], ['yes', 'yes'], ['only', 'yes']].flatMap(([key, answer]) => (said[key] ?? []).map(name => [name, answer]));
    for (const [name, answer] of given) if (groups.includes(name)) for (const part of inGroup(name)) answers[part] = answer;
    for (const [name, answer] of given) if (!groups.includes(name)) answers[short[name] ?? name] = answer;
    for (const name of said.ask ?? []) delete answers[name];
    const places = Object.fromEntries([...(said.places ?? []).map(name => [name, 'yes']), ...(said.noplaces ?? []).map(name => [name, 'not now'])].map(([name, answer]) => [place[name] ?? name, answer]));
    return { answers, places, pictures: said.pictures?.[0] ?? null, showPrivate: shows === 'shows', asks: 'ask' in said || 'huh' in said };
  };
  const read = (reply: string) => { const { unknown, ...rest } = bulk(menu, reply); return { ...rest, asks: unknown.length > 0 }; };

  const TABLE: Array<[reply: string, means: string, shows?: 'shows']> = [
    // the menu's own table and receipt
    ['everyday', 'yes: everyday'], ['all of it', 'yes: everyday, patterns', 'shows'], ['everything', 'yes: everyday, patterns', 'shows'], ['sure', 'yes: everyday, patterns', 'shows'],
    ['everyday, no family', 'yes: everyday | no: Family'], ['never money', 'never: Money'], ['money is off limits', 'never: Money'], ['love and loss are fine', 'yes: Love, Loss'],
    ['lock the private stuff', 'never: private'], ['lock the private side', 'never: private'], ['just food and music', 'only: Food, Music'], ['skip', ''], ['later', ''], ['', ''], ['  \n ', ''],
    ['everyday, no family, never money', 'yes: everyday | no: Family | never: Money'], ['everyday stuff', 'yes: everyday'], ['everyday and patterns', 'yes: everyday, patterns'],
    ['everyday stuff, keep it closed', 'yes: everyday | no: private'], ['everyday and patterns, lock all of it', 'yes: everyday, patterns | never: private'], ['everyday\nno', 'yes: everyday | no: private'],
    ['keep it closed', 'no: everyday, patterns, private'], ['lock all of it', 'never: everyday, patterns, private'],
    // nothing
    ['Nothing yet', 'no: everyday, patterns, private'], ['nothing for now', 'no: everyday, patterns, private'], ['None of it.', 'no: everyday, patterns, private'], ['no thanks', 'no: everyday, patterns, private'],
    ['no, thank you!', 'no: everyday, patterns, private'], ['nope', 'no: everyday, patterns, private'], ['no', 'no: everyday, patterns, private'], ['not now', 'no: everyday, patterns, private'], ["I don't want anything", 'no: everyday, patterns, private'],
    ['don’t look at anything', 'no: everyday, patterns, private'], ['no everyday, no patterns, no private', 'no: everyday, patterns, private'], ['Nothing yet, lock all of it', 'no: everyday, patterns | never: private'],
    ['skip it for now', ''], ['maybe later', ''], ["isn't", 'huh'], ['not sure', 'huh'],
    // a no in every shape
    ["don't look at money", 'no: Money'], ['don’t look at money', 'no: Money'], ['dont look at money', 'no: Money'], ['DO NOT look at my MONEY', 'no: Money'], ["I don't want you to see my dating stuff", 'no: Love'],
    ["please don't read about my health", 'no: Health'], ['stay away from money', 'no: Money'], ['stay out of my health', 'no: Health'], ['keep out of politics', 'no: Politics'], ['avoid politics', 'no: Politics'],
    ['hide my health', 'no: Health'], ["don't open family", 'no: Family'], ["you can't see my health", 'no: Health'], ["money isn't ok", 'no: Money'], ["I won't share health", 'no: Health | huh'],
    ['keep money out of it', 'no: Money'], ['keep family private', 'no: Family'], ['my health is private', 'no: Health'], ['money is out', 'no: Money'], ['money, no', 'no: Money'], ['money: no, food: yes', 'no: Money | yes: Food'],
    ['health, never', 'never: Health'], ["money, it's private", 'no: Money'], ['money later', 'no: Money'], ['leave out politics', 'no: Politics'], ['I do mind you looking at money', 'no: Money'],
    // everything but
    ['everything but money', 'yes: everyday, patterns | no: Money', 'shows'], ['everyday but family', 'yes: everyday | no: Family'], ['everything except money, health', 'yes: everyday, patterns | no: Money, Health', 'shows'],
    ['everything, excluding family and friends', 'yes: everyday, patterns | no: Family, Friends', 'shows'], ['everyday besides work', 'yes: everyday | no: Work'], ['everyday other than photos', 'yes: everyday | no: Photos'],
    ['everything apart from politics', 'yes: everyday, patterns | no: Politics', 'shows'], ['everyday without pets', 'yes: everyday | no: Pets'], ['everyday not family', 'yes: everyday | no: Family'], ['everyday (no family)', 'yes: everyday | no: Family'],
    ['yes, but not family', 'yes: everyday, patterns | no: Family', 'shows'], ['everyday, but you can’t look at photos', 'yes: everyday | no: Photos'], ['everything but the private side', 'yes: everyday, patterns | no: private'],
    ['anything but health', 'yes: everyday, patterns | no: Health', 'shows'], ['nothing but food', 'yes: Food | no: everyday, patterns, private'], ["don't look at anything except food and music", 'yes: Food, Music | no: everyday, patterns, private'],
    // "excluded" after the names closes them, as "excluding" before them does
    ['everything, family excluded', 'yes: everyday, patterns | no: Family', 'shows'], ['yes, family and friends excluded', 'yes: everyday, patterns | no: Family, Friends', 'shows'],
    ['everyday, work excluded', 'yes: everyday | no: Work'], ['family and friends are excluded', 'no: Family, Friends'], ['family excluded and friends included', 'no: Family | yes: Friends'],
    ['everything excluded', 'no: everyday, patterns, private'], ['food, the rest is excluded', 'yes: Food | no: everyday, patterns, private'], ['all excluded except food', 'yes: Food | no: everyday, patterns, private'],
    ['health excluded', 'no: Health'], ['everything, email excluded', 'yes: everyday, patterns | noplaces: Email', 'shows'], ['is anything excluded?', 'huh'], ['nothing excluded', 'huh'],
    // but, the other way round
    ['no family, but friends are fine', 'no: Family | yes: Friends'], ['everyday, but health is fine', 'yes: everyday, Health'], ['no private stuff, but you can look at health', 'no: private | yes: Health'], ['never money, but health yes', 'never: Money | yes: Health'],
    ['everyday but money is off limits', 'yes: everyday | never: Money'], ['everything but money is fine', 'yes: everyday, patterns | ask: Money', 'shows'],
    // a no that is a yes
    ["I don't mind you looking at money", 'yes: Money'], ["I don't mind if you look at money", 'yes: Money'], ['no problem with family', 'yes: Family'], ['not a problem', 'yes: everyday, patterns', 'shows'], ['why not', 'yes: everyday, patterns', 'shows'],
    ['Why not?', 'huh'], ['sure, no problem', 'yes: everyday, patterns', 'shows'], ["I don't mind you reading about my health", 'yes: Health'], ["I don't mind, but not money", 'yes: everyday, patterns | no: Money', 'shows'],
    // never
    ["don't ever look at money", 'never: Money'], ["don't ask about my health", 'never: Health'], ['block politics', 'never: Politics'], ['lock money and health', 'never: Money, Health'], ['politics is off-limits, food is ok', 'never: Politics | yes: Food'],
    ['never ever money', 'never: Money'], ['everyday, kids are off limits', 'yes: everyday | never: Children'],
    // lists
    ['no family or friends', 'no: Family, Friends'], ['never money and health', 'never: Money, Health'], ['not money, health or love', 'no: Money, Health, Love'], ['not money, nor health', 'no: Money, Health'], ['no money & health', 'no: Money, Health'],
    ['neither money nor health', 'no: Money, Health'], ['no family/friends', 'no: Family, Friends'], ['health, love and money are off limits', 'never: Health, Love, Money'], ['everyday, health and money are off limits', 'yes: everyday | never: Health, Money'],
    ['health is fine and money is not', 'yes: Health | no: Money'], ['food and no money', 'yes: Food | no: Money'], ['no family; friends are ok\npets too', 'no: Family | yes: Friends, Pets'], ['- food\n- no family\n- health yes', 'yes: Food, Health | no: Family'],
    ['private: love, loss yes; never the rest', 'never: private | yes: Love, Loss'], ['everyday and patterns but not promises, lock the private stuff', 'yes: everyday, patterns | no: Promises | never: private'],
    ['everyday, lock the rest', 'yes: everyday | never: patterns, private'], ['food and music, nothing else', 'yes: Food, Music | no: everyday, patterns, private'], ["food and music, that's all", 'only: Food, Music'],
    // private parts, and doubt
    ['health', 'yes: Health'], ['open health and love please', 'yes: Health, Love'], ['you can look at my health', 'yes: Health'], ['health if you must', 'ask: Health'], ['health, but ask me first', 'ask: Health'], ['my old health records', 'ask: Health'],
    ['what about health?', 'ask: Health'], ['health?', 'ask: Health'], ['maybe money', 'ask: Money'], ['I love music', 'yes: Music | huh'], ['I have kids', 'ask: Children'], ["don't hide money", 'ask: Money'], ["health, I don't think so", 'ask: Health'],
    ['health no money', 'ask: Health | no: Money'], ['health, money never', 'ask: Health | never: Money'], ['nothing is off limits', 'huh'], ['nothing to hide', 'huh'], ['never mind', 'huh'], ['not everything', 'huh'],
    ['no private but love', 'no: private | ask: Love'], ['no family, patterns', 'no: Family | huh'], ['food, my zebra collection', 'yes: Food | huh'], ['no zebra family', 'no: Family | huh'], ['money is tight', 'ask: Money'],
    ['open the private side', '', 'shows'], ['everyday and private', 'yes: everyday', 'shows'], ['everything, private too', 'yes: everyday, patterns', 'shows'],
    // where and pictures are answers of their own
    ['email', 'places: Email'], ['old chats and email', 'places: Old chats, Email'], ['matching photos', 'pictures: photos'], ['simple drawings', 'pictures: shapes'], ['my own key', 'pictures: key'], ['my chatgpt', 'pictures: chatgpt'],
    ['email, old chats, notes, photos and files', 'places: Email, Old chats, Notes, Drives'], ['photos', 'yes: Photos'], ['everyday, no family, email, my chatgpt', 'yes: everyday | no: Family | places: Email | pictures: chatgpt'],
    ['no photos', 'no: Photos'], ['email, no photos', 'no: Photos | places: Email | noplaces: Drives'], ['only email', 'places: Email | noplaces: Old chats, Web, Notes, Drives'], ["don't look at my email", 'noplaces: Email'],
    ['where: email and photos; pictures: drawings', 'places: Email, Drives | pictures: shapes'], ['where: everything', 'places: Email, Old chats, Web, Notes, Drives'], ['pictures: photos', 'pictures: photos'], ['old web pages and GitHub', 'places: Web'],
    ['everyday. where: email, money', 'yes: everyday | places: Email | ask: Money'],
    // odd ones, tried afterwards
    ['health - no, money - yes', 'no: Health | yes: Money'], ['health, no, money, yes', 'ask: Health | no: Money'], ['health? yes', 'yes: Health'], ['health? no', 'no: Health'], ['is money ok? yes, unless it is old', 'ask: Money'],
    ['friends? sure. health? sure.', 'yes: Friends, Health'], ['everyday - family', 'yes: everyday | no: Family'], ['everyday w/o family', 'yes: everyday | no: Family'], ['everyday -family', 'yes: everyday | no: Family'],
    ['everything but health and food is fine', 'yes: everyday, patterns | ask: Health | no: Food', 'shows'], ['no health, money and food is fine', 'no: Health | ask: Money | yes: Food'], ['ok health and money are off limits', 'ask: Health | never: Money'],
    ['no work or family but food music and pets are ok', 'no: Work, Family | yes: Food, Music, Pets'], ['stay the hell away from my kids', 'no: Children'], ['❌ money', 'no: Money'], ['👍', 'yes: everyday, patterns', 'shows'],
    ['i dont want you looking at my kids or my health, everything else is fair game', 'yes: everyday, patterns | no: Children, Health', 'shows'], ['health yes, everything else no', 'yes: Health | no: everyday, patterns, private'], ['love, lock the rest', 'never: private | yes: Love'],
    ['keep private closed', 'no: private'], ['keep the private side private', 'no: private'], ['money, private', 'ask: Money', 'shows'], ['make money private', 'no: Money | huh'], ['money, keep it private', 'no: Money'],
    ['mind your own business', 'huh'], ["I'm at a loss", 'huh'], ['health is for me', 'ask: Health'], ['kids books', 'yes: Music | ask: Children'], ['faith no more', 'no: Faith'], ['health is ok, but only the recent stuff', 'ask: Health'],
    ['yes and no', 'huh'], ["there's nothing you can't see", 'huh'], ['hide nothing', 'huh'], ["I'm good", 'huh'], ["no, I'm good", 'no: everyday, patterns, private'], ['no, just food', 'only: Food'], ['maybe family', 'no: Family | huh'], ['some of my patterns', 'huh'],
    ['HEALTH', 'yes: Health'], ['“health”', 'yes: Health'], ['heаlth', 'huh'], ['1. food\r\n2. no family\r\n3. health yes', 'yes: Food, Health | no: Family'], ['everyday\nprivate: health\nwhere: email\npictures: my own key', 'yes: everyday | ask: Health | places: Email | pictures: key'],
    ['my health is not yours, food is', 'no: Health | yes: Food | huh'], ['matching photos or drawings', 'huh'], ['health in my email', 'ask: Health | places: Email'],
  ];
  for (const [reply, means, shows] of TABLE) {
    it(JSON.stringify(reply), () => { expect(read(reply)).toEqual(meaning(means, shows) as ReturnType<typeof read>); });
  }

  // Every way to say no, with something around it. The part it's about may be closed, or asked about, but never open.
  it('never opens a part somebody said no to', () => {
    const noes = ['no X', 'not X', 'never X', "don't look at X", 'dont read about X', "can't see X", 'avoid X', 'hide X', 'stay away from X', 'keep out of X', 'skip X', 'leave X out', 'leave X alone', 'keep X closed', 'keep X private',
      'X no', 'X: no', 'X - no', 'X, no', 'X (no)', 'X never', 'X is off limits', 'X is private', "X isn't ok", 'X? no', 'X. No.', 'X\nno', 'no way X', 'nothing about X', 'none of my X', "I don't want you reading X", 'X can wait', 'X later',
      'without X', 'everything but X', 'everyday but X', 'everything except X', 'yes, but not X', 'yes to everything but X', 'lock X', 'X closed', "don't ever read X", 'off limits: X', 'X = no', '❌ X', 'X 🚫', 'X, absolutely not', 'X, it’s off limits', 'X = private'];
    const around = ['N', 'everyday, N', 'N, everyday is fine', 'food is ok, N', 'N but food is ok', 'N and food is fine', 'sure. N', 'N. thanks!', 'yes, everyday\nN', 'patterns and N', 'N, ok?', 'N, okay', 'everything, N', 'N; music yes', 'ok N'];
    const wrong = noes.flatMap(no => around.flatMap(rest => ['health', 'money', 'my dating stuff', 'kids', 'mind', 'family'].flatMap(word => {
      const reply = rest.replace('N', no.replace('X', word)), part = everyPart.find(found => found.words.includes(word.replace(/^my | stuff$/g, '')))!;
      return bulk(menu, reply).answers[part.name] === 'yes' ? [reply] : [];
    })));
    expect(wrong).toEqual([]);
  });

  it('says what it did not understand, and gives one receipt', () => {
    expect(bulk(menu, 'food, my zebra collection').unknown).toEqual(['zebra collection']);
    expect(bulk(menu, 'Food, my health if you must').unknown).toEqual(['my health if you must']);
    expect(receipt(menu, bulk(menu, 'everyday, never money').answers)).toContain('Locked: money.');
  });
});
