// SPDX-License-Identifier: Apache-2.0
// The generic graph import, proven with a made-up graph that has the shape of
// a real one (tests/fixtures/top-of-mind/example-how-to.json). Nothing outside
// tests/ reads that file, and no shipped code names a graph.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import {
  TOP_OF_MIND_PROJECT, formatTopOfMindListing, markTopOfMind, rankTopOfMind, rankTopOfMindHowNodes, readTopOfMind, readTopOfMindForRanking,
  writeTopOfMindObservation,
} from '../../../src/services/top-of-mind/top-of-mind.js';
import { importTopOfMindGraph, validateTopOfMindGraph, type TopOfMindGraph } from '../../../src/services/top-of-mind/import-graph.js';
import { runTopOfMindCommand } from '../../../src/npx-cli/commands/top-of-mind.js';
import { _resetRedactionConfigCache } from '../../../src/utils/redaction.js';

const FIXTURES = join(import.meta.dir, '../../fixtures/top-of-mind');
const FIXTURE_PATH = join(FIXTURES, 'example-how-to.json');
const NOW = Date.parse('2026-12-27T12:00:00Z');

function loadFixture(): TopOfMindGraph {
  const checked = validateTopOfMindGraph(JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')));
  if (!checked.ok) throw new Error(checked.error);
  return checked.graph;
}

const EXPECTED_TREE = [
  'How-to graph (open a node with get_observations and its top-of-mind: link):',
  '- Answer a question (top-of-mind:answer-a-question)',
  '- build (top-of-mind:build)',
  '  - a single feature: plan, then build in phases, then open a pull request (top-of-mind:build/a-single-feature)',
  '    → top-of-mind:plan',
  '  - an entire app: plan, then build each single feature (top-of-mind:build/an-entire-app)',
  '    → top-of-mind:plan',
  '    → top-of-mind:build/a-single-feature',
  '- plan (top-of-mind:plan)',
  '  - a fresh idea: /make-plan (top-of-mind:plan/a-fresh-idea)',
  '  - from a backlog: triage the backlog first, then /make-plan (top-of-mind:plan/from-a-backlog)',
  '- publish a blog post: A choice comes first, because there are two blogs: (top-of-mind:publish-a-blog-post)',
  '  - newsletter: a separate site with its own RSS feed. (top-of-mind:publish-a-blog-post/newsletter)',
  '  - project blog: a markdown file in `docs/blog/`, with the newest post as the template. (top-of-mind:publish-a-blog-post/project-blog)',
];

describe('the example graph fixture', () => {
  it('parses, with 10 nodes and 4 rules', () => {
    const graph = loadFixture();
    expect(graph.graph).toBe('example-how-to');
    expect(graph.version).toBe(1);
    expect(graph.nodes).toHaveLength(10);
    expect(graph.rules).toHaveLength(4);
  });
});

describe('importTopOfMindGraph', () => {
  let store: SessionStore;
  const observationCount = () => (store.db.prepare('SELECT COUNT(*) AS n FROM observations WHERE project = ?').get(TOP_OF_MIND_PROJECT) as { n: number }).n;

  beforeEach(() => {
    store = new SessionStore(':memory:', { syncOpsEnabled: false });
    store.setLocalSyncDeviceId('device-a');
  });
  afterEach(() => store.close());

  it('imports 10 how nodes and 4 rules, all on, and lists the graph as a tree', () => {
    expect(importTopOfMindGraph(store, loadFixture(), { nowEpoch: NOW })).toEqual({ added: 14, updated: 0, unchanged: 0, turnedOff: 0 });
    const { items, events } = readTopOfMindForRanking(store.db, 'device-a');
    expect(items.filter(item => item.kind === 'how' && item.status === 'on')).toHaveLength(10);
    expect(items.filter(item => item.kind === 'rule' && item.status === 'on')).toHaveLength(4);
    expect(items.every(item => item.importStamp?.graph === 'example-how-to' && item.setBy === 'owner')).toBe(true);
    const listing = formatTopOfMindListing([], rankTopOfMindHowNodes(items, events, NOW));
    expect(listing.split('\n')).toEqual(EXPECTED_TREE);
    expect(rankTopOfMind(items, events, NOW)).toHaveLength(4);
    const build = items.find(item => item.node === 'build')!;
    expect(build.narrative).toStartWith('1. Plan it.');
  });

  it('writes nothing the second time', () => {
    importTopOfMindGraph(store, loadFixture(), { nowEpoch: NOW });
    const before = observationCount();
    expect(importTopOfMindGraph(store, loadFixture(), { nowEpoch: NOW + 1000 })).toEqual({ added: 0, updated: 0, unchanged: 14, turnedOff: 0 });
    expect(observationCount()).toBe(before);
  });

  it('turns everything it added off with off, deletes nothing, and turns it back on with a new import', () => {
    importTopOfMindGraph(store, loadFixture(), { nowEpoch: NOW });
    const before = observationCount();
    expect(importTopOfMindGraph(store, loadFixture(), { off: true, nowEpoch: NOW + 1000 }).turnedOff).toBe(14);
    expect(observationCount()).toBe(before + 14);
    expect(readTopOfMind(store.db, 'device-a').items.every(item => item.status === 'off')).toBe(true);
    expect(importTopOfMindGraph(store, loadFixture(), { nowEpoch: NOW + 2000 })).toEqual({ added: 0, updated: 14, unchanged: 0, turnedOff: 0 });
    expect(readTopOfMind(store.db, 'device-a').items.every(item => item.status === 'on')).toBe(true);
  });

  it('reuses a rule already marked by hand on the same target instead of adding a second', () => {
    const target = `observation:${'h'.repeat(43)}`;
    const hand = markTopOfMind(store, { observation: target, kind: 'rule', text: 'Old words', setBy: 'owner' }, NOW - 1000);
    if (!hand.ok) throw new Error('mark failed');
    const counts = importTopOfMindGraph(store, { graph: 'g', version: 1, nodes: [], rules: [{ key: 'rule/x', text: 'New words', target }] }, { nowEpoch: NOW });
    expect(counts).toEqual({ added: 0, updated: 1, unchanged: 0, turnedOff: 0 });
    const items = readTopOfMind(store.db, 'device-a').items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ itemId: hand.item.itemId, text: 'New words', observation: target });
  });

  it('imports a graph past 500 entries and a node with more than 20 links, cutting none', () => {
    const links = Array.from({ length: 30 }, (_, n) => `job-${n}`);
    const nodes = [
      { key: 'hub', text: 'every job', links },
      ...Array.from({ length: 470 }, (_, n) => ({ key: `job-${n}`, text: `Job ${n}`, parent: n % 2 ? 'hub' : null })),
    ];
    const rules = Array.from({ length: 40 }, (_, n) => ({ key: `rule/r${n}`, text: `Rule ${n}` }));
    const checked = validateTopOfMindGraph({ graph: 'big', version: 1, nodes, rules });
    if (!checked.ok) throw new Error(checked.error);
    expect(importTopOfMindGraph(store, checked.graph, { nowEpoch: NOW })).toMatchObject({ added: 511 });
    const items = readTopOfMind(store.db, 'device-a').items;
    expect(items.find(item => item.node === 'hub')?.links).toEqual(links);
    expect(items.filter(item => item.kind === 'rule')).toHaveLength(40);
  }, 120_000);

  it('refuses a malformed graph before writing anything', () => {
    expect(validateTopOfMindGraph({ graph: 'g', version: 1, nodes: [{ key: 'Bad Key', text: 'x' }], rules: [] }).ok).toBe(false);
    expect(validateTopOfMindGraph({ graph: 'g', version: 0, nodes: [], rules: [] }).ok).toBe(false);
    expect(validateTopOfMindGraph({ graph: 'g', version: 1, nodes: [{ key: 'a' }], rules: [] }).ok).toBe(false);
    expect(validateTopOfMindGraph({ graph: 'g', version: 1, nodes: [], rules: [{ key: 'rule/a', text: 'x', target: 'observation:short' }] }).ok).toBe(false);
    expect(validateTopOfMindGraph([]).ok).toBe(false);
    // Parents that loop refuse the whole file, not just the node that closes the loop.
    const loop = validateTopOfMindGraph({ graph: 'g', version: 1, nodes: [{ key: 'a', text: 'x', parent: 'b' }, { key: 'b', text: 'y', parent: 'a' }], rules: [] });
    expect(loop).toMatchObject({ ok: false, error: expect.stringContaining('loop') });
    expect(validateTopOfMindGraph({ graph: 'g', version: 1, nodes: [{ key: 'a', text: 'x', parent: 'a' }], rules: [] }).ok).toBe(false);
  });

  it('clears a removed node title and detached rule node on re-import, and writes nothing on a third import', () => {
    const initial: TopOfMindGraph = {
      graph: 'g', version: 1,
      nodes: [{ key: 'deploy', title: 'Ship release', text: 'Run the release checklist' }],
      rules: [{ key: 'rule/ci', node: 'deploy', text: 'Wait for CI before merging' }],
    };
    expect(importTopOfMindGraph(store, initial, { nowEpoch: NOW })).toEqual({ added: 2, updated: 0, unchanged: 0, turnedOff: 0 });

    const cleared: TopOfMindGraph = {
      graph: 'g', version: 1,
      nodes: [{ key: 'deploy', text: 'Run the release checklist' }],
      rules: [{ key: 'rule/ci', node: null, text: 'Wait for CI before merging' }],
    };
    expect(importTopOfMindGraph(store, cleared, { nowEpoch: NOW + 1000 })).toEqual({ added: 0, updated: 2, unchanged: 0, turnedOff: 0 });
    const items = readTopOfMind(store.db, 'device-a').items;
    expect(items.find(item => item.kind === 'how')?.title).toBeNull();
    expect(items.find(item => item.kind === 'rule')?.node).toBeNull();

    const before = observationCount();
    expect(importTopOfMindGraph(store, cleared, { nowEpoch: NOW + 2000 })).toEqual({ added: 0, updated: 0, unchanged: 2, turnedOff: 0 });
    expect(observationCount()).toBe(before);
  });

  it('clears title and rule node on explicit null or empty title while preserving them when omitted', () => {
    const byKind = (kind: 'how' | 'rule') => readTopOfMind(store.db, 'device-a').items.find(item => item.kind === kind)!;

    expect(markTopOfMind(store, { kind: 'how', node: 'deploy', title: 'Ship release', text: 'Run the checklist' }, NOW).ok).toBe(true);
    expect(markTopOfMind(store, { kind: 'how', node: 'deploy', text: 'Run the checklist' }, NOW + 1000).ok).toBe(true);
    expect(byKind('how').title).toBe('Ship release');
    expect(markTopOfMind(store, { kind: 'how', node: 'deploy', title: null, text: 'Run the checklist' }, NOW + 2000).ok).toBe(true);
    expect(byKind('how').title).toBeNull();
    expect(markTopOfMind(store, { kind: 'how', node: 'deploy', title: 'Ship release', text: 'Run the checklist' }, NOW + 3000).ok).toBe(true);
    expect(markTopOfMind(store, { kind: 'how', node: 'deploy', title: '', text: 'Run the checklist' }, NOW + 4000).ok).toBe(true);
    expect(byKind('how').title).toBeNull();

    expect(markTopOfMind(store, { kind: 'rule', key: 'rule/ci', node: 'deploy', text: 'Wait for CI' }, NOW).ok).toBe(true);
    expect(markTopOfMind(store, { kind: 'rule', key: 'rule/ci', text: 'Wait for CI' }, NOW + 1000).ok).toBe(true);
    expect(byKind('rule').node).toBe('deploy');
    expect(markTopOfMind(store, { kind: 'rule', key: 'rule/ci', node: null, text: 'Wait for CI' }, NOW + 2000).ok).toBe(true);
    expect(byKind('rule').node).toBeNull();

    expect(markTopOfMind(store, { kind: 'how', node: null, text: 'No node' }, NOW + 3000).ok).toBe(false);
  });
});

