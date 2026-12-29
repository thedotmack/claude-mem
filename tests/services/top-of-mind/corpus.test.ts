// SPDX-License-Identifier: Apache-2.0
// The corpus is consecutive and append-only, so its cached start never
// changes (I8): scores, opens, repeats and corrections never touch it, and a
// record that arrives late goes at the end whatever its date.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import {
  TOP_OF_MIND_ITEMS_LIST, TOP_OF_MIND_PROJECT, appendTopOfMindEvents, markTopOfMind, rankTopOfMind, rankTopOfMindHowNodes,
  readTopOfMindForRanking, topOfMindItemId, writeTopOfMindObservation,
} from '../../../src/services/top-of-mind/top-of-mind.js';
import { importTopOfMindGraph, validateTopOfMindGraph } from '../../../src/services/top-of-mind/import-graph.js';
import {
  TOP_OF_MIND_CORPUS_MAX_TOKENS, corpusNeedsReprime, corpusTokens, emptyCorpusState, rebuildCorpus, renderCorpusPrefix,
  renderCorpusTail, renderShortLayout, syncCorpusEntries, type TopOfMindCorpusState,
} from '../../../src/services/top-of-mind/corpus.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-27T12:00:00Z');
const FIXTURE = join(import.meta.dir, '../../fixtures/top-of-mind/example-how-to.json');

