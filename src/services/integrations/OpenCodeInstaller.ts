
import path from 'path';
import { homedir } from 'os';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { existsSync, readFileSync, mkdirSync, copyFileSync, unlinkSync } from 'fs';
import { buildSpawnSyncInvocation, lookupWindowsCommand } from '../../shared/spawn.js';
import { logger } from '../../utils/logger.js';
import { findContextBlockRange } from '../../utils/context-injection.js';
import { getMcpServerAbsolutePath, getNodeAbsolutePath } from './install-paths.js';
import { parseJsonWithBom, writeJsonFileAtomic, writeTextFileAtomic } from '../../shared/atomic-json.js';
import { listOpenCodeMcpDefinitions } from '../../shared/opencode-host-config.js';

const OPENCODE_PLUGIN_CONFIG_PATH = './plugins/claude-mem.js';
const OPENCODE_MCP_SERVER_KEY = 'claude-mem';

/**
 * Partial-install exit code: the plugin was registered but its MCP entry could
 * not be, because the server script did not resolve. Distinct from a hard
 * failure (1) so the caller can still finish context injection and let the CLI
 * report a partial install — with the warning in its captured output — instead
 * of printing a blanket success.
 */
export const OPENCODE_MCP_REGISTRATION_INCOMPLETE = 2;

/**
 * Partial-install exit code: everything is installed, but the claude-mem block
 * an older install left in the global AGENTS.md could not be removed, so
 * OpenCode still shows that stale memory in every project. The CLI reports it
 * as a warning with the remedy rather than a clean success.
 */
export const OPENCODE_OLD_CONTEXT_BLOCK_LEFT = 3;

type OpenCodeConfig = {
  $schema?: string;
  plugin?: unknown;
  plugins?: unknown;
  [key: string]: unknown;
};

/** OpenCode's plugin API: 1 for OpenCode 1.x, 2 for OpenCode 2.x. */
export type OpenCodePluginApi = 1 | 2;

type OpenCodeVersion = [major: number, minor: number, patch: number];

/**
 * The oldest OpenCode that loads the plugin. Its default export is a
 * `{ id, server, setup }` definition object, and 1.3.4 is the first release
 * whose loader reads `server` from an object; older ones call every export
 * as a function and reject it.
 */
const OPENCODE_MIN_SUPPORTED_VERSION: OpenCodeVersion = [1, 3, 4];

/**
 * Reads `opencode --version` output: "1.18.35", "2.0.22", or
 * "opencode v2.0.23" (the form 2.0.23 prints, found live in #4519).
 */
