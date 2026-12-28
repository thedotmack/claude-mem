// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  MAX_NARRATIVE_CHARS, MAX_NODES, MAX_PER_JOB, MAX_TEXT_CHARS, buildTopOfMindGraph, orderMe,
} from '../../src/services/personal-ai/top-of-mind-graph.js';
import { validateTopOfMindGraph } from '../../src/services/top-of-mind/import-graph.js';
import { TOP_OF_MIND_NOTE_MAX_CHILDREN } from '../../src/services/top-of-mind/ask.js';
import { TOP_OF_MIND_NARRATIVE_MAX_CHARS, TOP_OF_MIND_TEXT_MAX_CHARS } from '../../src/services/top-of-mind/top-of-mind.js';
import { readMe, setImportant, slug, writeChoices, type Menu } from '../../plugin/ui/personal-ai/core.mjs';

const menu = JSON.parse(readFileSync(new URL('../../plugin/ui/personal-ai/menu.json', import.meta.url), 'utf8')) as Menu;
const day = new Date(2027, 0, 4);

// An example life. Nobody here is real.
const ME = `# Me

An example life.

<!-- top of mind: start -->
## Top of mind

What I come back to most, lately.

- **My cousin:** constant.
- **Black coffee:** changed. It used to be half milk.
<!-- top of mind: end -->

## Food

- **Grilled cheese with pickles:** yes, still. <!-- id: grilled-cheese-with-pickles -->
  - March 9, 2004: "it is the only sandwich.", [the email](https://mail.example/#all/1a)

- **Black coffee:** changed. It used to be half milk. <!-- id: black-coffee -->
  - June 2008: [coffee milkshake](https://mail.example/#all/2b), basically.
  - See https://mail.example/#all/3c too.

### Guesses

- **Blue cheese:** a guess. <!-- id: blue-cheese -->
- **Oat milk:** maybe.

## People across the years

My own words about them.

- **My cousin:** constant. <!-- id: my-cousin -->
- **Theo:** 2005 to 2012. <!-- id: theo -->
`;
const many = (count: number, title = 'Food') => `## ${title}\n\n${Array.from({ length: count }, (_, i) => `- **Dish ${i + 1}:** good.`).join('\n')}\n`;
const nodesOf = (text: string, answers?: { choices: string; menu: Menu }) => {
  const { graph } = buildTopOfMindGraph(text, answers), check = validateTopOfMindGraph(graph);
  expect(check).toMatchObject({ ok: true });
  return graph.nodes;
};
const under = (nodes: ReturnType<typeof nodesOf>, parent: string) => nodes.filter(node => node.parent === parent).map(node => node.key);
const order = (text: string) => readMe(text).sections.flatMap(section => section.entries.map(entry => entry.id));

