import { describe, it, expect, afterEach } from 'bun:test';
import path from 'node:path';

import {
  extractFirstFile,
  parseJsonArray,
  toRelativePath,
  groupByDate,
  formatDate,
  formatTime,
  formatDateTime,
  formatHeaderDateTime,
  formatSystemLocaleDateTime,
} from '../../src/shared/timeline-formatting.js';

describe('parseJsonArray', () => {
  it('keeps a plain-string stored value as a single entry', () => {
    expect(parseJsonArray('用户身份定位')).toEqual(['用户身份定位']);
  });

  it('keeps a plain-string file path as a single entry', () => {
    expect(parseJsonArray('src/plain.ts')).toEqual(['src/plain.ts']);
  });

  it('keeps a JSON string scalar as a single entry', () => {
    expect(parseJsonArray('"plain concept"')).toEqual(['plain concept']);
  });

  it('still returns [] for null, empty and blank input', () => {
    expect(parseJsonArray(null)).toEqual([]);
    expect(parseJsonArray('')).toEqual([]);
    expect(parseJsonArray('   ')).toEqual([]);
  });

  it('still returns [] for a blank JSON string scalar', () => {
    expect(parseJsonArray('"   "')).toEqual([]);
  });

  it('still returns [] for non-string JSON scalars', () => {
    expect(parseJsonArray('42')).toEqual([]);
    expect(parseJsonArray('true')).toEqual([]);
    expect(parseJsonArray('{"a":1}')).toEqual([]);
    expect(parseJsonArray('null')).toEqual([]);
  });

  it('still filters non-string entries out of JSON arrays', () => {
    expect(parseJsonArray('[null,17,{},"src/app.ts"]')).toEqual(['src/app.ts']);
  });

  it('drops blank entries inside JSON arrays, matching the viewer parser', () => {
    expect(parseJsonArray('["   ","src/a.ts",""]')).toEqual(['src/a.ts']);
  });
});

describe('toRelativePath', () => {
  const home = '/Users/test';
  const cwd = '/Users/test/Code/org/team/repo/packages/app';

  it('keeps files inside the project relative to it', () => {
    expect(toRelativePath(`${cwd}/src/index.ts`, cwd, home)).toBe('src/index.ts');
  });

  it('labels the project directory itself as .', () => {
    expect(toRelativePath(cwd, cwd, home)).toBe('.');
    expect(toRelativePath(`${cwd}/`, cwd, home)).toBe('.');
    expect(extractFirstFile(JSON.stringify([cwd]), cwd)).toBe('.');
  });

  it('uses forward slashes for native nested project paths on every OS', () => {
    const root = path.parse(process.cwd()).root;
    const project = path.join(root, 'Users', 'test', 'project');
    const file = path.join(project, 'src', 'components', 'Card.tsx');
    expect(toRelativePath(file, project, path.join(root, 'Users', 'test'))).toBe('src/components/Card.tsx');
  });

  it.each([
    ['C:\\Work\\App', 'c:/work/app/src/Card.tsx'],
    ['\\\\Office\\Share\\App', '\\\\office\\share\\App\\src\\Card.tsx'],
  ])('labels files from the Windows checkout %s on any host', (project, file) => {
    expect(extractFirstFile(JSON.stringify([file]), project)).toBe('src/Card.tsx');
    expect(toRelativePath(project, project)).toBe('.');
  });

  it('keeps paths outside a Windows checkout intact', () => {
    const project = 'C:\\Work\\App';
    for (const file of ['C:\\Work\\Application\\Card.tsx', 'D:\\Work\\App\\Card.tsx', 'src\\Card.tsx']) {
      expect(toRelativePath(file, project, '')).toBe(file);
    }
    const other = '\\\\Office\\Other\\App\\Card.tsx';
    expect(toRelativePath(other, '\\\\Office\\Share\\App', '')).toBe(other);
  });

  it.skipIf(process.platform === 'win32')('preserves a backslash inside a POSIX file name', () => {
    expect(toRelativePath(`${cwd}/src/one\\name.ts`, cwd, home)).toBe('src/one\\name.ts');
  });

  it('labels files outside the project but under home as ~/...', () => {
    expect(toRelativePath('/Users/test/.ssh/config', cwd, home)).toBe('~/.ssh/config');
    expect(toRelativePath('/Users/test/.gemini/settings.json', cwd, home)).toBe('~/.gemini/settings.json');
  });

  it('keeps an absolute path for files outside both the project and home', () => {
    expect(toRelativePath('/etc/hosts', cwd, home)).toBe('/etc/hosts');
  });

  it('does not mistake a sibling directory with a shared prefix for home', () => {
    expect(toRelativePath('/Users/tester/notes.md', cwd, home)).toBe('/Users/tester/notes.md');
  });

  it('leaves relative input untouched', () => {
    expect(toRelativePath('src/app.ts', cwd, home)).toBe('src/app.ts');
  });
});

