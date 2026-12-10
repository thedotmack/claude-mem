// Deterministic measurement for the semantic-injection saturation corpus.
//
// Modes:
//   bun run tests/fixtures/semantic-injection/measure-corpus.ts generate
//     Regenerates corpus.json from the frozen tables below (fixed seeds).
//   bun run tests/fixtures/semantic-injection/measure-corpus.ts
//     Loads corpus.json and prints baseline/gate metrics. Deterministic:
//     ranked lists are frozen in the fixture, nothing is sampled at runtime.
//
// Key/cap selection semantics are frozen in
// docs/architecture/semantic-injection-cluster-cap.md. The reference
// implementations below are kept in this script so the measurement stays
// runnable standalone; gate comparisons use exact rational arithmetic.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface CorpusObservation {
  id: number;
  type: string;
  concepts: string;
  title: string;
  label: string;
}

export interface CorpusPrompt {
  id: string;
  category: 'work' | 'maintenance';
  split: 'dev' | 'holdout';
  text: string;
  goldIds: number[];
  rankedIds: number[];
}

export interface Corpus {
  observations: CorpusObservation[];
  prompts: CorpusPrompt[];
}

export const SEMANTIC_CLUSTER_STOPWORDS = [
  'that', 'this', 'what', 'when', 'where', 'which', 'with', 'from', 'have', 'were',
  'been', 'will', 'would', 'into', 'over', 'under', 'about', 'after', 'before', 'during',
] as const;

export type ClusterKind = 'type-concepts' | 'type-primary-concept' | 'title-prefix';
export const CLUSTER_KINDS: ClusterKind[] = ['type-concepts', 'type-primary-concept', 'title-prefix'];

export function parseObservationConcepts(raw: string | null): string[] {
  if (raw === null || raw.trim() === '') return [];
  const trimmed = raw.trim();
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const value of parsed) {
        if (typeof value !== 'string') continue;
        const item = value.trim();
        if (!item || seen.has(item)) continue;
        seen.add(item);
        out.push(item);
      }
      return out;
    }
    if (typeof parsed === 'string') {
      const item = parsed.trim();
      return item ? [item] : [];
    }
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) return [];
    return [trimmed];
  } catch {
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) return [];
    return [trimmed];
  }
}

export function clusterKeyOf(obs: CorpusObservation, kind: ClusterKind): string {
  if (kind === 'title-prefix') {
    const words = (obs.title ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/)
      .filter(word => word.length >= 4 && !(SEMANTIC_CLUSTER_STOPWORDS as readonly string[]).includes(word))
      .slice(0, 4);
    return words.length ? words.join('-') : `__single_${obs.id}`;
  }
  const concepts = parseObservationConcepts(obs.concepts);
  if (!concepts.length) return `__single_${obs.id}`;
  if (kind === 'type-concepts') return `${obs.type}|${[...concepts].sort().join(',')}`;
  return `${obs.type}|${concepts[0]}`;
}

export function applyClusterCap<T extends CorpusObservation>(
  observations: readonly T[],
  cap: number,
  limit: number,
  kind: ClusterKind,
): T[] {
  if (cap <= 0) return [...observations];
  const kept: T[] = [];
  const skipped: T[] = [];
  const counts = new Map<string, number>();
  for (const obs of observations) {
    if (kept.length >= limit) break;
    const key = clusterKeyOf(obs, kind);
    const count = counts.get(key) ?? 0;
    if (obs.type === 'decision') {
      counts.set(key, count + 1);
      kept.push(obs);
    } else if (count < cap) {
      counts.set(key, count + 1);
      kept.push(obs);
    } else {
      skipped.push(obs);
    }
  }
  for (const obs of skipped) {
    if (kept.length >= limit) break;
    kept.push(obs);
  }
  return kept;
}

interface PromptMetrics {
  saturatedByKind: Record<ClusterKind, boolean>;
  recall: number;
  metaShare: number;
}

function topKClusterShare(items: CorpusObservation[], kind: ClusterKind): number {
  const counts = new Map<string, number>();
  let largest = 0;
  for (const item of items) {
    const count = (counts.get(clusterKeyOf(item, kind)) ?? 0) + 1;
    counts.set(clusterKeyOf(item, kind), count);
    largest = Math.max(largest, count);
  }
  return items.length ? largest / items.length : 0;
}

function evaluateTopK(
  byId: Map<number, CorpusObservation>,
  prompt: CorpusPrompt,
  topItems: CorpusObservation[],
): PromptMetrics {
  const saturatedByKind = {} as Record<ClusterKind, boolean>;
  for (const kind of CLUSTER_KINDS) {
    saturatedByKind[kind] = topItems.length > 0 && topKClusterShare(topItems, kind) >= 0.6;
  }
  const gold = new Set(prompt.goldIds);
  const hits = topItems.filter(item => gold.has(item.id)).length;
  const recall = prompt.goldIds.length ? hits / prompt.goldIds.length : 0;
  const metaShare = topItems.length
    ? topItems.filter(item => item.label.startsWith('audit:')).length / topItems.length
    : 0;
  void byId;
  return { saturatedByKind, recall, metaShare };
}

