import { spawnSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { spawnHidden } from '../../shared/spawn.js';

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
  const lab = env.CLAUDE_MEM_REPO_LAB;
  if (options.update || !options.workerAlive || !lab || process.platform === 'win32') return;
  try {
    if (!isAbsolute(lab) || !statSync(lab).isFile()) {
      options.warn('Repository discovery requires an absolute path to a trusted executable.');
      return;
    }
    accessSync(lab, constants.X_OK);
    const child = spawnHidden(lab, ['install'], { detached: true, stdio: 'ignore' });
    child.once('error', () => options.warn('Could not start local repository discovery.'));
    child.unref();
    options.info('Starting local repository discovery. Use the repository lab CLI to inspect coverage.');
  } catch {
    options.warn('Could not start local repository discovery.');
    return;
  }
  if (options.interactive && env.CMEM_GITHUB_CLIENT_ID && env.CMEM_GITHUB_APP_SLUG &&
      await options.confirm() === true) {
    const result = spawnSync(lab, ['github', 'connect'], { stdio: 'inherit' });
    if (result.status !== 0) options.warn('GitHub setup incomplete. Local discovery continues.');
  }
}
