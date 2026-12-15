import { FEED_PAGE_IDS, MY_WORK_PLACE_IDS, type FeedPageId } from '../ui/app-places.ts'

/**
 * URL-backed destinations in My Work; the viewer and the worker validate the same page names. Every page: the bar's
 * places (src/ui/app-places.ts: Feed, Library, Focus areas, Review Stack and the legacy places), then the pages reached from
 * them. Suggested and Past focus are Focus areas' tabs (their old addresses keep working), Build story is reached from
 * Past focus, Workspace from the bar's "…", Machine and sync from Workspace, and Find from Find work.
 */
export const WORK_VIEW_SECTIONS = [...MY_WORK_PLACE_IDS, 'suggested', 'past-focus', 'build-story', 'workspace', 'machine', 'find'] as const
/** The views a usage count names: setup, then every page. The hosted viewer checks the same list (services/viewer-host/src/usage.ts). */
export const WORK_VIEW_USAGE_VIEWS = ['setup', ...WORK_VIEW_SECTIONS] as const

/** These pages read saved entries or assets directly, independently of the legacy work model. */
export const isFeedPage = (section: typeof WORK_VIEW_SECTIONS[number]): section is FeedPageId => FEED_PAGE_IDS.some(page => page === section)
