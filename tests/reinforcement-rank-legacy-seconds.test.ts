// SPDX-License-Identifier: Apache-2.0
//
// The epoch column holds mixed units historically (a few hundred legacy rows in
// seconds, see src/shared/epoch-ms.ts). A seconds-era row must score and order
// like its own instant, not like 1970: raw, its recency term decays to ~0, its
// creation day parses as 1970-01-01 so the seed day is never excluded from the
// reinforcement sum, and raw ordering puts it below every milliseconds row —
// even one written years earlier.

import { describe, it, expect } from 'bun:test';
import { blendedScore, rankByStrength, type Rankable } from '../src/services/reinforcement/rank.js';
import { isoDay } from '../src/services/reinforcement/strength.js';

const TODAY = new Date('2026-06-17T12:00:00Z');
const DAY = 86_400_000;

interface Row extends Rankable { id: number }

describe('blendedScore with a legacy seconds row', () => {
  it('scores a seconds row exactly like its milliseconds twin', () => {
    const ageDaysAgo = 40;
    const reinforcement = [40, 30, 12, 3].map(d => isoDay(new Date(TODAY.getTime() - d * DAY)));
    const msRow: Row = { id: 1, created_at_epoch: TODAY.getTime() - ageDaysAgo * DAY, reinforcement_dates: JSON.stringify(reinforcement) };
    const secondsRow: Row = { id: 2, created_at_epoch: Math.round(msRow.created_at_epoch / 1000), reinforcement_dates: msRow.reinforcement_dates };
    expect(blendedScore(secondsRow, TODAY, 0.5)).toBe(blendedScore(msRow, TODAY, 0.5));
  });

  it('does not parse a seconds row\u2019s creation day as 1970, so the seed day is excluded', () => {
    // The seed (creation) day sits in the history; with the 1970 bug the seed
    // day was never excluded and its reinforcement was counted twice.
    const createdMs = TODAY.getTime() - 10 * DAY;
    const seedDay = isoDay(new Date(createdMs));
    const withSeed: Row = { id: 1, created_at_epoch: Math.round(createdMs / 1000), reinforcement_dates: JSON.stringify([seedDay, '2026-06-10']) };
    const withoutSeed: Row = { id: 2, created_at_epoch: Math.round(createdMs / 1000), reinforcement_dates: JSON.stringify(['2026-06-10']) };
    expect(blendedScore(withSeed, TODAY, 1)).toBe(blendedScore(withoutSeed, TODAY, 1));
  });
});

describe('rankByStrength ordering with mixed units', () => {
  it('scores and keeps a 2025 seconds row above an older milliseconds row', () => {
    // A seconds-era row written in 2025 (stored ≈1.75e9) is really newer than a
    // milliseconds row from 2024 (stored ≈1.70e12); raw comparison scores it to
    // ~0 and orders it below. The pool arrives in raw SQL order (newest by raw
    // value first) and is wider than the count, so the scored selection runs:
    // the recency head keeps a (really newest), the seconds row must beat c on
    // score for the second slot.
    const a: Row = { id: 1, created_at_epoch: Date.UTC(2026, 5, 1) };
    const b: Row = { id: 2, created_at_epoch: Math.round(Date.UTC(2025, 5, 1) / 1000) };
    const c: Row = { id: 3, created_at_epoch: Date.UTC(2024, 0, 15) };
    const out = rankByStrength([a, c, b], 2, 0.5, TODAY);
    expect(out.map(o => o.id)).toEqual([1, 2]);
  });
});
