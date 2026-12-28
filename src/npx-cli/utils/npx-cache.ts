import { lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, type Dirent } from 'fs';
import { homedir } from 'os';
import path, { basename, isAbsolute, join, relative, resolve, sep } from 'path';
import { readAutoUpdateStateFile, readInFlightAttempt, AUTO_UPDATE_STATE_FILENAME } from '../../services/auto-update/auto-update-state-file.js';
import { AUTO_UPDATE_SUPERVISOR_DEADLINE_MS } from '../../services/auto-update/auto-update-deadlines.js';
import { resolveDataDir } from '../../shared/data-dir.js';
import { isPidAlive } from '../../supervisor/process-registry.js';
import { isDirectChildPath, isVersionDirectoryName } from './prune-cache.js';

// Keep only the newest claude-mem version in the npx cache: older versions are superseded copies nothing resolves to.
export const DEFAULT_NPX_KEEP_VERSIONS = 1;

// 24 h spans one npx download/install invocation: an entry created or modified
// less than a day ago can belong to a concurrent run, while older mtimes are
// finished invocations. This protects freshness, not usage; active updates are
// guarded separately below.
export const DEFAULT_NPX_GRACE_MS = 24 * 60 * 60 * 1000;

export interface NpxCacheEntry {
  key: string;
  path: string;
  version: string;
  mtimeMs: number;
  dev: number;
  ino: number;
}

export type NpxCacheKeepReason = 'newest-version' | 'running-cli' | 'recent';

export interface NpxCachePrunePlan {
  keep: { entry: NpxCacheEntry; reason: NpxCacheKeepReason }[];
  prune: NpxCacheEntry[];
}

export interface NpxCacheRemovalResult {
  removed: NpxCacheEntry[];
  failed: { entry: NpxCacheEntry; reason: string }[];
}

export interface NpxPruneOutcome {
  blocked: { reason: string } | null;
  entries: NpxCacheEntry[];
  plan: NpxCachePrunePlan | null;
  result: NpxCacheRemovalResult | null;
}

