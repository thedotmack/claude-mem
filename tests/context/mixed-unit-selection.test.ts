import { describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { queryObservationsNewest, querySummariesMulti } from '../../src/services/context/ObservationCompiler.js';
import type { ContextConfig } from '../../src/services/context/types.js';

const config: ContextConfig = {
  totalObservationCount: 2, fullObservationCount: 0, sessionCount: 1,
  showReadTokens: false, showWorkTokens: false,
  observationTypes: new Set(['discovery']),
  observationConcepts: new Set(['how-it-works']), fullObservationField: 'narrative',
  showLastSummary: true, showLastMessage: false, mainAgentOnly: false,
};
const olderMs = Date.UTC(2025, 0, 1);
const newerMs = Date.UTC(2026, 0, 1);

function seed(store: SessionStore, title: string, project: string, millis: number, seconds = false, platform = 'claude') {
  const memory = `memory-${title}`;
  const session = store.createSDKSession(`content-${title}`, project, 'prompt', undefined, platform);
  store.ensureMemorySessionIdRegistered(session, memory);
  const observation = store.storeObservation(memory, project, {
    type: 'discovery', title, subtitle: null, facts: [], narrative: title,
    concepts: ['how-it-works'], files_read: [], files_modified: [],
  }, 1, 0, millis).id;
  const summary = store.storeSummary(memory, project, {
    request: title, investigated: 'investigated', learned: 'learned', completed: 'completed',
    next_steps: 'next steps', notes: null,
  }, 1, 0, millis).id;
  if (seconds) {
    // Reproduce historical storage while retaining the correct ISO date.
    store.db.run('UPDATE observations SET created_at_epoch = ? WHERE id = ?', [millis / 1000, observation]);
    store.db.run('UPDATE session_summaries SET created_at_epoch = ? WHERE id = ?', [millis / 1000, summary]);
  }
  return { observation, summary };
}

describe('context selection with historical seconds epochs', () => {
  it('selects the newest observations and summaries before applying each project window', () => {
    const store = new SessionStore(':memory:');
    try {
      seed(store, 'old', 'app', olderMs);
      const newer = seed(store, 'newer', 'app', newerMs, true);
      const latest = seed(store, 'latest', 'app', newerMs + 1000);
      const observations = queryObservationsNewest(store, config, { projects: ['app'], limit: 2 });
      expect(observations.map(row => row.id)).toEqual([latest.observation, newer.observation]);
      expect(observations.map(row => row.created_at_epoch)).toEqual([newerMs + 1000, newerMs]);
      const summaries = querySummariesMulti(store, ['app'], config);
      expect(summaries.map(row => row.id)).toEqual([latest.summary, newer.summary]);
      expect(summaries.map(row => row.created_at_epoch)).toEqual([newerMs + 1000, newerMs]);
      expect(store.db.query('SELECT created_at_epoch FROM observations WHERE id = ?').get(newer.observation))
        .toEqual({ created_at_epoch: newerMs / 1000 });
      expect(store.db.query('SELECT created_at_epoch FROM session_summaries WHERE id = ?').get(newer.summary))
        .toEqual({ created_at_epoch: newerMs / 1000 });
    } finally { store.close(); }
  });

  it('uses normalized recency for the house-wide feed and adopted keys without duplicates', () => {
    const store = new SessionStore(':memory:');
    try {
      seed(store, 'old', 'app', olderMs);
      const newer = seed(store, 'newer', 'old-app', newerMs, true);
      store.db.run("UPDATE observations SET merged_into_project = 'app' WHERE project = 'old-app'");
      store.db.run("UPDATE session_summaries SET merged_into_project = 'app' WHERE project = 'old-app'");
      expect(queryObservationsNewest(store, config, { limit: 1 }).map(row => row.id)).toEqual([newer.observation]);
      const projects = ['APP', 'old-app'];
      expect(queryObservationsNewest(store, config, { projects, limit: 2 }).map(row => row.title)).toEqual(['newer', 'old']);
      expect(querySummariesMulti(store, projects, config).map(row => row.request)).toEqual(['newer', 'old']);
    } finally { store.close(); }
  });

  it('breaks equal instants by stored id across timestamp units', () => {
    const store = new SessionStore(':memory:');
    try {
      seed(store, 'milliseconds', 'app', newerMs);
      const last = seed(store, 'seconds', 'app', newerMs, true);
      for (const projects of [undefined, ['app']]) {
        expect(queryObservationsNewest(store, config, { projects, limit: 1 }).map(row => row.id)).toEqual([last.observation]);
      }
      expect(querySummariesMulti(store, ['app'], { ...config, sessionCount: 0 }).map(row => row.id)).toEqual([last.summary]);
    } finally { store.close(); }
  });

  it('keeps the same newest record across project batches in either input order', () => {
    const store = new SessionStore(':memory:');
    try {
      seed(store, 'old', 'old-app', olderMs);
      const newer = seed(store, 'newer', 'new-app', newerMs, true);
      seed(store, 'unrelated', 'other', newerMs + 1000);
      const projects = ['old-app', ...Array.from({ length: 249 }, (_, i) => `empty-${i}`), 'new-app'];
      for (const scope of [projects, [...projects].reverse()]) {
        expect(queryObservationsNewest(store, config, { projects: scope, limit: 1 }).map(row => row.id)).toEqual([newer.observation]);
        expect(querySummariesMulti(store, scope, { ...config, sessionCount: 0 }).map(row => row.id)).toEqual([newer.summary]);
      }
    } finally { store.close(); }
  });

  it('retains mode and platform filters when selecting from both timestamp ranges', () => {
    const store = new SessionStore(':memory:');
    try {
      seed(store, 'old', 'app', olderMs);
      const newer = seed(store, 'newer', 'app', newerMs, true);
      seed(store, 'other-platform', 'app', newerMs + 1000, true, 'codex');
      const excluded = seed(store, 'other-concept', 'app', newerMs + 2000, true);
      store.db.run("UPDATE observations SET concepts = '[\"unrelated\"]' WHERE id = ?", [excluded.observation]);
      expect(queryObservationsNewest(store, config, { projects: ['app'], platformSource: 'claude', limit: 1 }).map(row => row.id))
        .toEqual([newer.observation]);
      expect(querySummariesMulti(store, ['app'], { ...config, sessionCount: 0 }, 'codex').map(row => row.request))
        .toEqual(['other-platform']);
    } finally { store.close(); }
  });
});
