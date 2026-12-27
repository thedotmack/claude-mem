import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { antigravityCliAdapter, resolveAntigravityPreInvocation } from '../../../src/cli/adapters/antigravity-cli.js';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ingestObservation, setIngestContext } from '../../../src/services/worker/http/shared.js';
import { logger } from '../../../src/utils/logger.js';

/**
 * The committed-result marker on the live ingest path (the function the
 * transcript processor and the PostToolUse route both call). A tool use whose
 * observer result already committed must never be queued for paid work again,
 * and a lookup that fails must fail toward no spend.
 */
describe('ingestObservation committed tool-use marker', () => {
  let store: SessionStore;
  let queueObservation: ReturnType<typeof mock>;
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(() => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'dataIn').mockImplementation(() => {}),
    ];
    store = new SessionStore(new Database(':memory:'));
    queueObservation = mock(() => 1);
    setIngestContext({
      sessionManager: { queueObservation } as any,
      dbManager: { getSessionStore: () => store } as any,
      eventBroadcaster: { broadcastObservationQueued: mock(() => {}) } as any,
      ensureGeneratorRunning: mock(async () => {}),
    });
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    store.close();
  });

  const payload = (overrides: Record<string, unknown> = {}) => ({
    contentSessionId: 'content-committed-1',
    platformSource: 'claude',
    toolName: 'Read',
    toolInput: { file_path: '/repo/a.ts' },
    toolResponse: { ok: true },
    cwd: '/repo',
    toolUseId: 'toolu_committed_01',
    ...overrides,
  });

  it('dates a tool use captured live by the hook\'s own time, and an older event by when it is stored', async () => {
    const storedAt = (toolUseId: string) => (store.db.prepare('SELECT created_at_epoch AS at FROM tool_uses WHERE tool_use_id = ?').get(toolUseId) as { at: number }).at;
    const startedAt = Date.now();
    await ingestObservation(payload({ toolUseId: 'toolu_live', eventOccurredAtEpochMs: startedAt - 2_000 }));
    expect(storedAt('toolu_live')).toBe(startedAt - 2_000);
    await ingestObservation(payload({ toolUseId: 'toolu_imported', eventOccurredAtEpochMs: startedAt - 86_400_000 }));
    expect(storedAt('toolu_imported')).toBeGreaterThanOrEqual(startedAt);
  });

  it('sends the project resolved for a Codex checkout with the queued observation', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'capture-checkout-'));
    try {
      const toolUseId = 'codex-checkout';
      const result = await ingestObservation(payload({ platformSource: 'codex', cwd, toolUseId }));
      expect(result.ok).toBe(true);
      const saved = store.db.query('SELECT project FROM tool_uses WHERE tool_use_id = ?').get(toolUseId) as { project: string };
      expect(saved.project).toBeTruthy();
      expect(queueObservation.mock.calls[0][1]).toMatchObject({ captureProject: saved.project });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('skips a tool use whose result already committed and does not queue it', async () => {
    store.markCommittedToolUses({
      platformSource: 'claude', contentSessionId: 'content-committed-1', toolUseIds: ['toolu_committed_01'],
    });
    const result = await ingestObservation(payload());
    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'already_processed' });
    expect(queueObservation).not.toHaveBeenCalled();
  });

  it.each([undefined, 0])('distinguishes identical Antigravity turns at different transcript positions with boundary %s', async initialNumSteps => {
    const cwd = mkdtempSync(join(tmpdir(), 'agy-committed-'));
    const transcriptPath = join(cwd, 'turns.jsonl');
    const fields = { conversationId: 'repeated', transcriptPath, cwd, lastUserInput: 'continue', invocationNum: 0, initialNumSteps };
    const lines: string[] = [];
    function append(type: string, content: string) {
      lines.push(JSON.stringify({ type, content }));
      writeFileSync(transcriptPath, lines.join('\n') + '\n');
    }
    function turn() {
      append('USER_INPUT', 'continue');
      resolveAntigravityPreInvocation(antigravityCliAdapter.normalizeInput({ ...fields, hookEventName: 'PreInvocation' }));
      append('PLANNER_RESPONSE', 'same answer');
      const { toolUseId, toolName, toolInput, toolResponse } = antigravityCliAdapter.normalizeInput({ ...fields, hookEventName: 'PostInvocation' });
      expect(toolName).toBe('AntigravityProvider');
      expect(toolUseId).toBeDefined();
      return payload({ contentSessionId: fields.conversationId, platformSource: 'antigravity-cli', toolName, toolInput, toolResponse, toolUseId });
    }
    try {
      const first = turn();
      store.markCommittedToolUses({ platformSource: first.platformSource, contentSessionId: first.contentSessionId, toolUseIds: [first.toolUseId] });
      expect(await ingestObservation(first)).toMatchObject({ status: 'skipped', reason: 'already_processed' });
      const second = turn();
      expect(second.toolUseId).not.toEqual(first.toolUseId);
      expect((await ingestObservation(second)).ok).toBe(true);
      expect(queueObservation).toHaveBeenCalledTimes(1);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  it('queues a tool use whose marker belongs to another platform', async () => {
    store.markCommittedToolUses({
      platformSource: 'codex', contentSessionId: 'content-committed-1', toolUseIds: ['toolu_committed_01'],
    });
    const result = await ingestObservation(payload());
    expect(result.ok).toBe(true);
    expect(queueObservation).toHaveBeenCalledTimes(1);
  });

  it('still consults the marker when the raw tool_uses backup write fails', async () => {
    store.markCommittedToolUses({
      platformSource: 'claude', contentSessionId: 'content-committed-1', toolUseIds: ['toolu_committed_01'],
    });
    spyOn(store, 'upsertToolUse').mockImplementation(() => { throw new Error('backup unavailable'); });
    const result = await ingestObservation(payload());
    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'already_processed' });
    expect(queueObservation).not.toHaveBeenCalled();
  });

  it('skips instead of queueing when the marker lookup fails', async () => {
    spyOn(store, 'hasCommittedToolUse').mockImplementation(() => { throw new Error('lookup unavailable'); });
    const result = await ingestObservation(payload());
    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'committed_lookup_failed' });
    expect(queueObservation).not.toHaveBeenCalled();
    expect((loggerSpies[3] as ReturnType<typeof spyOn>).mock.calls
      .some(call => String(call[1]).includes('Committed tool-use lookup failed'))).toBe(true);
  });
});
