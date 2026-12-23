import { describe, it, expect } from 'bun:test';
import { readFileSync, readdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');

// TypeScript 7.0 removes the legacy "node" (node10) moduleResolution strategy,
// and TypeScript 6.x already fails with TS5107 unless ignoreDeprecations is set.
// openclaw/install.sh builds the plugin with `npx tsc`, so a removed value there
// breaks every fresh install (issue #3277).
const REMOVED_MODULE_RESOLUTIONS = ['node', 'node10'];

// Scan every tsconfig in the repo, not only the two the plugin build reads
// through directly: each project typechecks with its own tsconfig, so a removed
// value added to any of them makes that `tsc` run fail on TypeScript 7, and this
// test is the only place that would notice (#3277).
//
// Dot-directories are skipped: none of them holds a tracked tsconfig, and in a
// working checkout they hold local-only trees (.git, .claude/worktrees with
// whole nested checkouts, .scratch with third-party repos) whose configs are
// not ours and are not always valid JSON. The walk reads the filesystem rather
// than asking git, so it also works from a source tarball.
const SKIPPED_DIRECTORY_NAMES = new Set(['node_modules', 'dist', 'build']);
// tsconfig.json plus variants like tsconfig.app.json and tsconfig.node.json:
// src/ui/my-work keeps its moduleResolution in tsconfig.app.json.
const TSCONFIG_FILE_NAME = /^tsconfig(\..+)?\.json$/;

function listTsConfigs(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || SKIPPED_DIRECTORY_NAMES.has(entry.name)) continue;
      found.push(...listTsConfigs(path.join(directory, entry.name)));
    } else if (TSCONFIG_FILE_NAME.test(entry.name)) {
      // Forward slashes so the assertions and test names are host-independent.
      found.push(path.relative(projectRoot, path.join(directory, entry.name)).split(path.sep).join('/'));
    }
  }
  return found.sort();
}

// tsconfig files are JSONC (comments and trailing commas are allowed, and
// src/ui/my-work/tsconfig.node.json has block comments), so read every
// moduleResolution value from the raw text instead of JSON.parse.
const MODULE_RESOLUTION_VALUE = /"moduleResolution"\s*:\s*"([^"]*)"/gi;

function moduleResolutionValues(fileText: string): string[] {
  return [...fileText.matchAll(MODULE_RESOLUTION_VALUE)].map((match) => match[1].toLowerCase());
}

// The tsconfig files tracked on main when this list was written. New ones are
// picked up by the walk without editing this list.
const KNOWN_TRACKED_TSCONFIGS = [
  'integrations/eve/provider/tsconfig.json',
  'integrations/eve/template/apps/web/tsconfig.json',
  'openclaw/tsconfig.json',
  'services/sync-api/tsconfig.json',
  'services/sync-hub/tsconfig.json',
  'services/viewer-host/tsconfig.json',
  'src/ui/my-work/tsconfig.app.json',
  'src/ui/my-work/tsconfig.json',
  'src/ui/my-work/tsconfig.node.json',
  'src/ui/viewer/tsconfig.json',
  'tsconfig.json',
];

const TSCONFIG_PATHS = listTsConfigs(projectRoot);

describe('tsconfig moduleResolution', () => {
  it('finds every tracked tsconfig and nothing under a dot-directory', () => {
    for (const knownPath of KNOWN_TRACKED_TSCONFIGS) expect(TSCONFIG_PATHS).toContain(knownPath);
    expect(TSCONFIG_PATHS.filter((relPath) => relPath.split('/').some((part) => part.startsWith('.')))).toEqual([]);
  });

  it('reads moduleResolution from JSONC text', () => {
    expect(moduleResolutionValues('{ /* c */ "compilerOptions": { "moduleResolution": "Node10", } }')).toEqual(['node10']);
    expect(moduleResolutionValues('{ "compilerOptions": { "module": "nodenext" } }')).toEqual([]);
  });

  for (const relPath of TSCONFIG_PATHS) {
    it(`${relPath} does not use a moduleResolution removed in TypeScript 7`, () => {
      const values = moduleResolutionValues(readFileSync(path.join(projectRoot, relPath), 'utf-8'));
      for (const value of values) expect(REMOVED_MODULE_RESOLUTIONS).not.toContain(value);
    });
  }

  it('openclaw/tsconfig.json declares node types for the plugin build', () => {
    const config = JSON.parse(readFileSync(path.join(projectRoot, 'openclaw/tsconfig.json'), 'utf-8'));
    expect(config.compilerOptions?.types).toContain('node');
  });
});
