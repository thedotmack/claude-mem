
import { realpathSync } from 'fs';
import { basename, isAbsolute } from 'path';
import { expandHome } from '../shared/expand-home.js';
import { logger } from './logger.js';

function normalizePath(path: string): string {
  const forward = path.replace(/\\/g, '/');
  if (/^\/+$/.test(forward)) return '/';
  if (/^[A-Za-z]:\/+$/.test(forward)) return `${forward.slice(0, 2)}/`;
  return forward.replace(/\/+$/, '');
}

function expandPattern(pattern: string): string {
  // Separators first, then home expansion. A pattern written on Windows as `~\projects\secret`
  // is home-relative, but `expandHome` only recognises `~` and `~/` on POSIX — resolving
  // another user's home is deliberately out of its scope. Expanding before normalising left
  // that pattern as a literal `~/projects/secret`, which matches no absolute path, so a
  // configured exclusion silently stopped excluding.
  return normalizePath(expandHome(pattern.replace(/\\/g, '/')));
}

function realpathOrSelf(path: string): string {
  try {
    // Windows returns backslashes; patterns and paths are compared with forward slashes.
    return normalizePath(realpathSync(path));
  } catch {
    return path;
  }
}

/**
 * Resolve symlinks in the literal directory prefix of a pattern. On macOS
 * `/tmp` is a symlink to `/private/tmp`, so a `/tmp/*` exclusion must also
 * match the resolved `/private/tmp/<dir>` paths the hooks receive. Only
 * complete path segments before the first wildcard are resolved; the glob
 * itself keeps its meaning. A folder name that holds a `*` or `?` would turn
 * into a wildcard here and match unrelated folders, so that target is not used.
 */
function resolvePatternSymlinks(pattern: string): string {
  const wildcardIndex = pattern.search(/[*?]/);
  const prefixEnd = wildcardIndex === -1 ? pattern.length : Math.max(0, pattern.lastIndexOf('/', wildcardIndex));
  const prefix = pattern.slice(0, prefixEnd);
  if (!isAbsolute(prefix)) return pattern;
  const resolvedPrefix = realpathOrSelf(prefix);
  return /[*?]/.test(resolvedPrefix) ? pattern : `${resolvedPrefix}${pattern.slice(prefixEnd)}`;
}

function globToRegex(pattern: string, ignoreCase: boolean): RegExp {
  const expanded = expandPattern(pattern);

  let regex = expanded.replace(/[.+^${}()|[\]\\]/g, '\\$&');

  regex = regex
    // A complete **/ directory segment also matches no directory. Keep its
    // slash until after tokenization so consecutive globstars are recognized.
    .replace(/(^|\/)\*\*(?=\/)/g, '$1<<<GLOBSTAR_DIR>>>')
    .replace(/\*\*/g, '<<<GLOBSTAR>>>')  
    .replace(/\*/g, '[^/]*')              
    .replace(/\?/g, '[^/]')               
    .replace(/<<<GLOBSTAR>>>/g, '.*')
    .replace(/<<<GLOBSTAR_DIR>>>\//g, '(?:.*/)?');

  // Directory names may contain line terminators, which globstars must also match.
  return new RegExp(`^${regex}$`, ignoreCase ? 'isu' : 'su');
}

/**
 * `dir/**` means "everything under dir" and users also expect it to cover `dir`
 * itself, but the regex needs a character after `dir/`. Match the pattern with
 * its trailing `/**` removed against the path as well.
 *
 * Windows paths compare without case: hosts report the same folder as `C:\app`
 * and `c:\app` (VS Code lowercases the drive letter).
 */
function matchesPattern(pattern: string, normalizedPath: string, pathBasename: string): boolean {
  const ignoreCase = /^[A-Za-z]:(?:\/|$)/.test(normalizedPath);
  const regex = globToRegex(pattern, ignoreCase);
  if (regex.test(normalizedPath) || regex.test(pathBasename)) return true;
  if (pattern.endsWith('/**')) {
    return globToRegex(pattern.slice(0, -3), ignoreCase).test(normalizedPath);
  }
  return false;
}

function matchesGlobPattern(rawPattern: string, normalizedPath: string, pathBasename: string): boolean {
  // Normalize pattern separators and trailing slashes the same way as incoming paths.
  const pattern = normalizePath(rawPattern);
  if (matchesPattern(pattern, normalizedPath, pathBasename)) return true;

  // A path and its realpath name the same checkout. Try the symlink-resolved
  // form of both the pattern and the path too, so `/tmp/*` excludes the
  // `/private/tmp/<dir>` cwd macOS hooks receive.
  const expandedPattern = expandPattern(pattern);
  const symlinkPattern = resolvePatternSymlinks(expandedPattern);
  const symlinkPath = isAbsolute(normalizedPath) ? realpathOrSelf(normalizedPath) : normalizedPath;
  if (symlinkPattern === expandedPattern && symlinkPath === normalizedPath) return false;
  return matchesPattern(symlinkPattern, symlinkPath, basename(symlinkPath));
}

/**
 * Returns true when `folderPath` matches any of the supplied glob patterns.
 * Patterns support `*`, `**`, `?`, and a leading `~`. Matches against both the
 * full normalized path and the basename. Reuses the same glob semantics as
 * project exclusion. Used by the skeleton-CLAUDE.md deny-list (#2400).
 */
export function matchesAnyGlob(folderPath: string, patterns: string[]): boolean {
  if (!patterns.length) return false;
  const normalizedPath = normalizePath(folderPath);
  const pathBasename = basename(normalizedPath);
  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim();
    if (!pattern) continue;
    try {
      if (matchesGlobPattern(pattern, normalizedPath, pathBasename)) {
        return true;
      }
    } catch (error: unknown) {
      logger.warn('PROJECT_NAME', 'Invalid glob pattern', { pattern, error: error instanceof Error ? error.message : String(error) });
      continue;
    }
  }
  return false;
}

