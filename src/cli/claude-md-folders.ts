import { execSync } from 'child_process';
import path from 'path';

export function listGitFolders(workingDir: string) {
  const output = execSync('git ls-files -t -z', {
    cwd: workingDir,
    encoding: 'utf-8',
    maxBuffer: 50 * 1024 * 1024
  });
  const tracked = new Set<string>();
  const checkedOut = new Set<string>();

  // -t prefixes each NUL-delimited path with a tag and a space. S means
  // skip-worktree. A single included file keeps all its parent folders.
  for (const entry of output.split('\0')) {
    if (!entry) continue;
    const skipped = entry.startsWith('S ');
    let dir = path.dirname(path.join(workingDir, entry.slice(2)));
    while (dir.length > workingDir.length && dir.startsWith(workingDir)) {
      tracked.add(dir);
      if (!skipped) checkedOut.add(dir);
      dir = path.dirname(dir);
    }
  }

  return { tracked, checkedOut };
}
