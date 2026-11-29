// One focus-area overview for setup's first reveal and the live work view. This reads recorded placement only;
// matching words, repeated prompts and unsorted requests never manufacture an area or a completion estimate.
import { needsYou, OTHER_FOCUS_AREA_ID, type FocusArea, type Request } from '../data.ts'
import { byFocusPriority, createFocusAreaResolver } from './to-focus-model.ts'

export interface FocusOverviewRow {
  area: FocusArea
  /** Every request placed here, including closed work, so the area opens the same membership as My Work. */
  requests: Request[]
  needsYou: number
  working: number
  shipped: number
}

export interface FocusOverview {
  areas: FocusOverviewRow[]
  suggested: FocusOverviewRow[]
  /** Explicitly placed in Other. */
  other: Request[]
  /** No recorded live placement, including unknown or dismissed areas. */
  sorting: Request[]
}

export function focusOverview(areas: readonly FocusArea[], requests: readonly Request[]): FocusOverview {
  const members = new Map<string, Request[]>()
  const resolveArea = createFocusAreaResolver(areas)
  const other: Request[] = []
  const sorting: Request[] = []
  for (const request of requests) {
    const id = resolveArea(request.focusAreaId)
    if (id === OTHER_FOCUS_AREA_ID) other.push(request)
    else if (id === null) sorting.push(request)
    else {
      const bucket = members.get(id) ?? []
      bucket.push(request)
      members.set(id, bucket)
    }
  }
  const row = (area: FocusArea): FocusOverviewRow => {
    const placed = members.get(area.id) ?? []
    const open = placed.filter((request) => !request.closed)
    return {
      area, requests: placed,
      needsYou: open.filter(needsYou).length,
      working: open.filter((request) => request.state === 'working').length,
      shipped: open.filter((request) => request.state === 'shipped').length,
    }
  }
  const ordered = [...areas].filter((area) => !area.mergedInto).sort(byFocusPriority)
  return {
    areas: keptFocusAreas(areas).map(row),
    suggested: ordered.filter((area) => area.status === 'suggested').map(row),
    other, sorting,
  }
}

/** Every kept area not merged away, in owner order: the areas Focus areas lists. */
export function keptFocusAreas(areas: readonly FocusArea[]): FocusArea[] {
  return areas.filter((area) => area.status === 'kept' && !area.mergedInto).sort(byFocusPriority)
}

/**
 * Areas that need the owner first, then the rest, each part keeping the owner's saved order. Display only: the saved
 * order (ownerRank) is unchanged, so the area menu's "Move up" still counts in it (Phase 6).
 */
export function needsOwnerFirst(rows: readonly FocusOverviewRow[]): FocusOverviewRow[] {
  return [...rows.filter((row) => row.needsYou > 0), ...rows.filter((row) => row.needsYou === 0)]
}

/**
 * How Focus areas' Current tab orders the kept areas (design pass Phase 7, Codex D03): the owner's priority order, the
 * default, or the areas that need the owner first. The one definition: the tab words each in a Record over it.
 */
export const FOCUS_AREA_ORDERS = ['priority', 'needs-you'] as const
export type FocusAreaOrder = (typeof FOCUS_AREA_ORDERS)[number]

/** The kept areas (focusOverview's `areas`, in the owner's order) in the order chosen. */
export function focusAreasInOrder(rows: readonly FocusOverviewRow[], order: FocusAreaOrder): FocusOverviewRow[] {
  return order === 'priority' ? [...rows] : needsOwnerFirst(rows)
}
