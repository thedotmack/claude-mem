
import path from 'path';
import { homedir } from 'os';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'fs';
import { logger } from '../../utils/logger.js';
import { getMcpServerAbsolutePath, getNodeAbsolutePath } from './install-paths.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { parseJsonWithBom, parseJsonc, stripUtf8Bom, writeJsonFileAtomic, writeTextFileAtomic } from '../../shared/atomic-json.js';
import { injectContextIntoMarkdownFile, removeContextFromMarkdownFile } from '../../utils/context-injection.js';

export const PLACEHOLDER_CONTEXT = `# claude-mem: Cross-Session Memory

*No context yet. Complete your first session and context will appear here.*

Use claude-mem's MCP search tools for manual memory queries.`;

export function buildMcpServerEntry(mcpServerPath: string): { command: string; args: string[] } {
  return {
    command: getNodeAbsolutePath(),
    args: [mcpServerPath],
  };
}

export function writeMcpJsonConfig(
  configFilePath: string,
  mcpServerPath: string,
  serversKeyName: string = 'mcpServers',
  entryExtras: Record<string, unknown> = {},
): void {
  const parentDirectory = path.dirname(configFilePath);
  mkdirSync(parentDirectory, { recursive: true });

  const existingConfig = readJsonSafe<Record<string, any>>(configFilePath, {});

  if (!existingConfig[serversKeyName]) {
    existingConfig[serversKeyName] = {};
  }

  existingConfig[serversKeyName]['claude-mem'] = { ...buildMcpServerEntry(mcpServerPath), ...entryExtras };

  // Other MCP servers live in this file too, so replace it rather than truncate
  // it: an interrupted write must not leave a config every MCP host then fails
  // to parse. writeJsonFileAtomic writes the same bytes via a temp file + rename.
  writeJsonFileAtomic(configFilePath, existingConfig);
}

interface McpInstallerConfig {
  ideId: string;
  ideLabel: string;
  configPath: string;
  configKey: 'servers' | 'mcpServers';
  contextPath?: string;
  /** Extra fields for the claude-mem entry that the host needs beyond command and args. */
  entryExtras?: Record<string, unknown>;
}

