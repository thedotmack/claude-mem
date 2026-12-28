import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';
import { getPackageRoot, paths } from './paths.js';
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
      const caps = Array.isArray(capabilities) ? capabilities : [];
      const traceSupported = caps.includes('trace');
      const uiSupported = caps.includes('ui');
      const candidatesSupported = caps.includes('candidates');
      const manageSupported = caps.includes('manage');
      return {
        runner,
        recall: recall === true,
        watch: watch === true,
        traceSupported,
        uiSupported,
        candidatesSupported,
        manageSupported,
      };
    }
  } catch { /* No enrolled workspace. */ }
}

function bundledLabRunner(): string | undefined {
  if (process.platform === 'win32') return undefined;
  const envLab = process.env.CLAUDE_MEM_REPO_LAB?.trim();
  if (envLab && isAbsolute(envLab) && existsSync(envLab)) {
    return envLab;
  }
  const pkgRoot = getPackageRoot();
  for (const base of [pkgRoot, join(pkgRoot, '..')]) {
    const script = join(base, 'lab', 'repo', 'run');
    if (existsSync(script) && existsSync(join(base, 'lab', 'repo', 'runtime.py'))) {
      return script;
    }
  }
  return undefined;
}

export interface RepoIndexRuntimeInfo {
  runner?: string;
  canSetupInApp: boolean;
  needsRuntimeInstall: boolean;
}

/**
 * Determine whether the local viewer can enroll/unenroll repositories in-app and
 * whether first-time enrollment needs explicit consent to install the isolated Python runtime.
 */
export function resolveRepoIndexRuntime(home = homedir()): RepoIndexRuntimeInfo {
  if (process.platform === 'win32') {
    return { canSetupInApp: false, needsRuntimeInstall: false };
  }
  const envLab = process.env.CLAUDE_MEM_REPO_LAB?.trim();
  if (envLab && isAbsolute(envLab) && existsSync(envLab)) {
    const hasRuntimeScript = existsSync(join(dirname(envLab), 'runtime.py'));
    const hasSiblingVenv = existsSync(join(dirname(envLab), '..', '..', '.venv', 'bin', 'python'));
    return {
      runner: envLab,
      canSetupInApp: true,
      needsRuntimeInstall: hasRuntimeScript && !hasSiblingVenv,
    };
  }
  const enrolled = enrollment(home);
  if (enrolled?.manageSupported && existsSync(enrolled.runner)) {
    return { runner: enrolled.runner, canSetupInApp: true, needsRuntimeInstall: false };
  }
  const bundled = bundledLabRunner();
  if (bundled) {
    const hasSiblingVenv = existsSync(join(dirname(bundled), '..', '..', '.venv', 'bin', 'python'));
    return { runner: bundled, canSetupInApp: true, needsRuntimeInstall: !hasSiblingVenv };
  }
  return { canSetupInApp: false, needsRuntimeInstall: false };
}

export type RepoIndexDecision = {
  id: number;
  path: string;
  kind: 'decision' | 'success' | 'failure';
  approach: string;
  reason: string;
  evidence: string;
  share: boolean;
  date: string | null;
  status: 'current' | 'changed' | 'superseded' | 'removed';
};

export type RepoIndexCheckoutState = {
  root: string;
  name: string;
  fileCount: number;
  files: string[];
  decisionCount?: number;
  decisionsTruncated?: boolean;
  decisions: RepoIndexDecision[];
};

export type RepoIndexState = {
  enabled: boolean;
  supported: boolean;
  upgradeRequired: boolean;
  canSetupInApp: boolean;
  needsRuntimeInstall: boolean;
  folders: string[];
  recall: boolean;
  paused: boolean;
  watch: boolean;
  watcherRunning: boolean;
  capabilities: string[];
  checkouts: RepoIndexCheckoutState[];
};

export type RepoIndexStateResult =
  | { ok: true; state: RepoIndexState }
  | { ok: false; error: string };

