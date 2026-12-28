
import { existsSync, statSync, readFileSync } from 'fs';
import path from 'path';
import { logger } from './logger.js';

export interface WorktreeInfo {
  isWorktree: boolean;
  /** Nests under a superproject like a worktree nests under its parent (#2842). */
  isSubmodule: boolean;
  worktreeName: string | null;
  parentRepoPath: string | null;
  parentProjectName: string | null;
  /** The superproject checkout holding a submodule, when that is a linked worktree and not `parentRepoPath` (#7819). */
  superprojectWorktreePath?: string;
  /** Set for a linked worktree of a submodule, which nests like the submodule itself. */
  isSubmoduleWorktree?: boolean;
}

const NOT_A_WORKTREE: WorktreeInfo = {
  isWorktree: false,
  isSubmodule: false,
  worktreeName: null,
  parentRepoPath: null,
  parentProjectName: null
};

export function detectWorktree(cwd: string): WorktreeInfo {
  const gitPath = path.join(cwd, '.git');

  let stat;
  try {
    stat = statSync(gitPath);
  } catch (error: unknown) {
    if (error instanceof Error && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('GIT', 'Unexpected error checking .git', { error: error instanceof Error ? error.message : String(error) });
    }
    return NOT_A_WORKTREE;
  }

  if (!stat.isFile()) {
    return NOT_A_WORKTREE;
  }

  let content: string;
  try {
    content = readFileSync(gitPath, 'utf-8').trim();
  } catch (error: unknown) {
    logger.warn('GIT', 'Failed to read .git file', { error: error instanceof Error ? error.message : String(error) });
    return NOT_A_WORKTREE;
  }

  // A Git path may contain line terminators. Keep each capture single-path,
  // not single-line, for regular worktrees, submodules and bare repositories.
  const match = content.match(/^gitdir:\s*(.+)$/s);
  if (!match) {
    return NOT_A_WORKTREE;
  }

  const gitdirPath = path.resolve(path.dirname(gitPath), match[1]);

  const worktreesMatch = gitdirPath.match(/^(.+)[/\\]\.git[/\\]worktrees[/\\]([^/\\]+)$/s);
  if (worktreesMatch) {
    const parentRepoPath = worktreesMatch[1];
    return {
      isWorktree: true,
      isSubmodule: false,
      worktreeName: path.basename(cwd),
      parentRepoPath,
      parentProjectName: path.basename(parentRepoPath)
    };
  }

  // Git writes `commondir` into every linked worktree's git directory, and never
  // into a submodule's own.
  const submoduleWorktree = existsSync(path.join(gitdirPath, 'commondir')) ? { isSubmoduleWorktree: true } : {};

  // Submodules point at `<super>/.git/modules/<name>`, which the worktrees
  // pattern never matched — they resolved to their own leaf name, a new empty
  // project, so context injection reported "no memory yet" (#2842).
  const submoduleMatch = gitdirPath.match(/^(.+)[/\\]\.git[/\\]modules[/\\](.+)$/s);
  if (submoduleMatch) {
    const parentRepoPath = submoduleMatch[1];
    return {
      isWorktree: false,
      isSubmodule: true,
      worktreeName: path.basename(cwd),
      parentRepoPath,
      parentProjectName: path.basename(parentRepoPath),
      ...submoduleWorktree
    };
  }

  const worktreeSubmodule = resolveWorktreeSubmodule(gitdirPath);
  if (worktreeSubmodule) {
    return {
      isWorktree: false,
      isSubmodule: true,
      worktreeName: path.basename(cwd),
      ...worktreeSubmodule,
      ...submoduleWorktree
    };
  }

  // A worktree of a bare repository: `<repo>.git/worktrees/<name>`, or
  // `<project>/.bare/worktrees/<name>`. There is no `.git` directory in that
  // path, so without this every bare-repo worktree keyed on its own folder name
  // and the `main` worktrees of two different repositories shared one project.
  // Git writes `commondir` into every linked worktree's gitdir, which tells a
  // worktree apart from a gitdir that merely sits in a folder named `worktrees`.
  const bareWorktreeMatch = gitdirPath.match(/^(.+)[/\\]worktrees[/\\]([^/\\]+)$/s);
  if (bareWorktreeMatch && existsSync(path.join(gitdirPath, 'commondir'))) {
    const parentRepoPath = bareWorktreeMatch[1];
    const parentProjectName = bareRepositoryProjectName(parentRepoPath);
    if (parentProjectName) {
      return {
        isWorktree: true,
        isSubmodule: false,
        worktreeName: path.basename(cwd),
        parentRepoPath,
        parentProjectName
      };
    }
  }

  return NOT_A_WORKTREE;
}

/**
 * A submodule checked out inside a linked worktree keeps its git directory
 * under the worktree's own: `<git dir>/worktrees/<name>/modules/<submodule>`
 * (#7819). `parentRepoPath` is the main checkout, or the bare repository. Git
 * records where the worktree is checked out in `worktrees/<name>/gitdir`; no
 * such file means the path only looks like a worktree's.
 */
export function resolveWorktreeSubmodule(
  submoduleGitDir: string
): { parentRepoPath: string; parentProjectName: string | null; superprojectWorktreePath: string } | null {
  const match = submoduleGitDir.match(/^((.+)[/\\]worktrees[/\\][^/\\]+)[/\\]modules[/\\].+$/s);
  if (!match) return null;
  const [, worktreeGitDir, repoGitDir] = match;

  let checkoutGitFile: string;
  try {
    checkoutGitFile = readFileSync(path.join(worktreeGitDir, 'gitdir'), 'utf-8').trim();
  } catch {
    return null;
  }
  const isBare = path.basename(repoGitDir) !== '.git';
  const parentRepoPath = isBare ? repoGitDir : path.dirname(repoGitDir);
  return {
    parentRepoPath,
    parentProjectName: isBare ? bareRepositoryProjectName(parentRepoPath) : path.basename(parentRepoPath),
    superprojectWorktreePath: path.dirname(path.resolve(worktreeGitDir, checkoutGitFile))
  };
}

/**
 * The project a bare repository stands for: `app.git` is `app`, and a hidden
 * bare directory such as `app/.bare` is named after the folder holding it.
 */
export function bareRepositoryProjectName(bareRepoPath: string): string | null {
  const name = path.basename(bareRepoPath).replace(/\.git$/, '');
  if (name && !name.startsWith('.')) return name;
  return path.basename(path.dirname(bareRepoPath)) || null;
}
