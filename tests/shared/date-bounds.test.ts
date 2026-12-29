import { describe, it, expect } from 'bun:test';
import { resolveDateBound } from '../../src/shared/date-bounds.js';

describe('resolveDateBound', () => {
  it('passes numeric epochs through unchanged', () => {
    expect(resolveDateBound(1735689600000, 'start')).toBe(1735689600000);
    expect(resolveDateBound(1735689600000, 'end')).toBe(1735689600000);
  });

  it('reads digit-string epochs as milliseconds, even below four digits', () => {
    for (const value of ['0', '42', '100', ' 1735689600000 ']) {
      expect(resolveDateBound(value, 'start')).toBe(Number(value));
      expect(resolveDateBound(value, 'end')).toBe(Number(value));
    }
  });

  it('rejects non-dates', () => {
    for (const value of ['nope', '', 'tomorrow-ish']) {
      expect(() => resolveDateBound(value, 'start')).toThrow(/Invalid date/);
    }
    expect(() => resolveDateBound(Number.NaN, 'end')).toThrow(/Invalid date/);
  });

  it('rejects an epoch a Date cannot hold instead of returning Infinity', () => {
    for (const value of ['9'.repeat(309), '99999999999999999', Number.POSITIVE_INFINITY, 8.64e15 + 1]) {
      expect(() => resolveDateBound(value, 'start')).toThrow('Invalid date');
      expect(() => resolveDateBound(value, 'end')).toThrow('Invalid date');
    }
    expect(resolveDateBound(String(8.64e15), 'end')).toBe(8.64e15);
  });

  it('still reads a four-digit string as a year', () => {
    expect(resolveDateBound('2025', 'start')).toBe(Date.parse('2025-01-01T00:00:00.000Z'));
  });

  it('resolves a date-only start bound to the start of the day', () => {
    expect(resolveDateBound('2025-01-01', 'start')).toBe(Date.parse('2025-01-01T00:00:00.000Z'));
  });

  it('resolves a date-only end bound to the last millisecond of the day', () => {
    expect(resolveDateBound('2025-01-01', 'end')).toBe(Date.parse('2025-01-01T23:59:59.999Z'));
  });

  it('rejects a date that is not on the calendar instead of rolling it over', () => {
    for (const value of ['2025-02-29', '2025-02-30', '2025-04-31', '2025-02-30T08:00:00Z']) {
      expect(() => resolveDateBound(value, 'start')).toThrow('Invalid date');
      expect(() => resolveDateBound(value, 'end')).toThrow('Invalid date');
    }
    expect(resolveDateBound('2024-02-29', 'end')).toBe(Date.parse('2024-02-29T23:59:59.999Z'));
  });

  it('resolves a month or a year to its first and last day', () => {
    for (const [value, first, last] of [
      ['2025', '2025-01-01', '2025-12-31'],
      ['2025-10', '2025-10-01', '2025-10-31'],
      ['2025-04', '2025-04-01', '2025-04-30'],
      ['2025-02', '2025-02-01', '2025-02-28'],
      ['2024-02', '2024-02-01', '2024-02-29'],
      [' 2025-12 ', '2025-12-01', '2025-12-31'],
    ] as const) {
      for (const zone of ['utc', 'local'] as const) {
        expect(resolveDateBound(value, 'start', zone)).toBe(resolveDateBound(first, 'start', zone));
        expect(resolveDateBound(value, 'end', zone)).toBe(resolveDateBound(last, 'end', zone));
      }
    }
    for (const value of ['2025-00', '2025-13']) {
      expect(() => resolveDateBound(value, 'start')).toThrow('Invalid date');
      expect(() => resolveDateBound(value, 'end')).toThrow('Invalid date');
    }
  });

  it('leaves an end bound with an explicit time untouched', () => {
    const value = '2025-01-01T08:30:00.000Z';
    expect(resolveDateBound(value, 'end')).toBe(Date.parse(value));
  });
});

describe('whitespace-padded date bounds', () => {
  it('normalizes both local search and UTC boundaries in a non-UTC timezone', () => {
    const previousTZ = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      const midnight = Date.parse('2025-01-01T00:00:00.000Z');
      for (const value of [' 2025-01-01 ', '\t2025-01-01\n']) {
        expect(resolveDateBound(value, 'start', 'local')).toBe(Date.parse('2025-01-01T05:00:00.000Z'));
        expect(resolveDateBound(value, 'end', 'local')).toBe(Date.parse('2025-01-02T04:59:59.999Z'));
        expect(resolveDateBound(value, 'start')).toBe(midnight);
        expect(resolveDateBound(value, 'end')).toBe(midnight + 86_400_000 - 1);
      }
    } finally {
      if (previousTZ === undefined) delete process.env.TZ;
      else process.env.TZ = previousTZ;
    }
  });
});

it('includes the full local day across clock changes, including a repeated last hour', () => {
  const previousTZ = process.env.TZ;
  try {
    for (const [zone, day, hours] of [
      ['America/New_York', '2025-03-09', 23],
      ['America/New_York', '2025-11-02', 25],
      ['America/Santiago', '2025-04-05', 25],
    ] as const) {
      process.env.TZ = zone;
      const start = resolveDateBound(day, 'start', 'local');
      const end = resolveDateBound(day, 'end', 'local');
      expect(end - start + 1).toBe(hours * 3_600_000);
    }
  } finally {
    if (previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = previousTZ;
  }
});
