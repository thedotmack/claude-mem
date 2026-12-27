// Past focus, Focus areas' third tab (design pass Phase 7; Codex D12, Claude D17): the order of the month list and of
// the areas marked done after it. Pure, with .ts imports, so `node --test` and the browser tests load it.
import type { FocusArea, Request } from '../data.ts'
import { createFocusAreaResolver } from './to-focus-model.ts'

/** Count shipped work once for all rows, including requests placed before an area merged. */
export function shippedCountsByArea(areas: readonly FocusArea[], requests: readonly Pick<Request, 'state' | 'focusAreaId'>[]): Map<string, number> {
  const resolveArea = createFocusAreaResolver(areas)
  const counts = new Map<string, number>()
  for (const request of requests) {
    if (request.state !== 'shipped') continue
    const id = resolveArea(request.focusAreaId)
    if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return counts
}

/**
 * How the month list is ordered. The one definition: the tab words each in a Record over it, the address reads it
 * (store/slices/view-slice.ts `?order=`), and the tests take it from here.
 */
export const MONTH_ORDERS = ['newest', 'busiest'] as const
export type MonthOrder = (typeof MONTH_ORDERS)[number]

/**
 * An opened month lists its first three asks; "Show all N" draws the rest (page-09 M2). Three keep an opened month to
 * about one screen at 1440×900 with its summary.
 */
export const ASKS_SHOWN_FIRST = 3

/**
 * The months in the order chosen: newest first is the current run, then the saved months as the worker sends them
 * (newest first, owner-goals/<start>); busiest first is every month by its prompt count, the most first, a tie keeping
 * the newest-first order. Only the months saved: a past month is written by an owner-goals run, never made here.
 */
export function monthsInOrder<Month extends { promptCount: number }>(current: Month, past: readonly Month[], order: MonthOrder): Month[] {
  const newest = [current, ...past]
  return order === 'newest' ? newest : [...newest].sort((a, b) => b.promptCount - a.promptCount)
}

/**
 * The areas marked done, not merged away, the most recently done first (`doneAt`, the row that marked it done); an area
 * whose day was not sent (a worker before 16.0.0) comes after those, by name.
 */
export function doneAreasInOrder(areas: readonly FocusArea[]): FocusArea[] {
  const doneAt = (area: FocusArea) => { const at = Date.parse(area.doneAt ?? ''); return Number.isFinite(at) ? at : null }
  return areas.filter((area) => area.status === 'done' && !area.mergedInto).sort((a, b) => {
    const [atA, atB] = [doneAt(a), doneAt(b)]
    if (atA !== null && atB !== null) return atB - atA || a.name.localeCompare(b.name)
    if (atA !== null) return -1
    if (atB !== null) return 1
    return a.name.localeCompare(b.name)
  })
}
