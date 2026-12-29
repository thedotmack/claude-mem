import type { CaseResult } from './retrieval-memory.js';
import type { scoreTopOfMindQuestion } from './retrieval-top-of-mind.js';

/** A wrong option or a run that must not go on: said in one line, without a stack. */
export class Refusal extends Error {}

export type Mode = 'quick' | 'default';
type QuestionResult = Awaited<ReturnType<typeof scoreTopOfMindQuestion>>;

export interface ModeBaseline {
  /** "search.first": how many cases got it right. */
  counts: Record<string, number>;
  /** Per case, what it got right: "first top5". */
  cases: Record<string, string>;
}
export type Baseline = Record<Mode, ModeBaseline | null>;

/** What a check asks, for the list of cases that changed. */
const CHECK_WORDS: Record<string, string> = {
  first: 'right memory first', top5: 'right memory in the top 5', newest: 'corrected memory above the old one',
  anchor: 'centred on the right memory', neighbours: 'what came before and after is shown', order: 'in order',
  reachable: 'every labelled memory shown after search and timeline', list: 'on the list, or gone from it, as it should be',
};

const passed = (result: CaseResult): string[] => Object.entries(result.checks).filter(([, right]) => right).map(([name]) => name);
const sectionOf = (id: string): string => id.slice(0, id.indexOf('/'));

export function toBaseline(results: readonly CaseResult[]): ModeBaseline {
  const counts: Record<string, number> = {};
  const cases: Record<string, string> = {};
  for (const result of results) {
    const checks = Object.keys(result.checks);
    if (checks.length === 0) continue;
    for (const check of checks) counts[`${sectionOf(result.id)}.${check}`] ??= 0;
    for (const check of passed(result)) counts[`${sectionOf(result.id)}.${check}`] += 1;
    cases[result.id] = passed(result).join(' ');
  }
  return { counts, cases };
}

export interface Comparison { gotWorse: string[]; gotBetter: string[]; dropped: string[]; removed: string[] }

export function compareToBaseline(before: ModeBaseline, results: readonly CaseResult[]): Comparison {
  const now = toBaseline(results);
  const gotWorse: string[] = [];
  const gotBetter: string[] = [];
  for (const [id, words] of Object.entries(before.cases)) {
    if (now.cases[id] === undefined) continue;
    const had = words.split(' ').filter(Boolean);
    const has = now.cases[id].split(' ').filter(Boolean);
    for (const check of had.filter(name => !has.includes(name))) gotWorse.push(`${id}: no longer ${CHECK_WORDS[check] ?? check}`);
    for (const check of has.filter(name => !had.includes(name))) gotBetter.push(`${id}: now ${CHECK_WORDS[check] ?? check}`);
  }
  return {
    gotWorse, gotBetter,
    dropped: Object.entries(before.counts).filter(([name, count]) => (now.counts[name] ?? 0) < count)
      .map(([name, count]) => `${name} fell from ${count} to ${now.counts[name] ?? 0}`),
    removed: Object.keys(before.cases).filter(id => now.cases[id] === undefined),
  };
}

export function percentile(values: readonly number[], share: number): number {
  if (values.length === 0) return 0;
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * share) - 1];
}

const mean = (values: readonly number[]): number => values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
const having = (results: readonly CaseResult[], check: string) => results.filter(result => check in result.checks);
const right = (results: readonly CaseResult[], check: string) => having(results, check).filter(result => result.checks[check]).length;
const speed = (results: readonly CaseResult[]) => {
  const ms = results.map(result => result.ms ?? 0);
  return { p50: percentile(ms, 0.5), p95: percentile(ms, 0.95) };
};
const time = (ms: number): string => ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
const reading = (results: readonly CaseResult[]): string => `~${Math.round(mean(results.map(result => result.tokens ?? 0)))} tokens to read`;
const dollars = (usd: number): string => `$${usd.toFixed(4)}`;

export function summarizeSearch(results: readonly CaseResult[]) {
  const row = (name: string, group: readonly CaseResult[]) => ({
    group: name, cases: group.length, first: right(group, 'first'), top5: right(group, 'top5'),
    mrr10: mean(group.map(result => Number(result.detail?.mrr10))), ndcg10: mean(group.map(result => Number(result.detail?.ndcg10))),
  });
  const answerable = having(results, 'first');
  return [...new Set(answerable.map(result => result.group))].map(name => row(name, answerable.filter(result => result.group === name)))
    .concat(row('all', answerable));
}

/** A model's answers in counts. */
export function summarizeQuestion({ cases, notSaved, earlier, model }: QuestionResult['models'][number]) {
  const fits = cases.filter(result => result.group === 'fits');
  const nothing = cases.filter(result => result.group === 'nothing');
  return {
    model, prompts: cases.length, notSaved: notSaved.length, earlier: earlier.length,
    rightShown: right(fits, 'right'), fits: fits.length, silent: right(nothing, 'right'), nothingFits: nothing.length,
    wrongShown: cases.length - right(cases, 'nothingWrong'), noAnswer: cases.length - right(cases, 'answered'),
    ...speed(cases), usd: cases.reduce((sum, { answered }) => sum + answered.usd, 0),
    usdIsMaximumFor: cases.filter(({ answered }) => answered.usdIsMaximum).length,
  };
}

