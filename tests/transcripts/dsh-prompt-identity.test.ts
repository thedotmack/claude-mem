import { expect, it } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setSessionInitDependenciesForTesting } from '../../src/cli/handlers/session-init.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { TranscriptEventProcessor } from '../../src/services/transcripts/processor.js';
import type { TranscriptSchema, WatchTarget } from '../../src/services/transcripts/types.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import {
  ingestSessionInit, requireIngestContext, setIngestContext, type IngestContext, type SessionInitPayload,
} from '../../src/services/worker/http/shared.js';
import { removeTempDir } from '../helpers/temp-dir.js';

const schema = JSON.parse(readFileSync(new URL('../../dsh/transcript-schema.json', import.meta.url), 'utf8')) as TranscriptSchema;

it('anchors identical DSH requests to their own tool calls and recognizes a reread of the same row', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'cm-dsh-prompt-'));
  const store = new SessionStore(':memory:', { syncOpsEnabled: false });
  const db = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id), getCloudSync: () => null };
  const sessionManager = new SessionManager(db as never);
  let previous: IngestContext | null = null;
  try { previous = requireIngestContext(); } catch { /* no worker yet */ }
  setIngestContext({
    sessionManager, dbManager: db as never,
    eventBroadcaster: {
      broadcastObservationQueued() {}, broadcastSummarizeQueued() {}, broadcastNewPrompt() {}, broadcastSessionStarted() {},
    } as never,
    ensureGeneratorRunning: async () => {},
  });
  // Route only the local worker request in-process, keeping the real prompt dedupe and storage.
  const outcomes: string[] = [];
  setSessionInitDependenciesForTesting({
    resolveRuntimeContext: () => ({ runtime: 'worker' }),
    shouldTrackProject: () => true,
    executeWithWorkerFallback: async <T>(path: string, _method: string, body?: unknown) => {
      if (path !== '/api/sessions/init') return {} as T;
      const result = await ingestSessionInit(body as SessionInitPayload);
      outcomes.push(result.status);
      return result as T;
    },
  });
  try {
    const watch: WatchTarget = { name: 'dsh', path: cwd, schema };
    const file = { sessionId: 'dsh-continue', cwd };
    const processor = new TranscriptEventProcessor();
    const send = (row: unknown) => processor.processEntry(row, watch, schema, undefined, file);
    const time = Date.now();
    const user = (seq?: number, text = 'continue') => ({
      type: 'user/message', seq, time, data: { content: [{ type: 'text', text }] },
    });
    for (const [seq, callId] of [[0, 'a'], [4, 'b']] as const) {
      await send(user(seq));
      await send({ type: 'tool/call', seq: seq + 1, data: { callId, name: 'read', arguments: { file_path: callId } } });
      await send({ type: 'tool/result', seq: seq + 2, data: { message: { toolCallId: callId, content: [{ type: 'text', text: callId }] } } });
      await send({ type: 'turn/end', seq: seq + 3, data: { reason: { kind: 'completed' } } });
    }
    await send(user(4));
    expect(outcomes).toEqual(['initialized', 'initialized', 'duplicate']);
    expect(store.db.query('SELECT tool_use_id, prompt_number FROM tool_uses ORDER BY id').values()).toEqual([['a', 1], ['b', 2]]);
    expect(store.db.query('SELECT prompt_number, prompt_text FROM user_prompts ORDER BY id').values()).toEqual([
      [1, 'continue'], [2, 'continue'],
    ]);

    // Without a trustworthy sequence keep the legacy same-text retry behavior.
    await send(user(undefined, 'legacy'));
    await send(user(-1, 'legacy'));
    expect(store.db.query("SELECT native_prompt_id FROM user_prompts WHERE prompt_text = 'legacy'").values()).toEqual([[null]]);
  } finally {
    setSessionInitDependenciesForTesting();
    setIngestContext(previous as IngestContext);
    store.close();
    await removeTempDir(cwd);
  }
});
