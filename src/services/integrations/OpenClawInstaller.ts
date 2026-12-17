
import path from 'path';
import { homedir } from 'os';
/*!
 * JSON5 (https://github.com/json5/json5) — MIT License
 * Copyright (c) 2012-2018 Aseem Kishore, and others
 * (https://github.com/json5/json5/contributors).
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import JSON5 from 'json5';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { backupOnce } from './config-backup.js';
import { logger } from '../../utils/logger.js';
import { getWorkerPort } from '../../shared/worker-utils.js';
import { LIBRARY_GROUPS } from '../wire-gateway/library/agent-library-targets.js';
import { applyLibraryForInstaller, removeLibraryForInstaller } from '../wire-gateway/library/library-runtime.js';
import type { ConfigMemberItem, LibraryConfigEdit, LibraryItem, LibraryMigration, LibraryValue, OwnedFileItem } from '../wire-gateway/library/types.js';

function openClawHome(): string {
  const override = process.env.OPENCLAW_HOME?.trim();
  const home = override && override !== 'null' && override !== 'undefined' ? override : homedir();
  return path.resolve(home.replace(/^~(?=$|[\\/])/, () => homedir()));
}

function openClawUserPath(value: string): string {
  return path.resolve(value.trim().replace(/^~(?=$|[\\/])/, () => openClawHome()));
}

// Match OpenClaw's src/config/state-dir.ts and src/config/paths.ts: extensions
// belong to the selected state directory, while the config may live elsewhere.
export function getOpenClawConfigDirectory(): string {
  const override = process.env.OPENCLAW_STATE_DIR?.trim();
  if (override) return openClawUserPath(override);
  const profile = process.env.OPENCLAW_PROFILE?.trim();
  const suffix = profile && profile.toLowerCase() !== 'default' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(profile)
    ? `-${profile}` : '';
  return path.join(openClawHome(), `.openclaw${suffix}`);
}

export function getOpenClawExtensionsDirectory(): string {
  return path.join(getOpenClawConfigDirectory(), 'extensions');
}

export function getOpenClawClaudeMemExtensionDirectory(): string {
  return path.join(getOpenClawExtensionsDirectory(), 'claude-mem');
}

export function getOpenClawConfigFilePath(): string {
  const override = process.env.OPENCLAW_CONFIG_PATH?.trim();
  return override ? openClawUserPath(override) : path.join(getOpenClawConfigDirectory(), 'openclaw.json');
}

const OPENCLAW_MARKETPLACE_ROOTS = [
  path.join(
    process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'),
    'plugins', 'marketplaces', 'thedotmack',
  ),
  process.cwd(),
];

export function findPreBuiltPluginDirectory(): string | null {
  for (const root of OPENCLAW_MARKETPLACE_ROOTS) {
    const openclawDistDirectory = path.join(root, 'openclaw', 'dist');
    const pluginEntryPoint = path.join(openclawDistDirectory, 'index.js');
    if (existsSync(pluginEntryPoint)) {
      return openclawDistDirectory;
    }
  }

  return null;
}

export function findPluginManifestPath(): string | null {
  for (const root of OPENCLAW_MARKETPLACE_ROOTS) {
    const manifestPath = path.join(root, 'openclaw', 'openclaw.plugin.json');
    if (existsSync(manifestPath)) {
      return manifestPath;
    }
  }

  return null;
}

export function findPluginSkillsDirectory(): string | null {
  for (const root of OPENCLAW_MARKETPLACE_ROOTS) {
    const skillsDirectory = path.join(root, 'openclaw', 'skills');
    if (existsSync(skillsDirectory)) {
      return skillsDirectory;
    }
  }

  return null;
}

function readOpenClawConfig(): Record<string, any> {
  const configFilePath = getOpenClawConfigFilePath();
  if (!existsSync(configFilePath)) return {};
  try {
    return JSON5.parse(readFileSync(configFilePath, 'utf-8'));
  } catch (error) {
    const normalizedError = error instanceof Error ? error : new Error(String(error));
    logger.error('WORKER', 'Failed to parse openclaw.json', { path: configFilePath }, normalizedError);
    throw normalizedError;
  }
}

/**
 * OpenClaw reads openclaw.json as JSON5 (comments, unquoted keys, single
 * quotes, a BOM); the Library edits JSON and JSONC only. A file that is not
 * plain JSON is first rewritten as the JSON it means, as every pre-Library
 * write of this file did (a dated backup is kept next to it), so the Library
 * can then edit it. A file that does not parse even as JSON5 throws, unwritten.
 */
function normalizeOpenClawConfigToJson(): Record<string, any> {
  const configFilePath = getOpenClawConfigFilePath();
  const config = readOpenClawConfig();
  if (!existsSync(configFilePath)) return config;
  try {
    JSON.parse(readFileSync(configFilePath, 'utf-8'));
  } catch {
    backupOnce(configFilePath);
    writeJsonFileAtomic(configFilePath, config);
  }
  return config;
}

const ENTRY_PATH = ['plugins', 'entries', 'claude-mem'];

