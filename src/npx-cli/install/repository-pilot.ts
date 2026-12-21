import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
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

// Local POSIX pilot. Never look up the executable on PATH or relative to cwd.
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
