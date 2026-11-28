// Run with `npm test`. The request groups by state (G4): every request in its group, which groups fold, the status rule,
// and one-line rows 50 at a time.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import type { LiveState, Request } from '../data.ts'
import { CARD_GROUPS, LINE_ROWS_PER_PAGE, STATE_FOLDS, linePage, requestSections, underStatus } from './card-groups.ts'

const request = (id: string, state: Request['state']) => ({ id, state }) as Request

describe('requestSections', () => {
  it('puts every request in its state group, in board order, each once, with empty groups left out', () => {
    const requests = [request('s', 'shipped'), request('w', 'working'), request('c', 'needs-check'), request('m', 'your-move'), request('i', 'idle')]
    const sections = requestSections(requests)
    assert.deepEqual(sections.map(({ group, members }) => [group.id, members.map((member) => member.id)]),
      [['needs-you', ['c', 'm']], ['working', ['w']], ['idle', ['i']], ['shipped', ['s']]])
    assert.equal(sections.flatMap((section) => section.members).length, requests.length)
    // The groups that fold are the ones whose states fold (STATE_FOLDS), and only those.
    assert.deepEqual(sections.filter((section) => section.group.folds).map((section) => section.group.id),
      CARD_GROUPS.filter((cardGroup) => cardGroup.states.every((state) => STATE_FOLDS[state])).map((cardGroup) => cardGroup.id))
    assert.deepEqual(requestSections([request('w', 'working')]).map((section) => section.group.id), ['working'])
  })
})

describe('folding by state', () => {
  it('folds each state as STATE_FOLDS says: each group folds as its states do, and a folding state only in a group that folds', () => {
    // Every state belongs to exactly one section, and each section folds as that state does.
    const states = CARD_GROUPS.flatMap((group) => group.states)
    assert.deepEqual([...states].sort(), (Object.keys(STATE_FOLDS) as LiveState[]).sort())
    for (const group of CARD_GROUPS) for (const state of group.states) assert.equal(group.folds, STATE_FOLDS[state])
    for (const state of Object.keys(STATE_FOLDS) as LiveState[]) {
      assert.deepEqual(requestSections([request(state, state)]).map((section) => section.group.folds), [STATE_FOLDS[state]], state)
    }
  })
})

describe('underStatus', () => {
  it('holds every request under none, and under a group only its states, each state under exactly one group', () => {
    for (const state of Object.keys(STATE_FOLDS) as LiveState[]) {
      assert.equal(underStatus(null)(request(state, state)), true, state)
      const groups = CARD_GROUPS.filter((group) => underStatus(group.id)(request(state, state))).map((group) => group.id)
      assert.deepEqual(groups, CARD_GROUPS.filter((group) => group.states.includes(state)).map((group) => group.id), state)
      assert.equal(groups.length, 1, state)
    }
  })
})

describe('linePage', () => {
  it('shows 50 rows a page and says how many are left', () => {
    assert.equal(LINE_ROWS_PER_PAGE, 50)
    assert.deepEqual(linePage(118, 0), { shown: 0, left: 118 })
    assert.deepEqual(linePage(118, 1), { shown: 50, left: 68 })
    assert.deepEqual(linePage(118, 2), { shown: 100, left: 18 })
    assert.deepEqual(linePage(118, 3), { shown: 118, left: 0 })
    assert.deepEqual(linePage(12, 1), { shown: 12, left: 0 })
  })
})

it('the 50-row page has one definition: the table primitive\'s page size is this one, under its own name', () => {
  // components/ui/table.tsx is a React file node --test cannot load, so its source is read: LIST_ROWS_PER_PAGE takes
  // LINE_ROWS_PER_PAGE from here instead of its own number (the two had to agree on G4's 50 by hand).
  const table = readFileSync(new URL('../components/ui/table.tsx', import.meta.url), 'utf8')
  assert.match(table, /import \{ LINE_ROWS_PER_PAGE \} from "@\/live\/card-groups"/)
  assert.match(table, /export const LIST_ROWS_PER_PAGE = LINE_ROWS_PER_PAGE\n/)
  assert.equal(LINE_ROWS_PER_PAGE, 50)
})
