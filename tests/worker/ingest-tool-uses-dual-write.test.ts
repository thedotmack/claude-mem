import { describe, it, expect, beforeEach, afterEach, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { setIngestContext, ingestObservation } from '../../src/services/worker/http/shared.js';
import { logger } from '../../src/utils/logger.js';
import { startCaptureWorker } from '../helpers/deleted-session-capture-fixture.js';

/**
 * Phase 2 contract: one ingest choke point writes BOTH the durable `tool_uses`
 * backup row and the pending_messages → generator queue. Neither may be
 * traded for the other.
 */
describe('ingestObservation dual-write to tool_uses', () => {
  let store: SessionStore | undefined;
  let queued: Array<{ sessionDbId: number; data: any }>;
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(() => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'dataIn').mockImplementation(() => {}),
    ];

    queued = [];
    store = new SessionStore(new Database(':memory:'));

    setIngestContext({
      sessionManager: {
        queueObservation: async (sessionDbId: number, data: any) => {
          queued.push({ sessionDbId, data });
        },
      } as any,
      dbManager: { getSessionStore: () => store } as any,
      eventBroadcaster: { broadcastObservationQueued: mock(() => {}) } as any,
      ensureGeneratorRunning: mock(async () => {}),
    });
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    store?.close();
    store = undefined;
  });

  const payload = (overrides: Record<string, unknown> = {}) => ({
    contentSessionId: 'content-session-1',
    toolName: 'Read',
    toolInput: { file_path: '/tmp/a.ts' },
    toolResponse: { ok: true },
    cwd: '/workspace/claude-mem',
    toolUseId: 'toolu_dual_01',
    ...overrides,
  });

  it('writes a tool_uses row AND still queues the observation', async () => {
    const result = await ingestObservation(payload());
    expect(result.ok).toBe(true);

    // The generator queue is untouched.
    expect(queued).toHaveLength(1);
    expect(queued[0].data.tool_name).toBe('Read');
    expect(queued[0].data.toolUseId).toBe('toolu_dual_01');

    // The durable backup row exists with the raw payload.
    const rows = store!.queryToolUses({ contentSessionId: 'content-session-1' });
    expect(rows).toHaveLength(1);
    expect(rows[0].tool_name).toBe('Read');
    expect(JSON.parse(rows[0].tool_input!)).toEqual({ file_path: '/tmp/a.ts' });
    expect(JSON.parse(rows[0].tool_response!)).toEqual({ ok: true });
    expect(rows[0].session_db_id).toBe(queued[0].sessionDbId);
    expect(rows[0].observation_id).toBeNull();
  });

  it('does not duplicate on replay of the same tool_use_id', async () => {
    await ingestObservation(payload());
    await ingestObservation(payload());

    expect(store!.queryToolUses({ contentSessionId: 'content-session-1' })).toHaveLength(1);
    // The queue still saw both calls; de-duping there is SessionMessageBuffer's job.
    expect(queued).toHaveLength(2);
  });

  it('skips the backup row when no tool_use_id is available, but still ingests', async () => {
    const result = await ingestObservation(payload({ toolUseId: undefined }));

    expect(result.ok).toBe(true);
    expect(queued).toHaveLength(1);
    expect(store!.queryToolUses({})).toHaveLength(0);
  });

  it('stores the Receipt OR join keys when a stamper supplies them', async () => {
    await ingestObservation(payload({
      orGenerationId: 'gen-xyz',
      orSessionId: 'job:content-session-1',
    }));

    const [row] = store!.queryToolUses({});
    expect(row.or_generation_id).toBe('gen-xyz');
    expect(row.or_session_id).toBe('job:content-session-1');
  });

  it('does not back up or re-observe new progressive tools under normalized MCP names', async () => {
    for (const toolName of ['mcp__claude-mem__get_tool_uses', 'mem_search', 'mcp__mcp_search__mem_search', 'mcp__mcp-search__mem_search', 'mcp__claude_mem_remote__get_summaries']) {
      const result = await ingestObservation(payload({ toolName }));
      expect(result).toEqual({ ok: true, status: 'skipped', reason: 'memory_retrieval' });
    }
    expect(queued).toHaveLength(0);
    expect(store!.queryToolUses({})).toHaveLength(0);
  });

  it('retains save_memory write receipts while suppressing duplicate notes and paid observers', async () => {
    const generator = mock(async () => {});
    setIngestContext({
      sessionManager: { queueObservation: mock(() => { throw new Error('must not re-observe saved notes'); }) } as any,
      dbManager: { getSessionStore: () => store } as any,
      eventBroadcaster: { broadcastObservationQueued: mock(() => {}) } as any,
      ensureGeneratorRunning: generator,
    });
    for (const toolName of ['save_memory', 'mcp__mcp_search__save_memory']) {
      const result = await ingestObservation(payload({ toolName, toolUseId: `write-${toolName}` }));
      expect(result).toEqual({ ok: true, status: 'skipped', reason: 'explicit_memory_write' });
    }
    expect(generator).not.toHaveBeenCalled();
    expect(store!.queryToolUses({})).toHaveLength(2);
    expect(store!.db.prepare('SELECT count(*) AS n FROM observations').get()).toEqual({ n: 0 });
  });

  it('still backs up another MCP server\'s generic search tool', async () => {
    await ingestObservation(payload({
      toolName: 'mcp__notion__search',
      toolUseId: 'toolu_notion',
    }));

    expect(store!.queryToolUses({})).toHaveLength(1);
  });

  it('queues the observation even if the backup write throws', async () => {
    setIngestContext({
      sessionManager: {
        queueObservation: async (sessionDbId: number, data: any) => { queued.push({ sessionDbId, data }); },
      } as any,
      dbManager: {
        getSessionStore: () => new Proxy(store as any, {
          get(target, prop) {
            if (prop === 'upsertToolUse') return () => { throw new Error('disk full'); };
            const value = (target as any)[prop];
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
      } as any,
      eventBroadcaster: { broadcastObservationQueued: mock(() => {}) } as any,
      ensureGeneratorRunning: mock(async () => {}),
    });

    const result = await ingestObservation(payload());

    expect(result.ok).toBe(true);
    expect(queued).toHaveLength(1);
  });

  it('skips a late raw write when DELETE commits after a stale post-capture check', async () => {
    const originalCheck = store!.isBeforeSessionDeletion.bind(store);
    let checks = 0;
    store!.isBeforeSessionDeletion = (platform, contentSessionId, eventOccurredAtEpochMs) => {
      checks++;
      const deleted = originalCheck(platform, contentSessionId, eventOccurredAtEpochMs);
      if (checks === 2) {
        const row = store!.db.prepare('SELECT id, memory_session_id FROM sdk_sessions WHERE content_session_id = ?')
          .get(contentSessionId) as { id: number; memory_session_id: string };
        store!.db.transaction(() => {
          store!.markSessionDeleted(platform, contentSessionId, row.memory_session_id);
          store!.db.prepare('DELETE FROM sdk_sessions WHERE id = ?').run(row.id);
        }).immediate();
        return false; // Simulate the preflight result observed before DELETE.
      }
      return deleted;
    };

    const result = await ingestObservation(payload({ toolUseId: 'toolu_late_01' }));
    expect(checks).toBeGreaterThanOrEqual(2);
    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'session_deleted' });
    expect(store!.queryToolUses({ contentSessionId: 'content-session-1' })).toHaveLength(0);
    expect(queued).toHaveLength(0);
  });
});

