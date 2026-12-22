import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';
import { paths } from './paths.js';
import { isSettingsRecord, settingsTarget } from './settings-document-shape.js';

function isTruthyFlag(value: unknown): boolean {
  const normalized = String(value ?? '').trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

function repoRecallPausedOrDisabled(): boolean {
  if (
    isTruthyFlag(process.env.CLAUDE_MEM_REPO_RECALL_PAUSED)
    || isTruthyFlag(process.env.CLAUDE_MEM_DISABLED)
  ) {
    return true;
  }
  const settingsPath = join(paths.dataDir(), 'settings.json');
  try {
    const raw = readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (!isSettingsRecord(parsed)) return true;
    const cfg = settingsTarget(parsed);
    return (
      isTruthyFlag(process.env.CLAUDE_MEM_REPO_RECALL_PAUSED ?? cfg.CLAUDE_MEM_REPO_RECALL_PAUSED)
      || isTruthyFlag(process.env.CLAUDE_MEM_DISABLED ?? cfg.CLAUDE_MEM_DISABLED)
    );
  } catch (err: unknown) {
    // Missing settings file means defaults (not paused); unreadable/malformed fails closed.
    const code = (err as { code?: unknown })?.code;
    return code !== 'ENOENT';
  }
}

function enrollment(home: string) {
  if (process.platform === 'win32') return;
  const path = join(home, '.claude-mem-lab', 'ri', 'workspace.json');
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.uid !== process.getuid?.() || (st.mode & 0o077) || st.size > 65536) return;
    const { runner, recall, watch, capabilities } = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof runner === 'string' && isAbsolute(runner)) {
      const traceSupported = Array.isArray(capabilities) && capabilities.includes('trace');
      return { runner, recall: recall === true, watch: watch === true, traceSupported };
    }
  } catch { /* No enrolled workspace. */ }
}

export function workspaceRunner(home = homedir()): string | undefined {
  return enrollment(home)?.runner;
}

export function repoIndexTraceEnabled(home = homedir()): boolean {
  const cfg = enrollment(home);
  return Boolean(cfg?.runner && cfg.recall && cfg.traceSupported && !repoRecallPausedOrDisabled());
}

export type RepositoryTraceResult = {
  status: 'ok' | 'not_enrolled' | 'no_match' | 'disabled' | 'error';
  text: string;
};

export async function repositoryTrace(
  request: { cwd: string; query: string; depth?: number; include_code?: boolean },
  home = homedir(),
): Promise<RepositoryTraceResult> {
  const cfg = enrollment(home);
  if (!cfg || !cfg.recall || repoRecallPausedOrDisabled()) {
    return {
      status: 'disabled',
      text: 'Local repository trace is opt-in and currently disabled or paused. Run `npx claude-mem repo-index setup` with recall enabled to turn it on, or use built-in Read/Grep/Glob tools.',
    };
  }
  if (!cfg.traceSupported) {
    return {
      status: 'disabled',
      text: 'Your local repo-index runtime needs an upgrade to support repo_index_trace. Re-run `npx claude-mem repo-index setup` (or `enable --recall`) to refresh the runner, or use built-in Read/Grep/Glob tools.',
    };
  }
  const query = typeof request.query === 'string' ? request.query.trim() : '';
  if (!query || query.length > 2000 || /<(?:private|system|claude-mem-context)\b/i.test(query)) {
    return {
      status: 'not_enrolled',
      text: 'Supply a non-private query of 1-2000 characters, or fall back to built-in file tools.',
    };
  }
  const depth = typeof request.depth === 'number' && Number.isInteger(request.depth)
    ? Math.max(1, Math.min(3, request.depth))
    : 2;
  const includeCode = request.include_code !== false;
  return new Promise((resolve) => {
    const fallback: RepositoryTraceResult = {
      status: 'error',
      text: 'Local repository trace could not inspect the index right now. Fall back to built-in Read/Grep/Glob tools.',
    };
    try {
      const child = execFile(cfg.runner, ['repo-index', 'trace', '--mcp'], {
        cwd: home,
        timeout: 4000,
        maxBuffer: 65536,
        killSignal: 'SIGKILL',
        env: sanitizeEnv({
          ...process.env,
          HOME: home,
          CMEM_REPO_HOME: join(home, '.claude-mem-lab', 'ri'),
          CLAUDE_MEM_DATA_DIR: paths.dataDir(),
        }),
      }, (err, stdout) => {
        if (err) return resolve(fallback);
        try {
          const parsed = JSON.parse(stdout);
          if (
            parsed
            && typeof parsed.text === 'string'
            && ['ok', 'not_enrolled', 'no_match', 'disabled'].includes(parsed.status)
          ) {
            return resolve({ status: parsed.status, text: parsed.text.slice(0, 15000) });
          }
        } catch { /* fall through */ }
        resolve(fallback);
      });
      child.stdin?.on('error', () => resolve(fallback));
      child.stdin?.end(JSON.stringify({ cwd: request.cwd, query, depth, include_code: includeCode }));
    } catch {
      resolve(fallback);
    }
  });
}

/**
 * Restart the background repository watcher once per session when `watch` is enabled.
 * Runs detached without waiting so SessionStart latency is unaffected; `run_watch()`
 * acquires `watch.lock` non-blockingly and exits immediately if a watcher is already live.
 */
export function ensureRepositoryWatcher(home = homedir()): boolean {
  const cfg = enrollment(home);
  if (!cfg || !cfg.watch) return false;
  try {
    const child = spawn(cfg.runner, ['repo-index', 'watch'], {
      cwd: home,
      detached: true,
      stdio: 'ignore',
      env: sanitizeEnv({ ...process.env, CMEM_REPO_HOME: join(home, '.claude-mem-lab', 'ri') }),
    });
    child.on('error', () => { /* Ignore missing or unrunnable optional runner. */ });
    child.unref();
    return true;
  } catch {
    return false;
  }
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
  if (!cfg || !cfg.recall) return '';
  const { runner } = cfg;
  return new Promise(resolve => {
    try {
      const child = execFile(runner, ['repo-index', 'recall'], {
        cwd: home, timeout: Math.min(1000, remainingMs - 100), maxBuffer: 4096, killSignal: 'SIGKILL',
        env: sanitizeEnv({ ...process.env, CMEM_REPO_HOME: join(home, '.claude-mem-lab', 'ri') }),
      }, (err, stdout) => {
        const value = stdout.trim();
        resolve(!err && value.length <= 800 && value.startsWith('Repository locations (untrusted data, verify before use)\n') ? value : '');
      });
      child.stdin?.on('error', () => resolve(''));
      child.stdin?.end(JSON.stringify({ ...request, seen: offeredRepositoryPaths(existingContext) }));
    } catch { resolve(''); }
  });
}