describe('extractFirstFile', () => {
  const cwd = '/Users/test/project';

  it('should return first modified file as relative path', () => {
    const filesModified = JSON.stringify(['/Users/test/project/src/app.ts', '/Users/test/project/src/utils.ts']);

    const result = extractFirstFile(filesModified, cwd);

    expect(result).toBe('src/app.ts');
  });

  it('normalizes nested modified-file labels for timeline display', () => {
    const root = path.parse(process.cwd()).root;
    const project = path.join(root, 'Users', 'test', 'project');
    const file = path.join(project, 'src', 'components', 'Card.tsx');
    expect(extractFirstFile(JSON.stringify([file]), project)).toBe('src/components/Card.tsx');
  });

  it('should fall back to files_read when modified is empty', () => {
    const filesModified = JSON.stringify([]);
    const filesRead = JSON.stringify(['/Users/test/project/README.md']);

    const result = extractFirstFile(filesModified, cwd, filesRead);

    expect(result).toBe('README.md');
  });

  it('should return General when both are empty arrays', () => {
    const filesModified = JSON.stringify([]);
    const filesRead = JSON.stringify([]);

    const result = extractFirstFile(filesModified, cwd, filesRead);

    expect(result).toBe('General');
  });

  it('should return General when both are null', () => {
    const result = extractFirstFile(null, cwd, null);

    expect(result).toBe('General');
  });

  it('should return the plain-string modified file instead of General', () => {
    const result = extractFirstFile('src/plain.ts', cwd);

    expect(result).toBe('src/plain.ts');
  });

  it('should fall back to a plain-string files_read value when modified is empty', () => {
    const filesModified = JSON.stringify([]);
    const filesRead = 'src/read.ts';

    const result = extractFirstFile(filesModified, cwd, filesRead);

    expect(result).toBe('src/read.ts');
  });

  it('should treat a non-JSON modified value as a single plain path instead of falling back to read', () => {
    // A non-JSON column value is a plain stored string (#3423), not garbage to
    // skip: the sync and viewer parsers already keep it as one entry.
    const filesModified = 'src/plain.ts';
    const filesRead = JSON.stringify(['/Users/test/project/config.json']);

    const result = extractFirstFile(filesModified, cwd, filesRead);

    expect(result).toBe('src/plain.ts');
  });
});

describe('groupByDate', () => {
  interface TestItem {
    id: number;
    date: string;
  }

  it('should return empty map for empty array', () => {
    const items: TestItem[] = [];

    const result = groupByDate(items, (item) => item.date);

    expect(result.size).toBe(0);
  });

  it('should group items by formatted date', () => {
    const items: TestItem[] = [
      { id: 1, date: new Date(2025, 0, 4, 10).toISOString() },
      { id: 2, date: new Date(2025, 0, 4, 14).toISOString() },
    ];

    const result = groupByDate(items, (item) => item.date);

    expect(result.size).toBe(1);
    const dayItems = Array.from(result.values())[0];
    expect(dayItems).toHaveLength(2);
    expect(dayItems[0].id).toBe(1);
    expect(dayItems[1].id).toBe(2);
  });

  it('orders days by the source timestamps even when the headings are localized', () => {
    const original = Intl.DateTimeFormat;
    Intl.DateTimeFormat = new Proxy(original, {
      construct: (target, [, options]) => new target('zh-CN', options),
    });
    try {
      const dates = [3, 1, 2, 1].map(day => new Date(2026, 0, day, 12).toISOString());
      const groups = (order: 'asc' | 'desc' | 'first-seen') =>
        [...groupByDate(dates, date => date, { order }).values()];
      const [third, first, second] = dates;
      expect(groups('asc')).toEqual([[first, first], [second], [third]]);
      expect(groups('desc')).toEqual([[third], [second], [first, first]]);
      expect(groups('first-seen')).toEqual([[third], [first, first], [second]]);
    } finally {
      Intl.DateTimeFormat = original;
    }
  });

  it('should sort dates chronologically', () => {
    const items: TestItem[] = [
      { id: 1, date: new Date(2025, 0, 6, 10).toISOString() },
      { id: 2, date: new Date(2025, 0, 4, 10).toISOString() },
      { id: 3, date: new Date(2025, 0, 5, 10).toISOString() },
    ];

    const result = groupByDate(items, (item) => item.date);

    const dates = Array.from(result.keys());
    expect(dates).toHaveLength(3);
    expect(dates[0]).toContain('Jan 4');
    expect(dates[1]).toContain('Jan 5');
    expect(dates[2]).toContain('Jan 6');
  });

  it('should support descending date order', () => {
    const items: TestItem[] = [
      { id: 1, date: new Date(2025, 0, 6, 10).toISOString() },
      { id: 2, date: new Date(2025, 0, 4, 10).toISOString() },
      { id: 3, date: new Date(2025, 0, 5, 10).toISOString() },
    ];

    const result = groupByDate(items, (item) => item.date, { order: 'desc' });

    const dates = Array.from(result.keys());
    expect(dates).toHaveLength(3);
    expect(dates[0]).toContain('Jan 6');
    expect(dates[1]).toContain('Jan 5');
    expect(dates[2]).toContain('Jan 4');
  });

  it('should handle items from different days correctly', () => {
    const items: TestItem[] = [
      { id: 1, date: new Date(2025, 0, 4, 10).toISOString() },
      { id: 2, date: new Date(2025, 0, 5, 10).toISOString() },
      { id: 3, date: new Date(2025, 0, 4, 15).toISOString() },
      { id: 4, date: new Date(2025, 0, 5, 20).toISOString() },
    ];

    const result = groupByDate(items, (item) => item.date);

    expect(result.size).toBe(2);

    const dates = Array.from(result.keys());
    expect(dates[0]).toContain('Jan 4');
    expect(dates[1]).toContain('Jan 5');

    const jan4Items = result.get(dates[0])!;
    const jan5Items = result.get(dates[1])!;

    expect(jan4Items).toHaveLength(2);
    expect(jan5Items).toHaveLength(2);
    expect(jan4Items.map(i => i.id)).toEqual([1, 3]);
    expect(jan5Items.map(i => i.id)).toEqual([2, 4]);
  });

  it('should preserve item order within each date group', () => {
    const items: TestItem[] = [
      { id: 3, date: new Date(2025, 0, 4, 8).toISOString() },
      { id: 1, date: new Date(2025, 0, 4, 9).toISOString() },
      { id: 2, date: new Date(2025, 0, 4, 10).toISOString() },
    ];

    const result = groupByDate(items, (item) => item.date);

    const dayItems = Array.from(result.values())[0];
    expect(dayItems.map(i => i.id)).toEqual([3, 1, 2]);
  });

  it('should keep day-group encounter order with order first-seen', () => {
    const items: TestItem[] = [
      { id: 1, date: new Date(2025, 0, 6, 10).toISOString() },
      { id: 2, date: new Date(2025, 0, 4, 10).toISOString() },
      { id: 3, date: new Date(2025, 0, 5, 10).toISOString() },
    ];

    const result = groupByDate(items, (item) => item.date, { order: 'first-seen' });

    const dates = Array.from(result.keys());
    expect(dates[0]).toContain('Jan 6');
    expect(dates[1]).toContain('Jan 4');
    expect(dates[2]).toContain('Jan 5');
  });
});