export async function readRepoIndexState(home = homedir()): Promise<RepoIndexStateResult> {
  const paused = repoRecallPausedOrDisabled();
  const runtime = resolveRepoIndexRuntime(home);
  if (process.platform === 'win32') {
    return {
      ok: true,
      state: {
        enabled: false, supported: false, upgradeRequired: false, canSetupInApp: false, needsRuntimeInstall: false, folders: [],
        recall: false, paused, watch: false, watcherRunning: false, capabilities: [], checkouts: [],
      },
    };
  }
  const cfg = enrollment(home);
  if (!cfg) {
    return {
      ok: true,
      state: {
        enabled: false,
        supported: true,
        upgradeRequired: false,
        canSetupInApp: runtime.canSetupInApp,
        needsRuntimeInstall: runtime.needsRuntimeInstall,
        folders: [],
        recall: false, paused, watch: false, watcherRunning: false, capabilities: [], checkouts: [],
      },
    };
  }
  if (!cfg.uiSupported) {
    return {
      ok: true,
      state: {
        enabled: true,
        supported: false,
        upgradeRequired: true,
        canSetupInApp: runtime.canSetupInApp,
        needsRuntimeInstall: runtime.needsRuntimeInstall,
        folders: [],
        recall: cfg.recall, paused, watch: cfg.watch, watcherRunning: false, capabilities: [], checkouts: [],
      },
    };
  }
  return new Promise((resolve) => {
    try {
      execFile(cfg.runner, ['repo-index', 'state'], {
        cwd: home,
        timeout: 4000,
        maxBuffer: 2 * 1024 * 1024,
        killSignal: 'SIGKILL',
        env: sanitizeEnv({
          ...process.env,
          HOME: home,
          CMEM_REPO_HOME: join(home, '.claude-mem-lab', 'ri'),
          CLAUDE_MEM_DATA_DIR: paths.dataDir(),
        }),
      }, (err, stdout) => {
        if (err) {
          return resolve({ ok: false, error: 'Could not read local repository index state.' });
        }
        try {
          const parsed = JSON.parse(stdout);
          if (parsed && typeof parsed === 'object' && Array.isArray(parsed.checkouts)) {
            return resolve({
              ok: true,
              state: {
                enabled: Boolean(parsed.enabled),
                supported: true,
                upgradeRequired: false,
                canSetupInApp: runtime.canSetupInApp,
                needsRuntimeInstall: runtime.needsRuntimeInstall,
                folders: Array.isArray(parsed.folders) ? parsed.folders : [],
                recall: parsed.recall === true,
                paused: parsed.paused === true || paused,
                watch: parsed.watch === true,
                watcherRunning: parsed.watcherRunning === true,
                capabilities: Array.isArray(parsed.capabilities) ? parsed.capabilities : [],
                checkouts: parsed.checkouts,
              },
            });
          }
        } catch { /* fall through */ }
        resolve({ ok: false, error: 'Local repository index returned an invalid state response.' });
      });
    } catch {
      resolve({ ok: false, error: 'Could not start the local repository index runner.' });
    }
  });
}

export async function saveRepoIndexDecision(
  request: {
    root: string;
    path: string;
    approach: string;
    reason: string;
    evidence: string;
    kind?: 'decision' | 'success' | 'failure';
    share?: boolean;
  },
  home = homedir(),
): Promise<{ ok: true; id: number; root: string; path: string; kind: string; share: boolean; status: string } | { ok: false; error: string }> {
  const cfg = enrollment(home);
  if (!cfg) return { ok: false, error: 'No local repository index is enrolled yet.' };
  if (!cfg.uiSupported) {
    return { ok: false, error: 'Re-run `npx claude-mem repo-index setup` to upgrade the local runner first.' };
  }
  return new Promise((resolve) => {
    const fallback = { ok: false as const, error: 'Could not save decision right now.' };
    try {
      const child = execFile(cfg.runner, ['repo-index', 'decision', '--json-request'], {
        cwd: home,
        timeout: 4000,
        maxBuffer: 32768,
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
          if (parsed && parsed.ok === true && typeof parsed.id === 'number') {
            return resolve(parsed);
          }
          if (parsed && typeof parsed.error === 'string') {
            return resolve({ ok: false, error: parsed.error });
          }
        } catch { /* fall through */ }
        resolve(fallback);
      });
      child.stdin?.on('error', () => resolve(fallback));
      child.stdin?.end(JSON.stringify(request));
    } catch {
      resolve(fallback);
    }
  });
}

