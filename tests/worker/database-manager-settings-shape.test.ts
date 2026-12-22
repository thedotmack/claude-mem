import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import * as workerThreads from 'node:worker_threads';
import * as vectorRuntime from '../../src/services/vector/runtime.js';
import { EmbeddingService } from '../../src/services/vector/EmbeddingService.js';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import { DB_PATH, USER_SETTINGS_PATH } from '../../src/shared/paths.js';
import { dirname, join } from 'path';

/**
 * A settings.json the old viewer saved: claude-mem's keys live in the `env`
 * block of a wrapped document, and the viewer also wrote copies at the ROOT,
 * secrets as `****` masks and the sync fields blank. When those copies were
 * read, sync looked unconfigured, and worker start purged the queued outbox
 * (tombstones, remaps) that nothing could ever upload again.
 */
function writeOldViewerSettings(): void {
  writeFileSync(USER_SETTINGS_PATH, JSON.stringify({
    theme: 'dark',
    CLAUDE_MEM_OPENROUTER_API_KEY: '****',
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: '',
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: '',
    CLAUDE_MEM_CLOUD_SYNC_HUB_URL: '',
    CLAUDE_MEM_SEARCH_BY_MEANING: 'false',
    env: {
      CLAUDE_MEM_OPENROUTER_API_KEY: 'sk-or-v1-real',
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'sync-token',
      CLAUDE_MEM_CLOUD_SYNC_USER_ID: 'user-1',
      CLAUDE_MEM_CLOUD_SYNC_HUB_URL: 'https://sync.example',
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: '00000000-0000-4000-8000-000000000001',
      CLAUDE_MEM_SEARCH_BY_MEANING: 'false',
    },
  }), 'utf-8');
}

