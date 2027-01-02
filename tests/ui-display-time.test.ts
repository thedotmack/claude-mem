import { afterAll, beforeAll, describe, expect, it, setSystemTime } from 'bun:test';
import { setLocale, type Locale } from '../src/ui/i18n/core';
import { clockTime, displayRecordedDate, displayTime, periodWords, todayWords } from '../src/ui/my-work/src/lib/display-time';
import { datedHeading, storyHeadingInReaderClock } from '../src/ui/my-work/src/live/build-story';
import { joinNames } from '../src/ui/my-work/src/setup/format';
import { formatDayLabel } from '../src/ui/viewer/utils/formatters';

/**
 * The instant this process's clock reads while displayTime words a fixed instant (it takes no `now`; it reads
 * Date.now()), the one the page's clock reads in focus-area-page.browser.test.ts: a day of 2026 that is not the
 * instant's own day, so "3 nov., 15:45" holds on any run date. On the real clock it read "3 nov. 2026, 15:45" from
 * 2027-01-01, and "15:45" on 2026-11-03 (Phase 6 re-verify).
 */
const PINNED_NOW = '2026-11-17T10:00:00-08:00';

// My Work shows model-written display dates such as "Today 3:45 pm"; only the UI language changes how they read.
describe('displayTime', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  beforeAll(() => {
    setSystemTime(new Date(PINNED_NOW));
    let stored: string | null = null;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
      getItem: () => stored,
      setItem: (_key: string, value: string) => { stored = value; },
    } } });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { lang: 'en' } } });
  });
  afterAll(() => {
    setSystemTime();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument); else Reflect.deleteProperty(globalThis, 'document');
  });

  it('leaves English as written', () => {
    setLocale('en');
    expect(displayTime('Today 3:45 pm')).toBe('Today 3:45 pm');
  });

  it("says a saved month's first and last day in the reader's language", () => {
    const months = ['Sep 18 – Oct 18', 'Dec 18, 2025 – Jan 17, 2026', 'Aug 18 – Sep 17, 2025', 'From Oct 19', '31 days to Oct 18'];
    setLocale('en');
    expect(months.map(periodWords)).toEqual(months);
    setLocale('ko');
    expect(months.map(periodWords)).toEqual(['9월 18일~10월 18일', '2025년 12월 18일~2026년 1월 17일', '2025년 8월 18일~9월 17일', '10월 19일부터', '10월 18일까지 31일']);
    setLocale('fr');
    expect(periodWords(months[0])).toBe('18 sept. – 18 oct.');
    for (const locale of ['ru', 'ja', 'zh-CN', 'tr', 'pt-BR'] as const) {
      setLocale(locale);
      for (const month of months) expect(periodWords(month)).not.toMatch(/Jan |Aug|Sep |Oct|Dec|From|days/);
    }
  });

  it('puts 오전/오후 before the time and localizes dates in Korean', () => {
    setLocale('ko');
    expect(displayTime('Today 3:45 pm')).toBe('오늘 오후 3:45');
    expect(displayTime('Yesterday 9:05am')).toBe('어제 오전 9:05');
    expect(displayTime('Nov 3')).toBe('11월 3일');
  });

  it('puts ÖÖ/ÖS before the time and localizes dates in Turkish', () => {
    setLocale('tr');
    expect(displayTime('Today 3:45 pm')).toBe('Bugün ÖS 3:45');
    expect(displayTime('Yesterday 9:05am')).toBe('Dün ÖÖ 9:05');
    expect(displayTime('Nov 3')).toBe('3 Kas');
  });

  // Since the one formatter (Phase 6 fix V3), a clock is Intl's in the reader's language, the half of the day first in
  // Chinese, as recorded instants (clockTime) already read; English words are no longer swapped one by one ("3:45 下午").
  it('says a Chinese clock as Intl does, the half of the day first', () => {
    setLocale('zh-CN');
    expect(displayTime('Today 3:45 pm')).toBe('今天 下午3:45');
    expect(displayTime('Nov 3')).toBe('11月3日');
  });

  it('uses French dates and a 24-hour clock', () => {
    setLocale('fr');
    expect(displayTime('Today 3:45 pm')).toBe('Aujourd’hui 15:45');
    expect(displayTime('Yesterday 9:05am')).toBe('Hier 09:05');
    expect(displayTime('12:00 am')).toBe('00:00');
    expect(displayTime('12:00 pm')).toBe('12:00');
    expect(displayTime('Nov 3')).toBe('3 nov.');
    // An ISO time reads as clockTime words it (the one formatter, Phase 6 fix V3): the day and the clock joined by the
    // catalog's "{date}, {time}", the classic viewer's own French join, not Intl's medium date ("3 nov. 2026 à 15:45").
    const date = new Date(2026, 10, 3, 15, 45);
    expect(displayTime(date.toISOString())).toBe('3 nov., 15:45');
    expect(displayTime(date.toISOString())).toBe(clockTime(date.toISOString())!.short);
  });

  it('shows Brazilian Portuguese day labels and a 24-hour clock in My Work', () => {
    setLocale('pt-BR');
    expect(displayTime('Today 3:45 pm')).toBe('Hoje 15:45');
    expect(displayTime('Yesterday 9:05am')).toBe('Ontem 09:05');
    expect(displayTime('Nov 3, 3:45 pm')).toBe('3 de nov., às 15:45');
  });

  it('shows Russian day labels and a 24-hour clock in My Work', () => {
    setLocale('ru');
    expect(displayTime('Today 3:45 pm')).toBe('Сегодня 15:45');
    expect(displayTime('Yesterday 9:05am')).toBe('Вчера 09:05');
    expect(displayTime('Nov 3')).toBe('3 нояб.');
    // An ISO time reads as clockTime words it: the day and the clock joined by the catalog's "{date}, {time}".
    const date = new Date(2026, 10, 3, 15, 45);
    expect(displayTime(date.toISOString())).toBe('3 нояб., 15:45');
    expect(displayTime(date.toISOString())).toBe(clockTime(date.toISOString())!.short);
  });

  it('words relative days and times in Japanese', () => {
    setLocale('ja');
    expect(displayTime('Today 3:05 pm')).toBe('今日 15:05');
    expect(displayTime('Yesterday 9:05am')).toBe('昨日 09:05');
    expect(displayTime('12:00 am')).toBe('00:00');
    expect(displayTime('Nov 3, 3:05 pm')).toBe('11月3日 15:05');
  });

  const rangeLocales = ['ja', 'zh-CN', 'ko', 'fr', 'pt-BR', 'ru', 'tr'] as const;
  const rangeInputs = ['Nov 9-10', 'Nov 9–10', 'Nov 9 - 10', 'Nov 9 – 10'];
  const nov9 = new Date(2024, 10, 9);
  const nov10 = new Date(2024, 10, 10);

  function expectLocalizedRange(actual: string, locale: Locale, month: string, start: Date, end: Date) {
    const dates = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
    expect(actual).toBe(dates.formatRange(start, end));

    // An interval can use padded days and a different month form or order from a single date.
    const parts = dates.formatRangeToParts(start, end);
    expect(actual).toBe(parts.map(part => part.value).join(''));
    const days = parts.filter(part => part.type === 'day');
    expect(days).toHaveLength(2);
    expect(Number(days.find(part => part.source === 'startRange')?.value)).toBe(start.getDate());
    expect(Number(days.find(part => part.source === 'endRange')?.value)).toBe(end.getDate());

    expect(actual).not.toContain(month);
    const single = dates.format(start);
    for (const separator of ['-', '–', ' - ', ' – ']) {
      expect(actual).not.toBe(`${single}${separator}${end.getDate()}`);
    }
  }

  it('localizes entire same-month day ranges across locales without mixed-language fragments', () => {
    for (const locale of rangeLocales) {
      setLocale(locale);
      for (const input of rangeInputs) {
        expectLocalizedRange(displayTime(input), locale, 'Nov', nov9, nov10);
      }
    }

    setLocale('ja');
    expectLocalizedRange(displayTime('Feb 28-29'), 'ja', 'Feb', new Date(2024, 1, 28), new Date(2024, 1, 29));
  });

  it('keeps English ranges as written, including the Build story page’s first entry', () => {
    setLocale('en');
    for (const input of rangeInputs) expect(displayTime(input)).toBe(input);
    const { date } = datedHeading('Nov 13-14: first entry');
    expect(displayRecordedDate(date!, '2026-11-17T02:12:00Z')).toBe('Nov 13-14');
  });

  it('localizes same-month build story heading ranges through displayRecordedDate', () => {
    const writtenAtIso = '2026-11-17T02:12:00Z';
    for (const input of rangeInputs) {
      const { date, title } = datedHeading(`${input}: ponytail test-suite review`);
      expect(date).toBe(input);
      expect(title).toBe('ponytail test-suite review');
      setLocale('en');
      expect(displayRecordedDate(date!, writtenAtIso)).toBe(input);
      for (const locale of rangeLocales) {
        setLocale(locale);
        expectLocalizedRange(displayRecordedDate(date!, writtenAtIso), locale, 'Nov', nov9, nov10);
      }
    }
  });

  it('keeps impossible single days as written instead of rolling them into another month', () => {
    for (const locale of ['en', 'fr', 'ja'] as const) {
      setLocale(locale);
      for (const stamp of ['Jan 0', 'Apr 31', 'Feb 30, 3:45 pm']) {
        expect(displayTime(stamp)).toBe(stamp);
      }
      const day = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
      expect(displayTime('Feb 29')).toBe(day.format(new Date(2024, 1, 29)));
    }
  });

  it('preserves unrelated headings, cross-month ranges, clock separators, and invalid ranges', () => {
    const writtenAtIso = '2026-11-17T02:12:00Z';
    const pinnedNow = Date.parse(PINNED_NOW);
    const instant = new Date('2026-11-17T01:13:00Z');
    const utcHeading = storyHeadingInReaderClock('Nov 17 01:13', writtenAtIso, pinnedNow);
    expect(utcHeading).not.toBeNull();

    for (const [locale, join] of [['ja', ' '], ['fr', ', ']] as const) {
      setLocale(locale);
      const day = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
      const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
      const expected = `${day.format(instant)}${join}${clock.format(instant)}`;
      expect(displayTime(utcHeading!)).toBe(expected);
      const recorded = displayRecordedDate('Nov 17 01:13', writtenAtIso, pinnedNow);
      expect(recorded).toBe(expected);
      expect(recorded).toMatch(/\d{2}:\d{2}/);
      expect(displayRecordedDate('Nov 15', writtenAtIso, pinnedNow)).toBe(day.format(new Date(2024, 10, 15)));
      expect(displayRecordedDate('Oct 5-Nov 9', writtenAtIso, pinnedNow)).toBe(`${day.format(new Date(2024, 9, 5))}-${day.format(nov9)}`);
      expect(displayTime('Nov 9 - 10:05 pm')).toBe(`${day.format(nov9)} - 22:05`);

      // Reversed or impossible calendar ranges never throw and are never half-translated.
      for (const invalid of ['Nov 10-9', 'Nov 9-31', 'Nov 0-10', 'Feb 28-30', 'Nov 9-2026']) {
        expect(displayTime(invalid)).toBe(invalid);
      }
      expect(displayTime('')).toBe('');
      expect(displayTime('not yet confirmed')).toBe('not yet confirmed');
    }

    setLocale('en');
    expect(displayRecordedDate('Oct 5-Nov 9', writtenAtIso, pinnedNow)).toBe('Oct 5-Nov 9');
  });
});

