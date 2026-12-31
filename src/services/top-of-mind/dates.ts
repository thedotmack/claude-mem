// SPDX-License-Identifier: Apache-2.0
/**
 * The dates a top-of-mind item can carry: when it came up before it was marked.
 * No imports, so code that never opens the database can check one too.
 */
const MS_PER_DAY = 86_400_000;

/** A day (`2006-04-09`), a month (`2006-04`) or a year (`2006`): as exact as the source is. */
const TOP_OF_MIND_DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

/** The first moment of a date (UTC) and the first moment after it, or null when there is no such date. */
function dateSpan(value: string): { from: number; to: number } | null {
  const match = TOP_OF_MIND_DATE.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), match[2] ? Number(match[2]) - 1 : 0, match[3] ? Number(match[3]) : 1];
  const from = new Date(Date.UTC(year, month, day));
  // Date.UTC rolls February 30 over into March and reads year 50 as 1950: neither is the date that was written.
  if (from.getUTCFullYear() !== year || from.getUTCMonth() !== month || from.getUTCDate() !== day) return null;
  return {
    from: from.getTime(),
    to: match[3] ? from.getTime() + MS_PER_DAY : match[2] ? Date.UTC(year, month + 1, 1) : Date.UTC(year + 1, 0, 1),
  };
}

export function isTopOfMindDate(value: unknown): value is string {
  return typeof value === 'string' && dateSpan(value) !== null;
}

/**
 * The time a date counts from: its middle, or for the month or year still
 * running, the middle of what has passed. Null for a date still to come,
 * which is no use yet. A day starts 14 hours before it does in UTC: by then it
 * is that day somewhere.
 */
export function topOfMindDateEpoch(value: string, nowEpoch: number): number | null {
  const span = dateSpan(value);
  if (!span || span.from > nowEpoch + 14 * 3_600_000) return null;
  return (span.from + Math.max(span.from, Math.min(span.to, nowEpoch))) / 2;
}
