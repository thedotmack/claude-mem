import { describe, it, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { saveMemory } from '../../src/services/memory/save-memory.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import { withDefaultPlatformSource } from '../../src/shared/platform-source.js';
import {
  buildTimeline,
  hasContextMemory,
  prepareSummariesForTimeline,
  queryObservationsMulti,
  queryObservationsNewest,
  querySummariesMulti,
} from '../../src/services/context/ObservationCompiler.js';
import type { ContextConfig, Observation, SummaryTimelineItem } from '../../src/services/context/types.js';
import { renderContextFromRows } from '../../src/services/context/ContextBuilder.js';
import { loadContextConfig } from '../../src/services/context/ContextConfigLoader.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';

function createTestObservation(overrides: Partial<Observation> = {}): Observation {
  return {
    id: 1,
    memory_session_id: 'session-123',
    type: 'discovery',
    title: 'Test Observation',
    subtitle: null,
    narrative: 'A test narrative',
    facts: '["fact1"]',
    concepts: '["concept1"]',
    files_read: null,
    files_modified: null,
    discovery_tokens: 100,
    created_at: '2025-01-01T12:00:00.000Z',
    created_at_epoch: 1735732800000,
    ...overrides,
  };
}

function createTestSummaryTimelineItem(overrides: Partial<SummaryTimelineItem> = {}): SummaryTimelineItem {
  return {
    id: 1,
    memory_session_id: 'session-123',
    request: 'Test Request',
    investigated: 'Investigated things',
    learned: 'Learned things',
    completed: 'Completed things',
    next_steps: 'Next steps',
    created_at: '2025-01-01T12:00:00.000Z',
    created_at_epoch: 1735732800000,
    displayEpoch: 1735732800000,
    displayTime: '2025-01-01T12:00:00.000Z',
    shouldShowLink: false,
    ...overrides,
  };
}

function config(concept: string): ContextConfig {
  return {
    totalObservationCount: 20,
    fullObservationCount: 3,
    sessionCount: 20,
    showReadTokens: true,
    showWorkTokens: true,
    observationTypes: new Set(['discovery']),
    observationConcepts: new Set([concept]),
    fullObservationField: 'narrative',
    showLastSummary: true,
    showLastMessage: false,
    mainAgentOnly: true,
  };
}

describe('manual notes at SessionStart', () => {
  it('fills the window past private-only notes newer than a public observation', () => {
    const mode = ModeManager.getInstance();
    const oldMode = Reflect.get(mode, 'activeMode');
    const oldId = Reflect.get(mode, 'activeModeId');
    const store = new SessionStore(':memory:');
    const manager = { getSessionStore: () => store, getCloudSync: () => null } as unknown as DatabaseManager;
    try {
      mode.loadMode('code');
      const window = 3;
      const cfg = { ...loadContextConfig(), totalObservationCount: window, reinforcementAlpha: 0 };
      const visible = saveMemory(manager, 'notes', { text: 'A public note about the storage layout.' });
      store.db.run('UPDATE observations SET created_at_epoch = created_at_epoch - 60000 WHERE id = ?', [visible.id]);
      for (let index = 0; index <= window; index++) saveMemory(manager, 'notes', { text: `<private>secret ${index}</private>` });
      expect(queryObservationsMulti(store, ['notes'], cfg).map(row => row.id)).toEqual([visible.id]);
    } finally {
      store.close();
      Reflect.set(mode, 'activeMode', oldMode);
      Reflect.set(mode, 'activeModeId', oldId);
    }
  });

  it('strips before deriving the index title and keeps private content out of full narratives without rewriting saves', () => {
    const mode = ModeManager.getInstance();
    const oldMode = Reflect.get(mode, 'activeMode');
    const oldId = Reflect.get(mode, 'activeModeId');
    const store = new SessionStore(':memory:');
    const manager = { getSessionStore: () => store, getCloudSync: () => null } as unknown as DatabaseManager;
    try {
      mode.loadMode('code');
      const defaults = loadContextConfig();
      expect(defaults.fullObservationCount).toBe(5);
      expect(defaults.fullObservationField).toBe('facts');
      const hidden = `<private>${'hidden'.repeat(15)}</private>`;
      const publicText = 'Public decision about storage. ' + 'Visible details. '.repeat(4) + 'End of narrative.';
      const derived = saveMemory(manager, 'notes', { text: hidden + publicText });
      const explicit = saveMemory(manager, 'notes', {
        title: `Explicit title ${hidden}`, text: `Visible narrative ${hidden}with a public ending.`,
      });
      const privateNote = saveMemory(manager, 'notes', { text: hidden });
      saveMemory(manager, 'notes', { title: 'Private body only', text: `<private>hidden body</private>` });
      saveMemory(manager, 'notes', { title: hidden, text: 'Use the public body as the title.' });

      for (const fullObservationCount of [0, 5]) {
        const cfg = { ...defaults, fullObservationCount, fullObservationField: 'narrative' as const };
        const observations = queryObservationsMulti(store, ['notes'], cfg);
        expect(observations).toHaveLength(3);
        expect(observations.find(row => row.id === derived.id)?.title).toBe(publicText.slice(0, 60).trim() + '...');
        expect(observations.find(row => row.id === explicit.id)?.title).toBe('Explicit title');
        expect(JSON.stringify(observations)).not.toContain('hidden');
        for (const forHuman of [false, true]) {
          const { text } = renderContextFromRows({ observations, summaries: [] }, undefined, forHuman,
            { config: cfg, cwd: '/notes' });
          expect(text).toContain('Public decision');
          expect(text).toContain('Explicit title');
          expect(text).toContain('Use the public body');
          expect(text).not.toContain('hidden');
          expect(text).not.toContain('<private>');
          expect(text).not.toContain('Private body only');
          if (fullObservationCount) {
            expect(text).toContain('End of narrative.');
            expect(text).toContain('with a public ending.');
          }
        }
      }
      const raw = store.db.query('SELECT title, narrative FROM observations WHERE id = ?');
      expect(raw.get(derived.id)).toMatchObject({ title: hidden.slice(0, 60) + '...', narrative: hidden + publicText });
      expect(raw.get(explicit.id)).toMatchObject({ title: `Explicit title ${hidden}` });
      expect(raw.get(privateNote.id)).toMatchObject({ narrative: hidden });
    } finally {
      store.close();
      Reflect.set(mode, 'activeMode', oldMode);
      Reflect.set(mode, 'activeModeId', oldId);
    }
  });

  it('applies the type filter and gives only manual notes without concepts a concept exception', () => {
    const store = new SessionStore(':memory:');
    const manager = { getSessionStore: () => store, getCloudSync: () => null } as unknown as DatabaseManager;
    try {
      saveMemory(manager, 'notes', { text: 'Explicit note' });
      const session = store.getOrCreateManualSession('notes');
      store.storeObservation(session, 'notes', {
        type: 'discovery', title: 'Imported', subtitle: 'Imported memory (topic)', narrative: 'Bulk import',
        facts: [], concepts: ['memory-import', 'memory-type:topic'], files_read: [], files_modified: [],
      }, 0);
      const cfg = config('how-it-works');
      const titles = (settings: ContextConfig) => queryObservationsMulti(store, ['notes'], settings).map(row => row.title).sort();
      expect(titles({ ...cfg, observationTypes: new Set(['decision']) })).toEqual([]);
      expect(titles(cfg)).toEqual(['Explicit note']);
      expect(titles(config('memory-import'))).toEqual(['Explicit note', 'Imported']);
    } finally {
      store.close();
    }
  });

  it('renders notes under their source and project, respecting branch visibility and caller provenance', () => {
    const mode = ModeManager.getInstance();
    const oldMode = Reflect.get(mode, 'activeMode');
    const oldId = Reflect.get(mode, 'activeModeId');
    const store = new SessionStore(':memory:');
    const manager = { getSessionStore: () => store, getCloudSync: () => null } as unknown as DatabaseManager;
    const cfg = config('how-it-works');
    try {
      mode.loadMode('code');
      const save = (title: string, host?: string, metadata?: Record<string, unknown>, project = 'notes') =>
        saveMemory(manager, project, { title, text: `Decision for ${title}`, metadata: withDefaultPlatformSource(metadata, host) });
      const note = save('Codex note', ' Codex CLI ', { origin: 'review' });
      expect(hasContextMemory(store, ['notes'], 'codex')).toBe(true);
      expect(hasContextMemory(store, ['notes'], 'claude')).toBe(false);
      const observations = queryObservationsMulti(store, ['notes'], cfg, 'codex');
      expect(observations.map(row => row.id)).toEqual([note.id]);
      const rendered = renderContextFromRows({ observations, summaries: [] }, { platformSource: 'codex' },
        false, { config: cfg, cwd: '/notes' });
      expect(rendered.text).toContain('Codex note');
      expect(rendered.stats?.observation_count).toBe(1);

      save('Claude note');
      save('Antigravity note', 'agy');
      save('Overridden note', 'codex', { platformSource: 'Cursor CLI' });
      save('Other project', 'codex', undefined, 'elsewhere');
      const titles = (source?: string) => queryObservationsMulti(store, ['notes'], cfg, source).map(row => row.title).sort();
      expect(titles('codex')).toEqual(['Codex note']);
      expect(titles('claude')).toEqual(['Claude note']);
      expect(titles('antigravity-cli')).toEqual(['Antigravity note']);
      expect(titles('cursor')).toEqual(['Overridden note']);
      expect(titles()).toEqual(['Antigravity note', 'Claude note', 'Codex note', 'Overridden note']);
      const metadataFor = (title: string) => JSON.parse((store.db.query('SELECT metadata FROM observations WHERE title = ?')
        .get(title) as { metadata: string }).metadata);
      expect(metadataFor('Codex note')).toEqual({ origin: 'review', platformSource: 'codex' });
      expect(metadataFor('Overridden note')).toEqual({ platformSource: 'Cursor CLI' });

      const hidden = 'a'.repeat(40);
      store.db.run('UPDATE observations SET commit_sha = ? WHERE id = ?', [hidden, note.id]);
      expect(queryObservationsMulti(store, ['notes'], cfg, 'codex', {
        repoRoot: '/notes', branch: 'main', headSha: 'b'.repeat(40), hiddenCommitShas: [hidden],
      })).toEqual([]);
    } finally {
      store.close();
      Reflect.set(mode, 'activeMode', oldMode);
      Reflect.set(mode, 'activeModeId', oldId);
    }
  });
});

describe('buildTimeline', () => {
  it.each([
    ['combines both kinds', [{ id: 1, created_at_epoch: 1000 }], [{ id: 1, displayEpoch: 2000 }], ['observation:1', 'summary:1']],
    ['sorts chronologically', [{ id: 1, created_at_epoch: 3000 }, { id: 2, created_at_epoch: 1000 }], [{ id: 1, displayEpoch: 2000 }], ['observation:2', 'summary:1', 'observation:1']],
    ['keeps one turn in stored order', [{ id: 3, created_at_epoch: 1000 }, { id: 2, created_at_epoch: 1000 }, { id: 1, created_at_epoch: 1000 }], [{ id: 1, displayEpoch: 1000 }], ['observation:1', 'observation:2', 'observation:3', 'summary:1']],
    ['orders one turn by id when it arrives ranked', [{ id: 2, created_at_epoch: 1000 }, { id: 3, created_at_epoch: 1000 }, { id: 1, created_at_epoch: 1000 }], [{ id: 1, displayEpoch: 1000 }], ['observation:1', 'observation:2', 'observation:3', 'summary:1']],
    ['reverses the read order of server ids', [{ id: 'b', created_at_epoch: 1000 }, { id: 'c', created_at_epoch: 1000 }, { id: 'a', created_at_epoch: 1000 }], [], ['observation:a', 'observation:c', 'observation:b']],
    ['no observations', [], [{ id: 1, displayEpoch: 1000 }], ['summary:1']],
    ['no summaries', [{ id: 1, created_at_epoch: 1000 }], [], ['observation:1']],
    ['both empty', [], [], []],
    ['tags both kinds', [{}], [{}], ['observation:1', 'summary:1']],
    ['uses summary display epoch', [{ id: 1, created_at_epoch: 2000 }], [{ id: 1, created_at_epoch: 3000, displayEpoch: 1000 }], ['summary:1', 'observation:1']],
  ] as [string, Partial<Observation>[], Partial<SummaryTimelineItem>[], string[]][])('%s', (_, observations, summaries, expected) => {
    const timeline = buildTimeline(observations.map(createTestObservation), summaries.map(createTestSummaryTimelineItem));
    expect(timeline.map(item => `${item.type}:${item.data.id}`)).toEqual(expected);
    for (const item of timeline) {
      expect(item.data).toHaveProperty(item.type === 'observation' ? 'narrative' : 'request');
    }
  });
});

describe('timeline of every summary a project has', () => {
  // Newest first, as querySummariesMulti returns them; fewer than the session
  // count, so the oldest has no older summary to borrow a display time from.
  const summaries = [3, 2, 1].map(id => createTestSummaryTimelineItem({
    id, created_at_epoch: id * 1000, created_at: new Date(id * 1000).toISOString(),
  }));

  it('lists the oldest two summaries oldest first', () => {
    const timeline = buildTimeline([], prepareSummariesForTimeline(summaries, summaries));
    expect(timeline.map(item => `${item.type}:${item.data.id}`)).toEqual(['summary:1', 'summary:2', 'summary:3']);
  });

  it('places an observation of the oldest session before the summary that follows it', () => {
    const timeline = buildTimeline(
      [createTestObservation({ id: 7, created_at_epoch: 1500 })],
      prepareSummariesForTimeline(summaries.slice(0, 2), summaries),
    );
    expect(timeline.map(item => `${item.type}:${item.data.id}`)).toEqual(['summary:2', 'observation:7', 'summary:3']);
  });

  it('keeps an observation at the shared display time ahead of both summaries', () => {
    const timeline = buildTimeline(
      [createTestObservation({ id: 7, created_at_epoch: 1000 })],
      prepareSummariesForTimeline(summaries, summaries),
    );
    expect(timeline.map(item => `${item.type}:${item.data.id}`))
      .toEqual(['observation:7', 'summary:1', 'summary:2', 'summary:3']);
  });

  it('ends on the newest of two summaries stored at one time, with its details after it', () => {
    const mode = ModeManager.getInstance();
    const oldMode = Reflect.get(mode, 'activeMode');
    const oldId = Reflect.get(mode, 'activeModeId');
    const store = new SessionStore(':memory:');
    try {
      mode.loadMode('code');
      const sessionDbId = store.createSDKSession('content-same-time', 'same-time', 'prompt');
      store.ensureMemorySessionIdRegistered(sessionDbId, 'memory-same-time');
      const summary = (request: string, learned: string) => ({
        request, investigated: '', learned, completed: '', next_steps: '', notes: null,
      });
      store.storeSummary('memory-same-time', 'same-time', summary('OLDER_REQUEST', 'OLDER_DETAIL'), 1, 0, 1_700_000_000_000);
      store.storeSummary('memory-same-time', 'same-time', summary('NEWER_REQUEST', 'NEWER_DETAIL'), 2, 0, 1_700_000_000_000);
      const sessionConfig = { ...config('same-time'), sessionCount: 3, showLastSummary: true };
      const rows = querySummariesMulti(store, ['same-time'], sessionConfig);
      expect(rows.map(row => row.request)).toEqual(['NEWER_REQUEST', 'OLDER_REQUEST']);

      const timeline = buildTimeline([], prepareSummariesForTimeline(rows, rows));
      expect(timeline.map(item => (item.data as SummaryTimelineItem).request)).toEqual(['OLDER_REQUEST', 'NEWER_REQUEST']);

      for (const forHuman of [false, true]) {
        const { text } = renderContextFromRows({ observations: [], summaries: rows }, undefined, forHuman,
          { config: sessionConfig, cwd: '/same-time-fixture' });
        const older = text.indexOf('OLDER_REQUEST');
        const newer = text.indexOf('NEWER_REQUEST');
        const detail = text.indexOf('NEWER_DETAIL');
        expect({ forHuman, older: older >= 0, ordered: older < newer && newer < detail })
          .toEqual({ forHuman, older: true, ordered: true });
        expect(text).not.toContain('OLDER_DETAIL');
      }
    } finally {
      store.close();
      Reflect.set(mode, 'activeMode', oldMode);
      Reflect.set(mode, 'activeModeId', oldId);
    }
  });
});

describe('timeline of turns that stored several observations', () => {
  it('lists each turn oldest first, as the turns themselves are', () => {
    const store = new SessionStore(':memory:');
    try {
      const sessionDbId = store.createSDKSession('content-turns', 'turn-order', 'prompt');
      store.ensureMemorySessionIdRegistered(sessionDbId, 'memory-turns');
      const observation = (title: string) => ({
        type: 'discovery', title, subtitle: null, facts: [], narrative: title,
        concepts: ['turn-order'], files_read: [], files_modified: [],
      });
      // One observer response per turn; storeObservations stamps each turn once.
      const first = store.storeObservations('memory-turns', 'turn-order',
        [observation('read the config'), observation('found the bug'), observation('fixed the bug')], null, 1, 0, 1_700_000_000_000);
      const second = store.storeObservations('memory-turns', 'turn-order',
        [observation('wrote the test'), observation('ran the test')], null, 2, 0, 1_700_000_060_000);

      const rows = queryObservationsMulti(store, ['turn-order'], config('turn-order'));
      expect(buildTimeline(rows, []).map(item => item.data.id))
        .toEqual([...first.observationIds, ...second.observationIds]);
    } finally {
      store.close();
    }
  });
});

describe('timeline of a turn that reinforcement ranking selected', () => {
  it('lists the turn in stored order when one of its rows was confirmed again', () => {
    const store = new SessionStore(':memory:');
    try {
      const day = 86_400_000;
      const now = Date.now();
      const sessionDbId = store.createSDKSession('content-ranked', 'ranked-turn', 'prompt');
      store.ensureMemorySessionIdRegistered(sessionDbId, 'memory-ranked');
      const observation = (title: string) => ({
        type: 'discovery', title, subtitle: null, facts: [], narrative: title,
        concepts: ['ranked-turn'], files_read: [], files_modified: [],
      });
      store.storeObservation('memory-ranked', 'ranked-turn', observation('old 40d'), 1, 0, now - 40 * day);
      store.storeObservation('memory-ranked', 'ranked-turn', observation('old 30d'), 2, 0, now - 30 * day);
      const turn = store.storeObservations('memory-ranked', 'ranked-turn',
        [observation('read the config'), observation('found the bug'), observation('fixed the bug')], null, 3, 0, now - 2 * day);
      // The same session reports the middle row again a day later: the store reinforces it.
      store.storeObservation('memory-ranked', 'ranked-turn', observation('found the bug'), 4, 0, now - day);
      const today = store.storeObservation('memory-ranked', 'ranked-turn', observation('today'), 5, 0, now).id;

      // More candidates (6) than the window (4), so the ranked path runs and
      // puts the reinforced row ahead of the rest of its turn.
      const ranked = { ...config('ranked-turn'), totalObservationCount: 4, reinforcementAlpha: 1 };
      const rows = queryObservationsMulti(store, ['ranked-turn'], ranked);
      expect(rows.map(row => row.id)).toEqual([today, turn.observationIds[1], turn.observationIds[2], turn.observationIds[0]]);
      expect(buildTimeline(rows, []).map(item => item.data.id)).toEqual([...turn.observationIds, today]);
    } finally {
      store.close();
    }
  });
});

describe('context compiler platform scoping', () => {
  const contextConfig = config('platform-scope');

  function seed(
    store: SessionStore,
    input: {
      project: string;
      contentSessionId: string;
      memorySessionId: string;
      platformSource: string;
      title: string;
      summaryRequest: string;
      createdAtEpoch: number;
    },
  ): void {
    const sessionDbId = store.createSDKSession(
      input.contentSessionId,
      input.project,
      `${input.platformSource} prompt`,
      undefined,
      input.platformSource,
    );
    store.ensureMemorySessionIdRegistered(sessionDbId, input.memorySessionId);
    store.storeObservation(
      input.memorySessionId,
      input.project,
      {
        type: 'discovery',
        title: input.title,
        subtitle: null,
        facts: [],
        narrative: `${input.platformSource} context narrative`,
        concepts: ['platform-scope'],
        files_read: [],
        files_modified: [],
      },
      1,
      0,
      input.createdAtEpoch,
    );
    store.storeSummary(
      input.memorySessionId,
      input.project,
      {
        request: input.summaryRequest,
        investigated: 'investigated',
        learned: 'learned',
        completed: 'completed',
        next_steps: 'next',
        notes: null,
      },
      1,
      0,
      input.createdAtEpoch,
    );
  }

  it('filters observations, summaries, and project counts by platformSource when supplied', () => {
    const store = new SessionStore(':memory:');
    try {
      seed(store, {
        project: 'context-platform-project',
        contentSessionId: 'shared-context-id',
        memorySessionId: 'codex-context-memory',
        platformSource: 'codex',
        title: 'CODEX_CONTEXT_OBS',
        summaryRequest: 'CODEX_CONTEXT_SUMMARY',
        createdAtEpoch: 1_700_000_000_000,
      });
      seed(store, {
        project: 'context-platform-project',
        contentSessionId: 'shared-context-id',
        memorySessionId: 'claude-context-memory',
        platformSource: 'claude',
        title: 'CLAUDE_CONTEXT_OBS',
        summaryRequest: 'CLAUDE_CONTEXT_SUMMARY',
        createdAtEpoch: 1_700_000_001_000,
      });

      const codexObservations = queryObservationsMulti(store, ['context-platform-project'], contextConfig, 'codex');
      expect(codexObservations.map(obs => obs.title)).toEqual(['CODEX_CONTEXT_OBS']);
      expect(codexObservations[0].platform_source).toBe('codex');

      const codexSummaries = querySummariesMulti(store, ['context-platform-project'], contextConfig, 'codex');
      expect(codexSummaries.map(summary => summary.request)).toEqual(['CODEX_CONTEXT_SUMMARY']);
      expect(codexSummaries[0].platform_source).toBe('codex');

      expect(hasContextMemory(store, ['context-platform-project'], 'codex')).toBe(true);
      expect(hasContextMemory(store, ['context-platform-project'], 'claude')).toBe(true);
      expect(hasContextMemory(store, ['context-platform-project'])).toBe(true);
    } finally {
      store.close();
    }
  });

  it('applies platformSource across multi-project context queries', () => {
    const store = new SessionStore(':memory:');
    try {
      seed(store, {
        project: 'context-parent',
        contentSessionId: 'parent-codex',
        memorySessionId: 'parent-codex-memory',
        platformSource: 'codex',
        title: 'PARENT_CODEX_OBS',
        summaryRequest: 'PARENT_CODEX_SUMMARY',
        createdAtEpoch: 1_700_000_000_000,
      });
      seed(store, {
        project: 'context-worktree',
        contentSessionId: 'worktree-codex',
        memorySessionId: 'worktree-codex-memory',
        platformSource: 'codex',
        title: 'WORKTREE_CODEX_OBS',
        summaryRequest: 'WORKTREE_CODEX_SUMMARY',
        createdAtEpoch: 1_700_000_001_000,
      });
      seed(store, {
        project: 'context-worktree',
        contentSessionId: 'worktree-claude',
        memorySessionId: 'worktree-claude-memory',
        platformSource: 'claude',
        title: 'WORKTREE_CLAUDE_OBS',
        summaryRequest: 'WORKTREE_CLAUDE_SUMMARY',
        createdAtEpoch: 1_700_000_002_000,
      });

      const projects = ['context-parent', 'context-worktree'];
      expect(queryObservationsMulti(store, projects, contextConfig, 'codex').map(obs => obs.title)).toEqual([
        'WORKTREE_CODEX_OBS',
        'PARENT_CODEX_OBS',
      ]);
      expect(querySummariesMulti(store, projects, contextConfig, 'codex').map(summary => summary.request)).toEqual([
        'WORKTREE_CODEX_SUMMARY',
        'PARENT_CODEX_SUMMARY',
      ]);
    } finally {
      store.close();
    }
  });
});

describe('case-insensitive project retrieval (#3531)', () => {
  const contextConfig = config('case-scope');

  it('resolves rows stored under a mixed-case key when queried with a different case', () => {
    const store = new SessionStore(':memory:');
    try {
      // Machine A wrote the bucket as `PasteyPal` (mixed case). Machine B, whose
      // directory name differs only in case, now derives `pasteypal` and must
      // still reach those rows.
      const sessionDbId = store.createSDKSession('content-3531', 'PasteyPal', 'prompt');
      store.ensureMemorySessionIdRegistered(sessionDbId, 'mem-3531');
      store.storeObservation(
        'mem-3531',
        'PasteyPal',
        {
          type: 'discovery',
          title: 'CASE_OBS',
          subtitle: null,
          facts: [],
          narrative: 'case narrative',
          concepts: ['case-scope'],
          files_read: [],
          files_modified: [],
        },
        1,
        0,
        1_700_000_000_000,
      );
      store.storeSummary(
        'mem-3531',
        'PasteyPal',
        {
          request: 'CASE_SUMMARY',
          investigated: 'investigated',
          learned: 'learned',
          completed: 'completed',
          next_steps: 'next',
          notes: null,
        },
        1,
        0,
        1_700_000_000_000,
      );

      expect(queryObservationsMulti(store, ['pasteypal'], contextConfig).map(o => o.title)).toEqual(['CASE_OBS']);
      expect(querySummariesMulti(store, ['pasteypal'], contextConfig).map(s => s.request)).toEqual(['CASE_SUMMARY']);
      expect(hasContextMemory(store, ['pasteypal'])).toBe(true);
    } finally {
      store.close();
    }
  });
});

describe('concept exact-match injection (#3379)', () => {
  const contextConfig = config('gotcha');

  it('excludes a row whose stored concept carries a "keyword: description" prefix', () => {
    // The injection query matches concepts exactly (`WHERE value IN (...)`).
    // A row stored as "gotcha: x" must NOT match — this is the #3379 defect
    // that the parser normalization and the v49 backfill remove at the write
    // side; the query itself intentionally stays exact-match.
    const db = new Database(':memory:');
    try {
      const store = new SessionStore(db);
      const sessionDbId = store.createSDKSession('content-3379', 'concept-project', 'prompt');
      store.ensureMemorySessionIdRegistered(sessionDbId, 'mem-3379');
      // Insert directly: the fresh store is already past v49, so this mimics
      // a malformed row written before the migration existed.
      db.prepare(`
        INSERT INTO observations (memory_session_id, project, type, title, concepts, created_at, created_at_epoch)
        VALUES ('mem-3379', 'concept-project', 'discovery', 'MALFORMED_CONCEPT_OBS', '["gotcha: x"]', ?, ?)
      `).run(new Date().toISOString(), 1_700_000_000_000);

      expect(queryObservationsMulti(store, ['concept-project'], contextConfig)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('skips a row whose concepts value is not valid JSON and still returns the other rows', () => {
    const db = new Database(':memory:');
    try {
      const store = new SessionStore(db);
      const sessionDbId = store.createSDKSession('content-bad-json', 'concept-project', 'prompt');
      store.ensureMemorySessionIdRegistered(sessionDbId, 'mem-bad-json');
      const insert = db.prepare(`
        INSERT INTO observations (memory_session_id, project, type, title, concepts, created_at, created_at_epoch)
        VALUES ('mem-bad-json', 'concept-project', 'discovery', ?, ?, ?, ?)
      `);
      insert.run('GOOD_OBS', '["gotcha"]', new Date().toISOString(), 1_700_000_000_000);
      insert.run('BAD_JSON_OBS', 'gotcha, [unterminated', new Date().toISOString(), 1_700_000_100_000);

      expect(queryObservationsMulti(store, ['concept-project'], contextConfig).map(obs => obs.title)).toEqual(['GOOD_OBS']);
      expect(queryObservationsNewest(store, contextConfig, { limit: 10 }).map(obs => obs.title)).toEqual(['GOOD_OBS']);
    } finally {
      db.close();
    }
  });
});

describe('queryObservationsNewest house feed', () => {
  const contextConfig = config('platform-scope');

  it('returns newest rows across projects when no project filter is passed', () => {
    const store = new SessionStore(':memory:');
    try {
      const seat = store.createSDKSession('seat-content', 'cmem_work_thin', 'seat', undefined, 'grok-bot');
      store.ensureMemorySessionIdRegistered(seat, 'seat-mem');
      store.storeObservation('seat-mem', 'cmem_work_thin', {
        type: 'discovery',
        title: 'SEAT_ONLY',
        subtitle: null,
        facts: [],
        narrative: 'thin diary',
        concepts: ['platform-scope'],
        files_read: [],
        files_modified: [],
      }, 1, 0, 1_700_000_000_000);

      const house = store.createSDKSession('house-content', 'claude-mem', 'house', undefined, 'claude');
      store.ensureMemorySessionIdRegistered(house, 'house-mem');
      store.storeObservation('house-mem', 'claude-mem', {
        type: 'discovery',
        title: 'HOUSE_NEWEST',
        subtitle: null,
        facts: [],
        narrative: 'house feed',
        concepts: ['platform-scope'],
        files_read: [],
        files_modified: [],
      }, 1, 0, 1_700_000_100_000);

      const scoped = queryObservationsNewest(store, contextConfig, {
        limit: 10,
        projects: ['cmem_work_thin'],
      });
      expect(scoped.map(obs => obs.title)).toEqual(['SEAT_ONLY']);

      const houseFeed = queryObservationsNewest(store, contextConfig, { limit: 10 });
      expect(houseFeed.map(obs => obs.title)).toEqual(['HOUSE_NEWEST', 'SEAT_ONLY']);
    } finally {
      store.close();
    }
  });
});

describe('context compiler main-agent-only injection filtering', () => {
  const baseConfig = config('agent-scope');

  function seedObs(
    store: SessionStore,
    input: {
      project: string;
      contentSessionId: string;
      memorySessionId: string;
      title: string;
      agentId: string | null;
      agentType: string | null;
      createdAtEpoch: number;
    },
  ): void {
    const sessionDbId = store.createSDKSession(
      input.contentSessionId,
      input.project,
      'prompt',
      undefined,
      'claude',
    );
    store.ensureMemorySessionIdRegistered(sessionDbId, input.memorySessionId);
    store.storeObservation(
      input.memorySessionId,
      input.project,
      {
        type: 'discovery',
        title: input.title,
        subtitle: null,
        facts: [],
        narrative: 'agent scope narrative',
        concepts: ['agent-scope'],
        files_read: [],
        files_modified: [],
        agent_id: input.agentId,
        agent_type: input.agentType,
      },
      1,
      0,
      input.createdAtEpoch,
    );
  }

  function seedMix(store: SessionStore, project: string): void {
    seedObs(store, {
      project,
      contentSessionId: 'main-session',
      memorySessionId: 'main-memory',
      title: 'MAIN_OBS',
      agentId: null,
      agentType: null,
      createdAtEpoch: 1_700_000_000_000,
    });
    // A Claude Code subagent: the hook sends both agent_id and agent_type.
    seedObs(store, {
      project,
      contentSessionId: 'sub-session',
      memorySessionId: 'sub-memory',
      title: 'SUB_OBS',
      agentId: 'agent-42',
      agentType: 'Explore',
      createdAtEpoch: 1_700_000_001_000,
    });
  }

  it('keeps main-agent rows that carry only one agent field', () => {
    const store = new SessionStore(':memory:');
    try {
      seedMix(store, 'agent-scope-project');
      // Transcript-watch ingestion stamps agent_id alone on main-agent rows
      // (a Grok Bot seat id). Filtering on agent_id alone would make
      // session_start_context return nothing for those seats.
      seedObs(store, {
        project: 'agent-scope-project',
        contentSessionId: 'grok-seat-session',
        memorySessionId: 'grok-seat-memory',
        title: 'GROK_SEAT_OBS',
        agentId: 'grok-seat-7',
        agentType: null,
        createdAtEpoch: 1_700_000_002_000,
      });
      // `claude --agent reviewer` runs a main thread that carries agent_type alone.
      seedObs(store, {
        project: 'agent-scope-project',
        contentSessionId: 'agent-main-session',
        memorySessionId: 'agent-main-memory',
        title: 'AGENT_MAIN_OBS',
        agentId: null,
        agentType: 'reviewer',
        createdAtEpoch: 1_700_000_003_000,
      });

      const observations = queryObservationsMulti(store, ['agent-scope-project'], baseConfig);
      expect(observations.map(obs => obs.title)).toEqual(['AGENT_MAIN_OBS', 'GROK_SEAT_OBS', 'MAIN_OBS']);
    } finally {
      store.close();
    }
  });

  it('excludes subagent observations from the injection window when mainAgentOnly is true (default)', () => {
    const store = new SessionStore(':memory:');
    try {
      seedMix(store, 'agent-scope-project');

      const observations = queryObservationsMulti(store, ['agent-scope-project'], baseConfig);
      expect(observations.map(obs => obs.title)).toEqual(['MAIN_OBS']);
    } finally {
      store.close();
    }
  });

  it('keeps subagent observations on a project-scoped newest query', () => {
    const store = new SessionStore(':memory:');
    try {
      seedMix(store, 'agent-scope-project');

      const observations = queryObservationsNewest(store, baseConfig, {
        limit: 20,
        projects: ['agent-scope-project'],
        includeManualSaves: true,
      });
      expect(observations.map(obs => obs.title).sort()).toEqual(['MAIN_OBS', 'SUB_OBS']);
    } finally {
      store.close();
    }
  });

  it('includes subagent observations when mainAgentOnly is false (backward compat) and recognizes a subagent-only project as nonempty', () => {
    const store = new SessionStore(':memory:');
    try {
      seedMix(store, 'agent-scope-project');

      const observations = queryObservationsMulti(
        store,
        ['agent-scope-project'],
        { ...baseConfig, mainAgentOnly: false },
      );
      expect(observations.map(obs => obs.title).sort()).toEqual(['MAIN_OBS', 'SUB_OBS']);

      // The welcome hint checks whether anything was stored in the project.
      store.db.run("DELETE FROM observations WHERE title = 'MAIN_OBS'");
      expect(hasContextMemory(store, ['agent-scope-project'])).toBe(true);
    } finally {
      store.close();
    }
  });
});