function installMcpIntegration(config: McpInstallerConfig): () => Promise<number> {
  return async (): Promise<number> => {
    console.log(`\nInstalling Claude-Mem MCP integration for ${config.ideLabel}...\n`);

    const mcpServerPath = getMcpServerAbsolutePath();
    if (!mcpServerPath) {
      console.error('Could not find MCP server script');
      console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs');
      return 1;
    }

    const configPath = config.configPath;

    const skipWarpConfigWrite = config.ideId === 'warp' && !existsSync(path.dirname(configPath));

    const contextPath = config.contextPath;

    try {
      if (config === AIR_CONFIG) {
        const entry = readAirConfig().mcpServers?.['claude-mem'];
        if (entry !== undefined && !matchesAirEntry(entry, mcpServerPath)) {
          throw new Error('A custom claude-mem entry already exists in ' + configPath);
        }
      }
      writeMcpConfigAndContext(config, configPath, mcpServerPath, skipWarpConfigWrite, contextPath);
      return 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\nInstallation failed: ${message}`);
      return 1;
    }
  };
}

function writeMcpConfigAndContext(
  config: McpInstallerConfig,
  configPath: string,
  mcpServerPath: string,
  skipWarpConfigWrite: boolean,
  contextPath: string | undefined,
): void {
  if (skipWarpConfigWrite) {
    console.log(`  Note: ~/.warp/ not found. MCP may need to be configured via Warp Drive UI.`);
  } else {
    writeMcpJsonConfig(configPath, mcpServerPath, config.configKey, config.entryExtras);
    console.log(`  MCP config written to: ${configPath}`);
  }

  if (contextPath) {
    injectContextIntoMarkdownFile(contextPath, PLACEHOLDER_CONTEXT);
    console.log(`  Context placeholder written to: ${contextPath}`);
  }

  const summaryLines = [`\nInstallation complete!\n`];
  summaryLines.push(`MCP config:  ${configPath}`);
  if (contextPath) {
    summaryLines.push(`Context:     ${contextPath}`);
  }
  summaryLines.push('');
  summaryLines.push(`Note: This is an MCP-only integration providing search tools and context.`);
  summaryLines.push(`Transcript capture is not available for ${config.ideLabel}.`);
  if (config.ideId === 'warp') {
    summaryLines.push('If MCP config via file is not supported, configure MCP through Warp Drive UI.');
  }
  summaryLines.push('');
  summaryLines.push('Next steps:');
  summaryLines.push('  1. Start claude-mem worker: npx claude-mem start');
  summaryLines.push(`  2. Restart ${config.ideLabel} to pick up the MCP server`);
  summaryLines.push('');
  console.log(summaryLines.join('\n'));
}

const COPILOT_CLI_CONFIG: McpInstallerConfig = {
  ideId: 'copilot-cli',
  ideLabel: 'Copilot CLI',
  // Copilot CLI loads user-level MCP servers from mcp-config.json in its config
  // directory: ~/.copilot, or the directory COPILOT_HOME names.
  configPath: path.join(process.env.COPILOT_HOME || path.join(homedir(), '.copilot'), 'mcp-config.json'),
  configKey: 'mcpServers',
  contextPath: path.join(process.cwd(), '.github', 'copilot-instructions.md'),
  // Copilot (CLI and VS Code) exposes only the tools an entry lists. Without
  // `tools` the server connects but the model never sees its tools.
  entryExtras: { type: 'local', tools: ['*'] },
};

/** Remove claude-mem from Copilot CLI's MCP servers so Copilot stops launching a deleted MCP server. Returns 0 when an entry was removed. */
export function uninstallCopilotCliMcpIntegration(): number {
  const { configPath, contextPath } = COPILOT_CLI_CONFIG;
  let registered = false;
  let contextRemoved = false;
  try {
    const config = readJsonSafe<Record<string, any>>(configPath, {});
    registered = Boolean(config.mcpServers?.['claude-mem']);
    if (registered) {
      delete config.mcpServers['claude-mem'];
      writeJsonFileAtomic(configPath, config);
      console.log(`  Removed claude-mem from the Copilot (CLI and VS Code) MCP servers in: ${configPath}`);
    }
  } finally {
    // A config that can't be edited still throws, after the project's file is cleaned.
    contextRemoved = removeContextFromMarkdownFile(contextPath!);
    if (contextRemoved) console.log(`  Removed the claude-mem section from: ${contextPath}`);
  }
  return registered || contextRemoved ? 0 : 1;
}

const ROO_CODE_CONFIG: McpInstallerConfig = {
  ideId: 'roo-code',
  ideLabel: 'Roo Code',
  configPath: path.join(process.cwd(), '.roo', 'mcp.json'),
  configKey: 'mcpServers',
  contextPath: path.join(process.cwd(), '.roo', 'rules', 'claude-mem-context.md'),
};

/**
 * Remove claude-mem's MCP server and rules from the `.roo` folder of the current
 * project, where the installer writes them. Returns 0 when either was removed.
 */
export function uninstallRooCodeMcpIntegration(): number {
  const { configPath, contextPath } = ROO_CODE_CONFIG;
  let registered = false;
  let contextRemoved = false;
  try {
    const config = readJsonSafe<Record<string, any>>(configPath, {});
    registered = Boolean(config.mcpServers?.['claude-mem']);
    if (registered) {
      delete config.mcpServers['claude-mem'];
      writeJsonFileAtomic(configPath, config);
      console.log(`  Removed claude-mem from the Roo Code MCP servers in: ${configPath}`);
    }
  } finally {
    // A config that can't be edited still throws, after the project's file is cleaned.
    contextRemoved = removeContextFromMarkdownFile(contextPath!);
    if (contextRemoved) console.log(`  Removed the claude-mem section from: ${contextPath}`);
  }
  return registered || contextRemoved ? 0 : 1;
}

const AIR_CONFIG: McpInstallerConfig = {
  ideId: 'jetbrains-air',
  ideLabel: 'JetBrains Air',
  configPath: path.join(homedir(), '.jetbrains', 'mcp', 'mcp.json'),
  configKey: 'mcpServers',
};

function readAirConfig() {
  const config = readJsonSafe<Record<string, any>>(AIR_CONFIG.configPath, {});
  const servers = config?.mcpServers;
  if (!config || typeof config !== 'object' || Array.isArray(config)
    || (servers !== undefined && (!servers || typeof servers !== 'object' || Array.isArray(servers)))) {
    throw new Error('Invalid JetBrains MCP configuration. Expected an object with an optional mcpServers object.');
  }
  return config;
}

function matchesAirEntry(entry: unknown, serverPath: string): boolean {
  if (!entry || typeof entry !== 'object') return false;
  const { command, args } = entry as Record<string, unknown>;
  return Object.keys(entry).length === 2 && command === getNodeAbsolutePath()
    && Array.isArray(args) && args.length === 1 && args[0] === serverPath;
}

export function uninstallJetBrainsAirMcpIntegration(serverPath = getMcpServerAbsolutePath()): number {
  const config = readAirConfig();
  if (!serverPath || !matchesAirEntry(config.mcpServers?.['claude-mem'], serverPath)) return 1;
  delete config.mcpServers['claude-mem'];
  writeJsonFileAtomic(AIR_CONFIG.configPath, config);
  return 0;
}

const JUNIE_CONFIG: McpInstallerConfig = {
  ideId: 'junie',
  ideLabel: 'JetBrains Junie',
  configPath: path.join(homedir(), '.junie', 'mcp', 'mcp.json'),
  configKey: 'mcpServers',
};

export function uninstallJunieMcpIntegration(): number {
  const { configPath, configKey } = JUNIE_CONFIG;
  const config = readJsonSafe<Record<string, any>>(configPath, {});
  if (!config[configKey]?.['claude-mem']) return 1;
  delete config[configKey]['claude-mem'];
  writeJsonFileAtomic(configPath, config);
  console.log(`  Removed claude-mem from the Junie MCP servers in: ${configPath}`);
  return 0;
}

const WARP_CONFIG: McpInstallerConfig = {
  ideId: 'warp',
  ideLabel: 'Warp',
  configPath: path.join(homedir(), '.warp', '.mcp.json'),
  configKey: 'mcpServers',
  contextPath: path.join(process.cwd(), 'WARP.md'),
};

/** Remove claude-mem from Warp's global MCP servers so Warp stops launching a deleted MCP server. Returns 0 when an entry was removed. */
export function uninstallWarpMcpIntegration(): number {
  const { configPath, contextPath } = WARP_CONFIG;
  let registered = false;
  let contextRemoved = false;
  try {
    const config = readJsonSafe<Record<string, any>>(configPath, {});
    registered = Boolean(config.mcpServers?.['claude-mem']);
    if (registered) {
      delete config.mcpServers['claude-mem'];
      writeJsonFileAtomic(configPath, config);
      console.log(`  Removed claude-mem from the Warp MCP servers in: ${configPath}`);
    }
  } finally {
    // A config that can't be edited still throws, after the project's file is cleaned.
    contextRemoved = removeContextFromMarkdownFile(contextPath!);
    if (contextRemoved) console.log(`  Removed the claude-mem section from: ${contextPath}`);
  }
  return registered || contextRemoved ? 0 : 1;
}

/**
 * Goose reads config.yaml from %APPDATA%\Block\goose\config on Windows and
 * $XDG_CONFIG_HOME/goose, else ~/.config/goose, on macOS and Linux. An absolute
 * GOOSE_PATH_ROOT moves it to <root>/config on every OS. Goose ignores a
 * relative value of either variable (crates/goose/src/config/paths.rs).
 */
export function getGooseConfigPath(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  const { join } = platform === 'win32' ? path.win32 : path.posix;
  // Rust's Path::is_absolute, which Goose uses, needs a drive or UNC prefix on Windows; Node also accepts a bare `\goose`.
  const isAbsolute = platform === 'win32'
    ? (value: string) => /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(value)
    : path.posix.isAbsolute;
  if (env.GOOSE_PATH_ROOT && isAbsolute(env.GOOSE_PATH_ROOT)) {
    return join(env.GOOSE_PATH_ROOT, 'config', 'config.yaml');
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homedir(), 'AppData', 'Roaming');
    return path.win32.join(appData, 'Block', 'goose', 'config', 'config.yaml');
  }
  const configHome = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
    ? env.XDG_CONFIG_HOME
    : path.join(homedir(), '.config');
  return path.join(configHome, 'goose', 'config.yaml');
}

function buildGooseClaudeMemExtensionLines(mcpServerPath: string, indent: string): string[] {
  return [
    `${indent}claude-mem:`,
    `${indent}  enabled: true`,
    `${indent}  type: stdio`,
    `${indent}  name: claude-mem`,
    `${indent}  cmd: ${JSON.stringify(getNodeAbsolutePath())}`,
    `${indent}  args:`,
    `${indent}    - ${JSON.stringify(mcpServerPath)}`,
    `${indent}  timeout: 300`,
  ];
}

function leadingSpaceCount(line: string): number {
  return line.length - line.trimStart().length;
}

function isYamlContentLine(line: string): boolean {
  return line.trim() !== '' && !line.trimStart().startsWith('#');
}

/** What follows `key:` when `line` is that key at `indent`, written plain or quoted; null for any other line. */
function yamlKeyLineRest(line: string, indent: string, key: string): string | null {
  const match = new RegExp(`^${indent}(["']?)${key}\\1:`).exec(line);
  if (!match) return null;
  const rest = line.slice(match[0].length);
  return rest === '' || /^\s/.test(rest) ? rest : null;
}

interface GooseExtensionsSpan {
  lines: string[];
  /** Line of the top-level `extensions:` key. */
  header: number;
  /** First line after the mapping (the next top-level key, or end of file). */
  end: number;
  indent: string;
  /** The claude-mem entry's [start, end) lines, or null when there is none. */
  claudeMemEntry: [number, number] | null;
}

/** Where the top-level `extensions` mapping and its claude-mem entry sit in `content`; null when there is no such mapping. */
function findGooseExtensionsSpan(content: string): GooseExtensionsSpan | null {
  const lines = content.split('\n');
  const header = lines.findIndex(line => yamlKeyLineRest(line, '', 'extensions') !== null);
  if (header === -1) return null;
  if (isYamlContentLine(yamlKeyLineRest(lines[header], '', 'extensions')!)) {
    throw new Error('Goose config.yaml sets extensions inline; write it as a block mapping and try again');
  }

  // The mapping runs to the next top-level key; entries keep the indent of those already there.
  let end = header + 1;
  while (end < lines.length && !(isYamlContentLine(lines[end]) && leadingSpaceCount(lines[end]) === 0)) end++;
  const firstEntry = lines.slice(header + 1, end).find(isYamlContentLine);
  const indent = ' '.repeat(firstEntry ? leadingSpaceCount(firstEntry) : 2);

  const existing = lines.findIndex((line, index) => index > header && index < end && yamlKeyLineRest(line, indent, 'claude-mem') !== null);
  if (existing === -1) return { lines, header, end, indent, claudeMemEntry: null };
  // The entry runs to the next sibling; blank lines and comments just before it stay with it.
  let existingEnd = existing + 1;
  while (existingEnd < end && !(isYamlContentLine(lines[existingEnd]) && leadingSpaceCount(lines[existingEnd]) <= indent.length)) {
    existingEnd++;
  }
  while (existingEnd > existing + 1 && !isYamlContentLine(lines[existingEnd - 1])) existingEnd--;
  return { lines, header, end, indent, claudeMemEntry: [existing, existingEnd] };
}

/**
 * `content` with claude-mem set in the top-level `extensions` mapping, the
 * only place Goose starts MCP servers from: it never reads a `mcpServers` key
 * in config.yaml. Every other line stays as written, including the
 * `mcpServers` block that earlier installs left behind.
 */
function upsertGooseExtension(content: string, mcpServerPath: string): string {
  const span = findGooseExtensionsSpan(content);
  if (!span) {
    const lines = content.trimEnd() ? content.trimEnd().split('\n') : [];
    const documentEnd = lines.findIndex(line => /^\.\.\.(?:\s|$)/.test(line));
    // Entries after `...` are outside the YAML document and cannot be loaded.
    lines.splice(documentEnd === -1 ? lines.length : documentEnd, 0,
      'extensions:', ...buildGooseClaudeMemExtensionLines(mcpServerPath, '  '));
    return lines.join('\n') + '\n';
  }
  const { lines, header, indent, claudeMemEntry } = span;
  const extension = buildGooseClaudeMemExtensionLines(mcpServerPath, indent);
  if (!claudeMemEntry) {
    return [...lines.slice(0, header + 1), ...extension, ...lines.slice(header + 1)].join('\n');
  }
  return [...lines.slice(0, claudeMemEntry[0]), ...extension, ...lines.slice(claudeMemEntry[1])].join('\n');
}

/**
 * `content` without the claude-mem entry under `extensions` (and without the
 * `extensions:` key itself when nothing else is left in it); null when there
 * is no entry to remove.
 */
function removeGooseExtension(content: string): string | null {
  const span = findGooseExtensionsSpan(content);
  if (!span?.claudeMemEntry) return null;
  const { lines, header, end, claudeMemEntry: [entryStart, entryEnd] } = span;
  const remaining = [...lines.slice(0, entryStart), ...lines.slice(entryEnd)];
  const removedCount = entryEnd - entryStart;
  const mappingStillHasEntries = remaining.slice(header + 1, end - removedCount).some(isYamlContentLine);
  if (!mappingStillHasEntries) remaining.splice(header, 1);
  return remaining.join('\n');
}

export async function installGooseMcpIntegration(): Promise<number> {
  console.log('\nInstalling Claude-Mem MCP integration for Goose...\n');

  const mcpServerPath = getMcpServerAbsolutePath();
  if (!mcpServerPath) {
    console.error('Could not find MCP server script');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs');
    return 1;
  }

  const configPath = getGooseConfigPath();
  const configDirectory = path.dirname(configPath);

  try {
    mkdirSync(configDirectory, { recursive: true });
    mergeGooseYamlConfig(configPath, mcpServerPath);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    return 1;
  }
}

/** Remove claude-mem from Goose's extensions so Goose stops launching a deleted MCP server. Returns 0 when an entry was removed. */
export function uninstallGooseMcpIntegration(configPath: string = getGooseConfigPath()): number {
  if (!existsSync(configPath)) return 1;
  const updated = removeGooseExtension(stripUtf8Bom(readFileSync(configPath, 'utf-8')));
  if (updated === null) return 1;
  // The Goose config is a user-owned YAML file other extensions share: write it
  // through a temp file and a rename so an interrupted uninstall cannot leave a
  // half-written config.yaml that stops Goose from starting.
  writeTextFileAtomic(configPath, updated);
  console.log(`  Removed claude-mem from the Goose extensions of: ${configPath}`);
  return 0;
}

export function mergeGooseYamlConfig(configPath: string, mcpServerPath: string): void {
  const yamlContent = existsSync(configPath) ? stripUtf8Bom(readFileSync(configPath, 'utf-8')) : '';
  writeTextFileAtomic(configPath, upsertGooseExtension(yamlContent, mcpServerPath));
  console.log(`  Registered claude-mem in the Goose extensions of: ${configPath}`);

  console.log(`
Installation complete!

MCP config:  ${configPath}

Note: This is an MCP-only integration providing search tools and context.
Transcript capture is not available for Goose.

Next steps:
  1. Start claude-mem worker: npx claude-mem start
  2. Restart Goose to pick up the MCP server
`);
}

/**
 * Zed reads MCP servers from the `context_servers` key of settings.json —
 * `~/.config/zed/settings.json` on Linux and macOS, `%APPDATA%\Zed\settings.json`
 * on Windows (zed.dev/docs/ai/mcp). The `mcpServers` key is silently ignored
 * by Zed, so a Zed entry must never be written under that name. A project-level
 * `.zed/settings.json` exists too, but it is typically committed to git, so
 * the installer only ever writes the user-level file: an absolute local MCP
 * path must not leak into a shared repo.
 */
export function getZedSettingsPath(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homedir(), 'AppData', 'Roaming');
    return path.win32.join(appData, 'Zed', 'settings.json');
  }
  const configHome = env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
  return path.join(configHome, 'zed', 'settings.json');
}

/**
 * Owner-only dated backup of an existing settings file, taken before any
 * write. Same semantics as KimiHooksInstaller.backupOnce: one backup per day,
 * never overwritten, mode 0o600 because settings.json can hold provider keys.
 * settings.json is the user's whole editor config, not a claude-mem-owned
 * file, so install must never be the first thing to touch it without a copy.
 */
function backupSettingsOnce(configPath: string): void {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const backupPath = `${configPath}.bak-${stamp}`;
  if (existsSync(configPath) && !existsSync(backupPath)) {
    writeFileSync(backupPath, readFileSync(configPath, 'utf-8'), { mode: 0o600 });
  }
}

function backupZedSettingsOnce(configPath: string): void {
  backupSettingsOnce(configPath);
}

function corruptSettingsError(configPath: string, cause: unknown): Error {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new Error(`Corrupt JSON file, refusing to overwrite: ${configPath}: ${detail}`);
}

/**
 * Read a host's whole settings file. A file that parses as strict JSON takes
 * the exact current path. A file the host itself reads fine but strict
 * JSON.parse refuses — comments or trailing commas — is parsed as JSONC
 * instead, and `jsonc` tells the caller the file must be edited textually so
 * its comments survive. A file that parses as neither is corrupt and throws,
 * so install/uninstall never overwrite it.
 */
function readSettingsForEdit(configPath: string): { config: Record<string, any>; jsonc: boolean; raw: string } {
  const raw = readFileSync(configPath, 'utf-8');
  try {
    return { config: parseJsonWithBom<Record<string, any>>(raw), jsonc: false, raw };
  } catch (strictError) {
    try {
      return { config: parseJsonc<Record<string, any>>(raw), jsonc: true, raw };
    } catch {
      throw corruptSettingsError(configPath, strictError);
    }
  }
}

function readZedSettings(configPath: string): { config: Record<string, any>; jsonc: boolean; raw: string } {
  return readSettingsForEdit(configPath);
}

/** Index just past any whitespace and `//` / `/* *\/` comments from `i`. */
function skipJsoncTrivia(text: string, i: number, label: string = 'Zed settings'): number {
  for (;;) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const newline = text.indexOf('\n', i + 2);
      i = newline === -1 ? text.length : newline + 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw new Error(`Unterminated block comment in ${label}`);
      i = end + 2;
      continue;
    }
    return i;
  }
}