export function parseOpenCodeVersion(output: string): OpenCodeVersion | null {
  const match = output.match(/^\s*(?:opencode2?\s+)?v?(\d+)\.(\d+)\.(\d+)/im);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compareOpenCodeVersions(left: OpenCodeVersion, right: OpenCodeVersion): number {
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/**
 * The newest OpenCode on PATH, or null when none answers `--version`.
 * OpenCode 2 installs its CLI as both `opencode` and `opencode2`.
 */
export function detectOpenCodeVersion(): OpenCodeVersion | null {
  let newest: OpenCodeVersion | null = null;
  for (const name of ['opencode', 'opencode2']) {
    const command = process.platform === 'win32' ? lookupWindowsCommand(name) : name;
    if (!command) continue;
    const invocation = buildSpawnSyncInvocation(command, ['--version'], {
      env: { ...process.env },
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5_000,
    });
    const result = spawnSync(invocation.command, invocation.args, invocation.options);
    if (result.status !== 0 || typeof result.stdout !== 'string') continue;
    const version = parseOpenCodeVersion(result.stdout);
    if (version && (!newest || compareOpenCodeVersions(version, newest) > 0)) newest = version;
  }
  return newest;
}

/** OpenCode 1 when no CLI answers: that is the config every install wrote before. */
function openCodePluginApiFor(version: OpenCodeVersion | null): OpenCodePluginApi {
  return version && version[0] >= 2 ? 2 : 1;
}

export function getOpenCodeConfigDirectory(): string {
  if (process.env.OPENCODE_CONFIG_DIR) {
    return process.env.OPENCODE_CONFIG_DIR;
  }
  // OpenCode resolves this with xdg-basedir, on every platform.
  return path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'opencode');
}

export function getOpenCodePluginsDirectory(): string {
  return path.join(getOpenCodeConfigDirectory(), 'plugins');
}

export function getOpenCodeConfigPath(): string {
  return path.join(getOpenCodeConfigDirectory(), 'opencode.json');
}

export function getOpenCodeAgentsMdPath(): string {
  return path.join(getOpenCodeConfigDirectory(), 'AGENTS.md');
}

export function getInstalledPluginPath(): string {
  return path.join(getOpenCodePluginsDirectory(), 'claude-mem.js');
}

function getOpenCodePluginEntries(config: OpenCodeConfig, key: 'plugin' | 'plugins' = 'plugin'): unknown[] {
  if (Array.isArray(config[key])) {
    return config[key] as unknown[];
  }
  return config[key] === undefined ? [] : [config[key]];
}

export function addOpenCodePluginReference(config: OpenCodeConfig): OpenCodeConfig {
  const existingPlugins = getOpenCodePluginEntries(config);
  if (existingPlugins.includes(OPENCODE_PLUGIN_CONFIG_PATH)) {
    return config;
  }

  return {
    ...config,
    plugin: [...existingPlugins, OPENCODE_PLUGIN_CONFIG_PATH],
  };
}

/**
 * Remove claude-mem's entry from `plugin` (OpenCode 1) and `plugins`
 * (OpenCode 2), keeping every other entry. A key the config lacks stays absent.
 */
export function removeOpenCodePluginReference(config: OpenCodeConfig): OpenCodeConfig {
  const next: OpenCodeConfig = { ...config };
  for (const key of ['plugin', 'plugins'] as const) {
    const plugins = getOpenCodePluginEntries(config, key);
    if (!plugins.includes(OPENCODE_PLUGIN_CONFIG_PATH)) continue;
    next[key] = plugins.filter((plugin) => plugin !== OPENCODE_PLUGIN_CONFIG_PATH);
  }
  return next;
}

function plainObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/**
 * How an `mcp` entry found under claude-mem's key relates to this installer:
 * `current` is exactly the entry this install writes; `ours` is an entry an
 * earlier install plausibly wrote (a local command whose script argument is
 * named `mcp-server.cjs` under any root, or an entry carrying no readable
 * command at all); `divergent` is anything else — a custom script, a remote
 * URL, a string command, a non-object — and is never rewritten or removed.
 */
export type OpenCodeMcpEntryClass = 'current' | 'ours' | 'divergent';

export interface OpenCodeMcpReferenceOptions {
  /**
   * The resolved MCP server script. Undefined resolves it through
   * `getMcpServerAbsolutePath()`; an explicit null means it could not be
   * resolved, so `add…` changes nothing and `current` classification is
   * impossible.
   */
  scriptPath?: string | null;
  /** Directory relative script arguments resolve against. */
  configDir?: string;
}

function commandArgumentBasename(argument: string, configDir: string): string {
  const resolved = path.isAbsolute(argument) ? argument : path.resolve(configDir, argument);
  const segments = resolved.split(/[\\/]+/).filter((segment) => segment.length > 0);
  return segments[segments.length - 1] ?? resolved;
}

export function classifyOpenCodeMcpEntry(
  entry: unknown,
  scriptPath: string | null,
  configDir: string,
): OpenCodeMcpEntryClass {
  const record = plainObject(entry);
  if (!record) return 'divergent';
  const command = record.command;
  if (
    scriptPath !== null
    && record.type === 'local'
    && Array.isArray(command)
    && JSON.stringify(command) === JSON.stringify([getNodeAbsolutePath(), scriptPath])
  ) {
    return 'current';
  }
  if (
    record.type === 'local'
    && Array.isArray(command)
    && command.some(
      (argument) => typeof argument === 'string'
        && commandArgumentBasename(argument, configDir) === 'mcp-server.cjs',
    )
  ) {
    return 'ours';
  }
  // No URL and no readable command: the entry cannot be a working custom
  // server, so refreshing or removing it cannot destroy a personalization.
  if (record.url === undefined && !Array.isArray(command) && typeof command !== 'string') {
    return 'ours';
  }
  return 'divergent';
}

interface McpFormSlot {
  present: boolean;
  entry: unknown;
}

/** The claude-mem entry of each MCP form (V1 `mcp.<key>`, V2 `mcp.servers.<key>`), read without merging. */
function readMcpFormSlots(config: OpenCodeConfig): Record<'v1' | 'v2', McpFormSlot> {
  const mcp = plainObject(config.mcp);
  const servers = mcp ? plainObject(mcp.servers) : undefined;
  const pick = (container: Record<string, unknown> | undefined): McpFormSlot => (
    container && OPENCODE_MCP_SERVER_KEY in container && container[OPENCODE_MCP_SERVER_KEY] !== undefined
      ? { present: true, entry: container[OPENCODE_MCP_SERVER_KEY] }
      : { present: false, entry: undefined }
  );
  return { v1: pick(mcp), v2: pick(servers) };
}

function resolveMcpReferenceOptions(opts: OpenCodeMcpReferenceOptions | undefined): {
  scriptPath: string | null;
  configDir: string;
} {
  return {
    scriptPath: opts?.scriptPath === undefined ? getMcpServerAbsolutePath() : opts.scriptPath,
    configDir: opts?.configDir ?? getOpenCodeConfigDirectory(),
  };
}

/** A copy of the config without its `mcp` key, for when the last entry was removed. */
function withoutMcp(config: OpenCodeConfig): OpenCodeConfig {
  const next: OpenCodeConfig = { ...config };
  delete next.mcp;
  return next;
}

/**
 * OpenCode 1 turns a server off with `enabled: false`; OpenCode 2 uses
 * `disabled: true` and has no `enabled` field
 * (https://opencode.ai/docs/mcp-servers/). Settings carried across a version
 * switch are rewritten to the target form's flag, so a server the user turned
 * off stays off.
 */
function translateMcpEnableFlag(settings: Record<string, unknown>, targetForm: 'v1' | 'v2'): Record<string, unknown> {
  const translated: Record<string, unknown> = { ...settings };
  if (targetForm === 'v2' && 'enabled' in translated) {
    if (translated.enabled === false) translated.disabled = true;
    delete translated.enabled;
  }
  if (targetForm === 'v1' && 'disabled' in translated) {
    if (translated.disabled === true) translated.enabled = false;
    delete translated.disabled;
  }
  return translated;
}

/**
 * Register claude-mem's MCP server in opencode.json as a local MCP server that
 * launches `node <absolute-path-to-mcp-server.cjs>` — OpenCode does NOT do
 * `${CLAUDE_PLUGIN_ROOT}` substitution, so the path must be baked absolute
 * (Rule B in install-paths.ts). The entry is written in the form of the host
 * API: V1 `mcp.claude-mem` for OpenCode 1, V2 `mcp.servers.claude-mem` for
 * OpenCode 2. The other form is removed only when it is ours (see
 * `classifyOpenCodeMcpEntry`); a divergent entry in either form is preserved
 * untouched. Other MCP servers are preserved untouched. Returns the config
 * unchanged when the server script cannot be resolved, so a broken build
 * never corrupts the user's opencode.json.
 */
export function addOpenCodeMcpReference(
  config: OpenCodeConfig,
  api: OpenCodePluginApi = 1,
  opts?: OpenCodeMcpReferenceOptions,
): OpenCodeConfig {
  return addOpenCodeMcpReferenceWithStatus(config, api, opts).config;
}

/**
 * `addOpenCodeMcpReference` plus whether this run actually resolved its own
 * `mcp-server.cjs`. The caller must not infer that from the resulting config:
 * a pre-existing entry — stale, or pointing at an unrelated existing file —
 * would masquerade as a successful registration. Surfacing the resolution
 * outcome is what lets the install report partial failure honestly.
 * `preservedDivergent` names each form whose existing entry was divergent and
 * therefore left in place; when it contains the canonical form,
 * `mcpServerResolved` is false for that reason rather than a missing script.
 */
export function addOpenCodeMcpReferenceWithStatus(
  config: OpenCodeConfig,
  api: OpenCodePluginApi = 1,
  opts?: OpenCodeMcpReferenceOptions,
): { config: OpenCodeConfig; mcpServerResolved: boolean; preservedDivergent: Array<'v1' | 'v2'> } {
  const { scriptPath, configDir } = resolveMcpReferenceOptions(opts);
  if (scriptPath === null) return { config, mcpServerResolved: false, preservedDivergent: [] };

  const command = [getNodeAbsolutePath(), scriptPath];
  const canonicalForm: 'v1' | 'v2' = api === 2 ? 'v2' : 'v1';
  const otherForm: 'v1' | 'v2' = api === 2 ? 'v1' : 'v2';
  const slots = readMcpFormSlots(config);
  const classify = (slot: McpFormSlot): OpenCodeMcpEntryClass | 'absent' => (
    slot.present ? classifyOpenCodeMcpEntry(slot.entry, scriptPath, configDir) : 'absent'
  );
  const canonicalClass = classify(slots[canonicalForm]);
  const otherClass = classify(slots[otherForm]);

  const preservedDivergent: Array<'v1' | 'v2'> = [];
  if (canonicalClass === 'divergent') preservedDivergent.push(canonicalForm);
  if (otherClass === 'divergent') preservedDivergent.push(otherForm);

  const writeCanonical = canonicalClass === 'absent' || canonicalClass === 'ours';
  const removeOther = otherClass === 'ours' || otherClass === 'current';
  const mcpServerResolved = canonicalClass !== 'divergent';
  if (!writeCanonical && !removeOther) {
    return { config, mcpServerResolved, preservedDivergent };
  }

  const nextMcp: Record<string, unknown> = { ...(plainObject(config.mcp) ?? {}) };
  if (removeOther && otherForm === 'v1') {
    delete nextMcp[OPENCODE_MCP_SERVER_KEY];
  }
  if (removeOther && otherForm === 'v2') {
    const serversCopy: Record<string, unknown> = { ...(plainObject(nextMcp.servers) ?? {}) };
    delete serversCopy[OPENCODE_MCP_SERVER_KEY];
    if (Object.keys(serversCopy).length === 0) delete nextMcp.servers;
    else nextMcp.servers = serversCopy;
  }
  if (writeCanonical) {
    // Refreshing an ours entry keeps its extra fields (enabled, env, …); only
    // type and command are replaced with this install's values. Migrating the
    // other form carries its extra fields the same way, so a server the user
    // disabled in one form is not silently re-enabled by the version switch;
    // the canonical entry, when present, wins per field.
    const carriedSettings = removeOther
      ? translateMcpEnableFlag(plainObject(slots[otherForm].entry) ?? {}, canonicalForm)
      : {};
    const entry: Record<string, unknown> = {
      ...carriedSettings,
      ...(plainObject(slots[canonicalForm].entry) ?? {}),
      type: 'local',
      command,
    };
    if (canonicalForm === 'v1') {
      nextMcp[OPENCODE_MCP_SERVER_KEY] = entry;
    } else {
      const serversCopy: Record<string, unknown> = { ...(plainObject(nextMcp.servers) ?? {}) };
      serversCopy[OPENCODE_MCP_SERVER_KEY] = entry;
      nextMcp.servers = serversCopy;
    }
  }

  return {
    config: Object.keys(nextMcp).length === 0 ? withoutMcp(config) : { ...config, mcp: nextMcp },
    mcpServerResolved,
    preservedDivergent,
  };
}

/**
 * Remove claude-mem's MCP entries from opencode.json in both forms, but only
 * the ones classified ours; divergent entries and every other MCP server are
 * preserved. Containers left empty (`mcp.servers`, then `mcp`) are dropped.
 */
export function removeOpenCodeMcpReference(
  config: OpenCodeConfig,
  opts?: OpenCodeMcpReferenceOptions,
): OpenCodeConfig {
  const { scriptPath, configDir } = resolveMcpReferenceOptions(opts);
  const slots = readMcpFormSlots(config);
  const removable = (slot: McpFormSlot): boolean => (
    slot.present && classifyOpenCodeMcpEntry(slot.entry, scriptPath, configDir) !== 'divergent'
  );
  const removeV1 = removable(slots.v1);
  const removeV2 = removable(slots.v2);
  if (!removeV1 && !removeV2) return config;

  const nextMcp: Record<string, unknown> = { ...plainObject(config.mcp)! };
  if (removeV1) delete nextMcp[OPENCODE_MCP_SERVER_KEY];
  if (removeV2) {
    const serversCopy: Record<string, unknown> = { ...plainObject(nextMcp.servers)! };
    delete serversCopy[OPENCODE_MCP_SERVER_KEY];
    if (Object.keys(serversCopy).length === 0) delete nextMcp.servers;
    else nextMcp.servers = serversCopy;
  }
  return Object.keys(nextMcp).length === 0 ? withoutMcp(config) : { ...config, mcp: nextMcp };
}

/** The config key a definition form writes, as a user would look it up. */
function mcpDefinitionLabel(form: 'v1' | 'v2'): string {
  return form === 'v2'
    ? `mcp.servers.${OPENCODE_MCP_SERVER_KEY}`
    : `mcp.${OPENCODE_MCP_SERVER_KEY}`;
}

function warnOpenCodeMcp(message: string, path: string): void {
  logger.warn('OPENCODE', message, { path });
  console.warn(`  ${message}`);
}

function warnPreservedDivergentMcpDefinition(
  form: 'v1' | 'v2',
  configPath: string,
  removeManually = false,
  note = '',
): void {
  const remedy = removeManually
    ? ` — remove it manually, then re-run the install to register the ${OPENCODE_MCP_SERVER_KEY} MCP server`
    : '';
  warnOpenCodeMcp(
    `Existing MCP server definition preserved (divergent command): ${mcpDefinitionLabel(form)} in ${configPath}${remedy}${note}`,
    configPath,
  );
}

/**
 * Report every claude-mem MCP definition outside `exceptPath`. Those files
 * are never edited here (a JSONC file would lose its comments); the warning
 * names the exact key and file so the user can remove the duplicate by hand.
 * At deregistration the wording says the definition remains active, because
 * the uninstaller cannot remove it and the host will keep serving it.
 */
function warnDuplicateMcpDefinitions(
  exceptPath: string,
  scriptPath: string | null,
  context: 'register' | 'deregister',
): void {
  const definitions = listOpenCodeMcpDefinitions({
    configDir: getOpenCodeConfigDirectory(),
    includeSystems: true,
    includeProject: false,
    server: OPENCODE_MCP_SERVER_KEY,
  });
  for (const definition of definitions) {
    if (path.resolve(definition.configPath) === path.resolve(exceptPath)) continue;
    const entryClass = classifyOpenCodeMcpEntry(
      definition.entry,
      scriptPath,
      path.dirname(definition.configPath),
    );
    if (entryClass === 'divergent') {
      warnPreservedDivergentMcpDefinition(
        definition.form,
        definition.configPath,
        false,
        context === 'deregister' ? ' — it remains active after uninstall until removed manually' : '',
      );
    } else if (context === 'deregister') {
      warnOpenCodeMcp(
        `MCP server definition remains after uninstall: ${mcpDefinitionLabel(definition.form)} in ${definition.configPath} — this file is not edited by the installer; remove this entry manually to stop the ${OPENCODE_MCP_SERVER_KEY} MCP server`,
        definition.configPath,
      );
    } else {
      warnOpenCodeMcp(
        `Duplicate MCP server definition: ${mcpDefinitionLabel(definition.form)} in ${definition.configPath} — remove one of the definitions`,
        definition.configPath,
      );
    }
  }
}

/**
 * OpenCode 1 gets the `plugin` entry every install has written. OpenCode 2
 * loads `plugins/claude-mem.js` from its plugin directory by itself and drops
 * a configured plugin path that is a file, warning "configured plugin path
 * must be a directory" on every start, so for 2 the entry is removed instead.
 */
export function registerOpenCodePluginInConfig(api: OpenCodePluginApi = 1): number {
  const configPath = getOpenCodeConfigPath();
  const defaultConfig: OpenCodeConfig = {
    $schema: 'https://opencode.ai/config.json',
  };

  try {
    const config = existsSync(configPath)
      ? parseJsonWithBom<OpenCodeConfig>(readFileSync(configPath, 'utf-8'))
      : defaultConfig;
    const withPlugin = api === 2
      ? removeOpenCodePluginReference(config)
      : addOpenCodePluginReference(config);
    const scriptPath = getMcpServerAbsolutePath();
    const { config: updatedConfig, mcpServerResolved, preservedDivergent } =
      addOpenCodeMcpReferenceWithStatus(withPlugin, api, {
        scriptPath,
        configDir: getOpenCodeConfigDirectory(),
      });
    const canonicalForm: 'v1' | 'v2' = api === 2 ? 'v2' : 'v1';
    const canonicalDivergent = preservedDivergent.includes(canonicalForm);

    // Preserved-entry and duplicate-definition warnings go out before the
    // write; the success log after it. A disputed canonical slot is an
    // unresolved registration whose cause is the user's custom entry, not a
    // missing build, so it gets its own warning and remedy.
    if (canonicalDivergent) {
      warnPreservedDivergentMcpDefinition(canonicalForm, configPath, true);
    }
    for (const form of preservedDivergent) {
      if (form !== canonicalForm) warnPreservedDivergentMcpDefinition(form, configPath);
    }
    warnDuplicateMcpDefinitions(configPath, scriptPath, 'register');

    writeJsonFileAtomic(configPath, updatedConfig);

    // Warn conservatively whenever this run could not resolve its own MCP
    // server script. The final config is deliberately NOT consulted: a retained
    // entry cannot be trusted as claude-mem's server just because its command
    // names an existing file, and a stale entry must not be silently reported
    // as a successful registration. The warning goes to stderr (captured by the
    // installer's console buffer) as well as the log file, and the partial
    // result is returned to the caller — a log-file-only warning plus a success
    // exit would let the user believe the integration is complete.
    if (!mcpServerResolved && canonicalDivergent) {
      return OPENCODE_MCP_REGISTRATION_INCOMPLETE;
    }
    if (!mcpServerResolved) {
      const message = 'MCP server script not found — claude-mem MCP server could not be registered';
      logger.warn('OPENCODE', message, { path: configPath });
      console.warn(`  ${message}: ${configPath}`);
      return OPENCODE_MCP_REGISTRATION_INCOMPLETE;
    }

    console.log(`  Plugin registered in: ${configPath}`);
    logger.info('OPENCODE', 'Plugin registered in config', { path: configPath });

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to register OpenCode plugin in config: ${message}`);
    return 1;
  }
}

export function deregisterOpenCodePluginFromConfig(): number {
  const configPath = getOpenCodeConfigPath();
  const scriptPath = getMcpServerAbsolutePath();

  // Report definitions outside opencode.json first, so they are named even
  // when the JSON file is absent or cannot be parsed; they stay in place.
  warnDuplicateMcpDefinitions(configPath, scriptPath, 'deregister');
  if (!existsSync(configPath)) {
    return 0;
  }

  try {
    const config = parseJsonWithBom<OpenCodeConfig>(readFileSync(configPath, 'utf-8'));
    const slots = readMcpFormSlots(config);
    for (const form of ['v1', 'v2'] as const) {
      const slot = slots[form];
      if (
        slot.present
        && classifyOpenCodeMcpEntry(slot.entry, scriptPath, path.dirname(configPath)) === 'divergent'
      ) {
        warnPreservedDivergentMcpDefinition(form, configPath);
      }
    }
    const updatedConfig = removeOpenCodeMcpReference(removeOpenCodePluginReference(config), {
      scriptPath,
      configDir: getOpenCodeConfigDirectory(),
    });

    // Not ours to rewrite when claude-mem isn't in it: that would reformat the user's file.
    if (JSON.stringify(updatedConfig) === JSON.stringify(config)) return 0;

    writeJsonFileAtomic(configPath, updatedConfig);
    console.log(`  Plugin deregistered from: ${configPath}`);
    logger.info('OPENCODE', 'Plugin deregistered from config', { path: configPath });

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to deregister OpenCode plugin from config: ${message}`);
    return 1;
  }
}

