import { describe, expect, it } from 'bun:test';
import { LOCALES as CANONICAL_LOCALES, LOCALE_NAMES as CANONICAL_LOCALE_NAMES } from '../../../src/ui/i18n/locale';
import {
  LOCALES,
  LOCALE_NAMES,
  detectLocale,
  getStrings,
  parseBoardLocale,
  type BoardStrings,
} from '../../../src/ui/memory-board/i18n';

function collectRenderedStrings(strings: BoardStrings): string[] {
  const values: string[] = [];
  for (const [key, value] of Object.entries(strings)) {
    if (key === 'typeLabels') {
      values.push(...Object.values(value as Record<string, string>));
    } else if (typeof value === 'string') {
      values.push(value);
    }
  }
  values.push(
    strings.statusOnline('claude', '18.4.0'),
    strings.statusOnline('', ''),
    strings.subtitle('12.3 MB', 37777),
    strings.subtitle(null, 37777),
    strings.loadMoreFailed('timeout'),
    strings.showingCount(20, 100),
    strings.showingCount(20, null),
    strings.updateUpToDate('18.4.0'),
    strings.updateAvailable('18.4.0', '18.5.0'),
    strings.updateCheckFailed('network'),
    strings.copyCommandFallback('npx claude-mem update'),
    strings.conceptSearchHint('auth'),
    strings.loadFailed('offline'),
    strings.statsErrorBanner('db busy'),
    strings.deletedToast(42),
    strings.deleteFailed('forbidden'),
    strings.factsOmittedNote(1),
    strings.factsOmittedNote(3),
    strings.backupDoneToast('12.3 MB'),
    strings.backupDoneToast(''),
    strings.backupFailed('disk full'),
    strings.openLinkFallback('https://example.com'),
    strings.sessionItems(5),
  );
  return values;
}

describe('memory board i18n', () => {
  it('stays in sync with the canonical UI locale list', () => {
    expect(LOCALES).toEqual(CANONICAL_LOCALES);
    expect(LOCALE_NAMES).toEqual(CANONICAL_LOCALE_NAMES);
  });

  it('parses exact canonical locales and rejects unknown or prototype values', () => {
    for (const locale of CANONICAL_LOCALES) {
      expect(parseBoardLocale(locale)).toBe(locale);
    }
    expect(parseBoardLocale(null)).toBeNull();
    expect(parseBoardLocale(undefined)).toBeNull();
    expect(parseBoardLocale('')).toBeNull();
    expect(parseBoardLocale('zh')).toBeNull();
    expect(parseBoardLocale('ja-JP')).toBeNull();
    expect(parseBoardLocale('toString')).toBeNull();
    expect(parseBoardLocale('__proto__')).toBeNull();
  });

  it('detects all supported locales and regional variants and falls back to English', () => {
    const cases: Array<[string | undefined, string]> = [
      ['en', 'en'],
      ['en-US', 'en'],
      ['en-GB', 'en'],
      ['zh', 'zh-CN'],
      ['zh-CN', 'zh-CN'],
      ['zh_CN', 'zh-CN'],
      ['zh-TW', 'zh-CN'],
      ['ko', 'ko'],
      ['ko-KR', 'ko'],
      ['ko_KR', 'ko'],
      ['tr', 'tr'],
      ['tr-TR', 'tr'],
      ['fr', 'fr'],
      ['fr-FR', 'fr'],
      ['fr-CA', 'fr'],
      ['pt', 'pt-BR'],
      ['pt-BR', 'pt-BR'],
      ['pt_BR', 'pt-BR'],
      ['pt-PT', 'pt-BR'],
      ['ru', 'ru'],
      ['ru-RU', 'ru'],
      ['ja', 'ja'],
      ['ja-JP', 'ja'],
      ['JA_jp', 'ja'],
      ['de-DE', 'en'],
      ['es-ES', 'en'],
      ['toString', 'en'],
      ['', 'en'],
    ];
    for (const [input, expected] of cases) {
      expect(detectLocale(input), String(input)).toBe(expected);
    }
  });

  it('provides complete, non-empty catalogs and formatters for every supported locale', () => {
    const en = getStrings('en');
    const enKeys = Object.keys(en).sort();
    const enTypeKeys = Object.keys(en.typeLabels).sort();

    for (const locale of CANONICAL_LOCALES) {
      const strings = getStrings(locale);
      expect(Object.keys(strings).sort(), locale).toEqual(enKeys);
      expect(Object.keys(strings.typeLabels).sort(), locale).toEqual(enTypeKeys);

      for (const value of collectRenderedStrings(strings)) {
        expect(value.trim().length, `${locale}: ${value}`).toBeGreaterThan(0);
      }

      expect(strings.statusOnline('claude', '18.4.0'), locale).toContain('claude');
      expect(strings.statusOnline('claude', '18.4.0'), locale).toContain('v18.4.0');
      expect(strings.subtitle('12.3 MB', 37777), locale).toContain(':37777');
      expect(strings.subtitle('12.3 MB', 37777), locale).toContain('12.3 MB');
      expect(strings.showingCount(20, 100), locale).toContain('20');
      expect(strings.showingCount(20, 100), locale).toContain('100');
      expect(strings.updateAvailable('18.4.0', '18.5.0'), locale).toContain('18.4.0');
      expect(strings.updateAvailable('18.4.0', '18.5.0'), locale).toContain('18.5.0');
      expect(strings.copyCommandFallback('npx claude-mem update'), locale).toContain('npx claude-mem update');
      expect(strings.deletedToast(42), locale).toContain('42');
      expect(strings.openLinkFallback('https://example.com'), locale).toContain('https://example.com');
      expect(strings.sessionItems(5), locale).toContain('5');

      if (locale !== 'en') {
        expect(strings.title, locale).not.toBe(en.title);
        expect(strings.btnRefresh, locale).not.toBe(en.btnRefresh);
        expect(strings.btnDelete, locale).not.toBe(en.btnDelete);
        expect(strings.allProjects, locale).not.toBe(en.allProjects);
        expect(strings.allTypes, locale).not.toBe(en.allTypes);
      }
    }
  });

  it('counts one item of a session in the singular', () => {
    const items = (locale: 'en' | 'fr' | 'pt-BR') => [0, 1, 2].map(getStrings(locale).sessionItems);
    expect(items('en')).toEqual(['0 items', '1 item', '2 items']);
    expect(items('fr')).toEqual(['0 élément', '1 élément', '2 éléments']);
    expect(items('pt-BR')).toEqual(['0 itens', '1 item', '2 itens']);
  });

  it('follows the Japanese UI glossary (uses 記憶 rather than メモリ and avoids 注入)', () => {
    const ja = getStrings('ja');
    expect(ja.languageLabel).toBe('言語');
    expect(ja.btnCancel).toBe('キャンセル');
    expect(ja.btnSave).toBe('保存');
    expect(ja.title).toContain('記憶');

    for (const rendered of collectRenderedStrings(ja)) {
      expect(rendered).not.toContain('メモリ');
      expect(rendered).not.toContain('注入');
    }
  });
});
