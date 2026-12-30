import { expect, it } from 'bun:test';
import { viewerFr } from '../../src/ui/i18n/viewer-fr';
import { viewerJa } from '../../src/ui/i18n/viewer-ja';
import { viewerKo } from '../../src/ui/i18n/viewer-ko';
import { viewerPtBr } from '../../src/ui/i18n/viewer-pt-BR';
import { viewerRu } from '../../src/ui/i18n/viewer-ru';
import { viewerZh } from '../../src/ui/i18n/viewer-zh';
import { MEANING_SEARCH_COVERAGE_WORDS } from '../../src/ui/meaning-search-state';
import { MEMORY_SEARCH_MATCH_WORDS, highlightMatches, searchExcerpt } from '../../src/ui/viewer/utils/memory-search';
import type { FeedItem } from '../../src/ui/viewer/types';

it('preserves text and finds literal case-insensitive and Japanese matches', () => {
  const matches = highlightMatches('<b>BUILD</b> と記憶を検索', 'build 記憶 .');
  expect(matches.map(({ text }) => text).join('')).toBe('<b>BUILD</b> と記憶を検索');
  expect(matches.filter(part => part.match).map(part => part.text)).toEqual(['BUILD', '記憶']);
});

it.each([
  ['部署+配置', '自动部署需要正确配置', ['部署', '配置']],
  ['SQLite索引', '建立索引时使用 SQLite 工具', ['索引', 'SQLite']],
  ['C++数据库', '用 C++ 连接数据库', ['C++', '数据库']],
] as const)('shows the matching section for the keyword runs in %s', (query, text, terms) => {
  const item: FeedItem = {
    itemType: 'summary', id: 7, project: 'notes', session_id: 'a', platform_source: 'claude', created_at_epoch: 0,
    learned: 'Unrelated context', completed: text,
  };
  const excerpt = searchExcerpt(item, query);
  expect(excerpt).toBe(text);
  expect(highlightMatches(excerpt, query).filter(part => part.match).map(part => part.text)).toEqual([...terms]);
});

it('keeps a long matching path intact so it can still be highlighted', () => {
  const path = `src/${'components/'.repeat(13)}東京/📁/index.tsx`;
  const item: FeedItem = {
    itemType: 'summary', id: 8, project: 'alpha', session_id: 'a', platform_source: 'claude', created_at_epoch: 0,
    request: 'Build report', learned: 'Tests passed for 東京', completed: `${'📁'.repeat(80)} ${path} ${'more '.repeat(40)}`,
  };
  const excerpt = searchExcerpt(item, path);
  expect(highlightMatches(excerpt, path).filter(part => part.match).map(part => part.text)).toEqual([path]);
  expect(Array.from(excerpt).length).toBeLessThanOrEqual(192);
  expect(excerpt).toStartWith('…📁');
});

it('keeps the same 190 code points around matches in long rows', () => {
  const run = (learned: string) => searchExcerpt({
    itemType: 'summary', id: 1, session_id: 's', project: 'test', platform_source: 'claude',
    created_at_epoch: 0, request: 'Report', learned,
  }, 'needle');
  const long = '📁'.repeat(10_000);

  expect(run('needle' + long)).toBe('needle' + '📁'.repeat(184) + '…');
  expect(run(long + 'needle')).toBe('…' + '📁'.repeat(184) + 'needle');
  expect(run(long + 'needle' + long)).toBe('…' + '📁'.repeat(55) + 'needle' + '📁'.repeat(129) + '…');
  expect(run(long)).toBe('📁'.repeat(190) + '…');
});

it('finds equivalent spellings without changing the stored text', () => {
  for (const [query, stored] of [
    ['café', 'cafe\u0301'], ['cafe\u0301', 'café'],
    ['istemci', 'İstemci'], ['İSTEMCİ', 'istemci'],
    ['istemci', 'I\u0307stemci'], ['I\u0307stemci', 'İstemci'],
    ['i\u0307\u0301', 'í'],
  ]) {
    const item: FeedItem = {
      itemType: 'summary', id: 4, project: 'notes', session_id: 'a', platform_source: 'claude',
      created_at_epoch: 0, learned: 'Unrelated context', completed: `Reviewed ${stored} plans.`,
    };
    const excerpt = searchExcerpt(item, query);
    expect(excerpt).toBe(item.completed);
    expect(highlightMatches(excerpt, query)).toEqual([
      { text: 'Reviewed ', match: false },
      { text: stored, match: true },
      { text: ' plans.', match: false },
    ]);
  }
  expect(highlightMatches('cafe\u0301', 'cafe café')).toEqual([{ text: 'cafe\u0301', match: true }]);
  expect(highlightMatches('cafe', 'café')).toEqual([{ text: 'cafe', match: false }]);
  expect(highlightMatches('I\u0307ı', 'i')).toEqual([{ text: 'I\u0307', match: true }, { text: 'ı', match: false }]);
  expect(highlightMatches('is', 'İ is')).toEqual([{ text: 'is', match: true }]);
});

