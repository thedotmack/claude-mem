import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import type { SearchOptions } from '../../../src/services/sqlite/types.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { fixedVectorSearch, rankedHits } from '../../helpers/vector-search.js';

describe('a search that names a file', () => {
  let store: SessionStore;
  let search: SessionSearch;
  let clock: number;

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
    clock = 1_790_000_000_000;
  });
  afterEach(() => store.close());

  /** Each observation is a minute newer than the one before it. */
  function save(title: string, { text = 'Notes', read = [], changed = [], project = 'shop', type = 'change' }: {
    text?: string; read?: string[]; changed?: string[]; project?: string; type?: string;
  } = {}): number {
    const session = store.createSDKSession(`content-${project}`, project, 'prompt');
    store.ensureMemorySessionIdRegistered(session, `memory-${project}`);
    return store.storeObservation(`memory-${project}`, project, {
      type, title, subtitle: null, narrative: text, facts: [], concepts: [], files_read: read, files_modified: changed,
    }, 1, 0, clock += 60_000).id;
  }
  const find = (query: string, options: SearchOptions = {}) =>
    search.searchObservations(query, { project: 'shop', ...options }).map(row => row.title);

  it('finds the observations that read or changed the file, although their text does not name it', () => {
    save('Lint runs once', { changed: ['/Users/me/shop/.github/workflows/ci.yml'] });
    save('Totals round at the end', { read: ['C:\\shop\\src\\cart-total.ts'] });
    for (const query of [
      'ci.yml', 'CI.yml', '"ci.yml"', '`ci.yml`,', '(ci.yml)?', 'workflows/ci.yml', '.github\\workflows\\ci.yml',
      './.github/workflows/ci.yml', '~/shop/.github/workflows/ci.yml', '/Users/me/shop/.github/workflows/ci.yml', 'ci.yml:12-14',
    ]) {
      expect({ query, found: find(query) }).toEqual({ query, found: ['Lint runs once'] });
    }
    for (const query of [
      'cart-total.ts', 'src/cart-total.ts', 'src\\cart-total.ts', '@src/cart-total.ts', 'src\\\\cart-total.ts', 'C:/shop/src/cart-total.ts',
      'src/cart-total.ts:42', '(C:\\shop\\src\\cart-total.ts:42:7)',
    ]) {
      expect({ query, found: find(query) }).toEqual({ query, found: ['Totals round at the end'] });
    }
  });

  it('matches a quoted path with spaces instead of a word and a different file', () => {
    save('Rounding', { changed: ['src/Cart Totals.ts'] });
    save('Shipping', { read: ['C:\\shop\\src\\Cart Totals.ts'] });
    save('Cart', { changed: ['src/Totals.ts'] });
    expect(find('"Cart Totals.ts"')).toEqual(['Shipping', 'Rounding']);
    expect(find('"Cart Totals.ts":42:7')).toEqual(['Shipping', 'Rounding']);
    expect(find('"Cart Totals.ts"#L5-L12')).toEqual(['Shipping', 'Rounding']);
    expect(find('"Cart Totals.ts"#License')).toEqual([]);
    expect(find("'C:\\shop\\src\\Cart Totals.ts'")).toEqual(['Shipping']);
    expect(find('Cart Totals.ts')).toEqual(['Cart']);
  });

  it('still requires the other words beside a quoted path', () => {
    save('Rounding', { changed: ['src/Cart Totals.ts'] });
    save('Shipping', { read: ['src/Cart Totals.ts'] });
    expect(find('rounding `src/Cart Totals.ts`')).toEqual(['Rounding']);
    expect(find('refund "Cart Totals.ts"')).toEqual([]);
  });

  it('matches whole names at the end of the path, and looks up no plain word', () => {
    save('Files', { changed: ['src/cart-total.ts', 'src/rate.tsx', 'src/tax.ts.snap', 'src/100%/myXfile.py', 'bin/total', 'docs/v2.1'] });
    for (const query of [
      'total.ts', 'other/cart-total.ts', 'rate.ts', 'tax.ts', 'my_file.py', '%.py', 'src/100%', 'src/', 'src', 'cart-total', 'total', 'v2.1',
      '...', '/',
    ]) {
      expect({ query, found: find(query) }).toEqual({ query, found: [] });
    }
    expect(find('100%/myXfile.py')).toEqual(['Files']);
    expect(find('bin/total')).toEqual(['Files']);
  });

  it('finds a file at a GitHub line anchor without discarding other words or arbitrary fragments', () => {
    save('Totals', { changed: ['src/cart.ts'] });
    save('Discounts', { read: ['src/cart.ts'] });
    expect(find('src/cart.ts#L42')).toEqual(['Discounts', 'Totals']);
    expect(find('Totals (cart.ts#L42-L48)')).toEqual(['Totals']);
    expect(find('cart.ts#L42C3-L45C8')).toEqual(['Discounts', 'Totals']);
    expect(find('cart.ts#License')).toEqual([]);
  });

  it('needs the other words of the query in the text', () => {
    save('Rounding', { text: 'Half-even rounding for every total', changed: ['src/cart-total.ts'] });
    save('Discounts', { text: 'Coupons apply before tax', changed: ['src/cart-total.ts'] });
    save('Rounding elsewhere', { text: 'Half-even rounding for refunds', changed: ['src/refund.ts'] });
    save('Display', { text: 'The UI shows two digits', changed: ['src/cart-total.ts'] });
    save('Bundle', { text: 'The build inlines it', changed: ['src/cart-total.ts'] });
    expect(find('cart-total.ts rounding')).toEqual(['Rounding']);
    for (const query of ['rounding & total cart-total.ts', '/* rounding */ cart-total.ts']) {
      expect({ query, found: find(query) }).toEqual({ query, found: ['Rounding'] });
    }
    expect(find('cart-total.ts ui')).toEqual(['Display']);
    expect(find('cart-total.ts shipping')).toEqual([]);
  });

  it('matches the text as typed', () => {
    save('Dev server', { text: 'It runs on http://localhost:5173' });
    expect(find('http://localhost:5173')).toEqual(['Dev server']);
    expect(find('http://localhost:3000')).toEqual([]);
  });

  it('finds each of several names in the text or among the files', () => {
    save('Both files', { changed: ['src/cart-total.ts', 'src/rate.ts'] });
    save('One file, one mention', { text: 'rate.ts returned the rate of another state', changed: ['src/cart-total.ts'] });
    save('One file', { changed: ['src/cart-total.ts'] });
    expect(find('cart-total.ts rate.ts')).toEqual(['One file, one mention', 'Both files']);
  });

  it('lists the observations whose text has the name first, then the others from the newest, as one list of pages', () => {
    save('Old mention', { text: 'cart-total.ts rounds per line', changed: ['src/cart-total.ts'] });
    for (let n = 1; n <= 5; n++) save(`Changed ${n}`, { text: 'a longer note '.repeat(n), changed: ['src/cart-total.ts'] });
    const all = ['Old mention', 'Changed 5', 'Changed 4', 'Changed 3', 'Changed 2', 'Changed 1'];
    expect(find('cart-total.ts')).toEqual(all);
    expect([0, 2, 4, 6].map(offset => find('cart-total.ts', { limit: 2, offset })))
      .toEqual([all.slice(0, 2), all.slice(2, 4), all.slice(4, 6), []]);
    const oldestFirst = ['Old mention', 'Changed 1', 'Changed 2', 'Changed 3', 'Changed 4', 'Changed 5'];
    expect(find('cart-total.ts', { orderBy: 'date_asc' })).toEqual(oldestFirst);
    expect(find('cart-total.ts', { orderBy: 'date_desc', limit: 2, offset: 4 })).toEqual(['Changed 1', 'Old mention']);
    expect(find('cart-total.ts', { orderBy: 'date_desc', offset: 6 })).toEqual([]);
  });

  it('keeps the current choice of a decision first', () => {
    save('Runner', { text: 'Our ci.yml runner is ubuntu-22.' });
    save('New runner', { text: 'Our ci.yml runner is now ubuntu-24.' });
    save('Runner logs', { text: 'The runner keeps its logs for a week.', changed: ['.github/workflows/ci.yml'] });
    expect(find('ci.yml runner')).toEqual(['New runner', 'Runner', 'Runner logs']);
  });

  it('applies the filters of the search', () => {
    const changed = ['src/cart-total.ts'];
    save('Fix', { changed, type: 'bugfix' });
    save('Feature', { changed, type: 'feature' });
    save('Blog', { changed, project: 'blog', type: 'bugfix' });
    expect(find('cart-total.ts', { type: 'bugfix' })).toEqual(['Fix']);
    expect(find('cart-total.ts', { project: 'blog' })).toEqual(['Blog']);
    expect(find('cart-total.ts', { project: undefined })).toEqual(['Blog', 'Feature', 'Fix']);
    expect(find('cart-total.ts', { platformSource: 'codex' })).toEqual([]);
    expect(find('cart-total.ts', { dateRange: { start: clock - 60_000, end: clock } })).toEqual(['Feature']);
    expect(find('cart-total.ts', { files: ['src/other.ts'] })).toEqual([]);
  });

  for (const indexed of [false, true]) {
    it(`combines a file name with parts of words and text without spaces, substring index ${indexed ? 'ready' : 'absent'}`, async () => {
      save('Rounding', { text: 'Half-even rounding for every total', changed: ['src/cart-total.ts'] });
      save('四舍五入', { text: '购物车总额在最后四舍五入', changed: ['src/cart-total.ts'] });
      save('退款', { text: '退款也四舍五入', changed: ['src/refund.ts'] });
      save('登录', { text: '修复auth.ts登录失败', read: ['src/session.ts'] });
      save('设计', { changed: ['docs/需求文档.md', 'docs/需求 草稿.md'] });
      save('缓存', { text: 'é stop 缓存', changed: ['src/cache.ts'] });
      if (indexed) await search.initializeMemorySubstringIndexes();
      expect(find('cart-total.ts roundi')).toEqual(['Rounding']);
      expect(find('cart-total.ts 四舍五入')).toEqual(['四舍五入']);
      expect(find('cart-total.ts#L12-L15 四舍五入')).toEqual(['四舍五入']);
      expect(find('auth.ts 登录')).toEqual(['登录']);
      expect(find('session.ts 登录')).toEqual(['登录']);
      expect(find('session.ts 退款')).toEqual([]);
      expect(find('session.ts shop 登录', { viewerSearch: true })).toEqual(['登录']);
      expect(find('需求文档.md')).toEqual(['设计']);
      expect(find('"需求 草稿.md" 设计')).toEqual(['设计']);
      expect(find('été 缓存 cache.ts')).toEqual([]);
    });
  }

  it('finds names with letters that SQLite does not fold', () => {
    save('Quarter', { text: 'Die Zahlen für März', changed: ['docs/Übersicht.md'] });
    save('Квартал', { text: 'Цифры за март', changed: ['docs/отчёт.md'] });
    expect(find('Übersicht.md')).toEqual(['Quarter']);
    expect(find('Übersicht.md märz')).toEqual(['Quarter']);
    expect(find('docs/отчёт.md цифры')).toEqual(['Квартал']);
    expect(find('отчёт.md апрель')).toEqual([]);
  });

  it('looks up ten names, and answers a pasted listing of a thousand from the text', () => {
    const files = Array.from({ length: 1000 }, (_, n) => `src/file-${n}.ts`);
    save('First ten', { changed: files.slice(0, 10) });
    save('Mention', { text: 'file-7.ts' });
    expect(find(files.slice(0, 10).join(' '))).toEqual(['First ten']);
    expect(find(files.map(file => file.slice(4)).join('\n'))).toEqual(['Mention']);
  });

  it('reads a long run of punctuation once', () => {
    const start = performance.now();
    expect(find(`${'.'.repeat(40_000)}a`)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it('shows them on the first page beside what search by meaning finds', async () => {
    const similar = Array.from({ length: 30 }, (_, n) => save(`Similar ${n}`));
    save('Lint runs once', { changed: ['.github/workflows/ci.yml'] });
    const manager = new SearchManager(search, store, fixedVectorSearch(rankedHits('observation', similar)), {} as any, {} as any);
    const page = await manager.search({ query: 'ci.yml', project: 'shop', format: 'json', limit: 10 });
    expect(page.observations).toHaveLength(10);
    expect(page.observations.map((row: { title: string }) => row.title)).toContain('Lint runs once');
  });
});
