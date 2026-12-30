// SPDX-License-Identifier: Apache-2.0
// What an agent gets from the how-to graph (docs/architecture/top-of-mind.md,
// "The answer and the note"), built from the made-up CI graph imported into a
// temp database, with the model's answer recorded here. CI proves the file,
// import, corpus, render, host bound and events give exactly these outputs for these
// answers; whether a real model gives these answers is checked after release.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../../src/services/sqlite/SessionStore.js';
import { TopOfMindRoutes } from '../../../../src/services/worker/http/routes/TopOfMindRoutes.js';
import { TopOfMindCorpusService } from '../../../../src/services/top-of-mind/corpus-session.js';
import { importTopOfMindGraph, validateTopOfMindGraph } from '../../../../src/services/top-of-mind/import-graph.js';
import {
  TOP_OF_MIND_PROJECT, markTopOfMind, readTopOfMind, topOfMindHowItemId, topOfMindKeyedItemId,
} from '../../../../src/services/top-of-mind/top-of-mind.js';
import type { TopOfMindCorpusQuestion } from '../../../../src/services/top-of-mind/model.js';

const FIXTURE = join(import.meta.dir, '../../../fixtures/top-of-mind/example-how-to.json');

let store: SessionStore;
let server: Server;
let base: string;
let dir: string;
let service: TopOfMindCorpusService;
let answer: string;
let asked: Array<{ question: string; corpus?: TopOfMindCorpusQuestion }>;

const post = (path: string, body: unknown) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const ask = async (prompt: string, extra: Record<string, unknown> = {}) =>
  (await post('/api/top-of-mind/ask', { prompt, contentSessionId: 'session-1', project: 'proj', platformSource: 'claude', promptNumber: 7, ...extra })).json();