// G9 and plan rule 9: a recorded instant reads in the person's own clock, short, with the full stamp for its tooltip.
describe('clockTime', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  beforeAll(() => {
    let stored: string | null = null;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
      getItem: () => stored,
      setItem: (_key: string, value: string) => { stored = value; },
    } } });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { lang: 'en' } } });
  });
  afterAll(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument); else Reflect.deleteProperty(globalThis, 'document');
  });
  // Local wall-clock instants, so the expectations hold in any time zone the tests run in.
  const evening = new Date(2026, 10, 16, 18, 9, 24);
  const iso = evening.toISOString();

  it('reads "6:09 pm" in English on the same day, with the date on another day', () => {
    setLocale('en');
    expect(clockTime(iso, evening.getTime())?.short).toBe('6:09 pm');
    // Another day adds the date, joined by the catalog's "{date}, {time}" (Phase 6 fix V3) whatever the runtime's own
    // join is (newer ICU writes "Nov 16 at 6:09 PM"), so every language joins its own way and English reads the same.
    expect(clockTime(iso, new Date(2026, 10, 17, 9, 0).getTime())?.short).toBe('Nov 16, 6:09 pm');
    expect(clockTime(iso, new Date(2026, 10, 17, 9, 0).getTime())?.short).toStartWith('Nov 16');
    expect(clockTime(iso, evening.getTime())?.full).toBe(new Intl.DateTimeFormat('en', { dateStyle: 'full', timeStyle: 'long' }).format(evening));
  });

  it('follows each language’s clock: 24-hour French, the half of the day first in Korean', () => {
    setLocale('fr');
    expect(clockTime(iso, evening.getTime())?.short).toBe('18:09');
    setLocale('ko');
    expect(clockTime(iso, evening.getTime())?.short).toBe(new Intl.DateTimeFormat('ko', { hour: 'numeric', minute: '2-digit', hour12: true }).format(evening));
    expect(clockTime(iso, evening.getTime())?.short.startsWith('오후')).toBe(true);
  });

  it('reads recorded instants with a Japanese day label and a 24-hour clock', () => {
    setLocale('ja');
    const date = new Date(2026, 11, 6, 15, 5);
    const tomorrow = new Date(2026, 11, 7, 9, 0);
    expect(clockTime(date.toISOString(), date.getTime())?.short).toBe('15:05');
    expect(clockTime(date.toISOString(), tomorrow.getTime())?.short).toBe('12月6日 15:05');
    expect(formatDayLabel(date.getTime(), date.getTime())).toBe('今日 · 12月6日');
    expect(formatDayLabel(date.getTime(), tomorrow.getTime())).toBe('昨日 · 12月6日');
  });

  it('adds the year to a day that is not this year’s, so last year’s time never reads as this year’s', () => {
    const lastYear = new Date(2025, 10, 16, 18, 9).toISOString();
    const thisYearNow = new Date(2026, 10, 17, 9, 0).getTime();
    setLocale('en');
    expect(clockTime(lastYear, thisYearNow)?.short).toBe('Nov 16, 2025, 6:09 pm');
    setLocale('fr');
    expect(clockTime(lastYear, thisYearNow)?.short).toBe('16 nov. 2025, 18:09');
    setLocale('en');
    expect(clockTime(iso, thisYearNow)?.short).toBe('Nov 16, 6:09 pm');
  });

  it('refuses anything that is not an ISO time, so a raw stamp is never shown as a time', () => {
    setLocale('en');
    expect(clockTime('not yet confirmed')).toBeNull();
    expect(clockTime('Today 3:45 pm')).toBeNull();
    expect(clockTime('2026-13-45T99:00:00Z')).toBeNull();
  });
});