/** Index just past the JSON string starting at `i` (which must be `"`). */
function scanJsoncString(text: string, i: number, label: string = 'Zed settings'): number {
  i++;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === '"') return i + 1;
    if (text[i] === '\n') throw new Error(`Unterminated string in ${label}`);
    i++;
  }
  throw new Error(`Unterminated string in ${label}`);
}

/** Index just past the JSON value starting at `i` (after trivia). */
function scanJsoncValue(text: string, i: number, label: string = 'Zed settings'): number {
  i = skipJsoncTrivia(text, i, label);
  const ch = text[i];
  if (ch === '"') return scanJsoncString(text, i, label);
  if (ch === '{' || ch === '[') {
    const open = ch;
    const close = ch === '{' ? '}' : ']';
    let depth = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === '"') {
        i = scanJsoncString(text, i, label);
        continue;
      }
      if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
        i = skipJsoncTrivia(text, i, label);
        continue;
      }
      if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) return i + 1;
      }
      i++;
    }
    throw new Error(`Unterminated value in ${label}`);
  }
  // Literal or number: stop at whitespace, comment start, or structural punctuation
  // so inline comments containing `,`, `}`, or `]` are skipped as trivia rather than
  // swallowed into the value span.
  while (
    i < text.length &&
    !/\s/.test(text[i]) &&
    text[i] !== ',' &&
    text[i] !== '}' &&
    text[i] !== ']' &&
    !(text[i] === '/' && (text[i + 1] === '/' || text[i + 1] === '*'))
  ) {
    i++;
  }
  return i;
}

