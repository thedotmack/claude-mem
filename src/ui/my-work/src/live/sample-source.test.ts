// Sample mode answers the sub focus edits as the worker does (WorkViewRoutes saveFocus), word for word.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FocusChange } from '../data.ts'
import { sampleSource } from './sample-source.ts'

const refusal = (change: FocusChange) => sampleSource.saveFocusChange(change).then(() => null, (error: Error) => error.message)

test('an action the worker does not know is refused as unknown, before any area is looked up', async () => {
  assert.equal(await refusal({ action: 'split-sub-focus' } as unknown as FocusChange), 'Unknown focus change: split-sub-focus')
})

test('a sub focus rename or merge names a sub focus the areas hold', async () => {
  assert.equal(await refusal({ action: 'rename-sub-focus', subFocusId: 'sf_missing', name: 'New' }), 'That sub focus is not in your focus areas.')
  assert.equal(await refusal({ action: 'merge-sub-focus', subFocusId: 'sf_missing', intoSubFocusId: 'sf_other' }), 'That sub focus is not in your focus areas.')
})

test('a move to a sub focus stays inside the request\'s own area, and a move to none leaves it ungrouped there', async () => {
  assert.equal(await refusal({ action: 'move-to-sub-focus', requestId: 'r1' }), 'Choose the request and the sub focus to move it to.')
  assert.equal(await refusal({ action: 'move-to-sub-focus', requestId: 'missing', subFocusId: null }), 'That request is not in your work.')
  // r5 is in Other, which has no sub focuses.
  assert.equal(await refusal({ action: 'move-to-sub-focus', requestId: 'r5', subFocusId: null }), 'Put this request in a focus area before choosing its sub focus.')
  assert.equal(await refusal({ action: 'move-to-sub-focus', requestId: 'r1', subFocusId: 'sf_elsewhere' }), 'Move it to a sub focus of the area it is in.')
  // r1 sits in a sub focus of Viewer since design pass Phase 8 (data-sub-focuses.ts); the move takes it out, and moving it
  // back puts the shared sample as it was for the test files that run after this one in the same process.
  const before = (await sampleSource.loadWorkModel()).requests.find((entry) => entry.id === 'r1')!.subFocusId
  assert.ok(before)
  const model = await sampleSource.saveFocusChange({ action: 'move-to-sub-focus', requestId: 'r1', subFocusId: null })
  const request = model.requests.find((entry) => entry.id === 'r1')!
  assert.equal(request.focusAreaId, 'fa-viewer')
  assert.equal('subFocusId' in request, false)
  const back = await sampleSource.saveFocusChange({ action: 'move-to-sub-focus', requestId: 'r1', subFocusId: before })
  assert.equal(back.requests.find((entry) => entry.id === 'r1')!.subFocusId, before)
})

test('a sample merge replaces only selected rules and agrees with the preview count', async () => {
  const { mergeVersion, previewRules } = await import('./rules-page.ts')
  const draft = { scopeTier: 'project' as const, scopeName: 'sample-merge', when: 'files: src/**', then: 'Verify links.' }
  for (const then of ['Verify links.', 'Verify  links', 'Check spelling.']) {
    await sampleSource.saveRuleChange({ action: 'add', rule: { ...draft, then } })
  }
  const before = await sampleSource.loadWorkModel()
  const rules = before.rules.filter(rule => rule.scopeId === 'project:sample-merge')
  assert.equal(previewRules(rules).length, 2)
  assert.equal(before.rulesFile?.approvedCount, previewRules(before.rules).length)
  const selected = [rules[0], rules[2]]
  const change = { action: 'merge' as const, sourceRuleIds: selected.map(rule => rule.id),
    sourceVersions: selected.map(mergeVersion), intoRuleId: rules[0].id, rule: { ...draft, then: 'Check both.' } }
  const { model } = await sampleSource.saveRuleChange(change)
  assert.deepEqual(model.rules.filter(rule => rules.some(r => r.id === rule.id)).map(rule => rule.status), ['on', 'on', 'replaced'])
  await assert.rejects(sampleSource.saveRuleChange(change), /changed/)
})
