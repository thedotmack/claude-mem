// Branch-scoped memory (#1246, #2038): ingest carries the hook's branch and
// commit into the in-memory observer queue, validated, for both observations
// and Stop summaries. Nothing is persisted at ingest (no durable pending rows).
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

import { ingestObservation, ingestSummarize, setIngestContext } from '../../src/services/worker/http/shared.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';

const SHA = 'c'.repeat(40);
let tempRoot: string | undefined;
let store: SessionStore | undefined;

afterEach(() => {
  try { store?.close(); } catch {}
  store = undefined;
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  tempRoot = undefined;
});

function wire(): { observations: any[]; summaries: any[][] } {
  tempRoot = mkdtempSync(path.join(tmpdir(), 'claude-mem-branch-ingest-'));
  mkdirSync(path.join(tempRoot, 'data'), { recursive: true });
  store = new SessionStore(path.join(tempRoot, 'data', 'claude-mem.db'));
  const captured = { observations: [] as any[], summaries: [] as any[][] };
  const sessionManager = {
    queueObservation: (_id: number, data: unknown) => { captured.observations.push(data); return 1; },
    queueSummarize: (...args: unknown[]) => { captured.summaries.push(args); return 1; },
  };
  setIngestContext({
    sessionManager: sessionManager as never,
    dbManager: { getSessionStore: () => store } as never,
    eventBroadcaster: { broadcastObservationQueued: () => {}, broadcastSummarizeQueued: () => {} } as never,
  });
  return captured;
}

describe('ingest carries branch and commit', () => {
  it('passes a valid stamp through to the observer queue', async () => {
    const captured = wire();
    await ingestObservation({
      contentSessionId: 'content-branch-1', toolName: 'Bash', toolInput: { command: 'ls' }, toolResponse: { stdout: '' },
      cwd: tempRoot, branch: 'feature/x', commitSha: SHA,
    });
    expect(captured.observations[0]).toMatchObject({ branch: 'feature/x', commitSha: SHA });
  });

  it('drops a malformed commit so the memory stays visible everywhere', async () => {
    const captured = wire();
    await ingestObservation({
      contentSessionId: 'content-branch-2', toolName: 'Bash', toolInput: { command: 'ls' }, toolResponse: { stdout: '' },
      cwd: tempRoot, branch: 'feature/x', commitSha: 'not-a-sha',
    });
    expect(captured.observations[0].commitSha).toBeUndefined();
    expect(captured.observations[0].branch).toBeUndefined();
  });

  it('passes the Stop checkout to the summary queue', async () => {
    const captured = wire();
    await ingestObservation({
      contentSessionId: 'content-branch-3', toolName: 'Bash', toolInput: { command: 'ls' }, toolResponse: { stdout: '' }, cwd: tempRoot,
    });
    await ingestSummarize({
      contentSessionId: 'content-branch-3', platformSource: 'claude', lastAssistantMessage: 'done',
      cwd: tempRoot, branch: null, commitSha: SHA,
    });
    expect(captured.summaries.length).toBe(1);
    expect(captured.summaries[0][5]).toEqual({ branch: null, commitSha: SHA });
  });
});
