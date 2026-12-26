// Branch-scoped memory (#1246, #2038): search and timeline from a checkout
// leave out what was learned on another live branch's unmerged commits. The
// worker works the scope out from the head the client sends; a request can
// never hand it a scope.
import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { resetBranchScopeCacheForTests } from '../../src/services/git/branch-visibility.js';

const PROJECT = 'branch-search';
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf-8', env }).trim();
function commit(cwd: string, name: string): string {
  writeFileSync(path.join(cwd, `${name}.txt`), name);
  git(cwd, 'add', '.');
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', name);
  return git(cwd, 'rev-parse', 'HEAD');
}

let root: string;
let repo: string;
let featureSha: string;
let mainSha: string;
let store: SessionStore;
let manager: SearchManager;

beforeEach(() => {
  ModeManager.getInstance().loadMode('code');
  resetBranchScopeCacheForTests();
  root = mkdtempSync(path.join(tmpdir(), 'cm-branch-search-'));
  repo = path.join(root, 'repo');
  execFileSync('mkdir', ['-p', repo]);
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, 'base');
  git(repo, 'checkout', '-q', '-b', 'feature');
  featureSha = commit(repo, 'feature-work');
  git(repo, 'checkout', '-q', 'main');
  mainSha = commit(repo, 'main-work');

  store = new SessionStore(':memory:');
  const id = store.createSDKSession('content-1', PROJECT, 'prompt');
  store.ensureMemorySessionIdRegistered(id, 'mem-1');
  const base = Date.UTC(2026, 0, 1);
  const rows: Array<[string, string, string | null]> = [
    ['Widget cache on feature', featureSha, 'feature'],
    ['Widget cache on main', mainSha, 'main'],
    ['Widget cache unstamped', '', null],
  ];
  rows.forEach(([title, sha, branch], index) => {
    store.storeObservations('mem-1', PROJECT, [{
      type: 'discovery', title, subtitle: null, facts: [], narrative: `${title} narrative`,
      concepts: ['how-it-works'], files_read: [], files_modified: [],
      ...(sha ? { branch, commit_sha: sha } : {}),
    }], null, index + 1, 0, base + index * 60_000);
  });
  manager = new SearchManager(new SessionSearch(store.db), store, null, new FormattingService(), new TimelineService());
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const head = () => ({ headRepo: repo, headBranch: 'main', headSha: mainSha });
const titles = (result: any): string[] => (result.observations ?? []).map((row: any) => row.title).sort();

describe('search with a branch head', () => {
  it('leaves out the other branch\'s unmerged work', async () => {
    const scoped = await manager.search({ query: 'widget', project: PROJECT, format: 'json', ...head() });
    expect(titles(scoped)).toEqual(['Widget cache on main', 'Widget cache unstamped']);
  });

  it('shows everything without a head, in the viewer, and ignores a scope in the request', async () => {
    expect(titles(await manager.search({ query: 'widget', project: PROJECT, format: 'json' }))).toHaveLength(3);
    const forged = { repoRoot: repo, branch: 'main', headSha: mainSha, hiddenCommitShas: [mainSha] };
    expect(titles(await manager.search({ query: 'widget', project: PROJECT, format: 'json', branchScope: forged }))).toHaveLength(3);
    expect(titles(await manager.search({ project: PROJECT, format: 'json', obs_type: 'discovery', ...head() })))
      .toEqual(['Widget cache on main', 'Widget cache unstamped']);
  });

  it('shows the feature branch its own work once checked out there', async () => {
    git(repo, 'checkout', '-q', 'feature');
    const scoped = await manager.search({ query: 'widget', project: PROJECT, format: 'json', headRepo: repo, headBranch: 'feature', headSha: featureSha });
    expect(titles(scoped)).toEqual(['Widget cache on feature', 'Widget cache unstamped']);
  });
});

describe('timeline with a branch head', () => {
  it('does not build a timeline around an observation hidden on this branch', async () => {
    const [hidden] = new SessionSearch(store.db).searchObservations('feature', { project: PROJECT });
    const anchor = `#${hidden.id}`;
    const scoped = await manager.timeline({ anchor, project: PROJECT, ...head() });
    expect(scoped.content[0].text).toBe(`Observation #${hidden.id} not found`);

    const unscoped = await manager.timeline({ anchor, project: PROJECT });
    expect(unscoped.content[0].text).toContain('Widget cache on feature');
  });

  it('does not use a hidden summary as a timestamp anchor', async () => {
    const request = git(repo, 'log', '-1', '--format=%s', featureSha);
    const { summaryId } = store.storeObservations('mem-1', PROJECT, [], {
      request, investigated: null, learned: null, completed: request, next_steps: null, notes: null,
    }, 1, 0, Date.UTC(2026, 0, 1), undefined, { summaryGitHead: { branch: 'feature', commitSha: featureSha } });
    const anchor = `S${summaryId}`;
    const scoped = await manager.timeline({ anchor, project: PROJECT, ...head() });
    expect(scoped.content[0].text).toBe(`Session #${summaryId} not found`);

    const unscoped = await manager.timeline({ anchor, project: PROJECT });
    expect(unscoped.content[0].text).toContain(request);
  });

  it('leaves the other branch\'s rows out of the window', async () => {
    const result = await manager.timeline({ query: 'widget', project: PROJECT, depth_before: 5, depth_after: 5, ...head() });
    const text = result.content.map((item: any) => item.text).join('\n');
    expect(text).toContain('Widget cache on main');
    expect(text).toContain('Widget cache unstamped');
    expect(text).not.toContain('Widget cache on feature');

    const unscoped = await manager.timeline({ query: 'widget', project: PROJECT, depth_before: 5, depth_after: 5 });
    expect(unscoped.content.map((item: any) => item.text).join('\n')).toContain('Widget cache on feature');
  });
});

describe('observation search with a branch head', () => {
  const text = (result: any): string => result.content.map((item: any) => item.text).join('\n');

  it('leaves the other branch\'s rows out of a keyword observation search', async () => {
    const scoped = text(await manager.searchObservations({ query: 'widget', project: PROJECT, ...head() }));
    expect(scoped).toContain('Widget cache on main');
    expect(scoped).toContain('Widget cache unstamped');
    expect(scoped).not.toContain('Widget cache on feature');
    expect(text(await manager.searchObservations({ query: 'widget', project: PROJECT }))).toContain('Widget cache on feature');
  });

  it('hands the scope it worked out to the meaning search', async () => {
    const calls: unknown[][] = [];
    (manager as any).vectorSearch = { status: () => ({ state: 'ready' }) };
    (manager as any).searchMemory = async (...args: unknown[]) => { calls.push(args); return { observations: [] }; };
    await manager.searchObservations({ query: 'widget', project: PROJECT, ...head() });
    expect(calls).toHaveLength(1);
    expect(calls[0][6]).toMatchObject({ branch: 'main', hiddenCommitShas: [featureSha] });
  });

  it('leaves the other branch\'s rows out of interactive timeline anchors', async () => {
    const scoped = text(await manager.getTimelineByQuery({ query: 'widget', mode: 'interactive', project: PROJECT, ...head() }));
    expect(scoped).toContain('Widget cache on main');
    expect(scoped).not.toContain('Widget cache on feature');
  });
});
