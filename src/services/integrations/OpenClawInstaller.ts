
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
import { spawnSync } from 'child_process';
import {
  existsSync,
  readFileSync,
  mkdirSync,
  cpSync,
  rmSync,
} from 'fs';
import { writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { logger } from '../../utils/logger.js';
import { getWorkerPort } from '../../shared/worker-utils.js';
import { buildSpawnSyncInvocation, lookupWindowsCommand } from '../../shared/spawn.js';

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

/** Returns whether claude-mem was in the config. If not, the file isn't rewritten: that would drop its JSON5 comments. */
function unregisterPluginFromOpenClawConfig(): boolean {
  const configFilePath = getOpenClawConfigFilePath();
  if (!existsSync(configFilePath)) return false;

  const config = readOpenClawConfig();
  const allow = config.plugins?.allow;
  const isAllowed = Array.isArray(allow) && allow.includes('claude-mem');
  if (!config.plugins?.entries?.['claude-mem'] && config.plugins?.slots?.memory !== 'claude-mem' && !isAllowed) return false;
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

  // A list left naming only claude-mem shuts out every other plugin. Emptied, it restricts nothing; install.sh keeps the key too.
  if (isAllowed) config.plugins.allow = allow.filter((id: string) => id !== 'claude-mem');

  writeOpenClawConfig(config);
  return true;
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
  const destinationDistDirectory = path.join(extensionDirectory, 'dist');

  const manifestPath = findPluginManifestPath();
  const skillsDirectory = findPluginSkillsDirectory();

  const extensionPackageJson = {
    name: 'claude-mem',
    version: '1.0.0',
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
    if (unregisterPluginFromOpenClawConfig()) console.log(`  Unregistered from openclaw.json`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`  Failed to update openclaw.json: ${message}`);
    hasErrors = true;
  }

  return hasErrors ? 1 : 0;
}

// Newer OpenClaw blocks before_prompt_build and agent_end unless the plugin's
// entry allows conversation access, and older OpenClaw rejects the key. So the
// host's own config validation decides, as in openclaw/install.sh.
function allowConversationHooks(): number {
  const grantKey = 'plugins.entries.claude-mem.hooks.allowConversationAccess';
  const command = process.platform === 'win32' ? lookupWindowsCommand('openclaw') ?? 'openclaw.cmd' : 'openclaw';
  const invocation = buildSpawnSyncInvocation(command, ['config', 'set', grantKey, 'true'], {
    encoding: 'utf-8', timeout: 120_000,
  });
  const result = spawnSync(invocation.command, invocation.args, invocation.options);
  if (result.status === 0) {
    console.log("  Allowed claude-mem's conversation hooks");
    return 0;
  }

  const output = result.error?.message ?? `${result.stdout}${result.stderr}`.trim();
  if (output.includes('plugins.entries.claude-mem: Unrecognized key: "hooks"')) return 0;

  console.error(output);
  console.error('The plugin was copied, but its conversation hooks could not be allowed.');
  console.error('Without this, OpenClaw blocks prompt capture, context injection and session summaries.');
  console.error(`Run: openclaw config set ${grantKey} true`);
  return 1;
}

export async function installOpenClawIntegration(): Promise<number> {
  console.log('\nInstalling Claude-Mem for OpenClaw...\n');

  const pluginResult = installOpenClawPlugin();
  if (pluginResult !== 0) {
    return pluginResult;
  }

  const grantResult = allowConversationHooks();
  if (grantResult !== 0) {
    return grantResult;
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