const shownEvents = () => readTopOfMind(store.db, 'device-a').events.filter(event => event.event === 'shown');
const observationCount = () => (store.db.prepare('SELECT COUNT(*) AS n FROM observations WHERE project = ?').get(TOP_OF_MIND_PROJECT) as { n: number }).n;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tom-graph-routes-'));
  store = new SessionStore(':memory:', { syncOpsEnabled: false });
  store.setLocalSyncDeviceId('device-a');
  const checked = validateTopOfMindGraph(JSON.parse(readFileSync(FIXTURE, 'utf8')));
  if (!checked.ok) throw new Error(checked.error);
  importTopOfMindGraph(store, checked.graph);
  service = new TopOfMindCorpusService({ db: () => store.db, localDeviceId: () => 'device-a', path: join(dir, 'corpus.json'), mayRun: () => false });
  await service.runNow();
  asked = [];
  answer = '{"matches":[],"miss":""}';
  const dbManager = { getSessionStore: () => store, getCloudSync: () => ({ notify: () => {} }) };
  const app = express();
  app.use(express.json());
  new TopOfMindRoutes(dbManager, async (question, _budgetMs, _source, _signal, corpus) => {
    asked.push({ question, corpus });
    return answer;
  }, () => true, service).setupRoutes(app);
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  service.stop();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('what an agent gets from the how-to graph', () => {
  it('"publish a blog post about 17.20": the node, its two children and their links, and three shown events', async () => {
    answer = JSON.stringify({ matches: [{ id: topOfMindHowItemId('publish-a-blog-post'), fit: 92 }], miss: '' });
    const result = await ask('publish a blog post about 17.20');
    expect(result.context).toBe([
      'Top of mind for this prompt:',
      '- How to publish a blog post (92% fit): A choice comes first, because there are two blogs: Open: top-of-mind:publish-a-blog-post',
      '  - newsletter: a separate site with its own RSS feed. Open: top-of-mind:publish-a-blog-post/newsletter',
      '  - project blog: a markdown file in `docs/blog/`, with the newest post as the template. Open: top-of-mind:publish-a-blog-post/project-blog',
    ].join('\n'));
    expect(shownEvents().map(event => event.itemId).sort()).toEqual([
      topOfMindHowItemId('publish-a-blog-post'), topOfMindHowItemId('publish-a-blog-post/newsletter'), topOfMindHowItemId('publish-a-blog-post/project-blog'),
    ].sort());
    // The question carried the corpus and the tail; the tail has the prompt and the scores, never the corpus.
    expect(asked[0].corpus!.entryCount).toBe(14);
    expect(asked[0].corpus!.tail).toContain('Prompt:\npublish a blog post about 17.20');
    expect(asked[0].corpus!.prefix).toContain('top-of-mind:publish-a-blog-post/newsletter');
  });

  it('"ok thanks": nothing, no events, no observation written', async () => {
    const before = observationCount();
    const result = await ask('ok thanks');
    expect(result).toMatchObject({ context: '', asked: true, checked: true, shown: [] });
    expect(shownEvents()).toEqual([]);
    expect(observationCount()).toBe(before);
    expect(readTopOfMind(store.db, 'device-a').misses).toEqual([]);
  });

  it('"ok thanks" with 30 rules on and the whole graph: still nothing, and no miss', async () => {
    for (let n = 0; n < 30; n++) markTopOfMind(store, { kind: 'rule', key: `rule/extra-${n}`, text: `Extra rule ${n}` }, Date.now() - (n + 1) * 86_400_000);
    const before = observationCount();
    const result = await ask('ok thanks');
    expect(result).toMatchObject({ context: '', asked: true, checked: true, shown: [] });
    expect(shownEvents()).toEqual([]);
    expect(observationCount()).toBe(before);
    // Every rule that is on was in the question: 30 extra and the graph's 4.
    expect(asked[0].corpus!.tail.split('\n').filter(line => / rule /.test(line))).toHaveLength(34);
  });

  it('"publish a blog post in the Claude-Mem project": the how-to, both blogs, and the next step under the project blog', async () => {
    markTopOfMind(store, { kind: 'how', node: 'publish-a-blog-post/project-blog/write-the-post', parent: 'publish-a-blog-post/project-blog', title: 'write the post', text: 'copy the newest post, then write' });
    markTopOfMind(store, { kind: 'how', node: 'publish-a-blog-post/project-blog/ship-the-post', parent: 'publish-a-blog-post/project-blog', title: 'ship the post', text: 'open a pull request with the post' });
    answer = JSON.stringify({ matches: [{ id: topOfMindHowItemId('publish-a-blog-post'), fit: 90, next: 'publish-a-blog-post/project-blog' }], miss: '' });
    const result = await ask('publish a blog post in the Claude-Mem project', { project: 'claude-mem' });
    expect(result.context).toBe([
      'Top of mind for this prompt:',
      '- How to publish a blog post (90% fit): A choice comes first, because there are two blogs: Open: top-of-mind:publish-a-blog-post',
      '  - newsletter: a separate site with its own RSS feed. Open: top-of-mind:publish-a-blog-post/newsletter',
      '  - project blog: a markdown file in `docs/blog/`, with the newest post as the template. Open: top-of-mind:publish-a-blog-post/project-blog',
      '    - ship the post: open a pull request with the post Open: top-of-mind:publish-a-blog-post/project-blog/ship-the-post',
      '    - write the post: copy the newest post, then write Open: top-of-mind:publish-a-blog-post/project-blog/write-the-post',
    ].join('\n'));
    expect(asked[0].corpus!.tail).toContain('Working project: claude-mem');
  });

  it('a rule that would be #21 or later (30 rules on) still comes up when it fits', async () => {
    // 30 rules, the target the oldest of all, so it ranks last.
    for (let n = 0; n < 30; n++) markTopOfMind(store, { kind: 'rule', key: `rule/extra-${n}`, text: `Extra rule ${n}` }, Date.now() - (n + 1) * 86_400_000);
    const last = markTopOfMind(store, { kind: 'rule', key: 'rule/never-pin-models', text: 'Always use the latest model alias, never a dated pin' }, Date.now() - 400 * 86_400_000);
    if (!last.ok) throw new Error(last.error);
    answer = JSON.stringify({ matches: [{ id: last.item.itemId, fit: 84 }], miss: '' });
    const result = await ask('switch the observer model');
    expect(result.context).toBe('Top of mind for this prompt:\n- Rule: Always use the latest model alias, never a dated pin');
    const ranked = asked[0].corpus!.tail.split('\n').filter(line => / rule /.test(line));
    expect(ranked.length).toBeGreaterThanOrEqual(31);
    expect(ranked.findIndex(line => line.includes(last.item.itemId))).toBeGreaterThanOrEqual(20);
    expect(shownEvents().map(event => event.itemId)).toEqual([last.item.itemId]);
  });

  it('a corrected rule still appears, ranked lower', async () => {
    const searchFirst = topOfMindKeyedItemId('rule', 'rule/search-first');
    for (let n = 0; n < 3; n++) markTopOfMind(store, { kind: 'rule', key: 'rule/search-first', text: 'Search memory before answering or guessing', event: 'correction' });
    answer = JSON.stringify({ matches: [{ id: searchFirst, fit: 72 }], miss: '' });
    const result = await ask('what did we decide about the sync cap?');
    expect(result.context).toBe('Top of mind for this prompt:\n- Rule: Search memory before answering or guessing');
    const ranked = asked[0].corpus!.tail.split('\n').filter(line => / rule /.test(line));
    // Listed, last of the rules, with a score below zero.
    expect(ranked.at(-1)).toContain(searchFirst);
    expect(Number(ranked.at(-1)!.split(' ').at(-1))).toBeLessThan(0);
  });

  it('shows every match the ask judges fits, not three: any fit above 0 (the model\'s own bar, as on cmem.ai), and none it scores 0', async () => {
    const rules = ['rule/reversible-just-do-it', 'rule/only-what-was-asked', 'rule/search-first', 'rule/one-full-total'];
    answer = JSON.stringify({ matches: [
      ...rules.map((key, n) => ({ id: topOfMindKeyedItemId('rule', key), fit: 90 - n })),
      { id: topOfMindHowItemId('answer-a-question'), fit: 80 },
      { id: topOfMindHowItemId('plan'), fit: 30 },
      { id: topOfMindHowItemId('build'), fit: 0 },
    ], miss: '' });
    const result = await ask('answer the question about the totals and just do it');
    const lines = result.context.split('\n');
    expect(lines.filter(line => line.startsWith('- Rule:'))).toHaveLength(4);
    expect(lines).toContain('- How to Answer a question (80% fit) Open: top-of-mind:answer-a-question');
    expect(lines).toContain('- How to plan (30% fit) Open: top-of-mind:plan');
    expect(result.context).not.toContain('top-of-mind:build');
    expect(result.shown).toHaveLength(6);
  });

  it('records a job no node covers as one miss observation, and shows nothing', async () => {
    answer = JSON.stringify({ matches: [], miss: 'set up a podcast feed' });
    const result = await ask('set up a podcast feed for the show');
    expect(result.context).toBe('');
    const { misses } = readTopOfMind(store.db, 'device-a');
    expect(misses).toEqual([expect.objectContaining({ job: 'set up a podcast feed', contentSessionId: 'session-1', promptNumber: 7, sourceProject: 'proj', platformSource: 'claude' })]);
    // The prompt itself is never stored.
    const stored = JSON.stringify(store.db.prepare('SELECT * FROM observations WHERE project = ?').all(TOP_OF_MIND_PROJECT));
    expect(stored).not.toContain('for the show');
  });

  it('records a miss when only a rule fit, and still shows the rule', async () => {
    answer = JSON.stringify({ matches: [{ id: topOfMindKeyedItemId('rule', 'rule/search-first'), fit: 70 }], miss: 'set up a podcast feed' });
    const result = await ask('set up a podcast feed');
    expect(result.context).toContain('Top of mind for this prompt:');
    expect(readTopOfMind(store.db, 'device-a').misses).toEqual([expect.objectContaining({ job: 'set up a podcast feed' })]);
  });

  it('drops a miss when a how node matched, and ignores a next that is not a child', async () => {
    answer = JSON.stringify({ matches: [{ id: topOfMindHowItemId('plan'), fit: 80, next: 'publish-a-blog-post/newsletter' }], miss: 'something else' });
    const result = await ask('plan the next feature');
    expect(readTopOfMind(store.db, 'device-a').misses).toEqual([]);
    expect(result.context).toBe([
      'Top of mind for this prompt:',
      '- How to plan (80% fit) Open: top-of-mind:plan',
      '  - a fresh idea: /make-plan Open: top-of-mind:plan/a-fresh-idea',
      '  - from a backlog: triage the backlog first, then /make-plan Open: top-of-mind:plan/from-a-backlog',
    ].join('\n'));
  });

  it('opens one more step under the next child', async () => {
    markTopOfMind(store, { kind: 'how', node: 'plan/a-fresh-idea/write-the-goal', parent: 'plan/a-fresh-idea', title: 'write the goal', text: 'one user-visible outcome' });
    answer = JSON.stringify({ matches: [{ id: topOfMindHowItemId('plan'), fit: 80, next: 'plan/a-fresh-idea' }], miss: '' });
    const result = await ask('plan a fresh idea');
    expect(result.context).toContain('  - a fresh idea: /make-plan Open: top-of-mind:plan/a-fresh-idea\n    - write the goal: one user-visible outcome Open: top-of-mind:plan/a-fresh-idea/write-the-goal');
  });

  const bigGraph = () => {
    const long = (n: number) => `${'step '.repeat(50)}${n}`.trim();
    for (const top of ['big-a', 'big-b', 'big-c']) {
      markTopOfMind(store, { kind: 'how', node: top, text: `${top} job` });
      for (let child = 0; child < 10; child++) {
        markTopOfMind(store, { kind: 'how', node: `${top}/c${child}`, parent: top, text: long(child) });
        for (let grand = 0; grand < 10; grand++) markTopOfMind(store, { kind: 'how', node: `${top}/c${child}/g${grand}`, parent: `${top}/c${child}`, text: long(grand) });
      }
    }
    answer = JSON.stringify({ matches: [
      { id: topOfMindHowItemId('big-a'), fit: 95, next: 'big-a/c0' },
      { id: topOfMindHowItemId('big-b'), fit: 85, next: 'big-b/c0' },
      { id: topOfMindHowItemId('big-c'), fit: 75, next: 'big-c/c0' },
    ], miss: '' });
  };

  it('with no host limit (an agent\'s own call), shows every child of each match and every child of its next step', async () => {
    bigGraph();
    const result = await ask('do the big jobs');
    const lines = result.context.split('\n');
    for (const top of ['big-a', 'big-b', 'big-c']) {
      // 10 children, not 7, and the 10 steps under the next child.
      expect(lines.filter(line => line.startsWith('  - ') && line.includes(`Open: top-of-mind:${top}/c`))).toHaveLength(10);
      expect(lines.filter(line => line.startsWith('    - ') && line.includes(`Open: top-of-mind:${top}/c0/g`))).toHaveLength(10);
    }
    expect(result.context.length).toBeGreaterThan(10_000);
  });

  it('fits the room the prompt hook leaves under Claude Code\'s limit, dropping the deepest lines first and never cutting one', async () => {
    bigGraph();
    const result = await ask('do the big jobs', { noteMaxChars: 3_000 });
    expect(result.context.length).toBeLessThanOrEqual(3_000);
    const lines = result.context.split('\n');
    expect(lines[0]).toBe('Top of mind for this prompt:');
    // No grandchild survives while a child was dropped, and every line is whole.
    expect(lines.some(line => line.startsWith('    - '))).toBe(false);
    expect(lines.filter(line => line.startsWith('- How to'))[0]).toBe('- How to big a (95% fit): big-a job Open: top-of-mind:big-a');
    for (const line of lines.slice(1)) expect(line).toMatch(/Open: top-of-mind:[a-z0-9/-]+$/);
  });

  it('shows the steps under a job by use, pinned first, and when lines must go the least used go first', async () => {
    const nodes = ['a', 'b', 'c', 'd'].map(step => `trip/${step}`);
    // All marked in one moment: two that nobody used then go by key, not by which was written a millisecond later.
    const yesterday = Date.now() - 86_400_000;
    markTopOfMind(store, { kind: 'how', node: 'trip', text: 'plan a trip' }, yesterday);
    for (const node of nodes) markTopOfMind(store, { kind: 'how', node, parent: 'trip', text: `${node} step` }, yesterday);
    markTopOfMind(store, { kind: 'how', node: 'trip/c', text: 'trip/c step' });
    const pinned = await (await post('/api/top-of-mind/mark', { kind: 'how', node: 'trip/d', pinned: true, format: 'text' })).text();
    expect(pinned).toStartWith('Now always kept up: [how] trip/d step');
    answer = JSON.stringify({ matches: [{ id: topOfMindHowItemId('trip'), fit: 90 }], miss: '' });
    const steps = (context: string) => [...context.matchAll(/^  - .*top-of-mind:(\S+)$/gm)].map(match => match[1]);
    const all = (await ask('plan a trip')).context as string;
    expect(steps(all)).toEqual(['trip/d', 'trip/c', 'trip/a', 'trip/b']);
    expect(steps((await ask('plan a trip', { noteMaxChars: all.length - 1 })).context)).toEqual(['trip/d', 'trip/c', 'trip/a']);
    expect(asked.at(-1)!.corpus!.tail).toMatch(new RegExp(`${topOfMindHowItemId('trip/d')} how [0-9.]+ pinned\\n`));
    expect(await (await post('/api/top-of-mind/mark', { kind: 'how', node: 'trip/d', pinned: false, format: 'text' })).text()).toStartWith('No longer always kept up');
    expect((await post('/api/top-of-mind/mark', { kind: 'how', node: 'trip/d', pinned: 'yes' })).status).toBe(400);
  });

  it('sends the same corpus bytes after a pin, which moves an item and changes no entry', async () => {
    await service.runNow();
    const before = service.snapshot();
    await post('/api/top-of-mind/mark', { kind: 'how', node: 'plan', pinned: true });
    await service.runNow();
    expect(service.snapshot()).toEqual(before);
  });

  it('sends the same corpus bytes on two prompts whose scores differ', async () => {
    await ask('first prompt');
    markTopOfMind(store, { kind: 'rule', key: 'rule/one-full-total', text: 'Give one full total, not pieces' });
    markTopOfMind(store, { kind: 'rule', key: 'rule/one-full-total', text: 'Give one full total, not pieces' });
    await ask('second prompt');
    expect(asked[1].corpus!.prefix).toBe(asked[0].corpus!.prefix);
    expect(asked[1].corpus!.prefixHash).toBe(asked[0].corpus!.prefixHash);
    expect(asked[1].corpus!.tail).not.toBe(asked[0].corpus!.tail);
  });
});