function windowFor(prompt: CorpusPrompt, limit: number): number[] {
  return prompt.rankedIds.slice(0, Math.min(limit * 3, 20));
}

function selectBaseline(windowIds: number[], limit: number): number[] {
  return windowIds.slice(0, limit);
}

function selectCapped(
  byId: Map<number, CorpusObservation>,
  windowIds: number[],
  limit: number,
  cap: number,
  kind: ClusterKind,
): CorpusObservation[] {
  return applyClusterCap(windowIds.map(id => byId.get(id)!), cap, limit, kind);
}

function mean(values: number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function dispersion(values: number[]): string {
  if (!values.length) return 'n/a';
  return `min=${Math.min(...values).toFixed(3)} median=${median(values).toFixed(3)} max=${Math.max(...values).toFixed(3)}`;
}

// Exact rational arithmetic for gate comparisons: several corpus metrics
// land exactly on the frozen thresholds (1/20, 1/10), where binary floating
// point summation can flip a comparison by one ulp.
interface Rat { n: bigint; d: bigint }

function ratGcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) { const r = x % y; x = y; y = r; }
  return x === 0n ? 1n : x;
}

function makeRat(n: bigint, d: bigint): Rat {
  if (d === 0n) throw new Error('rational with zero denominator');
  const g = ratGcd(n, d);
  let nn = n / g;
  let dd = d / g;
  if (dd < 0n) { nn = -nn; dd = -dd; }
  return { n: nn, d: dd };
}

function ratAdd(a: Rat, b: Rat): Rat {
  return makeRat(a.n * b.d + b.n * a.d, a.d * b.d);
}

function ratSub(a: Rat, b: Rat): Rat {
  return makeRat(a.n * b.d - b.n * a.d, a.d * b.d);
}

function ratCmp(a: Rat, b: Rat): number {
  const left = a.n * b.d;
  const right = b.n * a.d;
  return left < right ? -1 : left > right ? 1 : 0;
}

function ratToNumber(a: Rat): number {
  return Number(a.n) / Number(a.d);
}

function ratMean(parts: Rat[]): Rat {
  if (!parts.length) return makeRat(0n, 1n);
  let sum = makeRat(0n, 1n);
  for (const part of parts) sum = ratAdd(sum, part);
  return makeRat(sum.n, sum.d * BigInt(parts.length));
}

function largestClusterCount(items: CorpusObservation[], kind: ClusterKind): number {
  const counts = new Map<string, number>();
  let largest = 0;
  for (const item of items) {
    const count = (counts.get(clusterKeyOf(item, kind)) ?? 0) + 1;
    counts.set(clusterKeyOf(item, kind), count);
    largest = Math.max(largest, count);
  }
  return largest;
}

function saturationCount(
  byId: Map<number, CorpusObservation>,
  prompts: CorpusPrompt[],
  limit: number,
  kind: ClusterKind,
  cap: number,
): number {
  let saturated = 0;
  for (const prompt of prompts) {
    const windowIds = windowFor(prompt, limit);
    const items = cap > 0
      ? selectCapped(byId, windowIds, limit, cap, kind)
      : windowIds.slice(0, limit).map(id => byId.get(id)!);
    if (items.length && largestClusterCount(items, kind) * 5 >= items.length * 3) saturated += 1;
  }
  return saturated;
}

function exactRecallMean(
  byId: Map<number, CorpusObservation>,
  prompts: CorpusPrompt[],
  limit: number,
  cap: number,
  kind: ClusterKind,
): Rat {
  return ratMean(prompts.map(prompt => {
    const windowIds = windowFor(prompt, limit);
    const items = cap > 0
      ? selectCapped(byId, windowIds, limit, cap, kind)
      : windowIds.slice(0, limit).map(id => byId.get(id)!);
    const gold = new Set(prompt.goldIds);
    const hits = items.filter(item => gold.has(item.id)).length;
    return prompt.goldIds.length ? makeRat(BigInt(hits), BigInt(prompt.goldIds.length)) : makeRat(0n, 1n);
  }));
}

function exactMetaMean(
  byId: Map<number, CorpusObservation>,
  prompts: CorpusPrompt[],
  limit: number,
  cap: number,
  kind: ClusterKind,
): Rat {
  return ratMean(prompts.map(prompt => {
    const windowIds = windowFor(prompt, limit);
    const items = cap > 0
      ? selectCapped(byId, windowIds, limit, cap, kind)
      : windowIds.slice(0, limit).map(id => byId.get(id)!);
    const meta = items.filter(item => item.label.startsWith('audit:')).length;
    return items.length ? makeRat(BigInt(meta), BigInt(items.length)) : makeRat(0n, 1n);
  }));
}

