/**
 * Two-tier smart rule injection for SessionStart (Layer 1) and per-prompt hooks (Layer 2).
 *
 * Layer 1 (static, SessionStart):
 *   Injects standing rules (`everywhere` and matching `project` rules without a `when` trigger)
 *   once at session start. Prefix stays stable across turns so prompt caching is preserved.
 *
 * Layer 2 (dynamic, UserPromptSubmit / PreInvocation / OMP before_agent_start):
 *   Matches `situation` rules, `when`-triggered rules, and any rules overflowed from Layer 1
 *   against the current user prompt using fast bilingual (CJK + Latin) anchor/n-gram scoring,
 *   deduplicated per session so a triggered rule is injected once when it becomes relevant.
 */
import { createHash } from 'node:crypto';
import { filePatterns, ruleActionKey } from '../work-view/rule-files.mjs';
import { matchesRuleFile, ruleFiles, type RuleFileContext } from './RuleFileMatcher.js';
import type { Database } from 'bun:sqlite';
import { buildRules, MY_RULES_LIST, type SavedRule } from '../work-view/my-rules.mjs';
import { readWorkStateRows, reduceWorkState } from '../work-view/work-state-reduce.mjs';

export type RulesInjectMode = 'smart' | 'file' | 'off';

export const DEFAULT_STATIC_RULES_MAX_CHARS = 2500;
export const DEFAULT_STATIC_RULES_MAX_COUNT = 15;
export const DEFAULT_DYNAMIC_RULES_LIMIT = 3;
export const DEFAULT_DYNAMIC_RULES_MIN_SCORE = 0.22;

const DAY_MS = 86_400_000;
const SET_BY_ORDER: Record<string, number> = { owner: 0, approved: 1, learned: 2 };

const CJK_RUN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
const LATIN_TOKEN_RE = /[a-z0-9][a-z0-9._+-]*/g;

const CJK_STOP_CHARS = new Set([
  ...'的了是在和与及要不把给用按只先再从对为到也都有就这那会让时中里上下来去并或而被将很更最请帮我你他她它吗呢吧啊呀哦么可以能',
]);
const CJK_STOP_BIGRAMS = new Set([
  '的时候', '时要', '的是', '不是', '可以', '需要', '进行', '一个', '一些', '这个', '那个', '我们', '你们',
  '他们', '自己', '什么', '怎么', '如何', '为什么', '因为', '所以', '如果', '但是', '然后', '或者', '以及',
  '并且', '已经', '还是', '一下', '一起', '不要', '不能', '必须', '应该', '尽量', '直接', '先看', '帮我',
]);
const LATIN_STOP_WORDS = new Set([
  'the', 'a', 'an', 'to', 'of', 'in', 'on', 'for', 'with', 'by', 'is', 'are', 'be', 'it', 'this', 'that',
  'when', 'then', 'and', 'or', 'not', 'do', 'does', 'did', 'can', 'could', 'should', 'would', 'will',
  'always', 'never', 'use', 'make', 'get', 'set', 'run', 'you', 'your', 'my', 'me', 'we', 'our', 'please',
  'help', 'want', 'need', 'have', 'has', 'had', 'from', 'into', 'about', 'only', 'just', 'like', 'also',
]);

export function parseRulesInjectMode(raw: unknown): RulesInjectMode {
  const value = String(raw ?? 'smart').trim().toLowerCase();
  if (value === 'off' || value === 'false' || value === '0' || value === 'none') return 'off';
  if (value === 'file' || value === 'legacy') return 'file';
  return 'smart';
}

function ruleStrength(rule: SavedRule, now: number): number {
  const latest = Date.parse(rule.latestAt ?? '');
  const daysAgo = Number.isFinite(latest) ? Math.max(0, (now - latest) / DAY_MS) : 365;
  return (rule.timesSeen || 1) / (1 + daysAgo / 7);
}

