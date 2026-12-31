import { describe, expect, it } from 'bun:test';
import {
  LOG_COMPONENT_KEYS, LOG_LEVEL_KEYS, LOG_SEVERITIES, LOGS_VIEW_STATES, LOGS_VIEW_STATE_WORDS, SEVERITY_LEVELS, componentChip,
  countLevels, logLineFilter, logFileName, logsViewState, parseLogText, searchLogLines, severityCount, timeOfDay, type LogFilters,
} from '../../src/ui/viewer/utils/logs-display';
import { hasEveryWord } from '../../src/ui/viewer/utils/search';
import { formatShortTime } from '../../src/ui/viewer/utils/formatters';
import { describeRefusedResponse } from '../../src/ui/viewer/utils/save-error';
import { isAllowed, json as gateJson } from '../../services/viewer-host/src/gate';

const record = (time: string, level: string, component: string, message: string) => `[2026-11-16 ${time}] [${level.padEnd(5)}] [${component.padEnd(6)}] ${message}`;

const TEXT = [
  '    "OWNED_PAYLOAD_TAIL"', // a tail that starts inside a record: no record above it
  record('18:12:41.118', 'ERROR', 'WORKER', 'reviews: database is locked'),
  '  Error: database is locked',
  '    at step (db.ts:1:1)',
  record('18:12:42.001', 'WARN', 'QUEUE', '[session-151155] queue depth 69'),
  record('18:12:43.002', 'INFO', 'HOOK', '✓ Drained hook spool'),
  record('18:12:44.003', 'DEBUG', 'SDK', '→ request sent'),
].join('\n');

const allOn = (): LogFilters => ({ levels: new Set(LOG_LEVEL_KEYS), components: new Set(LOG_COMPONENT_KEYS), alignmentOnly: false });

describe('logs page: reading the log text', () => {
  it('keeps errors with Unicode separators in their message separate from the preceding record', () => {
    for (const message of ['failed\u2028retry', 'failed\u2029retry']) {
      const lines = parseLogText([
        record('18:12:41.118', 'INFO', 'HOOK', 'started'),
        record('18:12:42.001', 'ERROR', 'DB', message),
      ].join('\n'));
      expect(lines[1]).toMatchObject({ level: 'ERROR', component: 'DB', message });
    }
  });

  it('reads CRLF and mixed line endings with the same record boundaries as LF', () => {
    const expected = parseLogText(TEXT);
    for (const text of [TEXT.replaceAll('\n', '\r\n'), TEXT.replace('locked\n', 'locked\r\n')]) {
      const lines = parseLogText(text);
      expect(countLevels(lines)).toEqual({ DEBUG: 1, INFO: 1, WARN: 1, ERROR: 1 });
      expect(lines).toEqual(expected);
    }
  });

  it('gives a stack or payload line its record\'s level and component, and leaves a line before any record without them', () => {
    const lines = parseLogText(TEXT);
    expect(lines).toHaveLength(7);
    expect([lines[0].raw, lines[0].level, lines[0].component, lines[0].timestamp]).toEqual(['    "OWNED_PAYLOAD_TAIL"', undefined, undefined, undefined]);
    expect(lines[1]).toMatchObject({ timestamp: '2026-11-16 18:12:41.118', level: 'ERROR', component: 'WORKER', message: 'reviews: database is locked' });
    for (const continued of [lines[2], lines[3]]) {
      expect([continued.level, continued.component, continued.timestamp]).toEqual(['ERROR', 'WORKER', undefined]);
    }
    expect(lines[4]).toMatchObject({ level: 'WARN', component: 'QUEUE', correlationId: 'session-151155', message: 'queue depth 69' });
    expect(lines[5].mark).toBe('success');
    expect(lines[6].mark).toBe('dataIn');
    expect(parseLogText('')).toEqual([]);
  });

  it('keys a line by its own text, so an opened row stays open when older lines leave the window', () => {
    const before = parseLogText(TEXT);
    const after = parseLogText(TEXT.split('\n').slice(2).join('\n') + '\n' + record('18:12:45.004', 'INFO', 'DB', 'later'));
    const key = before.find(line => line.message === 'queue depth 69')!.key;
    expect(after.some(line => line.key === key)).toBe(true);
    // Two identical records in one millisecond still get different keys.
    const twice = parseLogText([record('18:00:00.000', 'INFO', 'DB', 'same'), record('18:00:00.000', 'INFO', 'DB', 'same')].join('\n'));
    expect(new Set(twice.map(line => line.key)).size).toBe(2);
  });

  it('keeps a numbered repeat distinct from a message ending in #1', () => {
    const entry = record('18:00:00.000', 'INFO', 'DB', 'step');
    const lines = parseLogText([entry, entry, `${entry}#1`].join('\n'));
    expect(new Set(lines.map(line => line.key)).size).toBe(lines.length);
  });

  it('counts entries per level over every loaded line, not the stack lines under them and not only the shown ones', () => {
    expect(countLevels(parseLogText(TEXT))).toEqual({ DEBUG: 1, INFO: 1, WARN: 1, ERROR: 1 });
  });

  it('counts each severity choice from the one count per level: every entry, the warnings, the errors', () => {
    const counts = countLevels(parseLogText(TEXT));
    expect(LOG_SEVERITIES.map(severity => severityCount(counts, severity))).toEqual([4, 1, 1]);
    expect(severityCount({ DEBUG: 3, INFO: 900, WARN: 27, ERROR: 2 }, 'all')).toBe(932);
    // "All levels" is every level the logger writes, one list, not a second one typed here.
    expect(SEVERITY_LEVELS.all).toBe(LOG_LEVEL_KEYS);
    expect([SEVERITY_LEVELS.warn, SEVERITY_LEVELS.error]).toEqual([['WARN'], ['ERROR']]);
  });

  it('files a component without a choice of its own under Other', () => {
    expect(componentChip('QUEUE')).toBe('OTHER');
    expect(componentChip('CHROMA_SYNC')).toBe('OTHER');
    expect(componentChip('WORKER')).toBe('WORKER');
  });
});