export interface GateResult {
  kind: ClusterKind;
  cap: number;
  baselineSaturationWork: number;
  cappedSaturationWork: number;
  relativeReduction: number;
  businessRecall5Baseline: number;
  businessRecall5Capped: number;
  maintenanceRecall5Baseline: number;
  maintenanceRecall5Capped: number;
  metaComposition5Baseline: number;
  metaComposition5Capped: number;
  businessRecall10Drop: number;
  pass: boolean;
  failures: string[];
}

function saturationRate(
  byId: Map<number, CorpusObservation>,
  prompts: CorpusPrompt[],
  limit: number,
  kind: ClusterKind,
  cap: number,
): number {
  if (!prompts.length) return 0;
  let saturated = 0;
  for (const prompt of prompts) {
    const windowIds = windowFor(prompt, limit);
    const items = cap > 0
      ? selectCapped(byId, windowIds, limit, cap, kind)
      : windowIds.slice(0, limit).map(id => byId.get(id)!);
    if (topKClusterShare(items, kind) >= 0.6) saturated += 1;
  }
  return saturated / prompts.length;
}

function recallMean(
  byId: Map<number, CorpusObservation>,
  prompts: CorpusPrompt[],
  limit: number,
  cap: number,
  kind: ClusterKind,
): number {
  return mean(prompts.map(prompt => {
    const windowIds = windowFor(prompt, limit);
    const items = cap > 0
      ? selectCapped(byId, windowIds, limit, cap, kind)
      : windowIds.slice(0, limit).map(id => byId.get(id)!);
    return evaluateTopK(byId, prompt, items).recall;
  }));
}

function metaMean(
  byId: Map<number, CorpusObservation>,
  prompts: CorpusPrompt[],
  limit: number,
  cap: number,
  kind: ClusterKind,
): number {
  return mean(prompts.map(prompt => {
    const windowIds = windowFor(prompt, limit);
    const items = cap > 0
      ? selectCapped(byId, windowIds, limit, cap, kind)
      : windowIds.slice(0, limit).map(id => byId.get(id)!);
    return evaluateTopK(byId, prompt, items).metaShare;
  }));
}

export function evaluateGate(corpus: Corpus, split: 'dev' | 'holdout', kind: ClusterKind, cap: number): GateResult {
  const byId = new Map(corpus.observations.map(obs => [obs.id, obs]));
  const work = corpus.prompts.filter(p => p.split === split && p.category === 'work');
  const maintenance = corpus.prompts.filter(p => p.split === split && p.category === 'maintenance');
  const baseCount = saturationCount(byId, work, 5, kind, 0);
  const cappedCount = saturationCount(byId, work, 5, kind, cap);
  const total = work.length;
  const failures: string[] = [];
  if (total === 0 || baseCount * 4 < total) {
    failures.push(`(i) baseline saturation ${total ? (baseCount / total).toFixed(3) : '0.000'} < 0.25`);
  }
  if (baseCount > 0 && cappedCount * 2 > baseCount) {
    failures.push(`(ii) relative reduction ${((baseCount - cappedCount) / baseCount).toFixed(3)} < 0.50`);
  }
  const bizBase = exactRecallMean(byId, work, 5, 0, kind);
  const bizCapped = exactRecallMean(byId, work, 5, cap, kind);
  if (ratCmp(ratSub(bizBase, bizCapped), makeRat(1n, 20n)) > 0) {
    failures.push(`(iii) business recall@5 drop ${ratToNumber(ratSub(bizBase, bizCapped)).toFixed(3)} > 0.05`);
  }
  const maintBase = exactRecallMean(byId, maintenance, 5, 0, kind);
  const maintCapped = exactRecallMean(byId, maintenance, 5, cap, kind);
  if (ratCmp(ratSub(maintBase, maintCapped), makeRat(1n, 20n)) > 0) {
    failures.push(`(iv) maintenance recall@5 drop ${ratToNumber(ratSub(maintBase, maintCapped)).toFixed(3)} > 0.05`);
  }
  const metaBase = exactMetaMean(byId, maintenance, 5, 0, kind);
  const metaCapped = exactMetaMean(byId, maintenance, 5, cap, kind);
  if (ratCmp(ratSub(metaBase, metaCapped), makeRat(1n, 10n)) > 0) {
    failures.push(`(v) meta composition@5 drop ${ratToNumber(ratSub(metaBase, metaCapped)).toFixed(3)} > 0.10`);
  }
  const biz10Base = exactRecallMean(byId, work, 10, 0, kind);
  const biz10Capped = exactRecallMean(byId, work, 10, cap, kind);
  return {
    kind,
    cap,
    baselineSaturationWork: total ? baseCount / total : 0,
    cappedSaturationWork: total ? cappedCount / total : 0,
    relativeReduction: baseCount > 0 ? (baseCount - cappedCount) / baseCount : 0,
    businessRecall5Baseline: ratToNumber(bizBase),
    businessRecall5Capped: ratToNumber(bizCapped),
    maintenanceRecall5Baseline: ratToNumber(maintBase),
    maintenanceRecall5Capped: ratToNumber(maintCapped),
    metaComposition5Baseline: ratToNumber(metaBase),
    metaComposition5Capped: ratToNumber(metaCapped),
    businessRecall10Drop: ratToNumber(ratSub(biz10Base, biz10Capped)),
    pass: failures.length === 0,
    failures,
  };
}