describe('importTopOfMindGraph cleans what it saves', () => {
  const PASSWORD = 'plumjam-Nine9jars';
  const TOKEN = `ghp_${'a1B2c3D4e5F6'.repeat(3)}`;
  const hiding = process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED;
  let store: SessionStore;
  const rows = () => store.db.prepare('SELECT title, narrative, metadata FROM observations ORDER BY id').all();
  const items = () => readTopOfMind(store.db, 'device-a').items;
  const load = (nodes: TopOfMindGraph['nodes'], rules: TopOfMindGraph['rules'] = []): TopOfMindGraph => {
    const checked = validateTopOfMindGraph({ graph: 'g', version: 1, nodes, rules });
    if (!checked.ok) throw new Error(checked.error);
    return checked.graph;
  };

  beforeEach(() => {
    process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED = 'true';
    _resetRedactionConfigCache();
    store = new SessionStore(':memory:', { syncOpsEnabled: false });
    store.setLocalSyncDeviceId('device-a');
  });
  afterEach(() => {
    store.close();
    if (hiding === undefined) delete process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED;
    else process.env.CLAUDE_MEM_REDACT_GENERIC_ENABLED = hiding;
    _resetRedactionConfigCache();
  });

  it('saves no secret or private text from a node or a rule, and writes nothing the second time', () => {
    const graph = load(
      [{ key: 'deploy', title: `deploy, password: ${PASSWORD}`, text: `log in with password: ${PASSWORD}`, narrative: `export GH=${TOKEN}\n<private>the side door</private>` }],
      [{ key: 'rule/wifi', text: `wifi password: ${PASSWORD} <private>the side door</private>` }],
    );
    expect(importTopOfMindGraph(store, graph, { nowEpoch: NOW })).toMatchObject({ added: 2 });
    const saved = JSON.stringify(rows());
    expect(saved).toContain('generic_password');
    for (const secret of [PASSWORD, TOKEN, 'side door']) expect(saved).not.toContain(secret);
    expect(importTopOfMindGraph(store, graph, { nowEpoch: NOW + 1000 })).toEqual({ added: 0, updated: 0, unchanged: 2, turnedOff: 0 });
    expect(rows()).toHaveLength(2);
  });

  it('cleans a title and a line before cutting them', () => {
    const long = `<private>${'side door '.repeat(40)}</private>`;
    importTopOfMindGraph(store, load([{ key: 'a', title: `gate ${long.slice(0, 9)}${'side door '.repeat(14)}</private>`, text: `open ${long}` }]), { nowEpoch: NOW });
    expect(JSON.stringify(rows())).not.toContain('side door');
    expect(items()[0]).toMatchObject({ title: 'gate', text: 'open' });
  });

  it('keeps a node whose words are all private under its key, and saves no rule that is', () => {
    const hidden = '<private>the side door</private>';
    const graph = load(
      [{ key: 'gate', title: hidden, text: hidden, narrative: hidden }, { key: 'shed', title: 'shed', text: hidden }],
      [{ key: 'rule/hush', text: hidden }],
    );
    expect(importTopOfMindGraph(store, graph, { nowEpoch: NOW })).toEqual({ added: 2, updated: 0, unchanged: 0, turnedOff: 0 });
    expect(items().map(item => [item.kind, item.title, item.text, item.narrative]).sort()).toEqual([
      ['how', 'gate', 'gate', null], ['how', 'shed', 'shed', null],
    ]);
    expect(JSON.stringify(rows())).not.toContain('side door');
    expect(importTopOfMindGraph(store, graph, { nowEpoch: NOW + 1000 })).toEqual({ added: 0, updated: 0, unchanged: 2, turnedOff: 0 });
  });

  it('does not write an older title again once the whole title is private', () => {
    const named = (title: string) => load([{ key: 'gate', title, text: 'open it' }]);
    importTopOfMindGraph(store, named('the side door'), { nowEpoch: NOW });
    const hidden = named('<private>the side door</private>');
    expect(importTopOfMindGraph(store, hidden, { nowEpoch: NOW + 1000 })).toMatchObject({ updated: 1 });
    expect(JSON.stringify(rows()[1])).not.toContain('side door');
    expect(importTopOfMindGraph(store, hidden, { nowEpoch: NOW + 2000 })).toMatchObject({ updated: 0, unchanged: 1 });
  });

  it('writes nothing the second time when a cleaned title or line is cut on a space', () => {
    // Taking the private part out moves the 120th and 280th character onto a space.
    const cut = (limit: number) => `<private>x</private>${'a'.repeat(limit - 1)} tail`;
    const graph = load([{ key: 'a', title: cut(120), text: cut(280) }], [{ key: 'rule/a', text: cut(280) }]);
    importTopOfMindGraph(store, graph, { nowEpoch: NOW });
    expect(importTopOfMindGraph(store, graph, { nowEpoch: NOW + 1000 })).toEqual({ added: 0, updated: 0, unchanged: 2, turnedOff: 0 });
  });

  it('writes nothing the second time when hiding a password makes full steps too long', () => {
    // The marker is longer than the password, and the limit then falls on a space.
    const narrative = `password: ${PASSWORD}\n${'a '.repeat(3_986)}`;
    const graph = load([{ key: 'a', text: 'Steps', narrative }]);
    importTopOfMindGraph(store, graph, { nowEpoch: NOW });
    expect(importTopOfMindGraph(store, graph, { nowEpoch: NOW + 1000 })).toEqual({ added: 0, updated: 0, unchanged: 1, turnedOff: 0 });
  });
});