// The home page's date beside its title (design pass Phase 6): today in the reader's words, and the same day as a
// <time>'s dateTime, both from the reader's own clock.
describe('todayWords', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  beforeAll(() => {
    let stored: string | null = null;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
      getItem: () => stored,
      setItem: (_key: string, value: string) => { stored = value; },
    } } });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { lang: 'en' } } });
  });
  afterAll(() => {
    setLocale('en');
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument); else Reflect.deleteProperty(globalThis, 'document');
  });
  // Local wall-clock instants, so the day holds in any time zone the tests run in: late on a Saturday, and early on a
  // day whose month and day have one digit.
  const lateSaturday = new Date(2026, 10, 28, 23, 30).getTime();
  const earlyInJanuary = new Date(2027, 0, 5, 0, 5).getTime();

  it('says the local day short with its weekday in English, and the same day as YYYY-MM-DD', () => {
    setLocale('en');
    expect(todayWords(lateSaturday)).toEqual({ short: 'Sat, Nov 28', iso: '2026-11-28' });
    expect(todayWords(earlyInJanuary)).toEqual({ short: 'Tue, Jan 5', iso: '2027-01-05' });
  });

  it('says the day in the reader\'s language; the machine-read day does not change with it', () => {
    setLocale('fr');
    const french = todayWords(lateSaturday);
    expect(french.short).toBe(new Intl.DateTimeFormat('fr', { weekday: 'short', month: 'short', day: 'numeric' }).format(lateSaturday));
    expect(french.short).not.toContain('Sat');
    expect(french.iso).toBe('2026-11-28');
  });

  it('puts the Japanese weekday in full-width parentheses', () => {
    setLocale('ja');
    expect(todayWords(lateSaturday)).toEqual({ short: '11月28日（土）', iso: '2026-11-28' });
  });
});

it('joins Japanese agent names with ideographic commas', () => {
  expect(joinNames(['Claude Code', 'Codex', 'Gemini CLI'], 'ja')).toBe('Claude Code、Codex、Gemini CLI');
  expect(joinNames(['Claude Code'], 'ja')).toBe('Claude Code');
  expect(joinNames([], 'ja')).toBe('');
});
