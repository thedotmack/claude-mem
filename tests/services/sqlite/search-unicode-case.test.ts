import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

// SQLite's LIKE, lower() and upper() fold ASCII only. A prompt written with
// capital Cyrillic or accented letters was missed by the lowercase query that
// finds the same words in an observation (#7682).
describe('search folds case for non-ASCII letters', () => {
  let store: SessionStore;
  let search: SessionSearch;
  const base = Date.UTC(2026, 10, 1);

  function prompts(texts: string[]): void {
    const sessionDbId = store.createSDKSession('content', 'proj', texts[0]);
    store.ensureMemorySessionIdRegistered(sessionDbId, 'memory');
    texts.forEach((text, index) => store.saveUserPrompt('content', index + 1, text, sessionDbId,
      undefined, undefined, base + index * 1000));
  }

  const found = (query: string, orderBy?: 'relevance' | 'date_desc') =>
    search.searchUserPrompts(query, { project: 'proj', orderBy }).map(row => row.prompt_text);

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
  });
  afterEach(() => store.close());

  const pairs: [string, string][] = [
    ['Cyrillic', 'Привет'],
    ['accented Latin', 'ÉCOLE'],
    ['German umlaut', 'Über'],
    ['Portuguese', 'AÇÃO'],
  ];

  for (const orderBy of ['relevance', 'date_desc'] as const) {
    describe(`in ${orderBy} order`, () => {
      for (const [name, stored] of pairs) {
        it(`finds ${name} in both directions`, () => {
          prompts([`Ошибка ${stored} при сборке`, 'unrelated note']);
          const lower = stored.toLowerCase();
          expect(found(lower, orderBy)).toEqual([`Ошибка ${stored} при сборке`]);
          expect(found(stored, orderBy)).toEqual([`Ошибка ${stored} при сборке`]);
        });

        it(`finds ${name} stored in lowercase from an uppercase query`, () => {
          const stored_ = stored.toLowerCase();
          prompts([`note ${stored_} here`]);
          expect(found(stored.toUpperCase(), orderBy)).toEqual([`note ${stored_} here`]);
        });
      }

      it('requires every term, mixing ASCII and non-ASCII words', () => {
        prompts(['Build failed: ÉCOLE import', 'ÉCOLE only', 'Build failed only']);
        expect(found('build école', orderBy)).toEqual(['Build failed: ÉCOLE import']);
      });

      it('keeps percent, underscore and backslash literal next to a non-ASCII letter', () => {
        prompts(['100%é done', '100xé done', 'snake_É case', 'snakeaÉ case', 'dir\\É end', 'dirxÉ end']);
        expect(found('100%É', orderBy)).toEqual(['100%é done']);
        expect(found('snake_é', orderBy)).toEqual(['snake_É case']);
        expect(found('dir\\é', orderBy)).toEqual(['dir\\É end']);
      });
    });
  }

  it('ranks by term count the same way for uppercase and lowercase letters', () => {
    prompts(['ПРИВЕТ Привет ПриВет мир', 'привет мир и ещё много других слов вокруг', 'без совпадений']);
    const [about, passing] = found('привет', 'relevance');
    expect(about).toStartWith('ПРИВЕТ');
    expect(passing).toStartWith('привет мир');
  });

  // Same corpus twice, with an ASCII letter in place of the accented one, so
  // the SQL ranking is the reference for the folded one.
  const corpus = Array.from({ length: 60 }, (_, i) =>
    `${'ÉTÉ '.repeat(i % 7)}${'port '.repeat(i % 3)}${'filler '.repeat((i * 5) % 11)}n${i}`);

  for (const query of ['été', 'été port']) {
    it(`ranks "${query}" as the ASCII search ranks the same corpus`, () => {
      prompts([...corpus, ...corpus.map(text => text.replaceAll('É', 'Q'))]);
      const top = (text: string) => search.searchUserPrompts(text, { project: 'proj', limit: 60 }).map(row => row.prompt_text);
      const folded = top(query);
      expect(folded.length).toBeGreaterThan(30);
      expect(folded.map(text => text.replaceAll('É', 'Q'))).toEqual(top(query.replaceAll('é', 'q')));
    });

    it(`pages through "${query}" without gaps or repeats`, () => {
      prompts(corpus);
      const page = (limit: number, offset: number) =>
        search.searchUserPrompts(query, { project: 'proj', limit, offset }).map(row => row.prompt_text);
      const all = page(60, 0);
      const paged: string[] = [];
      for (let offset = 0; offset < all.length; offset += 4) paged.push(...page(4, offset));
      expect(paged).toEqual(all);
      expect(page(4, all.length)).toEqual([]);
    });
  }

  it('orders date_desc newest first', () => {
    prompts(['Привет раз', 'привет два']);
    expect(found('ПРИВЕТ', 'date_desc')).toEqual(['привет два', 'Привет раз']);
  });

  it('finds a substring-path observation query glued to CJK text', () => {
    const session = store.createSDKSession('obs', 'proj', 'seed');
    store.ensureMemorySessionIdRegistered(session, 'memory-obs');
    store.storeObservation('memory-obs', 'proj', {
      type: 'discovery', title: 'ÉCOLE优先 notes', subtitle: null, facts: [], narrative: 'n',
      concepts: [], files_read: [], files_modified: [],
    }, 1);
    expect(search.searchObservations('école优先', { project: 'proj' }).map(row => row.title)).toEqual(['ÉCOLE优先 notes']);
    expect(search.searchObservations('ÉCOLE优先', { project: 'proj' }).map(row => row.title)).toEqual(['ÉCOLE优先 notes']);
  });
});