export function findBuiltPluginPath(): string | null {
  const possiblePaths = [
    path.join(
      process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'),
      'plugins', 'marketplaces', 'thedotmack',
      'dist', 'opencode-plugin', 'index.js',
    ),
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'dist', 'opencode-plugin', 'index.js'),
  ];

  for (const candidatePath of possiblePaths) {
    if (existsSync(candidatePath)) {
      return candidatePath;
    }
  }

  return null;
}

export function installOpenCodePlugin(version: OpenCodeVersion | null = detectOpenCodeVersion()): number {
  if (version && compareOpenCodeVersions(version, OPENCODE_MIN_SUPPORTED_VERSION) < 0) {
    console.warn(
      `  OpenCode ${version.join('.')} cannot load the claude-mem plugin; it needs OpenCode ${OPENCODE_MIN_SUPPORTED_VERSION.join('.')} or later. Update OpenCode, then restart it.`,
    );
  }

  const builtPluginPath = findBuiltPluginPath();
  if (!builtPluginPath) {
    console.error('Could not find built OpenCode plugin bundle.');
    console.error('  Expected at: dist/opencode-plugin/index.js');
    console.error('  Run the build first: npm run build');
    return 1;
  }

  const pluginsDirectory = getOpenCodePluginsDirectory();
  const destinationPath = getInstalledPluginPath();

  try {
    mkdirSync(pluginsDirectory, { recursive: true });

    copyFileSync(builtPluginPath, destinationPath);

    console.log(`  Plugin installed to: ${destinationPath}`);
    logger.info('OPENCODE', 'Plugin installed', { destination: destinationPath });

    const registerResult = registerOpenCodePluginInConfig(openCodePluginApiFor(version));
    if (registerResult !== 0) {
      return registerResult;
    }

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to install OpenCode plugin: ${message}`);
    return 1;
  }
}

function writeOrRemoveCleanedAgentsMd(agentsMdPath: string, trimmedContent: string): void {
  if (
    trimmedContent.length === 0 ||
    trimmedContent === '# Claude-Mem Memory Context'
  ) {
    unlinkSync(agentsMdPath);
    console.log(`  Removed empty AGENTS.md`);
  } else {
    writeTextFileAtomic(agentsMdPath, trimmedContent + '\n');
    console.log(`  Cleaned context from AGENTS.md`);
  }
}

export function uninstallOpenCodePlugin(): number {
  let hasErrors = false;

  const pluginPath = getInstalledPluginPath();
  if (existsSync(pluginPath)) {
    try {
      unlinkSync(pluginPath);
      console.log(`  Removed plugin: ${pluginPath}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`  Failed to remove plugin: ${message}`);
      hasErrors = true;
    }
  }

  if (deregisterOpenCodePluginFromConfig() !== 0) {
    hasErrors = true;
  }

  if (!removeContextBlockFromAgentsMd()) {
    hasErrors = true;
  }

  return hasErrors ? 1 : 0;
}

