/**
 * One tick of a deadline, and so the most one sleep can add to it. A sleeping
 * Mac wakes for a moment many times a night, so it has to be small next to the
 * deadlines it counts: 5 s lets even 100 such wakes add under 9 min.
 */
export const AWAKE_TIME_TICK_MS = 5_000;

/**
 * Call `onPassed` once the machine has been awake for `deadlineMs`, or once
 * `wallClockLimitMs` has passed by the wall clock. Returns how to stop it.
 *
 * One long timer would count sleep: macOS's monotonic clock, which Bun's and
 * Node's timers read (mach_continuous_time), keeps running while a Mac sleeps.
 * A Mac that slept during an update woke past the whole deadline, and its
 * working installer was killed (14.1% of updates on US Macs between 1 and 7 at
 * night against 5.5% by day, 14 days to 2026-12-20). So the time is counted in
 * short ticks, and a sleep adds at most one of them.
 */
export function startAwakeTimeDeadline(limits: { deadlineMs: number; wallClockLimitMs?: number }, onPassed: () => void): () => void {
  const startedAt = Date.now();
  const wallClockLimitMs = limits.wallClockLimitMs ?? Infinity;
  let awakeMsLeft = limits.deadlineMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const scheduleNextTick = (): void => {
    const tickMs = Math.min(AWAKE_TIME_TICK_MS, awakeMsLeft);
    timer = setTimeout(() => {
      awakeMsLeft -= tickMs;
      if (awakeMsLeft <= 0 || Date.now() - startedAt >= wallClockLimitMs) onPassed();
      else scheduleNextTick();
    }, tickMs);
  };
  scheduleNextTick();
  return () => clearTimeout(timer);
}
