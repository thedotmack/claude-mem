import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { buildSubstringClause } from '../../../src/services/sqlite/search-query.js';

describe('search FTS query semantics', () => {
  let store: SessionStore;
  let search: SessionSearch;

  function seedObservation(sessionId: string, title: string, narrative: string): void {
    const sdkId = store.createSDKSession(sessionId, 'fts-project', 'prompt');
    store.ensureMemorySessionIdRegistered(sdkId, `${sessionId}-mem`);
    store.storeObservation(`${sessionId}-mem`, 'fts-project', {
      type: 'discovery',
      title,
      subtitle: null,
      facts: [],
      narrative,
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 1);
  }

  function seedSummary(memorySessionId: string, request: string): void {
    const sdkId = store.createSDKSession(`${memorySessionId}-raw`, 'fts-project', 'prompt');
    store.ensureMemorySessionIdRegistered(sdkId, memorySessionId);
    store.importSessionSummary({
      memory_session_id: memorySessionId,
      project: 'fts-project',
      request,
      investigated: null,
      learned: null,
      completed: null,
      next_steps: null,
      files_read: null,
      files_edited: null,
      notes: null,
      prompt_number: 1,
      discovery_tokens: 0,
      created_at: new Date(1_700_000_000_000).toISOString(),
      created_at_epoch: 1_700_000_000_000,
    });
  }

  beforeEach(async () => {
    store = new SessionStore(':memory:');

    seedObservation(
      'obs-1',
      'Plugin version cleanup',
      'We fixed the orphaned plugin version left behind by the installer.',
    );
    seedObservation(
      'obs-2',
      'Plugin cleanup',
      'This mention has plugin and version but not the missing term.',
    );
    seedSummary('sum-1', 'Trace orphaned plugin version mismatch during startup');
    search = new SessionSearch(store.db);
    await search.initializeMemorySubstringIndexes();
  });

  afterEach(() => {
    store.close();
  });

  it('matches multi-word observation queries with token-level AND semantics', () => {
    const results = search.searchObservations('orphaned plugin version', { project: 'fts-project' });
    expect(results.map(result => result.title)).toEqual(['Plugin version cleanup']);
  });

  it('matches multi-word observation queries without requiring an exact phrase', () => {
    const results = search.searchObservations('plugin orphaned version', { project: 'fts-project' });
    expect(results.map(result => result.title)).toEqual(['Plugin version cleanup']);
  });

  it('seeks viewer text and path candidates instead of scanning observations for each page', () => {
    const query = String.raw`src\needle.ts`;
    store.db.run("UPDATE observations SET files_modified = ? WHERE title = 'Plugin version cleanup'", [JSON.stringify([query])]);
    seedObservation('obs-3', 'Indexed text', query);
    seedObservation('obs-4', 'Substring text', `pre${query}post`);
    seedObservation('obs-5', 'Unicode substring', 'preПРОВЕРКАpost');
    const prepare = store.db.prepare.bind(store.db);
    const plans: string[] = [];
    const spy = spyOn(store.db, 'prepare').mockImplementation((sql: string) => {
      const statement = prepare(sql);
      if (sql.includes('observations_fts MATCH') && sql.includes('ORDER BY')) {
        const explain = (args: Parameters<typeof statement.all>) => {
          const details = prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[];
          plans.push(...details.map(row => row.detail));
        };
        const all = statement.all.bind(statement);
        statement.all = (...args) => {
          explain(args);
          return all(...args);
        };
        const iterate = statement.iterate.bind(statement);
        statement.iterate = (...args) => {
          explain(args);
          return iterate(...args);
        };
      }
      return statement;
    });
    try {
      const options = { viewerSearch: true, limit: 1 } as const;
      const page = (offset: number) => search.searchObservations(query, { ...options, offset }).map(row => row.title);
      expect(page(0)).toEqual(['Indexed text']);
      expect([...page(1), ...page(2)].sort()).toEqual(['Plugin version cleanup', 'Substring text']);
      expect(page(3)).toEqual([]);
      expect(plans.some(detail => detail.includes('observation_substring_fts'))).toBe(true);
      expect(plans.some(detail => /SCAN (?:o|observations)\b/.test(detail))).toBe(false);
      plans.length = 0;
      expect(search.searchObservations('проверка', options).map(row => row.title)).toEqual(['Unicode substring']);
      expect(plans.some(detail => detail.includes('observation_substring_fts'))).toBe(true);
      expect(plans.some(detail => /SCAN (?:o|observations)\b/.test(detail))).toBe(false);
      store.db.run("UPDATE observations SET files_modified = ? WHERE title = 'Plugin version cleanup'", [JSON.stringify(['src/new-file.ts'])]);
      expect(page(1)).toEqual(['Substring text']);
      expect(search.searchObservations('new-file.ts', options).map(row => row.title)).toEqual(['Plugin version cleanup']);
    } finally {
      spy.mockRestore();
    }
  });

  it('runs FTS independently of the short-term scan and pages the filtered union', () => {
    seedObservation('short-text', 'Short FTS', 'go');
    seedObservation('short-file', 'Short filename', 'path only');
    seedObservation('short-excluded', 'Outside scope', 'go');
    store.db.run("UPDATE observations SET files_read = '[\"src/gopher.ts\"]' WHERE title = 'Short filename'");
    store.db.run("UPDATE observations SET project = 'other' WHERE title = 'Outside scope'");
    const prepare = store.db.prepare.bind(store.db);
    const ftsSteps: string[] = [];
    const spy = spyOn(store.db, 'prepare').mockImplementation((sql: string) => {
      const statement = prepare(sql);
      if (sql.includes('observations_fts MATCH')) {
        const all = statement.all.bind(statement);
        statement.all = (...args) => {
          const steps = prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[];
          ftsSteps.push(...steps.map(step => step.detail).filter(detail => detail.includes('SCAN observations_fts')));
          return all(...args);
        };
      }
      return statement;
    });
    try {
      const page = (offset: number) => search.searchObservations('go', {
        viewerSearch: true, project: 'fts-project', limit: 1, offset,
      }).map(row => row.title);
      expect(page(0)).toEqual(['Short FTS']);
      expect(page(1)).toEqual(['Short filename']);
      expect(page(2)).toEqual([]);
      expect(ftsSteps).toHaveLength(3);
      expect(ftsSteps.every(step => !step.includes('LEFT-JOIN'))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps trigram candidates for JavaScript lowercase mappings that SQLite does not share', () => {
    seedObservation('cherokee', 'Cherokee casing', 'preᎠᎡᎢpost');
    seedObservation('dotted-i', 'Dotted I casing', 'preABİpost');
    seedObservation('kelvin', 'Kelvin casing', 'preABKpost');
    seedObservation('sigma-medial', 'Medial sigma casing', 'preΟΣpost');
    seedObservation('sigma-final', 'Final sigma casing', 'preλας.');
    const lookup = (query: string) => search.searchObservations(query, { viewerSearch: true }).map(row => row.title);
    expect(lookup('ꭰꭱꭲ')).toEqual(['Cherokee casing']);
    expect(lookup('abi')).toEqual(['Dotted I casing']);
    expect(lookup('abİp')).toEqual(['Dotted I casing']);
    expect(lookup('abip')).toEqual([]);
    expect(lookup('abk')).toEqual(['Kelvin casing']);
    expect(lookup('reος')).toEqual(['Medial sigma casing']);
    expect(lookup('reΟΣ')).toEqual(['Medial sigma casing']);
    expect(lookup('λΑσ')).toEqual(['Final sigma casing']);
    expect(lookup('ΛΑΣ')).toEqual(['Final sigma casing']);
  });

  it('does not repeat the FTS union when the recheck skips every match for the offset', () => {
    seedObservation('dotted-i', 'Dotted I casing', 'preABİpost');
    const prepare = store.db.prepare.bind(store.db);
    const spy = spyOn(store.db, 'prepare').mockImplementation(prepare);
    try {
      expect(search.searchObservations('abi', { viewerSearch: true, limit: 1, offset: 1 })).toEqual([]);
      const unions = spy.mock.calls.filter(([sql]) => sql.includes('WITH candidates AS'));
      expect(unions).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('matches decoded quote and backslash paths plus legacy text and removes old trigrams', () => {
    const title = 'Plugin version cleanup';
    const { id } = store.db.query<{ id: number }, [string]>('SELECT id FROM observations WHERE title = ?').get(title)!;
    const path = String.raw`src\spec"draft.ts`;
    store.db.query('UPDATE observations SET files_read = ?, files_modified = ? WHERE id = ?')
      .run(JSON.stringify([path]), 'src/legacy-path.ts', id);
    const lookup = (query: string) => search.searchObservations(query, { viewerSearch: true }).map(row => row.id);
    expect(lookup(path)).toEqual([id]);
    expect(lookup('legacy-path.ts')).toEqual([id]);

    store.db.query('DELETE FROM observations WHERE id = ?').run(id);
    expect(store.db.query(`SELECT rowid FROM observation_substring_fts
      WHERE observation_substring_fts MATCH ?`).all('"spe"')).toEqual([]);
    expect(lookup(path)).toEqual([]);
  });

  it('matches multi-word session summary queries with token-level AND semantics', () => {
    const results = search.searchSessions('orphaned plugin version', { project: 'fts-project' });
    expect(results.map(result => result.request)).toEqual(['Trace orphaned plugin version mismatch during startup']);
  });

  // unicode61 indexes nothing for a token with no letter or digit, so a lone "-" or "&"
  // quoted as its own term is an empty phrase that matches no row — ANDed in, it would
  // zero out a query the old exact-phrase search still answered.
  it('ignores standalone punctuation between terms', () => {
    expect(search.searchObservations('orphaned - plugin & version', { project: 'fts-project' }).map(r => r.title))
      .toEqual(['Plugin version cleanup']);
    expect(search.searchSessions('orphaned — plugin version', { project: 'fts-project' }).map(r => r.request))
      .toEqual(['Trace orphaned plugin version mismatch during startup']);
  });

  // No row holds every word of a pasted wall of text, so the substring
  // fallback answers it. One LIKE group per word used to exceed SQLite's
  // expression-depth limit of 1000 ("Expression tree is too large").
  it('answers a query of a thousand words without overflowing SQLite, with every filter applied', () => {
    const wallOfText = Array.from({ length: 1000 }, (_, index) => `word${index}`).join(' ');
    // Every filter adds a WHERE term on top of the capped substring terms.
    expect(search.searchObservations(wallOfText, {
      project: 'fts-project',
      platformSource: 'claude',
      type: ['bugfix', 'feature'],
      dateRange: { start: 0, end: Date.now() },
      concepts: ['search', 'sqlite'],
      files: ['src/services/sqlite/SessionSearch.ts'],
    })).toEqual([]);
    expect(search.searchSessions(wallOfText, { project: 'fts-project', platformSource: 'claude' })).toEqual([]);
  });

  it('requires every word of a long query, not just the first few', () => {
    // Fragments of longer tokens, so FTS (whole tokens) finds nothing and the
    // substring fallback decides.
    const fragments = Array.from({ length: 40 }, (_, index) => `frag${index}x`);
    seedObservation('obs-long', 'Long record', fragments.map(fragment => `pre${fragment}post`).join(' '));

    expect(search.searchObservations(fragments.join(' '), { project: 'fts-project' }).map(r => r.title))
      .toEqual(['Long record']);
    expect(search.searchObservations([...fragments, 'absentfragment'].join(' '), { project: 'fts-project' }))
      .toEqual([]);
  });

  it('matches by substring on each distinct term, up to a statement-size cap', () => {
    // A repeated term adds nothing to an AND. The longest term is tested first (#7399).
    expect(buildSubstringClause('plugin plugin version plugin', ['o.title']).params)
      .toEqual(['%version%', '%plugin%']);
    // Past the cap, the leading terms are kept.
    const termCount = SessionSearch.MAX_SUBSTRING_TERMS + 500;
    const capped = buildSubstringClause(Array.from({ length: termCount }, (_, index) => `w${index}`).join(' '), ['o.title']);
    expect(capped.params).toHaveLength(SessionSearch.MAX_SUBSTRING_TERMS);
    expect(capped.params).toContain('%w0%');
    expect(capped.params).not.toContain(`%w${SessionSearch.MAX_SUBSTRING_TERMS}%`);
  });
});