function normalizeScopeKey(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

/** Qualified keys must match in full, even when two repositories share a leaf.
 * Worktree parents are supplied by getProjectContext().allProjects. */
export function projectMatchesRuleScope(projects: readonly string[], scopeName: string): boolean {
  const target = normalizeScopeKey(scopeName);
  if (!target) return false;
  return projects.some(project => {
    const key = normalizeScopeKey(project);
    if (key === target) return true;
    if (target.includes('/')) return false;
    return /^(?:[A-Za-z]:)?\//.test(key) && key.split('/').at(-1) === target;
  });
}

export function isActiveApprovedRule(rule: SavedRule): boolean {
  return rule.status === 'on' && (rule.setBy === 'owner' || rule.setBy === 'approved') && Boolean(rule.then?.trim());
}

/** Read all active (on + owner/approved) rules from SQLite work-state rows. */
export function readActiveSavedRules(db: Database, localDeviceId: string = ''): SavedRule[] {
  const rows = readWorkStateRows(db, { listName: MY_RULES_LIST });
  if (!rows.length) return [];
  const state = reduceWorkState(rows, { localDeviceId });
  return buildRules(state, null, { includeHints: false }).rules.filter(isActiveApprovedRule);
}

function compareStaticPriority(a: SavedRule, b: SavedRule, now: number): number {
  // Project-specific standing rules outrank global ones, owner-written outranks approved, then strength.
  const projectOrder = Number(a.scopeTier !== 'project') - Number(b.scopeTier !== 'project');
  if (projectOrder !== 0) return projectOrder;
  const setByOrder = (SET_BY_ORDER[a.setBy] ?? 2) - (SET_BY_ORDER[b.setBy] ?? 2);
  if (setByOrder !== 0) return setByOrder;
  return ruleStrength(b, now) - ruleStrength(a, now);
}

export interface StaticRulesRenderResult {
  section: string;
  injectedRuleIds: string[];
  overflowRuleIds: string[];
}

/**
 * Layer 1 (SessionStart): standing rules without a conditional `when` trigger,
 * scoped strictly to `everywhere` + the current checkout's matching `project` rules.
 */
export function renderStaticRulesSection(
  rules: readonly SavedRule[],
  projects: readonly string[],
  options: { now?: number; maxChars?: number; maxCount?: number } = {},
): StaticRulesRenderResult {
  const now = options.now ?? Date.now();
  const maxChars = options.maxChars ?? DEFAULT_STATIC_RULES_MAX_CHARS;
  const maxCount = options.maxCount ?? DEFAULT_STATIC_RULES_MAX_COUNT;

  const standing = rules
    .filter((rule) => {
      if (!isActiveApprovedRule(rule)) return false;
      if (rule.when && rule.when.trim()) return false;
      if (rule.scopeTier === 'everywhere') return true;
      if (rule.scopeTier === 'project') return projectMatchesRuleScope(projects, rule.scopeName);
      return false;
    })
    .sort((a, b) => compareStaticPriority(a, b, now));

  if (standing.length === 0) {
    return { section: '', injectedRuleIds: [], overflowRuleIds: [] };
  }

  const header = '## Active User Rules (standing)';
  const lines: string[] = [header];
  const injectedRuleIds: string[] = [];
  const overflowRuleIds: string[] = [];
  const seen = new Set<string>();
  let charCount = header.length;

  for (const rule of standing) {
    const key = ruleActionKey(rule);
    if (seen.has(key)) continue;
    seen.add(key);
    const prefix = rule.scopeTier === 'project' ? `[In ${rule.scopeName}] ` : '';
    // Indent every continuation so the hook can remove the complete
    // generated block without consuming the timeline.
    const line = ('- ' + prefix + rule.then.trim()).replace(/\r\n?|\n/g, '\n  ');
    if (injectedRuleIds.length >= maxCount || charCount + 1 + line.length > maxChars) {
      overflowRuleIds.push(rule.ruleId);
      continue;
    }
    lines.push(line);
    injectedRuleIds.push(rule.ruleId);
    charCount += 1 + line.length;
  }

  return {
    section: injectedRuleIds.length > 0 ? lines.join('\n') : '',
    injectedRuleIds,
    overflowRuleIds,
  };
}

interface ExtractedTerms {
  latinTokens: Set<string>;
  cjkBigrams: Set<string>;
  cjkChars: Set<string>;
}

function extractTerms(raw: string): ExtractedTerms {
  const normalized = raw.trim().toLowerCase();
  const latinTokens = new Set<string>();
  const cjkBigrams = new Set<string>();
  const cjkChars = new Set<string>();
  if (!normalized) return { latinTokens, cjkBigrams, cjkChars };

  for (const match of normalized.matchAll(LATIN_TOKEN_RE)) {
    const token = match[0].replace(/^[._+-]+|[._+-]+$/g, '');
    if (token.length < 2 || LATIN_STOP_WORDS.has(token)) continue;
    latinTokens.add(token);
    // Split dotted/dashed identifiers (e.g. `claude-mem`, `work_state`) so parts match too.
    for (const part of token.split(/[._+-]+/)) {
      if (part.length >= 2 && !LATIN_STOP_WORDS.has(part)) latinTokens.add(part);
    }
  }

  for (const match of normalized.matchAll(CJK_RUN_RE)) {
    const run = match[0];
    for (let i = 0; i < run.length; i++) {
      const ch = run[i];
      if (!CJK_STOP_CHARS.has(ch)) cjkChars.add(ch);
      if (i + 1 < run.length) {
        const bg = run.slice(i, i + 2);
        if (!CJK_STOP_BIGRAMS.has(bg) && !(CJK_STOP_CHARS.has(bg[0]) && CJK_STOP_CHARS.has(bg[1]))) {
          cjkBigrams.add(bg);
        }
      }
    }
  }
  return { latinTokens, cjkBigrams, cjkChars };
}

function fieldCoverage(target: ExtractedTerms, query: ExtractedTerms): {
  coverage: number;
  latinHits: number;
  bigramHits: number;
} {
  let totalWeight = 0;
  let matchedWeight = 0;
  let latinHits = 0;
  let bigramHits = 0;

  for (const token of target.latinTokens) {
    const w = 1.6;
    totalWeight += w;
    if (query.latinTokens.has(token)) {
      matchedWeight += w;
      latinHits++;
    }
  }
  for (const bg of target.cjkBigrams) {
    const w = 1.0;
    totalWeight += w;
    if (query.cjkBigrams.has(bg)) {
      matchedWeight += w;
      bigramHits++;
    }
  }
  if (totalWeight === 0) {
    // Ultra-short 1-char CJK fallback only when no bigrams or Latin terms exist.
    for (const ch of target.cjkChars) {
      totalWeight += 0.5;
      if (query.cjkChars.has(ch)) matchedWeight += 0.5;
    }
  }
  return {
    coverage: totalWeight > 0 ? matchedWeight / totalWeight : 0,
    latinHits,
    bigramHits,
  };
}

/**
 * Score how relevant a rule is to a specific user prompt in [0, 1].
 * Uses asymmetric query-to-rule coverage so long prompts still cleanly match concise `when` triggers.
 */
export function scoreRuleForPrompt(rule: SavedRule, prompt: string): number {
  const queryTerms = extractTerms(prompt);
  if (queryTerms.latinTokens.size === 0 && queryTerms.cjkBigrams.size === 0) return 0;

  const whenText = [rule.scopeTier === 'situation' ? rule.scopeName : '', rule.when].filter(Boolean).join(' ');
  const whenTerms = extractTerms(whenText);
  const thenTerms = extractTerms(rule.then);

  const whenStats = fieldCoverage(whenTerms, queryTerms);
  const thenStats = fieldCoverage(thenTerms, queryTerms);

  // Matching the action alone never proves that its trigger occurred.
  if (whenText.trim() && !whenStats.latinHits && !whenStats.bigramHits) return 0;
  const totalLatinHits = whenStats.latinHits + thenStats.latinHits;
  const totalBigramHits = whenStats.bigramHits + thenStats.bigramHits;

  // Noise guard: require either an exact domain/Latin token or at least 2 CJK bigrams (or 1 exact bigram inside a short `when`).
  const strongShortWhenHit = whenTerms.cjkBigrams.size > 0 && whenTerms.cjkBigrams.size <= 4 && whenStats.bigramHits >= 1;
  if (totalLatinHits === 0 && totalBigramHits < 2 && !strongShortWhenHit) {
    return 0;
  }

  let score: number;
  if (whenText.trim()) {
    score = 0.72 * whenStats.coverage + 0.28 * thenStats.coverage;
  } else {
    score = thenStats.coverage;
  }

  if (totalLatinHits > 0) {
    score += Math.min(0.18, totalLatinHits * 0.1);
  }
  return Math.min(1, Math.round(score * 1000) / 1000);
}

export interface DynamicRuleMatch {
  rule: SavedRule;
  score: number;
}

export interface DynamicRulesMatchResult {
  section: string;
  matched: DynamicRuleMatch[];
}

/**
 * Layer 2 (per-prompt): match conditional (`when`), `situation`, and overflowed rules
 * relevant to the user's current prompt, excluding already-injected rule IDs.
 */
export function matchDynamicRules(
  rules: readonly SavedRule[],
  prompt: string,
  options: RuleFileContext & {
    projects?: readonly string[];
    excludeRuleIds?: ReadonlySet<string>;
    limit?: number;
    minScore?: number;
    now?: number;
  } = {},
): DynamicRulesMatchResult {
  const trimmedPrompt = prompt.trim();
  if (trimmedPrompt.length < 2 && !options.files?.length) return { section: '', matched: [] };

  const projects = options.projects ?? [];
  const exclude = options.excludeRuleIds ?? new Set<string>();
  const limit = Math.max(1, Math.min(10, options.limit ?? DEFAULT_DYNAMIC_RULES_LIMIT));
  const minScore = options.minScore ?? DEFAULT_DYNAMIC_RULES_MIN_SCORE;
  const now = options.now ?? Date.now();

  const candidates: DynamicRuleMatch[] = [];
  let files: string[] | undefined;
  const fileHits = new Set<string>();
  for (const rule of rules) {
    if (!isActiveApprovedRule(rule)) continue;
    if (exclude.has(rule.ruleId)) continue;
    if (rule.scopeTier === 'project' && !projectMatchesRuleScope(projects, rule.scopeName)) continue;

    const patterns = filePatterns(rule.when);
    if (patterns) {
      if (rule.scopeTier !== 'project' || !patterns.length) continue;
      files ??= ruleFiles(trimmedPrompt, options);
      if (!files.some(file => patterns.some(pattern => matchesRuleFile(pattern, file)))) continue;
      fileHits.add(rule.ruleId);
    }
    const score = patterns ? 1 : scoreRuleForPrompt(rule, trimmedPrompt);
    if (score > 0 && score >= minScore) {
      candidates.push({ rule, score });
    }
  }

  candidates.sort((a, b) => Number(fileHits.has(b.rule.ruleId)) - Number(fileHits.has(a.rule.ruleId))
    || b.score - a.score || compareStaticPriority(a.rule, b.rule, now) || a.rule.ruleId.localeCompare(b.rule.ruleId));
  // Deduplicate after resolving the applicable project and trigger. A prior
  // file condition must not suppress a different file on a later turn.
  const seen = new Set(rules.filter(rule => exclude.has(rule.ruleId) && !rule.when.trim()
    && (rule.scopeTier === 'everywhere' || (rule.scopeTier === 'project' && projectMatchesRuleScope(projects, rule.scopeName))))
    .map(ruleActionKey));
  const matched = candidates.filter(({ rule }) => {
    const key = ruleActionKey(rule);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);
  if (matched.length === 0) return { section: '', matched: [] };

  const lines = ['## Applicable User Rules (matched for this prompt)'];
  for (const { rule } of matched) {
    const scopePrefix = rule.scopeTier === 'project' ? `[In ${rule.scopeName}] ` : '';
    const line = rule.when.trim()
      ? `- ${scopePrefix}When ${rule.when.trim()}: ${rule.then.trim()}`
      : `- ${scopePrefix}${rule.then.trim()}`;
    lines.push(line);
  }
  return { section: lines.join('\n'), matched };
}

function injectionVersion(rule: SavedRule): string {
  return createHash('sha256').update(JSON.stringify([
    rule.scopeTier, rule.scopeName, rule.when, rule.then, rule.savedAt,
  ])).digest('hex');
}

/**
 * Bounded per-session dedup store so a dynamically matched rule is injected once
 * per session instead of repeating on every follow-up turn.
 */
export class SessionRuleDedupStore {
  private readonly sessions = new Map<string, { versions: Map<string, string>; lastUsedAt: number }>();
  private readonly ttlMs: number;
  private readonly maxSessions: number;

  constructor(options: { ttlMs?: number; maxSessions?: number } = {}) {
    this.ttlMs = options.ttlMs ?? 4 * 60 * 60 * 1000;
    this.maxSessions = options.maxSessions ?? 500;
  }

  getInjected(sessionId: string | undefined, rules: readonly SavedRule[], now: number = Date.now()): Set<string> {
    if (!sessionId) return new Set();
    const entry = this.sessions.get(sessionId);
    if (!entry) return new Set();
    if (now - entry.lastUsedAt > this.ttlMs) {
      this.sessions.delete(sessionId);
      return new Set();
    }
    entry.lastUsedAt = now;
    return new Set(rules.filter(rule => entry.versions.has(rule.ruleId) &&
      entry.versions.get(rule.ruleId) === injectionVersion(rule)).map(rule => rule.ruleId));
  }

  markInjected(sessionId: string | undefined, rules: readonly SavedRule[], now: number = Date.now()): void {
    if (!sessionId || rules.length === 0) return;
    let entry = this.sessions.get(sessionId);
    if (!entry) {
      this.evictIfNeeded(now);
      entry = { versions: new Map(), lastUsedAt: now };
      this.sessions.set(sessionId, entry);
    }
    entry.lastUsedAt = now;
    for (const rule of rules) entry.versions.set(rule.ruleId, injectionVersion(rule));
  }

  clear(): void {
    this.sessions.clear();
  }

  private evictIfNeeded(now: number): void {
    for (const [key, entry] of this.sessions) {
      if (now - entry.lastUsedAt > this.ttlMs) this.sessions.delete(key);
    }
    while (this.sessions.size >= this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) break;
      this.sessions.delete(oldestKey);
    }
  }
}
