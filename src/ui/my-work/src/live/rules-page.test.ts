import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { OwnerRule, RuleStatus } from '../data-rules.ts'
import { SAVED_RULE_STATUSES } from '../../../../services/work-view/my-rules.mjs'
import { isRulesTab, OPENING_RULES_TAB, RULES_TAB_OF_STATUS, RULES_TABS, rulesInTab, rulesTabCounts } from './rules-page.ts'

/**
 * A status by its name, from the worker's one list (my-rules.mjs SAVED_RULE_STATUSES): typed, so a renamed status fails
 * the typecheck, and looked up, so one taken out of the list fails here. Never typed bare.
 */
const status = (name: RuleStatus): RuleStatus => {
  const found = SAVED_RULE_STATUSES.find((entry) => entry === name)
  if (!found) throw new Error(`No rule status ${name} in SAVED_RULE_STATUSES`)
  return found
}
const [ON, OFF, REPLACED] = [status('on'), status('off'), status('replaced')]
const rule = (id: string, ruleStatus: RuleStatus): OwnerRule => ({
  id, scopeId: 'everywhere', setBy: 'owner', when: '', then: `Rule ${id}.`, quotes: [],
  timesSeen: 1, latestAt: 'Today', latestDaysAgo: 0, source: 'request-progress', status: ruleStatus, records: [],
})

describe('My Rules\' tabs (design pass Phase 10)', () => {
  it('opens on its first tab, and names only its own tabs', () => {
    assert.equal(OPENING_RULES_TAB, RULES_TABS[0])
    for (const tab of RULES_TABS) assert.equal(isRulesTab(tab), true, tab)
    for (const value of [null, '', 'suggested', 'rejected', 'In use']) assert.equal(isRulesTab(value), false, String(value))
  })

  it('every status the worker saves has its tab or none; a replaced rule has no row of its own', () => {
    for (const entry of SAVED_RULE_STATUSES) assert.ok(entry in RULES_TAB_OF_STATUS, entry)
    assert.deepEqual(SAVED_RULE_STATUSES.filter((entry) => RULES_TAB_OF_STATUS[entry] === null), [REPLACED])
  })

  it('counts each tab\'s rules as it lists them: on and off in use, suggestions, dismissed; replaced in none', () => {
    const rules = SAVED_RULE_STATUSES.flatMap((entry, index) => [rule(`${entry}-a`, entry), ...(index % 2 ? [rule(`${entry}-b`, entry)] : [])])
    const counts = rulesTabCounts(rules)
    for (const tab of RULES_TABS) assert.equal(counts[tab], rulesInTab(rules, tab).length, tab)
    assert.deepEqual(rulesInTab(rules, OPENING_RULES_TAB).map((entry) => entry.id).sort(), rules.filter((entry) => entry.status === ON || entry.status === OFF).map((entry) => entry.id).sort())
    assert.equal(RULES_TABS.reduce((sum, tab) => sum + counts[tab], 0), rules.filter((entry) => entry.status !== REPLACED).length)
  })
})