describe('logs page: filters and search', () => {
  const lines = parseLogText(TEXT);
  const shown = (filters: Partial<LogFilters>) => lines.filter(logLineFilter({ ...allOn(), ...filters })).map(line => line.raw);

  it('reuses a multi-word query across lines without carrying matches between them', () => {
    const rows = parseLogText(['café done', 'café', 'done', 'DONE café'].join('\n'));
    expect(searchLogLines(rows, 'CAFE\u0301 done')).toEqual([rows[0], rows[3]]);
  });

  it('shows every line, the orphan too, while every level and component is on', () => {
    expect(shown({})).toHaveLength(7);
  });

  it('keeps a record\'s stack lines with it and hides the orphan once a level or component is off', () => {
    const errorsOnly = shown({ levels: new Set(SEVERITY_LEVELS.error) });
    expect(errorsOnly).toEqual(lines.slice(1, 4).map(line => line.raw));
    expect(shown({ components: new Set(['OTHER'] as const) })).toEqual([lines[4].raw]);
  });

  it('finds lines with every word of the search, in any case', () => {
    expect(searchLogLines(lines, 'DATABASE locked')).toEqual([lines[1], lines[2]]);
    expect(searchLogLines(lines, 'nothing-like-this')).toEqual([]);
    expect(searchLogLines(lines, '   ')).toEqual(lines);
    expect(hasEveryWord('Queue depth 69', '  depth   QUEUE ')).toBe(true);
  });

  it('"Show only session alignment logs" narrows like the other filters: [ALIGNMENT] lines that the severity and components also let through', () => {
    const text = [
      record('18:00:00.000', 'INFO', 'WORKER', '[ALIGNMENT] aligned info'),
      record('18:00:00.001', 'INFO', 'WORKER', 'plain'),
      record('18:00:00.002', 'ERROR', 'SESSION', '[ALIGNMENT] aligned error'),
    ].join('\n');
    const parsed = parseLogText(text);
    const kept = (filters: Partial<LogFilters>) => parsed.filter(logLineFilter({ ...allOn(), alignmentOnly: true, ...filters })).map(line => line.raw);
    expect(kept({})).toEqual([parsed[0].raw, parsed[2].raw]);
    // "Errors" chosen: only the alignment error, never the info line the severity hides.
    expect(kept({ levels: new Set(SEVERITY_LEVELS.error) })).toEqual([parsed[2].raw]);
    expect(kept({ components: new Set(['WORKER'] as const) })).toEqual([parsed[0].raw]);
    expect(kept({ levels: new Set() })).toEqual([]);
  });
});

