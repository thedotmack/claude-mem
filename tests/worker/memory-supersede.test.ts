import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { DecisionHttpError } from '../../src/services/decision/DecisionProvider.js';
import { logger } from '../../src/utils/logger.js';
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
  const store = {
    findSupersedeCandidates: lookup, markObservationSuperseded: mock(() => true),
    watchReconfirmations: () => ({ has: () => false, stop: () => {} }),
  };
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
      project: batch.project, branch: observation.branch, isSubagent: false, maxId: 10, excludeId: 10,
      maxCreatedAtEpoch: batch.createdAtEpoch, filesModified: observation.files_modified,
      title: observation.title, limit: 3,
    });
    expect(provider.scoreBinary).not.toHaveBeenCalled();
  });
});

describe('memory supersession with SQLite', () => {
  let store: SessionStore;
  const captureWarnings = () => spyOn(logger, 'warn').mockImplementation(() => {});
  let warn: ReturnType<typeof captureWarnings>;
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
    warn = captureWarnings();
    changes = [];
    unsubscribe = onContextInvalidation(change => changes.push(change));
  });

  afterEach(() => {
    warn.mockRestore();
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

  it('accepts a threshold written as a plain number in settings.json', async () => {
    const scoreBinary = mock(async () => ({ [old]: 0.85, [weak]: 0.849 }));
    await supersedeMemories(
      store, fresh, { ...enabled, CLAUDE_MEM_MEMORY_SUPERSEDE_THRESHOLD: 0.85 as unknown as string }, { scoreBinary },
    );
    expect(warn).not.toHaveBeenCalled();
    expect(store.getObservationById(old)?.superseded_by).toBe(fresh.observationIds[0]);
    expect(store.getObservationById(weak)?.superseded_by).toBeNull();
  });

  it('keeps a decision that was recorded again while its score was pending', async () => {
    const scoreBinary = mock(async () => {
      const again = store.storeObservations('memory', batch.project, [{ ...observation, title: 'Cache uses Memcached' }], null);
      expect(again.observationIds).toEqual([old]);
      return { [old]: 1, [weak]: 1 };
    });
    await supersedeMemories(store, fresh, enabled, { scoreBinary });
    expect(store.getObservationById(old)?.superseded_by).toBeNull();
    expect(store.getObservationById(weak)?.superseded_by).toBe(fresh.observationIds[0]);
  });

  it('never scores or supersedes manual memories and security observations', async () => {
    const branch = 'protected';
    const save = (session: string, type: string, title: string) =>
      store.storeObservation(session, batch.project, {
        ...observation, type, title, branch, narrative: title,
      }, 1, 0, batch.createdAtEpoch).id;
    const protectedIds = [
      save(store.getOrCreateManualSession(batch.project), 'decision', 'Manual rule'),
      save('memory', 'security_alert', 'Security alert'),
      save('memory', 'security_note', 'Security note'),
    ];
    const id = save('memory', 'decision', 'Updated rule');
    expect(store.findSupersedeCandidates({
      project: batch.project, branch, excludeId: id, maxId: id, maxCreatedAtEpoch: batch.createdAtEpoch, limit: 5,
    })).toEqual([]);
    const scoreBinary = mock(async () => ({}));
    await supersedeMemories(store, {
      ...batch, observations: [{ ...observation, branch }], observationIds: [id], insertedObservationIds: [id],
    }, enabled, { scoreBinary });
    expect(scoreBinary).not.toHaveBeenCalled();
    for (const older of protectedIds) {
      expect(store.markObservationSuperseded(older, id)).toBe(false);
      expect(store.getObservationById(older)?.superseded_by).toBeNull();
    }
  });

  it('distinguishes an invalid endpoint from a key refused before dispatch', async () => {
    const config = {
      ...enabled, CLAUDE_MEM_DECISION_PROVIDER: 'local', CLAUDE_MEM_DECISION_MODEL: 'test',
      CLAUDE_MEM_DECISION_API_KEY: 'cm_pro_test_only_value',
    };
    await supersedeMemories(store, fresh, { ...config, CLAUDE_MEM_DECISION_BASE_URL: 'invalid' });
    await supersedeMemories(store, fresh, { ...config, CLAUDE_MEM_DECISION_BASE_URL: 'https://example.invalid' });
    expect(warn.mock.calls).toEqual([
      ['SDK', expect.stringContaining('base URL is invalid'), { reason: 'bad_url' }],
      ['SDK', expect.stringContaining('key cannot be sent'), { reason: 'rejected_key' }],
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(config.CLAUDE_MEM_DECISION_API_KEY);
  });

  for (const [error, status, reason] of [
    [new DecisionHttpError(401), 401, 'rejected_key'],
    [new Error('Jev answered 403: private body'), 403, 'rejected_key'],
    [new DecisionHttpError(503), 503, 'http_error'],
    [new Error('Drex answered 429: private body timeout'), 429, 'http_error'],
  ] as const) {
    it(`reports HTTP ${status} without the response body`, async () => {
      await supersedeMemories(store, fresh, enabled, { scoreBinary: async () => { throw error; } });
      expect(warn.mock.calls).toEqual([['SDK', expect.stringContaining(`HTTP ${status}`), { reason, status }]]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private body');
    });
  }

  it('never logs raw error text or credentials on unexpected provider errors', async () => {
    const netErr = Object.assign(new TypeError('fetch failed opaque-secret Bearer other-secret'), { code: 'ECONNREFUSED' });
    await supersedeMemories(store, fresh, { ...enabled, CLAUDE_MEM_DECISION_PROVIDER: 'jev' }, {
      scoreBinary: async () => { throw netErr; },
    });
    expect(warn.mock.calls).toEqual([['SDK', expect.stringContaining('TypeError ECONNREFUSED'), { reason: 'provider_error' }]]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('fetch failed');
  });

  it('strips <private> blocks from non-manual observations before sending them to the scorer', async () => {
    const tOld = batch.createdAtEpoch - 2000;
    const tNew = batch.createdAtEpoch - 1000;
    const priorWithPrivate = store.storeObservation('memory', batch.project, {
      type: 'decision', title: 'Keep <private>hidden-old</private> cache', subtitle: 'old',
      facts: ['fact <private>hidden-fact</private>'], narrative: 'body', concepts: [],
      files_read: [], files_modified: ['priv.ts'], branch: 'priv-branch',
    }, 1, 0, tOld).id;
    const replacement = {
      type: 'decision', title: 'Replace <private>hidden-new</private> cache', subtitle: 'new',
      facts: [], narrative: 'new body', concepts: [], files_read: [], files_modified: ['priv.ts'], branch: 'priv-branch',
    };
    const nextId = store.storeObservation('memory', batch.project, replacement, 2, 0, tNew).id;
    const sent: unknown[] = [];
    await supersedeMemories(store, {
      project: batch.project, observations: [replacement], observationIds: [nextId],
      insertedObservationIds: [nextId], createdAtEpoch: tNew,
    }, enabled, {
      scoreBinary: async (state, items) => {
        sent.push({ state, items });
        return { [priorWithPrivate]: 0 };
      },
    });
    expect(sent).toHaveLength(1);
    const payload = JSON.stringify(sent);
    expect(payload).toContain('Keep');
    expect(payload).not.toContain('hidden-old');
    expect(payload).not.toContain('hidden-fact');
    expect(payload).not.toContain('hidden-new');
  });

  for (const name of ['TimeoutError', 'AbortError']) {
    it(`reports ${name} as a timeout`, async () => {
      await supersedeMemories(store, fresh, enabled, {
        scoreBinary: async () => { throw new DOMException('cancelled', name); },
      });
      expect(warn.mock.calls).toEqual([['SDK', expect.stringContaining('timed out'), { reason: 'timeout' }]]);
    });
  }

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
    expect(warn.mock.calls).toEqual([['SDK', expect.stringContaining('timed out'), { reason: 'timeout' }]]);
    finish({ [old]: 1 });
    await pending;
    expect(store.getObservationById(old)?.superseded_by).toBeNull();
    expect(changes).toEqual([]);
  });
});
