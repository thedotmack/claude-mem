// Longest stretch of index work before other requests get a turn. One page of 256
// records takes up to about 0.4 ms, and a hook waits at most 250 ms for an answer.
const SLICE_MS = 10;

/** Await the returned function between units of work: it lets other work run once a slice is used up. */
export function eventLoopSlices(): () => Promise<void> | undefined {
  let startedAt = performance.now();
  return () => {
    if (performance.now() - startedAt < SLICE_MS) return undefined;
    return new Promise<void>(resolve => setImmediate(resolve)).then(() => { startedAt = performance.now(); });
  };
}