// Frozen dev selection: among 3 keys x caps {1, 2}, the largest dev
// saturation reduction subject to exact floors (iii)-(v); tie-breaks in
// order: higher business recall@5, key order title-prefix >
// type-primary-concept > type-concepts, then lower cap.
export function selectRetainedConfig(corpus: Corpus): { kind: ClusterKind; cap: number } {
  const byId = new Map(corpus.observations.map(obs => [obs.id, obs]));
  const work = corpus.prompts.filter(p => p.split === 'dev' && p.category === 'work');
  const maintenance = corpus.prompts.filter(p => p.split === 'dev' && p.category === 'maintenance');
  const keyOrder: ClusterKind[] = ['title-prefix', 'type-primary-concept', 'type-concepts'];
  interface Candidate { kind: ClusterKind; cap: number; reduction: Rat; bizRecall: Rat }
  const candidates: Candidate[] = [];
  for (const kind of CLUSTER_KINDS) {
    const baseCount = saturationCount(byId, work, 5, kind, 0);
    for (const cap of [1, 2]) {
      const bizBase = exactRecallMean(byId, work, 5, 0, kind);
      const bizCapped = exactRecallMean(byId, work, 5, cap, kind);
      if (ratCmp(ratSub(bizBase, bizCapped), makeRat(1n, 20n)) > 0) continue;
      const maintBase = exactRecallMean(byId, maintenance, 5, 0, kind);
      const maintCapped = exactRecallMean(byId, maintenance, 5, cap, kind);
      if (ratCmp(ratSub(maintBase, maintCapped), makeRat(1n, 20n)) > 0) continue;
      const metaBase = exactMetaMean(byId, maintenance, 5, 0, kind);
      const metaCapped = exactMetaMean(byId, maintenance, 5, cap, kind);
      if (ratCmp(ratSub(metaBase, metaCapped), makeRat(1n, 10n)) > 0) continue;
      const cappedCount = saturationCount(byId, work, 5, kind, cap);
      const reduction = baseCount > 0
        ? makeRat(BigInt(baseCount - cappedCount), BigInt(baseCount))
        : makeRat(0n, 1n);
      candidates.push({ kind, cap, reduction, bizRecall: bizCapped });
    }
  }
  if (!candidates.length) throw new Error('no dev candidate satisfies floors (iii)-(v)');
  candidates.sort((a, b) => {
    const byReduction = ratCmp(b.reduction, a.reduction);
    if (byReduction !== 0) return byReduction;
    const byRecall = ratCmp(b.bizRecall, a.bizRecall);
    if (byRecall !== 0) return byRecall;
    const byKey = keyOrder.indexOf(a.kind) - keyOrder.indexOf(b.kind);
    if (byKey !== 0) return byKey;
    return a.cap - b.cap;
  });
  return { kind: candidates[0].kind, cap: candidates[0].cap };
}

