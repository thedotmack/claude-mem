// Epoch values can arrive in seconds: a few hundred legacy rows were written
// that way and everything since in milliseconds. The viewer's formatters parse
// a seconds value raw as 1970, so every one of them normalizes first — the
// same rule as the worker's src/shared/epoch-ms.ts, copied because the browser
// bundle imports nothing from the worker sources.

import { describe, expect, it } from 'bun:test';
import { epochMs, formatDate, formatShortDate, formatShortTime, localDayKey, formatDayLabel } from '../../src/ui/viewer/utils/formatters';

// 2025-06-01 12:00 UTC in seconds, as the legacy rows stored it, and its twin.
const SECONDS = 1_748_788_800;
const MS = SECONDS * 1000;

describe('viewer formatters with a legacy seconds epoch', () => {
  it('epochMs multiplies seconds up and passes milliseconds through', () => {
    expect(epochMs(SECONDS)).toBe(MS);
    expect(epochMs(MS)).toBe(MS);
  });

  it('the formatters read a seconds epoch as its own instant, not 1970', () => {
    const year = new Date(MS).getFullYear();
    // Only these print the year; the rest assert parity with their ms twin.
    for (const rendered of [formatDate(SECONDS), localDayKey(SECONDS)]) {
      expect(rendered).toContain(String(year));
    }
    expect(formatShortDate(SECONDS)).toBe(formatShortDate(MS));
    expect(formatShortTime(SECONDS)).toBe(formatShortTime(MS));
    expect(localDayKey(SECONDS)).toBe(localDayKey(MS));
  });

  it('a seconds epoch from today reads as Today, not 1970', () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    expect(formatDayLabel(nowSeconds)).toContain('Today');
    expect(formatDayLabel(Date.now())).toContain('Today');
  });
});
