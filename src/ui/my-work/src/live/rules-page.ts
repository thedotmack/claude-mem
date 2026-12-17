// My Rules' tabs (`?view=rules&tab=`; design pass Phase 10, Codex D10, Claude D15 and D16): the rules in use, the
// suggestions waiting on the owner and the rules the owner rejected. The one rule: the page draws its tabs and their
// counts from here, the store reads and writes the address with it, and the tests take the tabs from here. Pure, with
// .ts imports, so the store's and node's tests load it.
import { filePatterns, ruleActionKey } from '../../../../services/work-view/rule-files.mjs'
import { ruleInMyRulesFile, type OwnerRule, type RuleStatus, type RuleTier } from '../data-rules.ts'
import { ruleVersion } from './rule-actions.ts'

// Sample rules have no worker-issued version.
export const mergeVersion = (rule: OwnerRule) => rule.mergeVersion ?? ruleVersion(rule)!

/** The rules MY-RULES.md holds: the same words saved twice are written once, as the owner wrote them (renderRulesFile). */
export function previewRules(rules: readonly OwnerRule[]) {
  const written = new Map<string, OwnerRule>()
  for (const rule of rules) {
    if (!ruleInMyRulesFile(rule)) continue
    const key = JSON.stringify([rule.scopeId, filePatterns(rule.when) ?? rule.when.trim(), ruleActionKey(rule)])
    const kept = written.get(key)
    if (!kept || (rule.setBy === 'owner' && kept.setBy !== 'owner')) written.set(key, rule)
  }
  return [...written.values()]
}

/** One merge saves one row per rule, all in one request: the worker takes at most this many (WorkViewRoutes ruleBody). */
export const MAX_RULES_PER_MERGE = 20

/**
 * The tabs, in order: In use (where My Rules opens: its address has no `tab`), Suggestions and Dismissed. The one list:
 * the route reads and writes only these, the page draws its tabs from it, and the tests take their names from here.
 */
export const RULES_TABS = ['in-use', 'suggestions', 'dismissed'] as const
export type RulesTab = (typeof RULES_TABS)[number]

/** The tab My Rules opens on, at its address without `tab` (the bar's My Rules, Find work's rules). */
export const [OPENING_RULES_TAB] = RULES_TABS

export const isRulesTab = (value: string | null): value is RulesTab => (RULES_TABS as readonly (string | null)[]).includes(value)

/**
 * Each tab's words, its label in the tabs and the name of its region (the h1 is the page's, app-bar.tsx), through the
 * reader's catalog `t`. Here, beside the tabs, so the tests word the tabs in a language from the same table.
 */
export const RULES_TAB_WORDS: Record<RulesTab, (t: (text: string) => string) => string> = {
  'in-use': (t) => t('In use'),
  suggestions: (t) => t('Suggestions'),
  dismissed: (t) => t('Dismissed'),
}

/**
 * The tab a rule of each status shows on (the status's one definition: SavedRule['status'] in my-rules.d.mts), so a new
 * status fails the typecheck here until it has a tab. A rule the owner set or approved is in use whether on or off; a
 * replaced rule has no row of its own: the rule that replaced it lists it among its earlier versions.
 */
export const RULES_TAB_OF_STATUS: Record<RuleStatus, RulesTab | null> = {
  on: 'in-use',
  off: 'in-use',
  suggested: 'suggestions',
  dismissed: 'dismissed',
  replaced: null,
}

/** The rules a tab shows, in the model's order. */
export const rulesInTab = (rules: readonly OwnerRule[], tab: RulesTab): OwnerRule[] => rules.filter((rule) => RULES_TAB_OF_STATUS[rule.status] === tab)

/** How many rules each tab shows: the counts beside the tabs. */
export function rulesTabCounts(rules: readonly OwnerRule[]): Record<RulesTab, number> {
  const counts = Object.fromEntries(RULES_TABS.map((tab) => [tab, 0])) as Record<RulesTab, number>
  for (const rule of rules) {
    const tab = RULES_TAB_OF_STATUS[rule.status]
    if (tab !== null) counts[tab]++
  }
  return counts
}

/** Count only the words available for review here, using the worker's quote identity (mergeQuotes). */
export function distinctQuoteCount(rule: OwnerRule) {
  return new Set(rule.quotes.map(({ quote }) => quote.trim().replace(/\s+/g, ' ').toLowerCase()).filter(Boolean)).size
}

