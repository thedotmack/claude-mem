// My Rules' Suggestions (design pass Phase 10; c-rules-decision-queue): which waiting suggestion the card shows, and in
// what order the rest follow. A decided suggestion is no longer waiting (its status changed when the save landed), so
// the list here is always the suggestions still waiting. Pure, so `node --test` can load it.
import type { OwnerRule } from '../data-rules.ts'

/**
 * The suggestions in the order the person first saw them, as rule ids, so a live update never reorders the rows under
 * the reader. `seen` is the order kept so far, suggestions that have left the list since included (their places say
 * what came after them). The first draw takes the list's own order (strongest first); a suggestion new to the list joins
 * right after `currentId`, the one the card shows, so a stronger new suggestion lands in "Up next" and never takes the
 * card. Returns `seen` itself when nothing is new.
 */
export function keepShownOrder(seen: readonly string[], sorted: readonly OwnerRule[], currentId: string | null): readonly string[] {
  const known = new Set(seen)
  const fresh = sorted.filter((rule) => !known.has(rule.id)).map((rule) => rule.id)
  if (fresh.length === 0) return seen
  const at = currentId === null ? -1 : seen.indexOf(currentId)
  if (at < 0) return [...seen, ...fresh]
  return [...seen.slice(0, at + 1), ...fresh, ...seen.slice(at + 1)]
}

/** The suggestions of `list` in the shown order; `order` comes from keepShownOrder over the same suggestions. */
export function inShownOrder(order: readonly string[], list: readonly OwnerRule[]): OwnerRule[] {
  const byId = new Map(list.map((rule) => [rule.id, rule]))
  return order.flatMap((id) => byId.get(id) ?? [])
}

/**
 * The suggestion the card shows (quality M1): the pointer's while it waits; else the next one after it in the shown
 * order, wrapping, when the pointer's has left the list (decided here, or on another computer), so the card moves to
 * the one after it, not back to the first; with no pointer yet, the first.
 */
export function currentIn(order: readonly string[], list: readonly OwnerRule[], pointer: string | null): OwnerRule | null {
  const listed = new Map(list.map((rule) => [rule.id, rule]))
  if (pointer !== null && listed.has(pointer)) return listed.get(pointer)!
  const at = pointer === null ? -1 : order.indexOf(pointer)
  if (at < 0) return list[0] ?? null
  for (let moved = 1; moved < order.length; moved++) {
    const next = listed.get(order[(at + moved) % order.length])
    if (next) return next
  }
  return null
}

/** Up to `count` suggestions after `current` in `list`, wrapping: "Up next", or with the list's length every other one. */
export function upNextAfter(list: readonly OwnerRule[], current: OwnerRule | null, count: number): OwnerRule[] {
  const at = current === null ? -1 : list.indexOf(current)
  return [...list.slice(at + 1), ...list.slice(0, Math.max(at, 0))].slice(0, count)
}
