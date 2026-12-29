// SPDX-License-Identifier: Apache-2.0
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MEMORIES, SEARCH_CASES, TIMELINE_CASES, TOP_OF_MIND_ITEMS, TOP_OF_MIND_PROMPTS, epochOf,
} from '../../scripts/eval/lib/retrieval-fixture.js';
import type { CaseResult } from '../../scripts/eval/lib/retrieval-memory.js';
import { compareToBaseline, summarizeQuestion, toBaseline } from '../../scripts/eval/lib/retrieval-report.js';
import {
  ANSWER_MAX_TOKENS, openTopOfMindFixture, planCost, scoreTopOfMindQuestion, type AskPlan, type SavedAnswer,
} from '../../scripts/eval/lib/retrieval-top-of-mind.js';

const ROOT = join(import.meta.dir, '..', '..');
const BASELINE = join(ROOT, 'scripts', 'eval', 'retrieval-baseline.json');
const work = mkdtempSync(join(tmpdir(), 'retrieval-eval-test-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

async function runEval(name: string, args: string[], { preload, env }: { preload?: string; env?: Record<string, string> } = {}) {
  const json = join(work, `${name}.json`);
  const child = Bun.spawn(
    [process.execPath, ...(preload ? ['--preload', preload] : []), 'scripts/eval/retrieval-eval.ts', '--quick', '--json', json, ...args],
    { cwd: ROOT, env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { stdout, stderr, exitCode, json };
}

describe('npm run eval:retrieval --quick', () => {
  it('is as good as the committed baseline, and does not invent a score for the paid part', async () => {
    const { stdout, stderr, exitCode, json } = await runEval('quick', []);
    if (exitCode !== 0) console.error(stdout, stderr);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('Top of mind, asking     not run');
    const result = JSON.parse(readFileSync(json, 'utf8'));
    expect(result.topOfMindQuestion).toBeUndefined();
    expect(result.results.flatMap((row: CaseResult) => row.otherProject)).toEqual([]);
  }, 60_000);

  it('exits 1 and names the case when a score drops', async () => {
    const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
    baseline.quick.counts['search.first'] += 1;
    baseline.quick.cases['search/node-version'] = 'first top5';
    const file = join(work, 'higher-baseline.json');
    writeFileSync(file, JSON.stringify(baseline));
    const { stdout, exitCode } = await runEval('worse', ['--baseline', file]);
    expect(exitCode).toBe(1);
    expect(stdout).toContain('search/node-version: no longer right memory first');
  }, 60_000);

  it('asks nothing when it could cost more than the limit', async () => {
    const preload = join(work, 'only-prices.ts');
    writeFileSync(preload, `globalThis.fetch = async url => {
      if (String(url) !== 'https://openrouter.ai/api/v1/models') throw new Error('asked ' + url);
      return Response.json({ data: [{ id: 'maker/dear', pricing: { prompt: '0.00001', completion: '0.00005' } }] });
    };`);
    const { stdout, stderr, exitCode } = await runEval('dear', ['--ask', 'maker/dear'], { preload, env: { OPENROUTER_API_KEY: 'test' } });
    expect(exitCode).toBe(2);
    // 30 questions, each up to 2,000 answer tokens at $0.00005: about $3, far over the $0.50 limit.
    expect(stdout).toContain('at most about $3.');
    expect(stderr).toContain('above the limit, so nothing was asked');
  }, 60_000);
});

describe('the top-of-mind question', () => {
  const model = 'maker/cheap';
  const live = (maxUsd: number, onAnswer: (all: SavedAnswer[]) => void = () => {}): AskPlan['live'] =>
    ({ apiKey: 'test', prices: new Map([[model, { prompt: 1e-7, completion: 4e-7, request: 0 }]]), maxUsd, onAnswer });
  const originalFetch = globalThis.fetch;
  const originalDoNotTrack = process.env.DO_NOT_TRACK;
  let bodies: any[];
  let fixture: ReturnType<typeof openTopOfMindFixture>;

  beforeEach(() => {
    process.env.DO_NOT_TRACK = '1';
    bodies = [];
    fixture = openTopOfMindFixture();
    // This model always names the rule about cents, and nothing else.
    const cents = [...fixture.keyByItem].find(([, key]) => key === 'cents')![0];
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({
        choices: [{ message: { content: `{"matches":[{"id":"${cents}","fit":90}]}` }, finish_reason: 'stop' }], usage: { cost: 0.0001 },
      });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalDoNotTrack === undefined) delete process.env.DO_NOT_TRACK; else process.env.DO_NOT_TRACK = originalDoNotTrack;
    fixture.store.close();
  });

  it('scores the real answers, bills them, and scores them again for free', async () => {
    const asked = await scoreTopOfMindQuestion(fixture, { models: [model], saved: [], live: live(1) });
    expect(bodies).toHaveLength(TOP_OF_MIND_PROMPTS.length);
    expect(bodies[0]).toMatchObject({ model, max_tokens: ANSWER_MAX_TOKENS });
    expect(asked.spent).toBeCloseTo(0.0001 * TOP_OF_MIND_PROMPTS.length, 8);
    const centsPrompts = TOP_OF_MIND_PROMPTS.filter(prompt => prompt.fits.includes('cents')).length;
    const summary = summarizeQuestion(asked.models[0]);
    expect(summary).toMatchObject({ rightShown: centsPrompts, silent: 0, noAnswer: 0, wrongShown: TOP_OF_MIND_PROMPTS.length - centsPrompts });

    globalThis.fetch = (() => { throw new Error('a replay must not use the network'); }) as unknown as typeof fetch;
    const again = openTopOfMindFixture();
    try {
      const replayed = await scoreTopOfMindQuestion(again, { models: [model], saved: asked.answers });
      expect(summarizeQuestion(replayed.models[0])).toEqual(summary);
      expect(replayed.spent).toBe(0);
      expect(planCost(again, { models: [model], saved: asked.answers, live: live(1) })).toEqual({ questions: 0, usd: 0 });
      // An answer to a question that has changed since is left out, not scored.
      const late = await scoreTopOfMindQuestion(again, { models: [model], saved: asked.answers.map((entry, i) => i === 0 ? { ...entry, late: true } : entry) });
      expect(late.models[0].cases[0].checks.answered).toBe(false);
      expect(late.models[0].cases[1].checks.answered).toBe(replayed.models[0].cases[1].checks.answered);
      // A paid answer to an earlier version of the question is replayed and named, never paid for again.
      const changed = asked.answers.map((entry, i) => i === 0 ? { ...entry, question: 'other' } : entry);
      const earlier = await scoreTopOfMindQuestion(again, { models: [model], saved: changed });
      expect(earlier.models[0].notSaved).toEqual([]);
      expect(earlier.models[0].earlier).toEqual([TOP_OF_MIND_PROMPTS[0].key]);
      expect(summarizeQuestion(earlier.models[0])).toMatchObject({ ...summary, earlier: 1 });
      expect(planCost(again, { models: [model], saved: changed, live: live(1) })).toEqual({ questions: 0, usd: 0 });
      globalThis.fetch = (() => { throw new Error('a changed question must not be paid for again'); }) as unknown as typeof fetch;
      expect((await scoreTopOfMindQuestion(again, { models: [model], saved: changed, live: live(1) })).spent).toBe(0);
    } finally {
      again.store.close();
    }
  });

  it('stops before the question that could pass the limit, with every paid answer handed over', async () => {
    let kept: SavedAnswer[] = [];
    // Each question may cost about $0.00085 (2,000 answer tokens); each answer bills $0.0001.
    const plan: AskPlan = { models: [model], saved: [], live: live(0.002, all => { kept = [...all]; }) };
    await expect(scoreTopOfMindQuestion(fixture, plan)).rejects.toThrow('Stopped at $');
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.length).toBeLessThan(TOP_OF_MIND_PROMPTS.length);
    expect(kept).toHaveLength(bodies.length);
    expect(kept.reduce((sum, entry) => sum + entry.usd, 0)).toBeLessThanOrEqual(0.002);
  });

  it('stops at the first refusal, which costs nothing', async () => {
    globalThis.fetch = (async () => { bodies.push({}); return new Response('no credit', { status: 402 }); }) as unknown as typeof fetch;
    let kept: SavedAnswer[] = [];
    await expect(scoreTopOfMindQuestion(fixture, { models: [model], saved: [], live: live(1, all => { kept = [...all]; }) })).rejects.toThrow('HTTP 402');
    expect(bodies).toHaveLength(1);
    expect(kept).toMatchObject([{ usd: 0, refused: 'HTTP 402' }]);
  });
});

describe('the baseline', () => {
  const result = (id: string, checks: Record<string, boolean>): CaseResult => ({ id, group: 'g', checks, otherProject: [] });
  const before = toBaseline([result('search/a', { first: true }), result('search/b', { first: false }), result('search/gone', { first: true })]);

  it('names the flips both ways, and only a lower count is a drop', () => {
    const swapped = compareToBaseline(before, [result('search/a', { first: false }), result('search/b', { first: true }), result('search/gone', { first: true })]);
    expect(swapped).toEqual({
      gotWorse: ['search/a: no longer right memory first'], gotBetter: ['search/b: now right memory first'], dropped: [], removed: [],
    });
    const fewer = compareToBaseline(before, [result('search/a', { first: true }), result('search/b', { first: false })]);
    expect(fewer).toMatchObject({ gotWorse: [], dropped: ['search.first fell from 2 to 1'], removed: ['search/gone'] });
  });
});

describe('the invented project', () => {
  const memories = [...MEMORIES.observations, ...MEMORIES.summaries, ...MEMORIES.prompts];
  const byKey = new Map(memories.map(row => [row.key, row]));
  const items = new Set(TOP_OF_MIND_ITEMS.map(item => item.key));

  it('uses every key once', () => {
    for (const rows of [memories, SEARCH_CASES, TIMELINE_CASES, TOP_OF_MIND_ITEMS, TOP_OF_MIND_PROMPTS]) {
      const keys = rows.map(row => row.key);
      expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([]);
    }
  });

  it('has labels that name a memory of the same project, older versions before newer ones', () => {
    for (const { key, project, right, old = [] } of SEARCH_CASES) {
      for (const name of [...right, ...old]) expect({ key, name, project: byKey.get(name)?.project }).toEqual({ key, name, project });
      for (const name of old) expect(epochOf(byKey.get(name)!.at)).toBeLessThan(epochOf(byKey.get(right[0])!.at));
    }
    for (const { key, project, query, at, anchor, before, after } of TIMELINE_CASES) {
      expect({ key, one: (query === undefined) !== (at === undefined) }).toEqual({ key, one: true });
      const names = [...before, ...(anchor ? [anchor] : []), ...after];
      for (const name of names) expect({ key, name, project: byKey.get(name)?.project }).toEqual({ key, name, project });
      const times = names.map(name => epochOf(byKey.get(name)!.at));
      expect({ key, times }).toEqual({ key, times: [...times].sort((a, b) => a - b) });
    }
    for (const { fits, also = [] } of TOP_OF_MIND_PROMPTS) {
      for (const name of [...fits, ...also]) expect(TOP_OF_MIND_ITEMS.find(item => item.key === name && !item.gone)?.key).toBe(name);
    }
  });

  it('holds no address, link or key that could be real', () => {
    const text = JSON.stringify([MEMORIES, SEARCH_CASES, TIMELINE_CASES, TOP_OF_MIND_ITEMS, TOP_OF_MIND_PROMPTS]);
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.\w+|https?:|www\.|\bsk-|\bghp_|\bAKIA|[A-Za-z0-9+/_-]{32,}/);
  });
});
