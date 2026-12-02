// Which requests changed between two work models, so their rows can show the "Just updated" mark, and what changed,
// so a Team row's status can riffle into its new word (components/request-rows.tsx ListStatus).
import type { LiveState, Request } from '../data.ts'

/** Requests whose recorded content changed, or that are new, since the shown model. */
export function freshlyUpdatedRequestIds(shown: Request[], next: Request[]): string[] {
  const shownFingerprints = new Map(shown.map((request) => [request.id, request.contentFingerprint]))
  return next
    .filter((request) => !shownFingerprints.has(request.id) || shownFingerprints.get(request.id) !== request.contentFingerprint)
    .map((request) => request.id)
}

/** One thing that changed in a request between two models the screen showed. `at` is when the screen saw it. */
export type RequestChange =
  | { kind: 'new'; requestId: string; title: string; at: number }
  | { kind: 'state'; requestId: string; title: string; from: LiveState; to: LiveState; at: number }
  | { kind: 'progress'; requestId: string; title: string; from: number | null; to: number; at: number }

const titleOf = (request: Request) => request.title ?? request.resolvesTo?.title ?? 'New request, title being written'

/**
 * A request goes idle on the clock alone: the local source rebuilds every minute and an untouched request turns idle
 * after its quiet period, with nothing new recorded. That is not a change worth announcing or glowing for.
 */
const clockOnlyIdle = (previous: Request, next: Request) =>
  next.state === 'idle' && previous.contentFingerprint === next.contentFingerprint

/**
 * What changed between the shown model and the next one: a request that appeared, a state that moved, or a reviewed
 * percent that went up. Read only from the two models, never guessed. Nothing on the first model.
 */
export function requestChanges(shown: Request[], next: Request[], at: number): RequestChange[] {
  const before = new Map(shown.map((request) => [request.id, request]))
  const changes: RequestChange[] = []
  for (const request of next) {
    const previous = before.get(request.id)
    const title = titleOf(request)
    if (!previous) {
      if (!request.closed) changes.push({ kind: 'new', requestId: request.id, title, at })
    } else if (previous.state !== request.state && !clockOnlyIdle(previous, request)) {
      changes.push({ kind: 'state', requestId: request.id, title, from: previous.state, to: request.state, at })
    } else if (request.progress.percent !== null && request.progress.percent > (previous.progress.percent ?? -1)) {
      changes.push({ kind: 'progress', requestId: request.id, title, from: previous.progress.percent, to: request.progress.percent, at })
    }
  }
  return changes
}
