// Branch-scoped memory (#1246, #2038): the start-of-session block leaves out
// what was learned on another branch's unmerged commits, and its cache is
// keyed on the branch the hook read.
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { queryObservationsMulti, querySummariesMulti } from '../../src/services/context/ObservationCompiler.js';
import type { ContextConfig } from '../../src/services/context/types.js';
import type { BranchScope } from '../../src/services/git/branch-visibility.js';
import { contextCacheKeys, contextCacheVariantId, isValidCachedBranchHead } from '../../src/shared/context-cache.js';
import { branchHeadQuery, parseBranchHead } from '../../src/utils/git-head.js';

const HIDDEN = 'a'.repeat(40);
const VISIBLE = 'b'.repeat(40);
const HEAD = 'c'.repeat(40);

const config: ContextConfig = {
  totalObservationCount: 20,
  fullObservationCount: 3,
  sessionCount: 20,
  showReadTokens: false,
  showWorkTokens: false,
  observationTypes: new Set(['discovery']),
  observationConcepts: new Set(['how-it-works']),
  fullObservationField: 'narrative',
  showLastSummary: true,
  showLastMessage: false,
  mainAgentOnly: true,
};

const scope: BranchScope = { repoRoot: '/repo', branch: 'main', headSha: HEAD, hiddenCommitShas: [HIDDEN] };

function obs(title: string, commit_sha?: string) {
  return {
    type: 'discovery', title, subtitle: null, facts: [] as string[], narrative: `${title} narrative`,
    concepts: ['how-it-works'], files_read: [] as string[], files_modified: [] as string[],
    ...(commit_sha ? { branch: commit_sha === HIDDEN ? 'feature' : 'main', commit_sha } : {}),
  };
}
const summary = (request: string) => ({
  request, investigated: 'i', learned: 'l', completed: 'c', next_steps: 'n', notes: null,
});

describe('start-of-session reads with a branch scope', () => {
  let store: SessionStore;
  beforeEach(() => {
    store = new SessionStore(':memory:');
    const turns: Array<[string, string | undefined]> = [['on feature', HIDDEN], ['on main', VISIBLE], ['unstamped', undefined]];
    turns.forEach(([title, sha], index) => {
      const mem = `mem-${index}`;
      const id = store.createSDKSession(`content-${index}`, 'proj', 'prompt');
      store.updateMemorySessionId(id, mem);
      store.storeObservations(mem, 'proj', [obs(title, sha)], summary(title), 1, 0, 1_700_000_000_000 + index * 1000,
        undefined, sha ? { summaryGitHead: { branch: 'x', commitSha: sha } } : undefined);
    });
  });
  afterEach(() => { store.close(); });

  it('leaves out observations and summaries made on hidden commits', () => {
    const db = { db: store.db };
    expect(queryObservationsMulti(db, ['proj'], config, undefined, scope).map(row => row.title).sort())
      .toEqual(['on main', 'unstamped']);
    expect(querySummariesMulti(db, ['proj'], config, undefined, scope).map(row => row.request).sort())
      .toEqual(['on main', 'unstamped']);
  });

  it('shows everything without a scope', () => {
    const db = { db: store.db };
    expect(queryObservationsMulti(db, ['proj'], config).length).toBe(3);
    expect(querySummariesMulti(db, ['proj'], config, undefined, null).length).toBe(3);
  });
});

describe('context cache keys with a branch head', () => {
  const head = { repoRoot: '/repo', branch: 'main', headSha: HEAD };

  it('keeps the id of a block cached without a branch', () => {
    const plain = contextCacheKeys(['proj'], undefined, false);
    expect(contextCacheKeys(['proj'], undefined, false, undefined, null)).toEqual(plain);
    expect(contextCacheVariantId(plain)).toBe(contextCacheVariantId({ projects: ['proj'], platformSource: 'all', colors: false }));
  });

  it('gives each branch head its own variant', () => {
    const onMain = contextCacheKeys(['proj'], undefined, false, '/repo/sub', head);
    const onFeature = contextCacheKeys(['proj'], undefined, false, '/repo/sub', { ...head, branch: 'feature' });
    const later = contextCacheKeys(['proj'], undefined, false, '/repo/sub', { ...head, headSha: 'd'.repeat(40) });
    expect(onMain.branchHead).toEqual(head);
    expect(onMain.cwd).toBeUndefined();
    const ids = new Set([onMain, onFeature, later, contextCacheKeys(['proj'], undefined, false)].map(contextCacheVariantId));
    expect(ids.size).toBe(4);
  });

  it('validates persisted heads and the query the hook sends', () => {
    expect(isValidCachedBranchHead(undefined)).toBe(true);
    expect(isValidCachedBranchHead(head)).toBe(true);
    expect(isValidCachedBranchHead({ ...head, headSha: 'nope' })).toBe(false);
    expect(isValidCachedBranchHead('main')).toBe(false);

    const query = new URLSearchParams(branchHeadQuery({ ...head, repoRoot: '/my repo/x&y', branch: 'feat/a b' }).slice(1));
    expect(parseBranchHead(query.get('headRepo'), query.get('headBranch'), query.get('headSha')))
      .toEqual({ repoRoot: '/my repo/x&y', branch: 'feat/a b', headSha: HEAD });
    expect(branchHeadQuery(null)).toBe('');
    expect(parseBranchHead('', 'main', HEAD)).toBeNull();
    expect(parseBranchHead('/r', undefined, HEAD)).toBeNull();
    expect(parseBranchHead(['/r'], 'main', HEAD)).toBeNull();
  });
});
