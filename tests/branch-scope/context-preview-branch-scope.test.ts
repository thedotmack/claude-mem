// The context preview builds its cwd from the `project` query value. A
// relative value could point that path at any checkout on the machine, so the
// preview never picks a branch: no git runs for it and every memory shows.
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import type { Request, Response } from 'express';
import { SearchRoutes } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { resetBranchScopeCacheForTests } from '../../src/services/git/branch-visibility.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';

let root: string;
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', env }).trim();
}
function commit(cwd: string, name: string): void {
  writeFileSync(path.join(cwd, `${name}.txt`), name);
  git(cwd, 'add', '.');
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', name);
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'cm-preview-scope-'));
  resetBranchScopeCacheForTests();
  ModeManager.getInstance().loadMode('code');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('GET /api/context/preview', () => {
  it('never scopes to a branch, even when the project value leads into a checkout', async () => {
    // A checkout whose other branch has a commit main lacks, so a real
    // branch scope there would hide something.
    const dir = path.join(root, 'repo');
    execFileSync('mkdir', ['-p', dir]);
    git(dir, 'init', '-q', '-b', 'main');
    commit(dir, 'base');
    git(dir, 'checkout', '-q', '-b', 'feature');
    commit(dir, 'feature-work');
    git(dir, 'checkout', '-q', 'main');

    const rendered: Array<Record<string, any>> = [];
    const reader = {
      render: mock(async (request: { context: Record<string, any> }) => {
        rendered.push(request.context);
        return { text: 'preview', stats: {} };
      }),
    };
    const handlers = new Map<string, (req: Request, res: Response) => void>();
    const register = mock((route: string, ...fns: Array<(req: Request, res: Response) => void>) => {
      handlers.set(route, fns[fns.length - 1]);
    });
    new SearchRoutes({} as any, null, null, reader as any).setupRoutes({
      use: mock(() => {}), get: register, post: mock(() => {}), delete: mock(() => {}),
    } as any);

    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    const res = {
      headersSent: false,
      locals: {},
      setHeader: () => res,
      status() { return res; },
      json(payload: unknown) { (res as any).body = payload; finish(); return res; },
      send() { finish(); return res; },
      once: () => res,
      on: () => res,
    } as unknown as Response;
    const project = path.relative('/preview', dir);
    const headers: Record<string, string> = {};
    handlers.get('/api/context/preview')!(
      { query: { project }, headers, path: '/', get: (name: string) => headers[name.toLowerCase()] } as unknown as Request,
      res,
    );
    await done;

    expect(reader.render).toHaveBeenCalledTimes(1);
    expect(rendered[0].branchScope).toBeNull();
  });
});