export type RepoIndexFilteredCandidate = {
  observationId: number;
  path: string;
  title: string;
  approach: string;
  reason: string;
  evidence: string;
  date: string | null;
};

export type FilterRepoIndexCandidatesResult =
  | {
    ok: true;
    candidates: RepoIndexFilteredCandidate[];
    alreadyCurrentIds?: number[];
    unsupported?: boolean;
  }
  | { ok: false; error: string };

export async function filterRepoIndexCandidates(
  request: { root: string; observations: readonly unknown[] },
  home = homedir(),
): Promise<FilterRepoIndexCandidatesResult> {
  const cfg = enrollment(home);
  if (!cfg) return { ok: false, error: 'No local repository index is enrolled yet.' };
  if (!cfg.candidatesSupported) {
    return { ok: true, candidates: [], unsupported: true };
  }
  return new Promise((resolve) => {
    const fallback = { ok: false as const, error: 'Could not filter repository decision candidates right now.' };
    try {
      const child = execFile(cfg.runner, ['repo-index', 'filter-candidates', '--json-request'], {
        cwd: home,
        timeout: 4000,
        maxBuffer: 256 * 1024,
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
          if (parsed && parsed.ok === true && Array.isArray(parsed.candidates)) {
            const alreadyCurrentIds = Array.isArray(parsed.alreadyCurrentIds)
              ? parsed.alreadyCurrentIds.filter((id: unknown): id is number => typeof id === 'number')
              : undefined;
            return resolve({ ok: true, candidates: parsed.candidates, alreadyCurrentIds });
          }
          if (parsed && typeof parsed.error === 'string') {
            return resolve({ ok: false, error: parsed.error });
          }
        } catch { /* fall through */ }
        resolve(fallback);
      });
      child.stdin?.on('error', () => resolve(fallback));
      child.stdin?.end(JSON.stringify(request));
    } catch {
      resolve(fallback);
    }
  });
}

export async function enrollRepoIndexRepo(
  request: {
    root: string;
    recall?: boolean;
    watch?: boolean;
    confirmRuntimeInstall?: boolean;
  },
  home = homedir(),
): Promise<
  | { ok: true; root: string; folders: string[]; recall: boolean; watch: boolean; scanned: number; errors: number }
  | { ok: false; error: string; needsRuntimeInstall?: boolean }
> {
  const runtime = resolveRepoIndexRuntime(home);
  if (!runtime.canSetupInApp || !runtime.runner) {
    return {
      ok: false,
      error: 'In-app setup is not available in this installation. Run `npx claude-mem repo-index setup` in a terminal.',
    };
  }
  if (runtime.needsRuntimeInstall && request.confirmRuntimeInstall !== true) {
    return {
      ok: false,
      needsRuntimeInstall: true,
      error: 'Confirm preparing the isolated local Python runtime before enabling.',
    };
  }
  const runner = runtime.runner;
  return new Promise((resolve) => {
    const fallback = { ok: false as const, error: 'Could not enable local repository indexing right now.' };
    try {
      const child = execFile(runner, ['repo-index', 'enroll', '--json-request'], {
        cwd: home,
        timeout: runtime.needsRuntimeInstall ? 120_000 : 60_000,
        maxBuffer: 65536,
        // SIGKILL would leave a half-built runtime folder that blocks every later setup;
        // runtime.py removes it on SIGTERM.
        killSignal: runtime.needsRuntimeInstall ? 'SIGTERM' : 'SIGKILL',
        env: sanitizeEnv({
          ...process.env,
          HOME: home,
          CMEM_REPO_HOME: join(home, '.claude-mem-lab', 'ri'),
          CLAUDE_MEM_DATA_DIR: paths.dataDir(),
          ...(request.confirmRuntimeInstall ? { CMEM_REPO_CONFIRM_RUNTIME_INSTALL: '1' } : {}),
        }),
      }, (err, stdout) => {
        if (err) {
          try {
            const parsed = JSON.parse(stdout);
            if (parsed && typeof parsed.error === 'string') return resolve({ ok: false, error: parsed.error });
          } catch { /* ignore */ }
          return resolve(fallback);
        }
        try {
          const parsed = JSON.parse(stdout);
          if (parsed && parsed.ok === true && typeof parsed.root === 'string') {
            return resolve(parsed);
          }
          if (parsed && typeof parsed.error === 'string') {
            return resolve({ ok: false, error: parsed.error });
          }
        } catch { /* fall through */ }
        resolve(fallback);
      });
      child.stdin?.on('error', () => resolve(fallback));
      child.stdin?.end(JSON.stringify({
        root: request.root,
        ...(typeof request.recall === 'boolean' ? { recall: request.recall } : {}),
        ...(typeof request.watch === 'boolean' ? { watch: request.watch } : {}),
      }));
    } catch {
      resolve(fallback);
    }
  });
}

