import {
  existsSync,
  readFileSync,
} from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
export { ensureDirectoryExists, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { resolvePluginRoot } from '../../shared/worker-utils.js';
import { claudeConfigDirectory, claudeMemPluginCacheRootDirectories, CLAUDE_MEM_PLUGIN_NAME, pluginsDirectory } from '../../shared/claude-code-plugin-paths.js';

// Claude Code's config directory and the install locations in it live in one
// light module the SessionStart launcher can bundle too.
export { claudeConfigDirectory, installedPluginsPath, marketplaceDirectory, pluginsDirectory } from '../../shared/claude-code-plugin-paths.js';

export const IS_WINDOWS = process.platform === 'win32';

export function knownMarketplacesPath(): string {
  return join(pluginsDirectory(), 'known_marketplaces.json');
}

export function claudeSettingsPath(): string {
  return join(claudeConfigDirectory(), 'settings.json');
}

/** The cache root installs write to since the #7267 rename (plugins/cache/thedotmack/cmem). */
export function pluginCacheRootDirectory(): string {
  return join(pluginsDirectory(), 'cache', 'thedotmack', CLAUDE_MEM_PLUGIN_NAME);
}

/** Every cache root Claude Code may hold claude-mem under, newest name first; scans must read both. */
export function pluginCacheRootDirectories(): string[] {
  return claudeMemPluginCacheRootDirectories();
}

export function pluginCacheDirectory(version: string): string {
  return join(pluginCacheRootDirectory(), version);
}

export function npmPackageRootDirectory(): string {
  const currentFilePath = fileURLToPath(import.meta.url);
  const root = join(dirname(currentFilePath), '..', '..');
  if (!existsSync(join(root, 'package.json'))) {
    throw new Error(
      `npmPackageRootDirectory: expected package.json at ${root}. ` +
      `Bundle structure may have changed — update the path walk.`,
    );
  }
  return root;
}

export function npmPackagePluginDirectory(): string {
  return join(npmPackageRootDirectory(), 'plugin');
}

export function readPluginVersion(): string {
  const pluginJsonPath = join(npmPackagePluginDirectory(), '.claude-plugin', 'plugin.json');
  if (existsSync(pluginJsonPath)) {
    try {
      const pluginJson = JSON.parse(readFileSync(pluginJsonPath, 'utf-8'));
      if (pluginJson.version) return pluginJson.version;
    } catch {
      // Fall through to package.json
    }
  }

  const packageJsonPath = join(npmPackageRootDirectory(), 'package.json');
  if (existsSync(packageJsonPath)) {
    try {
      const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf-8'));
      if (packageJson.version) return packageJson.version;
    } catch {
      // Unable to read
    }
  }

  return '0.0.0';
}

/**
 * Installed = the shared worker-script oracle finds a plugin root (cache,
 * marketplace, or dev checkout) — the same answer the worker spawner uses, so a
 * working cache-only install is never reported as missing (#3534).
 */
export function isPluginInstalled(): boolean {
  return resolvePluginRoot() !== null;
}

export { readJsonSafe } from '../../utils/json-utils.js';