function removeDatabaseFiles(): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${DB_PATH}${suffix}`, { force: true });
}

describe('DatabaseManager reads cloud sync from the settings claude-mem actually uses', () => {
  let savedSettings: string | null = null;
  let manager: DatabaseManager | null = null;

  beforeEach(() => {
    savedSettings = existsSync(USER_SETTINGS_PATH) ? readFileSync(USER_SETTINGS_PATH, 'utf-8') : null;
    removeDatabaseFiles();
  });

  afterEach(async () => {
    await manager?.close();
    manager = null;
    removeDatabaseFiles();
    if (savedSettings === null) rmSync(USER_SETTINGS_PATH, { force: true });
    else writeFileSync(USER_SETTINGS_PATH, savedSettings, 'utf-8');
  });

  async function restartWithSeed(settings: Record<string, unknown>, seed: (db: Database) => void): Promise<Database> {
    writeFileSync(USER_SETTINGS_PATH, JSON.stringify(settings), 'utf-8');
    manager = new DatabaseManager();
    await manager.initialize();
    await manager.close();
    const db = new Database(DB_PATH);
    try { seed(db); } finally { db.close(); }
    manager = new DatabaseManager();
    await manager.initialize();
    return new Database(DB_PATH, { readonly: true });
  }

  it('starts keyword-only without a runtime install or an embedding thread after migrating the old setting', async () => {
    const marker = join(dirname(USER_SETTINGS_PATH), '.settings.json.search-by-meaning-migrated-v1');
    const priorMarker = existsSync(marker) ? readFileSync(marker) : null;
    rmSync(marker, { force: true });
    const priorOverride = process.env.CLAUDE_MEM_SEARCH_BY_MEANING;
    delete process.env.CLAUDE_MEM_SEARCH_BY_MEANING;
    const install = spyOn(vectorRuntime, 'ensureVectorRuntime').mockResolvedValue({ ok: false, reason: 'test' });
    const thread = spyOn(workerThreads, 'Worker');
    try {
      writeFileSync(USER_SETTINGS_PATH, JSON.stringify({ CLAUDE_MEM_SEARCH_BY_MEANING: 'false' }));
      manager = new DatabaseManager();
      await manager.initialize();
      const meaningSearch = manager.getMeaningSearch();
      meaningSearch?.indexer.start();
      expect(JSON.parse(readFileSync(USER_SETTINGS_PATH, 'utf-8')).CLAUDE_MEM_SEARCH_BY_MEANING).toBe('false');
      expect(meaningSearch).toBeNull();
      expect(install).not.toHaveBeenCalled();
      expect(thread).not.toHaveBeenCalled();
    } finally {
      thread.mockRestore();
      install.mockRestore();
      if (priorMarker === null) rmSync(marker, { force: true });
      else writeFileSync(marker, priorMarker, { mode: 0o600 });
      if (priorOverride !== undefined) process.env.CLAUDE_MEM_SEARCH_BY_MEANING = priorOverride;
    }
  });

  it('indexes a saved observation through DatabaseManager when meaning search is enabled', async () => {
    const prior = process.env.CLAUDE_MEM_SEARCH_BY_MEANING;
    process.env.CLAUDE_MEM_SEARCH_BY_MEANING = 'true';
    const embed = spyOn(EmbeddingService.prototype, 'embedDocumentBatch')
      .mockImplementation(async texts => texts.map(() => ({ vectors: [Float32Array.of(1)] })));
    try {
      manager = new DatabaseManager();
      await manager.initialize();
      const index = manager.getMeaningSearch()!;
      index.indexer.start();
      const store = manager.getSessionStore();
      const session = store.createSDKSession('search-smoke', 'project', 'start');
      store.ensureMemorySessionIdRegistered(session, 'search-smoke');
      const { id } = store.storeObservation('search-smoke', 'project', {
        type: 'discovery', title: 'Meaning search smoke test', subtitle: null, narrative: null,
        facts: [], concepts: [], files_read: [], files_modified: [],
      }, 1);
      const query = store.db.query("SELECT doc_id FROM search_vectors WHERE doc_kind = 'observation' AND doc_id = ?");
      const deadline = performance.now() + 2000;
      while (!query.get(id) && performance.now() < deadline) await Bun.sleep(5);
      expect(query.get(id)).toEqual({ doc_id: id });
      await manager.stopMeaningSearch();
      expect(index.indexer.progress().running).toBe(false);
      expect(manager.getMeaningSearch()).toBeNull();
    } finally {
      await manager?.stopMeaningSearch();
      embed.mockRestore();
      if (prior === undefined) delete process.env.CLAUDE_MEM_SEARCH_BY_MEANING;
      else process.env.CLAUDE_MEM_SEARCH_BY_MEANING = prior;
    }
  });

  it('keeps sync on, and the queued outbox, when an old viewer left masked root copies', async () => {
    writeOldViewerSettings();
    manager = new DatabaseManager();
    await manager.initialize();
    await manager.close();

    // An op queued while sync ran, not yet acknowledged by the hub.
    const db = new Database(DB_PATH);
    db.prepare('INSERT INTO sync_outbox (op_uuid, body, created_at_epoch) VALUES (?, ?, ?)')
      .run('op-queued-while-syncing', JSON.stringify({ op: 'tombstone' }), Date.now());
    db.close();

    manager = new DatabaseManager();
    await manager.initialize();

    expect(manager.getCloudSync()).not.toBeNull();
    const reopened = new Database(DB_PATH, { readonly: true });
    const { n } = reopened.prepare('SELECT COUNT(*) AS n FROM sync_outbox').get() as { n: number };
    reopened.close();
    expect(n).toBe(1);
  });
  it('purges linked tool_uses past CLAUDE_MEM_TOOL_USES_RETENTION_DAYS at start, and keeps unlinked ones', async () => {
    const reopened = await restartWithSeed({ CLAUDE_MEM_TOOL_USES_RETENTION_DAYS: '30' }, db => {
      const dayMs = 24 * 60 * 60 * 1000;
      const insert = db.prepare(
        `INSERT INTO tool_uses (tool_use_id, content_session_id, project, tool_name, observation_id, created_at, created_at_epoch)
         VALUES (?, 'content-session-a', 'claude-mem', 'Read', ?, ?, ?)`
      );
      const old = Date.now() - 90 * dayMs;
      const recent = Date.now() - dayMs;
      const insertObservation = db.prepare(
        "INSERT INTO observations (id, memory_session_id, project, type, created_at, created_at_epoch) VALUES (?, 'm', 'p', 'discovery', ?, ?)"
      );
      insertObservation.run(7, new Date(old).toISOString(), old);
      insertObservation.run(8, new Date(recent).toISOString(), recent);
      insert.run('old-linked', 7, new Date(old).toISOString(), old);
      insert.run('old-unlinked', null, new Date(old).toISOString(), old);
      insert.run('recent-linked', 8, new Date(recent).toISOString(), recent);
    });

    const ids = (reopened.prepare('SELECT tool_use_id FROM tool_uses ORDER BY id').all() as Array<{ tool_use_id: string }>)
      .map(row => row.tool_use_id);
    reopened.close();
    expect(ids).toEqual(['old-unlinked', 'recent-linked']);
  });

  it('keeps every tool_uses row when the retention setting is left at its default', async () => {
    const reopened = await restartWithSeed({}, db => {
      const old = Date.now() - 400 * 24 * 60 * 60 * 1000;
      db.prepare(
        `INSERT INTO tool_uses (tool_use_id, content_session_id, project, tool_name, observation_id, created_at, created_at_epoch)
         VALUES ('old-linked', 'content-session-a', 'claude-mem', 'Read', 7, ?, ?)`
      ).run(new Date(old).toISOString(), old);
    });

    const { n } = reopened.prepare('SELECT COUNT(*) AS n FROM tool_uses').get() as { n: number };
    reopened.close();
    expect(n).toBe(1);
  });
  it('starts with an unquoted numeric CLAUDE_MEM_TOOL_USES_RETENTION_DAYS and applies it', async () => {
    const reopened = await restartWithSeed({ CLAUDE_MEM_TOOL_USES_RETENTION_DAYS: 30 }, db => {
      const old = Date.now() - 90 * 24 * 60 * 60 * 1000;
      db.prepare("INSERT INTO observations (id, memory_session_id, project, type, created_at, created_at_epoch) VALUES (7, 'm', 'p', 'discovery', ?, ?)")
        .run(new Date(old).toISOString(), old);
      db.prepare(
        `INSERT INTO tool_uses (tool_use_id, content_session_id, project, tool_name, observation_id, created_at, created_at_epoch)
         VALUES ('old-linked', 'content-session-a', 'claude-mem', 'Read', 7, ?, ?)`
      ).run(new Date(old).toISOString(), old);
    });

    const { n } = reopened.prepare('SELECT COUNT(*) AS n FROM tool_uses').get() as { n: number };
    reopened.close();
    expect(n).toBe(0);
  });
});
