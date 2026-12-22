import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../../src/services/worker/TimelineService.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';

describe('hybrid SQLite/FTS5 keyword recall, abstention, and decision chains', () => {
  let store: SessionStore;
  let search: SessionSearch;
  let manager: SearchManager;
  let seq = 0;

  function seed(project: string, title: string, narrative: string, epochOffsetMs = 0): number {
    const key = `hybrid-${project}-${seq++}`;
    const sdkId = store.createSDKSession(key, project, 'seed');
    const memId = store.ensureMemorySessionIdRegistered(sdkId, `${key}-mem`);
    return store.storeObservation(memId, project, {
      type: 'discovery',
      title,
      subtitle: 'Manual memory',
      facts: [],
      narrative,
      concepts: [],
      files_read: [],
      files_modified: [],
    }, 1, 0, 1_750_000_000_000 + epochOffsetMs, undefined, { skipTitleDedup: true }).id;
  }

  beforeEach(() => {
    seq = 0;
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
    manager = new SearchManager(search, store, null, new FormattingService(), new TimelineService());
  });

  afterEach(() => {
    store.close();
  });

  it('honors CLAUDE_MEM_DISABLE_EMBEDDINGS=1 in SettingsDefaultsManager', () => {
    const prev = process.env.CLAUDE_MEM_DISABLE_EMBEDDINGS;
    try {
      process.env.CLAUDE_MEM_DISABLE_EMBEDDINGS = '1';
      expect(SettingsDefaultsManager.environmentOverride('CLAUDE_MEM_SEARCH_BY_MEANING')).toBe('false');
      process.env.CLAUDE_MEM_DISABLE_EMBEDDINGS = 'true';
      expect(SettingsDefaultsManager.environmentOverride('CLAUDE_MEM_SEARCH_BY_MEANING')).toBe('false');
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_MEM_DISABLE_EMBEDDINGS;
      else process.env.CLAUDE_MEM_DISABLE_EMBEDDINGS = prev;
    }
  });

  it('strips stopwords and workspace tokens and returns empty instead of trailing chatter on absent topics', () => {
    for (let i = 0; i < 16; i++) {
      seed('ws-alpha', `Alpha note ${i}`, `Our Alpha service component ${i} is module-${i}.`, i * 10);
    }
    for (let i = 0; i < 10; i++) {
      seed('ws-alpha', `Chatter ${i}`, `Watered office plants and verified printer toner ${i}.`, 1000 + i * 10);
    }
    seed('ws-beta', 'Beta billing', 'Our Beta billing currency is EUR.', 2000);

    const absent = search.searchObservations('What is our Alpha billing currency?', { project: 'ws-alpha', limit: 3 });
    expect(absent).toEqual([]);

    const siblingLeak = search.searchObservations('What is the Beta billing currency?', { project: 'ws-alpha', limit: 3 });
    expect(siblingLeak).toEqual([]);
  });

  it('matches morphological inflections and technical concept synonyms without embeddings', async () => {
    for (let i = 0; i < 14; i++) {
      seed('ws-beacon', `Background ${i}`, `Routine maintenance note ${i}.`, i * 10);
    }
    seed('ws-beacon', 'Database rationale', 'We picked PostgreSQL-16 for transactional storage.', 200);
    seed('ws-beacon', 'Webhook signing', 'Webhook payloads are signed with HMAC-SHA256.', 300);
    seed('ws-beacon', 'Container SBOM generator', 'Container provenance manifests generate with Syft-1.18 on tag.', 400);
    seed('ws-beacon', 'Log aggregation sink', 'We standardized on ClickHouse-Cloud for log aggregation.', 500);

    const r1 = await manager.search({
      query: 'What relational store did we pick for Beacon transactions?',
      project: 'ws-beacon',
      limit: 3,
      format: 'json',
    });
    expect(r1.observations.map((o: any) => o.narrative)).toContain('We picked PostgreSQL-16 for transactional storage.');

    const r2 = await manager.search({
      query: 'Which signature algorithm authenticates Beacon webhooks?',
      project: 'ws-beacon',
      limit: 3,
      format: 'json',
    });
    expect(r2.observations.map((o: any) => o.narrative)).toContain('Webhook payloads are signed with HMAC-SHA256.');

    const r3 = await manager.search({
      query: 'Which software bill of materials tool signs Beacon containers?',
      project: 'ws-beacon',
      limit: 3,
      format: 'json',
    });
    expect(r3.observations.map((o: any) => o.narrative)).toContain(
      'Container provenance manifests generate with Syft-1.18 on tag.',
    );

    const r4 = await manager.search({
      query: 'Which telemetry storage backend collects Beacon logs?',
      project: 'ws-beacon',
      limit: 3,
      format: 'json',
    });
    expect(r4.observations.map((o: any) => o.narrative)).toContain(
      'We standardized on ClickHouse-Cloud for log aggregation.',
    );
  });

  it('resolves 5-revision current state and mid-chain / oscillation prior-decision pairs', async () => {
    // 5-step monotonic chain: Copper -> Amber -> Slate -> Indigo -> Green
    seed('ws-atlas', 'Atlas queue 1', 'Our Atlas queue is Copper.', 10);
    seed('ws-atlas', 'Atlas queue 2', 'Our Atlas queue is now Amber.', 20);
    seed('ws-atlas', 'Atlas queue 3', 'Our Atlas queue is now Slate.', 30);
    seed('ws-atlas', 'Atlas queue 4', 'Our Atlas queue is now Indigo.', 40);
    seed('ws-atlas', 'Atlas queue 5', 'Our Atlas queue is now Green.', 50);

    // 4-step oscillation chain: Redis-7.2 -> Valkey-8 -> Dragonfly-1.26 -> Valkey-8
    seed('ws-atlas', 'Atlas cache 1', 'For Atlas cache tier, we chose Redis-7.2.', 15);
    seed('ws-atlas', 'Atlas cache 2', 'For Atlas cache tier, we switched to Valkey-8.', 25);
    seed('ws-atlas', 'Atlas cache 3', 'For Atlas cache tier, we switched to Dragonfly-1.26.', 35);
    seed('ws-atlas', 'Atlas cache 4', 'For Atlas cache tier, we switched to Valkey-8.', 45);

    // Tail chatter
    for (let i = 0; i < 6; i++) {
      seed('ws-atlas', `Chatter ${i}`, `Adjusted thermostat schedule ${i}.`, 100 + i);
    }

    const curQueue = await manager.search({
      query: 'After all updates, what is our current Atlas queue?',
      project: 'ws-atlas',
      limit: 3,
      orderBy: 'relevance',
      format: 'json',
    });
    expect(curQueue.observations.map((o: any) => o.narrative)).toEqual(['Our Atlas queue is now Green.']);

    const curCache = await manager.search({
      query: 'Which Atlas cache tier is active right now?',
      project: 'ws-atlas',
      limit: 3,
      orderBy: 'relevance',
      format: 'json',
    });
    expect(curCache.observations.map((o: any) => o.narrative)).toEqual(['For Atlas cache tier, we switched to Valkey-8.']);

    const prevMid = await manager.search({
      query: 'What was our Atlas queue before switching to Indigo?',
      project: 'ws-atlas',
      limit: 3,
      orderBy: 'relevance',
      format: 'json',
    });
    expect(prevMid.observations.map((o: any) => o.narrative)).toEqual([
      'Our Atlas queue is now Slate.',
      'Our Atlas queue is now Indigo.',
    ]);

    const prevOsc = await manager.search({
      query: 'Which Atlas cache tier did we use right before reverting to Valkey-8?',
      project: 'ws-atlas',
      limit: 3,
      orderBy: 'relevance',
      format: 'json',
    });
    expect(prevOsc.observations.map((o: any) => o.narrative)).toEqual([
      'For Atlas cache tier, we switched to Dragonfly-1.26.',
      'For Atlas cache tier, we switched to Valkey-8.',
    ]);
  });

  it('does not collapse across projects when project/projects is omitted', async () => {
    seed('ws-one', 'Shared queue 1', 'Our shared queue is Copper.', 10);
    seed('ws-one', 'Shared queue 2', 'Our shared queue is now Amber.', 20);
    seed('ws-two', 'Shared queue 3', 'Our shared queue is now Cobalt.', 30);

    const unscoped = await manager.search({
      query: 'What is our current shared queue?',
      limit: 10,
      orderBy: 'relevance',
      format: 'json',
    });
    expect(unscoped.observations.length).toBe(3);
  });

  it('preserves newest decision revisions in projects with >500 observations', async () => {
    seed('ws-large', 'Large queue 1', 'Our Large queue is Copper.', 10);
    for (let i = 0; i < 510; i++) {
      seed('ws-large', `Routine event ${i}`, `Routine background log entry ${i}.`, 100 + i);
    }
    seed('ws-large', 'Large queue 2', 'Our Large queue is now Slate.', 10_000);
    seed('ws-large', 'Large queue 3', 'Our Large queue is now Emerald.', 20_000);

    const cur = await manager.search({
      query: 'What is our current Large queue?',
      project: 'ws-large',
      limit: 3,
      orderBy: 'relevance',
      format: 'json',
    });
    expect(cur.observations.map((o: any) => o.narrative)).toEqual(['Our Large queue is now Emerald.']);

    const prev = await manager.search({
      query: 'What was our Large queue before switching to Emerald?',
      project: 'ws-large',
      limit: 3,
      orderBy: 'relevance',
      format: 'json',
    });
    expect(prev.observations.map((o: any) => o.narrative)).toEqual([
      'Our Large queue is now Slate.',
      'Our Large queue is now Emerald.',
    ]);
  });

  it('does not collapse ordinary descriptive sentences like "The server is running on port 3000"', async () => {
    seed('ws-srv', 'Server status 1', 'The server is running on port 3000.', 10);
    seed('ws-srv', 'Server status 2', 'The server is running on port 8080.', 20);
    seed('ws-srv', 'Server health', 'The server health endpoint responds cleanly.', 30);
    seed('ws-srv', 'Server TLS', 'The server uses TLS 1.3.', 40);

    const res = await manager.search({
      query: 'What server status details do we have?',
      project: 'ws-srv',
      limit: 20,
      orderBy: 'relevance',
      format: 'json',
    });
    expect(res.observations.length).toBe(4);
  });

  it('handles multilingual, accented, code-symbol, punctuation, FTS-operator, and empty/whitespace queries cleanly', () => {
    seed('ws-edge', 'C++ vector', 'Use std::vector<uint8_t> with C++20 --enable-simd in src/core/buf.cpp.', 10);
    seed('ws-edge', 'Accented Cyrillic', 'Настройка аутентификации для café résumé пользователь@example.com 🚀', 20);
    seed('ws-edge', 'ASCII cafe', 'Plain ascii cafe resume notes without diacritics.', 30);
    seed('ws-edge', 'CJK mixed', '配置 payload优先使用LLM 路由策略', 40);

    expect(search.searchObservations('std::vector<uint8_t> C++20 --enable-simd', { project: 'ws-edge', limit: 3 }).map(r => r.title))
      .toEqual(['C++ vector']);
    expect(search.searchObservations('аутентификации café résumé', { project: 'ws-edge', limit: 3 }).map(r => r.title))
      .toEqual(['Accented Cyrillic']);
    expect(search.searchObservations('café résumé', { project: 'ws-edge', limit: 2 }).map(r => r.title).sort())
      .toEqual(['ASCII cafe', 'Accented Cyrillic']);
    expect(search.searchObservations('payload优先使用LLM', { project: 'ws-edge', limit: 3 }).map(r => r.title))
      .toEqual(['CJK mixed']);
    expect(search.searchObservations('🚀', { project: 'ws-edge', limit: 3 }).map(r => r.title))
      .toEqual(['Accented Cyrillic']);

    // Punctuation-only, FTS5 operators, whitespace-only, and stopword-only queries must never throw or dump noise
    expect(search.searchObservations('!!! --- () "" ***', { project: 'ws-edge', limit: 3 })).toEqual([]);
    expect(search.searchObservations('NOT OR AND NEAR * ^ :', { project: 'ws-edge', limit: 3 })).toEqual([]);
    expect(search.searchObservations('   \t\n  ', { project: 'ws-edge', limit: 3 })).toEqual([]);
    expect(search.searchObservations('what is our current active', { project: 'ws-edge', limit: 3 })).toEqual([]);
    // Empty query with project filter preserves filter-only browse semantics
    expect(search.searchObservations('', { project: 'ws-edge', limit: 2 }).length).toBe(2);
  });

  it('handles non-value before-anchors, first-revision anchors, direct value lookups, and limit/offset clamping', () => {
    seed('ws-anchor', 'Anchor cache 1', 'For Anchor cache tier, we chose Redis-7.2.', 10);
    seed('ws-anchor', 'Anchor cache 2', 'For Anchor cache tier, we switched to Valkey-8.', 20);
    seed('ws-anchor', 'Anchor cache 3', 'For Anchor cache tier, we switched to Dragonfly-1.26.', 30);

    // Non-value phrase ("before production launch") falls back to latest transition pair rather than wiping results
    const badAnchor = search.searchObservations('What was our Anchor cache tier before production launch?', {
      project: 'ws-anchor',
      orderBy: 'relevance',
      limit: 3,
    });
    expect(badAnchor.map(r => r.narrative)).toEqual([
      'For Anchor cache tier, we switched to Valkey-8.',
      'For Anchor cache tier, we switched to Dragonfly-1.26.',
    ]);

    // Asking before the very first revision returns empty
    const beforeFirst = search.searchObservations('What was our Anchor cache tier before switching to Redis-7.2?', {
      project: 'ws-anchor',
      orderBy: 'relevance',
      limit: 3,
    });
    expect(beforeFirst).toEqual([]);

    // Direct lookup of a specific tool/value is not hijacked into a different revision
    const directVal = search.searchObservations('Redis-7.2', {
      project: 'ws-anchor',
      orderBy: 'relevance',
      limit: 3,
    });
    expect(directVal.map(r => r.narrative)).toEqual(['For Anchor cache tier, we chose Redis-7.2.']);

    // Relevance exact-hit fallback respects limit and offset even for stopword-only exact matches
    for (let i = 0; i < 6; i++) {
      seed('ws-clamp', `Clamp ${i}`, `the note item ${i}`, 100 + i);
    }
    const page1 = search.searchObservations('the', { project: 'ws-clamp', orderBy: 'relevance', limit: 2, offset: 0 });
    const page2 = search.searchObservations('the', { project: 'ws-clamp', orderBy: 'relevance', limit: 2, offset: 2 });
    expect(page1.length).toBe(2);
    expect(page2.length).toBe(2);
    expect(page1.map(r => r.id)).not.toEqual(page2.map(r => r.id));
  });

  it('recovers decision chains recorded >500 rows ago in 10,000+ row projects using FTS5 index seeks without full-project temp sorts', () => {
    const sdkId = store.createSDKSession('scale-sess', 'ws-scale', 'seed');
    const memId = store.ensureMemorySessionIdRegistered(sdkId, 'scale-mem');
    const baseEpoch = 1_750_000_000_000;

    store.db.transaction(() => {
      const ins = store.db.prepare(`
        INSERT INTO observations (
          memory_session_id, project, type, title, subtitle, narrative, text,
          facts, concepts, files_read, files_modified, prompt_number, discovery_tokens,
          created_at, created_at_epoch
        ) VALUES (?, 'ws-scale', 'discovery', ?, 'seed', ?, ?, '[]', '[]', '[]', '[]', 1, 0, ?, ?)
      `);
      const vals = ['Copper', 'Amber', 'Slate', 'Indigo', 'Emerald'];
      for (let i = 0; i < vals.length; i++) {
        const txt = i === 0 ? 'Our Scale queue is Copper.' : `Our Scale queue is now ${vals[i]}.`;
        ins.run(memId, `Scale queue ${i + 1}`, txt, txt, new Date(baseEpoch + i * 1000).toISOString(), baseEpoch + i * 1000);
      }
      for (let i = 0; i < 10_000; i++) {
        const txt = `Routine batch worker tick ${i} status ok.`;
        ins.run(memId, `Tick ${i}`, txt, txt, new Date(baseEpoch + 100_000 + i * 100).toISOString(), baseEpoch + 100_000 + i * 100);
      }
    })();

    // Inspect query plans for analyzeQueryScope sample and resolveDecisionChain FTS5 seek
    const samplePlan = store.db
      .prepare("EXPLAIN QUERY PLAN SELECT o.title, o.narrative, o.text FROM observations o WHERE (o.project COLLATE NOCASE IN (?) OR o.merged_into_project COLLATE NOCASE IN (?)) LIMIT 200")
      .all('ws-scale', 'ws-scale') as Array<{ detail: string }>;
    expect(samplePlan.some(p => p.detail.includes('TEMP B-TREE'))).toBe(false);

    const t0 = performance.now();
    const cur = search.searchObservations('What is our current Scale queue?', {
      project: 'ws-scale',
      orderBy: 'relevance',
      limit: 3,
    });
    const elapsedMs = performance.now() - t0;
    expect(cur.map(r => r.narrative)).toEqual(['Our Scale queue is now Emerald.']);
    expect(elapsedMs).toBeLessThan(250);

    const prior = search.searchObservations('What was our Scale queue before switching to Indigo?', {
      project: 'ws-scale',
      orderBy: 'relevance',
      limit: 3,
    });
    expect(prior.map(r => r.narrative)).toEqual([
      'Our Scale queue is now Slate.',
      'Our Scale queue is now Indigo.',
    ]);
  });

  it('remains consistent and error-free under interleaved WAL writes and reads across two connections', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cmem-hybrid-wal-'));
    const dbPath = path.join(dir, 'wal.db');
    const writer = new SessionStore(dbPath);
    const readerStore = new SessionStore(dbPath);
    const readerSearch = new SessionSearch(readerStore.db);
    try {
      const sdkId = writer.createSDKSession('wal-sess', 'ws-wal', 'seed');
      const memId = writer.ensureMemorySessionIdRegistered(sdkId, 'wal-mem');
      const save = (title: string, narrative: string, offsetMs: number) =>
        writer.storeObservation(memId, 'ws-wal', {
          type: 'discovery',
          title,
          subtitle: 'wal',
          facts: [],
          narrative,
          concepts: [],
          files_read: [],
          files_modified: [],
        }, 1, 0, 1_750_000_000_000 + offsetMs, undefined, { skipTitleDedup: true });

      save('WAL queue 1', 'Our WAL queue is Copper.', 10);
      save('WAL queue 2', 'Our WAL queue is now Amber.', 20);

      for (let i = 0; i < 40; i++) {
        save(`WAL noise ${i}`, `Concurrent background write ${i}.`, 100 + i * 10);
        if (i === 20) {
          save('WAL queue 3', 'Our WAL queue is now Emerald.', 5000);
        }
        const rows = readerSearch.searchObservations('What is our current WAL queue?', {
          project: 'ws-wal',
          orderBy: 'relevance',
          limit: 3,
        });
        expect(rows.length).toBe(1);
        expect(rows[0]!.narrative).toBe(i < 20 ? 'Our WAL queue is now Amber.' : 'Our WAL queue is now Emerald.');
      }
    } finally {
      readerStore.close();
      writer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves original/first, full history, multi-word anchors, subject-word anchors, and avoids queue/broker false matches', () => {
    seed('ws-adv', 'Adv queue 1', 'Our Adv queue is Copper.', 10);
    seed('ws-adv', 'Adv queue 2', 'Our Adv queue is now Amber.', 20);
    seed('ws-adv', 'Adv queue 3', 'Our Adv queue is now Slate.', 30);
    seed('ws-adv', 'Adv queue 4', 'Our Adv queue is now Indigo.', 40);
    seed('ws-adv', 'Adv queue 5', 'Our Adv queue is now Emerald.', 50);

    seed('ws-adv', 'Adv DB 1', 'For Adv DB, we chose MySQL 8.', 60);
    seed('ws-adv', 'Adv DB 2', 'For Adv DB, we switched to Postgres 15.', 70);
    seed('ws-adv', 'Adv DB 3', 'For Adv DB, we switched to Postgres 16.', 80);

    // Original / first revision queries return the initial decision, not the last two
    const orig = search.searchObservations('What was our original Adv queue?', {
      project: 'ws-adv',
      orderBy: 'relevance',
      limit: 3,
    });
    expect(orig.map(r => r.narrative)).toEqual(['Our Adv queue is Copper.']);

    const first = search.searchObservations('What was the first Adv queue we used?', {
      project: 'ws-adv',
      orderBy: 'relevance',
      limit: 3,
    });
    expect(first.map(r => r.narrative)).toEqual(['Our Adv queue is Copper.']);

    // History / timeline queries return the full chronological chain (bounded by limit)
    const hist = search.searchObservations('Show the full history of our Adv queue', {
      project: 'ws-adv',
      orderBy: 'relevance',
      limit: 10,
    });
    expect(hist.map(r => r.narrative)).toEqual([
      'Our Adv queue is Copper.',
      'Our Adv queue is now Amber.',
      'Our Adv queue is now Slate.',
      'Our Adv queue is now Indigo.',
      'Our Adv queue is now Emerald.',
    ]);

    // Multi-word anchor matches "Postgres 15" rather than single-word "Postgres" on "Postgres 16"
    const multiWord = search.searchObservations('What was our Adv DB before switching to Postgres 15?', {
      project: 'ws-adv',
      orderBy: 'relevance',
      limit: 3,
    });
    expect(multiWord.map(r => r.narrative)).toEqual([
      'For Adv DB, we chose MySQL 8.',
      'For Adv DB, we switched to Postgres 15.',
    ]);

    // Subject word in non-value before-phrase does not hijack anchor matching
    const subjAnchor = search.searchObservations('What was our Adv queue before queue migration?', {
      project: 'ws-adv',
      orderBy: 'relevance',
      limit: 3,
    });
    expect(subjAnchor.map(r => r.narrative)).toEqual([
      'Our Adv queue is now Indigo.',
      'Our Adv queue is now Emerald.',
    ]);

    // Absent message-broker query must not falsely match an unrelated queue observation
    const broker = search.searchObservations('What is the Orion message broker?', {
      project: 'ws-adv',
      orderBy: 'relevance',
      limit: 3,
    });
    expect(broker).toEqual([]);
  });
});
