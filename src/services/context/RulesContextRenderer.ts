/**
 * The rules saved in My Rules, as sections for an agent. Used only with
 * CLAUDE_MEM_RULES_INJECT_MODE=smart (shared/rules-inject-mode.ts).
 *
 * At session start: the standing rules, `everywhere` and this checkout's
 * `project` rules that have no `when`.
 * With a prompt, or the files a tool touched: the rules whose trigger matches,
 * and the standing rules this session has not received.
 */
import { createHash } from 'node:crypto';
import { filePatterns, ruleActionKey } from '../work-view/rule-files.mjs';
import { matchesRuleFile, ruleFiles, type RuleFileContext } from './RuleFileMatcher.js';
import { sharedSubjectWords, subjectWords } from './RuleWordMatcher.js';
import type { Database } from 'bun:sqlite';
import { buildRules, MY_RULES_LIST, type SavedRule } from '../work-view/my-rules.mjs';
import { readWorkStateRows, reduceWorkState } from '../work-view/work-state-reduce.mjs';

export const STANDING_RULES_HEADING = '## Active User Rules (standing)';
export const MATCHED_RULES_HEADING = '## Applicable User Rules (matched for this prompt)';

const DAY_MS = 86_400_000;
const SET_BY_ORDER: Record<SavedRule['setBy'], number> = { owner: 0, approved: 1, learned: 2 };

/** Times seen, worth less the longer ago: the order MY-RULES.md uses (my-rules.mjs `strength`). */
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

/** Project rules first, then the owner's own words, then strength. */
function compareRulePriority(a: SavedRule, b: SavedRule, now: number): number {
  return Number(a.scopeTier !== 'project') - Number(b.scopeTier !== 'project')
    || (SET_BY_ORDER[a.setBy] ?? 2) - (SET_BY_ORDER[b.setBy] ?? 2)
    || ruleStrength(b, now) - ruleStrength(a, now)
    || a.ruleId.localeCompare(b.ruleId);
}

function isStandingRuleFor(rule: SavedRule, projects: readonly string[]): boolean {
  if (rule.when.trim()) return false;
  return rule.scopeTier === 'everywhere'
    || (rule.scopeTier === 'project' && projectMatchesRuleScope(projects, rule.scopeName));
}

/** Keep the first rule of each action, and none whose action a delivered standing rule already gave. */
function withoutRepeatedActions(
  ordered: readonly SavedRule[],
  rules: readonly SavedRule[],
  projects: readonly string[],
  deliveredRuleIds: ReadonlySet<string>,
): SavedRule[] {
  const seenActions = new Set(rules
    .filter(rule => deliveredRuleIds.has(rule.ruleId) && isStandingRuleFor(rule, projects))
    .map(ruleActionKey));
  return ordered.filter(rule => {
    const action = ruleActionKey(rule);
    if (seenActions.has(action)) return false;
    seenActions.add(action);
    return true;
  });
}

export interface RuleSelectionOptions {
  projects?: readonly string[];
  /** Rules this session already has in its context. */
  deliveredRuleIds?: ReadonlySet<string>;
  now?: number;
}

/** The standing rules for this checkout that the session does not have yet, most important first. */
export function selectStandingRules(rules: readonly SavedRule[], options: RuleSelectionOptions = {}): SavedRule[] {
  const { projects = [], deliveredRuleIds = new Set<string>(), now = Date.now() } = options;
  const standing = rules
    .filter(rule => isActiveApprovedRule(rule) && !deliveredRuleIds.has(rule.ruleId) && isStandingRuleFor(rule, projects))
    .sort((a, b) => compareRulePriority(a, b, now));
  return withoutRepeatedActions(standing, rules, projects, deliveredRuleIds);
}

/**
 * How strongly a rule applies to a prompt: the subject words shared with its
 * trigger, or with the rule itself when it has no trigger. 0 does not apply.
 * Sharing only the action of a conditional rule never proves its trigger.
 */
function promptRelevance(rule: SavedRule, promptWords: ReadonlySet<string>): number {
  const triggers = [rule.scopeTier === 'situation' ? rule.scopeName : '', rule.when].filter(text => text.trim());
  const texts = triggers.length ? [...triggers, triggers.join(' ')] : [rule.then];
  return Math.max(...texts.map(text => sharedSubjectWords(text, promptWords)));
}