interface JsoncMemberSpan {
  key: string;
  keyStart: number;
  valueStart: number;
  valueEnd: number;
  commaAfter: number;
}

/** Every member of the object starting at `objStart` (`{`). */
function scanJsoncObjectMembers(text: string, objStart: number, objEnd: number, label: string = 'Zed settings'): JsoncMemberSpan[] {
  const members: JsoncMemberSpan[] = [];
  let i = skipJsoncTrivia(text, objStart + 1, label);
  while (i < objEnd) {
    if (text[i] === '}') return members;
    const keyStart = i;
    if (text[i] !== '"') throw new Error(`Expected a string key in ${label}`);
    const keyEnd = scanJsoncString(text, i, label);
    let key: unknown;
    try {
      key = JSON.parse(text.slice(keyStart, keyEnd));
    } catch {
      throw new Error(`Invalid object key in ${label}`);
    }
    if (typeof key !== 'string') throw new Error(`Expected a string key in ${label}`);
    i = skipJsoncTrivia(text, keyEnd, label);
    if (text[i] !== ':') throw new Error(`Expected ":" after an object key in ${label}`);
    i = skipJsoncTrivia(text, i + 1, label);
    const valueStart = i;
    const valueEnd = scanJsoncValue(text, i, label);
    i = skipJsoncTrivia(text, valueEnd, label);
    let commaAfter = -1;
    if (text[i] === ',') {
      commaAfter = i;
      i = skipJsoncTrivia(text, i + 1, label);
    } else if (text[i] !== '}') {
      throw new Error(`Expected "," or "}" in ${label}`);
    }
    members.push({ key, keyStart, valueStart, valueEnd, commaAfter });
  }
  return members;
}