function printReport(corpus: Corpus): void {
  const byId = new Map(corpus.observations.map(obs => [obs.id, obs]));
  for (const split of ['dev', 'holdout'] as const) {
    const work = corpus.prompts.filter(p => p.split === split && p.category === 'work');
    const maintenance = corpus.prompts.filter(p => p.split === split && p.category === 'maintenance');
    console.log(`\n== split=${split} work=${work.length} maintenance=${maintenance.length} ==`);
    for (const limit of [5, 10, 20]) {
      for (const kind of CLUSTER_KINDS) {
        const sat = saturationRate(byId, work, limit, kind, 0);
        console.log(`baseline limit=${limit} key=${kind} saturation(work)=${sat.toFixed(3)}`);
      }
      const bizRecalls = work.map(p => evaluateTopK(byId, p, windowFor(p, limit).slice(0, limit).map(id => byId.get(id)!)).recall);
      const maintRecalls = maintenance.map(p => evaluateTopK(byId, p, windowFor(p, limit).slice(0, limit).map(id => byId.get(id)!)).recall);
      const metaShares = maintenance.map(p => evaluateTopK(byId, p, windowFor(p, limit).slice(0, limit).map(id => byId.get(id)!)).metaShare);
      console.log(`baseline limit=${limit} business recall=${mean(bizRecalls).toFixed(3)} (${dispersion(bizRecalls)})`);
      console.log(`baseline limit=${limit} maintenance recall=${mean(maintRecalls).toFixed(3)} (${dispersion(maintRecalls)})`);
      console.log(`baseline limit=${limit} meta composition(maintenance)=${mean(metaShares).toFixed(3)} (${dispersion(metaShares)})`);
    }
    for (const kind of CLUSTER_KINDS) {
      for (const cap of [1, 2]) {
        const result = evaluateGate(corpus, split, kind, cap);
        const verdict = result.pass ? 'PASS' : `FAIL ${result.failures.join('; ')}`;
        const flag10 = result.businessRecall10Drop > 0.05 ? ` recall@10 drop=${result.businessRecall10Drop.toFixed(3)} FLAG` : '';
        console.log(
          `gate split=${split} key=${kind} cap=${cap} sat ${result.baselineSaturationWork.toFixed(3)}->${result.cappedSaturationWork.toFixed(3)}`
          + ` rel=${result.relativeReduction.toFixed(3)} biz5 ${result.businessRecall5Baseline.toFixed(3)}->${result.businessRecall5Capped.toFixed(3)}`
          + ` maint5 ${result.maintenanceRecall5Baseline.toFixed(3)}->${result.maintenanceRecall5Capped.toFixed(3)}`
          + ` meta5 ${result.metaComposition5Baseline.toFixed(3)}->${result.metaComposition5Capped.toFixed(3)}${flag10} ${verdict}`,
        );
      }
    }
  }
  const retained = selectRetainedConfig(corpus);
  console.log(`\nretained key=${retained.kind} cap=${retained.cap} (dev selection, exact)`);
  const holdout = evaluateGate(corpus, 'holdout', retained.kind, retained.cap);
  console.log(`holdout retained verdict: ${holdout.pass ? 'PASS' : `FAIL ${holdout.failures.join('; ')}`}`);
  for (const split of ['dev', 'holdout'] as const) {
    const work = corpus.prompts.filter(p => p.split === split && p.category === 'work');
    const maintenance = corpus.prompts.filter(p => p.split === split && p.category === 'maintenance');
    for (const limit of [5, 10, 20]) {
      const cappedMetrics = (prompts: CorpusPrompt[]) => prompts.map(prompt => evaluateTopK(
        byId,
        prompt,
        selectCapped(byId, windowFor(prompt, limit), limit, retained.cap, retained.kind),
      ));
      const biz = cappedMetrics(work);
      const maint = cappedMetrics(maintenance);
      console.log(`capped-retained split=${split} limit=${limit} business recall=${mean(biz.map(m => m.recall)).toFixed(3)} (${dispersion(biz.map(m => m.recall))})`);
      console.log(`capped-retained split=${split} limit=${limit} maintenance recall=${mean(maint.map(m => m.recall)).toFixed(3)} (${dispersion(maint.map(m => m.recall))})`);
      console.log(`capped-retained split=${split} limit=${limit} meta composition(maintenance)=${mean(maint.map(m => m.metaShare)).toFixed(3)} (${dispersion(maint.map(m => m.metaShare))})`);
    }
  }

}

// --- Frozen corpus generation (spec: docs/architecture/semantic-injection-cluster-cap.md) ---

const AUDIT_FAMILIES: Array<{ name: string; phrase: string; base: string[]; titles: string[] }> = [
  {
    name: 'memory-config', phrase: 'memory configuration reload', base: ['how-it-works', 'gotcha'],
    titles: [
      'Memory configuration worker reloads settings cache',
      'Memory configuration worker reloads schemas nightly',
      'Settings file watcher invalidates cached config',
      'Worker startup merges layered memory preferences',
      'Configuration reload race drops pending updates',
    ],
  },
  {
    name: 'memory-benchmark', phrase: 'memory benchmark suite', base: ['why-it-exists', 'pattern'],
    titles: [
      'Memory benchmark suite measures retrieval latency percentiles',
      'Memory benchmark suite measures indexing throughput nightly',
      'Benchmark harness compares embedding models weekly',
      'Retrieval latency percentiles regress after compaction',
      'Throughput measurements guide chunk sizing choices',
    ],
  },
  {
    name: 'memory-verification', phrase: 'memory verification sweep', base: ['how-it-works', 'pattern'],
    titles: [
      'Memory verification sweep checks observation integrity rules',
      'Memory verification sweep checks session linkage rules',
      'Integrity audit finds orphaned observation rows daily',
      'Session linkage checker flags dangling references nightly',
      'Verification ruleset catches corrupted concept lists',
    ],
  },
  {
    name: 'memory-consolidation', phrase: 'memory consolidation pass', base: ['how-it-works', 'why-it-exists'],
    titles: [
      'Memory consolidation pass merges duplicate observations nightly',
      'Memory consolidation pass merges stale session summaries',
      'Duplicate detection merges near identical narratives',
      'Stale summary cleanup keeps newest session record',
      'Consolidation scheduler throttles background compaction work',
    ],
  },
  {
    name: 'memory-settings', phrase: 'memory settings defaults', base: ['gotcha', 'pattern'],
    titles: [
      'Memory settings defaults override environment values silently',
      'Memory settings defaults override file values nightly',
      'Environment override precedence surprises hosted deployments',
      'Settings precedence order confuses self hosted workers',
      'Default value drift breaks boolean flag parsing',
    ],
  },
  {
    name: 'memory-audit', phrase: 'memory audit report', base: ['why-it-exists', 'gotcha'],
    titles: [
      'Memory audit report lists unused observation types weekly',
      'Memory audit report lists stale concept tags monthly',
      'Unused type inventory shrinks active mode vocabulary',
      'Stale tag cleanup shortens injected context lists',
      'Audit findings feed next consolidation planning cycle',
    ],
  },
];