/** A memory-slot owner other than claude-mem, the one an uninstall hands the slot back to. */
function isOtherMemorySlotOwner(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value !== 'claude-mem';
}

/**
 * The plugin that owned the memory slot before claude-mem: the one in the slot
 * now, or, when claude-mem already holds it (a reinstall), the one an earlier
 * install remembered in claude-mem's own config. Never overwritten, so a
 * reinstall cannot erase the original owner.
 */
function displacedMemorySlotOwner(config: Record<string, any>): string | undefined {
  const current = config.plugins?.slots?.memory;
  if (isOtherMemorySlotOwner(current)) return current;
  const remembered = config.plugins?.entries?.['claude-mem']?.config?.previousMemorySlot;
  return current === 'claude-mem' && isOtherMemorySlotOwner(remembered) ? remembered : undefined;
}

/**
 * claude-mem in openclaw.json: the memory slot, and the plugin entry enabled
 * with its config defaults. A value the user already set in the plugin's
 * config is kept (each default is written only where absent).
 */
function openclawConfigItems(workerPort: number, previousMemorySlot: string | undefined, project: string = 'openclaw', syncMemoryFile: boolean = true): LibraryItem[] {
  const file = getOpenClawConfigFilePath();
  // Everything under claude-mem's own plugin entry is claude-mem's, and so is a
  // memory slot naming claude-mem: found before the first write, it came from
  // an install before the record, so a remove takes it out (with the
  // pre-Library cleanup below) instead of putting it back.
  const setting = (id: string, keyPath: string[], value: LibraryValue, onlyWhenAbsent = false): ConfigMemberItem => ({
    kind: 'setting', id: `setting:${id}`, group: LIBRARY_GROUPS.settings, place: 'member', file, format: 'json',
    keyPath, value, whenUnrecorded: 'replace-and-stash', ...(onlyWhenAbsent ? { onlyWhenAbsent: true } : {}),
    isPreLibraryValue: () => true,
  });
  return [
    {
      ...setting('memory-slot', ['plugins', 'slots', 'memory'], 'claude-mem'),
      isPreLibraryValue: (current) => current === 'claude-mem',
      // A slot an earlier install took (and remembered the owner of) goes back to that owner on remove.
      ...(previousMemorySlot !== undefined ? { valueAfterRemoveOfPreLibraryValue: previousMemorySlot } : {}),
    },
    setting('enabled', [...ENTRY_PATH, 'enabled'], true),
    setting('worker-port', [...ENTRY_PATH, 'config', 'workerPort'], workerPort, true),
    setting('project', [...ENTRY_PATH, 'config', 'project'], project, true),
    setting('sync-memory-file', [...ENTRY_PATH, 'config', 'syncMemoryFile'], syncMemoryFile, true),
    // Remembered in the plugin's own config (its configSchema declares it) only when
    // another plugin really owned the slot, so a fresh install keeps the plain shape.
    ...(previousMemorySlot !== undefined ? [setting('previous-memory-slot', [...ENTRY_PATH, 'config', 'previousMemorySlot'], previousMemorySlot, true)] : []),
  ];
}

/** Every file of a folder, relative path → bytes, in a stable order. */
function filesUnder(directory: string, prefix = ''): Array<[string, Uint8Array]> {
  const found: Array<[string, Uint8Array]> = [];
  for (const name of readdirSync(directory).sort()) {
    const source = path.join(directory, name);
    const relativePath = prefix ? path.join(prefix, name) : name;
    if (statSync(source).isDirectory()) found.push(...filesUnder(source, relativePath));
    else found.push([relativePath, readFileSync(source)]);
  }
  return found;
}

/** The extension folder's files: the built dist, the manifest, the skills and a package.json, all claude-mem's. */
function openclawBundleItems(preBuiltDistDirectory: string, manifestPath: string | null, skillsDirectory: string | null): OwnedFileItem[] {
  const extensionDirectory = getOpenClawClaudeMemExtensionDirectory();
  const extensionPackageJson = {
    name: 'claude-mem',
    version: '1.0.0',
    type: 'module',
    main: 'dist/index.js',
    openclaw: { extensions: ['./dist/index.js'] },
  };
  const files: Array<[string, Uint8Array]> = filesUnder(preBuiltDistDirectory).map(([relativePath, bytes]) => [path.join('dist', relativePath), bytes]);
  if (manifestPath) files.push(['openclaw.plugin.json', readFileSync(manifestPath)]);
  if (skillsDirectory) files.push(...filesUnder(skillsDirectory).map(([relativePath, bytes]): [string, Uint8Array] => [path.join('skills', relativePath), bytes]));
  files.push(['package.json', new TextEncoder().encode(JSON.stringify(extensionPackageJson, null, 2) + '\n')]);
  return files.map(([relativePath, contents]) => ({
    kind: 'bundle', id: `bundle:${relativePath}`, group: LIBRARY_GROUPS.bundle, place: 'file',
    path: path.join(extensionDirectory, relativePath), contents, bundleRoot: extensionDirectory,
  }));
}

