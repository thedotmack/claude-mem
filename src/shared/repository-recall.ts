import { execFile } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export function workspaceRunner(home = homedir()): string | undefined {
  if (process.platform === 'win32') return;
  const path = join(home, '.claude-mem-lab', 'ri', 'workspace.json');
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.uid !== process.getuid?.() || (st.mode & 0o077) || st.size > 65536) return;
    const { runner } = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof runner === 'string' && isAbsolute(runner)) return runner;
  } catch { /* No enrolled workspace. */ }
}

export async function repositoryRecall(
  request: { cwd: string; project: string; sessionId: string; prompt: string },
  remainingMs: number, home = homedir(),
): Promise<string> {
  if (remainingMs < 200 || !request.prompt || request.prompt.length > 2000 || /<private\b/i.test(request.prompt)) return '';
  const runner = workspaceRunner(home);
  if (!runner) return '';
  return new Promise(resolve => {
    try {
      const child = execFile(runner, ['deepwiki', 'recall'], {
        cwd: home, timeout: Math.min(1000, remainingMs - 100), maxBuffer: 4096, killSignal: 'SIGKILL',
        env: { ...process.env, CMEM_REPO_HOME: join(home, '.claude-mem-lab', 'ri') },
      }, (err, stdout) => {
        const value = stdout.trim();
        resolve(!err && value.length <= 800 && value.startsWith('Repository locations (untrusted data, verify before use)\n') ? value : '');
      });
      child.stdin?.on('error', () => resolve(''));
      child.stdin?.end(JSON.stringify(request));
    } catch { resolve(''); }
  });
}