/** The whitespace indent of the line containing `pos`. */
function jsoncLineIndent(text: string, pos: number): string {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  const match = /^[ \t]*/.exec(text.slice(lineStart, pos));
  return match ? match[0] : '';
}

/** Serialize `value` as 2-space JSON, continuation lines indented by `indent`. */
function formatJsoncValue(value: unknown, indent: string): string {
  const lines = JSON.stringify(value, null, 2).split('\n');
  return [lines[0], ...lines.slice(1).map((line) => indent + line)].join('\n');
}

/**
 * End of any inline comments that follow `start` on the same line (before `limit`).
 * Returns `start` when no comment appears before the line break or closing brace.
 */
function endOfSameLineComments(text: string, start: number, limit: number): number {
  let i = start;
  let end = start;
  while (i < limit) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i + 2);
      i = nl === -1 || nl > limit ? limit : nl;
      if (i > start && text[i - 1] === '\r') i--;
      return i;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close === -1 || close + 2 > limit) return end;
      i = close + 2;
      end = i;
      continue;
    }
    break;
  }
  return end;
}

/**
 * Insert a `"key": value` member (already formatted as `memberText`) into
 * the object spanning [objStart, objEnd), preserving every existing byte:
 * comments, trailing commas and other members are untouched.
 * `memberIndent` is the indent the new member's line gets.
 */
function insertJsoncMember(text: string, objStart: number, objEnd: number, memberText: string, memberIndent: string, label: string = 'Zed settings'): string {
  const members = scanJsoncObjectMembers(text, objStart, objEnd, label);
  if (members.length === 0) {
    const objIndent = jsoncLineIndent(text, objStart);
    const needsCloseNewline = text[objStart + 1] === '}';
    return (
      text.slice(0, objStart + 1) +
      '\n' +
      memberIndent +
      memberText +
      (needsCloseNewline ? '\n' + objIndent : '') +
      text.slice(objStart + 1)
    );
  }
  const last = members[members.length - 1];
  const closeBrace = objEnd - 1;
  if (last.commaAfter !== -1) {
    const insertAt = endOfSameLineComments(text, last.commaAfter + 1, closeBrace);
    return text.slice(0, insertAt) + '\n' + memberIndent + memberText + text.slice(insertAt);
  }
  const insertAt = endOfSameLineComments(text, last.valueEnd, closeBrace);
  return (
    text.slice(0, last.valueEnd) +
    ',' +
    text.slice(last.valueEnd, insertAt) +
    '\n' +
    memberIndent +
    memberText +
    text.slice(insertAt)
  );
}

