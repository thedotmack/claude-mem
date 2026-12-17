// How long a request has been going, as a value in whole units: the shared page words it in its English
// (live/to-shared-focus.ts). My Work's own pages show no running time since the design pass (Phase 6 took the timers
// off Home's rows; Phase 9's request page says when it started and when it shipped instead, Codex D07).
// Pure, with .ts imports, so `node --test` loads it.

/**
 * The unit a duration is told in: under a minute it has just started, then whole minutes, hours and days (the steps the
 * card has used since 15.x). The one definition; the shared page words each unit (live/to-shared-focus.ts).
 */
export type DurationUnit = 'just-started' | 'minutes' | 'hours' | 'days'

/** A duration in milliseconds as its unit and whole count (0 under a minute). */
export function durationIn(milliseconds: number): { unit: DurationUnit; count: number } {
  const minutes = Math.max(0, Math.floor(milliseconds / 60_000))
  if (minutes < 1) return { unit: 'just-started', count: 0 }
  if (minutes < 60) return { unit: 'minutes', count: minutes }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return { unit: 'hours', count: hours }
  return { unit: 'days', count: Math.floor(hours / 24) }
}