const BUSINESS_TOPICS: Array<{ name: string; phrase: string; titles: string[] }> = [
  {
    name: 'auth-session', phrase: 'session token refresh',
    titles: [
      'Session token refresh rotates credentials safely',
      'Login redirect loop breaks mobile browser flows',
      'OAuth callback state validation prevents fixation',
      'Session cookie flags harden admin panel access',
      'Token expiry window complicates silent refresh renewal',
      'Adopt short lived session tokens for workers',
    ],
  },
  {
    name: 'billing-retry', phrase: 'payment retry handling',
    titles: [
      'Payment retry backoff spreads provider load evenly',
      'Double charge incident traced to webhook retries',
      'Invoice generation runs after subscription renewal',
      'Retry budget caps provider failures per tenant',
      'Webhook signature check rejects replayed events',
      'Keep idempotent payment keys for every retry',
    ],
  },
  {
    name: 'parser-stream', phrase: 'streaming parser behavior',
    titles: [
      'Streaming parser handles partial unicode sequences',
      'Parser drops trailing field on empty lines',
      'Token scanner recognizes quoted escape sequences',
      'Malformed header row shifts column mapping',
      'Parser throughput improves with buffered readers',
      'Freeze record separator handling for imports',
    ],
  },
  {
    name: 'cache-eviction', phrase: 'cache eviction policy',
    titles: [
      'Cache eviction policy favors hot tenant entries',
      'TTL jitter prevents synchronized cache expiration',
      'Negative caching absorbs repeated lookup misses',
      'Cache stampede follows deploy restart storms',
      'Eviction watermark keeps directory index warm',
      'Bound cache growth per project namespace',
    ],
  },
  {
    name: 'queue-backpressure', phrase: 'queue backpressure handling',
    titles: [
      'Queue depth signals overload to producers early',
      'Backpressure pauses ingestion during index rebuilds',
      'Worker pool drains jobs in submission order',
      'Dead letter queue isolates poisoned messages',
      'Batch window trades latency for throughput gains',
      'Prefer bounded queues over unbounded buffers',
    ],
  },
  {
    name: 'deploy-rollout', phrase: 'deployment rollout gating',
    titles: [
      'Rollout gate pauses when error budget burns fast',
      'Canary cohort receives new worker build first',
      'Rollback trigger fires on latency regression',
      'Migration lock serializes schema change steps',
      'Health probe gates traffic during version swaps',
      'Ship config changes behind rollout flags',
    ],
  },
  {
    name: 'settings-loader', phrase: 'settings loader caching',
    titles: [
      'Settings loader caches parsed configuration layers',
      'Loader reload debounce coalesces rapid file edits',
      'Layered defaults merge in documented precedence order',
      'Config snapshot lets workers read without IO',
      'Invalid value fallback keeps last known settings',
      'Settings schema check rejects unknown keys early',
    ],
  },
];

const BUSINESS_TYPES = ['discovery', 'bugfix', 'feature', 'change', 'discovery', 'decision'] as const;
const BUSINESS_CONCEPTS: string[][] = [
  ['how-it-works'],
  ['how-it-works', 'gotcha'],
  ['problem-solution'],
  ['how-it-works', 'pattern'],
  ['why-it-exists'],
  ['how-it-works'],
];

const WORK_TEMPLATES = [
  'How does {phrase} handle configuration settings cache behavior in the worker process today?',
  'Why does {phrase} memory of past settings affect current request handling under load?',
  'What changed in {phrase} settings handling and how does the worker reload cached config?',
  'Which settings does {phrase} read from memory at startup versus per request in the worker?',
  'How should {phrase} react when cached configuration values expire during peak traffic?',
  'Did {phrase} verification of settings defaults change how the worker merges layered config?',
  'What does the {phrase} audit trail show about repeated configuration reload failures lately?',
  'How does {phrase} consolidation of stale settings entries affect worker startup latency now?',
];