describe('me.md as a how-to graph', () => {
  it('uses the limits top of mind has', () => {
    expect([MAX_PER_JOB, MAX_TEXT_CHARS, MAX_NARRATIVE_CHARS]).toEqual([TOP_OF_MIND_NOTE_MAX_CHILDREN, TOP_OF_MIND_TEXT_MAX_CHARS, TOP_OF_MIND_NARRATIVE_MAX_CHARS]);
    const full = { graph: 'x', version: 1, nodes: Array.from({ length: MAX_NODES + 1 }, (_, i) => ({ key: `n-${i}`, title: 'x' })), rules: [] };
    expect(validateTopOfMindGraph(full).ok).toBe(false);
    expect(validateTopOfMindGraph({ ...full, nodes: full.nodes.slice(1) }).ok).toBe(true);
  });

  it('makes one job per section with its entries under it', () => {
    const nodes = nodesOf(ME);
    expect(nodes.filter(node => node.parent === null).map(node => [node.key, node.title])).toEqual([
      ['me/food', 'go by my notes: Food'], ['me/people-across-the-years', 'go by my notes: People across the years'],
    ]);
    expect(under(nodes, 'me/food')).toEqual(['me/grilled-cheese-with-pickles', 'me/black-coffee', 'me/blue-cheese', 'me/oat-milk']);
  });

  it('carries the words and none of the links', () => {
    const nodes = nodesOf(ME);
    expect(nodes.find(node => node.key === 'me/grilled-cheese-with-pickles')).toMatchObject({ title: 'Grilled cheese with pickles', text: 'yes, still.', narrative: 'March 9, 2004: "it is the only sandwich."' });
    expect(nodes.find(node => node.key === 'me/black-coffee')?.narrative).toStartWith('June 2008: coffee milkshake, basically.\nSee too.');
    expect(JSON.stringify(nodes)).not.toMatch(/https?:|mail\.example|<!--/);
  });

  it('gives a long section more jobs of seven, important entries first', () => {
    const nodes = nodesOf(setImportant(many(16), 'dish-16', true, day));
    expect(nodes.filter(node => node.parent === null).map(node => node.key)).toEqual(['me/food', 'me/food/more', 'me/food/more-2']);
    expect(['me/food', 'me/food/more', 'me/food/more-2'].map(key => under(nodes, key).length)).toEqual([7, 7, 2]);
    expect(under(nodes, 'me/food')[0]).toBe('me/dish-16');
    expect(JSON.stringify(nodes)).not.toContain('marked this important');
  });

  it('stays within what one graph may hold, and says what was left out', () => {
    const text = `${many(300)}\n${many(300, 'Games').replaceAll('Dish', 'Game')}`;
    const { graph, leftOut } = buildTopOfMindGraph(setImportant(text, 'game-300', true, day));
    expect(validateTopOfMindGraph(graph).ok).toBe(true);
    expect(graph.nodes.some(node => node.key === 'me/game-300')).toBe(true);
    expect(graph.nodes.filter(node => node.parent !== null).length + leftOut.length).toBe(600);
  });

  it('keeps out an entry that only says inside what it is about', () => {
    const text = `## Odds and ends\n\n- **Student loan:** nearly done.\n- **Emmet:** my son.\n- **Dr. Ode:** for the asthma.\n- **Tea:** I love it, never mind the hour.\n  - May 2, 2011: [the mail](https://example.com/bank/church) says so.\n\n## Debt\n\n- **The car:** paid.\n`;
    const choices = writeChoices('', menu, { parts: { Money: 'never', Health: 'never', Children: 'never', Love: 'never', Faith: 'never', 'Mind and mood': 'never' } }, day);
    const { graph, leftOut } = buildTopOfMindGraph(text, { choices, menu });
    expect(leftOut.sort()).toEqual(['dr-ode', 'emmet', 'student-loan', 'the-car']);
    expect(graph.nodes.map(node => node.key)).toContain('me/tea');
    expect(readMe(orderMe(text, {}, { choices, menu })).top).toEqual(['Tea']);
  });

  it('keeps out what the owner locked', () => {
    const text = `${ME}\n## Money and work\n\n- **First salary:** long ago.\n\n## Odds and ends\n\n- **My old salary:** small.\n- **Mental health days:** yes.\n- **Red socks:** always.\n`;
    const choices = writeChoices('', menu, { parts: { Money: 'never', Health: 'never', Family: 'not now' } }, day);
    const { graph, leftOut } = buildTopOfMindGraph(text, { choices, menu });
    expect(leftOut).toEqual(['first-salary', 'my-old-salary']); // mental health is its own part, and that one isn't locked
    expect(JSON.stringify(graph)).not.toMatch(/salary|Money/i);
    expect(graph.nodes.map(node => node.key)).toContain('me/red-socks');
  });

  it('holds up when names clash, repeat or are in another script', () => {
    const text = '## Food\n\n- **Food:** yes.\n- **Theo:** one.\n- **Theo:** two.\n- **x:** odd. <!-- id: -x -->\n\n## 音楽\n\n- **Drums:** yes.\n\n## 映画\n\n- **Submarines:** yes.\n\n## Empty\n';
    expect(nodesOf(text).map(node => node.key)).toEqual(['me/food-2', 'me/food', 'me/theo', 'me/theo-2', `me/${slug('音楽')}`, 'me/drums', `me/${slug('映画')}`, 'me/submarines']);
    expect(buildTopOfMindGraph(text).leftOut).toEqual(['-x']);
    expect(nodesOf('')).toEqual([]);
  });

  it('cuts what is too long', () => {
    nodesOf(`## ${'Long heading '.repeat(40)}\n\n- **${'name '.repeat(100)}:** ${'word '.repeat(1000)}\n  - ${'more '.repeat(5000)}\n`);
  });
});

