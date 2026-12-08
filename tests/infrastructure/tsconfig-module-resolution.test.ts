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

// Scan every tsconfig.json in the repo, not only the two the plugin build reads
// through directly: each project typechecks with its own tsconfig, so a removed
// value added to any of them makes that `tsc` run fail on TypeScript 7, and this
// test is the only place that would notice (#3277).
const SKIPPED_DIRECTORY_NAMES = new Set(['node_modules', 'dist', 'build', '.git']);

function listTsConfigs(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORY_NAMES.has(entry.name)) found.push(...listTsConfigs(path.join(directory, entry.name)));
    } else if (entry.name === 'tsconfig.json') {
      // Forward slashes so the assertions and test names are host-independent.
      found.push(path.relative(projectRoot, path.join(directory, entry.name)).split(path.sep).join('/'));
    }
  }
  return found.sort();
}

const TSCONFIG_PATHS = listTsConfigs(projectRoot);

describe('tsconfig moduleResolution', () => {
  it('finds every tsconfig.json in the repo', () => {
    expect(TSCONFIG_PATHS).toContain('tsconfig.json');
    // openclaw/tsconfig.json is nested, so its presence proves the walk recurses.
    expect(TSCONFIG_PATHS).toContain('openclaw/tsconfig.json');
    expect(TSCONFIG_PATHS.length).toBeGreaterThan(2);
  });

  for (const relPath of TSCONFIG_PATHS) {
    it(`${relPath} does not use a moduleResolution removed in TypeScript 7`, () => {
      const config = JSON.parse(readFileSync(path.join(projectRoot, relPath), 'utf-8'));
      const moduleResolution = String(config.compilerOptions?.moduleResolution ?? '').toLowerCase();
      expect(REMOVED_MODULE_RESOLUTIONS).not.toContain(moduleResolution);
    });
  }

  it('openclaw/tsconfig.json declares node types for the plugin build', () => {
    const config = JSON.parse(readFileSync(path.join(projectRoot, 'openclaw/tsconfig.json'), 'utf-8'));
    expect(config.compilerOptions?.types).toContain('node');
  });
});