const MAINTENANCE_TEMPLATES = [
  'Why did the {phrase} behave oddly during the last worker restart cycle overnight?',
  'How does the {phrase} process work in the memory system and why did it change recently?',
  'What does the latest {phrase} report say about stale entries accumulating in storage?',
  'When the {phrase} runs, which observations does it skip and how are skips counted?',
];

// Frozen ranked-list patterns over pools; counts asserted at generation time.
const WORK_PATTERNS = [
  'PPGPSGPFGS' + 'PFGSFGGFFF',
  'PGPGPSGPF' + 'SFGPFGSGFF' + 'F',
  'GPPSPGFPGSFGPFFGSFFG',
];
const MAINTENANCE_PATTERNS = [
  'PPFPSPFPS' + 'FFFSFFFFFFF',
  'PFPPSFPSP' + 'FFFSFFFFFFF',
  'FPPSPPFSPS' + 'FFFFFFFFFF',
];

function rotate<T>(items: T[], offset: number): T[] {
  if (!items.length) return [];
  const start = ((offset % items.length) + items.length) % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}

function takeRotate<T>(items: T[], count: number, offset: number): T[] {
  return rotate(items, offset).slice(0, count);
}

function buildObservations(): CorpusObservation[] {
  const observations: CorpusObservation[] = [];
  let nextId = 1;
  const conceptPool = ['how-it-works', 'why-it-exists', 'gotcha', 'pattern'];
  for (const family of AUDIT_FAMILIES) {
    family.titles.forEach((title, index) => {
      let concepts: string[];
      if (index === 0) concepts = [...family.base];
      else if (index === 1) concepts = family.base.slice(0, -1);
      else if (index === 2) concepts = [...family.base, conceptPool[(conceptPool.indexOf(family.base[0]) + 2) % conceptPool.length]];
      else if (index === 3) concepts = [...family.base].reverse();
      else concepts = family.base.slice(1);
      observations.push({
        id: nextId++,
        type: index === 2 ? 'change' : 'discovery',
        concepts: JSON.stringify(concepts),
        title,
        label: `audit:${family.name}`,
      });
    });
  }
  for (const topic of BUSINESS_TOPICS) {
    topic.titles.forEach((title, index) => {
      const isDecisionOwner = topic.name !== 'settings-loader';
      observations.push({
        id: nextId++,
        type: isDecisionOwner ? BUSINESS_TYPES[index] : (index === 5 ? 'discovery' : BUSINESS_TYPES[index]),
        concepts: JSON.stringify(BUSINESS_CONCEPTS[index]),
        title,
        label: `business:${topic.name}`,
      });
    });
  }
  return observations;
}

function assertPattern(pattern: string, expected: Record<string, number>, label: string): void {
  const counts: Record<string, number> = {};
  for (const ch of pattern) counts[ch] = (counts[ch] ?? 0) + 1;
  for (const [ch, count] of Object.entries(expected)) {
    if (counts[ch] !== count) throw new Error(`pattern ${label}: pool ${ch} count ${counts[ch] ?? 0} != ${count}`);
  }
  if (pattern.length !== 20) throw new Error(`pattern ${label}: length ${pattern.length} != 20`);
}

function drawFrom(pattern: string, pools: Record<string, number[]>): number[] {
  const cursors: Record<string, number> = {};
  const out: number[] = [];
  for (const ch of pattern) {
    const pool = pools[ch];
    const cursor = cursors[ch] ?? 0;
    if (!pool || cursor >= pool.length) throw new Error(`pool ${ch} exhausted at ${cursor}`);
    cursors[ch] = cursor + 1;
    out.push(pool[cursor]);
  }
  return out;
}

