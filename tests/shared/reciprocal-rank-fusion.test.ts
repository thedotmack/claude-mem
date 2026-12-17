import { describe, expect, it } from 'bun:test';
import { RRF_K, fuseByReciprocalRank } from '../../src/shared/reciprocal-rank-fusion.js';

const row = (id: number, created_at_epoch = 0) => ({ id, created_at_epoch });

describe('fuseByReciprocalRank', () => {
  it('uses the conventional k of 60, as the server hybrid search always did', () => {
    expect(RRF_K).toBe(60);
  });

  it('ranks a row both lists hold above rows that one list ranks first', () => {
    // 1/62 + 1/62 for row 3 beats 1/61 for rows 1 and 2.
    const fused = fuseByReciprocalRank([[row(1), row(3)], [row(2), row(3)]]);
    expect(fused.map(entry => entry.id)).toEqual([3, 2, 1]);
  });

  it('gives an equal score to the newer row, then to the higher id', () => {
    const fused = fuseByReciprocalRank([[row(1, 100)], [row(2, 200)], [row(3, 200)]]);
    expect(fused.map(entry => entry.id)).toEqual([3, 2, 1]);
  });

  it('compares mixed legacy seconds and milliseconds by their actual instants', () => {
    const newer = row(1, Date.parse('2026-01-02T00:00:00Z') / 1000);
    const older = row(2, Date.parse('2025-01-01T00:00:00Z'));
    expect(fuseByReciprocalRank([[older], [newer]])).toEqual([newer, older]);
  });

  it('uses the id tiebreak when seconds and milliseconds describe the same instant', () => {
    const instant = Date.parse('2026-01-02T00:00:00Z');
    const seconds = row(2, instant / 1000);
    const milliseconds = row(1, instant);
    expect(fuseByReciprocalRank([[milliseconds], [seconds]])).toEqual([seconds, milliseconds]);
  });

  it('returns the other list unchanged when one list is empty', () => {
    const keyword = [row(4, 1), row(9, 3), row(2, 2)];
    expect(fuseByReciprocalRank([[], keyword])).toEqual(keyword);
  });

  it('counts a row once per list, at its first place', () => {
    const fused = fuseByReciprocalRank([[row(1), row(2), row(1)], [row(2)]]);
    expect(fused.map(entry => entry.id)).toEqual([2, 1]);
  });

  it('keeps the row objects of the first list that holds them', () => {
    const semantic = { id: 7, created_at_epoch: 5, source: 'semantic' };
    const keyword = { id: 7, created_at_epoch: 5, source: 'keyword' };
    expect(fuseByReciprocalRank([[semantic], [keyword]])).toEqual([semantic]);
  });

  it('lets a smaller k weigh the top places more', () => {
    // Row 2 is second in one list and fourth in the other.
    const lists = [[row(1), row(2)], [row(3), row(5), row(6), row(2)]];
    // k=60: 1/62 + 1/64 for row 2 beats 1/61 for rows 1 and 3.
    expect(fuseByReciprocalRank(lists, 60).map(entry => entry.id)).toEqual([2, 3, 1, 5, 6]);
    // k=0: 1/2 + 1/4 for row 2 loses to 1/1 for rows 1 and 3.
    expect(fuseByReciprocalRank(lists, 0).map(entry => entry.id)).toEqual([3, 1, 2, 5, 6]);
  });
});
