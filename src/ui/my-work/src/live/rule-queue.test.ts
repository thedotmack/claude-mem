import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { OwnerRule } from '../data-rules.ts'
import { currentIn, inShownOrder, keepShownOrder, upNextAfter } from './rule-queue.ts'

const rule = (id: string): OwnerRule => ({
  id, scopeId: 'everywhere', setBy: 'learned', when: '', then: `Rule ${id}.`, quotes: [],
  timesSeen: 1, latestAt: 'Today', latestDaysAgo: 0, source: 'request-progress', status: 'suggested', records: [],
})
const [a, b, c, d, z] = ['a', 'b', 'c', 'd', 'z'].map(rule)
const ids = (rules: readonly OwnerRule[] | readonly string[]) => rules.map((entry) => typeof entry === 'string' ? entry : entry.id)

describe('the suggestion the card shows (quality M1)', () => {
  it('starts on the first suggestion in the order first drawn', () => {
    const order = keepShownOrder([], [a, b, c], null)
    assert.deepEqual(ids(order), ['a', 'b', 'c'])
    assert.equal(currentIn(order, [a, b, c], null), a)
  })

  it('keeps the card on the suggestion the person is reading when a stronger one arrives; the new one joins Up next', () => {
    const first = keepShownOrder([], [a, b, c], null)
    // The learning run lands z, which sorts strongest; the card shows a.
    const order = keepShownOrder(first, [z, a, b, c], 'a')
    assert.deepEqual(ids(order), ['a', 'z', 'b', 'c'])
    const shown = inShownOrder(order, [z, a, b, c])
    assert.equal(currentIn(order, shown, 'a'), a)
    assert.deepEqual(ids(upNextAfter(shown, a, 2)), ['z', 'b'])
  })

  it('a re-sort of the same suggestions never reorders the rows', () => {
    const first = keepShownOrder([], [a, b, c], null)
    assert.equal(keepShownOrder(first, [c, b, a], 'a'), first)
  })

  it('moves to the one after a middle suggestion that left the list (decided here or on another computer), not back to the first', () => {
    const order = keepShownOrder([], [a, b, c, d], null)
    // b was decided: it is no longer a suggestion, so the list no longer has it.
    assert.equal(currentIn(order, inShownOrder(order, [a, c, d]), 'b'), c)
    // b and then c were decided, the pointer still on b.
    assert.equal(currentIn(order, inShownOrder(order, [a, d]), 'b'), d)
  })

  it('wraps past the end to the first suggestion, and has none when none is left', () => {
    const order = keepShownOrder([], [a, b, c], null)
    assert.equal(currentIn(order, inShownOrder(order, [a, b]), 'c'), a)
    assert.equal(currentIn(order, [], 'c'), null)
  })
})

describe('Up next and every other suggestion', () => {
  it('lists the suggestions after the card, wrapping, never the card itself', () => {
    assert.deepEqual(ids(upNextAfter([a, b, c, d], c, 2)), ['d', 'a'])
    assert.deepEqual(ids(upNextAfter([a, b, c, d], c, 4)), ['d', 'a', 'b'])
    assert.deepEqual(ids(upNextAfter([a], a, 2)), [])
  })

  it('with no card, starts from the first', () => {
    assert.deepEqual(ids(upNextAfter([a, b, c], null, 2)), ['a', 'b'])
  })
})