describe('the top-of-mind corpus', () => {
  let store: SessionStore;
  let state: TopOfMindCorpusState;
  const sync = () => syncCorpusEntries(store.db, state, 'device-a');

  beforeEach(() => {
    store = new SessionStore(':memory:', { syncOpsEnabled: false });
    store.setLocalSyncDeviceId('device-a');
    const checked = validateTopOfMindGraph(JSON.parse(readFileSync(FIXTURE, 'utf8')));
    if (!checked.ok) throw new Error(checked.error);
    importTopOfMindGraph(store, checked.graph, { nowEpoch: NOW - 10 * DAY });
    state = emptyCorpusState();
    sync();
  });
  afterEach(() => store.close());

  it('holds every node and rule of the imported graph, in full, with absolute dates only', () => {
    const prefix = renderCorpusPrefix(state);
    expect(state.entries).toHaveLength(14);
    for (const node of ['plan', 'build/a-single-feature', 'publish-a-blog-post/newsletter', 'answer-a-question']) {
      expect(prefix).toContain(`top-of-mind:${node}`);
    }
    expect(prefix).toContain('Search memory before answering or guessing');
    expect(prefix).toContain('2. Build it in phases, each one reviewed before it is committed.');
    expect(prefix).not.toMatch(/\bago\b/);
    expect(corpusTokens(state).total).toBeGreaterThan(0);
  });

  it('keeps the prefix byte-identical through opens, repeats and corrections that reorder scores', () => {
    const before = renderCorpusPrefix(state);
    const rule = topOfMindItemId('rule', 'unused');
    void rule;
    markTopOfMind(store, { kind: 'rule', key: 'rule/one-full-total', text: 'Give one full total, not pieces' }, NOW - DAY);
    markTopOfMind(store, { kind: 'rule', key: 'rule/only-what-was-asked', text: 'Do only what was asked, nothing extra', event: 'correction' }, NOW - DAY);
    const items = readTopOfMindForRanking(store.db, 'device-a').items;
    appendTopOfMindEvents(store, [{ itemId: items[0].itemId, event: 'open' }, { itemId: items[1].itemId, event: 'shown' }], NOW);
    expect(sync()).toBe(true);
    expect(renderCorpusPrefix(state)).toBe(before);
  });

  it('appends a new mark at the end, so the old prefix is the start of the new one', () => {
    const before = renderCorpusPrefix(state);
    markTopOfMind(store, { kind: 'how', node: 'plan/a-small-fix', parent: 'plan', title: 'a small fix', text: 'skip the plan' }, NOW);
    sync();
    const after = renderCorpusPrefix(state);
    expect(after.startsWith(before)).toBe(true);
    expect(after.slice(before.length)).toContain('top-of-mind:plan/a-small-fix');
  });

  it('puts a note synced from another device at the end, even with an older date', () => {
    const before = renderCorpusPrefix(state);
    writeTopOfMindObservation(store, {
      v: 1, event: 'mark', event_id: 'remote-1', at_epoch: NOW - 100 * DAY, item_id: 'tom_remote', kind: 'rule',
      status: 'on', set_by: 'owner', text: 'A rule from another device', key: 'rule/remote', links: [], sources: [],
    }, { title: 'Top of mind: mark rule rule/remote', narrative: 'A rule from another device' });
    sync();
    const after = renderCorpusPrefix(state);
    expect(after.startsWith(before)).toBe(true);
    expect(state.entries.at(-1)!.itemId).toBe('tom_remote');
  });

  it('puts a legacy work_state mark synced in after the prime at the end, never into the legacy block', () => {
    const before = renderCorpusPrefix(state);
    const observation = `observation:${'w'.repeat(43)}`;
    const itemId = topOfMindItemId('rule', observation);
    store.appendWorkStateEntry({ project: TOP_OF_MIND_PROJECT, listName: TOP_OF_MIND_ITEMS_LIST, createdAtEpoch: NOW - 200 * DAY, fields: {
      task: `Top of mind: ${itemId}`, item_id: itemId, kind: 'rule', observation, text: 'An old device rule', skill: null,
      rule_id: null, status: 'on', set_by: 'owner', marked_at_epoch: NOW - 200 * DAY,
    } });
    sync();
    expect(renderCorpusPrefix(state).startsWith(before)).toBe(true);
    expect(state.entries.at(-1)).toMatchObject({ itemId, source: 'work_state' });
    expect(state.entries.at(-1)!.text).toContain('Full note not on this device');
  });

  it('marks a re-pointed node dead and appends its new entry; off only marks it dead', () => {
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan', links: ['build'], event: 'mark' }, NOW);
    sync();
    const planEntries = state.entries.filter(entry => entry.text.includes('node plan ·') || entry.text.includes('node plan\n'));
    expect(state.entries.at(-1)!.text).toContain('links build');
    expect(state.entries.filter(entry => entry.itemId === state.entries.at(-1)!.itemId).map(entry => entry.dead)).toEqual([true, false]);
    void planEntries;
    const count = state.entries.length;
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan', status: 'off' }, NOW);
    sync();
    expect(state.entries).toHaveLength(count);
    expect(state.entries.at(-1)!.dead).toBe(true);
  });

  it('asks for a re-prime past 30% dead weight or past 25,000 tokens with dead entries, and a rebuild keeps only live entries', () => {
    expect(corpusNeedsReprime(state)).toBe(false);
    for (const entry of state.entries.slice(0, 6)) entry.dead = true;
    expect(corpusNeedsReprime(state)).toBe(true);
    const rebuilt = rebuildCorpus(store.db, 'device-a');
    expect(rebuilt.entries.every(entry => !entry.dead)).toBe(true);
    expect(rebuilt.entries[0].text).toStartWith('### Entry 1 ');
    const big = emptyCorpusState();
    big.entries.push({ source: 'observation', id: 1, itemId: 'tom_a', fingerprint: '', text: '', tokens: TOP_OF_MIND_CORPUS_MAX_TOKENS + 1, dead: false });
    // Only live entries: a rebuild would give the same bytes, so size alone asks for nothing.
    expect(corpusNeedsReprime(big)).toBe(false);
    big.entries.push({ source: 'observation', id: 2, itemId: 'tom_b', fingerprint: '', text: '', tokens: 10, dead: true });
    expect(corpusNeedsReprime(big)).toBe(true);
  });

  it('appends nothing for a late legacy write with an older date for an item it already shows', () => {
    const observation = `observation:${'v'.repeat(43)}`;
    const itemId = topOfMindItemId('rule', observation);
    const legacy = (text: string, at: number) => store.appendWorkStateEntry({
      project: TOP_OF_MIND_PROJECT, listName: TOP_OF_MIND_ITEMS_LIST, createdAtEpoch: at, fields: {
        task: `Top of mind: ${itemId}`, item_id: itemId, kind: 'rule', observation, text, skill: null,
        rule_id: null, status: 'on', set_by: 'owner', marked_at_epoch: at,
      },
    });
    legacy('Check the release notes', NOW - 30 * DAY);
    markTopOfMind(store, { kind: 'rule', observation, text: 'Check the release notes and the changelog', event: 'mark' }, NOW - DAY);
    sync();
    const count = state.entries.length;
    const current = state.entries.at(-1)!;
    expect(current.text).toContain('Check the release notes and the changelog');
    // Another device's older words for the same item sync in late: the fold keeps yesterday's.
    legacy('Check the release notes only', NOW - 7 * DAY);
    expect(sync()).toBe(true);
    expect(state.entries).toHaveLength(count);
    expect(current.dead).toBe(false);
    expect(renderCorpusPrefix(state)).not.toContain('Check the release notes only');
  });

  it("renders a late newer write as the item's current state", () => {
    const observation = `observation:${'u'.repeat(43)}`;
    markTopOfMind(store, { kind: 'rule', observation, text: 'First words', event: 'mark' }, NOW - 2 * DAY);
    sync();
    const first = state.entries.at(-1)!;
    const itemId = first.itemId;
    store.appendWorkStateEntry({ project: TOP_OF_MIND_PROJECT, listName: TOP_OF_MIND_ITEMS_LIST, createdAtEpoch: NOW - DAY, fields: {
      task: `Top of mind: ${itemId}`, item_id: itemId, kind: 'rule', observation, text: 'Newer words', skill: null,
      rule_id: null, status: 'on', set_by: 'owner', marked_at_epoch: NOW - DAY,
    } });
    sync();
    expect(first.dead).toBe(true);
    expect(state.entries.at(-1)).toMatchObject({ itemId, source: 'work_state', dead: false });
    expect(state.entries.at(-1)!.text).toContain('Newer words');
  });

  it('carries the scores in the tail: every rule and tool that is on, highest first, every on node, no off item', () => {
    for (let n = 0; n < 25; n++) markTopOfMind(store, { kind: 'rule', key: `rule/extra-${n}`, text: `Extra ${n}` }, NOW - (n + 1) * DAY);
    markTopOfMind(store, { kind: 'rule', key: 'rule/one-full-total', text: 'Give one full total, not pieces', status: 'off' }, NOW);
    const { items, events } = readTopOfMindForRanking(store.db, 'device-a');
    const ranked = rankTopOfMind(items, events, NOW);
    const howNodes = rankTopOfMindHowNodes(items, events, NOW);
    const tail = renderCorpusTail({ ranked, howNodes, project: 'proj', prompt: 'publish a blog post about 17.20' });
    const lines = tail.split('\n');
    expect(lines[0]).toBe('Top of mind now (item id, kind, score), highest first:');
    const listed = lines.slice(1, lines.indexOf(''));
    // 25 extra rules and the 3 of the graph's 4 that are still on: no count cuts the list.
    expect(listed.filter(line => / rule /.test(line))).toHaveLength(28);
    expect(listed.filter(line => / how /.test(line))).toHaveLength(10);
    const scores = listed.filter(line => / rule /.test(line)).map(line => Number(line.split(' ').at(-1)));
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    const off = items.find(item => item.key === 'rule/one-full-total')!;
    expect(tail).not.toContain(off.itemId);
    expect(tail).toEndWith('Working project: proj\n\nPrompt:\npublish a blog post about 17.20');
  });

  it('keeps the short layout to one line per item, how nodes after rules and tools, with no bodies and no size cut', () => {
    const { items, events } = readTopOfMindForRanking(store.db, 'device-a');
    const short = renderShortLayout('ok thanks', rankTopOfMind(items, events, NOW), rankTopOfMindHowNodes(items, events, NOW));
    expect(short).toStartWith('Prompt:\nok thanks\n\nTop of mind:\n- tom_');
    expect(short).toContain('[how] a fresh idea: /make-plan (under plan)');
    expect(short).not.toContain('2. Build it in phases');
    expect(renderShortLayout('ok', [], [])).toBe('Prompt:\nok\n\nTop of mind:\n');
    // Past the old 8,000-character cut, every item is still in.
    for (let n = 0; n < 60; n++) markTopOfMind(store, { kind: 'rule', key: `rule/long-${n}`, text: `Long rule ${n}: ${'words '.repeat(40)}` }, NOW - DAY);
    const all = readTopOfMindForRanking(store.db, 'device-a');
    const long = renderShortLayout('ok', rankTopOfMind(all.items, all.events, NOW), rankTopOfMindHowNodes(all.items, all.events, NOW));
    expect(long.length).toBeGreaterThan(12_000);
    for (let n = 0; n < 60; n++) expect(long).toContain(`Long rule ${n}:`);
  });
});
