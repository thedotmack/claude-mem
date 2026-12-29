// Branch-scoped memory (#1246, #2038): search and timeline from a checkout
// leave out what was learned on another live branch's unmerged commits. The
// worker works the scope out from the head the client sends; a request can
// never hand it a scope.
import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { execFileSync } from 'child_process';
import express from 'express';
import * as branchVisibility from '../../src/services/git/branch-visibility.js';
import { DataRoutes } from '../../src/services/worker/http/routes/DataRoutes.js';
import { fixedVectorSearch } from '../helpers/vector-search.js';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import * as worker from '../../src/shared/worker-utils.js';
import { getTargetFilename, updateFolderClaudeMdFiles } from '../../src/utils/claude-md-utils.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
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

  it('keeps unmerged observations and summaries off main after restoring an export', async () => {
    store.storeObservations('mem-1', PROJECT, [], {
      request: 'Widget cache on feature', investigated: null, learned: null, completed: null, next_steps: null, notes: null,
    }, 1, 0, undefined, undefined, { summaryGitHead: { branch: 'feature', commitSha: featureSha } });
    const query = { query: 'widget', project: PROJECT, format: 'json' };
    const archived = await manager.search({ ...query, format: 'export' });
    const restored = new SessionStore(':memory:');
    try {
      restored.importSdkSession(store.getSdkSessionsBySessionIds(['mem-1'])[0]);
      for (const row of archived.observations) restored.importObservation(row);
      for (const row of archived.sessions) restored.importSessionSummary(row);
      const search = new SearchManager(new SessionSearch(restored.db), restored, null, new FormattingService(), new TimelineService());
      const main = await search.search({ ...query, ...head() });
      expect(titles(main)).toEqual(['Widget cache on main', 'Widget cache unstamped']);
      expect(main.sessions).toEqual([]);

      // A remote worker that cannot read the checkout still shows all memories.
      const remote = await search.search({ ...query, ...head(), headRepo: path.join(root, 'missing') });
      expect(titles(remote)).toHaveLength(3);
      expect(remote.sessions).toMatchObject([{ branch: 'feature', commit_sha: featureSha }]);
      expect(remote.observations).toContainEqual(expect.objectContaining({ branch: 'feature', commit_sha: featureSha }));
    } finally { restored.close(); }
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

describe('file history with a branch head', () => {
  it.each(['SQLite', 'hybrid'])('scopes folder context before paging observations and summaries (%s)', async backend => {
    const file = 'src/checkout.ts';
    mkdirSync(path.join(repo, 'src'));
    for (const [branch, commit_sha, turn] of [['main', mainSha, 4], ['feature', featureSha, 5]] as const) {
      const title = `Checkout on ${branch}`;
      store.storeObservations('mem-1', PROJECT, [{
        type: 'discovery', title, branch, commit_sha, subtitle: null, facts: [], narrative: title,
        concepts: [], files_read: [file], files_modified: [],
      }], {
        request: `Summary on ${branch}`, investigated: '', learned: '', completed: title, next_steps: '', notes: null,
      }, turn, 0, Date.now() + turn * 1000, undefined, { summaryGitHead: { branch, commitSha: commit_sha } });
    }
    const app = express();
    const search = backend === 'SQLite' ? manager : new SearchManager(
      new SessionSearch(store.db), store, fixedVectorSearch(), new FormattingService(), new TimelineService(),
    );
    new SearchRoutes(search).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const { port } = server.address() as { port: number };
    const request = spyOn(worker, 'workerHttpRequest').mockImplementation(apiPath => {
      const url = new URL(apiPath, `http://127.0.0.1:${port}`);
      // The newer feature rows must be excluded before each limit.
      url.searchParams.set('limit', '1');
      return fetch(url);
    });
    try {
      const refresh = async () => {
        await updateFolderClaudeMdFiles([file], PROJECT, repo);
        return readFileSync(path.join(repo, 'src', getTargetFilename()), 'utf8');
      };
      const before = await refresh();
      expect(before).toContain('Checkout on main');
      expect(before).toContain('Summary on main');
      expect(before).not.toContain('on feature');

      git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'merge', '--no-edit', 'feature');
      const after = await refresh();
      expect(after).toContain('Checkout on feature');
      expect(after).toContain('Summary on feature');
    } finally {
      request.mockRestore();
      server.close();
    }
  });

  it('leaves unmerged history out of the Read gate and applies the limit to visible rows', async () => {
    const file = 'src/checkout.ts';
    for (const [title, branch, commit_sha] of [
      ['Existing checkout', 'main', mainSha],
      ['Experimental provider', 'feature', featureSha],
    ]) {
      store.storeObservations('mem-1', PROJECT, [{
        type: 'discovery', title, branch, commit_sha, subtitle: null, facts: [], narrative: title,
        concepts: [], files_read: [file, ...(branch === 'feature' ? ['src/payment.ts'] : [])], files_modified: [],
      }], null, 4, 0, Date.now() + (branch === 'feature' ? 1000 : 0));
    }
    const app = express();
    new DataRoutes({} as never, { getSessionStore: () => store } as never, {} as never, {} as never, {} as never, Date.now()).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise<void>(resolve => server.once('listening', resolve));
      const { port } = server.address() as { port: number };
      const read = async (path: string, headers = {}) => {
        const query = new URLSearchParams({ path, projects: PROJECT, limit: '1', ...head() });
        const response = await fetch(`http://127.0.0.1:${port}/api/observations/by-file?${query}`, { headers });
        expect(response.ok).toBe(true);
        return titles(await response.json());
      };
      expect(await read(file)).toEqual(['Existing checkout']);
      expect(await read('src/payment.ts')).toEqual([]);
      // Every Read asks this, so a file with no stamped history must not start git.
      const resolved = spyOn(branchVisibility, 'resolveBranchScope');
      try {
        expect(await read('src/never-observed.ts')).toEqual([]);
        expect(resolved).not.toHaveBeenCalled();
        await read(file);
        expect(resolved).toHaveBeenCalledTimes(1);
      } finally {
        resolved.mockRestore();
      }
      // A foreign browser cannot choose the checkout in which the worker runs git.
      expect(await read(file, { Origin: 'https://example.org' })).toEqual(['Experimental provider']);
    } finally {
      server.close();
    }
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