/**
 * CLAUDE_MEM_EXCLUDED_PROJECTS as comma-separated text. settings.json is
 * hand-edited JSON and SettingsDefaultsManager passes a list through untouched,
 * so `["~/a", "~/b"]` arrives as an array, which String() joins with commas.
 */
export function exclusionPatternText(setting: unknown): string {
  return String(setting ?? '').trim();
}

export function isProjectExcluded(projectPath: string, exclusionPatterns: unknown): boolean {
  const patternText = exclusionPatternText(exclusionPatterns);
  if (!patternText) {
    return false;
  }

  const normalizedProjectPath = normalizePath(projectPath);
  const projectBasename = basename(normalizedProjectPath);

  const patternList = patternText
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);

  for (const pattern of patternList) {
    try {
      if (matchesGlobPattern(pattern, normalizedProjectPath, projectBasename)) {
        return true;
      }
    } catch (error: unknown) {
      logger.warn('PROJECT_NAME', 'Invalid exclusion pattern', { pattern, error: error instanceof Error ? error.message : String(error) });
      continue;
    }
  }

  return false;
}

/**
 * isProjectExcluded for a path known only by its `~/.claude/projects` folder
 * name, where every character but letters and digits is a `-` (`cwdToDashed`).
 * `/` and `-` look the same there, so a wildcard can also cover a sibling:
 * `~/work/*` matches the name of `~/work-old`. A folder that might be excluded
 * counts as excluded.
 */
export function isEncodedPathExcluded(encodedPath: string, exclusionPatterns: unknown): boolean {
  const ignoreCase = /^[A-Za-z]--/.test(encodedPath);
  return exclusionPatternText(exclusionPatterns).split(',').map(p => p.trim()).filter(Boolean).some(entry => {
    const pattern = expandPattern(entry);
    const regex = pattern.replace(/\/\*\*$/, '').split(/(\*\*\/|\*+|\?)/).map(part => {
      if (part === '**/') return '(?:.*-)?';
      if (part.startsWith('*')) return '.*';
      return part === '?' ? '.' : part.replace(/[^a-zA-Z0-9]/g, '-');
    }).join('');
    // A pattern without a slash names a folder at any depth; `dir/**` also covers `dir` itself.
    const parents = pattern.includes('/') ? '' : '(?:.*-)?';
    const children = pattern.endsWith('/**') ? '(?:-.*)?' : '';
    return new RegExp(`^${parents}${regex}${children}$`, ignoreCase ? 'i' : '').test(encodedPath);
  });
}