describe('logs page: a refused read says why', () => {
  it('says the Fly host gate\'s own reason from its body, and the status when a refusal has no words (HTTP/2 has no status text)', async () => {
    // The gate's own refusal of GET /api/logs: 403, a JSON { error } body, no status text.
    expect(isAllowed('GET', '/api/logs')).toBe(false);
    const refusal = gateJson(403, { error: 'This works only on your own computer.' });
    expect(refusal.statusText).toBe('');
    expect(await describeRefusedResponse(refusal)).toBe('This works only on your own computer.');
    expect(await describeRefusedResponse(new Response('', { status: 403 }))).toBe('HTTP 403');
  });
});

describe('logs page: what the list area shows (B3)', () => {
  const state = (overrides: Partial<Parameters<typeof logsViewState>[0]>) => logsViewState({
    hasRead: true, readFailed: false, isLoading: false, lineCount: 10, shownCount: 10, matchCount: 10, ...overrides,
  });

  it('says it is loading, not "No logs available yet.", before the first read arrives', () => {
    expect(state({ hasRead: false, isLoading: true, lineCount: 0, shownCount: 0 })).toBe('loading');
    expect(state({ hasRead: false, isLoading: false, lineCount: 0, shownCount: 0 })).toBe('loading');
  });

  it('says the read failed only after it failed, and loading again while a retry runs', () => {
    // An auto-refresh tick never sets isLoading, so a failing tick leaves 'failed' as it is.
    expect(state({ hasRead: false, readFailed: true, lineCount: 0, shownCount: 0 })).toBe('failed');
    expect(state({ hasRead: false, readFailed: true, isLoading: true, lineCount: 0, shownCount: 0 })).toBe('loading');
  });

  it('says there are no logs only after a read came back empty', () => {
    expect(state({ lineCount: 0, shownCount: 0 })).toBe('empty');
  });

  it('tells a filter that hides everything from a search that finds nothing', () => {
    expect(state({ shownCount: 0 })).toBe('no-match');
    expect(state({ shownCount: 0, matchCount: 2 })).toBe('no-match');
    expect(state({ shownCount: 0, matchCount: 0 })).toBe('no-search-match');
    expect(state({})).toBe('loaded');
  });

  it('has words for every state but loaded, from the one list of states', () => {
    const english = (key: string) => key;
    for (const viewState of LOGS_VIEW_STATES) {
      const words = LOGS_VIEW_STATE_WORDS[viewState]?.(english) ?? null;
      expect(viewState === 'loaded' ? words === null : typeof words === 'string' && words.length > 0).toBe(true);
    }
    expect(LOGS_VIEW_STATE_WORDS.empty?.(english)).toBe('No logs available yet.');
    expect(LOGS_VIEW_STATE_WORDS.loading?.(english)).toBe('Loading logs…');
  });
});

describe('logs page: small words', () => {
  it('shows the time of day of a stamp and the file name of a path', () => {
    expect(timeOfDay('2026-11-16 18:12:41.118')).toBe('18:12:41.118');
    expect(logFileName('/Users/someone/.claude-mem/logs/claude-mem-2026-11-16.log')).toBe('claude-mem-2026-11-16.log');
    expect(logFileName('C:\\Users\\someone\\logs\\claude-mem-2026-11-16.log')).toBe('claude-mem-2026-11-16.log');
    expect(logFileName(undefined)).toBeNull();
  });

  it('reads the update time to the second with the viewer\'s one short-time formatter, in the reader\'s language', () => {
    const epoch = new Date(2026, 10, 16, 18, 12, 54).getTime();
    expect(formatShortTime(epoch, { seconds: true })).toBe('6:12:54\u202fpm');
    expect(formatShortTime(epoch)).toBe('6:12\u202fpm');
    // The reader's language comes from the page's saved choice (getLocale); a page that chose French reads 24-hour time.
    const page = globalThis as { window?: unknown };
    page.window = { localStorage: { getItem: () => 'fr' } };
    try {
      expect(formatShortTime(epoch, { seconds: true })).toContain('18:12:54');
    } finally { delete page.window; }
  });
});