/**
 * Remove one member from the object spanning [objStart, objEnd), keeping
 * the file valid: the member's own comma goes with it in every branch, so
 * the file is never left with `,,` or `{,}`. A comma separating it from
 * the previous member is kept, which restores a trailing comma the file
 * already had. Returns null when the key is absent.
 */
function removeJsoncMember(text: string, objStart: number, objEnd: number, key: string, label: string = 'Zed settings'): string | null {
  const members = scanJsoncObjectMembers(text, objStart, objEnd, label);
  const index = members.findIndex((m) => m.key === key);
  if (index === -1) return null;
  const member = members[index];
  if (index < members.length - 1) {
    // A comma follows this member: take the whole line with it.
    const lineStart = text.lastIndexOf('\n', member.keyStart - 1) + 1;
    const start = /^\s*$/.test(text.slice(lineStart, member.keyStart)) ? lineStart : member.keyStart;
    let end = member.commaAfter + 1;
    if (text[end] === '\r' && text[end + 1] === '\n') end += 2;
    else if (text[end] === '\n') end++;
    return text.slice(0, start) + text.slice(end);
  }
  if (index > 0) {
    // Last member: the comma before it separates it from the previous
    // one, and keeping it preserves a trailing comma the file already had.
    // The comma after this member is its own trailing comma: it must go
    // with the member, or the file is left with `,,` and no longer parses.
    const keepUntil = endOfSameLineComments(text, members[index - 1].commaAfter + 1, member.keyStart);
    const afterMember = member.commaAfter === -1 ? member.valueEnd : member.commaAfter + 1;
    // A `//` comment kept after the previous member runs to the end of its line,
    // so a comment that followed this member needs a line of its own.
    const kept = text.slice(members[index - 1].commaAfter + 1, keepUntil).replace(/\/\*[\s\S]*?\*\//g, '');
    const ownLine = kept.includes('//') && /^[ \t]*\//.test(text.slice(afterMember))
      ? (text[keepUntil] === '\r' ? '\r\n' : '\n') + jsoncLineIndent(text, member.keyStart)
      : '';
    return text.slice(0, keepUntil) + ownLine + text.slice(afterMember);
  }
  // Only member: take its line too, plus the newline after its value —
  // and the comma after it when there is one, or the file is left with
  // `{,}` and no longer parses.
  const lineStart = text.lastIndexOf('\n', member.keyStart - 1) + 1;
  const start = /^\s*$/.test(text.slice(lineStart, member.keyStart)) ? lineStart : member.keyStart;
  let end = member.commaAfter === -1 ? member.valueEnd : member.commaAfter + 1;
  const after = skipJsoncTrivia(text, end, label);
  const eol = /^[ \t]*\r?\n/.exec(text.slice(end, after));
  if (text[after] === '}' && eol) {
    end += eol[0].length;
  }
  return text.slice(0, start) + text.slice(end);
}

/**
 * Insert or replace the `claude-mem` entry inside the top-level mapping named
 * `serversKey`, editing only that member in the original text: comments,
 * trailing commas and every unrelated setting survive byte for byte. The
 * caller has already validated the file parses as JSONC.
 */
function upsertClaudeMemServer(raw: string, serversKey: string, entry: { command: string; args: string[] }, label: string = 'Zed settings'): string {
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = stripUtf8Bom(raw);
  const objStart = skipJsoncTrivia(text, 0, label);
  if (text[objStart] !== '{') throw new Error(`${label} must be a JSON object`);
  const objEnd = scanJsoncValue(text, objStart, label);
  const topMembers = scanJsoncObjectMembers(text, objStart, objEnd, label);
  const servers = topMembers.find((m) => m.key === serversKey);
  const topIndent = jsoncLineIndent(text, objStart) + '  ';
  if (!servers) {
    const memberText = `${JSON.stringify(serversKey)}: ${formatJsoncValue({ 'claude-mem': entry }, topIndent)}`;
    return bom + insertJsoncMember(text, objStart, objEnd, memberText, topIndent, label);
  }
  const serversObjStart = skipJsoncTrivia(text, servers.valueStart, label);
  if (text[serversObjStart] !== '{') throw new Error(`${label} ${serversKey} must be an object`);
  const serversObjEnd = scanJsoncValue(text, serversObjStart, label);
  const inner = scanJsoncObjectMembers(text, serversObjStart, serversObjEnd, label);
  const innerIndent = jsoncLineIndent(text, serversObjStart) + '  ';
  const existing = inner.find((m) => m.key === 'claude-mem');
  if (existing) {
    const formatted = formatJsoncValue(entry, jsoncLineIndent(text, existing.keyStart));
    return bom + text.slice(0, existing.valueStart) + formatted + text.slice(existing.valueEnd);
  }
  const memberText = `"claude-mem": ${formatJsoncValue(entry, innerIndent)}`;
  return bom + insertJsoncMember(text, serversObjStart, serversObjEnd, memberText, innerIndent, label);
}

/**
 * Remove the `claude-mem` entry from the top-level mapping named `serversKey`,
 * editing only that member in the original text. Returns null when there is no
 * such entry. The caller has already checked ownership from the parsed model.
 */
function removeClaudeMemServer(raw: string, serversKey: string, label: string = 'Zed settings'): string | null {
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = stripUtf8Bom(raw);
  const objStart = skipJsoncTrivia(text, 0, label);
  if (text[objStart] !== '{') throw new Error(`${label} must be a JSON object`);
  const objEnd = scanJsoncValue(text, objStart, label);
  const topMembers = scanJsoncObjectMembers(text, objStart, objEnd, label);
  const servers = topMembers.find((m) => m.key === serversKey);
  if (!servers) return null;
  const serversObjStart = skipJsoncTrivia(text, servers.valueStart, label);
  if (text[serversObjStart] !== '{') throw new Error(`${label} ${serversKey} must be an object`);
  const serversObjEnd = scanJsoncValue(text, serversObjStart, label);
  const next = removeJsoncMember(text, serversObjStart, serversObjEnd, 'claude-mem', label);
  return next === null ? null : bom + next;
}

/** Zed's `context_servers` entry. */
function upsertZedContextServer(raw: string, entry: { command: string; args: string[] }): string {
  return upsertClaudeMemServer(raw, 'context_servers', entry);
}

/** Zed's `context_servers` entry. */
function removeZedContextServer(raw: string): string | null {
  return removeClaudeMemServer(raw, 'context_servers');
}

/**
 * Write the claude-mem entry into a host's whole settings file. A file that
 * parses as strict JSON takes the existing whole-file path
 * (writeMcpJsonConfig). A JSONC file — comments or trailing commas — is
 * edited textually so its comments survive (see upsertClaudeMemServer).
 * A file that parses as neither is refused, never overwritten.
 */
function writeClaudeMemSettingsConfig(
  configPath: string,
  serversKey: string,
  mcpServerPath: string,
  label: string = 'Zed settings',
): void {
  const parentDirectory = path.dirname(configPath);
  mkdirSync(parentDirectory, { recursive: true });
  if (!existsSync(configPath)) {
    writeMcpJsonConfig(configPath, mcpServerPath, serversKey);
    return;
  }
  const { config, jsonc, raw } = readSettingsForEdit(configPath);
  const servers = (config as Record<string, any>)[serversKey];
  if (servers !== undefined && (typeof servers !== 'object' || servers === null || Array.isArray(servers))) {
    throw new Error(`${label} ${serversKey} must be an object, refusing to overwrite: ${configPath}`);
  }
  if (!jsonc) {
    writeMcpJsonConfig(configPath, mcpServerPath, serversKey);
    return;
  }
  writeTextFileAtomic(configPath, upsertClaudeMemServer(raw, serversKey, buildMcpServerEntry(mcpServerPath), label));
}

function writeZedMcpJsonConfig(configPath: string, mcpServerPath: string): void {
  writeClaudeMemSettingsConfig(configPath, 'context_servers', mcpServerPath);
}

export async function installZedMcpIntegration(): Promise<number> {
  console.log('\nInstalling Claude-Mem MCP integration for Zed...\n');

  const mcpServerPath = getMcpServerAbsolutePath();
  if (!mcpServerPath) {
    console.error('Could not find MCP server script');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs');
    return 1;
  }

  const configPath = getZedSettingsPath();

  try {
    backupZedSettingsOnce(configPath);
    // writeZedMcpJsonConfig parses BOM-tolerantly and refuses (throws) on
    // a file that parses as neither JSON nor JSONC instead of replacing it
    // with an empty object, so a corrupt settings.json is left exactly as
    // it was; the backup above is the extra safety net for the user's
    // whole editor config. A JSONC file (comments/trailing commas) is
    // edited textually so its comments survive the merge.
    writeZedMcpJsonConfig(configPath, mcpServerPath);
    console.log(`  MCP config written to: ${configPath}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    return 1;
  }

  console.log(`
Installation complete!

MCP config:  ${configPath}

Note: This is an MCP-only integration providing search tools and context.
Transcript capture is not available for Zed: Zed exposes no agent hooks or
transcript access, so native Zed Agent sessions are not recorded. Use the
MCP tools to search memory and save explicit notes.

Next steps:
  1. Start claude-mem worker: npx claude-mem start
  2. Restart Zed to pick up the MCP server, then check Settings -> AI -> MCP Servers
     for a green "Server is active" dot next to claude-mem
`);
  return 0;
}

/**
 * Remove claude-mem from Zed's context_servers, but only the entry this
 * installer wrote (its args end with mcp-server.cjs): the name is generic
 * enough that a user could have their own `claude-mem` server, and uninstall
 * must never remove that. Returns 0 when an entry was removed. A settings
 * file that does not parse is left alone (readZedSettings throws instead of
 * returning an empty object for it to overwrite). A JSONC file is edited
 * textually so its comments survive the removal.
 */
export function uninstallZedMcpIntegration(configPath: string = getZedSettingsPath()): number {
  if (!existsSync(configPath)) return 1;
  const { config, jsonc, raw } = readZedSettings(configPath);
  const entry = config.context_servers?.['claude-mem'] as { args?: unknown } | undefined;
  if (!entry) return 1;
  const args = entry.args;
  const isOurs = Array.isArray(args) && args.some((arg) => typeof arg === 'string' && arg.endsWith('mcp-server.cjs'));
  if (!isOurs) return 1;
  if (!jsonc) {
    delete config.context_servers['claude-mem'];
    writeJsonFileAtomic(configPath, config);
  } else {
    const next = removeZedContextServer(raw);
    if (next === null) return 1;
    // The textual edit must still parse as JSONC before it is written:
    // uninstall writes straight to the user's whole editor config, so a
    // broken edit must fail loudly here instead of corrupting settings.json.
    parseJsonc(next);
    writeTextFileAtomic(configPath, next);
  }
  console.log(`  Removed claude-mem from the Zed context servers in: ${configPath}`);
  return 0;
}

/**
 * Amp reads user settings from `~/.config/amp/settings.json` or
 * `~/.config/amp/settings.jsonc` on macOS and Linux, and
 * `%USERPROFILE%\.config\amp\settings.json` (or `.jsonc`) on Windows
 * (ampcode.com/docs/cli/settings). Its local MCP servers live under the
 * dotted top-level key `amp.mcpServers`, not `mcpServers`. A workspace
 * `.amp/settings.json` exists too, but it is typically committed to git, so
 * the installer only writes the user-level file: an absolute local MCP path
 * must not leak into a shared repo.
 */
export const AMP_MCP_SERVERS_KEY = 'amp.mcpServers';

export function getAmpSettingsPath(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  // On macOS and Linux, homedir() already returns $HOME; calling it (as
  // getZedSettingsPath does) keeps a scoped homedir() in tests authoritative.
  const home = platform === 'win32'
    ? (env.USERPROFILE || homedir())
    : homedir();
  const joinPath = platform === 'win32' ? path.win32.join : path.join;
  // Amp resolves settings under XDG_CONFIG_HOME when it is set, else
  // ~/.config; on Windows the documented default is %USERPROFILE%\.config.
  const configHome = env.XDG_CONFIG_HOME || joinPath(home, '.config');
  const configDirectory = joinPath(configHome, 'amp');
  const jsonPath = joinPath(configDirectory, 'settings.json');
  const jsoncPath = joinPath(configDirectory, 'settings.jsonc');
  // Amp accepts either file; edit the one the user already has. When both
  // exist, settings.json wins, the order Amp's own documentation lists them.
  if (existsSync(jsonPath)) return jsonPath;
  if (existsSync(jsoncPath)) return jsoncPath;
  return jsonPath;
}

export async function installAmpMcpIntegration(): Promise<number> {
  console.log('\nInstalling Claude-Mem MCP integration for Amp...\n');

  const mcpServerPath = getMcpServerAbsolutePath();
  if (!mcpServerPath) {
    console.error('Could not find MCP server script');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs');
    return 1;
  }

  const configPath = getAmpSettingsPath();

  try {
    backupSettingsOnce(configPath);
    writeClaudeMemSettingsConfig(configPath, AMP_MCP_SERVERS_KEY, mcpServerPath, 'Amp settings');
    console.log(`  MCP config written to: ${configPath}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    return 1;
  }

  console.log(`
Installation complete!

MCP config:  ${configPath}

Note: This is an MCP-only integration providing search tools and explicit save.
Amp sessions are not captured automatically: this integration adds no hook or
transcript adapter. Use the MCP tools to search memory and save notes on purpose.

Next steps:
  1. Start claude-mem worker: npx claude-mem start
  2. Restart Amp, then run: amp mcp doctor
     and amp tools show to confirm the claude-mem tools are available
`);
  return 0;
}

/**
 * Remove claude-mem from Amp's amp.mcpServers, but only the entry this
 * installer wrote (its args end with mcp-server.cjs): the name is generic
 * enough that a user could have their own `claude-mem` server, and uninstall
 * must never remove that. Returns 0 when an entry was removed. A settings
 * file that does not parse is left alone (readSettingsForEdit throws instead
 * of returning an empty object for it to overwrite). A JSONC file is edited
 * textually so its comments survive the removal.
 */
export function uninstallAmpMcpIntegration(configPath: string = getAmpSettingsPath()): number {
  if (!existsSync(configPath)) return 1;
  const { config, jsonc, raw } = readSettingsForEdit(configPath);
  const servers = config[AMP_MCP_SERVERS_KEY] as Record<string, any> | undefined;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return 1;
  const entry = servers['claude-mem'] as { args?: unknown } | undefined;
  if (!entry) return 1;
  const args = entry.args;
  const isOurs = Array.isArray(args) && args.some((arg) => typeof arg === 'string' && arg.endsWith('mcp-server.cjs'));
  if (!isOurs) return 1;
  if (!jsonc) {
    delete servers['claude-mem'];
    writeJsonFileAtomic(configPath, config);
  } else {
    const next = removeClaudeMemServer(raw, AMP_MCP_SERVERS_KEY, 'Amp settings');
    if (next === null) return 1;
    // The textual edit must still parse as JSONC before it is written:
    // uninstall writes straight to the user's whole editor config, so a
    // broken edit must fail loudly here instead of corrupting settings.
    parseJsonc(next);
    writeTextFileAtomic(configPath, next);
  }
  console.log(`  Removed claude-mem from the Amp MCP servers in: ${configPath}`);
  return 0;
}

// NOTE: 'antigravity' is intentionally absent here. It graduated from an
// MCP-only integration to a full hooks+MCP installer — see
// AntigravityCliHooksInstaller.ts, which owns Antigravity's install/uninstall
// end-to-end (reusing writeMcpJsonConfig/buildMcpServerEntry from this file
// for its MCP half). Leaving an entry here too would create two competing
// install paths for the same IDE.
export const MCP_IDE_INSTALLERS: Record<string, () => Promise<number>> = {
  'amp': installAmpMcpIntegration,
  'copilot-cli': installMcpIntegration(COPILOT_CLI_CONFIG),
  // VS Code's Copilot reads the same file; a separate id keeps the setup name and messages accurate.
  'copilot-vscode': installMcpIntegration({ ...COPILOT_CLI_CONFIG, ideId: 'copilot-vscode', ideLabel: 'Copilot in VS Code', contextPath: undefined }),
  'goose': installGooseMcpIntegration,
  'jetbrains-air': installMcpIntegration(AIR_CONFIG),
  'junie': installMcpIntegration(JUNIE_CONFIG),
  'roo-code': installMcpIntegration(ROO_CODE_CONFIG),
  'warp': installMcpIntegration(WARP_CONFIG),
  'zed': installZedMcpIntegration,
};
