import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { configureToolUseIndex, configureToolUseIndexAsync, searchToolUses, toolUseIndexStatus } from '../../src/services/sqlite/tool-use-search.js';
import { MAX_TOOL_PAYLOAD_BYTES, purgeLinkedToolUses } from '../../src/services/sqlite/tool-uses.js';
import { removeTempDir } from '../helpers/temp-dir.js';

const stores: SessionStore[] = [];
const directories: string[] = [];
afterEach(async () => {
  stores.splice(0).forEach(s => s.close());
  for (const directory of directories.splice(0)) await removeTempDir(directory);
});
function fixture(file = ':memory:') {
  const store = new SessionStore(file); stores.push(store);
  const write = (id: string, response: string | null = 'DB_CONN_1042 pool size 30', extra: Record<string, unknown> = {}) => store.upsertToolUse({
    toolUseId: id, contentSessionId: 'session', toolName: 'Bash', project: 'shop-api',
    toolInput: 'npm run diagnose-db', toolResponse: response, createdAtEpoch: 1_700_000_000_000, ...extra,
  });
  return { store, db: store.db, write, enable: () => configureToolUseIndex(store.db, true),
    find: (q = 'DB_CONN_1042', options = {}) => searchToolUses(store.db, q, options) };
}

describe('optional raw-tool content index (#4060)', () => {
  it('does not silently truncate large term lists and finds supplementary Han characters', () => {
    const h = fixture(); h.write('han', 'before𠀀𠀁after'); h.enable();
    expect(h.find('𠀀').toolUses).toHaveLength(1);
    const tooMany = '中 ' + Array.from({ length: 500 }, (_, i) => `x${i}`).join(' ');
    expect(h.find(tooMany).deep).toEqual({ status: 'invalid_query', complete: false, count: null, hasMore: null });
    expect(h.find('a'.repeat(4097)).deep.status).toBe('invalid_query');
    expect(h.find('中 '.repeat(501)).deep.status).toBe('ok'); // repeated terms are deduplicated
  });
  it('is absent by default and backfills historical bodies only on explicit initialization', () => {
    const h = fixture(); const id = h.write('old');
    new SessionSearch(h.db);
    expect(h.find().deep.status).toBe('disabled');
    new SessionSearch(h.db, { toolUseIndexEnabled: true });
    expect(h.find().toolUses.map(r => r.id)).toEqual([id!]);
    expect(h.find().toolUses[0]).not.toHaveProperty('tool_response');
    expect(h.find().toolUses[0].snippet).toContain('DB_CONN_1042');
  });

  it('indexes inserts and replayed responses but does not rewrite identical bodies or metadata', () => {
    const h = fixture(); h.enable(); const id = h.write('replayed', null);
    expect(h.find().toolUses).toEqual([]);
    h.write('replayed');
    expect(h.find().toolUses.map(r => r.id)).toEqual([id!]);
    const changes = () => (h.db.query('SELECT total_changes() AS n').get() as {n: number}).n;
    const before = changes(); h.write('replayed');
    expect(changes() - before).toBe(1); // only the base row, no shadow-table writes
    const metadata = changes(); h.db.run('UPDATE tool_uses SET observation_id = 999, project = ? WHERE id = ?', ['renamed', id!]);
    expect(changes() - metadata).toBe(1);
    expect(h.find('DB_CONN_1042', { project: 'shop-api' }).toolUses).toEqual([]);
    expect(h.find('DB_CONN_1042', { project: 'renamed' }).toolUses).toHaveLength(1);
    h.write('replayed', 'DB_CONN_2000 corrected');
    expect(h.find().toolUses).toEqual([]);
    expect(h.find('DB_CONN_2000').toolUses).toHaveLength(1);
    h.db.run('DELETE FROM tool_uses WHERE id = ?', [id!]);
    expect(h.find('DB_CONN_2000').toolUses).toEqual([]);
  });

  it('repairs missing triggers before serving subsequent updates/deletes', () => {
    const h = fixture(); h.enable(); h.write('old');
    h.db.run('DROP TRIGGER tool_uses_fts_ai'); h.write('missed');
    expect(toolUseIndexStatus(h.db)).toBe('not_ready');
    h.enable(); h.write('missed', 'replacement');
    h.db.run("DELETE FROM tool_uses WHERE tool_use_id = 'old'");
    expect(h.find().toolUses).toEqual([]);
    expect(h.find('replacement').toolUses).toHaveLength(1);
    h.db.run("INSERT INTO tool_uses_fts(tool_uses_fts, rank) VALUES('integrity-check', 1)");
  });

  it('resumes a committed cursor while inserts, updates and deletes interleave with building', async () => {
    const h = fixture();
    for (let i = 0; i < 150; i++) h.write('row-' + i);
    const abort = new AbortController();
    const build = configureToolUseIndexAsync(h.db, true, abort.signal);
    expect(toolUseIndexStatus(h.db)).toBe('building');
    expect(h.find().deep.status).toBe('building');
    // Both sides of the committed 64-row cursor, plus a newly ingested row.
    h.write('row-1', 'changed_before_cursor'); h.write('row-140', 'changed_after_cursor');
    h.db.run("DELETE FROM tool_uses WHERE tool_use_id IN ('row-2', 'row-141')");
    h.write('new', 'new_during_build');
    abort.abort(); await build;
    expect(toolUseIndexStatus(h.db)).toBe('building');
    await configureToolUseIndexAsync(h.db, true);
    expect(h.find('changed_before_cursor').toolUses).toHaveLength(1);
    expect(h.find('changed_after_cursor').toolUses).toHaveLength(1);
    expect(h.find('new_during_build').toolUses).toHaveLength(1);
    h.db.run("INSERT INTO tool_uses_fts(tool_uses_fts, rank) VALUES('integrity-check', 1)");
  });

  it('refuses to overwrite a newer derived index version', () => {
    const h = fixture(); h.enable();
    h.db.run('UPDATE tool_uses_search_schema SET version = 99');
    expect(() => h.enable()).toThrow('newer version');
    expect(() => configureToolUseIndex(h.db, false)).toThrow('newer version');
    expect(h.db.query('SELECT version FROM tool_uses_search_schema').get()).toEqual({ version: 99 });
  });

  it('is idempotent and disabling removes only the derived index', () => {
    const h = fixture(); const id = h.write('one'); h.enable();
    const before = h.db.query('SELECT total_changes() n').get(); h.enable();
    expect(h.db.query('SELECT total_changes() n').get()).toEqual(before);
    configureToolUseIndex(h.db, false);
    expect(h.find().deep.status).toBe('disabled');
    expect(h.store.getToolUsesByIds([id!])).toHaveLength(1);
    h.write('two'); h.enable(); expect(h.find().toolUses).toHaveLength(2);
  });

  it('rolls back an incomplete setup rather than leaving a partial ready index', () => {
    const h = fixture(); h.write('old');
    h.db.run('CREATE TABLE tool_uses_search_schema(wrong_shape TEXT)');
    expect(() => h.enable()).toThrow();
    expect(h.db.query("SELECT 1 FROM sqlite_master WHERE name='tool_uses_fts'").get()).toBeNull();
    h.db.run('DROP TABLE tool_uses_search_schema'); h.enable();
    expect(h.find().toolUses).toHaveLength(1);
  });

  it('surfaces index failures: a failed trigger does not falsely persist raw data', () => {
    const h = fixture(); h.enable();
    h.db.run('DROP TABLE tool_uses_fts');
    expect(() => h.write('failed')).toThrow();
    expect(h.db.query("SELECT id FROM tool_uses WHERE tool_use_id='failed'").get()).toBeNull();
  });

  it('keeps all project, platform and date filters inside the SQL limit', () => {
    const h = fixture(); h.enable();
    for (let i = 0; i < 12; i++) h.write('other-' + i, undefined, { project: 'other', platformSource: 'codex', createdAtEpoch: 1_700_000_000_001 + i });
    const id = h.write('mine', undefined, { platformSource: 'codex' });
    h.write('wrong-platform');
    const options = { projects: ['SHOP-API'], platformSource: 'codex', limit: 1, dateRange: { end: 1_700_000_000_000 } };
    expect(h.find('DB_CONN_1042', options).toolUses.map(r => r.id)).toEqual([id!]);
    expect(h.find('DB_CONN_1042', options).deep.hasMore).toBe(false);
    expect(h.find().deep.hasMore).toBe(true);
  });

  it('ignores empty and null date bounds while retaining the opposite bound and epoch zero', () => {
    const h = fixture(); h.enable();
    const before = h.write('before', 'needle 连接池', { createdAtEpoch: -1 });
    const at = h.write('at', 'needle 连接池', { createdAtEpoch: 0 });
    const after = h.write('after', 'needle 连接池', { createdAtEpoch: 1 });
    for (const query of ['needle', '连接池']) {
      for (const absent of ['', null, undefined]) {
        const ids = (dateRange: object) => h.find(query, { dateRange }).toolUses.map(r => r.id).sort((a, b) => a - b);
        expect(ids({ start: 0, end: absent })).toEqual([at!, after!]);
        expect(ids({ start: absent, end: 0 })).toEqual([before!, at!]);
        expect(ids({ start: absent, end: absent })).toEqual([before!, at!, after!]);
      }
    }
  });

  it('filters and orders mixed legacy-seconds and millisecond rows by instant across FTS and literal queries', () => {
    const h = fixture(); h.enable();
    const oldest = Date.UTC(2024, 0, 10, 9, 0);
    const middle = Date.UTC(2025, 0, 1, 12, 0);
    const newest = Date.UTC(2025, 5, 15, 14, 30);

    h.write('ms-oldest', 'DB_CONN_1042 连接池', { createdAtEpoch: oldest });
    h.write('ms-middle', 'DB_CONN_1042 连接池', { createdAtEpoch: middle });
    const newestId = h.write('legacy-newest', 'DB_CONN_1042 连接池', { createdAtEpoch: newest })!;
    h.db.run('UPDATE tool_uses SET created_at_epoch = ? WHERE id = ?', [Math.floor(newest / 1000), newestId]);

    const ids = (query: string, options = {}) => h.find(query, options).toolUses.map(r => r.tool_use_id);

    // Date bounds apply to the instant a legacy-seconds row represents (start, end, and both).
    for (const query of ['DB_CONN_1042', '连接池']) {
      expect(ids(query, { dateRange: { start: Date.UTC(2025, 4, 1) } })).toEqual(['legacy-newest']);
      expect(ids(query, { dateRange: { end: Date.UTC(2025, 2, 1) }, orderBy: 'date_desc' }))
        .toEqual(['ms-middle', 'ms-oldest']);
      expect(ids(query, { dateRange: { start: Date.UTC(2025, 4, 1), end: Date.UTC(2025, 6, 1) } }))
        .toEqual(['legacy-newest']);
      expect(ids(query, { dateRange: { start: Date.UTC(2024, 6, 1), end: Date.UTC(2025, 2, 1) } }))
        .toEqual(['ms-middle']);
    }

    // Explicit date ordering and limit=1 rank newer legacy-seconds row above older millisecond rows.
    expect(ids('DB_CONN_1042', { orderBy: 'date_desc' })).toEqual(['legacy-newest', 'ms-middle', 'ms-oldest']);
    expect(ids('DB_CONN_1042', { orderBy: 'date_desc', limit: 1 })).toEqual(['legacy-newest']);
    expect(ids('DB_CONN_1042', { orderBy: 'date_asc' })).toEqual(['ms-oldest', 'ms-middle', 'legacy-newest']);
    expect(ids('DB_CONN_1042', { orderBy: 'date_asc', limit: 1 })).toEqual(['ms-oldest']);

    // Default FTS relevance tie-breaker also orders by instant when bodies/ranks tie.
    expect(ids('DB_CONN_1042')).toEqual(['legacy-newest', 'ms-middle', 'ms-oldest']);

    // Literal CJK query defaults to newest-first and respects explicit date_asc/limit.
    expect(ids('连接池')).toEqual(['legacy-newest', 'ms-middle', 'ms-oldest']);
    expect(ids('连接池', { limit: 1 })).toEqual(['legacy-newest']);
    expect(ids('连接池', { orderBy: 'date_asc', limit: 1 })).toEqual(['ms-oldest']);

    // Sub-second millisecond boundaries and date-only strings match asMs() semantics identically.
    for (const query of ['DB_CONN_1042', '连接池']) {
      expect(ids(query, { dateRange: { start: newest } })).toEqual(['legacy-newest']);
      expect(ids(query, { dateRange: { start: newest + 1 } })).toEqual([]);
      expect(ids(query, { dateRange: { end: newest } })).toEqual(['legacy-newest', 'ms-middle', 'ms-oldest']);
      expect(ids(query, { dateRange: { end: newest - 1 } })).toEqual(['ms-middle', 'ms-oldest']);
      expect(ids(query, { dateRange: { start: '2025-06-15', end: '2025-06-15' } })).toEqual(['legacy-newest']);
    }

    // hasMore across mixed unit boundaries: 2 ms + 1 legacy with limit=2 -> true; 1 ms + 1 legacy with limit=2 -> false.
    for (const query of ['DB_CONN_1042', '连接池']) {
      const more = h.find(query, { limit: 2, orderBy: 'date_desc' });
      expect(more.toolUses.map(r => r.tool_use_id)).toEqual(['legacy-newest', 'ms-middle']);
      expect(more.deep.hasMore).toBe(true);

      const exact = h.find(query, { limit: 2, orderBy: 'date_desc', dateRange: { start: middle } });
      expect(exact.toolUses.map(r => r.tool_use_id)).toEqual(['legacy-newest', 'ms-middle']);
      expect(exact.deep.hasMore).toBe(false);
    }
  });

  it('breaks same-instant mixed-unit ties by id across FTS and literal queries', () => {
    const h = fixture(); h.enable();
    const instant = Date.UTC(2025, 5, 15, 14, 30, 0);
    const legacyId = h.write('legacy-first', 'DB_CONN_1042 连接池', { createdAtEpoch: instant })!;
    h.db.run('UPDATE tool_uses SET created_at_epoch = ? WHERE id = ?', [Math.floor(instant / 1000), legacyId]);
    h.write('ms-second', 'DB_CONN_1042 连接池', { createdAtEpoch: instant });

    for (const query of ['DB_CONN_1042', '连接池']) {
      expect(h.find(query, { orderBy: 'date_desc' }).toolUses.map(r => r.tool_use_id))
        .toEqual(['ms-second', 'legacy-first']);
      expect(h.find(query, { orderBy: 'date_asc' }).toolUses.map(r => r.tool_use_id))
        .toEqual(['legacy-first', 'ms-second']);
    }
    expect(h.find('连接池').toolUses.map(r => r.tool_use_id)).toEqual(['ms-second', 'legacy-first']);
    expect(h.find('DB_CONN_1042').toolUses.map(r => r.tool_use_id)).toEqual(['ms-second', 'legacy-first']);
  });

  it('keeps literal queries index-ordered without temp B-tree sorts or bare table scans', () => {
    const h = fixture(); h.enable();
    h.write('row-1', '连接池', { createdAtEpoch: Date.UTC(2025, 0, 1) });
    const legacyId = h.write('row-2', '连接池', { createdAtEpoch: Date.UTC(2025, 5, 1) })!;
    h.db.run('UPDATE tool_uses SET created_at_epoch = ? WHERE id = ?', [Math.floor(Date.UTC(2025, 5, 1) / 1000), legacyId]);

    const cases: Array<{ label: string; options: Record<string, unknown>; expectedIndex: string }> = [
      { label: 'all-projects desc', options: {}, expectedIndex: 'idx_tool_uses_created_at_epoch' },
      { label: 'all-projects asc', options: { orderBy: 'date_asc' }, expectedIndex: 'idx_tool_uses_created_at_epoch' },
      { label: 'date-bounded', options: { dateRange: { start: Date.UTC(2024, 0, 1), end: Date.UTC(2026, 0, 1) } }, expectedIndex: 'idx_tool_uses_created_at_epoch' },
      { label: 'single-project desc', options: { project: 'shop-api' }, expectedIndex: 'idx_tool_uses_project_nocase_created' },
      { label: 'single-project asc', options: { project: 'shop-api', orderBy: 'date_asc' }, expectedIndex: 'idx_tool_uses_project_nocase_created' },
      { label: 'single-project date-bounded', options: { project: 'shop-api', dateRange: { start: Date.UTC(2024, 0, 1), end: Date.UTC(2026, 0, 1) } }, expectedIndex: 'idx_tool_uses_project_nocase_created' },
    ];

    for (const { label, options, expectedIndex } of cases) {
      const captured: string[] = [];
      const originalQuery = h.db.query.bind(h.db);
      const querySpy = spyOn(h.db, 'query').mockImplementation(((sql: string) => {
        if (sql.includes('FROM tool_uses t')) captured.push(sql);
        return originalQuery(sql);
      }) as typeof h.db.query);
      try {
        h.find('连接池', options);
      } finally {
        querySpy.mockRestore();
      }
      expect(captured.length, label).toBeGreaterThan(0);
      for (const sql of captured) {
        const plan = (h.db.query(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>)
          .map(row => row.detail)
          .join('\n');
        expect(plan, `${label}: ${plan}`).toContain(expectedIndex);
        expect(plan, `${label}: ${plan}`).not.toContain('USE TEMP B-TREE FOR ORDER BY');
        expect(plan, `${label}: ${plan}`).not.toMatch(/\bSCAN t\b(?! USING)/);
      }
    }
  });

  it('requires every FTS term and treats operators and punctuation as literal input', () => {
    const h = fixture(); h.enable(); h.write('one');
    expect(h.find('DB_CONN_1042 30').toolUses).toHaveLength(1);
    expect(h.find('DB_CONN_1042 missing 30').toolUses).toEqual([]);
    expect(h.find('DB_CONN_104').toolUses).toEqual([]);
    expect(h.find('DB_CONN_1042 OR nonexistent').toolUses).toEqual([]);
    expect(h.find('"DB_CONN_1042"').toolUses).toHaveLength(1);
    expect(h.find('src/missing.ts').toolUses).toEqual([]);
  });

  it('finds punctuation-only queries literally instead of matching an empty FTS phrase', () => {
    const h = fixture(); h.enable();
    const id = h.write('arrows', 'retry path: a -> b && c => d, pool drained');
    h.write('plain', 'nothing to see here');
    for (const query of ['->', '&&', '=>']) {
      const hit = h.find(query);
      expect(hit.deep.status).toBe('ok');
      expect(hit.toolUses.map(r => r.id)).toEqual([id!]);
      expect(hit.toolUses[0].snippet).toContain(query);
    }
    expect(h.find('-> missing').toolUses).toEqual([]);
    expect(h.find('retry').toolUses.map(r => r.id)).toEqual([id!]);
  });

  it('shares CJK and mixed-script AND matching, including escaped LIKE wildcards', () => {
    const h = fixture(); h.enable(); h.write('cjk', '数据库连接池 worker 配置已修复');
    expect(h.find('数据').toolUses).toHaveLength(1);
    expect(h.find('worker 连接池').toolUses).toHaveLength(1);
    expect(h.find('missing 连接池').toolUses).toEqual([]);
    expect(h.find('数据%池').toolUses).toEqual([]);
    expect(h.find('数据_池').toolUses).toEqual([]);
    expect(h.find('连接池', { project: 'other' }).toolUses).toEqual([]);
  });

  it('indexes only stored bytes and bounds snippets even for a single enormous token', () => {
    const h = fixture(); h.enable();
    h.write('large', 'x'.repeat(MAX_TOOL_PAYLOAD_BYTES) + ' lost_after_storage_cap');
    expect(h.find('lost_after_storage_cap').toolUses).toEqual([]);
    expect(h.find('x'.repeat(4097)).deep.status).toBe('invalid_query');
    h.write('long', 'longword'.repeat(400) + ' needle');
    expect(h.find('needle').toolUses[0].snippet.length).toBeLessThanOrEqual(480);
    expect(h.find('needle').toolUses[0].snippet).toContain('needle');
  });

  it('keeps FTS matches from both columns, including tokenizer-normalized words', () => {
    const h = fixture(); h.enable();
    h.write('accent', 'longword'.repeat(400) + ' Café needle', {toolInput: 'WORKER'});
    const hit = h.find('worker cafe needle').toolUses[0];
    expect(hit.snippet).toContain('WORKER');
    expect(hit.snippet).toContain('Café');
    expect(hit.snippet).toContain('needle');
    expect(Array.from(hit.snippet).length).toBeLessThanOrEqual(480);
    expect(hit).not.toHaveProperty('tool_input');
    expect(hit).not.toHaveProperty('tool_response');
  });

  it('centers mixed-script excerpts on the terms present in each body', () => {
    const h = fixture(); h.enable();
    for (const reversed of [false, true]) {
      const bodies = ['prefix '.repeat(100) + 'worker', '🧪'.repeat(700) + '数据库连接池已恢复'];
      if (reversed) bodies.reverse();
      h.write('mixed-' + reversed, bodies[1], {toolInput: bodies[0]});
    }
    h.write('same-column', 'worker ' + '🧪'.repeat(700) + '数据库连接池已恢复', {toolInput:null});
    const hits = h.find('worker 连接池').toolUses;
    expect(hits).toHaveLength(3);
    for (const hit of hits) {
      expect(hit.snippet).toContain('worker');
      expect(hit.snippet).toContain('连接池');
      expect(Array.from(hit.snippet).length).toBeLessThanOrEqual(480);
      expect(hit.snippet.isWellFormed()).toBe(true);
    }
  });

  it('preserves complete Unicode context beside matches in near-limit raw payloads', () => {
    const h = fixture(); h.enable();
    const before = '🧪'.repeat(60), after = '🚀'.repeat(60);
    h.write('large-unicode', 'x'.repeat(30_000) + before + '连接池' + after + 'y'.repeat(30_000));
    const hit = h.find('连接池').toolUses[0];
    expect(hit.snippet).toBe(before + '连接池' + after);
    expect(hit.snippet.isWellFormed()).toBe(true);
    h.write('mixed-boundary', 'x'.repeat(1000) + '🧪'.repeat(60) + 'a连接池b' + '🚀'.repeat(60) + 'y'.repeat(1000));
    const mixed = h.find('连接池').toolUses.find(row => row.tool_use_id === 'mixed-boundary')!;
    expect(mixed.snippet).toBe('🧪'.repeat(59) + 'a连接池b' + '🚀'.repeat(59));
    expect(mixed.snippet.isWellFormed()).toBe(true);
  });

  it('does not expand more code points when irrelevant raw context grows', () => {
    const h = fixture(); h.enable();
    const originalFrom = Array.from;
    const measure = (padding: number) => {
      const project = `payload-${padding}`;
      h.write(project, 'x'.repeat(padding) + '连接池' + 'y'.repeat(padding), { project });
      let expandedCodeUnits = 0;
      const fromSpy = spyOn(Array, 'from').mockImplementation(((input: unknown, ...args: unknown[]) => {
        if (typeof input === 'string') expandedCodeUnits += input.length;
        return Reflect.apply(originalFrom, Array, [input, ...args]);
      }) as typeof Array.from);
      try {
        const hit = h.find('连接池', { project }).toolUses[0];
        return { snippet: hit.snippet, expandedCodeUnits };
      } finally {
        fromSpy.mockRestore();
      }
    };
    const small = measure(1000);
    const large = measure(30_000);
    expect(small.snippet).toBe('x'.repeat(60) + '连接池' + 'y'.repeat(60));
    expect(large.snippet).toBe(small.snippet);
    expect(large.expandedCodeUnits).toBe(small.expandedCodeUnits);
  });

  it('keeps orphan evidence indexed while retention removes only live-linked old rows', () => {
    const h = fixture(); h.enable();
    const session = h.store.createSDKSession('session', 'shop-api', 'prompt');
    h.store.ensureMemorySessionIdRegistered(session, 'memory');
    let observationIndex = 0;
    const observation = () => h.store.storeObservation('memory', 'shop-api', {
      type: 'discovery', title: 'summary-' + observationIndex++, subtitle: null, narrative: '',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1).id;
    const linked = h.write('linked')!, orphan = h.write('orphan')!, unlinked = h.write('unlinked')!;
    const live = observation(), deleted = observation();
    h.db.run('UPDATE tool_uses SET observation_id = ? WHERE id = ?', [live, linked]);
    h.db.run('UPDATE tool_uses SET observation_id = ? WHERE id = ?', [deleted, orphan]);
    h.db.run('DELETE FROM observations WHERE id = ?', [deleted]);
    expect(purgeLinkedToolUses(h.db, 30, 1_800_000_000_000)).toBe(1);
    expect(h.find().toolUses.map(r => r.id).sort()).toEqual([orphan, unlinked].sort());
    h.db.run("INSERT INTO tool_uses_fts(tool_uses_fts, rank) VALUES('merge', -16)");
    h.db.run("INSERT INTO tool_uses_fts(tool_uses_fts, rank) VALUES('integrity-check', 1)");
    h.db.run('UPDATE tool_uses SET observation_id = ? WHERE id = ?', [live, unlinked]);
    h.db.run('DROP TABLE tool_uses_fts');
    expect(purgeLinkedToolUses(h.db, 30, 1_800_000_000_000)).toBe(0);
    expect(h.store.getToolUsesByIds([unlinked])).toHaveLength(1); // failed delete rolls back
  });

  it.skipIf(process.platform === 'win32')('resumes after process death and rolls back an interrupted indexed mutation', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'raw-search-crash-')); directories.push(dir);
    const file = path.join(dir, 'source.db');
    const h = fixture(file);
    for (let i = 0; i < 150; i++) h.write('row-' + i);
    const child = Bun.spawnSync([process.execPath, '-e', `
      import { Database } from 'bun:sqlite';
      import { configureToolUseIndexAsync } from './src/services/sqlite/tool-use-search.ts';
      const db = new Database(${JSON.stringify(file)});
      void configureToolUseIndexAsync(db, true); // commits first batch before yielding
      db.transaction(() => {
        db.run("UPDATE tool_uses SET tool_response = 'uncommitted mutation' WHERE id = 1");
        process.kill(process.pid, 'SIGKILL');
      })();
    `], { cwd: path.join(import.meta.dir, '../..'), stdout: 'pipe', stderr: 'pipe' });
    expect(child.signalCode).toBe('SIGKILL');
    expect(h.db.query('SELECT state, cursor FROM tool_uses_search_schema').get()).toEqual({state:'building',cursor:64});
    expect(h.find().deep.status).toBe('building');
    h.enable();
    expect(h.find('uncommitted').toolUses).toEqual([]);
    expect(h.find().deep.hasMore).toBe(true);
    h.db.run("INSERT INTO tool_uses_fts(tool_uses_fts, rank) VALUES('integrity-check', 1)");
  });

  it('opens an old backup read-only without creating an index, then builds on a writer open', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'raw-search-old-backup-')); directories.push(dir);
    const h = fixture(path.join(dir, 'source.db')); h.write('old');
    const backup = path.join(dir, 'backup.db'); h.db.run('VACUUM INTO ?', [backup]);
    const read = new Database(backup, { readonly: true });
    try {
      const bytes = readFileSync(backup);
      expect(new SessionSearch(read, { readOnly: true, toolUseIndexEnabled: true }).getToolUseIndexStatus()).toBe('disabled');
      expect(readFileSync(backup)).toEqual(bytes);
    } finally { read.close(); }
    const restored = fixture(backup); restored.enable();
    expect(restored.find().toolUses).toHaveLength(1);
  });

  it('uses a restored index read-only without repair or rebuilding at each open', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'raw-search-')); directories.push(dir);
    const h = fixture(path.join(dir, 'source.db')); h.write('old'); h.enable();
    const backup = path.join(dir, 'backup.db'); h.db.run('VACUUM INTO ?', [backup]);
    const read = new Database(backup, { readonly: true });
    try {
      const before = read.query('PRAGMA schema_version').get();
      const bytes = readFileSync(backup);
      const search = new SessionSearch(read, { readOnly: true, toolUseIndexEnabled: false });
      expect(search.searchToolUses('DB_CONN_1042').toolUses).toHaveLength(1);
      expect(read.query('PRAGMA schema_version').get()).toEqual(before);
      expect(readFileSync(backup)).toEqual(bytes); // temp FTS probes may write; main stays byte-identical
    } finally { read.close(); }
  });
});
