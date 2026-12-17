// How each My Work page sits in the shell's frame (design pass Phase 4). The one definition: App.tsx draws each page
// with it, the bar's "…" reads which pages it leads to from it, and the tests take their pages from it. Plain, with
// .ts imports, so the tests load it.
import type { Section, ViewState } from '../store/store-types.ts'

/**
 * The page's column (Codex's `main`, `.compact` and `.reading`): the 1296px page, the narrower 1064px column, and the
 * 900px reading column, each with its 56px sides.
 */
export type PageColumn = 'page' | 'compact' | 'reading'

/**
 * `column`: the column the page sits in when it is not the whole page (Requests, Suggested, Past focus, My Rules, Find
 * work, Workspace and Machine and sync are compact; Build story is a reading page). `reviewLine`: the failure line goes under
 * the title when the last review failed (components/review-failed-line.tsx), on the pages that showed the refresh banner
 * before it (a focus area's page draws it in its own header); Machine and sync shows the review itself. `crumb`: the page
 * it was reached from, over its title; `groupedCrumb`: the same while the page is grouped (`?by=`: Requests by agent is
 * reached from Requests' list, Codex's by-agent page). `headingFocusTarget`: the h1 is the view's heading, where focus
 * goes when what had it leaves the page (components/app-shell.tsx ShellFrame); a focus area's page (`work` with an
 * area) has its own in its header instead.
 */
export interface PageFrame { column?: Exclude<PageColumn, 'page'>; reviewLine?: true; crumb?: Section; groupedCrumb?: Section; headingFocusTarget?: true }

export const PAGE_FRAME: Record<Section, PageFrame> = {
  work: { reviewLine: true, headingFocusTarget: true },
  focus: { reviewLine: true, headingFocusTarget: true },
  requests: { column: 'compact', reviewLine: true, groupedCrumb: 'requests', headingFocusTarget: true },
  'build-story': { column: 'reading', reviewLine: true, crumb: 'past-focus', headingFocusTarget: true },
  suggested: { column: 'compact', reviewLine: true, headingFocusTarget: true },
  'past-focus': { column: 'compact', reviewLine: true, headingFocusTarget: true },
  rules: { column: 'compact', reviewLine: true, headingFocusTarget: true },
  'review-stack': {},
  find: { column: 'compact' },
  workspace: { column: 'compact' },
  machine: { column: 'compact', crumb: 'workspace' },
  teambrain: { column: 'compact', crumb: 'workspace' },
}

/** The crumb over a page's title: its own, or while it is grouped its grouped one; none on most pages. */
export function crumbOf(view: Pick<ViewState, 'section' | 'requestsBy'>): Section | null {
  const frame = PAGE_FRAME[view.section]
  return frame.crumb ?? (view.requestsBy !== null ? frame.groupedCrumb ?? null : null)
}

/** Workspace and the pages reached from it (their crumb leads back to it): the bar's "…" is marked on each. */
export const underWorkspace = (section: Section) => section === 'workspace' || PAGE_FRAME[section].crumb === 'workspace'

/**
 * Focus areas' tabs, in order (design pass Phase 7; Codex D03, D11, D12, Claude D06, D17): Current (the bar's Focus
 * areas), Suggested and Past focus, each a page with its own address. The one list: the page draws its tabs from it,
 * and the tests take their names and order from here.
 */
export const FOCUS_AREAS_TABS = ['focus', 'suggested', 'past-focus'] as const satisfies readonly Section[]
export type FocusAreasTab = (typeof FOCUS_AREAS_TABS)[number]