export function formatReport(mode: Mode, results: readonly CaseResult[], question: QuestionResult | null): string {
  const section = (name: string) => results.filter(result => sectionOf(result.id) === name);
  const [search, timeline, steps, list] = ['search', 'timeline', 'three-steps', 'top-of-mind'].map(section);
  const answerable = having(search, 'first');
  const newest = having(search, 'newest');
  const empty = search.filter(result => result.group === 'nothing-there');
  const leaks = results.filter(result => result.otherProject.length > 0);
  const label = (text: string) => text.padEnd(24);
  const of = (group: readonly CaseResult[], check: string) => `${right(group, check)} of ${having(group, check).length}`;
  const lines = [
    `Claude-Mem retrieval, ${mode === 'quick' ? 'quick mode: keywords only' : 'by meaning and keywords'}`,
    '',
    `${label('Search')}${of(answerable, 'first')} right memory first, ${of(answerable, 'top5')} in the top 5, ${time(speed(search).p50)}, ${reading(answerable)}, $0`,
    `${label('  after a correction')}${of(newest, 'newest')} corrected memory above the old one`,
    `${label('  nothing to find')}${mean(empty.map(result => Number(result.detail?.rows))).toFixed(1)} rows shown on average, over ${empty.length} searches with no right answer`,
    `${label('Timeline')}${of(timeline, 'anchor')} centred on the right memory, ${of(timeline, 'neighbours')} show what came before and after, ${of(timeline, 'order')} in order, ${time(speed(timeline).p50)}, ${reading(timeline)}, $0`,
    `${label('Search, then timeline')}${of(steps, 'reachable')} show the agent everything it needed, ${reading(steps)}, $0`,
    `${label('Top of mind, the list')}${of(list, 'list')} rules and tools on or off the list as they should be, ${of(list, 'order')} in the right place, $0`,
  ];
  if (!question) {
    lines.push(`${label('Top of mind, asking')}not run: it asks a model, which costs money. Add --ask <OpenRouter model>.`);
  } else {
    lines.push('Top of mind, asking a model on every prompt');
    for (const summary of question.models.map(summarizeQuestion)) {
      lines.push(`  ${summary.model}: ${summary.rightShown} of ${summary.fits} right rule shown, ${summary.silent} of ${summary.nothingFits} silent when nothing fits, `
        + `${summary.wrongShown} wrong rule shown, ${summary.noAnswer} no usable answer, ${time(summary.p50)}, ${dollars(summary.usd)}`
        + (summary.usdIsMaximumFor > 0 ? ` (at most: ${summary.usdIsMaximumFor} sent no bill)` : ''));
      if (summary.earlier > 0) lines.push(`    ${summary.earlier} prompts scored from a paid answer to an earlier version of the question (never asked again)`);
      if (summary.notSaved > 0) lines.push(`    ${summary.notSaved} prompts have no saved answer to the question as it is now, and are not counted`);
    }
    lines.push(`  Spent in this run: ${dollars(question.spent)}`);
  }
  lines.push(`${label('Other project')}${leaks.length === 0 ? 'no rows leaked in' : `ROWS LEAKED IN: ${leaks.map(result => `${result.id} (${[...new Set(result.otherProject)].join(', ')})`).join('; ')}`}`);

  const cell = (value: string | number, width: number) => String(value).padStart(width);
  lines.push('', `${'Search in detail'.padEnd(18)}${['cases', 'first', 'top 5', 'MRR@10', 'nDCG@10'].map(name => cell(name, 9)).join('')}`);
  for (const row of summarizeSearch(search)) {
    lines.push(`  ${row.group.padEnd(16)}${[row.cases, row.first, row.top5, row.mrr10.toFixed(3), row.ndcg10.toFixed(3)].map(value => cell(value, 9)).join('')}`);
  }
  const slow = (group: readonly CaseResult[]) => `${time(speed(group).p50)} / ${time(speed(group).p95)}`;
  lines.push(`  Half of the calls within / 95% within: search ${slow(search)}, timeline ${slow(timeline)}`);

  const missed = [...results, ...(question?.models.flatMap(({ model, cases }) => cases.map(result => ({ ...result, id: `${result.id} (${model})` }))) ?? [])]
    .flatMap(result => {
      const wrong = Object.entries(result.checks).filter(([, ok]) => !ok).map(([name]) => name);
      return wrong.length > 0 ? [`  ${result.id}: ${wrong.join(', ')}`] : [];
    });
  if (missed.length > 0) lines.push('', 'Not right:', ...missed);
  return lines.join('\n');
}

export function formatComparison({ gotWorse, gotBetter, dropped, removed }: Comparison): string {
  const lines: string[] = [];
  if (gotBetter.length > 0) lines.push('Got better:', ...gotBetter.map(line => `  ${line}`));
  if (gotWorse.length > 0) lines.push('Got worse:', ...gotWorse.map(line => `  ${line}`));
  if (dropped.length > 0) lines.push('Below the baseline:', ...dropped.map(line => `  ${line}`));
  if (removed.length > 0) lines.push(`No longer in the fixture: ${removed.join(', ')}. Save a new baseline with --update-baseline.`);
  if (lines.length === 0) return 'Same as the baseline.';
  if (dropped.length === 0) lines.push('No score is below the baseline.');
  return lines.join('\n');
}
