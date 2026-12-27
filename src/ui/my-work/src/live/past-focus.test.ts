import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FocusArea } from '../data.ts'
import { doneAreasInOrder, MONTH_ORDERS, monthsInOrder, shippedCountsByArea } from './past-focus.ts'

// Past focus (design pass Phase 7): the month list's two orders and the areas marked done after it.
const [NEWEST, BUSIEST] = MONTH_ORDERS
const month = (id: string, promptCount: number) => ({ id, promptCount })
const area = (id: string, fields: Partial<FocusArea> = {}): FocusArea => ({
  id, name: id, goal: null, status: 'done', ownerRank: null, priorityRank: null, source: 'owner',
  mergedInto: null, evidence: null, timesAsked: null, latestAt: null, quotes: [], asks: [], ...fields,
})

test('newest first is the current run, then the saved months in the order the worker sends them (newest first)', () => {
  const past = [month('2026-08-18', 541), month('2026-07-18', 703), month('2026-06-18', 962)]
  assert.deepEqual(monthsInOrder(month('current', 10), past, NEWEST).map((entry) => entry.id), ['current', '2026-08-18', '2026-07-18', '2026-06-18'])
  assert.deepEqual(past.map((entry) => entry.id), ['2026-08-18', '2026-07-18', '2026-06-18'], 'the saved months are not reordered in place')
})

test('busiest first orders every month by its prompts, the current run included, a tie keeping newest first', () => {
  const past = [month('2026-08-18', 541), month('2026-07-18', 962), month('2026-06-18', 962), month('2026-05-18', 1469)]
  assert.deepEqual(monthsInOrder(month('current', 700), past, BUSIEST).map((entry) => entry.id), ['2026-05-18', '2026-07-18', '2026-06-18', 'current', '2026-08-18'])
})

test('the areas marked done come most recently done first, those with no day after them by name, and nothing else', () => {
  const areas = [
    area('older', { doneAt: '2026-10-17T16:05:00Z' }), area('kept', { status: 'kept' }), area('b-no-day'),
    area('newer', { doneAt: '2026-11-20T09:00:00Z' }), area('merged', { doneAt: '2026-11-25T09:00:00Z', mergedInto: 'newer' }),
    area('a-no-day', { doneAt: null }), area('suggested', { status: 'suggested' }),
  ]
  assert.deepEqual(doneAreasInOrder(areas).map((entry) => entry.id), ['newer', 'older', 'a-no-day', 'b-no-day'])
})

test('shipped counts follow merges and ignore unplaced or unfinished requests', () => {
  const areas = [area('new'), area('old', { mergedInto: 'new' }), area('second'), area('gone', { status: 'dismissed' })]
  const counts = shippedCountsByArea(areas, [
    { state: 'shipped', focusAreaId: 'old' },
    { state: 'shipped', focusAreaId: 'new' },
    { state: 'shipped', focusAreaId: 'second' },
    { state: 'working', focusAreaId: 'second' },
    { state: 'shipped', focusAreaId: 'unknown' },
    { state: 'shipped', focusAreaId: 'gone' },
  ])
  assert.deepEqual(counts, new Map([['new', 2], ['second', 1]]))
})
