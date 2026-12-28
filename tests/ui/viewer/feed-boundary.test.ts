import { describe, expect, it } from 'bun:test';
import { feedBoundaryOf, feedCursorSide } from '../../../src/ui/viewer/utils/feed-boundary';

// A restore or an import leaves seconds rows beside milliseconds ones, and the
// feed orders both by the instant each names. 1_750_000_000 s and 1_760_000_000_000 ms
// are 2025 boundaries that differ only in the unit they were stored in.
const secondsRow = { id: 7, created_at_epoch: 1_750_000_000 };
const olderMsRow = { id: 2, created_at_epoch: 1_704_000_000_000 };

describe('viewer feed cursor', () => {
  it('reads a converted seconds row as its own instant', () => {
    expect(feedBoundaryOf(secondsRow)).toEqual({ at: 1_750_000_000_000, id: 7 });
    expect(feedBoundaryOf({ id: 8, created_at_epoch: 1_760_000_000_000 })).toEqual({ at: 1_760_000_000_000, id: 8 });
    expect(feedBoundaryOf(undefined)).toBeNull();
    expect(feedBoundaryOf({ id: 9, created_at_epoch: Number.NaN })).toBeNull();
  });

  it('keeps a newer seconds row inside a refreshed window that ends at an older milliseconds row', () => {
    const boundary = feedBoundaryOf(olderMsRow)!;
    // Stored values would read 1_750_000_000 < 1_704_000_000_000 and stop the refresh here.
    expect(feedCursorSide(secondsRow, boundary)).toBe('newer');
  });

  it('keeps its stop point when every row already uses milliseconds', () => {
    const boundary = feedBoundaryOf({ id: 3, created_at_epoch: 1_705_000_000_000 })!;
    expect(feedCursorSide({ id: 4, created_at_epoch: 1_706_000_000_000 }, boundary)).toBe('newer');
    expect(feedCursorSide({ id: 3, created_at_epoch: 1_705_000_000_000 }, boundary)).toBe('cursor');
    expect(feedCursorSide({ id: 2, created_at_epoch: 1_704_000_000_000 }, boundary)).toBe('older');
    // The id orders rows that share an instant: the cursor is the newest of them.
    expect(feedCursorSide({ id: 4, created_at_epoch: 1_705_000_000_000 }, boundary)).toBe('newer');
    expect(feedCursorSide({ id: 1, created_at_epoch: 1_705_000_000_000 }, boundary)).toBe('older');
  });

  it('places a seconds row by its instant against a seconds cursor', () => {
    const boundary = feedBoundaryOf({ id: 5, created_at_epoch: 1_750_000_100 })!;
    expect(feedCursorSide({ id: 6, created_at_epoch: 1_750_000_200 }, boundary)).toBe('newer');
    expect(feedCursorSide({ id: 4, created_at_epoch: 1_750_000_000 }, boundary)).toBe('older');
  });
});