export function generateCorpus(): Corpus {
  const observations = buildObservations();
  const byLabel = new Map<string, CorpusObservation[]>();
  for (const obs of observations) {
    const list = byLabel.get(obs.label) ?? [];
    list.push(obs);
    byLabel.set(obs.label, list);
  }
  const auditsByFamily = AUDIT_FAMILIES.map(family => byLabel.get(`audit:${family.name}`) ?? []);
  const businessByTopic = BUSINESS_TOPICS.map(topic => byLabel.get(`business:${topic.name}`) ?? []);
  const allBusiness = observations.filter(obs => obs.label.startsWith('business:'));
  const decisions = observations.filter(obs => obs.type === 'decision').length;
  if (observations.length !== 72) throw new Error(`observation count ${observations.length} != 72`);
  if (decisions !== 6) throw new Error(`decision count ${decisions} != 6`);
  for (const pattern of WORK_PATTERNS) assertPattern(pattern, { P: 5, S: 3, G: 6, F: 6 }, 'work');
  for (const pattern of MAINTENANCE_PATTERNS) assertPattern(pattern, { P: 5, S: 3, F: 12 }, 'maintenance');

  const prompts: CorpusPrompt[] = [];
  // Per-split counters: topic/family/pattern rotation must not be confounded
  // with the split itself (a global index parity split would bind dev to even
  // families and holdout to odd ones).
  const splitOffsets = {
    dev: { topic: 0, family: 0, pattern: 0, seed: 20261210 },
    holdout: { topic: 2, family: 2, pattern: 1, seed: 20261211 },
  } as const;
  let workSequence = 0;
  for (const split of ['dev', 'holdout'] as const) {
    const offset = splitOffsets[split];
    for (let k = 0; k < 24; k += 1) {
      workSequence += 1;
      const topicIndex = (k + offset.topic) % BUSINESS_TOPICS.length;
      const topic = BUSINESS_TOPICS[topicIndex];
      const template = WORK_TEMPLATES[(k + offset.pattern) % WORK_TEMPLATES.length];
      const gold = businessByTopic[topicIndex];
      const primeFamily = auditsByFamily[(k + offset.family) % AUDIT_FAMILIES.length];
      const secondaryFamily = auditsByFamily[(k + offset.family + 1) % AUDIT_FAMILIES.length];
      const fillerSource = allBusiness.filter(obs => obs.label !== `business:${topic.name}`);
      const pattern = WORK_PATTERNS[(k + offset.pattern) % WORK_PATTERNS.length];
      const rankedIds = drawFrom(pattern, {
        P: primeFamily.map(obs => obs.id),
        S: takeRotate(secondaryFamily.map(obs => obs.id), 3, k),
        G: gold.map(obs => obs.id),
        F: takeRotate(fillerSource.map(obs => obs.id), 6, k * 3),
      });
      prompts.push({
        id: `work-${String(workSequence).padStart(2, '0')}`,
        category: 'work',
        split,
        text: template.replace('{phrase}', topic.phrase),
        goldIds: gold.map(obs => obs.id),
        rankedIds,
      });
    }
  }

  let maintenanceSequence = 0;
  for (const split of ['dev', 'holdout'] as const) {
    const offset = splitOffsets[split];
    for (let k = 0; k < 12; k += 1) {
      maintenanceSequence += 1;
      const familyIndex = (Math.floor(k / 2) + offset.family) % AUDIT_FAMILIES.length;
      const family = AUDIT_FAMILIES[familyIndex];
      const template = MAINTENANCE_TEMPLATES[k % MAINTENANCE_TEMPLATES.length];
      const gold = auditsByFamily[familyIndex];
      const secondaryFamily = auditsByFamily[(familyIndex + 1) % AUDIT_FAMILIES.length];
      const pattern = MAINTENANCE_PATTERNS[(k + offset.pattern) % MAINTENANCE_PATTERNS.length];
      const rankedIds = drawFrom(pattern, {
        P: gold.map(obs => obs.id),
        S: takeRotate(secondaryFamily.map(obs => obs.id), 3, k),
        F: takeRotate(allBusiness.map(obs => obs.id), 12, k * 5),
      });
      prompts.push({
        id: `maint-${String(maintenanceSequence).padStart(2, '0')}`,
        category: 'maintenance',
        split,
        text: template.replace('{phrase}', family.phrase),
        goldIds: gold.map(obs => obs.id),
        rankedIds,
      });
    }
  }

  for (const prompt of prompts) {
    if (prompt.text.length < 20) throw new Error(`prompt ${prompt.id} shorter than 20 chars`);
    if (new Set(prompt.rankedIds).size !== 20) throw new Error(`prompt ${prompt.id} ranked list is not 20 distinct ids`);
    for (const goldId of prompt.goldIds) {
      if (!prompt.rankedIds.includes(goldId)) throw new Error(`prompt ${prompt.id} gold ${goldId} outside window`);
    }
    void selectBaseline;
  }
  return { observations, prompts };
}

const here = dirname(fileURLToPath(import.meta.url));
const corpusPath = join(here, 'corpus.json');

if (import.meta.main) {
  if (process.argv.includes('generate')) {
    const corpus = generateCorpus();
    writeFileSync(corpusPath, `${JSON.stringify(corpus, null, 2)}\n`);
    console.log(`wrote ${corpusPath}: ${corpus.observations.length} observations, ${corpus.prompts.length} prompts`);
  } else {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    const byId = new Map(corpus.observations.map(obs => [obs.id, obs]));
    for (const prompt of corpus.prompts) {
      if (new Set(prompt.rankedIds).size !== 20) throw new Error(`prompt ${prompt.id} ranked list is not 20 distinct ids`);
      for (const goldId of prompt.goldIds) {
        if (!prompt.rankedIds.includes(goldId)) throw new Error(`prompt ${prompt.id} gold ${goldId} outside window`);
        if (!byId.has(goldId)) throw new Error(`prompt ${prompt.id} gold ${goldId} unknown`);
      }
    }
    printReport(corpus);
  }
}
