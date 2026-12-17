import { describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  AgentEventsRepository,
  AuthRepository,
  MemoryItemsRepository,
  ProjectsRepository,
  SERVER_OWNED_TABLES,
  ServerSessionsRepository,
  ensureServerStorageSchema
} from '../../../src/storage/sqlite/index.js';
import { parseJsonArray, parseJsonObject } from '../../../src/storage/sqlite/serde.js';
import { parseJsonArray as parseSharedJsonArray } from '../../../src/shared/timeline-formatting.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { _resetRedactionConfigCache } from '../../../src/utils/redaction.js';
import { logger } from '../../../src/utils/logger.js';
import { removeTempDir } from '../../helpers/temp-dir.js';

interface TableNameRow {
  name: string;
}

function withDb(fn: (db: Database) => void): void {
  const db = new Database(':memory:');
  db.run('PRAGMA foreign_keys = ON');
  try {
    fn(db);
  } finally {
    db.close();
  }
}

describe('server-owned sqlite storage boundary', () => {
  it('creates every server-owned table idempotently', () => {
    withDb(db => {
      ensureServerStorageSchema(db);
      ensureServerStorageSchema(db);

      const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as TableNameRow[];
      const tables = rows.map(row => row.name);

      for (const table of SERVER_OWNED_TABLES) {
        expect(tables).toContain(table);
      }
    });
  });

  it('redacts secrets in an event payload before storing it while redaction is on (#2616)', () => {
    const openAiKey = 'sk-ABCDEFGHIJ1234567890abcdef';
    const loadSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
      CLAUDE_MEM_REDACT_ENABLED: 'true',
    }));
    _resetRedactionConfigCache();
    try {
      withDb(db => {
        const project = new ProjectsRepository(db).create({ name: 'Redacted', rootPath: '/tmp/redacted' });
        const event = new AgentEventsRepository(db).create({
          projectId: project.id,
          sourceType: 'hook',
          eventType: 'tool_use',
          payload: { tool_input: { command: `curl -H "Authorization: Bearer ${openAiKey}"` } },
          occurredAtEpoch: Date.now()
        });
        const stored = db.prepare('SELECT payload FROM agent_events WHERE id = ?').get(event.id) as { payload: string };
        expect(stored.payload).not.toContain(openAiKey);
        expect(JSON.parse(stored.payload).tool_input.command).toBe(`curl -H "Authorization: Bearer <redacted type='openai_key'/>"`);
      });
    } finally {
      loadSpy.mockRestore();
      _resetRedactionConfigCache();
    }
  });

  it('stores no <private> sections from a raw event payload or session metadata', () => {
    withDb(db => {
      const project = new ProjectsRepository(db).create({ name: 'Private', rootPath: '/tmp/private' });
      const session = new ServerSessionsRepository(db).create({
        projectId: project.id,
        metadata: { prompt: 'hello <private>session-secret</private>' },
      });
      const event = new AgentEventsRepository(db).create({
        projectId: project.id,
        sourceType: 'hook',
        eventType: 'tool_use',
        payload: { tool_input: { edits: [{ newText: 'x <private>confidential text</private>' }] } },
        occurredAtEpoch: Date.now(),
      });
      const storedEvent = db.prepare('SELECT payload FROM agent_events WHERE id = ?').get(event.id) as { payload: string };
      expect(storedEvent.payload).not.toContain('confidential text');
      expect(JSON.parse(storedEvent.payload).tool_input.edits[0].newText).toBe('x');
      const storedSession = db.prepare('SELECT metadata FROM server_sessions WHERE id = ?').get(session.id) as { metadata: string };
      expect(storedSession.metadata).not.toContain('session-secret');
    });
  });

  it('round-trips repository records using JSON-as-TEXT fields', () => {
    withDb(db => {
      const projects = new ProjectsRepository(db);
      const sessions = new ServerSessionsRepository(db);
      const events = new AgentEventsRepository(db);
      const memories = new MemoryItemsRepository(db);
      const auth = new AuthRepository(db);

      const project = projects.create({
        name: 'Claude Mem',
        rootPath: '/tmp/claude-mem',
        metadata: { source: 'test' }
      });
      const session = sessions.create({
        projectId: project.id,
        memorySessionId: 'memory-1'
      });
      const event = events.create({
        projectId: project.id,
        serverSessionId: session.id,
        sourceType: 'hook',
        eventType: 'observation.created',
        payload: { type: 'learned' },
        occurredAtEpoch: Date.now()
      });
      const memory = memories.create({
        projectId: project.id,
        serverSessionId: session.id,
        legacyObservationId: 42,
        kind: 'observation',
        type: 'learned',
        title: 'Storage boundary',
        facts: ['JSON text is decoded'],
        metadata: { legacyTable: 'observations' }
      });
      const source = memories.addSource({
        memoryItemId: memory.id,
        sourceType: 'observation',
        legacyTable: 'observations',
        legacyId: 42
      });
      const teamId = 'team-core';
      db.prepare("INSERT INTO teams (id, name, created_at_epoch, updated_at_epoch) VALUES (?, 'Core', 0, 0)").run(teamId);
      const key = auth.createApiKey({
        teamId,
        projectId: project.id,
        name: 'placeholder',
        keyHash: 'hash-1',
        scopes: ['memory:read']
      });
      const audit = auth.createAuditLog({
        teamId,
        projectId: project.id,
        actorType: 'api_key',
        actorId: key.id,
        action: 'memory.read'
      });

      expect(project.metadata.source).toBe('test');
      expect(session.memorySessionId).toBe('memory-1');
      expect(event.payload).toEqual({ type: 'learned' });
      expect(memory.facts).toEqual(['JSON text is decoded']);
      expect(source.legacyTable).toBe('observations');
      expect(key.scopes).toEqual(['memory:read']);
      expect(audit.action).toBe('memory.read');
    });
  });

  it('bounds the active API-key prefix lookup like the Postgres one', () => {
    withDb(db => {
      const projects = new ProjectsRepository(db);
      const auth = new AuthRepository(db);
      const project = projects.create({ name: 'Prefix bound' });
      const teamId = 'team-prefix';
      db.prepare("INSERT INTO teams (id, name, created_at_epoch, updated_at_epoch) VALUES (?, 'Prefix', 0, 0)").run(teamId);

      for (let i = 0; i < 10; i++) {
        auth.createApiKey({
          teamId,
          projectId: project.id,
          name: `key-${i}`,
          keyHash: `hash-${i}`,
          prefix: 'sk-shared',
          scopes: ['memory:read']
        });
      }

      expect(auth.listActiveApiKeysByPrefix('sk-shared')).toHaveLength(8);
    });
  });

  it('does not require legacy worker tables to use server-owned repositories', () => {
    withDb(db => {
      const projects = new ProjectsRepository(db);
      const project = projects.create({ name: 'Server only' });

      expect(project.name).toBe('Server only');
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='observations'").get()).toBeNull();
    });
  });

  it('prevents duplicate legacy observation backfill rows', () => {
    withDb(db => {
      const projects = new ProjectsRepository(db);
      const memories = new MemoryItemsRepository(db);
      const project = projects.create({ name: 'Legacy Backfill' });

      const first = memories.create({
        projectId: project.id,
        legacyObservationId: 42,
        kind: 'observation',
        type: 'learned',
      });

      expect(first.legacyObservationId).toBe(42);
      expect(() => memories.create({
        projectId: project.id,
        legacyObservationId: 42,
        kind: 'observation',
        type: 'learned',
      })).toThrow();

      memories.addSource({
        memoryItemId: first.id,
        sourceType: 'observation',
        legacyTable: 'observations',
        legacyId: 42,
      });

      expect(() => memories.addSource({
        memoryItemId: first.id,
        sourceType: 'observation',
        legacyTable: 'observations',
        legacyId: 42,
      })).toThrow();
    });
  });

  it('rejects server-session links across project boundaries', () => {
    withDb(db => {
      const projects = new ProjectsRepository(db);
      const sessions = new ServerSessionsRepository(db);
      const events = new AgentEventsRepository(db);
      const memories = new MemoryItemsRepository(db);

      const projectA = projects.create({ name: 'Project A' });
      const projectB = projects.create({ name: 'Project B' });
      const sessionA = sessions.create({ projectId: projectA.id });

      expect(() => events.create({
        projectId: projectB.id,
        serverSessionId: sessionA.id,
        sourceType: 'hook',
        eventType: 'observation.created',
        occurredAtEpoch: Date.now(),
      })).toThrow(/server_session_id must belong to project_id/);

      expect(() => memories.create({
        projectId: projectB.id,
        serverSessionId: sessionA.id,
        kind: 'manual',
        type: 'note',
      })).toThrow(/server_session_id must belong to project_id/);
    });
  });

  it('rejects moving a server session across projects after child records exist', () => {
    withDb(db => {
      const projects = new ProjectsRepository(db);
      const sessions = new ServerSessionsRepository(db);
      const events = new AgentEventsRepository(db);
      const memories = new MemoryItemsRepository(db);

      const projectA = projects.create({ name: 'Project A' });
      const projectB = projects.create({ name: 'Project B' });
      const sessionA = sessions.create({ projectId: projectA.id });
      events.create({
        projectId: projectA.id,
        serverSessionId: sessionA.id,
        sourceType: 'hook',
        eventType: 'observation.created',
        occurredAtEpoch: Date.now(),
      });
      memories.create({
        projectId: projectA.id,
        serverSessionId: sessionA.id,
        kind: 'manual',
        type: 'note',
      });

      expect(() => db.prepare('UPDATE server_sessions SET project_id = ? WHERE id = ?').run(projectB.id, sessionA.id))
        .toThrow(/project_id cannot change/);
    });
  });

  it('agrees with the shared timeline parser that malformed JSON object fields stay empty', () => {
    expect(parseJsonObject('{not-json')).toEqual({});
  });

  it('parses a plain-string list column as one entry, matching the shared timeline parser (#7079/#7080)', () => {
    // #3423 legacy rows: a single file path or CJK fact stored verbatim.
    expect(parseJsonArray('"src/plain.ts"')).toEqual(['src/plain.ts']);
    expect(parseJsonArray('src/plain.ts')).toEqual(['src/plain.ts']);
    expect(parseJsonArray('一个中文事实')).toEqual(['一个中文事实']);
    expect(parseJsonArray('  ')).toEqual([]);
    expect(parseJsonArray('null')).toEqual([]);
    expect(parseJsonArray('42')).toEqual([]);
    // Arrays keep string filtering; blank entries are dropped like the shared parser.
    expect(parseJsonArray('["a", "b", 3, null, " "]')).toEqual(['a', 'b']);
    expect(parseJsonArray('{"not":"an array"}')).toEqual([]);
  });

  it('agrees with the shared timeline parseJsonArray on every input shape (#7080)', () => {
    const inputs = ['["a","b"]', '"plain"', 'plain', '', null, '   ', '{not-json', '[serde-secret]', '{"not":"array"}', 'null', '12', '["x", null, " "]'];
    for (const input of inputs) {
      expect(parseJsonArray(input)).toEqual(parseSharedJsonArray(input));
    }
  });

  it('returns plain-string facts/files through the memory-item read path instead of dropping them (#7079 sibling)', () => {
    withDb(db => {
      const project = new ProjectsRepository(db).create({ name: 'Plain string lists' });
      const memories = new MemoryItemsRepository(db);
      const memory = memories.create({
        projectId: project.id,
        kind: 'observation',
        type: 'learned',
        title: 'Legacy plain-string lists',
        facts: ['wrapped'],
        filesRead: ['/tmp/note.md'],
        filesModified: ['/tmp/edited.md']
      });
      // The writer behind #3423 stored some list columns verbatim, without the
      // JSON-array wrapper. Server API reads must see the same values the
      // (fixed) timeline sees, not empty lists.
      db.prepare('UPDATE memory_items SET facts = ?, files_read = ?, files_modified = ? WHERE id = ?')
        .run('一个未加引号的中文事实', '/tmp/note.md', '"/tmp/edited.md"', memory.id);

      const row = memories.getById(memory.id);
      expect(row?.facts).toEqual(['一个未加引号的中文事实']);
      expect(row?.filesRead).toEqual(['/tmp/note.md']);
      expect(row?.filesModified).toEqual(['/tmp/edited.md']);
    });
  });

  it('does not log the malformed column value when JSON parsing fails', () => {
    const warnSpy = spyOn(logger, 'warn');
    try {
      expect(parseJsonObject('{"marker":"serde-secret"} trailing')).toEqual({});
      expect(parseJsonArray('["serde-secret"] trailing')).toEqual(['["serde-secret"] trailing']);
      // Unquoted tokens end up in the parse error message itself.
      expect(parseJsonObject('{"marker": serde-secret}')).toEqual({});
      expect(parseJsonArray('[serde-secret]')).toEqual(['[serde-secret]']);
      expect(warnSpy).toHaveBeenCalled();
      for (const call of warnSpy.mock.calls) {
        const logged = call
          .map(arg => (arg instanceof Error ? `${arg.message} ${arg.stack}` : JSON.stringify(arg)))
          .join(' ');
        expect(logged).not.toContain('serde-secret');
      }
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('treats FTS5 operator words as literal search terms', () => {
    withDb(db => {
      const projects = new ProjectsRepository(db);
      const memories = new MemoryItemsRepository(db);
      const project = projects.create({ name: 'Search operators' });
      const memory = memories.create({
        projectId: project.id,
        kind: 'manual',
        type: 'note',
        text: 'OR NOT AND are literal notes from a shell transcript',
      });

      expect(memories.search(project.id, 'OR').map(item => item.id)).toContain(memory.id);
      expect(memories.search(project.id, 'AND shell').map(item => item.id)).toContain(memory.id);
      expect(memories.search(project.id, 'server-beta')).toEqual([]);
      expect(memories.search(project.id, 'foo OR')).toEqual([]);
    });
  });

  it('splits punctuation the same way as the FTS tokenizer', () => {
    withDb(db => {
      const projects = new ProjectsRepository(db);
      const memories = new MemoryItemsRepository(db);
      const project = projects.create({ name: 'Search punctuation' });
      const memory = memories.create({
        projectId: project.id,
        kind: 'manual',
        type: 'note',
        facts: ['run:1778147273-16934'],
        concepts: ['server-beta'],
      });

      expect(memories.search(project.id, '1778147273-16934').map(item => item.id)).toContain(memory.id);
      expect(memories.search(project.id, 'server-beta').map(item => item.id)).toContain(memory.id);
    });
  });

  it('denormalizes platform_source onto memory items from their session', () => {
    withDb(db => {
      const projects = new ProjectsRepository(db);
      const sessions = new ServerSessionsRepository(db);
      const memories = new MemoryItemsRepository(db);
      const project = projects.create({ name: 'Provenance' });

      const cursorSession = sessions.create({ projectId: project.id, platformSource: 'cursor' });
      const inherited = memories.create({
        projectId: project.id,
        serverSessionId: cursorSession.id,
        kind: 'observation',
        type: 'note',
        title: 'inherited platform',
      });
      expect(inherited.platformSource).toBe('cursor');

      const explicit = memories.create({
        projectId: project.id,
        serverSessionId: cursorSession.id,
        platformSource: 'muse',
        kind: 'observation',
        type: 'note',
        title: 'explicit platform wins',
      });
      expect(explicit.platformSource).toBe('muse');

      const noSession = memories.create({
        projectId: project.id,
        kind: 'manual',
        type: 'note',
        title: 'no session',
      });
      expect(noSession.platformSource).toBeNull();

      // search results carry provenance without a JOIN
      const found = memories.search(project.id, 'inherited');
      expect(found[0].platformSource).toBe('cursor');
    });
  });

  it('backfills platform_source on existing memory items from their sessions', async () => {
    // Use a temp file (not :memory:) so a fresh connection re-runs the schema
    // ensure — mirroring a worker restart after upgrade.
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const tmp = path.join(os.tmpdir(), `prov-backfill-${Date.now()}.db`);
    try {
      {
        const db = new Database(tmp);
        ensureServerStorageSchema(db);
        const projects = new ProjectsRepository(db);
        const sessions = new ServerSessionsRepository(db);
        const project = projects.create({ name: 'Backfill' });
        const session = sessions.create({ projectId: project.id, platformSource: 'codex' });
        // simulate a pre-provenance row: drop the column and index, insert, as an old DB would have
        db.run('DROP INDEX IF EXISTS idx_memory_items_platform_source');
        db.run('ALTER TABLE memory_items DROP COLUMN platform_source');
        db.prepare(`INSERT INTO memory_items
          (id, project_id, server_session_id, kind, type, title, facts, concepts, files_read, files_modified, metadata, created_at_epoch, updated_at_epoch)
          VALUES ('backfill-item-1', ?, ?, 'observation', 'note', 'old', '[]', '[]', '[]', '[]', '{}', 1, 1)`)
          .run(project.id, session.id);
        db.close();
      }
      {
        // fresh process: schema ensure runs the migration
        const db = new Database(tmp);
        ensureServerStorageSchema(db);
        const row = db.prepare('SELECT platform_source FROM memory_items WHERE id = ?')
          .get('backfill-item-1') as { platform_source: string | null };
        expect(row.platform_source).toBe('codex');
        db.close();
      }
    } finally {
      // Unfinalized SQLite statements keep the files open on Windows until GC.
      Bun.gc(true);
      await removeTempDir(tmp);
    }
  });

  it('fills platform_source NULLs left by an interrupted upgrade (column present, backfill not run)', () => {
    withDb(db => {
      ensureServerStorageSchema(db);
      const project = new ProjectsRepository(db).create({ name: 'Interrupted' });
      const session = new ServerSessionsRepository(db).create({ projectId: project.id, platformSource: 'cursor' });
      // The ALTER landed but the process died before the UPDATE: the column
      // exists and session items still hold NULL.
      db.prepare(`INSERT INTO memory_items
        (id, project_id, server_session_id, platform_source, kind, type, title, facts, concepts, files_read, files_modified, metadata, created_at_epoch, updated_at_epoch)
        VALUES ('interrupted-1', ?, ?, NULL, 'observation', 'note', 'old', '[]', '[]', '[]', '[]', '{}', 1, 1)`)
        .run(project.id, session.id);
      db.prepare(`INSERT INTO memory_items
        (id, project_id, server_session_id, platform_source, kind, type, title, facts, concepts, files_read, files_modified, metadata, created_at_epoch, updated_at_epoch)
        VALUES ('sessionless-1', ?, NULL, NULL, 'manual', 'note', 'manual', '[]', '[]', '[]', '[]', '{}', 1, 1)`)
        .run(project.id);

      // A fresh ensure on the same connection object is skipped by the cache,
      // so serialize and reload to mirror the next worker start.
      const restarted = Database.deserialize(db.serialize());
      try {
        ensureServerStorageSchema(restarted);
        const platformOf = (id: string) => (restarted.prepare('SELECT platform_source FROM memory_items WHERE id = ?')
          .get(id) as { platform_source: string | null }).platform_source;
        expect(platformOf('interrupted-1')).toBe('cursor');
        expect(platformOf('sessionless-1')).toBeNull();
      } finally {
        restarted.close();
      }
    });
  });

  it('still strips <private> content from memory items that carry provenance', () => {
    withDb(db => {
      const project = new ProjectsRepository(db).create({ name: 'Private provenance' });
      const session = new ServerSessionsRepository(db).create({ projectId: project.id, platformSource: 'codex' });
      const memories = new MemoryItemsRepository(db);
      const item = memories.create({
        projectId: project.id,
        serverSessionId: session.id,
        kind: 'observation',
        type: 'note',
        title: 'Visible title',
        narrative: 'public <private>provenance-secret</private> text',
      });
      expect(item.platformSource).toBe('codex');
      expect(item.narrative).not.toContain('provenance-secret');
      expect(memories.search(project.id, 'provenance-secret')).toHaveLength(0);
    });
  });

  it('reads an unreadable payload as an empty object instead of failing the whole read', () => {
    withDb(db => {
      const project = new ProjectsRepository(db).create({ name: 'Corrupt payload' });
      const events = new AgentEventsRepository(db);
      const good = events.create({
        projectId: project.id,
        sourceType: 'hook',
        eventType: 'tool_use',
        payload: { tool: 'Bash' },
        occurredAtEpoch: Date.now(),
      });
      // A row another process (or a half-written one) can leave behind: the
      // read paths are on the server's request path, so one bad row must not
      // throw out of getById/listByProject.
      db.prepare('UPDATE agent_events SET payload = ? WHERE id = ?').run('{not json', good.id);

      expect(events.getById(good.id)?.payload).toEqual({});
      expect(events.listByProject(project.id).map(event => event.payload)).toEqual([{}]);
    });
  });

  it('never logs a fragment of an unreadable payload', () => {
    withDb(db => {
      const project = new ProjectsRepository(db).create({ name: 'Corrupt payload log' });
      const events = new AgentEventsRepository(db);
      const event = events.create({
        projectId: project.id,
        sourceType: 'hook',
        eventType: 'tool_use',
        payload: { tool: 'Bash' },
        occurredAtEpoch: Date.now(),
      });
      // JSC quotes the unexpected token in its message:
      // `JSON Parse error: Unexpected identifier "secretmarker"`.
      db.prepare('UPDATE agent_events SET payload = ? WHERE id = ?').run('{"a": secretmarker}', event.id);
      const warnSpy = spyOn(logger, 'warn');
      try {
        expect(events.getById(event.id)?.payload).toEqual({});
        expect(warnSpy).toHaveBeenCalled();
        for (const call of warnSpy.mock.calls) {
          const logged = call.map(arg => (arg instanceof Error ? `${arg.message} ${arg.stack}` : JSON.stringify(arg))).join(' ');
          expect(logged).not.toContain('secretmarker');
        }
      } finally {
        warnSpy.mockRestore();
      }
    });
  });
});
