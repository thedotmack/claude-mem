
import os from 'os';
import path from 'path';
import { logger } from '../utils/logger.js';

/**
 * Parse a stored observation list column (`facts`, `concepts`, `files_read`,
 * `files_modified`) into its string entries. Columns outside the JSON-array
 * contract (#3423: a plain string such as a CJK fact or a single file path
 * stored verbatim) become one entry instead of being dropped, matching the
 * sibling parsers in `src/services/sync/string-list-field.ts` and
 * `src/ui/viewer/utils/stored-string-list.ts` — the timeline was the only
 * copy still discarding them.
 */
export function parseJsonArray(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    }
    if (typeof parsed === 'string') {
      return parsed.trim() ? [parsed] : [];
    }
    return [];
  } catch (err: unknown) {
    logger.debug('PARSER', 'Failed to parse JSON array, using plain string fallback', {
      preview: json?.substring(0, 50)
    }, err instanceof Error ? err : new Error(String(err)));
    return json.trim() ? [json] : [];
  }
}

// Some runtimes (Bun/JavaScriptCore on Windows with an unresolvable system time
// zone) throw `failed to initialize DateTimeFormat` from toLocale* calls. These
// helpers run inside the session-start context build, so a throw there loses the
// whole memory injection. Fall back to a fixed date/time instead of failing.
function guardInvalid(date: Date, build: (date: Date) => string): string {
  if (Number.isNaN(date.getTime())) return 'Invalid Date';
  return build(date);
}

// The 12-hour clock the folder-timeline parser (claude-md-utils) reads back: it
// matches only `H:MM AM/PM`, so a 24-hour fallback would drop the row's time and
// leave it at the day header's midnight. Uses UTC because the local zone is the
// thing that failed.
function isoClock(date: Date): string {
  const hours = date.getUTCHours();
  const period = hours < 12 ? 'AM' : 'PM';
  const minutes = date.getUTCMinutes().toString().padStart(2, '0');
  return `${hours % 12 || 12}:${minutes} ${period}`;
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function safeFormat(format: () => string, fallback: () => string): string {
  try {
    return format();
  } catch (err: unknown) {
    logger.debug('PARSER', 'Locale date formatter unavailable, using ISO fallback', {},
      err instanceof Error ? err : new Error(String(err)));
    return fallback();
  }
}

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
};
const TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: 'numeric', minute: '2-digit', hour12: true,
};
const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short', day: 'numeric', year: 'numeric',
};

/**
 * Reuse ICU formatters within one timeline render. Construct lazily so an
 * empty timeline does no locale work, and never share them across requests:
 * a later render must observe the current system time zone.
 */
export function createTimelineDateFormatters(locale = 'en-US') {
  const cached = (options: Intl.DateTimeFormatOptions, fallback: (date: Date) => string) => {
    let formatter: Intl.DateTimeFormat | undefined;
    return (dateInput: string | number): string => {
      const date = new Date(dateInput);
      return guardInvalid(date, d => safeFormat(
        () => (formatter ??= new Intl.DateTimeFormat(locale, options)).format(d),
        () => fallback(d),
      ));
    };
  };
  const hour12 = locale === 'en-US';
  return {
    formatDate: cached(DATE_OPTIONS, isoDay),
    formatTime: cached({ ...TIME_OPTIONS, hour12 }, isoClock),
    formatDateTime: cached({ ...DATE_TIME_OPTIONS, hour12 }, d => `${isoDay(d)} ${isoClock(d)}`),
  };
}

export function formatDateTime(dateInput: string | number): string {
  const date = new Date(dateInput);
  return safeFormat(
    () => date.toLocaleString('en-US', DATE_TIME_OPTIONS),
    () => guardInvalid(date, d => `${isoDay(d)} ${isoClock(d)}`)
  );
}

export function formatTime(dateInput: string | number): string {
  const date = new Date(dateInput);
  return safeFormat(
    () => date.toLocaleString('en-US', TIME_OPTIONS),
    () => guardInvalid(date, isoClock)
  );
}

/**
 * Shorten a formatTime() clock ("3:05 PM" -> "3:05p"). ICU 72+ (Node 20+,
 * recent Bun) puts U+202F NARROW NO-BREAK SPACE before the meridiem, so the
 * separator is matched as any whitespace rather than a literal space.
 */
export function compactTime(time: string): string {
  return time.toLowerCase().replace(/\s+([ap])m\b/g, '$1');
}

export function formatDate(dateInput: string | number): string {
  const date = new Date(dateInput);
  return safeFormat(
    () => date.toLocaleString('en-US', DATE_OPTIONS),
    () => guardInvalid(date, isoDay)
  );
}

