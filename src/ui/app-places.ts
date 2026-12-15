// Stable page ids shared by the My Work router, Memory links, and usage validators.
export const FEED_PAGE_IDS = ['feed', 'library'] as const
export type FeedPageId = typeof FEED_PAGE_IDS[number]
export const PRIMARY_PLACE_IDS = [...FEED_PAGE_IDS, 'focus', 'review-stack'] as const
export const OTHER_PLACE_IDS = ['work', 'requests', 'rules'] as const
export const MY_WORK_PLACE_IDS = [...PRIMARY_PLACE_IDS, ...OTHER_PLACE_IDS] as const
export type MyWorkPlaceId = typeof MY_WORK_PLACE_IDS[number]

export interface MyWorkPlace {
  id: MyWorkPlaceId
  /**
   * English words, for the place in the bar and its page's h1. Each screen shows them through its t(), and every
   * catalog has them (tests/ui-i18n.test.ts).
   */
  label: string
  /** The phone bottom bar's words, where five full labels have no room. */
  shortLabel: string
  /** Where the place opens, from the worker's root (My Work is at `/`). */
  address: string
}

const MY_WORK_PLACE_WORDS: Record<MyWorkPlaceId, Omit<MyWorkPlace, 'id'>> = {
  feed: { label: 'Feed', shortLabel: 'Feed', address: '/' },
  library: { label: 'Library', shortLabel: 'Library', address: '/?view=library' },
  work: { label: 'My Work', shortLabel: 'My Work', address: '/?view=work' },
  focus: { label: 'Focus areas', shortLabel: 'Focus', address: '/?view=focus' },
  requests: { label: 'Requests', shortLabel: 'Requests', address: '/?view=requests' },
  'review-stack': { label: 'Review Stack', shortLabel: 'Review', address: '/?view=review-stack' },
  rules: { label: 'My Rules', shortLabel: 'My Rules', address: '/?view=rules' },
}

/** One place, by its id. */
export const myWorkPlace = (id: MyWorkPlaceId): MyWorkPlace => ({ id, ...MY_WORK_PLACE_WORDS[id] })
export const MY_WORK_PLACES: readonly MyWorkPlace[] = PRIMARY_PLACE_IDS.map(myWorkPlace)
export const OTHER_WORK_PLACES = OTHER_PLACE_IDS.map(myWorkPlace)
/** The existing sample tour retains its original navigation and landing page. */
export const SAMPLE_PLACES = (['work', 'focus', 'requests', 'review-stack', 'rules'] as const).map(myWorkPlace)

/**
 * Memory, the memory viewer: another page, so the bar draws its link apart from the places and never marks it as the
 * page shown. Its words go through t() like the places' (tests/ui-i18n.test.ts).
 */
export const MEMORY_PLACE = { label: 'Memory', address: '/viewer' } as const

/**
 * Memory's own pages that My Work links to: its settings (the Workspace page) and its search of loaded memories with
 * the words typed in Find work. The memory viewer reads both (src/ui/viewer/utils/memory-route.ts: `#/settings`, which
 * opens the first category, and `#/?find=<words>`, which opens the timeline with the words in its find box).
 */
export const MEMORY_SETTINGS_ADDRESS = `${MEMORY_PLACE.address}#/settings`
export const memoryFindAddress = (words: string): string => `${MEMORY_PLACE.address}#/?find=${encodeURIComponent(words)}`

/**
 * Find work, My Work's page (`?view=find`), as the memory viewer's bar links to it: Memory draws the same bar, and its
 * Find work opens My Work's page (a full page load). Its words go through t() like the places'.
 */
export const FIND_WORK_PLACE = { label: 'Find work', address: '/?view=find' } as const
