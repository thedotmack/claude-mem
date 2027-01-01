import { describe, it, expect } from 'bun:test';
import { mergeAndDeduplicateByProject, buildFeedItems, settledRowCount } from '../../src/ui/viewer/utils/data';
import { Observation, Summary, UserPrompt } from '../../src/ui/viewer/types';

const makeObservation = (overrides: Partial<Observation> = {}): Observation =>
  ({ id: 1, created_at_epoch: 1000, ...overrides }) as Observation;
const makeSummary = (overrides: Partial<Summary> = {}): Summary =>
  ({ id: 1, created_at_epoch: 1000, ...overrides }) as Summary;
const makePrompt = (overrides: Partial<UserPrompt> = {}): UserPrompt =>
  ({ id: 1, created_at_epoch: 1000, ...overrides }) as UserPrompt;

describe('settledRowCount', () => {
  const at = 1_760_000_000_000;

  it('stops where a kind with more to load ends, also inside one instant', () => {
    const items = buildFeedItems(
      // The stream added 7 on its own; the loaded page ends at 8.
      [makeObservation({ id: 7, created_at_epoch: at }), makeObservation({ id: 9, created_at_epoch: at }), makeObservation({ id: 8, created_at_epoch: at })],
      [makeSummary({ id: 5, created_at_epoch: at })],
      [makePrompt({ id: 3, created_at_epoch: at + 1 })]
    );
    expect(items.map(item => item.id)).toEqual([3, 9, 8, 7, 5]);
    expect(settledRowCount(items, [{ kind: 'observation', loadedTo: { at, id: 8 } }])).toBe(3);
    expect(settledRowCount(items, [{ kind: 'prompt', loadedTo: { at: at + 1, id: 3 } }])).toBe(1);
    expect(settledRowCount(items, [])).toBe(5);
  });
});

describe('buildFeedItems', () => {
  it('tags each item with its itemType', () => {
    const items = buildFeedItems(
      [makeObservation({ id: 1 })],
      [makeSummary({ id: 2 })],
      [makePrompt({ id: 3 })]
    );
    const byType = Object.fromEntries(items.map(i => [i.itemType, i]));
    expect(byType.observation.id).toBe(1);
    expect(byType.summary.id).toBe(2);
    expect(byType.prompt.id).toBe(3);
  });

  it('sorts combined items by created_at_epoch descending', () => {
    const items = buildFeedItems(
      [makeObservation({ id: 1, created_at_epoch: 100 })],
      [makeSummary({ id: 2, created_at_epoch: 300 })],
      [makePrompt({ id: 3, created_at_epoch: 200 })]
    );
    expect(items.map(i => i.id)).toEqual([2, 3, 1]);
  });

  it('sorts a converted seconds row by the instant it names, not its stored units', () => {
    // A restore or an import leaves a legacy row in seconds beside milliseconds rows.
    // This sort runs on every render of the feed, so comparing the raw value would put
    // the 2025 row after the 2024 one and undo the order the pages arrived in.
    const items = buildFeedItems(
      [makeObservation({ id: 1, created_at_epoch: 1_750_000_000 })],
      [makeSummary({ id: 2, created_at_epoch: 1_760_000_000_000 })],
      [makePrompt({ id: 3, created_at_epoch: 1_704_000_000_000 })]
    );
    expect(items.map(i => i.id)).toEqual([2, 1, 3]);
  });

  it('keeps the stored value on the row it sorts', () => {
    const items = buildFeedItems([makeObservation({ id: 1, created_at_epoch: 1_750_000_000 })], [], []);
    expect(items[0].created_at_epoch).toBe(1_750_000_000);
  });

  it('returns an empty array when given no items', () => {
    expect(buildFeedItems([], [], [])).toEqual([]);
  });
});

describe('mergeAndDeduplicateByProject (existing, regression guard)', () => {
  it('deduplicates by id, preferring live items first', () => {
    const live = [makeObservation({ id: 1, title: 'live' })];
    const paginated = [makeObservation({ id: 1, title: 'paginated' }), makeObservation({ id: 2 })];
    const result = mergeAndDeduplicateByProject(live, paginated);
    expect(result).toHaveLength(2);
    expect(result[0].title).toBe('live');
  });
});