/** Review several distinct quotes before one or none. Within each group, give a named scope and
 * an explicit condition the weight of one recent mention each. This orders the queue only. */
export function rankSuggestions(rules: readonly OwnerRule[], recency: (rule: OwnerRule) => number) {
  return rules.map((rule) => ({
    rule, evidence: Math.min(2, distinctQuoteCount(rule)),
    priority: recency(rule) + Number(rule.scopeId !== 'everywhere') + Number(!!rule.when.trim()),
  })).sort((a, b) => b.evidence - a.evidence || b.priority - a.priority).map(({ rule }) => rule)
}

export function fileConditionError(when: string, tier: RuleTier | undefined, t: (text: string) => string) {
  const patterns = filePatterns(when)
  if (patterns === null) return null
  if (tier !== 'project') return t('Choose a repo to use file paths.')
  return patterns.length ? null : t('Check the paths. Use ** only as a whole path segment.')
}

/** Compare original rules, never the editable result. A blank condition is not a wildcard. */
export function canMergeRules(left: OwnerRule, right: OwnerRule) {
  const condition = (when: string) => JSON.stringify(filePatterns(when) ?? when.trim())
  return left.id !== right.id && left.scopeId === right.scopeId && condition(left.when) === condition(right.when) &&
    [left, right].every(({ status }) => status === 'on' || status === 'off' || status === 'suggested')
}

/** Include reverse hints too. Each rule can have a different shortlist. */
export function similarMergeCandidates(rule: OwnerRule, rules: readonly OwnerRule[]) {
  const hints = new Map(rule.similarTo?.map((hint) => [hint.ruleId, hint]))
  return rules.flatMap((other) => {
    if (!canMergeRules(rule, other)) return []
    const hint = hints.get(other.id) ?? other.similarTo?.find((hint) => hint.ruleId === rule.id)
    return hint ? [{ other, score: hint.score, semantic: !!hint.semantic }] : []
  }).sort((a, b) => Number(b.other.status === 'on') - Number(a.other.status === 'on') || Number(b.semantic) - Number(a.semantic) || b.score - a.score)
}

export function mergedWording(sources: readonly Pick<OwnerRule, 'then'>[]) {
  const statements = [...new Set(sources.map(({ then }) => then.trim()).filter(Boolean))]
  // Only collapse verbatim repeated lead clauses at punctuation boundaries.
  // Avoid guessing which words can be discarded in similar sentences.
  const prefix = statements[0]?.match(/^([^，。！？]{5,60}，)/u)?.[1]
  if (prefix && statements.length > 1 && statements.every(line => line.startsWith(prefix) && line.length > prefix.length)) {
    return prefix + statements.map(line => line.slice(prefix.length).replace(/。$/, '')).join('，') + '。'
  }
  return statements.join(' ')
}

/** The preview and the save use the same selection. Preserve edits and explicit “Use this wording” choices. */
export function toggleMergeSource(sources: OwnerRule[], target: OwnerRule, then: string, picked: OwnerRule) {
  const removing = sources.some((entry) => entry.id === picked.id)
  const next = removing ? sources.filter((entry) => entry.id !== picked.id) : [...sources, picked]
  if (!next.length || next.length > MAX_RULES_PER_MERGE || (!removing && !canMergeRules(target, picked))) return null
  return {
    mergeSourceIds: next.map((entry) => entry.id),
    mergeIntoId: removing && picked.id === target.id ? next[0].id : target.id,
    then: then === mergedWording(sources) ? mergedWording(next) : removing ? then : mergedWording([{ then }, picked]),
  }
}

/** Present one review per cluster. Require a direct link to the seed, so A≈B≈C
 * alone does not imply A≈C. The editor still allows picking a subset. */
export function activeMergeGroups(rules: readonly OwnerRule[]) {
  const active = rules.filter(rule => rule.status === 'on')
  const seeds = active.map(rule => ({ rule, matches: similarMergeCandidates(rule, active) }))
    .sort((a, b) => b.matches.length - a.matches.length || b.rule.timesSeen - a.rule.timesSeen)
  const used = new Set<string>()
  const groups: OwnerRule[][] = []
  for (const { rule, matches } of seeds) {
    if (used.has(rule.id)) continue
    const sources = [rule, ...matches.map(match => match.other).filter(other => !used.has(other.id)).slice(0, MAX_RULES_PER_MERGE - 1)]
    if (sources.length < 2) continue
    groups.push(sources)
    for (const source of sources) used.add(source.id)
  }
  return groups
}
