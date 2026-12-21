import { spawnSync } from 'node:child_process';
import { existsSync, accessSync, constants, statSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { workspaceRunner } from '../../shared/repository-recall.js';

import { npmPackageRootDirectory } from '../utils/paths.js';

function bundledLab(): string | undefined {
  try {
    const root = npmPackageRootDirectory();
    const script = join(root, 'lab', 'repo', 'run');
    if (existsSync(script) && existsSync(join(root, 'lab', 'repo', 'runtime.py'))) return script;
  } catch { /* Source tree or package without the optional pilot. */ }
}

interface PilotOptions {
  update?: boolean;
  workerAlive: boolean;
  interactive: boolean;
  confirm(): Promise<boolean | symbol>;
  warn(message: string): void;
  info(message: string): void;
}

// Local POSIX pilot. Never look up the executable on PATH or relative to cwd.
export async function startRepositoryPilot(options: PilotOptions, env: NodeJS.ProcessEnv = process.env) {
  const lab = env.CLAUDE_MEM_REPO_LAB || bundledLab();
  if (options.update || !options.workerAlive || !lab || process.platform === 'win32') return;
  try {
    if (!isAbsolute(lab) || !statSync(lab).isFile()) {
      options.warn('Repository discovery requires an absolute path to a trusted executable.');
      return;
    }
    accessSync(lab, constants.X_OK);
    if (!options.interactive) {
      options.info('Run claude-mem deepwiki setup to choose folders for repository discovery.');
      return;
    }
    options.info('Choose local folders, history and privacy settings for the optional repository dashboard.');
    const setup = spawnSync(lab, ['deepwiki', 'setup'], { stdio: 'inherit' });
    if (setup.status !== 0) {
      options.warn('Workspace setup incomplete. You can retry with claude-mem deepwiki setup.');
      return;
    }
    options.info('Run claude-mem deepwiki status for progress or claude-mem deepwiki dashboard --workspace to build your local report.');
  } catch {
    options.warn('Could not start local repository discovery.');
    return;
  }
  if (options.interactive && (env.CMEM_GITHUB_CLIENT_ID || env.CMEM_GITHUB_APP_OWNER) && env.CMEM_GITHUB_APP_SLUG &&
      await options.confirm() === true) {
    const result = spawnSync(lab, ['github', 'connect'], { stdio: 'inherit' });
    if (result.status !== 0) options.warn('GitHub setup incomplete. Local discovery continues.');
  }
}

export function runDeepWiki(args: string[]): number {
  // Explicit setup may upgrade the private runtime. Other commands keep using the enrolled version.
  const lab = process.env.CLAUDE_MEM_REPO_LAB ||
    (args[0] === 'setup' ? bundledLab() || workspaceRunner() : workspaceRunner() || bundledLab());
  if (!lab || !isAbsolute(lab) || process.platform === 'win32') {
    console.error('The POSIX pilot needs CLAUDE_MEM_REPO_LAB set to the absolute lab/repo/run path. See lab/repo/README.md.');
    return 1;
  }
  const command = args[0] === 'github' ? args : ['deepwiki', ...(args.length ? args : ['status'])];
  const result = spawnSync(lab, command, { stdio: 'inherit' });
  if (result.error) console.error('Cannot launch the repository pilot. Check the configured path and Python environment.');
  return result.status ?? 1;
}
