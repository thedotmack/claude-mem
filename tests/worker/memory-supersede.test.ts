import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { supersedeMemories } from '../../src/services/worker/memory-supersede.js';
import { onContextInvalidation, type ContextInvalidation } from '../../src/shared/context-invalidation.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

const enabled = { CLAUDE_MEM_MEMORY_SUPERSEDE: 'true' };
const observation = {
  type: 'decision', title: 'Cache uses Redis', subtitle: null, facts: [], narrative: null,
  concepts: [], files_read: [], files_modified: ['src/cache.ts'], branch: 'main',
};
const batch = {
  observations: [observation], observationIds: [10], insertedObservationIds: [10],
  createdAtEpoch: Date.now(), project: 'cache',
};

describe('post-confirmation memory supersession', () => {
  const lookup = mock(() => []);
  const store = { findSupersedeCandidates: lookup, markObservationSuperseded: mock(() => true) };
  const provider = { scoreBinary: mock(async () => ({})) };

  beforeEach(() => {
    lookup.mockClear();
    provider.scoreBinary.mockClear();
  });

  it('requires opt-in, a configured provider, and positive evidence of an insert', async () => {
    await supersedeMemories(store, batch, {}, provider);
    await supersedeMemories(store, batch, enabled, null);
    await supersedeMemories(store, { ...batch, insertedObservationIds: undefined }, enabled, provider);
    await supersedeMemories(store, { ...batch, insertedObservationIds: [] }, enabled, provider);
    expect(lookup).not.toHaveBeenCalled();
    expect(provider.scoreBinary).not.toHaveBeenCalled();
  });

  it('checks only high-signal inserts once, ignoring reused and repeated ids', async () => {
    await supersedeMemories(store, {
      ...batch, observations: [observation, { ...observation, type: 'discovery' }, observation, observation],
      observationIds: [3, 9, 10, 10], insertedObservationIds: [9, 10],
    }, { ...enabled, CLAUDE_MEM_MEMORY_SUPERSEDE_MAX_CANDIDATES: '3' }, provider);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith({
      project: batch.project, branch: observation.branch, maxId: 10, excludeId: 10,
      maxCreatedAtEpoch: batch.createdAtEpoch, filesModified: observation.files_modified,
      title: observation.title, limit: 3,
    });
    expect(provider.scoreBinary).not.toHaveBeenCalled();
  });
});

describe('memory supersession with SQLite', () => {
  let store: SessionStore;
  let restore: () => void;
  let unsubscribe: () => void;
  let changes: ContextInvalidation[];
  let fresh: typeof batch;
  let old: number;
  let weak: number;
  let otherBranch: number;

  beforeEach(() => {
    const settings = spyOn(SettingsDefaultsManager, 'loadFromFile')
      .mockImplementation(() => SettingsDefaultsManager.getAllDefaults());
    restore = () => settings.mockRestore();
    store = new SessionStore(':memory:');
    const session = store.createSDKSession('cache-session', batch.project, 'cache');
    store.ensureMemorySessionIdRegistered(session, 'memory');
    const save = (title: string, branch = 'main', epoch = batch.createdAtEpoch - 1000) =>
      store.storeObservation('memory', batch.project, { ...observation, title, branch }, 1, 0, epoch).id;
    old = save('Cache uses Memcached');
    weak = save('Cache expires in one hour');
    otherBranch = save('Cache uses SQLite', 'release');
    const id = save(observation.title, 'main', batch.createdAtEpoch);
    fresh = { ...batch, observationIds: [id], insertedObservationIds: [id] };
    changes = [];
    unsubscribe = onContextInvalidation(change => changes.push(change));
  });

  afterEach(() => {
    unsubscribe();
    store.close();
    restore();
  });

  it('scores only the same branch and invalidates context on an inclusive threshold match', async () => {
    const scoreBinary = mock(async () => ({ [old]: 0.85, [weak]: 0.849, [otherBranch]: 1 }));
    await supersedeMemories(store, fresh, { ...enabled, CLAUDE_MEM_MEMORY_SUPERSEDE_THRESHOLD: '0.85' }, { scoreBinary });
    expect(scoreBinary).toHaveBeenCalledTimes(1);
    expect(scoreBinary.mock.calls[0][1].map(item => item.id).sort()).toEqual([String(old), String(weak)].sort());
    expect(store.getObservationById(old)?.superseded_by).toBe(fresh.observationIds[0]);
    expect(store.getObservationById(weak)?.superseded_by).toBeNull();
    expect(store.getObservationById(otherBranch)?.superseded_by).toBeNull();
    expect(changes).toEqual([expect.objectContaining({ scope: { projects: [batch.project] }, kind: 'removal' })]);
  });

  it('keeps private manual content out of provider requests', async () => {
    const lookup = () => [old, weak].map(id => ({
      ...store.getObservationById(id)!, memory_session_id: 'manual-note',
      narrative: (id === old ? 'Public rule' : '') + '<private>hidden</private>',
      text: 'hidden copy',
    }));
    const scoreBinary = mock(async () => ({}));
    await supersedeMemories({ findSupersedeCandidates: lookup, markObservationSuperseded: () => false },
      fresh, enabled, { scoreBinary });
    const request = JSON.stringify(scoreBinary.mock.calls);
    expect(request).toContain('Public rule');
    expect(request).not.toContain('hidden');
    expect(scoreBinary.mock.calls[0][1]).toHaveLength(1);
  });

  it('never retries a failed request or applies invalid probabilities', async () => {
    const scoreBinary = mock(async () => { throw new Error('unavailable'); });
    await supersedeMemories(store, fresh, enabled, { scoreBinary });
    await supersedeMemories(store, fresh, enabled, { scoreBinary: async () => ({ [old]: 2, [weak]: NaN }) });
    expect(scoreBinary).toHaveBeenCalledTimes(1);
    expect(store.getObservationById(old)?.superseded_by).toBeNull();
    expect(changes).toEqual([]);
  });

  it('aborts on timeout and ignores a late answer even if cancellation is unsupported', async () => {
    let finish!: (scores: Record<string, number>) => void;
    const pending = new Promise<Record<string, number>>(resolve => { finish = resolve; });
    const scoreBinary = mock(() => pending);
    await supersedeMemories(store, fresh, { ...enabled, CLAUDE_MEM_DECISION_TIMEOUT_MS: '10' }, { scoreBinary });
    expect(scoreBinary).toHaveBeenCalledTimes(1);
    expect(scoreBinary.mock.calls[0][2].signal.aborted).toBe(true);
    finish({ [old]: 1 });
    await pending;
    expect(store.getObservationById(old)?.superseded_by).toBeNull();
    expect(changes).toEqual([]);
  });
});