/** The local calendar day of a stored UTC time, as `2026-10-04`. */
export function formatLocalIsoDay(dateInput: string | number | null | undefined): string {
  const date = new Date(dateInput ?? NaN);
  if (Number.isNaN(date.getTime())) return '';
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

/**
 * The system locale's date and time, exactly as a bare toLocaleString() prints
 * it, for records that can be from any year (search results, session context).
 * Guarded like the helpers above: on a host whose formatter cannot initialize,
 * an ISO date and a UTC clock.
 */
export function formatSystemLocaleDateTime(dateInput: string | number): string {
  const date = new Date(dateInput);
  return safeFormat(
    () => date.toLocaleString(),
    () => guardInvalid(date, d => `${isoDay(d)} ${isoClock(d)} UTC`)
  );
}

export function formatHeaderDateTime(now: Date = new Date()): string {
  return safeFormat(
    () => {
      const date = now.toLocaleDateString('en-CA');
      const time = now.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      }).toLowerCase().replace(/\s+/g, '');
      const tz = now.toLocaleTimeString('en-US', { timeZoneName: 'short' }).split(' ').pop();
      return `${date} ${time} ${tz}`;
    },
    () => guardInvalid(now, d => `${isoDay(d)} ${isoClock(d)} UTC`)
  );
}

const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/;

function isInside(relative: string, paths: typeof path.posix): boolean {
  return relative !== '..' && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative);
}

/**
 * How a file is labelled in context and search output: relative to the
 * project when it lives inside it, otherwise `~/...` when it lives under the
 * home directory. A file outside the project (`~/.ssh/config`, `~/.gemini/...`)
 * would otherwise render as a long `../../../../../../` climb that depends on
 * how deep the checkout is and does not say where the file is.
 */
export function toRelativePath(filePath: string, cwd: string, homeDir: string = os.homedir()): string {
  // A POSIX worker can render a Windows checkout. Require both paths to be
  // drive-qualified or UNC so a backslash in a POSIX file name stays literal.
  const paths = WINDOWS_ABSOLUTE.test(cwd) && WINDOWS_ABSOLUTE.test(filePath) ? path.win32 : path;
  if (!paths.isAbsolute(filePath)) {
    return filePath;
  }
  const fromCwd = paths.relative(cwd, filePath);
  if (isInside(fromCwd, paths)) {
    // Timeline labels are display text, not filesystem paths. Keep them stable
    // across Windows and POSIX, where path.relative uses different separators.
    // The project directory itself is an empty relative path; label it `.`.
    return fromCwd.split(paths.sep).join('/') || '.';
  }
  if (homeDir) {
    const fromHome = paths.relative(homeDir, filePath);
    if (fromHome && isInside(fromHome, paths)) {
      return `~/${fromHome.split(paths.sep).join('/')}`;
    }
  }
  return filePath;
}

export function extractFirstFile(
  filesModified: string | null,
  cwd: string,
  filesRead?: string | null
): string {
  const modified = parseJsonArray(filesModified);
  if (modified.length > 0) {
    return toRelativePath(modified[0], cwd);
  }

  if (filesRead) {
    const read = parseJsonArray(filesRead);
    if (read.length > 0) {
      return toRelativePath(read[0], cwd);
    }
  }

  return 'General';
}

export function estimateTokens(text: string | null): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export interface GroupByDateOptions {
  formatDate?: (value: string | number) => string;
  /**
   * Order of the day groups:
   * - 'asc' (default): oldest day first.
   * - 'desc': newest day first, for date_desc results.
   * - 'first-seen': the order in which each day's first item appears in `items`, so a
   *   relevance-ordered input stays relevance-ordered across day headers.
   */
  order?: 'asc' | 'desc' | 'first-seen';
}

export function groupByDate<T>(
  items: T[],
  getDate: (item: T) => string | number,
  options: GroupByDateOptions = {}
): Map<string, T[]> {
  const { order = 'asc' } = options;
  const formatDate = options.formatDate ?? createTimelineDateFormatters().formatDate;
  const itemsByDay = new Map<string, T[]>();
  for (const item of items) {
    const itemDate = getDate(item);
    const day = formatDate(itemDate);
    if (!itemsByDay.has(day)) {
      itemsByDay.set(day, []);
    }
    itemsByDay.get(day)!.push(item);
  }

  if (order === 'first-seen') {
    return itemsByDay;
  }

  // Day headings are display text and need not be parseable dates.
  // Place unparseable dates after valid days so NaN comparisons never break
  // comparator transitivity and misorder valid day groups.
  const sortedEntries = Array.from(itemsByDay.entries()).sort(([, a], [, b]) => {
    const aDate = new Date(getDate(a[0])).getTime();
    const bDate = new Date(getDate(b[0])).getTime();
    const aInvalid = Number.isNaN(aDate);
    const bInvalid = Number.isNaN(bDate);
    if (aInvalid || bInvalid) {
      if (aInvalid && bInvalid) return 0;
      return aInvalid ? 1 : -1;
    }
    return order === 'desc' ? bDate - aDate : aDate - bDate;
  });

  return new Map(sortedEntries);
}
