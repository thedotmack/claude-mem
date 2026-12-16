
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
import {
  existsSync,
  lstatSync,
  readFileSync,
  mkdirSync,
  cpSync,
  rmSync,
} from 'fs';
import { readJsonFileWithBom, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { replaceOwnedFiles } from '../../shared/owned-file-install.js';
import { logger } from '../../utils/logger.js';
import { getWorkerPort } from '../../shared/worker-utils.js';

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

function writeOpenClawConfig(config: Record<string, any>): void {
  const configFilePath = getOpenClawConfigFilePath();
  mkdirSync(path.dirname(configFilePath), { recursive: true });
  writeJsonFileAtomic(configFilePath, config);
}

function registerPluginInOpenClawConfig(
  workerPort: number,
  project: string = 'openclaw',
  syncMemoryFile: boolean = true,
): void {
  const config = readOpenClawConfig();

  if (!config.plugins) config.plugins = {};
  if (!config.plugins.slots) config.plugins.slots = {};
  if (!config.plugins.entries) config.plugins.entries = {};

  const previousMemorySlot = config.plugins.slots.memory;

  if (!config.plugins.entries['claude-mem']) {
    config.plugins.entries['claude-mem'] = {
      enabled: true,
      config: {
        workerPort,
        project,
        syncMemoryFile,
      },
    };
  } else {
    config.plugins.entries['claude-mem'].enabled = true;
    if (!config.plugins.entries['claude-mem'].config) {
      config.plugins.entries['claude-mem'].config = {};
    }
    const existingPluginConfig = config.plugins.entries['claude-mem'].config;
    if (existingPluginConfig.workerPort === undefined) existingPluginConfig.workerPort = workerPort;
    if (existingPluginConfig.project === undefined) existingPluginConfig.project = project;
    if (existingPluginConfig.syncMemoryFile === undefined) existingPluginConfig.syncMemoryFile = syncMemoryFile;
  }

  // Remember a displaced memory-slot owner so uninstall can hand the slot back.
  // Written only when another plugin really owned it, so a fresh install keeps
  // the plain config shape, and never overwritten, so a reinstall (which finds
  // claude-mem already in the slot) cannot erase the original owner.
  const entryConfig = config.plugins.entries['claude-mem'].config;
  const displacedAnotherOwner =
    typeof previousMemorySlot === 'string' && previousMemorySlot.length > 0 && previousMemorySlot !== 'claude-mem';
  if (displacedAnotherOwner && entryConfig.previousMemorySlot === undefined) {
    entryConfig.previousMemorySlot = previousMemorySlot;
  }
  config.plugins.slots.memory = 'claude-mem';

  writeOpenClawConfig(config);
}

function unregisterPluginFromOpenClawConfig(): void {
  const configFilePath = getOpenClawConfigFilePath();
  if (!existsSync(configFilePath)) return;

  const config = readOpenClawConfig();
  const previousMemorySlot = config.plugins?.entries?.['claude-mem']?.config?.previousMemorySlot;

  if (config.plugins?.entries?.['claude-mem']) {
    delete config.plugins.entries['claude-mem'];
  }

  if (config.plugins?.slots?.memory === 'claude-mem') {
    if (typeof previousMemorySlot === 'string' && previousMemorySlot.length > 0 && previousMemorySlot !== 'claude-mem') {
      config.plugins.slots.memory = previousMemorySlot;
    } else {
      delete config.plugins.slots.memory;
    }
  }

  writeOpenClawConfig(config);
}

// The npm integration is a thin wrapper around the shared worker. The shell
// installer instead ships its own worker and versions the whole extension.
const NPM_WRAPPER_VERSION = '1.0.0';

export function installOpenClawPlugin(): number {
  const preBuiltDistDirectory = findPreBuiltPluginDirectory();
  if (!preBuiltDistDirectory) {
    console.error('Could not find pre-built OpenClaw plugin bundle.');
    console.error('  Expected at: openclaw/dist/index.js');
    console.error('  Ensure the npm package includes the openclaw directory.');
    return 1;
  }

  const extensionDirectory = getOpenClawClaudeMemExtensionDirectory();
  const destinationDistDirectory = path.join(extensionDirectory, 'dist');

  const manifestPath = findPluginManifestPath();
  const skillsDirectory = findPluginSkillsDirectory();

  const extensionPackageJson = {
    name: 'claude-mem',
    version: NPM_WRAPPER_VERSION,
    type: 'module',
    main: 'dist/index.js',
    openclaw: { extensions: ['./dist/index.js'] },
  };

  try {
    mkdirSync(destinationDistDirectory, { recursive: true });
    copyPluginFilesAndRegister(preBuiltDistDirectory, destinationDistDirectory, extensionDirectory, manifestPath, skillsDirectory, extensionPackageJson);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to install OpenClaw plugin: ${message}`);
    return 1;
  }
}

function copyPluginFilesAndRegister(
  preBuiltDistDirectory: string,
  destinationDistDirectory: string,
  extensionDirectory: string,
  manifestPath: string | null,
  skillsDirectory: string | null,
  extensionPackageJson: Record<string, unknown>,
): void {
  cpSync(preBuiltDistDirectory, destinationDistDirectory, { recursive: true, force: true });
  console.log(`  Plugin dist copied to: ${destinationDistDirectory}`);

  if (manifestPath) {
    const destinationManifest = path.join(extensionDirectory, 'openclaw.plugin.json');
    cpSync(manifestPath, destinationManifest, { force: true });
    console.log(`  Plugin manifest copied to: ${destinationManifest}`);
  }

  if (skillsDirectory) {
    const destinationSkills = path.join(extensionDirectory, 'skills');
    cpSync(skillsDirectory, destinationSkills, { recursive: true, force: true });
    console.log(`  Skills copied to: ${destinationSkills}`);
  }

  writeJsonFileAtomic(
    path.join(extensionDirectory, 'package.json'),
    extensionPackageJson,
  );

  const workerPort = getWorkerPort();
  registerPluginInOpenClawConfig(workerPort);
  console.log(`  Registered in openclaw.json`);

  logger.info('OPENCLAW', 'Plugin installed', { destination: extensionDirectory });
}

/** An update repairs only this extension's shipped files. Re-registering it
 * would turn it back on, take the memory slot and rewrite the user's JSON5. */
export function refreshInstalledOpenClawPlugin(marketplaceRoot: string): boolean {
  const extension = getOpenClawClaudeMemExtensionDirectory();
  const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false });
  for (const dir of [getOpenClawConfigDirectory(), getOpenClawExtensionsDirectory(), extension]) {
    if (!stat(dir)?.isDirectory()) return false;
  }
  const manifest = 'openclaw.plugin.json';
  const installed = path.join(extension, manifest);
  const pkg = path.join(extension, 'package.json');
  if (!stat(installed)?.isFile() || !stat(pkg)?.isFile()) return false;
  try {
    const metadata = readJsonFileWithBom<{ name?: string; main?: string; version?: string }>(pkg);
    if (metadata?.name !== 'claude-mem' || metadata.main !== 'dist/index.js'
      || readJsonFileWithBom<{ id?: string }>(installed)?.id !== 'claude-mem') return false;
    // Do not advance a shell-owned manifest separately from its plugin/ worker.
    if (stat(path.join(extension, 'plugin'))) {
      console.warn('  Skipped the standalone OpenClaw extension. Run the OpenClaw installer with --upgrade to update its worker and skills together.');
      return false;
    }
    if (metadata.version !== NPM_WRAPPER_VERSION) return false;
  } catch (error) {
    // A malformed manifest does not establish ownership.
    if (error instanceof SyntaxError) return false;
    throw error;
  }
  const { plugins } = readOpenClawConfig();
  if (plugins?.entries?.['claude-mem']?.enabled !== true || plugins.slots?.memory !== 'claude-mem'
    || plugins.enabled === false || plugins.deny?.includes('claude-mem')
    || (plugins.allow?.length && !plugins.allow.includes('claude-mem'))) return false;

  const source = path.join(marketplaceRoot, 'openclaw');
  const incoming = readJsonFileWithBom<{ id: string; skills: string[] }>(path.join(source, manifest));
  if (incoming.id !== 'claude-mem' || !Array.isArray(incoming.skills)
    || !incoming.skills.every(skill => typeof skill === 'string' && /^skills\/[a-z0-9_-]+$/i.test(skill))) {
    throw new Error('Invalid OpenClaw plugin manifest.');
  }
  // Preflight all parents before replacing anything. replaceOwnedFiles checks
  // each leaf again and swaps regular files without following links.
  const files = ['dist/index.js', ...incoming.skills.map(skill => skill + '/SKILL.md'), manifest];
  const copies = files.map(relative => {
    let dir = extension;
    for (const part of relative.split('/').slice(0, -1)) {
      dir = path.join(dir, part);
      const current = stat(dir);
      if (current && !current.isDirectory()) throw new Error('Unsafe OpenClaw directory: ' + dir);
    }
    const current = stat(path.join(extension, relative));
    if (current && !current.isFile()) throw new Error('Unsafe OpenClaw file: ' + relative);
    return { dir, file: { name: path.basename(relative), contents: readFileSync(path.join(source, relative)) } };
  });
  for (const { dir, file } of copies) replaceOwnedFiles(dir, [file]);
  return true;
}

export function uninstallOpenClawPlugin(): number {
  let hasErrors = false;

  const extensionDirectory = getOpenClawClaudeMemExtensionDirectory();
  if (existsSync(extensionDirectory)) {
    try {
      rmSync(extensionDirectory, { recursive: true, force: true });
      console.log(`  Removed extension: ${extensionDirectory}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`  Failed to remove extension directory: ${message}`);
      hasErrors = true;
    }
  }

  try {
    unregisterPluginFromOpenClawConfig();
    console.log(`  Unregistered from openclaw.json`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`  Failed to update openclaw.json: ${message}`);
    hasErrors = true;
  }

  return hasErrors ? 1 : 0;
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
