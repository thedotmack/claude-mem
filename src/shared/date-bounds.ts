import { AppError } from '../services/server/ErrorHandler.js';
import { DATE_ONLY_PATTERN, localDateBound } from './local-date-bound.js';

const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;
const EPOCH_MS_PATTERN = /^\d+$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const YEAR_OR_MONTH_PATTERN = /^(\d{4})(?:-(\d{2}))?$/;

/**
 * The first or last day of a year (`2025`) or month (`2025-10`), so that a range
 * includes all of it. Any other value comes back unchanged.
 */
export function wholePeriodDay(value: string, boundary: 'start' | 'end'): string {
  const match = YEAR_OR_MONTH_PATTERN.exec(value);
  if (!match) return value;
  const [, year, month = boundary === 'start' ? '01' : '12'] = match;
  const day = boundary === 'start' ? '01' : new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return `${year}-${month}-${day}`;
}

/**
 * Convert a date-range bound to an epoch for a `created_at_epoch` comparison.
 *
 * Only local search requests use the worker's calendar. Server filters and
 * stored corpus ranges keep UTC days. Both include the last millisecond.
 *
 * A value that is not a date throws a 400 `AppError`. It used to come back as
 * NaN, which binds as NULL in SQLite and silently matched nothing.
 */
export function resolveDateBound(
  value: string | number,
  boundary: 'start' | 'end',
  dayZone: 'utc' | 'local' = 'utc',
): number {
  if (typeof value === 'number') return requireValidEpoch(value, value, boundary);

  // Trim before classification so padding cannot change which time zone applies.
  const normalized = wholePeriodDay(value.trim(), boundary);
  // HTTP and MCP send epochs as strings. wholePeriodDay already expanded
  // four-digit years, so any remaining digits are milliseconds, even "0".
  if (EPOCH_MS_PATTERN.test(normalized)) return requireValidEpoch(Number(normalized), value, boundary);
  const date = dayZone === 'local' && DATE_ONLY_PATTERN.test(normalized)
    ? localDateBound(normalized, boundary)
    : new Date(normalized);
  const epoch = requireValidEpoch(isCalendarDatePrefix(normalized) ? date.getTime() : Number.NaN, value, boundary);
  if (dayZone === 'utc' && boundary === 'end' && DATE_ONLY_PATTERN.test(normalized)) {
    return epoch + MS_PER_DAY - 1;
  }
  return epoch;
}

/**
 * False when the value starts with a YYYY-MM-DD date that is not on the
 * calendar. `new Date("2025-02-30")` does not fail: it rolls over to March 2,
 * so a range ending on "February 30" silently ran into March.
 */
export function isCalendarDatePrefix(value: string): boolean {
  const match = ISO_DATE_PREFIX.exec(value);
  if (!match) return true;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Refuse a range that ends before it starts. No record can match one, so it would
 * read as a search with no matches.
 */
export function assertDateOrder(start: number | undefined, end: number | undefined): void {
  if (start === undefined || end === undefined || start <= end) return;
  throw new AppError('The start date is after the end date. Swap them, or drop one.', 400, 'INVALID_DATE');
}

// Rejects NaN and also anything a Date cannot hold (Infinity, beyond +/-8.64e15
// ms): a digit string of 309 nines reads as Infinity.
function requireValidEpoch(epoch: number, original: string | number, boundary: 'start' | 'end'): number {
  if (Number.isNaN(new Date(epoch).getTime())) {
    throw new AppError(
      `Invalid date for the ${boundary} of the range: ${JSON.stringify(original)}. Use an ISO date such as 2025-01-31 or 2025-01-31T08:00:00Z.`,
      400,
      'INVALID_DATE'
    );
  }
  return epoch;
}
