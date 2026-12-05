// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, mock } from 'bun:test';
import type { ActiveSession, PendingMessageWithId } from '../../src/services/worker-types.js';
import type { SessionManager } from '../../src/services/worker/SessionManager.js';
import { TransientRecoveryQueue } from '../../src/services/worker/session/TransientRecoveryQueue.js';
import { recycleObserverConversation } from '../../src/services/worker/session/recycle-conversation.js';

function candidate(overrides: Partial<PendingMessageWithId> = {}): PendingMessageWithId {
  return {
    type: 'observation',
    tool_name: 'Read',
    tool_input: '{"file_path":"old.ts"}',
    tool_response: 'old contents',
    cwd: '',
    prompt_number: 1,
    toolUseId: 'tu-old',
    _persistentId: 7,
    _originalTimestamp: 1_600_000_000_000,
    ...overrides,
  } as PendingMessageWithId;
}

function makeSession(source: TransientRecoveryQueue): ActiveSession {
  const session = {
    sessionDbId: 1,
    contentSessionId: 'transient-session',
    memorySessionId: 'memory-session',
    project: 'project',
    platformSource: 'claude',
    userPrompt: 'prompt',
    abortController: new AbortController(),
    generatorPromise: null,
    lastPromptNumber: 1,
    startTime: Date.now(),
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    earliestPendingTimestamp: null,
    claimedMessageIds: [],
    conversationHistory: [],
    currentProvider: null,
    consecutiveRestarts: 0,
    consecutiveInvalidOutputs: 0,
    consecutiveContextOverflows: 0,
    lastGeneratorActivity: Date.now(),
    isTransientRecovery: true,
    transientMessageSource: source,
  } as ActiveSession;
  source.attachSession(session);
  return session;
}

describe('TransientRecoveryQueue', () => {
  it('iterates and confirms candidates with their original created_at_epoch', async () => {
    const queue = new TransientRecoveryQueue([candidate()]);
    const session = makeSession(queue);
    const seen: PendingMessageWithId[] = [];

    for await (const message of queue.getMessageIterator()) {
      seen.push(message);
      queue.confirmClaimedMessages();
    }

    expect(seen).toHaveLength(1);
    expect(seen[0]?._originalTimestamp).toBe(1_600_000_000_000);
    expect(session.claimedMessageIds).toEqual([]);
    expect(queue.remainingCount).toBe(0);
  });

  it('drops every unclaimed candidate on failure', () => {
    const queue = new TransientRecoveryQueue([candidate({ _persistentId: 8 }), candidate({ _persistentId: 9 })]);
    makeSession(queue);

    expect(queue.dropRemaining()).toBe(2);
    expect(queue.remainingCount).toBe(0);
  });

  it('keeps every unconfirmed iterator claim so a reset restores the whole batch', async () => {
    const queue = new TransientRecoveryQueue([
      candidate({ _persistentId: 10 }),
      candidate({ _persistentId: 11, _originalTimestamp: 1_700_000_000_000 }),
    ]);
    const session = makeSession(queue);
    const iterator = queue.getMessageIterator();
    await iterator.next();
    await iterator.next();

    expect(queue.getClaimedMessages().map((message) => message._persistentId)).toEqual([10, 11]);
    expect(session.earliestPendingTimestamp).toBe(1_600_000_000_000);
    expect(queue.resetProcessingToPending()).toBe(2);
    expect(queue.remainingCount).toBe(2);
    expect(session.claimedMessageIds).toEqual([]);
  });

  it('refuses claims when the runner guard says stop', () => {
    const queue = new TransientRecoveryQueue([candidate()], { canClaimNext: () => false });
    makeSession(queue);

    expect(queue.claimNextObservation(() => true)).toBeNull();
    expect(queue.remainingCount).toBe(1);
  });
});

describe('recycleObserverConversation for transient recovery', () => {
  it('resets the isolated queue instead of the live SessionManager buffer', async () => {
    const queue = new TransientRecoveryQueue([candidate()]);
    const session = makeSession(queue);
    const resetLive = mock(async () => 0);
    const sessionManager = { resetProcessingToPending: resetLive } as unknown as SessionManager;

    await recycleObserverConversation(session, sessionManager, undefined, 'budget', 'transient recovery');

    expect(resetLive).not.toHaveBeenCalled();
    expect(session.abortReason).toBe('overflow:recycle');
    expect(queue.remainingCount).toBe(1);
  });
});
