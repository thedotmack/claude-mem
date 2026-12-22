import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

function enrollment(home: string) {
  if (process.platform === 'win32') return;
  const path = join(home, '.claude-mem-lab', 'ri', 'workspace.json');
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.uid !== process.getuid?.() || (st.mode & 0o077) || st.size > 65536) return;
    const { runner, recall, watch } = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof runner === 'string' && isAbsolute(runner)) return { runner, recall: recall === true, watch: watch === true };
  } catch { /* No enrolled workspace. */ }
}

export function workspaceRunner(home = homedir()): string | undefined {
  return enrollment(home)?.runner;
}

/** Share a short duplicate filter with the local runner, never the worker's context. */
export function offeredRepositoryPaths(context: string): string[] {
  const hashes = new Set<string>();
  for (const match of context.slice(0, 32768).matchAll(/[\w@+.-]+(?:\/[\w@+.-]+)*\.[a-z0-9]{1,10}\b/gi)) {
    if (match[0].length > 240) continue;
    hashes.add(createHash('sha256').update(match[0]).digest('hex').slice(0, 24));
    if (hashes.size >= 100) break;
  }
  return [...hashes];
}

export async function repositoryRecall(
  request: { cwd: string; project: string; sessionId: string; prompt: string },
  remainingMs: number, home = homedir(), existingContext = '',
): Promise<string> {
  if (remainingMs < 200 || !request.prompt || request.prompt.length > 2000 || /<private\b/i.test(request.prompt)) return '';
  const cfg = enrollment(home);
  if (!cfg || (!cfg.recall && !cfg.watch)) return '';
  const { runner } = cfg;
  return new Promise(resolve => {
    try {
      const child = execFile(runner, ['deepwiki', 'recall'], {
        cwd: home, timeout: Math.min(1000, remainingMs - 100), maxBuffer: 4096, killSignal: 'SIGKILL',
        env: { ...process.env, CMEM_REPO_HOME: join(home, '.claude-mem-lab', 'ri') },
      }, (err, stdout) => {
        const value = stdout.trim();
        resolve(cfg.recall && !err && value.length <= 800 && value.startsWith('Repository locations (untrusted data, verify before use)\n') ? value : '');
      });
      child.stdin?.on('error', () => resolve(''));
      // A watcher may need restarting after a reboot. A local-only workspace
      // gets no request, prompt, file hashes or session identity.
      child.stdin?.end(cfg.recall ? JSON.stringify({ ...request, seen: offeredRepositoryPaths(existingContext) }) : undefined);
    } catch { resolve(''); }
  });
}