export async function unenrollRepoIndexRepo(
  request: { root?: string; disableAll?: boolean; forget?: boolean },
  home = homedir(),
): Promise<{ ok: true; disabled: boolean; folders: string[] } | { ok: false; error: string }> {
  const cfg = enrollment(home);
  if (!cfg) return { ok: true, disabled: true, folders: [] };
  if (!cfg.manageSupported) {
    if (!request.disableAll) {
      return {
        ok: false,
        error: 'Re-run `npx claude-mem repo-index setup` to upgrade the local runner before removing one repository.',
      };
    }
    const args = ['repo-index', 'disable', ...(request.forget ? ['--forget'] : [])];
    return new Promise((resolve) => {
      try {
        execFile(cfg.runner, args, {
          cwd: home,
          timeout: 10_000,
          maxBuffer: 16384,
          killSignal: 'SIGKILL',
          env: sanitizeEnv({
            ...process.env,
            HOME: home,
            CMEM_REPO_HOME: join(home, '.claude-mem-lab', 'ri'),
            CLAUDE_MEM_DATA_DIR: paths.dataDir(),
          }),
        }, (err) => {
          if (err) return resolve({ ok: false, error: 'Could not disable local repository indexing right now.' });
          resolve({ ok: true, disabled: true, folders: [] });
        });
      } catch {
        resolve({ ok: false, error: 'Could not disable local repository indexing right now.' });
      }
    });
  }
  return new Promise((resolve) => {
    const fallback = { ok: false as const, error: 'Could not update local repository enrollment right now.' };
    try {
      const child = execFile(cfg.runner, ['repo-index', 'unenroll', '--json-request'], {
        cwd: home,
        timeout: 15_000,
        maxBuffer: 32768,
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
          if (parsed && parsed.ok === true) {
            return resolve({
              ok: true,
              disabled: Boolean(parsed.disabled),
              folders: Array.isArray(parsed.folders) ? parsed.folders : [],
            });
          }
          if (parsed && typeof parsed.error === 'string') {
            return resolve({ ok: false, error: parsed.error });
          }
        } catch { /* fall through */ }
        resolve(fallback);
      });
      child.stdin?.on('error', () => resolve(fallback));
      child.stdin?.end(JSON.stringify(request));
    } catch {
      resolve(fallback);
    }
  });
}

export async function previewRepoIndexRecall(
  request: { root: string; prompt: string },
  home = homedir(),
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const cfg = enrollment(home);
  if (!cfg) return { ok: false, error: 'No local repository index is enrolled yet.' };
  if (!cfg.uiSupported) {
    return { ok: false, error: 'Re-run `npx claude-mem repo-index setup` to upgrade the local runner first.' };
  }
  return new Promise((resolve) => {
    const fallback = { ok: false as const, error: 'Could not preview local recall right now.' };
    try {
      const child = execFile(cfg.runner, ['repo-index', 'preview', '--json-request'], {
        cwd: home,
        timeout: 4000,
        maxBuffer: 16384,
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
          if (parsed && parsed.ok === true && typeof parsed.text === 'string') {
            return resolve({ ok: true, text: parsed.text });
          }
          if (parsed && typeof parsed.error === 'string') {
            return resolve({ ok: false, error: parsed.error });
          }
        } catch { /* fall through */ }
        resolve(fallback);
      });
      child.stdin?.on('error', () => resolve(fallback));
      child.stdin?.end(JSON.stringify(request));
    } catch {
      resolve(fallback);
    }
  });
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