describe('npx claude-mem top-of-mind import', () => {
  const fake = () => {
    const posts: unknown[] = [];
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      posts.push(JSON.parse(String(init?.body)));
      return Response.json({ graph: 'example-how-to', version: 1, added: 14, updated: 0, unchanged: 0, turnedOff: 0 });
    }) as typeof fetch;
    return { posts, fetchImpl };
  };

  it("posts the file's JSON and prints the counts", async () => {
    const { posts, fetchImpl } = fake();
    const out: string[] = [];
    const code = await runTopOfMindCommand(['import', FIXTURE_PATH], { fetchImpl, baseUrl: 'http://worker.test', log: line => out.push(line) });
    expect(code).toBe(0);
    expect(posts).toEqual([{ graph: JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) }]);
    expect(out).toEqual(['Imported example-how-to v1: 14 added, 0 updated, 0 unchanged.']);
  });

  it('imports the same graph when the file starts with a UTF-8 BOM', async () => {
    const { posts, fetchImpl } = fake();
    const text = readFileSync(FIXTURE_PATH, 'utf8');
    const code = await runTopOfMindCommand(['import', FIXTURE_PATH], {
      readFile: () => '\uFEFF' + text, fetchImpl, baseUrl: 'http://worker.test', log: () => {},
    });
    expect(code).toBe(0);
    expect(posts).toEqual([{ graph: JSON.parse(text) }]);
  });

  it('passes --off', async () => {
    const { posts, fetchImpl } = fake();
    await runTopOfMindCommand(['import', FIXTURE_PATH, '--off'], { fetchImpl, baseUrl: 'http://worker.test', log: () => {} });
    expect(posts[0]).toMatchObject({ off: true });
  });

  it('writes nothing for a missing file, bad JSON or a bad command', async () => {
    const { posts, fetchImpl } = fake();
    const errors: string[] = [];
    const error = (line: string) => errors.push(line);
    expect(await runTopOfMindCommand(['import', join(FIXTURES, 'no-such-file.json')], { fetchImpl, error })).toBe(1);
    expect(await runTopOfMindCommand(['import', 'graph.json'], { fetchImpl, error, readFile: () => '{not json' })).toBe(1);
    expect(await runTopOfMindCommand(['export'], { fetchImpl, error })).toBe(1);
    expect(posts).toEqual([]);
    expect(errors[0]).toContain('Nothing was written');
  });
});

