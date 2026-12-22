import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { stemToken } from '../../../src/services/sqlite/hybrid-keyword-recall.js';

function createFixture(dbPath = ':memory:') {
  const store = new SessionStore(dbPath);
  const search = new SessionSearch(store.db);
  return { store, search };
}

function seedNote(
  store: SessionStore,
  project: string,
  sessionKey: string,
  title: string,
  narrative: string,
  epochMs: number,
): number {
  const sdkId = store.createSDKSession(sessionKey, project, 'seed');
  const memId = store.ensureMemorySessionIdRegistered(sdkId, `${sessionKey}-mem`);
  const res = store.storeObservation(
    memId,
    project,
    {
      type: 'discovery',
      title,
      subtitle: '',
      facts: [],
      narrative,
      concepts: [],
      files_read: [],
      files_modified: [],
    },
    1,
    0,
    epochMs,
    undefined,
    { skipTitleDedup: true },
  );
  return res.id;
}

describe('hybrid keyword recall fallback (PR 1: stopwords, stems & concept clusters)', () => {
  // Maintainer review regression #1: exact matches stay untouched and never get replaced.
  it('preserves exact keyword matches untouched when searching "cache Redis-7.2"', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-app', 's-1', 'Cache 1', 'Our cache is Redis-7.2.', 1_700_000_001_000);
      seedNote(store, 'ws-app', 's-2', 'Cache 2', 'Our cache is now Dragonfly.', 1_700_000_002_000);

      for (const orderBy of ['relevance', 'date_desc'] as const) {
        const rows = search.searchObservations('cache Redis-7.2', {
          project: 'ws-app',
          orderBy,
          limit: 5,
        });
        expect(rows).toHaveLength(1);
        expect(rows[0]!.narrative).toBe('Our cache is Redis-7.2.');
      }

      // Searching plain "cache" also returns BOTH matching notes without hiding the older one.
      const allCache = search.searchObservations('cache', {
        project: 'ws-app',
        orderBy: 'relevance',
        limit: 5,
      });
      expect(allCache.map(r => r.narrative).sort()).toEqual([
        'Our cache is Redis-7.2.',
        'Our cache is now Dragonfly.',
      ]);
    } finally {
      store.close();
    }
  });

  // Maintainer review regression #2: filter before paging so >200 prefix-colliding rows never hide a match.
  it('finds an older "cache" note behind 201 newer "cacheable" notes in both date_desc and relevance', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-cache', 's-old', 'Cache choice', 'Primary cache uses Valkey.', 1_700_000_000_000);
      for (let i = 1; i <= 201; i++) {
        seedNote(
          store,
          'ws-cache',
          `s-new-${i}`,
          `HTTP header ${i}`,
          `Static asset ${i} is marked cacheable by CDN edge rules.`,
          1_700_000_000_000 + i * 1_000,
        );
      }

      const byDate = search.searchObservations('what is the cache', {
        project: 'ws-cache',
        orderBy: 'date_desc',
        limit: 3,
      });
      expect(byDate).toHaveLength(1);
      expect(byDate[0]!.narrative).toBe('Primary cache uses Valkey.');

      const byRel = search.searchObservations('what is the cache', {
        project: 'ws-cache',
        orderBy: 'relevance',
        limit: 3,
      });
      expect(byRel).toHaveLength(1);
      expect(byRel[0]!.narrative).toBe('Primary cache uses Valkey.');
    } finally {
      store.close();
    }
  });

  // Maintainer review regression #3: multi-project queries return matches from every requested project.
  it('returns notes from both projects when searching "shared queue" across projects: [ws-one, ws-two]', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-one', 's-1', 'Queue one', 'Our shared queue is RabbitMQ.', 1_700_000_001_000);
      seedNote(store, 'ws-two', 's-2', 'Queue two', 'Our shared queue is NATS.', 1_700_000_002_000);

      for (const orderBy of ['relevance', 'date_desc'] as const) {
        const rows = search.searchObservations('shared queue', {
          projects: ['ws-one', 'ws-two'],
          orderBy,
          limit: 10,
        });
        expect(rows.map(r => r.project).sort()).toEqual(['ws-one', 'ws-two']);
      }
    } finally {
      store.close();
    }
  });

  // Maintainer review regression #4: keep the long-prompt pickRareWords guard intact.
  it('returns empty on a long (>=600 char) unscoped prompt of very common words plus one absent word', () => {
    const { store, search } = createFixture();
    try {
      // Seed 30 notes containing the same very common words so every query word exceeds the rarity share limit.
      for (let i = 0; i < 30; i++) {
        seedNote(
          store,
          'ws-common',
          `s-${i}`,
          `Routine update ${i}`,
          'System module handler routine pipeline worker status report verified cleanly.',
          1_700_000_000_000 + i * 1_000,
        );
      }

      const repeated = 'system module handler routine pipeline worker status report '.repeat(12);
      const longPrompt = `${repeated} nonexistentuniqueabsenttokenxyz`;
      expect([...longPrompt].length).toBeGreaterThanOrEqual(600);

      const rows = search.searchObservations(longPrompt, {
        orderBy: 'relevance',
        limit: 30,
      });
      expect(rows).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('strips stopwords & workspace names, recovers natural-language queries, and abstains on absent topics', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-atlas', 's-1', 'Atlas DB', 'PostgreSQL-16 handles transactional storage.', 1_700_000_001_000);
      seedNote(store, 'ws-atlas', 's-2', 'Atlas webhook', 'Webhook payloads are signed with HMAC-SHA256.', 1_700_000_002_000);
      seedNote(store, 'ws-atlas', 's-3', 'Atlas SBOM', 'Container provenance manifests generate with Syft-1.18.', 1_700_000_003_000);
      seedNote(store, 'ws-atlas', 's-4', 'Atlas queue', 'Our Atlas queue is now Green.', 1_700_000_004_000);
      for (let i = 0; i < 12; i++) {
        seedNote(store, 'ws-atlas', `s-c-${i}`, `Atlas chatter ${i}`, `Atlas standup logistics note ${i}.`, 1_700_000_100_000 + i * 1_000);
      }

      expect(stemToken('transactions')).toBe(stemToken('transactional'));

      const dbRes = search.searchObservations('What relational store did we pick for Atlas transactions?', {
        project: 'ws-atlas',
        orderBy: 'relevance',
        limit: 3,
      });
      expect(dbRes.length).toBeGreaterThan(0);
      expect(dbRes[0]!.narrative).toContain('PostgreSQL-16');

      const webhookRes = search.searchObservations('Which signature algorithm authenticates Atlas webhooks?', {
        project: 'ws-atlas',
        orderBy: 'relevance',
        limit: 3,
      });
      expect(webhookRes.length).toBeGreaterThan(0);
      expect(webhookRes[0]!.narrative).toContain('HMAC-SHA256');

      const sbomRes = search.searchObservations('Which software bill of materials tool signs Atlas containers?', {
        project: 'ws-atlas',
        orderBy: 'relevance',
        limit: 3,
      });
      expect(sbomRes.length).toBeGreaterThan(0);
      expect(sbomRes[0]!.narrative).toContain('Syft-1.18');

      // Absent topic mentioning the workspace name must return empty, not unrelated chatter.
      const absentRes = search.searchObservations('What mobile push notification vendor does Atlas use?', {
        project: 'ws-atlas',
        orderBy: 'relevance',
        limit: 3,
      });
      expect(absentRes).toEqual([]);

      // Unrelated "broker" should not false-match "queue".
      const brokerRes = search.searchObservations('What is the Atlas message broker?', {
        project: 'ws-atlas',
        orderBy: 'relevance',
        limit: 3,
      });
      expect(brokerRes).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('paginates widened fallback results cleanly with limit and offset', () => {
    const { store, search } = createFixture();
    try {
      for (let i = 1; i <= 5; i++) {
        seedNote(store, 'ws-page', `s-${i}`, `Retry note ${i}`, `Backoff rule ${i} retries transient errors.`, 1_700_000_000_000 + i * 1_000);
      }

      const page1 = search.searchObservations('how do retries work here?', {
        project: 'ws-page',
        orderBy: 'date_desc',
        limit: 2,
        offset: 0,
      });
      const page2 = search.searchObservations('how do retries work here?', {
        project: 'ws-page',
        orderBy: 'date_desc',
        limit: 2,
        offset: 2,
      });
      const page3 = search.searchObservations('how do retries work here?', {
        project: 'ws-page',
        orderBy: 'date_desc',
        limit: 2,
        offset: 4,
      });
      const page4 = search.searchObservations('how do retries work here?', {
        project: 'ws-page',
        orderBy: 'date_desc',
        limit: 2,
        offset: 6,
      });

      expect(page1.map(r => r.title)).toEqual(['Retry note 5', 'Retry note 4']);
      expect(page2.map(r => r.title)).toEqual(['Retry note 3', 'Retry note 2']);
      expect(page3.map(r => r.title)).toEqual(['Retry note 1']);
      expect(page4).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('handles multilingual/accented, code-symbol, emoji, punctuation, FTS operator, and stopword-only queries safely', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-edge', 's-1', 'Unicode note', 'The café résumé parser handles naive UTF-8 and C++20 std::vector<uint8_t>.', 1_700_000_001_000);
      seedNote(store, 'ws-edge', 's-2', 'CLI flag', 'Enable SIMD with --enable-simd in build.rs.', 1_700_000_002_000);

      const accented = search.searchObservations('How does cafe resume parsing work?', {
        project: 'ws-edge',
        orderBy: 'relevance',
        limit: 3,
      });
      expect(accented.length).toBeGreaterThan(0);
      expect(accented[0]!.narrative).toContain('café résumé');

      const cpp = search.searchObservations('Where do we use std::vector<uint8_t> in C++20?', {
        project: 'ws-edge',
        orderBy: 'relevance',
        limit: 3,
      });
      expect(cpp.length).toBeGreaterThan(0);

      const flag = search.searchObservations('Which build flag is --enable-simd?', {
        project: 'ws-edge',
        orderBy: 'relevance',
        limit: 3,
      });
      expect(flag.length).toBeGreaterThan(0);

      for (const degenerate of ['', '   ', '!!! ??? ---', '🚀🔥', 'NOT OR AND NEAR * ^ :', 'what is the for of to']) {
        expect(() => search.searchObservations(degenerate, { project: 'ws-edge', orderBy: 'relevance', limit: 3 })).not.toThrow();
      }
    } finally {
      store.close();
    }
  });

  it('lets SQLite page the fallback instead of reading every matching note', () => {
    const { store, search } = createFixture();
    try {
      for (let i = 0; i < 60; i++) {
        seedNote(store, 'ws-many', `s-${i}`, `Retry note ${i}`, `Backoff rule ${i} retries transient errors.`, 1_700_000_000_000 + i * 1_000);
      }
      // Any statement that reads whole notes must carry the caller's page size.
      const noteReads: Array<{ sql: string; params: unknown[] }> = [];
      const prepare = store.db.prepare.bind(store.db);
      (store.db as any).prepare = (sql: string) => {
        const statement = prepare(sql);
        if (!/SELECT o\.\*/.test(sql)) return statement;
        const all = statement.all.bind(statement);
        (statement as any).all = (...params: unknown[]) => { noteReads.push({ sql, params }); return (all as any)(...params); };
        (statement as any).iterate = () => { throw new Error('fallback streamed notes'); };
        return statement;
      };
      const rows = search.searchObservations('how do retrying clients behave here?', { project: 'ws-many', orderBy: 'relevance', limit: 3 });
      expect(rows).toHaveLength(3);
      expect(noteReads.length).toBeGreaterThan(0);
      for (const read of noteReads) expect(read.sql).toMatch(/LIMIT \? OFFSET \?/);
    } finally {
      store.close();
    }
  });

  it('finds every form of a word whose stem changes spelling', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-forms', 's-1', 'One', 'Uploads get three retries.', 1_700_000_001_000);
      seedNote(store, 'ws-forms', 's-2', 'Two', 'The client is retrying uploads.', 1_700_000_002_000);
      seedNote(store, 'ws-forms', 's-3', 'Three', 'Shared libraries load lazily.', 1_700_000_003_000);
      const titles = (query: string) => search.searchObservations(query, { project: 'ws-forms', orderBy: 'date_desc', limit: 5 }).map(row => row.title);
      expect(titles('what is the retry policy')).toEqual(['Two', 'One']);
      expect(titles('library')).toEqual(['Three']);
    } finally {
      store.close();
    }
  });

  it('uses related terms only when no note holds the topic itself', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-tier', 's-1', 'Sql', 'The sql layer moved.', 1_700_000_001_000);
      const ask = () => search.searchObservations('which database did we choose', { project: 'ws-tier', orderBy: 'relevance', limit: 5 }).map(row => row.title);
      expect(ask()).toEqual(['Sql']);
      seedNote(store, 'ws-tier', 's-2', 'Database', 'The database is SQLite.', 1_700_000_002_000);
      expect(ask()).toEqual(['Database']);
    } finally {
      store.close();
    }
  });

  it('never splits an identifier or hyphenated word into loose matches', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-ident', 's-1', 'Pool', 'Raised the db connection pool and its rate limit.', 1_700_000_001_000);
      seedNote(store, 'ws-ident', 's-2', 'Limiter', 'The rate-limit is per user.', 1_700_000_002_000);
      const titles = (query: string) => search.searchObservations(query, { project: 'ws-ident', orderBy: 'relevance', limit: 5 }).map(row => row.title);
      expect(titles('DB_CONN_1042')).toEqual([]);
      expect(titles('what is DB_CONN_1042 for')).toEqual([]);
      expect(titles('rate-limit dashboards')).toEqual([]);
      expect(titles('datastore')).toEqual([]);
      expect(titles('pool X')).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('keeps the any-term fallback for a question made only of stopwords', () => {
    const { store, search } = createFixture();
    try {
      seedNote(store, 'ws-stop', 's-1', 'Last step', 'This was the last step before the switch.', 1_700_000_001_000);
      const rows = search.searchObservations('what was before that', { project: 'ws-stop', orderBy: 'relevance', limit: 5 });
      expect(rows).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it('stays fast without temp-B-tree sorting on 10,000+ rows and handles concurrent WAL writes/reads', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmem-hybrid-pr1-'));
    const dbPath = path.join(tmpDir, 'stress.db');
    const store = new SessionStore(dbPath);
    const readerDb = new Database(dbPath, { readonly: true });
    const search = new SessionSearch(store.db);
    const readerSearch = new SessionSearch(readerDb, { readOnly: true });
    try {
      const bulkSdkId = store.createSDKSession('bulk-s', 'ws-scale', 'bulk');
      const bulkMemId = store.ensureMemorySessionIdRegistered(bulkSdkId, 'bulk-s-mem');
      const insertObs = store.db.prepare(`
        INSERT INTO observations (
          memory_session_id, project, type, title, subtitle, facts, narrative, text,
          concepts, files_read, files_modified, prompt_number, discovery_tokens,
          created_at, created_at_epoch
        ) VALUES (?, ?, 'discovery', ?, '', '[]', ?, ?, '[]', '[]', '[]', 1, 0, ?, ?)
      `);
      const now = 1_700_000_000_000;
      store.db.transaction(() => {
        insertObs.run(bulkMemId, 'ws-scale', 'Needle', 'Scale transactional datastore uses CockroachDB-24.', 'Scale transactional datastore uses CockroachDB-24.', new Date(now).toISOString(), now);
        for (let i = 1; i <= 10_000; i++) {
          const ts = now + i * 1_000;
          insertObs.run(bulkMemId, 'ws-scale', `Log ${i}`, `Routine operational heartbeat entry ${i}.`, `Routine operational heartbeat entry ${i}.`, new Date(ts).toISOString(), ts);
        }
      })();

      // Verify bounded scope sampling uses no TEMP B-TREE sort.
      const plan = store.db
        .prepare('EXPLAIN QUERY PLAN SELECT o.title, o.narrative, o.text FROM observations o WHERE o.project = ? LIMIT 200')
        .all('ws-scale') as Array<{ detail: string }>;
      expect(plan.some(p => /TEMP B-TREE/i.test(p.detail))).toBe(false);

      const t0 = performance.now();
      const found = search.searchObservations('What database handles Scale transactions?', {
        project: 'ws-scale',
        orderBy: 'relevance',
        limit: 3,
      });
      const elapsedMs = performance.now() - t0;
      expect(found.length).toBeGreaterThan(0);
      expect(found[0]!.narrative).toContain('CockroachDB-24');
      expect(elapsedMs).toBeLessThan(250);

      // Interleaved WAL writes + read-only searches (25 cycles, zero SQLITE_BUSY).
      for (let i = 0; i < 25; i++) {
        seedNote(store, 'ws-wal', `wal-${i}`, `WAL retry ${i}`, `Backoff interval ${i} handles transient timeouts.`, now + 20_000_000 + i * 1_000);
        const hits = readerSearch.searchObservations('how do transient timeouts retry?', {
          project: 'ws-wal',
          orderBy: 'date_desc',
          limit: 3,
        });
        expect(hits.length).toBeGreaterThan(0);
      }
    } finally {
      readerDb.close();
      store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