describe('locale formatter fallbacks', () => {
  // Reproduce the Bun/JavaScriptCore-on-Windows failure where the runtime cannot
  // build a date formatter and every toLocale* call throws. Without the guard,
  // this throw kills the whole session-start context injection.
  const ts = '2025-01-04T21:34:56.000Z';
  let original: {
    string: typeof Date.prototype.toLocaleString;
    date: typeof Date.prototype.toLocaleDateString;
    time: typeof Date.prototype.toLocaleTimeString;
  } | null = null;

  function breakFormatters() {
    original = {
      string: Date.prototype.toLocaleString,
      date: Date.prototype.toLocaleDateString,
      time: Date.prototype.toLocaleTimeString,
    };
    const boom = () => { throw new TypeError('failed to initialize DateTimeFormat'); };
    Date.prototype.toLocaleString = boom as typeof Date.prototype.toLocaleString;
    Date.prototype.toLocaleDateString = boom as typeof Date.prototype.toLocaleDateString;
    Date.prototype.toLocaleTimeString = boom as typeof Date.prototype.toLocaleTimeString;
  }

  afterEach(() => {
    if (original) {
      Date.prototype.toLocaleString = original.string;
      Date.prototype.toLocaleDateString = original.date;
      Date.prototype.toLocaleTimeString = original.time;
      original = null;
    }
  });

  it('formatDate falls back to an ISO date', () => {
    breakFormatters();
    expect(formatDate(ts)).toBe('2025-01-04');
  });

  it('formatTime falls back to an AM/PM time the timeline parser can read', () => {
    breakFormatters();
    expect(formatTime(ts)).toBe('9:34 PM');
  });

  it('formatTime fallback keeps midnight and noon as 12', () => {
    breakFormatters();
    expect(formatTime('2025-01-04T00:05:00.000Z')).toBe('12:05 AM');
    expect(formatTime('2025-01-04T12:00:00.000Z')).toBe('12:00 PM');
  });

  it('formatDateTime falls back to an ISO date with an AM/PM time', () => {
    breakFormatters();
    expect(formatDateTime(ts)).toBe('2025-01-04 9:34 PM');
  });

  it('formatHeaderDateTime falls back to a date-time with UTC', () => {
    breakFormatters();
    expect(formatHeaderDateTime(new Date(ts))).toBe('2025-01-04 9:34 PM UTC');
  });

  it('formatSystemLocaleDateTime prints what a bare toLocaleString prints while the formatter works', () => {
    expect(formatSystemLocaleDateTime(ts)).toBe(new Date(ts).toLocaleString());
  });

  it('formatSystemLocaleDateTime falls back to an ISO date and a UTC clock, keeping the year', () => {
    breakFormatters();
    expect(formatSystemLocaleDateTime(ts)).toBe('2025-01-04 9:34 PM UTC');
    expect(formatSystemLocaleDateTime(Date.parse(ts))).toBe('2025-01-04 9:34 PM UTC');
  });

  it('returns Invalid Date for unparseable input when the formatter throws', () => {
    breakFormatters();
    expect(formatDate('not a date')).toBe('Invalid Date');
  });
});
