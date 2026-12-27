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

it('keeps a long matching path intact so it can still be highlighted', () => {
  const path = `src/${'components/'.repeat(13)}東京/📁/index.tsx`;
  const item: FeedItem = {
    itemType: 'summary', id: 8, project: 'alpha', session_id: 'a', platform_source: 'claude', created_at_epoch: 0,
    request: 'Build report', learned: 'Tests passed', completed: `${'📁'.repeat(80)} ${path} ${'more '.repeat(40)}`,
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
