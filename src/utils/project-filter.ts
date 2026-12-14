
import { basename } from 'path';
import { realpathSync } from 'fs';
import { expandHome } from '../shared/expand-home.js';
import { logger } from './logger.js';

function normalizeSeparators(p: string): string {
  return p.replace(/\\/g, '/');
}

/**
 * The physical spelling of an existing path (symlinks resolved), or null when
 * the path does not exist or already is its own physical spelling. macOS
 * reports the resolved cwd `/private/tmp/<dir>` to hooks for a session started
 * under the `/tmp` spelling, so both spellings must be matchable.
 */
function resolvedSpelling(p: string): string | null {
  try {
    const resolved = normalizeSeparators(realpathSync(p));
    return resolved === p ? null : resolved;
  } catch {
    return null;
  }
}

/**
 * The resolved spelling of a glob pattern's literal directory prefix — the
 * part up to and including the separator before the first wildcard, or the
 * whole pattern when it contains no wildcard. Lets `/tmp/*` exclude sessions
 * reported under `/private/tmp/...` on macOS by matching the prefix's
 * physical location too. Absolute prefixes only: resolving a relative prefix
 * against the process cwd would give relative patterns matching power they
 * never had. A prefix that does not exist contributes no spelling.
 */
function resolvedPatternSpelling(expandedPattern: string): string | null {
  const wildcard = expandedPattern.search(/[*?]/);
  const literal = wildcard === -1;
  const prefix = literal
    ? expandedPattern
    : expandedPattern.slice(0, expandedPattern.lastIndexOf('/', wildcard) + 1);
  if (!prefix || !/^(?:[A-Za-z]:)?\//.test(prefix)) return null;
  const resolved = resolvedSpelling(prefix.replace(/\/+$/, ''));
  if (!resolved) return null;
  return literal ? resolved : `${resolved}/${expandedPattern.slice(prefix.length)}`;
}

function matchesGlobRegex(regex: RegExp, pathVariants: string[], pathBasename: string): boolean {
  for (const pathVariant of pathVariants) {
    if (regex.test(pathVariant) || regex.test(pathBasename)) return true;
  }
  return false;
}

function globToRegex(pattern: string): RegExp {
  // Separators first, then home expansion. A pattern written on Windows as `~\projects\secret`
  // is home-relative, but `expandHome` only recognises `~` and `~/` on POSIX — resolving
  // another user's home is deliberately out of its scope. Expanding before normalising left
  // that pattern as a literal `~/projects/secret`, which matches no absolute path, so a
  // configured exclusion silently stopped excluding.
  let expanded = expandHome(pattern.replace(/\\/g, '/'));

  // Again on the way out: on Windows `homedir()` itself returns backslashes, so the
  // expanded path needs normalising even when the pattern arrived POSIX-form.
  expanded = expanded.replace(/\\/g, '/');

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
  return new RegExp(`^${regex}$`, 'su');
}

/**
 * `dir/**` means "everything under dir" and users also expect it to cover `dir`
 * itself, but the regex needs a character after `dir/`. Match the pattern with
 * its trailing `/**` removed against the path as well.
 */
function matchesGlobPattern(rawPattern: string, pathVariants: string[], pathBasename: string): boolean {
  // A folder pattern written with a trailing slash (`~/work/client/`) names the
  // same folder; kept, it required a slash no checkout path ends with.
  const pattern = rawPattern.replace(/[\\/]+$/, '') || rawPattern;

  // The pattern may name a symlinked location by its link spelling (`/tmp/*`)
  // while the reported cwd uses the resolved one (`/private/tmp/...`), so the
  // resolved spelling of the pattern's literal prefix is matched as well.
  const patternVariants = [pattern];
  const resolvedPattern = resolvedPatternSpelling(normalizeSeparators(expandHome(normalizeSeparators(pattern))));
  if (resolvedPattern && !patternVariants.includes(resolvedPattern)) patternVariants.push(resolvedPattern);

  for (const variant of patternVariants) {
    if (matchesGlobRegex(globToRegex(variant), pathVariants, pathBasename)) return true;
    if (variant.replace(/\\/g, '/').endsWith('/**')) {
      const dirRegex = globToRegex(variant.slice(0, -3));
      for (const pathVariant of pathVariants) {
        if (dirRegex.test(pathVariant.replace(/\/+$/, ''))) return true;
      }
    }
  }
  return false;
}

function pathSpellings(normalizedPath: string): string[] {
  const variants = [normalizedPath];
  const resolved = resolvedSpelling(normalizedPath);
  if (resolved && !variants.includes(resolved)) variants.push(resolved);
  return variants;
}

/**
 * Returns true when `folderPath` matches any of the supplied glob patterns.
 * Patterns support `*`, `**`, `?`, and a leading `~`. Matches against both the
 * full normalized path and the basename. Reuses the same glob semantics as
 * project exclusion. Used by the skeleton-CLAUDE.md deny-list (#2400).
 */
export function matchesAnyGlob(folderPath: string, patterns: string[]): boolean {
  if (!patterns.length) return false;
  const normalizedPath = normalizeSeparators(folderPath);
  const pathBasename = basename(normalizedPath);
  const pathVariants = pathSpellings(normalizedPath);
  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim();
    if (!pattern) continue;
    try {
      if (matchesGlobPattern(pattern, pathVariants, pathBasename)) {
        return true;
      }
    } catch (error: unknown) {
      logger.warn('PROJECT_NAME', 'Invalid glob pattern', { pattern, error: error instanceof Error ? error.message : String(error) });
      continue;
    }
  }
  return false;
}

export function isProjectExcluded(projectPath: string, exclusionPatterns: string): boolean {
  if (!exclusionPatterns || !exclusionPatterns.trim()) {
    return false;
  }

  const normalizedProjectPath = normalizeSeparators(projectPath);
  const projectBasename = basename(normalizedProjectPath);
  const pathVariants = pathSpellings(normalizedProjectPath);

  const patternList = exclusionPatterns
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);

  for (const pattern of patternList) {
    try {
      if (matchesGlobPattern(pattern, pathVariants, projectBasename)) {
        return true;
      }
    } catch (error: unknown) {
      logger.warn('PROJECT_NAME', 'Invalid exclusion pattern', { pattern, error: error instanceof Error ? error.message : String(error) });
      continue;
    }
  }

  return false;
}
