import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { RULE_TIERS, type OwnerRule, type RuleStatus, type RuleTier } from '../data-rules.ts'
import { RULE_SCOPE_TIERS, SAVED_RULE_STATUSES } from '../../../../services/work-view/my-rules.mjs'
import { activeMergeGroups, canMergeRules, distinctQuoteCount, fileConditionError, mergedWording, previewRules, rankSuggestions, similarMergeCandidates, toggleMergeSource, isRulesTab, OPENING_RULES_TAB, RULES_TAB_OF_STATUS, RULES_TABS, rulesInTab, rulesTabCounts } from './rules-page.ts'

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

describe('My Rules\' scope tiers', () => {
  it('lists the worker\'s tiers in the worker\'s order, each with words of its own', () => {
    assert.deepEqual(RULE_TIERS.map(({ tier }) => tier), [...RULE_SCOPE_TIERS])
    assert.equal(new Set(RULE_TIERS.map(({ label }) => label)).size, RULE_SCOPE_TIERS.length)
  })
})

describe('reviewing suggestions and merging rules', () => {
  const a = rule('a', ON)
  const b = rule('b', status('suggested'))
  const c = rule('c', OFF)
  const hint = (other: OwnerRule) => ({ ruleId: other.id, score: 0.9, status: other.status, when: other.when, then: other.then })

  it('ranks distinct evidence and specific conditions above repeated copies of one quote', () => {
    const quote = { at: null, quote: 'Run tests', where: 'prompt', kind: 'directive' } as const
    const repeated = { ...b, timesSeen: 90, quotes: [quote, { ...quote, quote: ' RUN  tests ' }] }
    const supported = { ...b, quotes: [quote, { ...quote, quote: 'Check the changes' }] }
    const scoped = { ...supported, scopeId: 'project:app' }
    const files = { ...scoped, when: 'files: src/**' }
    assert.equal(distinctQuoteCount(repeated), 1)
    const input = [b, repeated, supported, scoped, files]
    assert.deepEqual(rankSuggestions(input, (entry) => entry.timesSeen), [files, scoped, supported, repeated, b])
    assert.equal(input[0], b)
  })

  it('previews the same words once, as the owner wrote them, as MY-RULES.md does', () => {
    const learned = { ...a, then: 'Verify  links', setBy: 'approved' as const }
    const own = { ...a, id: 'own', then: 'Verify links.', setBy: 'owner' as const }
    assert.deepEqual(previewRules([learned, own]), [own])
    assert.deepEqual(previewRules([own, learned]), [own])
    assert.deepEqual(previewRules([learned, { ...own, status: OFF }]), [learned])
  })

  it('reserves file patterns for projects and keeps ordinary conditions editable', () => {
    const check = (when: string, tier: RuleTier = 'project') => fileConditionError(when, tier, (text) => text)
    assert.equal(check('files: README.md, src/foo/**, tests/*.ts, x?.ts'), null)
    assert.equal(check('reviewing a patch', 'everywhere'), null)
    assert.ok(check('files: src/**', 'everywhere'))
    assert.ok(check('files: src/**', 'situation'))
    for (const path of ['/tmp/x', '../x', 'src/**.ts', 'src/[ab].ts', '']) assert.ok(check('files: ' + path))
  })

  it('offers every compatible hint, including reverse matches, and skips stale or incompatible rules', () => {
    const wrong = [{ ...b, id: 'elsewhere', scopeId: 'project:other' }, { ...b, id: 'conditional', when: 'reviewing' }, rule('old', REPLACED)]
    const seed = { ...a, similarTo: [...wrong, b].map(hint) }
    const matches = similarMergeCandidates(seed, [seed, ...wrong, b, { ...c, similarTo: [hint(a)] }])
    assert.deepEqual(matches.map(({ other }) => other.id), ['b', 'c'])
    for (const entry of [a, ...wrong]) assert.equal(canMergeRules(a, entry), false)
    assert.equal(canMergeRules({ ...a, when: 'files: src/**' }, { ...b, when: 'files: test/**' }), false)
  })

  it('labels a semantic recommendation even with no text overlap and in reverse order', () => {
    const source = { ...a, similarTo: [{ ...hint(b), score: 0, semantic: true }] }
    const [match] = similarMergeCandidates(b, [b, source])
    assert.equal(match.semantic, true)
    assert.equal(match.score, 0)
  })

  it('groups three related rules once and keeps each distinct clause', () => {
    const x = { ...a, status: ON, then: '核对实验结果，注明来源。' }
    const y = { ...b, status: ON, then: '核对实验结果，记录步骤。' }
    const z = { ...c, status: ON, then: '核对实验结果，列出原因。' }
    const groups = activeMergeGroups([{ ...x, similarTo: [hint(y), hint(z)] }, y, z])
    assert.equal(groups.length, 1)
    assert.equal(mergedWording(groups[0]), '核对实验结果，注明来源，记录步骤，列出原因。')
  })

  it('sends only selected IDs, updates the survivor and combined words, and preserves explicit edits', () => {
    const added = toggleMergeSource([a], a, a.then, b)!
    assert.deepEqual(added, { mergeSourceIds: ['a', 'b'], mergeIntoId: 'a', then: 'Rule a. Rule b.' })
    assert.deepEqual(toggleMergeSource([a, b], a, added.then, a), { mergeSourceIds: ['b'], mergeIntoId: 'b', then: b.then })
    assert.equal(toggleMergeSource([a, b], a, 'Custom.', c)?.then, 'Custom. Rule c.')
    assert.equal(toggleMergeSource([a, b, c], a, b.then, c)?.then, b.then)
    assert.equal(toggleMergeSource([a], a, a.then, { ...b, when: 'only sometimes' }), null)
    assert.equal(mergedWording([a, { ...b, then: a.then }]), a.then)
  })
})