function canonicalPath(filePath: string): string {
  const resolved = resolve(filePath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function canonicalizeWithMissingTail(filePath: string): string {
  const resolved = resolve(filePath);
  let probe = resolved;
  const tail: string[] = [];
  while (true) {
    try {
      const real = realpathSync(probe);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch {
      const parent = path.dirname(probe);
      if (parent === probe) return resolved;
      tail.push(path.basename(probe));
      probe = parent;
    }
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isClaudeMemPackageSpec(spec: string): boolean {
  if (spec.startsWith('@')) {
    const slash = spec.indexOf('/');
    if (slash < 0) return false;
    const versionAt = spec.indexOf('@', slash);
    return (versionAt < 0 ? spec : spec.slice(0, versionAt)) === 'claude-mem';
  }
  const versionAt = spec.indexOf('@');
  return (versionAt < 0 ? spec : spec.slice(0, versionAt)) === 'claude-mem';
}

/**
 * An npx cache entry can request several packages (npm exec --package=a --package=b).
 * Removing the entry would delete every package in it, so only entries whose own
 * requested packages are exactly claude-mem are ever measured or removed.
 */
function isClaudeMemOnlyEntry(entryDir: string): boolean {
  let root: unknown;
  try {
    root = JSON.parse(readFileSync(join(entryDir, 'package.json'), 'utf-8'));
  } catch {
    return false;
  }
  if (root === null || typeof root !== 'object' || Array.isArray(root)) return false;
  const { dependencies, _npx: npxMeta } = root as { dependencies?: unknown; _npx?: unknown };
  if (dependencies === null || typeof dependencies !== 'object' || Array.isArray(dependencies)) return false;
  const depNames = Object.keys(dependencies as Record<string, unknown>);
  if (depNames.length !== 1 || depNames[0] !== 'claude-mem') return false;
  if (!isNonEmptyString((dependencies as Record<string, unknown>)['claude-mem'])) return false;
  if (npxMeta !== undefined) {
    if (npxMeta === null || typeof npxMeta !== 'object' || Array.isArray(npxMeta)) return false;
    const packages = (npxMeta as { packages?: unknown }).packages;
    if (packages !== undefined) {
      if (!Array.isArray(packages) || packages.length === 0) return false;
      if (!packages.every(pkg => typeof pkg === 'string' && isClaudeMemPackageSpec(pkg))) return false;
    }
  }
  return true;
}

export function resolveNpmCacheRoot(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  let custom: string | undefined;
  if (isNonEmptyString(env.npm_config_cache)) {
    custom = env.npm_config_cache;
  } else {
    const matchingKey = Object.keys(env)
      .filter(key => key.toLowerCase() === 'npm_config_cache' && isNonEmptyString(env[key]))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0];
    if (matchingKey !== undefined) custom = env[matchingKey];
  }
  if (custom !== undefined) {
    if (custom === '~') return p.join(home);
    if (custom.startsWith('~/') || (platform === 'win32' && custom.startsWith('~\\'))) {
      return p.join(home, custom.slice(2));
    }
    return custom;
  }
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || env.LocalAppData || p.join(home, 'AppData', 'Local');
    return p.join(base, 'npm-cache');
  }
  return p.join(home, '.npm');
}

function parseNpxVersion(version: string): { base: [number, number, number]; prerelease: string[] | null } {
  const dash = version.indexOf('-');
  const basePart = dash === -1 ? version : version.slice(0, dash);
  const parts = basePart.split('.');
  return {
    base: [Number(parts[0]) || 0, Number(parts[1]) || 0, Number(parts[2]) || 0],
    prerelease: dash === -1 ? null : version.slice(dash + 1).split('.'),
  };
}

function comparePrereleaseIdentifiers(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const left = a[i];
    const right = b[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
      const leftNumber = BigInt(left);
      const rightNumber = BigInt(right);
      if (leftNumber !== rightNumber) return leftNumber < rightNumber ? -1 : 1;
      continue;
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

// Descending (newest first), matching compareVersionsDescending on release
// bases but ranking numeric prerelease identifiers (beta.10 before beta.9).
export function compareNpxVersionsDescending(a: string, b: string): number {
  const left = parseNpxVersion(a);
  const right = parseNpxVersion(b);
  for (let i = 0; i < 3; i++) {
    if (left.base[i] !== right.base[i]) return right.base[i] - left.base[i];
  }
  if (left.prerelease === null && right.prerelease === null) return 0;
  if (left.prerelease === null) return -1;
  if (right.prerelease === null) return 1;
  return -comparePrereleaseIdentifiers(left.prerelease, right.prerelease);
}

function compareEntries(a: NpxCacheEntry, b: NpxCacheEntry): number {
  const byVersion = compareNpxVersionsDescending(a.version, b.version);
  if (byVersion !== 0) return byVersion;
  if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function readNpxDirectoryChildren(npxRoot: string): Dirent[] | null {
  try {
    return readdirSync(npxRoot, { withFileTypes: true });
  } catch {
    return null;
  }
}

export function readNpxCacheEntries(npxRoot: string): NpxCacheEntry[] {
  const children = readNpxDirectoryChildren(npxRoot);
  if (children === null) return [];
  const entries: NpxCacheEntry[] = [];
  for (const child of children) {
    if (!child.isDirectory()) continue;
    const key = child.name;
    try {
      const entryDir = join(npxRoot, key);
      const manifest = JSON.parse(
        readFileSync(join(entryDir, 'node_modules', 'claude-mem', 'package.json'), 'utf-8'),
      ) as { name?: unknown; version?: unknown } | null;
      if (manifest === null || manifest.name !== 'claude-mem') continue;
      if (typeof manifest.version !== 'string' || !isVersionDirectoryName(manifest.version)) continue;
      if (!isClaudeMemOnlyEntry(entryDir)) continue;
      const st = statSync(entryDir);
      entries.push({
        key,
        path: canonicalPath(entryDir),
        version: manifest.version,
        mtimeMs: st.mtimeMs,
        dev: st.dev,
        ino: st.ino,
      });
    } catch {
      // Unreadable or malformed entries are ignored, never guessed at.
    }
  }
  return entries.sort(compareEntries);
}

/**
 * Decide which npx cache entries to keep and which to prune. Pure: no filesystem access.
 * Both entry.path and runningScriptPath must be canonicalized by the caller; containment is
 * pure string/segment comparison only.
 */
export function planNpxCachePrune(
  entries: readonly NpxCacheEntry[],
  options: { keepVersions?: number; now: number; graceMs?: number; runningScriptPath?: string | null },
): NpxCachePrunePlan {
  const sorted = [...entries].sort(compareEntries);
  const requestedKept = options.keepVersions;
  const keepVersions = Math.max(1, Math.floor(Number.isFinite(requestedKept) ? requestedKept! : DEFAULT_NPX_KEEP_VERSIONS));
  const graceMs = options.graceMs ?? DEFAULT_NPX_GRACE_MS;
  const distinctVersions = [...new Set(sorted.map(entry => entry.version))].sort(compareNpxVersionsDescending);
  const keptVersions = new Set(distinctVersions.slice(0, keepVersions));
  const running = options.runningScriptPath && options.runningScriptPath.length > 0
    ? resolve(options.runningScriptPath)
    : null;
  const keep: { entry: NpxCacheEntry; reason: NpxCacheKeepReason }[] = [];
  const prune: NpxCacheEntry[] = [];
  for (const entry of sorted) {
    let reason: NpxCacheKeepReason | null = null;
    if (keptVersions.has(entry.version)) {
      reason = 'newest-version';
    } else if (running !== null) {
      const rel = relative(entry.path, running);
      const isInsideEntry = rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
      if (isInsideEntry) reason = 'running-cli';
    }
    if (reason === null && options.now - entry.mtimeMs < graceMs) reason = 'recent';
    if (reason !== null) keep.push({ entry, reason });
    else prune.push(entry);
  }
  return { keep, prune };
}

function isSinglePathSegment(key: string): boolean {
  if (!key || key === '.' || key === '..') return false;
  if (key.includes('/') || key.includes('\\')) return false;
  if (/^[A-Za-z]:/.test(key)) return false;
  return basename(key) === key;
}

function resolveNpxRootReal(npxRoot: string): { real: string } | { error: string } {
  try {
    return { real: realpathSync(resolve(npxRoot)) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export function removeNpxCacheEntries(npxRoot: string, entries: readonly NpxCacheEntry[]): NpxCacheRemovalResult {
  const removed: NpxCacheEntry[] = [];
  const failed: { entry: NpxCacheEntry; reason: string }[] = [];
  const resolvedRoot = resolveNpxRootReal(npxRoot);
  if ('error' in resolvedRoot) {
    const reason = `could not resolve the npx cache root: ${resolvedRoot.error}`;
    return { removed, failed: entries.map(entry => ({ entry, reason })) };
  }
  const rootReal = resolvedRoot.real;
  for (const entry of entries) {
    try {
      if (!isSinglePathSegment(entry.key)) {
        failed.push({ entry, reason: 'key is not a single path segment' });
        continue;
      }
      const candidate = resolve(rootReal, entry.key);
      if (!isDirectChildPath(rootReal, candidate)) {
        failed.push({ entry, reason: 'entry is not a direct child of the npx cache root' });
        continue;
      }
      const info = lstatSync(candidate);
      if (!info.isDirectory() || info.isSymbolicLink()) {
        failed.push({ entry, reason: 'entry is not a real directory' });
        continue;
      }
      const candidateReal = realpathSync(candidate);
      if (!isDirectChildPath(rootReal, candidateReal)) {
        failed.push({ entry, reason: 'entry resolves outside the npx cache root' });
        continue;
      }
      const manifest = JSON.parse(
        readFileSync(join(candidate, 'node_modules', 'claude-mem', 'package.json'), 'utf-8'),
      ) as { name?: unknown; version?: unknown } | null;
      if (manifest === null || manifest.name !== 'claude-mem') {
        failed.push({ entry, reason: 'entry is no longer a claude-mem package' });
        continue;
      }
      if (manifest.version !== entry.version) {
        failed.push({ entry, reason: `entry version changed to ${String(manifest.version)}` });
        continue;
      }
      if (!isClaudeMemOnlyEntry(candidate)) {
        failed.push({ entry, reason: 'entry is shared with other packages or has no claude-mem-only manifest' });
        continue;
      }
      const current = statSync(candidate);
      if (current.dev !== entry.dev || (entry.ino !== 0 && current.ino !== entry.ino)) {
        failed.push({ entry, reason: 'entry directory identity changed since it was read' });
        continue;
      }
      rmSync(candidate, { recursive: true, force: true });
      removed.push(entry);
    } catch (error) {
      failed.push({ entry, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { removed, failed };
}

export function pruneNpxCacheSafely(options: {
  npxRoot: string;
  keepVersions?: number;
  graceMs?: number;
  now?: number;
  dryRun?: boolean;
  runningScriptPath?: string | null;
  dataDir?: string;
  isProcessAlive?: (pid: number) => boolean;
}): NpxPruneOutcome {
  const now = options.now ?? Date.now();
  const dataDir = options.dataDir ?? resolveDataDir();
  const isProcessAlive = options.isProcessAlive ?? isPidAlive;
  const blocked = (reason: string): NpxPruneOutcome => ({ blocked: { reason }, entries: [], plan: null, result: null });

  let stateRead;
  try {
    stateRead = readAutoUpdateStateFile(join(dataDir, AUTO_UPDATE_STATE_FILENAME));
  } catch {
    return blocked('auto-update state is unreadable');
  }
  if (stateRead.problem !== null) return blocked('auto-update state is corrupt');
  const attempt = stateRead.state.inFlightAttempt;
  if (attempt !== null) {
    const reading = readInFlightAttempt(attempt, now, isProcessAlive);
    if (reading === 'running') return blocked('an automatic update is in progress');
    if (reading === 'interrupted') {
      // A dead supervisor can leave its installer running (gate 3 waits the same deadline).
      const ageMs = Math.abs(now - attempt.startedAt);
      const deadlineMs = attempt.supervisorDeadlineMs ?? AUTO_UPDATE_SUPERVISOR_DEADLINE_MS;
      if (ageMs <= deadlineMs) return blocked('an automatic update may still be running');
    }
  }
  const lastOutcome = stateRead.state.lastAttemptOutcome;
  if (lastOutcome !== null && lastOutcome.failureStage === 'installer-still-running' && lastOutcome.resolvedAt === undefined) {
    return blocked('an automatic update outcome is unresolved (installer still running)');
  }

  const entries = readNpxCacheEntries(options.npxRoot);
  const rawRunningScript = options.runningScriptPath !== undefined
    ? options.runningScriptPath
    : (process.argv[1] ?? null);
  const runningScriptPath = rawRunningScript ? canonicalizeWithMissingTail(rawRunningScript) : null;
  const plan = planNpxCachePrune(entries, {
    keepVersions: options.keepVersions ?? DEFAULT_NPX_KEEP_VERSIONS,
    graceMs: options.graceMs ?? DEFAULT_NPX_GRACE_MS,
    now,
    runningScriptPath,
  });
  if (options.dryRun) return { blocked: null, entries, plan, result: null };
  const result = removeNpxCacheEntries(options.npxRoot, plan.prune);
  return { blocked: null, entries, plan, result };
}