/**
 * Strip claude-mem's context block from OpenCode's global AGENTS.md
 * (`~/.config/opencode/AGENTS.md`). Older installs wrote memory there, read
 * from the `opencode` project key, which nothing has written since #3803.
 * OpenCode loads that file for every project, so one stale block showed up in
 * all of them. The plugin now injects each project's own context into the
 * system prompt instead. The user's own content in the file stays, and a file
 * holding nothing else is removed. Returns false when the file could not be
 * read or rewritten.
 */
export function removeContextBlockFromAgentsMd(): boolean {
  const agentsMdPath = getOpenCodeAgentsMdPath();
  if (!existsSync(agentsMdPath)) return true;

  let content: string;
  try {
    content = readFileSync(agentsMdPath, 'utf-8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`  Failed to read AGENTS.md: ${message}`);
    return false;
  }

  const block = findContextBlockRange(content);
  if (!block) return true;

  const trimmedContent = (
    content.slice(0, block.start).trimEnd() +
    '\n' +
    content.slice(block.end).trimStart()
  ).trim();
  try {
    writeOrRemoveCleanedAgentsMd(agentsMdPath, trimmedContent);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`  Failed to clean AGENTS.md: ${message}`);
    return false;
  }
}

export async function installOpenCodeIntegration(): Promise<number> {
  console.log('\nInstalling Claude-Mem for OpenCode...\n');

  const pluginResult = installOpenCodePlugin();
  const mcpIncomplete = pluginResult === OPENCODE_MCP_REGISTRATION_INCOMPLETE;
  if (pluginResult !== 0 && !mcpIncomplete) {
    return pluginResult;
  }

  // The plugin injects each project's memory itself; a block an older install
  // left in the global AGENTS.md would show stale memory in every project.
  const oldContextBlockRemoved = removeContextBlockFromAgentsMd();
  if (!oldContextBlockRemoved) {
    logger.warn('OPENCODE', 'Could not remove the old claude-mem block from the global AGENTS.md during install', {
      path: getOpenCodeAgentsMdPath(),
    });
  }

  if (mcpIncomplete) {
    // Registration resolves exactly when the script resolves, so a resolved
    // script here means the canonical slot holds a preserved divergent entry
    // (already named by register's warning), never a missing build.
    if (getMcpServerAbsolutePath() === null) {
      console.warn(`
OpenCode integration installed partially!

Plugin installed to: ${getInstalledPluginPath()}
MCP server: NOT registered (mcp-server.cjs not found)

Next steps:
  1. Restore the plugin build, then re-run the OpenCode install to register the MCP server
  2. Restart OpenCode to load the plugin
`);
    } else {
      console.warn(`
OpenCode integration installed partially!

Plugin installed to: ${getInstalledPluginPath()}
MCP server: NOT registered — the existing claude-mem entry in ${getOpenCodeConfigPath()} points at a custom command and was preserved (see the warning above)

Next steps:
  1. Remove the claude-mem MCP entry from ${getOpenCodeConfigPath()} manually, then re-run the OpenCode install to register the MCP server
  2. Restart OpenCode to load the plugin
`);
    }
    return OPENCODE_MCP_REGISTRATION_INCOMPLETE;
  }

  if (!oldContextBlockRemoved) {
    console.warn(`
OpenCode integration installed, but the old claude-mem memory block in
${getOpenCodeAgentsMdPath()} could not be removed (see above).
OpenCode shows that stale block in every project until it is deleted.
`);
    return OPENCODE_OLD_CONTEXT_BLOCK_LEFT;
  }

  console.log(`
Installation complete!

Plugin installed to: ${getInstalledPluginPath()}
Memory context: injected by the plugin into each project's requests

Next steps:
  1. Start claude-mem worker: npx claude-mem start
  2. Restart OpenCode to load the plugin
  3. Memory capture is automatic from then on
`);

  return 0;
}
