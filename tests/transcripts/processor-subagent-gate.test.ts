import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { tmpdir } from 'os';
import { join } from 'path';
import type { TranscriptSchema, WatchTarget } from '../../src/services/transcripts/types.js';
import { TranscriptEventProcessor } from '../../src/services/transcripts/processor.js';
import { CODEX_SUBAGENT_SOURCE } from '../../src/services/transcripts/config.js';
import { isSubagentEvent } from '../../src/shared/subagent-predicate.js';
import type { ObservationPayload } from '../../src/services/worker/http/shared.js';
import * as realSessionInit from '../../src/cli/handlers/session-init.js';
import * as realIngest from '../../src/services/worker/http/shared.js';
import * as realProjectName from '../../src/utils/project-name.js';
import * as realWorkerUtils from '../../src/shared/worker-utils.js';

const realSessionInitSnapshot = { ...realSessionInit };
const realIngestSnapshot = { ...realIngest };
const realProjectNameSnapshot = { ...realProjectName };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };

afterAll(() => {
  mock.module('../../src/cli/handlers/session-init.js', () => realSessionInitSnapshot);
  mock.module('../../src/services/worker/http/shared.js', () => realIngestSnapshot);
  mock.module('../../src/utils/project-name.js', () => realProjectNameSnapshot);
  mock.module('../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
});

// A subagent turn's session_end queues a summary; never reach a live worker from a test.
mock.module('../../src/shared/worker-utils.js', () => ({
  ...realWorkerUtilsSnapshot,
  ensureWorkerRunning: async () => false,
}));

const sessionInitIds: string[] = [];
const observations: ObservationPayload[] = [];

const fakeSessionInit = async (input: { sessionId: string }) => {
  sessionInitIds.push(input.sessionId);
  return { continue: true, suppressOutput: true };
};
mock.module('../../src/cli/handlers/session-init.js', () => ({
  sessionInitHandler: { execute: fakeSessionInit },
  recordSessionPrompt: fakeSessionInit,
}));

mock.module('../../src/services/worker/http/shared.js', () => ({
  ingestSummarize: async () => ({ status: 'accepted' }),
  ingestObservation: async (payload: ObservationPayload) => {
    observations.push(payload);
    return { ok: true };
  },
}));

mock.module('../../src/utils/project-name.js', () => ({
  getProjectContext: () => ({
    primary: 'repo-project',
    parent: null,
    isWorktree: false,
    allProjects: ['repo-project'],
  }),
}));

const schema: TranscriptSchema = {
  name: 'codex',
  events: [
    {
      name: 'session-meta',
      match: { path: 'type', equals: 'session_meta' },
      action: 'session_context',
      fields: { sessionId: 'payload.id', cwd: 'payload.cwd' },
    },
    {
      name: 'user-message',
      match: { path: 'payload.type', equals: 'user_message' },
      action: 'session_init',
      fields: { sessionId: 'payload.id', prompt: 'payload.message' },
    },
    {
      name: 'observation',
      match: { path: 'payload.type', equals: 'exec_command_end' },
      action: 'observation',
      fields: {
        sessionId: 'payload.id',
        toolName: { value: 'exec_command' },
        toolInput: 'payload.command',
        toolResponse: 'payload.aggregated_output',
      },
    },
  ],
};

const codexWatchPath = '~/.codex/sessions/**/*.jsonl';

const makeWatch = (overrides: Partial<WatchTarget>): WatchTarget => ({
  name: 'codex',
  path: codexWatchPath,
  schema: 'codex',
  ...overrides,
});

// The first line of a real Codex 0.147 subagent rollout (#3651): source is an
// object. A top-level session's source is a plain string.
const SUBAGENT_SOURCE = {
  subagent: { thread_spawn: { parent_thread_id: '01a00b65-parent', depth: 1, agent_path: 'worker', agent_nickname: 'scout' } },
};
const metaEntry = (source: unknown) => ({
  type: 'session_meta',
  payload: {
    id: 's1', originator: 'codex-tui', cli_version: '0.147.0', cwd: join(tmpdir(), 'repo'),
    ...(source !== undefined ? { source } : {}),
  },
});
const userEntry = { type: 'event', payload: { type: 'user_message', id: 's1', message: 'hi' } };
const obsEntry = {
  type: 'event',
  payload: { type: 'exec_command_end', id: 's1', call_id: 'c1', command: 'ls', aggregated_output: 'files' },
};
const endEntry = { type: 'event', payload: { type: 'turn_completed', id: 's1' } };

const schemaWithEnd: TranscriptSchema = {
  ...schema,
  events: [
    ...schema.events,
    { name: 'session-end', match: { path: 'payload.type', equals: 'turn_completed' }, action: 'session_end', fields: { sessionId: 'payload.id' } },
  ],
};

async function replay(processor: TranscriptEventProcessor, watch: WatchTarget, source?: unknown): Promise<void> {
  await processor.processEntry(metaEntry(source), watch, schema);
  await processor.processEntry(userEntry, watch, schema);
  await processor.processEntry(obsEntry, watch, schema);
}

describe('TranscriptEventProcessor subagent gating', () => {
  let processor: TranscriptEventProcessor;

  beforeEach(() => {
    processor = new TranscriptEventProcessor();
    sessionInitIds.length = 0;
    observations.length = 0;
  });

  afterEach(() => {
    sessionInitIds.length = 0;
    observations.length = 0;
  });

  const subagentSource = { ...CODEX_SUBAGENT_SOURCE };

  it('ingests a subagent session under a subagent-only watch', async () => {
    const watch = makeWatch({ subagentOnly: true, subagentSource });
    await replay(processor, watch, SUBAGENT_SOURCE);

    expect(sessionInitIds).toEqual(['s1']);
    expect(observations).toMatchObject([{ contentSessionId: 's1', agentId: 's1', agentType: 'thread_spawn' }]);
  });

  it('keeps the Codex role when tailing a full watch past the rollout header', async () => {
    const watch = makeWatch({});
    const marker = { ...SUBAGENT_SOURCE.subagent.thread_spawn, agent_role: 'explorer' };
    await processor.primeSessionContext(metaEntry({ subagent: { thread_spawn: marker } }), watch, schema);
    await processor.processEntry(obsEntry, watch, schema);

    expect(observations).toMatchObject([{ agentId: 's1', agentType: 'explorer' }]);
  });

  it('does not treat a seat id or a role without a spawn marker as a subagent', async () => {
    const watch = makeWatch({ agentId: 'seat' });
    const meta = metaEntry('cli');
    await processor.processEntry({ ...meta, payload: { ...meta.payload, agent_role: 'worker' } }, watch, schema);
    await processor.processEntry(obsEntry, watch, schema);

    expect(observations).toMatchObject([{ agentId: 'seat' }]);
    expect(isSubagentEvent(observations[0].agentId, observations[0].agentType)).toBe(false);
  });

  it.each([
    ['the old string "thread_spawn"', 'thread_spawn'],
    ['a top-level session', 'cli'],
    ['a session whose source is missing', undefined],
  ])('suppresses %s under a subagent-only watch', async (_name, source) => {
    const watch = makeWatch({ subagentOnly: true, subagentSource });
    await replay(processor, watch, source);

    expect(sessionInitIds).toEqual([]);
    expect(observations).toEqual([]);
  });

  it('ingests every session when the watch is not scoped (opt-in)', async () => {
    const watch = makeWatch({});
    await replay(processor, watch, 'cli');

    expect(sessionInitIds).toEqual(['s1']);
    expect(observations.map(o => o.contentSessionId)).toEqual(['s1']);
    expect(observations[0].agentType).toBeUndefined();
  });

  // R4-12: Codex ends a session per turn (turn_completed, task_complete) but
  // marks the rollout only on its first line. Forgetting the marker with the
  // rest of the turn state dropped every later turn of the same subagent.
  it('keeps capturing a subagent rollout after its first turn ends', async () => {
    const watch = makeWatch({ subagentOnly: true, subagentSource });
    // The watcher passes the rollout file's context, which keeps the session's
    // working directory past session_end (a turn without one is skipped, R5-3).
    const file = {};
    const meta = metaEntry(SUBAGENT_SOURCE);
    const header = { ...meta, payload: { ...meta.payload, agent_type: 'worker' } };
    await processor.processEntry(header, watch, schemaWithEnd, undefined, file);
    await processor.processEntry(userEntry, watch, schemaWithEnd, undefined, file);
    await processor.processEntry(obsEntry, watch, schemaWithEnd, undefined, file);
    await processor.processEntry(endEntry, watch, schemaWithEnd, undefined, file);
    await processor.processEntry(userEntry, watch, schemaWithEnd, undefined, file);
    await processor.processEntry(obsEntry, watch, schemaWithEnd, undefined, file);

    expect(sessionInitIds).toEqual(['s1', 's1']);
    expect(observations.map(o => o.contentSessionId)).toEqual(['s1', 's1']);
    for (const observation of observations) {
      expect(observation).toMatchObject({ agentId: 's1', agentType: 'worker' });
    }
  });

  it('still suppresses a top-level rollout after its first turn ends', async () => {
    const watch = makeWatch({ subagentOnly: true, subagentSource });
    await processor.processEntry(metaEntry('cli'), watch, schemaWithEnd);
    await processor.processEntry(userEntry, watch, schemaWithEnd);
    await processor.processEntry(endEntry, watch, schemaWithEnd);
    await processor.processEntry(userEntry, watch, schemaWithEnd);
    await processor.processEntry(obsEntry, watch, schemaWithEnd);

    expect(sessionInitIds).toEqual([]);
    expect(observations).toEqual([]);
  });

  it('drops a suppressed top-level session from the map on session_end', async () => {
    const watch = makeWatch({ subagentOnly: true, subagentSource });
    await processor.processEntry(metaEntry('cli'), watch, schemaWithEnd);
    await processor.processEntry(userEntry, watch, schemaWithEnd);
    expect((processor as any).sessions.size).toBe(1);

    await processor.processEntry(endEntry, watch, schemaWithEnd);

    expect(sessionInitIds).toEqual([]);
    expect((processor as any).sessions.size).toBe(0);
  });
});
