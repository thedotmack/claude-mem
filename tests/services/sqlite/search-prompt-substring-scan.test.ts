import { describe, expect, it } from 'bun:test';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { indexedMemorySubstringClause } from '../../../src/services/sqlite/memory-substring-index.js';

// The substring leg reads each row's full text once per word until a word is missing. Tested in prompt
// order, common opening words that most long rows hold multiplied that cost (#7399).
describe('substring leg of a prompt search', () => {
  function storeWithRows(rows: Array<{ title: string; narrative: string; facts?: string[] }>): SessionStore {
    const store = new SessionStore(':memory:');
    const session = store.createSDKSession('prompt-scan', 'proj', 'prompt');
    store.ensureMemorySessionIdRegistered(session, 'prompt-scan-mem');
    for (const { title, narrative, facts = [] } of rows) {
      store.storeObservation('prompt-scan-mem', 'proj', {
        type: 'discovery', title, subtitle: null, facts, narrative, concepts: [], files_read: [], files_modified: [],
      }, 1);
    }
    return store;
  }

  it('tests the longest, rarest word first', () => {
    const store = storeWithRows([]);
    try {
      const { params } = indexedMemorySubstringClause(store.db, 'observations', 'o', 'why is the reader checkpointing so slow');
      expect(params[0]).toBe('%checkpointing%');
    } finally {
      store.close();
    }
  });

  it('finds the same rows whichever order the words are given in', () => {
    const store = storeWithRows([
      { title: 'payload解析 retry重试 limit限制', narrative: 'mixed-script note' },
      { title: 'ÉCOLE Straße', narrative: 'preFragmentpost İstanbul Kelvin' },
      { title: 'facts only', narrative: 'x', facts: [String.raw`C:\Users\alice\config.json`, 'say "hello" twice'] },
      { title: '工作线程超时', narrative: '数据库读取一直没有停止' },
    ]);
    try {
      const search = new SessionSearch(store.db);
      const titles = (words: string[]) => search.searchObservations(words.join(' '), { project: 'proj' }).map(row => row.title);
      for (const query of ['payload retry limit', 'fragment pre', 'alice config.json', '线程超时 数据库', 'ello say wice']) {
        const words = query.split(' ');
        expect(titles(words)).toHaveLength(1);
        expect(titles([...words].reverse())).toEqual(titles(words));
      }
      // Every word is still required.
      expect(titles(['数据库', 'absentword'])).toEqual([]);
    } finally {
      store.close();
    }
  });
});