describe('dates and pins in a graph file', () => {
  let store: SessionStore;
  beforeEach(() => {
    store = new SessionStore(':memory:', { syncOpsEnabled: false });
    store.setLocalSyncDeviceId('device-a');
  });
  afterEach(() => store.close());

  const graphOf = (nodes: unknown[], rules: unknown[] = []): TopOfMindGraph => {
    const checked = validateTopOfMindGraph({ graph: 'food', version: 1, nodes, rules });
    if (!checked.ok) throw new Error(checked.error);
    return checked.graph;
  };
  const bring = (nodes: unknown[], rules: unknown[] = [], at = NOW) => importTopOfMindGraph(store, graphOf(nodes, rules), { nowEpoch: at });
  const order = (at = NOW) => { const { items, events } = readTopOfMindForRanking(store.db, 'device-a'); return rankTopOfMindHowNodes(items, events, at).map(item => item.node); };
  const itemOf = (node: string) => readTopOfMindForRanking(store.db, 'device-a').items.find(item => item.node === node);

  const NODES = [
    { key: 'apples', title: 'apples' },
    { key: 'bread', title: 'bread', dates: ['2004'] },
    { key: 'cherries', title: 'cherries', dates: ['2004', '2019-07', '2026-12-26'] },
    { key: 'dill', title: 'dill', pinned: true },
  ];

  it('starts in the order the dates give, pinned first, and writes one row for each entry', () => {
    expect(bring(NODES)).toMatchObject({ added: 4 });
    expect(order()).toEqual(['dill', 'cherries', 'bread', 'apples']);
    expect(readTopOfMind(store.db, 'device-a').events).toEqual([]);
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM observations').get() as { n: number }).n).toBe(4);
    expect(bring(NODES, [], NOW + 1)).toMatchObject({ added: 0, updated: 0, unchanged: 4 });
  });

  it('changes only the entry whose dates changed, and forgets the ones taken out', () => {
    bring(NODES);
    expect(bring([NODES[0], { ...NODES[1], dates: ['2004', '2026-12-20'] }, { key: 'cherries', title: 'cherries' }, NODES[3]], [], NOW + 1)).toMatchObject({ updated: 2, unchanged: 2 });
    expect(itemOf('bread')?.dates).toEqual(['2004', '2026-12-20']);
    expect(itemOf('cherries')?.dates).toEqual([]);
    expect(order()).toEqual(['dill', 'bread', 'apples', 'cherries']);
  });

  it('says nothing of pins it does not name, and puts back the ones it does', () => {
    bring(NODES);
    markTopOfMind(store, { kind: 'how', node: 'apples', text: 'apples', pinned: true }, NOW + 1);
    markTopOfMind(store, { kind: 'how', node: 'dill', text: 'dill', pinned: false }, NOW + 1);
    expect(bring(NODES, [], NOW + 2)).toMatchObject({ updated: 1, unchanged: 3 });
    expect([itemOf('apples')?.pinned, itemOf('dill')?.pinned]).toEqual([true, true]);
  });

  it('clears dates that left the file, though a version that does not know them imported it in between', () => {
    bring(NODES);
    const { text, title, node, parent, links, sources, itemId, importStamp } = itemOf('bread')!;
    writeTopOfMindObservation(store, {
      v: 1, event: 'mark', event_id: 'e-older', at_epoch: NOW + 1, item_id: itemId, kind: 'how', status: 'on', set_by: 'owner',
      text, title, node, parent, links, sources, target: null, import: importStamp,
    }, { title: 'older', narrative: text });
    expect(itemOf('bread')?.dates).toEqual(['2004']);
    expect(bring([{ key: 'bread', title: 'bread' }], [], NOW + 2)).toMatchObject({ updated: 1 });
    expect(itemOf('bread')?.dates).toEqual([]);
  });

  it('settles in one import on an entry that had dates before it, so the second changes nothing', () => {
    markTopOfMind(store, { kind: 'how', node: 'apples', text: 'apples', title: 'apples', dates: ['2003'] }, NOW - 1);
    const file = [{ key: 'apples', title: 'apples' }];
    expect(bring(file)).toMatchObject({ updated: 1 });
    expect(itemOf('apples')?.dates).toEqual([]);
    expect(bring(file, [], NOW + 1)).toMatchObject({ updated: 0, unchanged: 1 });
  });

  it('gives a graph imported before dates and pins the same hash it had', () => {
    bring([{ key: 'apples', title: 'apples' }]);
    // Written out, so a change to what the hash covers can't pass unseen: every graph out there would import again.
    const hash = createHash('sha256').update(JSON.stringify(['how', {
      text: 'apples', status: 'on', title: 'apples', node: 'apples', parent: null, links: [], sources: [], narrative: null, observation: null,
    }])).digest('hex').slice(0, 32);
    expect(itemOf('apples')?.importStamp?.hash).toBe(hash);
  });

  it('carries both on a rule', () => {
    const rules = [{ key: 'rule/plain-links', text: 'Use plain links.', dates: ['2026-12-19'], pinned: true }];
    bring([], rules);
    const { items, events } = readTopOfMindForRanking(store.db, 'device-a');
    expect(rankTopOfMind(items, events, NOW)[0]).toMatchObject({ pinned: true, dates: ['2026-12-19'] });
    expect(bring([], rules, NOW + 1)).toMatchObject({ unchanged: 1 });
  });

  it('refuses a pin or a date it cannot read, before anything is written', () => {
    expect(validateTopOfMindGraph({ graph: 'g', version: 1, nodes: [{ key: 'a', title: 'a', dates: ['April 2006'] }] })).toMatchObject({ ok: false, error: expect.stringContaining('nodes[0].dates') });
    expect(validateTopOfMindGraph({ graph: 'g', version: 1, rules: [{ key: 'a', text: 'a', pinned: 'yes' }] })).toMatchObject({ ok: false, error: expect.stringContaining('rules[0].pinned') });
    expect(validateTopOfMindGraph({ graph: 'g', version: 1, nodes: [{ key: 'a', title: 'a', dates: null, pinned: null }] }).ok).toBe(true);
  });
});