export function installOpenClawPlugin(): number {
  const preBuiltDistDirectory = findPreBuiltPluginDirectory();
  if (!preBuiltDistDirectory) {
    console.error('Could not find pre-built OpenClaw plugin bundle.');
    console.error('  Expected at: openclaw/dist/index.js');
    console.error('  Ensure the npm package includes the openclaw directory.');
    return 1;
  }

  const extensionDirectory = getOpenClawClaudeMemExtensionDirectory();
  const manifestPath = findPluginManifestPath();
  const skillsDirectory = findPluginSkillsDirectory();

  try {
    // An openclaw.json that does not parse stops the install before anything is copied.
    const config = normalizeOpenClawConfigToJson();
    applyLibraryForInstaller({
      agentId: 'openclaw',
      items: [...openclawBundleItems(preBuiltDistDirectory, manifestPath, skillsDirectory), ...openclawConfigItems(getWorkerPort(), displacedMemorySlotOwner(config))],
      ownedGroups: [LIBRARY_GROUPS.bundle, LIBRARY_GROUPS.settings],
    });
    console.log(`  Plugin dist copied to: ${path.join(extensionDirectory, 'dist')}`);
    if (manifestPath) console.log(`  Plugin manifest copied to: ${path.join(extensionDirectory, 'openclaw.plugin.json')}`);
    if (skillsDirectory) console.log(`  Skills copied to: ${path.join(extensionDirectory, 'skills')}`);
    console.log(`  Registered in openclaw.json`);
    logger.info('OPENCLAW', 'Plugin installed', { destination: extensionDirectory });
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to install OpenClaw plugin: ${message}`);
    return 1;
  }
}

/**
 * openclaw.json as an install from before the Library left it: the memory
 * slot when it names claude-mem, and claude-mem's plugin entry.
 */
function openclawPreLibraryRemoval(): LibraryMigration {
  return {
    file: getOpenClawConfigFilePath(),
    format: 'json',
    compute: (document) => {
      const plugins = (document as { plugins?: { slots?: Record<string, unknown>; entries?: Record<string, unknown> } }).plugins;
      const edits: LibraryConfigEdit[] = [];
      const entry = plugins?.entries?.['claude-mem'] as { config?: { previousMemorySlot?: unknown } } | undefined;
      const previousMemorySlot = entry?.config?.previousMemorySlot;
      if (plugins?.entries && Object.hasOwn(plugins.entries, 'claude-mem')) edits.push({ op: 'delete', keyPath: ENTRY_PATH });
      if (plugins?.slots?.memory === 'claude-mem') {
        // Hand the slot back to the plugin an earlier install displaced.
        edits.push(isOtherMemorySlotOwner(previousMemorySlot)
          ? { op: 'set', keyPath: ['plugins', 'slots', 'memory'], value: previousMemorySlot }
          : { op: 'delete', keyPath: ['plugins', 'slots', 'memory'] });
      }
      return edits;
    },
  };
}

export function uninstallOpenClawPlugin(): number {
  const extensionDirectory = getOpenClawClaudeMemExtensionDirectory();
  try {
    // A malformed openclaw.json stops the uninstall with its bytes as they are.
    normalizeOpenClawConfigToJson();
    const result = removeLibraryForInstaller({
      agentId: 'openclaw',
      // Files in claude-mem's own extension folder that an install before the Library record copied.
      items: existsSync(extensionDirectory)
        ? filesUnder(extensionDirectory).map(([relativePath]): OwnedFileItem => ({
          kind: 'bundle', id: `bundle:${relativePath}`, group: LIBRARY_GROUPS.bundle, place: 'file',
          path: path.join(extensionDirectory, relativePath), contents: new Uint8Array(0), bundleRoot: extensionDirectory,
        }))
        : [],
      migrations: [openclawPreLibraryRemoval()],
    });
    const bundleFilesRemoved = result.items.some((item) => item.kind === 'bundle' && (item.outcome === 'removed' || item.outcome === 'restored'));
    console.log(bundleFilesRemoved ? `  Removed extension: ${extensionDirectory}` : `  No claude-mem extension files to remove in ${extensionDirectory}`);
    console.log(result.filesWritten.includes(getOpenClawConfigFilePath()) ? `  Unregistered from openclaw.json` : `  openclaw.json held no claude-mem entries`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`  Failed to uninstall OpenClaw plugin: ${message}`);
    return 1;
  }
}

export async function installOpenClawIntegration(): Promise<number> {
  console.log('\nInstalling Claude-Mem for OpenClaw...\n');

  const pluginResult = installOpenClawPlugin();
  if (pluginResult !== 0) {
    return pluginResult;
  }

  const extensionDirectory = getOpenClawClaudeMemExtensionDirectory();

  console.log(`
Installation complete!

Plugin installed to: ${extensionDirectory}
Config updated: ${getOpenClawConfigFilePath()}

Next steps:
  1. Start claude-mem worker: npx claude-mem start
  2. Restart OpenClaw to load the plugin
  3. Memory capture is automatic from then on
`);

  return 0;
}
