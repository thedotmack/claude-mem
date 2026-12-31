import path from 'path';
import { existsSync, realpathSync, statSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { execFileSync } from 'child_process';
import { isAbsoluteFilesystemPath } from '../shared/project-path.js';
import { expandHome } from '../shared/expand-home.js';
import { GIT_PROBE_TIMEOUT_MS } from '../shared/git-probe-timeout.js';
import { CLAUDE_CONFIG_DIR, USER_SETTINGS_PATH } from '../shared/paths.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../shared/SettingsDefaultsManager.js';
import { logger } from './logger.js';
import { locateGitRepository } from './git-head.js';
import { detectWorktree, type WorktreeInfo } from './worktree.js';
import { matchProjectEnvironment, parseProjectEnvironments, type ProjectEnvironment } from './project-environments.js';

const CLAUDE_PROJECT_DIR_ENV = 'CLAUDE_PROJECT_DIR';
const UNKNOWN_PROJECT_NAME = 'unknown-project';

/**
 * Resolve the anchor directory for a Claude Code hook payload: prefer
 * `CLAUDE_PROJECT_DIR` (the directory Claude Code declares for the session) over
 * the raw hook cwd, so SDK/subagent temp cwds never become the project identity
 * (#3437). Returns `null` when neither a declared project dir nor a usable cwd
 * exists. Scoped to the hook adapter boundary — callers that already hold an
 * authoritative cwd (worker, transcript, worktree) must not route through this.
 */
export function resolveHookProjectPath(cwd: string | null | undefined): string | null {
  const claudeProjectDir = process.env[CLAUDE_PROJECT_DIR_ENV];
  if (claudeProjectDir?.trim()) {
    return claudeProjectDir;
  }
  if (!cwd || cwd.trim() === '') {
    return null;
  }
  return cwd;
}

// Git can block in getcwd before it even looks at a repository. These probes
// also run on the worker's HTTP thread. Bound each child and avoid paying
// the timeout again for every row of a batch from the same directory.
// 30 s: one stuck directory holds the thread for at most 5 s in every 35, and
// its real name is back within 30 s of git recovering.
const GIT_TIMEOUT_FALLBACK_MS = 30_000;
// Each entry costs a 5 s synchronous timeout, so at most 7 can be unexpired at
// once. The cap only drops expired entries of directories never asked about
// again, so a long-lived worker's map stays small.
const MAX_GIT_TIMEOUT_ENTRIES = 128;
const gitTimeouts = new Map<string, number>();
function projectGit(dir: string, args: string[], deadlineAt?: number): string | null {
  const timeout = deadlineAt === undefined ? GIT_PROBE_TIMEOUT_MS : Math.min(GIT_PROBE_TIMEOUT_MS, deadlineAt - Date.now());
  if (timeout <= 0) return null;
  const retryAt = gitTimeouts.get(dir);
  if (retryAt !== undefined && retryAt > Date.now()) return null;
  gitTimeouts.delete(dir);
  try {
    return execFileSync('git', args, {
      cwd: dir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true, timeout, killSignal: 'SIGKILL',
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ETIMEDOUT') {
      if (deadlineAt !== undefined) throw error;
      if (gitTimeouts.size >= MAX_GIT_TIMEOUT_ENTRIES) gitTimeouts.delete(gitTimeouts.keys().next().value!);
      gitTimeouts.set(dir, Date.now() + GIT_TIMEOUT_FALLBACK_MS);
      logger.warn('PROJECT_NAME', 'Git project lookup timed out. Using the path fallback for 30 seconds.');
      return null;
    }
    throw error;
  }
}

/**
 * Resolve the git repository ROOT for a directory, so a project's name is
 * stable across its subdirectories and worktrees (#2663). Returns the absolute
 * repo-root path, or null when `dir` is not inside a git repo (or git is
 * unavailable). `--show-toplevel` resolves to the working-tree root even when
 * invoked from a worktree or a nested subdirectory.
 */
function probeGitRepoRoot(dir: string, deadlineAt?: number): string | null {
  try {
    const root = projectGit(dir, ['rev-parse', '--show-toplevel'], deadlineAt)?.replace(/\n$/, '');
    // Git adds one LF. Whitespace before it belongs to the checkout path:
    // trim() collapses distinct repositories and can point worktree detection
    // at a different checkout (for example `topic ` versus `topic`).
    return root || null;
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    // Not a git repo, git not installed, or dir does not exist — fall back further.
    logger.debug('PROJECT_NAME', 'git rev-parse failed, falling back to non-git root', { dir }, err);
    return null;
  }
}

/**
 * The nearest `.git` (folder, or a worktree's or submodule's file) at or above
 * `dir`, or null. Only file checks, so it is cheap enough to run on every
 * lookup. It never names a root itself; it tells a cached answer from a stale one.
 */
function nearestGitEntry(dir: string): string | null {
  let current = dir;
  for (;;) {
    const entry = path.join(current, '.git');
    if (existsSync(entry)) return entry;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

// The same directories are asked for again and again: the worker resolves a
// project on every event (#8121), and one work-view read resolves one per
// stored session (#8119). Remember git's answer for as long as the nearest
// `.git` stays the same, so a `git init`, a new worktree or a removed checkout
// is seen at once, even in a worker that runs for days. A miss (not a repo, git
// unavailable) can also end without a new `.git`, so it is re-asked after the
// same 30 s the timeout fallback waits.
// 512: well above the ~60 folders the reports counted, and an entry is only a
// few short strings. Going over it costs a repeated git call, never a wrong answer.
const MAX_GIT_ROOT_CACHE_ENTRIES = 512;
const gitRoots = new Map<string, { root: string | null; gitEntry: string | null; expiresAtMs: number }>();

function findGitRepoRoot(dir: string, deadlineAt?: number): string | null {
  // Git resolves symlinks in its working directory, so key and walk the real path.
  const key = realpathOrSelf(path.resolve(dir));
  const gitEntry = nearestGitEntry(key);
  const cached = gitRoots.get(key);
  if (cached && cached.gitEntry === gitEntry && cached.expiresAtMs > Date.now()) return cached.root;
  gitRoots.delete(key);
  const root = probeGitRepoRoot(dir, deadlineAt);
  if (deadlineAt !== undefined) return root;
  if (gitRoots.size >= MAX_GIT_ROOT_CACHE_ENTRIES) gitRoots.delete(gitRoots.keys().next().value!);
  gitRoots.set(key, { root, gitEntry, expiresAtMs: root === null ? Date.now() + GIT_TIMEOUT_FALLBACK_MS : Number.POSITIVE_INFINITY });
  return root;
}

/**
 * Explicit claude-mem project-root markers (#3194, plan-20 step 1). Outside a
 * git repo, the nearest ancestor holding one names the project, so launches
 * from any of its subdirectories share one key. Only explicit claude-mem files
 * count: generic manifests (package.json, CLAUDE.md, ...) sit in home
 * directories and nested packages, and treating them as roots would silently
 * re-key memory users already have.
 */
const PROJECT_ROOT_MARKERS = ['.claude-mem-project', '.claude-mem.json'] as const;

/** Upper bound on the marker walk; real directory trees are far shallower. */
const MAX_MARKER_WALK_DEPTH = 64;

export function realpathOrSelf(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

function isWithin(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * Directories that never name a project. The walk stops before reaching one:
 * a marker in $HOME, TMPDIR or at the filesystem root would collapse every
 * non-git directory below it into a single bucket. Claude's config directory
 * (plugins and marketplaces live there) is excluded entirely.
 */
export function markerWalkStops(): string[] {
  return [homedir(), tmpdir(), CLAUDE_CONFIG_DIR].flatMap(dir => {
    const resolved = path.resolve(dir);
    return [resolved, realpathOrSelf(resolved)];
  });
}

/**
 * Walk up from `dir` to the nearest ancestor holding a project-root marker.
 * Returns that directory, or null when the walk reaches a stop directory or the
 * filesystem root first.
 */
function findMarkerProjectRoot(dir: string): string | null {
  const stops = markerWalkStops();
  let current = path.resolve(dir);
  const configDirs = [path.resolve(CLAUDE_CONFIG_DIR), realpathOrSelf(path.resolve(CLAUDE_CONFIG_DIR))];
  if (configDirs.some(configDir => isWithin(current, configDir))) {
    return null;
  }

  for (let depth = 0; depth < MAX_MARKER_WALK_DEPTH; depth++) {
    if (stops.includes(current)) {
      return null;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null; // filesystem root
    }
    if (PROJECT_ROOT_MARKERS.some(marker => existsSync(path.join(current, marker)))) {
      return current;
    }
    current = parent;
  }
  return null;
}

/** Exact checkout or explicit project marker. Unlike a display key, this is an on-disk scope. */
export function localWorkspaceRoot(dir: string): string | null {
  return findGitRepoRoot(dir) ?? findMarkerProjectRoot(dir);
}

const WINDOWS_DRIVE_PREFIX_PATTERN = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_PREFIX_PATTERN = /^\\\\/;
const WINDOWS_DRIVE_ROOT_PATTERN = /^([A-Za-z]):/;

function isWindowsPath(value: string): boolean {
  return WINDOWS_DRIVE_PREFIX_PATTERN.test(value) || WINDOWS_UNC_PREFIX_PATTERN.test(value);
}

function windowsPathProjectName(value: string): string | null {
  const basename = path.win32.basename(value);
  if (basename) return basename;
  const driveMatch = value.match(WINDOWS_DRIVE_ROOT_PATTERN);
  return driveMatch ? `drive-${driveMatch[1].toUpperCase()}` : null;
}

/**
 * #7674 — a POSIX worker used to name a Windows client's directory with POSIX
 * rules, so `C:\Users\alice\Repo` was stored under that whole path. Keep the
 * key those rows sit under readable, so naming it `Repo` now never hides them.
 * Writes use the primary only. Null on Windows hosts, which always used win32
 * rules, and when the old key equals the new one (forward-slash paths).
 */
function posixWorkerWindowsPathLegacyKey(nameSource: string, primary: string): string | null {
  if (process.platform === 'win32' || !isWindowsPath(nameSource)) return null;
  const legacyKey = path.posix.basename(nameSource);
  return legacyKey && legacyKey !== primary ? legacyKey : null;
}

/** The project name for the directory that names it (git toplevel, marker root, or cwd). */
function projectNameFromSource(cwd: string, nameSource: string): string {
  if (isWindowsPath(nameSource)) {
    const projectName = windowsPathProjectName(nameSource);
    if (projectName) {
      if (!path.win32.basename(nameSource)) {
        logger.info('PROJECT_NAME', 'Drive root detected', { cwd, projectName });
      }
      return projectName;
    }
  } else {
    const basename = path.basename(nameSource);
    if (basename) return basename;
  }

  logger.warn('PROJECT_NAME', 'Root directory detected, using fallback', { cwd });
  return UNKNOWN_PROJECT_NAME;
}

const PROJECT_NAME_SOURCE_SETTING = 'CLAUDE_MEM_PROJECT_NAME_SOURCE';

/**
 * Identity settings, read live. Hooks are short-lived, but the worker resolves
 * projects for its whole lifetime, and a copy cached at startup would keep
 * writing under the old identity after the user switched modes. Re-parsed only
 * when settings.json changes, so the hot path pays one stat.
 */
let identitySettingsCache: { mtimeMs: number; settings: SettingsDefaults } | null = null;

function settingsFileMtimeMs(): number {
  try {
    return statSync(USER_SETTINGS_PATH).mtimeMs;
  } catch {
    return -1;
  }
}

function readIdentitySettings(): SettingsDefaults {
  const mtimeMs = settingsFileMtimeMs();
  if (mtimeMs === -1) {
    // No settings file yet: the defaults. Resolving a project name runs inside
    // every hook and must never write files, and loadFromFile creates a missing
    // settings.json (announcing it on stderr). Callers read env overrides first.
    return SettingsDefaultsManager.getAllDefaults();
  }
  if (identitySettingsCache && identitySettingsCache.mtimeMs === mtimeMs) {
    return identitySettingsCache.settings;
  }
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  identitySettingsCache = { mtimeMs: settingsFileMtimeMs(), settings };
  return settings;
}

export function useGitRemoteProjectNames(): boolean {
  const source = process.env[PROJECT_NAME_SOURCE_SETTING] ?? readIdentitySettings().CLAUDE_MEM_PROJECT_NAME_SOURCE;
  return String(source ?? 'path').trim().toLowerCase() === 'git-remote';
}

const PROJECT_ENVIRONMENTS_SETTING = 'CLAUDE_MEM_PROJECT_ENVIRONMENTS';
let environmentsCache: { raw: unknown; environments: ProjectEnvironment[] } | null = null;

/**
 * Named environments (CLAUDE_MEM_PROJECT_ENVIRONMENTS, env wins), read live
 * like the other identity settings and re-parsed only when the raw value
 * changes, so invalid legacy values warn once rather than on every resolution.
 */
export function loadProjectEnvironments(): ProjectEnvironment[] {
  const raw = process.env[PROJECT_ENVIRONMENTS_SETTING] ?? readIdentitySettings().CLAUDE_MEM_PROJECT_ENVIRONMENTS;
  if (!environmentsCache || environmentsCache.raw !== raw) {
    environmentsCache = { raw, environments: parseProjectEnvironments(raw) };
  }
  return environmentsCache.environments;
}

/**
 * Pure parser: turn a git remote URL into an `org/repo` slug. Handles scp-style
 * (`git@host:org/repo.git`, `host:org/repo`) and URL forms
 * (`https://host[:port]/org/repo.git`, `ssh://git@host/org/repo`), with or
 * without a trailing slash or `.git`. Returns the last two path segments, a
 * single segment when that is all there is, or null for an empty URL, a bare
 * host, or a local remote (`file://`, an absolute or relative path): those name
 * a directory on this machine, not a repository identity. Exported for tests.
 */
export function parseOriginUrlToSlug(url: string): string | null {
  return remoteProjectKeys(url)?.primary ?? null;
}

type RemoteProjectKeys = { primary: string; legacy?: string | null };

function remoteProjectKeys(url: string): RemoteProjectKeys | null {
  const trimmed = (url ?? '').trim();
  if (!trimmed) return null;
  const isLocal = /^file:/i.test(trimmed)
    || trimmed.startsWith('/')
    || trimmed.startsWith('.')
    || trimmed.startsWith('~')
    || trimmed.startsWith('\\\\')
    || /^[a-z]:[\\/]/i.test(trimmed);
  if (isLocal) return null;

  // Trailing slashes first, then `.git`, so `repo.git/` loses both.
  const cleaned = trimmed.replace(/\/+$/, '').replace(/\.git$/i, '');
  const urlFormMatch = cleaned.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.+)$/i);
  const scpFormMatch = urlFormMatch ? null : cleaned.match(/^(?:[^/@\s]+@)?(?:(\[[^\]/\s]+\])|[^:/\s[\]]+):(?!\/\/)(.+)$/);
  const pathPart = urlFormMatch?.[1] ?? scpFormMatch?.[2];
  if (!pathPart) return null;
  const primary = slugFromPath(pathPart);
  if (!primary) return null;

  // Older versions split scp remotes at the first colon inside the IPv6 host.
  // Keep that key for reads only, using the same path rules as the primary.
  const host = scpFormMatch?.[1];
  if (!host?.includes(':')) return { primary };
  const legacy = slugFromPath(host.slice(host.indexOf(':') + 1) + ':' + pathPart);
  return { primary, legacy };
}

function slugFromPath(pathPart: string): string | null {

  // Azure DevOps puts `_git` between the project and the repository
  // (`dev.azure.com/<org>/<project>/_git/<repo>`); it is not part of the name.
  const segments = pathPart.split('/').filter(segment => segment && segment !== '_git');
  if (segments.length >= 2) return segments.slice(-2).join('/');
  if (segments.length === 1) return segments[0];
  return null;
}

function deriveRemoteProject(repoRoot: string, deadlineAt?: number): RemoteProjectKeys | null {
  try {
    const url = projectGit(repoRoot, ['remote', 'get-url', 'origin'], deadlineAt)?.trim() ?? '';
    return remoteProjectKeys(url);
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.debug('PROJECT_NAME', 'No usable origin remote, keeping the path-based name', { repoRoot }, err);
    return null;
  }
}

// A running worker can see an origin added, changed or removed. Git replaces
// the config file on write, so even a same-size edit can change its inode.
function gitConfigStamp(repoRoot: string): string | null {
  try {
    const repo = locateGitRepository(repoRoot);
    if (!repo) return null;
    const { ino, mtimeMs, size } = statSync(path.join(repo.commonDir, 'config'));
    return `${ino}:${mtimeMs}:${size}`;
  } catch {
    return null;
  }
}

// Run git remote get-url once per checkout while its config is unchanged.
const remoteKeysByRepoRoot = new Map<string, { stamp: string | null; keys: RemoteProjectKeys | null }>();

function gitRemoteProject(repoRoot: string, deadlineAt?: number): RemoteProjectKeys | null {
  if (!useGitRemoteProjectNames()) return null;
  const stamp = gitConfigStamp(repoRoot);
  const cached = remoteKeysByRepoRoot.get(repoRoot);
  if (cached && cached.stamp === stamp) return cached.keys;
  const keys = deriveRemoteProject(repoRoot, deadlineAt);
  if (deadlineAt !== undefined) return keys;
  if (!gitTimeouts.has(repoRoot)) remoteKeysByRepoRoot.set(repoRoot, { stamp, keys });
  return keys;
}

export function getProjectName(
  cwd: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): string {
  if (!cwd || cwd.trim() === '') {
    logger.warn('PROJECT_NAME', 'Empty cwd provided, using fallback', { cwd });
    return UNKNOWN_PROJECT_NAME;
  }

  const expanded = expandHome(cwd, platform);

  // #2737 — an environment the user configured is an explicit declaration of
  // identity, so it wins over every derived name.
  const environment = matchProjectEnvironment(expanded, loadProjectEnvironments());
  if (environment) {
    return environment.name;
  }

  // #2663 — inside a repo, the git root names the project so the name is stable
  // across subdirectories and worktrees (or, opt-in, the origin slug: #2827).
  // #3194 — outside one, the nearest claude-mem marker root does; otherwise the
  // cwd basename.
  const repoRoot = findGitRepoRoot(expanded);
  const remote = repoRoot ? gitRemoteProject(repoRoot) : null;
  if (remote) {
    return remote.primary;
  }
  const nameSource = repoRoot ?? findMarkerProjectRoot(expanded) ?? expanded;
  return projectNameFromSource(cwd, nameSource);
}

/**
 * How a project key was derived: from the folder (git toplevel, worktree or
 * submodule composite, marker root, cwd), from the origin remote's slug
 * (#2827), or from a named environment (#2737). Only a folder-derived key is
 * tied to its checkout, so only its checkout's deletion says anything about it.
 */
export type ProjectKeySource = 'path' | 'git-remote' | 'environment';

const PROJECT_KEY_SOURCES: readonly ProjectKeySource[] = ['path', 'git-remote', 'environment'];

export function isProjectKeySource(value: unknown): value is ProjectKeySource {
  return typeof value === 'string' && (PROJECT_KEY_SOURCES as readonly string[]).includes(value);
}

export interface ProjectContext {
  primary: string;
  parent: string | null;
  isWorktree: boolean;
  /** Set when `primary` is a composite key for a submodule (#2842). */
  isSubmodule: boolean;
  allProjects: string[];
  /** How `primary` was derived. */
  keySource: ProjectKeySource;
}

/**
 * Build the worktree compound project key from its parent and worktree names.
 *
 * #3641 — Codex CLI puts worktrees at `~/.codex/worktrees/<id>/<repo>`, so the
 * worktree basename equals the repo name and the naive `<parent>/<worktree>`
 * key doubles to `<repo>/<repo>`. That doubled key matches neither session-start
 * injection nor search, so every observation is orphaned. A worktree named after
 * its repo adds no distinguishing information, so collapse the key to the parent
 * name alone. This is the one shared resolver — both getProjectContext and
 * ProcessManager.classifyCwdForRemap call it so the write path and the migration
 * path agree.
 */
export function buildWorktreeProjectKey(parentProjectName: string, worktreeName: string): string {
  return worktreeName === parentProjectName
    ? parentProjectName
    : `${parentProjectName}/${worktreeName}`;
}

/**
 * A submodule's key component is its path under the superproject, not its
 * basename: two nested submodules can share a leaf repo name
 * (`outer/alpha/shared` and `outer/beta/shared`), and keying on the basename
 * alone collapses them into one project whose observations overwrite each
 * other. Worktrees keep the basename — they usually live outside the parent
 * tree, where a relative path is meaningless.
 */
function submoduleLeaf(info: WorktreeInfo, repoRoot: string): string | null {
  if (!info.isSubmodule || !info.parentRepoPath) return null;
  const relative = path.relative(info.superprojectWorktreePath ?? info.parentRepoPath, repoRoot);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  return relative.split(path.sep).join('/');
}

export function getProjectContext(
  cwd: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): ProjectContext {
  return getProjectContextWithRoot(cwd, platform).context;
}

/** Reuse the resolved Git root when a caller also needs project-relative file paths. */
export function getProjectContextWithRoot(
  cwd: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
  deadlineAt?: number,
): { context: ProjectContext; repoRoot: string | null } {
  if (!cwd || cwd.trim() === '') {
    const fallback = getProjectName(cwd, platform);
    return {
      context: { primary: fallback, parent: null, isWorktree: false, isSubmodule: false, allProjects: [fallback], keySource: 'path' },
      repoRoot: null,
    };
  }

  const expandedCwd = expandHome(cwd, platform);
  // One git spawn per resolution: the toplevel both names the project and
  // anchors worktree detection. #3262 — detectWorktree stats `<dir>/.git`, which
  // only exists at the worktree root, so a session started in a subdirectory
  // must detect from the toplevel to get the parent/worktree compound key.
  const repoRoot = findGitRepoRoot(expandedCwd, deadlineAt);
  const pathContext = getPathProjectContext(cwd, expandedCwd, repoRoot);

  // #2827 — opt-in: the origin remote's `org/repo` slug names every checkout of
  // the repository (worktrees share their remotes), survives renaming the folder
  // and tells same-named repositories apart. The path-mode keys stay readable,
  // so switching modes never hides memory stored before the switch. Only when a
  // slug was actually derived: without one, path mode applies unchanged,
  // worktree compositing included.
  const remote = repoRoot ? gitRemoteProject(repoRoot, deadlineAt) : null;
  const derivedContext = remote
    ? withPrimaryKey(pathContext, remote.primary, 'git-remote',
      remote.legacy ? [...pathContext.allProjects, remote.legacy] : undefined)
    : pathContext;

  // #2737 — a configured environment wins over every derived name, and the
  // derived keys stay readable by default. An explicit inherit list replaces
  // them, letting a child project choose its own read boundary (#4782).
  const environment = matchProjectEnvironment(expandedCwd, loadProjectEnvironments());
  return {
    context: environment ? withPrimaryKey(derivedContext, environment.name, 'environment', environment.inherit) : derivedContext,
    repoRoot,
  };
}

export { isAbsoluteFilesystemPath };

/**
 * Normalize an explicitly supplied project (save_memory `project` or
 * `metadata.project`) into a project identity. An absolute filesystem path
 * names a checkout, not a project, so it reduces to a project identity.
 *
 * On a Windows host the whole path goes through `getProjectContext`, just like
 * a POSIX path, so named environments, `git-remote` slugs, worktree compound
 * keys and `.claude-mem-project` markers still apply. Native git/path
 * resolution cannot see a Windows path supplied from a non-Windows host; there
 * the path is split lexically with `path.win32`, and a root has no basename, so
 * it falls back to `drive-<LETTER>` or `unknown-project`. Non-absolute values
 * are already identities — `org/repo` slugs and plain names — and are returned
 * trimmed.
 *
 * The Windows-host branch cannot be regression-tested on a POSIX host: it is
 * selected by `process.platform`, and simulating it there would fake the
 * native git/filesystem resolution that distinguishes it from the fallback.
 */
export function normalizeExplicitProject(raw: string): string {
  const trimmed = raw.trim();
  if (!isAbsoluteFilesystemPath(trimmed)) {
    return trimmed;
  }

  // Windows-host paths name real checkouts: use the same context pipeline as
  // POSIX paths. The lexical fallback is only for Windows-shaped paths that a
  // non-Windows host cannot resolve natively.
  if (process.platform !== 'win32' && isWindowsPath(trimmed)) {
    return windowsPathProjectName(trimmed) ?? UNKNOWN_PROJECT_NAME;
  }

  return getProjectContext(trimmed).primary;
}

/** Re-key a context, retaining its read keys unless an explicit scope replaces them. */
function withPrimaryKey(
  context: ProjectContext,
  primary: string,
  keySource: ProjectKeySource,
  readKeys: string[] = context.allProjects,
): ProjectContext {
  return {
    primary,
    parent: null,
    isWorktree: context.isWorktree,
    isSubmodule: context.isSubmodule,
    allProjects: [...new Set(readKeys.filter(key => key !== primary)), primary],
    keySource,
  };
}

/**
 * The folder-based identity (CLAUDE_MEM_PROJECT_NAME_SOURCE=path), whatever
 * names the checkout now. Worktree and submodule composites only exist in this
 * mode, so worktree adoption works on these keys; every other mode keeps them
 * readable (#2827).
 */
export function getPathModeProjectContext(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): ProjectContext {
  const expandedCwd = expandHome(cwd, platform);
  return getPathProjectContext(cwd, expandedCwd, findGitRepoRoot(expandedCwd));
}

/** Path-mode identity: git toplevel (worktrees and submodules composite under their parent), marker root, or cwd. */
function getPathProjectContext(cwd: string, expandedCwd: string, repoRoot: string | null): ProjectContext {
  const markerRoot = repoRoot ? null : findMarkerProjectRoot(expandedCwd);
  const cwdProjectName = projectNameFromSource(cwd, repoRoot ?? markerRoot ?? expandedCwd);

  const checkoutRoot = repoRoot ?? expandedCwd;
  const worktreeInfo = detectWorktree(checkoutRoot);

  if ((worktreeInfo.isWorktree || worktreeInfo.isSubmodule) && worktreeInfo.parentProjectName) {
    const parent = worktreeInfo.parentProjectName;
    // Keys this checkout's rows may already be stored under, kept readable so a
    // re-key never hides existing memory; writes use the primary only.
    // - #2842: before submodules folded into their superproject, a submodule's
    //   rows were stored under its own leaf name.
    // - #3641: a worktree named after its repo now writes to the repo itself;
    //   rows written before sit under the doubled `<repo>/<repo>` key until the
    //   adoption sweep folds them into the repo (merged_into_project).
    let primary: string;
    let legacyKeys: string[];
    if (worktreeInfo.isSubmodule) {
      const leaf = submoduleLeaf(worktreeInfo, checkoutRoot);
      primary = `${parent}/${leaf ?? cwdProjectName}`;
      legacyKeys = cwdProjectName !== parent ? [cwdProjectName] : [];
      // The former raw '..' prefix check collapsed these nested paths to
      // the basename. Keep that shared historical key readable.
      if (leaf?.startsWith('..') && leaf !== cwdProjectName) {
        legacyKeys.push(`${parent}/${cwdProjectName}`);
      }
    } else {
      primary = buildWorktreeProjectKey(parent, cwdProjectName);
      legacyKeys = primary === parent ? [`${parent}/${cwdProjectName}`] : [];
    }
    return {
      primary,
      parent,
      isWorktree: worktreeInfo.isWorktree,
      isSubmodule: worktreeInfo.isSubmodule,
      allProjects: [...new Set([parent, ...legacyKeys, primary])].filter(key => key !== primary).concat(primary),
      keySource: 'path',
    };
  }

  // A marker re-keys launches from below its root. Keep the key those launches
  // were stored under before the marker existed (the cwd basename) readable as
  // an alias, so adding a marker never hides existing memory. Writes use
  // `primary` only.
  if (markerRoot && path.resolve(markerRoot) !== path.resolve(expandedCwd)) {
    const legacyKey = projectNameFromSource(cwd, expandedCwd);
    if (legacyKey !== cwdProjectName && legacyKey !== UNKNOWN_PROJECT_NAME) {
      return { primary: cwdProjectName, parent: null, isWorktree: false, isSubmodule: false, allProjects: [legacyKey, cwdProjectName], keySource: 'path' };
    }
  }

  const windowsPathLegacyKey = posixWorkerWindowsPathLegacyKey(repoRoot ?? markerRoot ?? expandedCwd, cwdProjectName);
  const allProjects = windowsPathLegacyKey ? [windowsPathLegacyKey, cwdProjectName] : [cwdProjectName];
  return { primary: cwdProjectName, parent: null, isWorktree: false, isSubmodule: false, allProjects, keySource: 'path' };
}
