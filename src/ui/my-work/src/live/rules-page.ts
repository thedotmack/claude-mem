// My Rules' tabs (`?view=rules&tab=`; design pass Phase 10, Codex D10, Claude D15 and D16): the rules in use, the
// suggestions waiting on the owner and the rules the owner rejected. The one rule: the page draws its tabs and their
// counts from here, the store reads and writes the address with it, and the tests take the tabs from here. Pure, with
// .ts imports, so the store's and node's tests load it.
import type { OwnerRule, RuleStatus } from '../data-rules.ts'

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