describe('file path filtering through the observation endpoint', () => {
  let worker: Awaited<ReturnType<typeof startCaptureWorker>>;
  let cwd: string;
  const contentSessionId = 'read-source-in-a-checkout';

  beforeEach(async () => {
    cwd = mkdtempSync(join(tmpdir(), 'capture-path-'));
    execFileSync('git', ['init', '--quiet', cwd]);
    worker = await startCaptureWorker();
    await worker.post('init', { contentSessionId, project: 'capture-path', cwd, prompt: 'Read the session implementation' });
  });

  afterEach(async () => {
    await worker.close();
    rmSync(cwd, { recursive: true, force: true });
  });

  function read(filePath: string, toolUseId: string) {
    return worker.post('observations', {
      contentSessionId, cwd, platformSource: 'claude',
      tool_name: 'Read', tool_use_id: toolUseId, tool_input: { file_path: filePath },
      tool_response: 'export const sessionVersion = 1;', enqueuedAtEpochMs: Date.now(),
    });
  }

  it('captures a source file whose name contains session-memory', async () => {
    const filePath = join(cwd, 'session-memory.ts');
    const siblingDir = join(cwd, 'session-memory-tests');
    mkdirSync(siblingDir);
    const testPath = join(siblingDir, 'index.ts');
    const source = 'export const sessionVersion = 1;';
    writeFileSync(filePath, source);
    writeFileSync(testPath, source);

    expect(await read(filePath, 'toolu_session_source')).toEqual({ status: 'queued' });
    expect(await read(testPath, 'toolu_session_tests')).toEqual({ status: 'queued' });
    expect(worker.queuedToolUseIds).toEqual(['toolu_session_source', 'toolu_session_tests']);
    expect(worker.generatorStarts).toContain('observation');
    const rows = worker.store.queryToolUses({ contentSessionId, orderBy: 'date_asc' });
    expect(rows.map(row => ({ id: row.tool_use_id, prompt: row.prompt_number, input: JSON.parse(row.tool_input!) }))).toEqual([
      { id: 'toolu_session_source', prompt: 1, input: { file_path: filePath } },
      { id: 'toolu_session_tests', prompt: 1, input: { file_path: testPath } },
    ]);
  });

  it('still captures ordinary reads and skips real session-memory directory reads', async () => {
    expect(await read(join(cwd, 'index.ts'), 'toolu_index')).toEqual({ status: 'queued' });
    for (const metadataPath of ['session-memory/summary.md', win32.join('C:\\Users\\dev', 'session-memory', 'summary.md')]) {
      expect(await read(metadataPath, 'toolu_metadata')).toEqual({ status: 'skipped', reason: 'session_memory_meta' });
    }
    expect(worker.queuedToolUseIds).toEqual(['toolu_index']);
    expect(worker.toolUseIds(contentSessionId)).toEqual(['toolu_index']);
  });
});