describe("top of mind's order in me.md", () => {
  it('puts the highest first, keeps the rest in order and rebuilds the block', () => {
    const next = orderMe(ME, { 'black-coffee': 2, theo: 5, 'oat-milk': 9 });
    // Oat milk is under a smaller heading, so it leads there and not above it.
    expect(order(next)).toEqual(['black-coffee', 'grilled-cheese-with-pickles', 'oat-milk', 'blue-cheese', 'theo', 'my-cousin']);
    expect(readMe(next).top).toEqual(['Oat milk', 'Theo', 'Black coffee', 'My cousin', 'Grilled cheese with pickles', 'Blue cheese']);
    expect(orderMe(next, new Map([['black-coffee', 2], ['theo', 5], ['oat-milk', 9]]))).toBe(next);
  });

  it('keeps every line written by hand', () => {
    const outside = (text: string) => text.replace(/<!-- top of mind: start[\s\S]*?top of mind: end -->/, '').split('\n').sort();
    const next = orderMe(ME, { 'black-coffee': 2, theo: 5 });
    expect(outside(next)).toEqual(outside(ME));
    expect(next).toContain('milk. <!-- id: black-coffee -->\n  - June 2008: [coffee milkshake](https://mail.example/#all/2b), basically.\n  - See https://mail.example/#all/3c too.\n\n- **Grilled');
    expect(next).toContain('## People across the years\n\nMy own words about them.\n\n- **Theo');
  });

  it('puts important entries first whatever they scored', () => {
    const next = orderMe(setImportant(ME, 'theo', true, day), { 'my-cousin': 5 });
    expect(order(next).slice(-2)).toEqual(['theo', 'my-cousin']);
    expect(readMe(next).top[0]).toBe('Theo');
  });

  it('holds seven names, never a locked one, and keeps the owner’s own heading', () => {
    const mine = ME.replace('## Top of mind', '## Right now').replace('What I come back to most, lately.', 'Hello.');
    const next = orderMe(`${mine}\n${many(9, 'Dinners')}\n## Money\n\n- **Rent:** paid.\n`, { rent: 99, 'dish-9': 5 }, { choices: writeChoices('', menu, { parts: { Money: 'never' } }, day), menu });
    expect(readMe(next).top).toHaveLength(7);
    expect(readMe(next).top[0]).toBe('Dish 9');
    expect(readMe(next).top).not.toContain('Rent');
    expect(next).toContain('## Right now\n\nHello.\n\n- **Dish 9');
  });

  it('adds the block above the first section, and leaves half a block alone', () => {
    const bare = '# Me\n\nHello.\n\n## Food\n\n- **Toast:** yes.';
    expect(orderMe(bare, {})).toBe('# Me\n\nHello.\n\n<!-- top of mind: start -->\n## Top of mind\n\nWhat I come back to most, lately.\n\n- **Toast:** yes.\n<!-- top of mind: end -->\n\n## Food\n\n- **Toast:** yes.');
    for (const text of ['', '# Me\n\n## Food\n', ME.replace('<!-- top of mind: end -->', '')]) expect(orderMe(text, {})).toBe(text);
  });

  it('never hands one entry’s lines to another across a smaller heading', () => {
    const starred = ME.replace('### Guesses\n', '### Guesses\n  - January 4, 2027: I marked this important.\n');
    const important = (text: string) => readMe(text).sections.flatMap(section => section.entries).filter(entry => entry.important).map(entry => entry.id);
    expect(important(starred)).toEqual([]);
    expect(important(orderMe(starred, { 'black-coffee': 1 }))).toEqual([]);
  });

  it('keeps Windows line ends', () => {
    const text = ME.trimEnd().replaceAll('\n', '\r\n'), next = orderMe(text, { theo: 5, 'black-coffee': 2 });
    expect(next.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    expect(next.replaceAll('\r\n', '\n')).toBe(orderMe(ME.trimEnd(), { theo: 5, 'black-coffee': 2 }));
  });
});