it('centers a bounded excerpt on a match from a summary section', () => {
  const item: FeedItem = {
    itemType: 'summary', id: 7, project: 'alpha', session_id: 'a', platform_source: 'claude', created_at_epoch: 0,
    request: 'Build report', learned: `${'Long preamble. '.repeat(100)}回帰テスト covered pagination. ${'Other notes. '.repeat(100)}`,
  };
  const excerpt = searchExcerpt(item, '回帰テスト');
  expect(excerpt).toStartWith('…');
  expect(excerpt).toEndWith('…');
  expect(excerpt).toContain('回帰テスト covered pagination.');
  expect(excerpt.length).toBeLessThanOrEqual(200);
});

it('every search message and meaning-search notice has a translation', () => {
  const keys = [
    'Search memory', 'Searching memory…', 'No memories match your search.', 'Could not search memory.',
    'Could not load more search results.', 'Load more', 'Date range', 'Start date', 'End date', 'Clear dates', 'Search results',
    'Search result limit reached. Narrow your search to see more.',
    // The other notice is also a state word, which the settings catalogs translate by type.
    MEANING_SEARCH_COVERAGE_WORDS.limited, ...Object.values(MEMORY_SEARCH_MATCH_WORDS),
  ];
  for (const catalog of [viewerFr, viewerJa, viewerKo, viewerPtBr, viewerRu, viewerZh]) {
    for (const key of keys) {
      const translation = (catalog as Record<string, string>)[key];
      expect(translation).toBeTruthy();
      expect(translation.match(/\{\w+\}/g)?.sort()).toEqual(key.match(/\{\w+\}/g)?.sort());
    }
  }
  expect((viewerJa as Record<string, string>)['Search memory']).toBe('記憶を検索');
});

it('excerpts and highlights Windows file paths for both forward-slash and backslash queries', () => {
  const read = 'C:\\repo\\src\\api\\report.ts';
  const modified = 'C:\\repo\\docs\\guide.md';
  const item: FeedItem = {
    itemType: 'observation', id: 9, memory_session_id: 'm', content_session_id: 's', project: 'alpha',
    platform_source: 'claude', type: 'discovery', title: 'Windows paths', subtitle: 'Unrelated subtitle',
    narrative: 'left\\right', text: null, facts: '["fact\\\\entry"]', concepts: '["concept\\\\tag"]',
    files_read: JSON.stringify([read]), files_modified: JSON.stringify([modified]),
    prompt_number: 1, created_at: '', created_at_epoch: 0,
  };

  for (const [query, expected, highlighted] of [
    ['C:/repo/src/api/report.ts', 'C:/repo/src/api/report.ts', ['C:/repo/src/api/report.ts']],
    ['repo/src/api/report.ts', 'C:/repo/src/api/report.ts', ['repo/src/api/report.ts']],
    ['src/api/report.ts', 'C:/repo/src/api/report.ts', ['src/api/report.ts']],
    ['src/APİ/report.ts', 'C:/repo/src/api/report.ts', ['src/api/report.ts']],
    ['src/APİ C:\\repo', read, ['C:\\repo']],
    ['docs/guide.md', 'C:/repo/docs/guide.md', ['docs/guide.md']],
    ['C:/repo report.ts', 'C:/repo/src/api/report.ts', ['C:/repo', 'report.ts']],
    ['report.ts C:/repo', 'C:/repo/src/api/report.ts', ['C:/repo', 'report.ts']],
    [read, read, [read]],
    [modified, modified, [modified]],
    ['C:\\repo\\src\\api report.ts', read, ['C:\\repo\\src\\api', 'report.ts']],
    ['report.ts', read, ['report.ts']],
    ['foo/bar report.ts', read, ['report.ts']],
  ] as const) {
    const excerpt = searchExcerpt(item, query);
    expect(excerpt).toBe(expected);
    expect(highlightMatches(excerpt, query).filter(part => part.match).map(part => part.text)).toEqual([...highlighted]);
  }

  for (const proseQuery of ['left/right', 'fact/entry', 'concept/tag']) {
    const excerpt = searchExcerpt(item, proseQuery);
    expect(excerpt).toBe('Unrelated subtitle');
    expect(highlightMatches(excerpt, proseQuery).some(part => part.match)).toBe(false);
  }

  const fileOnly: FeedItem = { ...item, subtitle: null, narrative: null, facts: null, concepts: null, files_modified: null };
  expect(searchExcerpt(fileOnly, 'unmatched')).toBe(read);
  expect(searchExcerpt(fileOnly, '')).toBe(read);
});
