// The request groups by state (decision G4): Requests' status tabs, a focus area's status tabs and filter and the Team
// columns' sections, which of them fold until opened, and the paging of long lists.
import type { LiveState, Request } from '../data.ts'

/**
 * Whether a state's group folds to one row until opened (decision G4; components/request-rows.tsx RequestGroup): Idle
 * and Shipped do, Needs you and Working stay open. The one definition; a new state fails the typecheck until it says.
 */
export const STATE_FOLDS: Record<LiveState, boolean> = {
  'your-move': false,
  'needs-check': false,
  working: false,
  idle: true,
  shipped: true,
}

/**
 * One-line rows drawn at a time when a folded section opens, and added by each "Show 50 more" (G4): 50 is UI UX Pro
 * Max's virtualize-lists rule, which draws at most 50 rows at once instead of virtualizing.
 */
export const LINE_ROWS_PER_PAGE = 50

export type CardGroup<Id extends string = string> = { id: Id; label: string; states: LiveState[]; dot: string; folds: boolean }

const group = <Id extends string>(id: Id, label: string, states: LiveState[], dot: string): CardGroup<Id> => {
  const folds = STATE_FOLDS[states[0]]
  if (states.some((state) => STATE_FOLDS[state] !== folds)) throw new Error(`Card group ${id} mixes folding and open states`)
  return { id, label, states, dot, folds }
}

/**
 * What needs you, then what is moving, then the rest, folded to one line each. Every mark is still (rule 8). The one
 * list of request groups: the Team columns' sections, Requests' status tabs and its `?status=` (pages/requests.tsx,
 * store/slices/view-slice.ts) and a focus area's status tabs and filter (pages/focus-area.tsx) take theirs from here.
 */
export const CARD_GROUPS = [
  group('needs-you', 'Needs you', ['your-move', 'needs-check'], 'bg-attention-foreground'),
  group('working', 'Working', ['working'], 'bg-working-foreground'),
  group('idle', 'Idle', ['idle'], 'bg-idle-foreground'),
  group('shipped', 'Shipped', ['shipped'], 'bg-shipped-foreground'),
]

/** A group's id, typed from CARD_GROUPS: Requests' status tab (`?status=`). */
export type CardGroupId = (typeof CARD_GROUPS)[number]['id']

/** Whether a word from outside (an address) names one of the groups. */
export const isCardGroupId = (value: string | null): value is CardGroupId => CARD_GROUPS.some((cardGroup) => cardGroup.id === value)

/**
 * Whether a request sits under a status: none (All) holds every one, a group's id the states of its group. The one rule
 * for a status: Requests' status tabs, a focus area's status tabs and filter, and the area's shipped count ask it.
 */
export const underStatus = (status: CardGroupId | null) => (request: Pick<Request, 'state'>) =>
  status === null || CARD_GROUPS.some((cardGroup) => cardGroup.id === status && cardGroup.states.includes(request.state))

/**
 * Every group with its requests in board order, empty groups left out: the Team columns draw these as group rows (G4),
 * the groups of one-line requests folded until opened.
 */
export function requestSections(requests: Request[]): { group: CardGroup; members: Request[] }[] {
  return CARD_GROUPS
    .map((cardGroup) => ({ group: cardGroup, members: requests.filter((request) => cardGroup.states.includes(request.state)) }))
    .filter((section) => section.members.length > 0)
}

/** How many of `total` rows show once `pages` pages are open, and how many are left (G4: "Show 50 more · 68 left"). */
export function linePage(total: number, pages: number): { shown: number; left: number } {
  const shown = Math.min(total, Math.max(0, pages) * LINE_ROWS_PER_PAGE)
  return { shown, left: total - shown }
}
