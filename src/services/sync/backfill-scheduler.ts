export type SweepOutcome = 'completed' | 'incomplete';

export interface BackfillSweepResult<T> {
  completed: T[];
  incomplete: T[];
  notStarted: T[];
  stoppedEarly: boolean;
}

export function orderByBacklogRemaining<T>(
  items: readonly T[],
  remainingOf: (item: T) => number,
  nameOf: (item: T) => string,
): T[] {
  return [...items].sort((a, b) => {
    const byRemaining = remainingOf(a) - remainingOf(b);
    if (byRemaining !== 0) return byRemaining;
    const nameA = nameOf(a);
    const nameB = nameOf(b);
    return nameA < nameB ? -1 : nameA > nameB ? 1 : 0;
  });
}

type BacklogKind = 'observations' | 'summaries' | 'prompts';

export function estimateBacklogRemaining(
  watermarks: {
    observations: number;
    summaries: number;
    prompts: number;
    pending?: Partial<Record<BacklogKind, readonly number[]>>;
    rebuildPending?: boolean;
  },
  countBehind: (kind: BacklogKind, watermark: number) => number,
  // Counts how many of the given pending ids still have a row to process.
  // Pending ids can outlive their rows (deleted, or moved to another
  // project); the backfill drops those without writing, so counting them
  // would inflate the estimate. Defaults to counting every id.
  existingPendingOf?: (kind: BacklogKind, idsAtOrBelowWatermark: readonly number[]) => number,
): number {
  const kinds: BacklogKind[] = ['observations', 'summaries', 'prompts'];
  let total = 0;
  for (const kind of kinds) {
    const watermark = watermarks.rebuildPending ? 0 : watermarks[kind];
    total += countBehind(kind, watermark);
    const pending = watermarks.pending?.[kind];
    if (pending) {
      const atOrBelow = pending.filter(id => id <= watermark);
      if (atOrBelow.length > 0) {
        total += existingPendingOf ? existingPendingOf(kind, atOrBelow) : atOrBelow.length;
      }
    }
  }
  return total;
}

export async function runBackfillSweep<T>(
  items: readonly T[],
  concurrency: number,
  runOne: (item: T) => Promise<SweepOutcome>,
  shouldContinue: () => boolean,
  onError?: (item: T, error: unknown) => void,
): Promise<BackfillSweepResult<T>> {
  const completed: T[] = [];
  const incomplete: T[] = [];
  let stoppedEarly = false;
  let cursor = 0;

  // Clamp to at least one worker: zero workers would strand every item
  // unstarted. A NaN concurrency truncates to NaN, so it falls back to one
  // worker instead of silently doing no work.
  const requested = Math.trunc(concurrency);
  const bounded = Number.isNaN(requested) ? 1 : Math.max(1, requested);
  const workerCount = Math.min(items.length, bounded);

  const worker = async (): Promise<void> => {
    for (;;) {
      if (cursor >= items.length) return;
      let proceed: boolean;
      try {
        proceed = shouldContinue();
      } catch {
        proceed = false;
      }
      if (!proceed) {
        stoppedEarly = true;
        return;
      }
      // The shared cursor advances synchronously between awaits, so pulls
      // stay atomic on the single JavaScript thread — no lock needed.
      const item = items[cursor++]!;
      try {
        const outcome = await runOne(item);
        if (outcome === 'completed') {
          completed.push(item);
        } else {
          incomplete.push(item);
        }
      } catch (error) {
        try {
          onError?.(item, error);
        } catch {
          // Error reporting must never abort the sweep.
        }
        incomplete.push(item);
      }
    }
  };

  const workers: Promise<void>[] = [];
  for (let i = 0; i < workerCount; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);

  return {
    completed,
    incomplete,
    notStarted: items.slice(cursor),
    stoppedEarly,
  };
}
