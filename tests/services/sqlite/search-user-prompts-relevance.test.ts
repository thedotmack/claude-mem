import { describe, expect, it, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';

// Prompt search in relevance order returned the newest match first, the same
// as date order. With Chroma on, RRF then fused that date rank as if it were a
// keyword relevance rank. Prompts have no full-text index (#2793), so the
// matched prompts are ranked by BM25 computed in SQL.
describe('searchUserPrompts in relevance order', () => {
  let store: SessionStore;
  let search: SessionSearch;
  const DAY = 24 * 60 * 60 * 1000;
  const base = Date.UTC(2026, 10, 1);

  function seed(project: string, texts: string[]): void {
    const sessionDbId = store.createSDKSession(`content-${project}`, project, texts[0]);
    // Oldest first: the last text is the newest prompt.
    texts.forEach((text, index) => store.saveUserPrompt(`content-${project}`, index + 1, text, sessionDbId,
      undefined, undefined, base + index * DAY));
  }

  const texts = (query: string, options: Record<string, unknown> = {}) =>
    search.searchUserPrompts(query, { project: 'proj', ...options }).map(row => row.prompt_text);

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
  });

  afterEach(() => {
    store.close();
  });

  it('ranks the prompt that is about the term above a newer passing mention', () => {
    seed('proj', [
      'Chroma keeps timing out; restart Chroma and check the Chroma logs',
      'Update the changelog. Also, unrelated: the docs mention chroma once in a long list of tools we use every day',
    ]);

    expect(texts('chroma')[0]).toStartWith('Chroma keeps timing out');
    expect(texts('chroma', { orderBy: 'date_desc' })[0]).toStartWith('Update the changelog');
  });

  it('weights a rare term above a common one', () => {
    seed('proj', [
      'worker zebra zebra',
      'worker worker zebra',
      ...Array.from({ length: 8 }, (_, i) => `worker note ${i}`),
    ]);

    expect(texts('worker zebra')).toEqual(['worker zebra zebra', 'worker worker zebra']);
  });

  it('ranks a Chinese, Japanese or Korean term the same way', () => {
    seed('proj', ['数据库连接失败，数据库日志为空', '今天的会议记录提到了数据库']);

    expect(texts('数据库')[0]).toBe('数据库连接失败，数据库日志为空');
  });

  it('keeps every term required, so ranking adds no matches', () => {
    seed('proj', ['chroma chroma chroma', 'chroma timeout']);

    expect(texts('chroma timeout')).toEqual(['chroma timeout']);
  });

  it('pages the ranked order without repeating a prompt', () => {
    // The prompt most about "retry" is the oldest.
    seed('proj', Array.from({ length: 6 }, (_, i) => `retry ${'retry '.repeat(5 - i)}the upload`));
    const all = texts('retry', { limit: 6 });
    const pages = [...texts('retry', { limit: 3 }), ...texts('retry', { limit: 3, offset: 3 })];

    expect(pages).toEqual(all);
    expect(all[0]).toBe(`retry ${'retry '.repeat(5)}the upload`);
  });

  it('reads document frequencies from the searched project only', () => {
    // In this project "zebra" is common and "deploy" is rare.
    seed('proj', ['deploy deploy zebra', 'deploy zebra zebra',
      ...Array.from({ length: 6 }, (_, i) => `zebra note ${i}`)]);
    // Across every project, "deploy" would be the common term.
    seed('other', Array.from({ length: 30 }, (_, i) => `deploy log ${i}`));

    expect(texts('deploy zebra')).toEqual(['deploy deploy zebra', 'deploy zebra zebra']);
  });

  it('counts a supplementary character as one occurrence, like a basic-plane one', () => {
    // Same code-point length and swapped counts of two equally frequent terms:
    // the prompts tie, so the newer one ranks first.
    seed('proj', ['𠮷xx', '𠮷𠮷x']);
    seed('bmp', ['吉xx', '吉吉x']);

    expect(texts('𠮷 x')).toEqual(['𠮷𠮷x', '𠮷xx']);
    expect(search.searchUserPrompts('吉 x', { project: 'bmp' }).map(row => row.prompt_text)).toEqual(['吉吉x', '吉xx']);
  });

  it('breaks a score tie by date, newest first', () => {
    seed('proj', ['ship the release', 'ship the release']);
    const rows = search.searchUserPrompts('release', { project: 'proj' });

    expect(rows.map(row => row.created_at_epoch)).toEqual([base + DAY, base]);
  });

  it('keeps the full BM25 order across small pages of a large matching scope', () => {
    // Interleave strong matches, passing mentions and nonmatches. Score, date
    // and id ties cross the page boundaries, and the best rows arrive late.
    const corpus = Array.from({ length: 321 }, (_, i) => i % 9 === 0 ? 'unrelated note' :
      `${'retry '.repeat((i * 7) % 11 + 1)}${i % 3 === 0 ? 'deploy deploy' : 'deploy'} ${'detail '.repeat((i * 13) % 23)}`);
    seed('proj', corpus);
    store.db.run('UPDATE user_prompts SET created_at_epoch = ? WHERE id % 4 = 0', [base]);
    const rows = store.db.query<{ id: number; prompt_text: string; created_at_epoch: number }, []>(
      'SELECT id, prompt_text, created_at_epoch FROM user_prompts').all();
    const terms = ['retry', 'deploy'];
    const avgLength = rows.reduce((sum, row) => sum + row.prompt_text.length, 0) / rows.length;
    const idf = terms.map(term => {
      const frequency = rows.filter(row => row.prompt_text.includes(term)).length;
      return Math.log(1 + (rows.length - frequency + 0.5) / (frequency + 0.5));
    });
    const expected = rows.filter(row => terms.every(term => row.prompt_text.includes(term)))
      .map(row => {
        const norm = 1.2 * (1 - 0.75 + 0.75 * row.prompt_text.length / avgLength);
        const score = terms.reduce((sum, term, i) => {
          const frequency = row.prompt_text.split(term).length - 1;
          return sum + idf[i] * frequency * 2.2 / (frequency + norm);
        }, 0);
        return { ...row, score };
      })
      .sort((a, b) => b.score - a.score || b.created_at_epoch - a.created_at_epoch || b.id - a.id)
      .map(row => row.id);

    for (const [offset, limit] of [[0, 1], [0, 7], [7, 7], [19, 3], [270, 20], [400, 5], [0, 0]]) {
      expect(search.searchUserPrompts('retry deploy', { project: 'proj', offset, limit }).map(row => row.id))
        .toEqual(expected.slice(offset, offset + limit));
    }
  });
});