/** The rules that apply to this prompt or these files and that the session does not have yet, most relevant first. */
export function selectMatchingRules(
  rules: readonly SavedRule[],
  prompt: string,
  options: RuleFileContext & RuleSelectionOptions = {},
): SavedRule[] {
  const { projects = [], deliveredRuleIds = new Set<string>(), now = Date.now() } = options;
  const promptWords = subjectWords(prompt);
  let files: string[] | undefined;
  const matches: { rule: SavedRule; relevance: number }[] = [];
  for (const rule of rules) {
    if (!isActiveApprovedRule(rule) || deliveredRuleIds.has(rule.ruleId)) continue;
    if (rule.scopeTier === 'project' && !projectMatchesRuleScope(projects, rule.scopeName)) continue;
    const patterns = filePatterns(rule.when);
    if (patterns) {
      files ??= ruleFiles(prompt, options);
      // An exact file condition is stronger evidence than any number of shared words.
      if (files.some(file => patterns.some(pattern => matchesRuleFile(pattern, file)))) {
        matches.push({ rule, relevance: Number.POSITIVE_INFINITY });
      }
      continue;
    }
    const relevance = promptRelevance(rule, promptWords);
    if (relevance > 0) matches.push({ rule, relevance });
  }
  matches.sort((a, b) => (a.relevance === b.relevance ? 0 : b.relevance - a.relevance) || compareRulePriority(a.rule, b.rule, now));
  return withoutRepeatedActions(matches.map(match => match.rule), rules, projects, deliveredRuleIds);
}

/** One rule as a list item. Every further line is indented, so the whole rule stays inside its item. */
export function ruleLine(rule: SavedRule): string {
  const scope = rule.scopeTier === 'project' ? `[In ${rule.scopeName}] ` : '';
  const when = rule.when.trim() ? `When ${rule.when.trim()}: ` : '';
  return `- ${scope}${when}${rule.then.trim()}`.replace(/\r\n?|\n/g, '\n  ');
}

function ruleVersion(rule: SavedRule): string {
  return createHash('sha256').update(JSON.stringify([
    rule.scopeTier, rule.scopeName, rule.when, rule.then, rule.savedAt,
  ])).digest('base64url');
}

/**
 * Sessions whose delivered rules are remembered; the one unused longest is
 * forgotten first, and at worst gets a rule a second time. It is abuse
 * protection: any local process can name new session ids, and without a bound
 * they would grow the worker for as long as it runs. 500 sessions holding 200
 * rules each measured 11 MB of heap (Bun 1.4.5).
 */
export const MAX_TRACKED_RULE_SESSIONS = 500;

interface DeliveredRules {
  /** What the latest session-start block carried. The next block replaces it. */
  atSessionStart: Map<string, string>;
  /** What prompts have added since the session's context began. */
  withPrompts: Map<string, string>;
}

/** Which rules a session already has, so none is repeated and none is assumed. An edited rule counts as a new one. */
export class SessionRuleStore {
  private readonly sessions = new Map<string, DeliveredRules>();

  /** The session's context was emptied (a compaction or /clear): everything has to be sent again. */
  forget(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  recordSessionStart(sessionId: string, rules: readonly SavedRule[]): void {
    this.track(sessionId).atSessionStart = new Map(rules.map(rule => [rule.ruleId, ruleVersion(rule)]));
  }

  recordPrompt(sessionId: string, rules: readonly SavedRule[]): void {
    if (!rules.length) return;
    const { withPrompts } = this.track(sessionId);
    for (const rule of rules) withPrompts.set(rule.ruleId, ruleVersion(rule));
  }

  /** The rules prompts delivered. The session-start block leaves these out: some hosts send it after the first prompt. */
  deliveredWithPrompts(sessionId: string | undefined, rules: readonly SavedRule[]): Set<string> {
    const session = this.lookUp(sessionId);
    return new Set(session ? rules.filter(rule => session.withPrompts.get(rule.ruleId) === ruleVersion(rule)).map(rule => rule.ruleId) : []);
  }

  delivered(sessionId: string | undefined, rules: readonly SavedRule[]): Set<string> {
    const session = this.lookUp(sessionId);
    if (!session) return new Set();
    return new Set(rules.filter(rule => {
      const version = ruleVersion(rule);
      return session.atSessionStart.get(rule.ruleId) === version || session.withPrompts.get(rule.ruleId) === version;
    }).map(rule => rule.ruleId));
  }

  private lookUp(sessionId: string | undefined): DeliveredRules | undefined {
    return sessionId && this.sessions.has(sessionId) ? this.track(sessionId) : undefined;
  }

  private track(sessionId: string): DeliveredRules {
    const session = this.sessions.get(sessionId) ?? { atSessionStart: new Map(), withPrompts: new Map() };
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, session);
    if (this.sessions.size > MAX_TRACKED_RULE_SESSIONS) this.sessions.delete(this.sessions.keys().next().value!);
    return session;
  }
}
