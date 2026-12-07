
import path from 'path';
import { homedir } from 'os';
import { existsSync, readFileSync, mkdirSync } from 'fs';
import { execFileSync } from 'child_process';
import { logger } from '../../utils/logger.js';
import {
  getWorkerServiceAbsolutePath as findWorkerServicePath,
  getBunAbsolutePath as findBunPath,
  getMcpServerAbsolutePath,
} from './install-paths.js';
import { writeMcpJsonConfig, PLACEHOLDER_CONTEXT } from './McpIntegrations.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { findContextBlockRange, injectContextIntoMarkdownFile } from '../../utils/context-injection.js';
import { ANTIGRAVITY_HOOK_TIMEOUT_MS } from '../../shared/host-hook-limits.js';
import { parseJsonWithBom, writeJsonFileAtomic, writeTextFileAtomic } from '../../shared/atomic-json.js';

// agy hook schema (builtin `agy-customizations/docs/hooks.md`): each top-level
// key of hooks.json is a hook NAME, mapping to an object of event keys. Only
// PreToolUse/PostToolUse use the grouped { matcher, hooks } shape; the remaining
// events are flat arrays of handlers. Handlers carry type/command/timeout only
// (no per-handler `name`; `timeout` is seconds).
interface AntigravityHookHandler {
  type?: 'command';
  command: string;
  timeout?: number;
}

interface AntigravityHookGroup {
  matcher: string;
  hooks: AntigravityHookHandler[];
}

interface AntigravityNamedHook {
  enabled?: boolean;
  SessionStart?: AntigravityHookHandler[];
  PreToolUse?: AntigravityHookGroup[];
  PostToolUse?: AntigravityHookGroup[];
  PreInvocation?: AntigravityHookHandler[];
  PostInvocation?: AntigravityHookHandler[];
  Stop?: AntigravityHookHandler[];
}

interface AntigravityHooksConfig {
  [hookName: string]: AntigravityNamedHook;
}

// Legacy shape written by pre-#4196 installers: top-level keys are EVENT names,
// every event is wrapped in a {matcher, hooks} group, and the hook is identified
// by a handler-level `name`. Retained only so merge/uninstall can migrate it.
interface LegacyAntigravityHookEntry {
  name?: string;
  type?: string;
  command: string;
  timeout?: number;
}

interface LegacyAntigravityHookGroup {
  matcher?: string;
  hooks: LegacyAntigravityHookEntry[];
}

interface AntigravitySettingsJson {
  hooks?: Record<string, LegacyAntigravityHookGroup[]>;
  [key: string]: unknown;
}

// Antigravity CLI (`agy`) shares Gemini CLI's `~/.gemini/` config tree for
// context (GEMINI.md) and MCP, but — contrary to an earlier assumption — it
// does NOT read lifecycle hooks from `settings.json`. Confirmed against
// `agy` 1.2.1 (issue #4057, #4911): the CLI loads hook definitions from a dedicated
// `hooks.json` and fires lifecycle events including `SessionStart`, `PreToolUse`,
// `PostToolUse`, `PreInvocation`, `PostInvocation`, and `Stop` (the Gemini-CLI
// `BeforeTool` / `AfterTool` / `BeforeAgent` settings.json names do not exist
// in the binary, so hooks written under those keys in settings.json never execute).
const GEMINI_CONFIG_DIR = path.join(homedir(), '.gemini');
// Legacy path — retained ONLY so uninstall can strip hooks written by prior
// (pre-#4057) versions that mistakenly registered them here. New installs
// never write hooks to settings.json.
const GEMINI_SETTINGS_PATH = path.join(GEMINI_CONFIG_DIR, 'settings.json');
// The hooks file `agy` actually loads (issue #4057). Lives alongside the
// already-used `~/.gemini/config/mcp_config.json`.
const GEMINI_HOOKS_CONFIG_PATH = path.join(GEMINI_CONFIG_DIR, 'config', 'hooks.json');
const GEMINI_MD_PATH = path.join(GEMINI_CONFIG_DIR, 'GEMINI.md');

// B0 found two real, genuinely ambiguous MCP config paths on a live machine —
// one already populated (old path), one present but empty (newer path per
// third-party docs). Dual-write to both until Phase C's hands-on gate
// resolves which one `agy` actually reads.
const ANTIGRAVITY_MCP_CONFIG_PATHS = [
  path.join(GEMINI_CONFIG_DIR, 'antigravity', 'mcp_config.json'),
  path.join(GEMINI_CONFIG_DIR, 'config', 'mcp_config.json'),
];

// Plural "agents", home-relative — confirmed real and populated in B0 at
// ~/.agents/rules/. The prior MCP-only ANTIGRAVITY_CONFIG used process.cwd()
// instead, which a live install test (Phase C) proved wrong: it writes into
// whatever directory the installer happens to run from rather than the
// user's actual global rules directory.
const RULES_CONTEXT_PATH = path.join(homedir(), '.agents', 'rules', 'claude-mem-context.md');

const HOOK_NAME = 'claude-mem';
// agy hook timeouts are in SECONDS ("Execution timeout in seconds. Defaults to
// 30"). The pre-#4196 installer wrote 10000 here as if it were milliseconds,
// which agy read as ~2.7 hours instead of 10 seconds. The limit itself lives in
// host-hook-limits.ts, where the server-runtime SessionStart budget reads it.
const HOOK_TIMEOUT_SECONDS = ANTIGRAVITY_HOOK_TIMEOUT_MS / 1000;
// PreToolUse/PostToolUse are the only events that use the grouped
// { matcher, hooks } shape; the rest are flat handler arrays (agy 1.2.13
// builtin docs/hooks.md, "Supported Event Types").
const ANTIGRAVITY_GROUPED_EVENTS = new Set<string>(['PreToolUse', 'PostToolUse']);

// The 5 hook events claude-mem registers in `agy`, mapped to its internal handlers:
//   - SessionStart   → context     (inject startup memory once when a session starts;
//                                    prevents invalidating LLM prefix cache on every
//                                    turn/invocation, issue #4911)
//   - PreInvocation  → session-init (agy has no prompt-submit hook. Records the
//                                    prompt on the first model call of a user turn
//                                    only; a follow-up call after a tool step gets
//                                    file-context for the files that step read.
//                                    See runAntigravityPreInvocation, #5078)
//   - PostToolUse    → observation (records the tool result)
//   - PostInvocation → observation (records the assistant response, pulled from
//                                    the transcript's PLANNER_RESPONSE node)
//   - Stop           → summarize   (session/turn end → summary)
// PreToolUse is not registered. A PreToolUse hook must answer with a decision,
// and agy treats "allow" as auto-approval, so a `*`-matched observation hook
// there skipped agy's own permission prompt for every tool and recorded each
// call twice (#5078). Observations come from PostToolUse, as on Claude Code.
// Note: SessionStart is the official agy lifecycle event for startup context injection
// (builtin `agy-customizations/docs/hooks.md`). Mapping PreInvocation to context
// injected the memory timeline into every model call, destroying prefix cache hit
// rates (#4911). PreInvocation → session-init doesn't bring that back: it injects
// nothing on most calls. It injects only (a) file-context after a tool step read a
// file with history, deduped per session and file, so a file's timeline is injected
// once until a newer observation lands, and (b) semantic context on a new user turn
// when CLAUDE_MEM_SEMANTIC_INJECT is on (default off).
// Legacy Gemini-CLI names (BeforeAgent/AfterAgent/BeforeTool/AfterTool/Notification/
// PreCompress) are not present in agy.
const ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT: Record<string, string> = {
  'SessionStart': 'context',
  'PreInvocation': 'session-init',
  'PostToolUse': 'observation',
  'PostInvocation': 'observation',
  'Stop': 'summarize',
};

/**
 * `powershell.exe` by absolute path first: a project directory on PATH could
 * otherwise shadow it (same reasoning as the launcher's own resolver).
 */
function windowsPowerShellPath(): string {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? process.env.windir;
  return systemRoot
    ? `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
    : 'powershell.exe';
}

/**
 * The 8.3 short form of a Windows path, or null when Windows has none (8.3
 * generation disabled) or PowerShell cannot be run. The path travels in the
 * environment, so nothing in it is re-read as command syntax.
 */
function windowsShortPath(filePath: string): string | null {
  try {
    const shortPath = execFileSync(
      windowsPowerShellPath(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        '(New-Object -ComObject Scripting.FileSystemObject).GetFile($env:CLAUDE_MEM_ANTIGRAVITY_PATH).ShortPath'],
      {
        encoding: 'utf-8',
        env: { ...process.env, CLAUDE_MEM_ANTIGRAVITY_PATH: filePath },
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      },
    ).trim();
    return shortPath || null;
  } catch (error) {
    if (error instanceof Error) {
      logger.error('WORKER', 'Failed to resolve Windows 8.3 short path', { path: filePath }, error);
    }
    return null;
  }
}

// `agy` splits a hook command string on spaces and does NOT strip quotes, so a
// quoted path makes bun receive a literal `"C:/path/bun"` argument and fail
// with "File not found" (verified on a live install — quoted paths broke every
// hook with exit status 1). On Windows, a space inside the path can't be
// quoted away either, so resolve the 8.3 short path to remove the space; if 8.3
// generation is disabled we fall back to the raw path with a warning rather
// than blocking the install.
//
// The lookup passes the path through the environment, never into a command
// string. `cmd.exe`'s `for %I in ("<path>")` re-read the path as a command and
// expanded a `%VAR%` inside it, so a folder named `with space %CD%` resolved to
// a different path. The launcher's own 8.3 lookup
// (src/launcher/install-launcher.ts) already does it this way.
// Exported for tests.
export function toSpaceFreePath(filePath: string): string {
  if (!filePath.includes(' ')) return filePath;
  if (process.platform !== 'win32') {
    console.warn(
      `  WARNING: Antigravity CLI hook path contains spaces: ${filePath}\n` +
      `  agy splits commands on spaces, so hooks may fail to launch.\n` +
      `  Move bun or the plugin to a path without spaces.`,
    );
    return filePath;
  }
  const shortPath = windowsShortPath(filePath);
  if (shortPath && !shortPath.includes(' ')) return shortPath;
  console.warn(
    `  WARNING: Antigravity CLI hook path contains spaces and 8.3 short-path\n` +
    `  resolution failed: ${filePath}\n` +
    `  agy splits commands on spaces, so hooks may fail to launch.`,
  );
  return filePath;
}

function buildHookCommand(
  bunPath: string,
  workerServicePath: string,
  antigravityEventName: string,
): string {
  const internalEvent = ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT[antigravityEventName];
  if (!internalEvent) {
    throw new Error(`Unknown Antigravity CLI event: ${antigravityEventName}`);
  }

  // Emit bare, forward-slashed paths (see toSpaceFreePath): agy does not run the
  // command through a shell, so quotes are taken literally and backslashes are
  // fragile.
  const formattedBunPath = toSpaceFreePath(bunPath).replace(/\\/g, '/');
  const formattedWorkerPath = toSpaceFreePath(workerServicePath).replace(/\\/g, '/');

  return `${formattedBunPath} ${formattedWorkerPath} hook antigravity-cli ${internalEvent}`;
}

function createHookHandler(
  bunPath: string,
  workerServicePath: string,
  antigravityEventName: string,
): AntigravityHookHandler {
  return {
    type: 'command',
    command: buildHookCommand(bunPath, workerServicePath, antigravityEventName),
    timeout: HOOK_TIMEOUT_SECONDS,
  };
}

// Build the canonical agy hooks.json fragment for claude-mem. Top-level key is
// the hook NAME (`claude-mem`); each event uses the shape agy expects — grouped
// (matcher + hooks) for PreToolUse/PostToolUse, flat handler arrays for
// SessionStart/PostInvocation/Stop. Exported for the schema contract tests
// (issue #4196, #4911).
export function buildAntigravityHooksConfig(
  bunPath: string,
  workerServicePath: string,
): AntigravityHooksConfig {
  const namedHook: Record<string, unknown> = {};

  for (const event of Object.keys(ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT)) {
    const handler = createHookHandler(bunPath, workerServicePath, event);
    namedHook[event] = ANTIGRAVITY_GROUPED_EVENTS.has(event)
      ? [{ matcher: '*', hooks: [handler] }]
      : [handler];
  }

  return { [HOOK_NAME]: namedHook as AntigravityNamedHook };
}

function readAntigravitySettings(): AntigravitySettingsJson {
  if (!existsSync(GEMINI_SETTINGS_PATH)) {
    return {};
  }

  const content = readFileSync(GEMINI_SETTINGS_PATH, 'utf-8');
  try {
    return parseJsonWithBom<AntigravitySettingsJson>(content);
  } catch (error) {
    if (error instanceof Error) {
      logger.error('WORKER', 'Corrupt JSON in Antigravity CLI (shared Gemini) settings', { path: GEMINI_SETTINGS_PATH }, error);
    } else {
      logger.error('WORKER', 'Corrupt JSON in Antigravity CLI (shared Gemini) settings', { path: GEMINI_SETTINGS_PATH }, new Error(String(error)));
    }
    throw new Error(`Corrupt JSON in ${GEMINI_SETTINGS_PATH}, refusing to overwrite user settings`);
  }
}

function writeAntigravitySettings(settings: AntigravitySettingsJson): void {
  mkdirSync(GEMINI_CONFIG_DIR, { recursive: true });
  writeJsonFileAtomic(GEMINI_SETTINGS_PATH, settings);
}

// Read the standalone `hooks.json` agy loads. Returns the whole file (named
// hooks → event config). Empty/missing file → {}. Genuinely corrupt (non-empty,
// unparseable) content throws so we never clobber a user's hand-edited hooks.
// The on-disk value may still be the legacy event-keyed shape; callers migrate
// or strip that via stripLegacyEventHooks().
function readAntigravityHooksConfig(
  hooksConfigPath: string = GEMINI_HOOKS_CONFIG_PATH,
): AntigravityHooksConfig {
  if (!existsSync(hooksConfigPath)) {
    return {};
  }
  const content = readFileSync(hooksConfigPath, 'utf-8');
  if (!content.trim()) {
    return {};
  }
  try {
    return parseJsonWithBom<AntigravityHooksConfig>(content);
  } catch (error) {
    logger.error(
      'WORKER',
      'Corrupt JSON in Antigravity CLI hooks config',
      { path: hooksConfigPath },
      error instanceof Error ? error : new Error(String(error)),
    );
    throw new Error(`Corrupt JSON in ${hooksConfigPath}, refusing to overwrite user hooks`);
  }
}

function writeAntigravityHooksConfig(
  hooksConfig: AntigravityHooksConfig,
  hooksConfigPath: string = GEMINI_HOOKS_CONFIG_PATH,
): void {
  mkdirSync(path.dirname(hooksConfigPath), { recursive: true });
  writeJsonFileAtomic(hooksConfigPath, hooksConfig);
}

// Merge claude-mem's named hook into an existing hooks.json, preserving other
// named hooks the user or other tools registered. For the `claude-mem` hook the
// event dimensions we own are replaced (idempotent re-installs), while any
// other event keys on that named hook are left intact.
function mergeNamedHook(
  existing: AntigravityNamedHook | undefined,
  incoming: AntigravityNamedHook,
): AntigravityNamedHook {
  const merged: Record<string, unknown> = { ...(existing ?? {}) };

  // Prior versions of claude-mem (#4057) mapped context to PreInvocation,
  // which injected context on every turn and invalidated prefix caching (#4911).
  // Drop whatever PreInvocation entry the hook has; the loop below re-adds the
  // current session-init mapping, so a stale `context` handler never survives.
  delete merged.PreInvocation;
  // Prior versions also registered PreToolUse, which auto-approved every tool
  // call (#5078).
  delete merged.PreToolUse;

  for (const event of Object.keys(ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT)) {
    const value = (incoming as Record<string, unknown>)[event];
    if (value !== undefined) {
      merged[event] = value;
    }
  }

  return merged as AntigravityNamedHook;
}

// Remove entries written by the pre-#4196 event-keyed layout (top-level keys are
// event names, handlers carry `name: 'claude-mem'`). Returns the number of
// handlers removed. The new layout never has arrays at the top level, so an
// Array value is unambiguously legacy.
export function stripLegacyEventHooks(config: AntigravityHooksConfig): number {
  const loose = config as unknown as Record<string, unknown>;
  let removed = 0;

  for (const [eventName, value] of Object.entries(loose)) {
    if (!Array.isArray(value)) continue;

    const filteredGroups = (value as LegacyAntigravityHookGroup[])
      .map(group => {
        if (!group || !Array.isArray(group.hooks)) return group;
        const remainingHooks = group.hooks.filter(hook => hook?.name !== HOOK_NAME);
        removed += group.hooks.length - remainingHooks.length;
        return { ...group, hooks: remainingHooks };
      })
      .filter(group => !group || !Array.isArray(group.hooks) || group.hooks.length > 0);

    if (filteredGroups.length > 0) {
      loose[eventName] = filteredGroups;
    } else {
      delete loose[eventName];
    }
  }

  return removed;
}

export function mergeHooksIntoConfig(
  existingConfig: AntigravityHooksConfig,
  newHooks: AntigravityHooksConfig,
): AntigravityHooksConfig {
  const config: AntigravityHooksConfig = { ...existingConfig };

  // Migrate any legacy event-keyed claude-mem entries first so the old and new
  // layouts never coexist after an upgrade. stripLegacyEventHooks replaces the
  // affected top-level keys, so the caller's object is left untouched.
  stripLegacyEventHooks(config);

  for (const [hookName, incoming] of Object.entries(newHooks)) {
    config[hookName] = mergeNamedHook(config[hookName], incoming);
  }

  return config;
}

// A PreInvocation handler is stale when it still routes to `context` — the
// pre-#4911 mapping that injected the memory timeline on every model call.
// The current mapping routes PreInvocation to session-init.
function hasStalePreInvocationHandlers(handlers: unknown): boolean {
  return Array.isArray(handlers) &&
    handlers.some((h: any) => typeof h?.command === 'string' && /\bcontext\s*$/.test(h.command));
}

// Stale entries an in-place plugin upgrade can leave on the named `claude-mem`
// hook when install is not re-run: a PreToolUse entry (registered until
// #5085) and a PreInvocation entry routing to `context` (until #4911).
// Exported for tests (#5665).
export function findStaleAntigravityHooks(
  config: AntigravityHooksConfig,
): { hasStalePreToolUse: boolean; hasStalePreInvocation: boolean } {
  const namedHook = config[HOOK_NAME];
  if (!namedHook || typeof namedHook !== 'object' || Array.isArray(namedHook)) {
    return { hasStalePreToolUse: false, hasStalePreInvocation: false };
  }
  const loose = namedHook as Record<string, unknown>;
  const preToolUse = loose['PreToolUse'];
  return {
    hasStalePreToolUse: Array.isArray(preToolUse) && preToolUse.length > 0,
    hasStalePreInvocation: hasStalePreInvocationHandlers(loose['PreInvocation']),
  };
}

// Migrate stale hooks.json entries in place when a hook or worker run finds
// them (#5665). A leftover PreToolUse entry is fatal to the user's session:
// agy fires it before every tool call, the current adapter answers `{}` (no
// `decision` field, removed in #5085), and agy denies the call — 100% of tool
// calls fail until the file is migrated, which previously only happened when
// the user thought to re-run `install --ide antigravity`. The stale entries
// point at this binary, so any of its hook invocations can heal the file on
// the way in. Best-effort by contract: never throws, writes only when a stale
// entry is actually present, and leaves a corrupt file exactly as found
// (install refuses to overwrite those too). Returns true when it rewrote the
// file.
export function healStaleAntigravityHooksConfig(
  hooksConfigPath: string = GEMINI_HOOKS_CONFIG_PATH,
): boolean {
  try {
    if (!existsSync(hooksConfigPath)) return false;

    let config: AntigravityHooksConfig;
    try {
      config = readAntigravityHooksConfig(hooksConfigPath);
    } catch {
      return false;
    }

    const stale = findStaleAntigravityHooks(config);
    if (!stale.hasStalePreToolUse && !stale.hasStalePreInvocation) return false;

    const workerServicePath = findWorkerServicePath();
    let healed: AntigravityHooksConfig;
    if (workerServicePath) {
      healed = mergeHooksIntoConfig(
        config,
        buildAntigravityHooksConfig(findBunPath(), workerServicePath),
      );
    } else {
      // The canonical commands can't be rebuilt without the worker path;
      // still remove the entries that break tool calls and leave the rest of
      // the named hook (and every other hook) exactly as found.
      const namedHook: Record<string, unknown> = {
        ...(config[HOOK_NAME] as Record<string, unknown>),
      };
      delete namedHook.PreToolUse;
      if (stale.hasStalePreInvocation) delete namedHook.PreInvocation;
      healed = { ...config, [HOOK_NAME]: namedHook as AntigravityNamedHook };
    }

    writeAntigravityHooksConfig(healed, hooksConfigPath);
    logger.info('WORKER', 'Migrated stale Antigravity CLI hooks in hooks.json (stale PreToolUse / PreInvocation entries from an older install)', {
      path: hooksConfigPath,
      hasStalePreToolUse: stale.hasStalePreToolUse,
      hasStalePreInvocation: stale.hasStalePreInvocation,
    });
    return true;
  } catch (error) {
    logger.warn('WORKER', 'Failed to migrate stale Antigravity CLI hooks', {
      path: hooksConfigPath,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

function setupGeminiMdContextSection(): void {
  const contextTag = '<claude-mem-context>';
  const contextEndTag = '</claude-mem-context>';
  const placeholder = `${contextTag}
# Memory Context from Past Sessions

*No context yet. Complete your first session and context will appear here.*
${contextEndTag}`;

  let content = '';
  if (existsSync(GEMINI_MD_PATH)) {
    content = readFileSync(GEMINI_MD_PATH, 'utf-8');
  }

  if (content.includes(contextTag)) {
    return;
  }

  const separator = content.length > 0 && !content.endsWith('\n') ? '\n\n' : content.length > 0 ? '\n' : '';
  const newContent = content + separator + placeholder + '\n';

  mkdirSync(GEMINI_CONFIG_DIR, { recursive: true });
  writeTextFileAtomic(GEMINI_MD_PATH, newContent);
}

// B0 found `~/.gemini/config/mcp_config.json` existing but genuinely empty (0
// bytes) on a live machine — a fresh placeholder created alongside the CLI's
// app-data dir, not corrupt data. readJsonSafe (reused by writeMcpJsonConfig)
// intentionally throws on empty files to prevent data loss on real corruption
// elsewhere — that contract must stay intact for every other caller. Here we
// only pre-seed a *zero-byte* file with `{}` immediately before delegating to
// the shared writer, so an empty placeholder doesn't get misread as corrupt.
function seedEmptyMcpConfigFile(mcpConfigPath: string): void {
  if (existsSync(mcpConfigPath) && readFileSync(mcpConfigPath, 'utf-8').trim() === '') {
    writeTextFileAtomic(mcpConfigPath, '{}\n');
  }
}

function registerAntigravityMcp(): void {
  const mcpServerPath = getMcpServerAbsolutePath();
  if (!mcpServerPath) {
    console.error('Could not find MCP server script');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs');
    throw new Error('MCP server script not found');
  }

  for (const mcpConfigPath of ANTIGRAVITY_MCP_CONFIG_PATHS) {
    seedEmptyMcpConfigFile(mcpConfigPath);
    writeMcpJsonConfig(mcpConfigPath, mcpServerPath);
    console.log(`  MCP config written to: ${mcpConfigPath}`);
  }
}

function setupRulesContextFile(): void {
  injectContextIntoMarkdownFile(RULES_CONTEXT_PATH, PLACEHOLDER_CONTEXT);
  console.log(`  Context placeholder written to: ${RULES_CONTEXT_PATH}`);
}

export async function installAntigravityCliHooks(): Promise<number> {
  console.log('\nInstalling Claude-Mem Antigravity CLI hooks + MCP...\n');

  const workerServicePath = findWorkerServicePath();
  if (!workerServicePath) {
    console.error('Could not find worker-service.cjs');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/worker-service.cjs');
    return 1;
  }

  const bunPath = findBunPath();
  console.log(`  Using Bun runtime: ${bunPath}`);
  console.log(`  Worker service: ${workerServicePath}`);

  try {
    const hooksConfig = buildAntigravityHooksConfig(bunPath, workerServicePath);

    const existingHooks = readAntigravityHooksConfig();
    const mergedHooks = mergeHooksIntoConfig(existingHooks, hooksConfig);

    writeAntigravityHooksAndSetupContext(mergedHooks);
    registerAntigravityMcp();
    setupRulesContextFile();

    console.log(`
Installation complete!

Hooks installed to:    ${GEMINI_HOOKS_CONFIG_PATH}
MCP config installed to:
  ${ANTIGRAVITY_MCP_CONFIG_PATHS.join('\n  ')}
Using unified CLI: bun worker-service.cjs hook antigravity-cli <event>

Next steps:
  1. Start claude-mem worker: claude-mem start
  2. Restart Antigravity CLI (agy) to load the hooks
  3. Memory will be captured automatically during sessions

Context Injection:
  Context from past sessions is injected via ${GEMINI_MD_PATH}
  and ${RULES_CONTEXT_PATH}, and automatically included in Antigravity CLI conversations.
`);

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    return 1;
  }
}

function writeAntigravityHooksAndSetupContext(mergedHooks: AntigravityHooksConfig): void {
  writeAntigravityHooksConfig(mergedHooks);
  console.log(`  Merged hooks into ${GEMINI_HOOKS_CONFIG_PATH}`);

  setupGeminiMdContextSection();
  console.log(`  Setup context injection in ${GEMINI_MD_PATH}`);

  const eventNames = Object.keys(ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT);
  console.log(`  Registered ${eventNames.length} hook events:`);
  for (const event of eventNames) {
    const internalEvent = ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT[event];
    console.log(`    ${event} → ${internalEvent}`);
  }
}

// Same empty-file tolerance as seedEmptyMcpConfigFile above, for read paths
// (status check + uninstall) that don't go through writeMcpJsonConfig. A
// genuinely empty file has nothing to lose; readJsonSafe's "corrupt" guard
// stays fully intact for real (non-empty) malformed content.
function readMcpConfigTolerantly(mcpConfigPath: string): Record<string, any> {
  if (!existsSync(mcpConfigPath)) return {};
  if (readFileSync(mcpConfigPath, 'utf-8').trim() === '') return {};
  return readJsonSafe<Record<string, any>>(mcpConfigPath, {});
}

function removeClaudeMemFromMcpConfig(mcpConfigPath: string): boolean {
  if (!existsSync(mcpConfigPath)) return false;

  const config = readMcpConfigTolerantly(mcpConfigPath);
  if (!config.mcpServers || !('claude-mem' in config.mcpServers)) {
    return false;
  }

  delete config.mcpServers['claude-mem'];
  writeJsonFileAtomic(mcpConfigPath, config);
  return true;
}

export function removeContextTagBlock(filePath: string): boolean {
  if (!existsSync(filePath)) return false;

  const content = readFileSync(filePath, 'utf-8');
  const block = findContextBlockRange(content);
  if (!block) return false;

  const start = content[block.start - 1] === '\n' ? block.start - 1 : block.start;
  const end = content[block.end] === '\n' ? block.end + 1 : block.end;
  writeTextFileAtomic(filePath, content.slice(0, start) + content.slice(end));
  return true;
}

export function uninstallAntigravityCliHooks(): number {
  console.log('\nUninstalling Claude-Mem Antigravity CLI hooks + MCP...\n');

  try {
    removeAntigravityHooksFromHooksConfig();

    // Legacy cleanup: strip hooks that pre-#4057 versions wrote into
    // settings.json (agy never read them, but leave the user's file tidy).
    if (existsSync(GEMINI_SETTINGS_PATH)) {
      removeAntigravityHooksFromSettings();
    }

    for (const mcpConfigPath of ANTIGRAVITY_MCP_CONFIG_PATHS) {
      const removed = removeClaudeMemFromMcpConfig(mcpConfigPath);
      if (removed) {
        console.log(`  Removed claude-mem entry from ${mcpConfigPath}`);
      }
    }

    if (removeContextTagBlock(RULES_CONTEXT_PATH)) {
      console.log(`  Removed context section from ${RULES_CONTEXT_PATH}`);
    }

    console.log('\nUninstallation complete!\n');
    console.log('Restart Antigravity CLI (agy) to apply changes.');
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nUninstallation failed: ${message}`);
    return 1;
  }
}

function removeAntigravityHooksFromHooksConfig(): void {
  if (!existsSync(GEMINI_HOOKS_CONFIG_PATH)) {
    console.log('  No Antigravity CLI hooks.json found — nothing to uninstall.');
    return;
  }

  let config: AntigravityHooksConfig;
  try {
    config = readAntigravityHooksConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`  Skipping hooks.json cleanup: ${message}`);
    return;
  }

  const { config: cleanedConfig, removed: removedCount } = removeClaudeMemHooks(config);

  writeAntigravityHooksConfig(cleanedConfig);
  console.log(`  Removed ${removedCount} claude-mem hook(s) from ${GEMINI_HOOKS_CONFIG_PATH}`);

  if (removeContextTagBlock(GEMINI_MD_PATH)) {
    console.log(`  Removed context section from ${GEMINI_MD_PATH}`);
  }
}

function removeAntigravityHooksFromSettings(): void {
  const settings = readAntigravitySettings();
  if (!settings.hooks) {
    return;
  }

  let removedCount = 0;

  for (const [eventName, groups] of Object.entries(settings.hooks)) {
    const filteredGroups = groups
      .map(group => {
        const remainingHooks = group.hooks.filter(hook => hook.name !== HOOK_NAME);
        removedCount += group.hooks.length - remainingHooks.length;
        return { ...group, hooks: remainingHooks };
      })
      .filter(group => group.hooks.length > 0);

    if (filteredGroups.length > 0) {
      settings.hooks[eventName] = filteredGroups;
    } else {
      delete settings.hooks[eventName];
    }
  }

  if (Object.keys(settings.hooks).length === 0) {
    delete settings.hooks;
  }

  writeAntigravitySettings(settings);
  console.log(`  Removed ${removedCount} claude-mem hook(s) from ${GEMINI_SETTINGS_PATH}`);

  if (removeContextTagBlock(GEMINI_MD_PATH)) {
    console.log(`  Removed context section from ${GEMINI_MD_PATH}`);
  }
}

// Count the underlying handler objects in a named hook (used for the uninstall
// summary so grouped and flat events are both counted). Every event on the hook
// is counted, since uninstall removes the whole hook, including the PreToolUse
// entry an older install left there (#5078).
function countNamedHookHandlers(namedHook: AntigravityNamedHook): number {
  let count = 0;

  for (const event of Object.keys(namedHook)) {
    const value = (namedHook as Record<string, unknown>)[event];
    if (!Array.isArray(value)) continue;

    for (const item of value) {
      const grouped = item as AntigravityHookGroup;
      if (grouped && Array.isArray(grouped.hooks)) {
        count += grouped.hooks.length;
      } else {
        count += 1;
      }
    }
  }

  return count;
}

// Remove every claude-mem trace from hooks.json — the named `claude-mem` hook
// plus any legacy event-keyed entries — while preserving other hooks/handlers.
// Exported for tests (issue #4196).
export function removeClaudeMemHooks(
  config: AntigravityHooksConfig,
): { config: AntigravityHooksConfig; removed: number } {
  const result: AntigravityHooksConfig = { ...config };
  let removed = 0;

  const namedHook = result[HOOK_NAME];
  if (namedHook && typeof namedHook === 'object' && !Array.isArray(namedHook)) {
    removed += countNamedHookHandlers(namedHook);
    delete result[HOOK_NAME];
  }

  removed += stripLegacyEventHooks(result);

  return { config: result, removed };
}

// What `status` reports for a hooks.json: the events the named `claude-mem`
// hook covers, how many claude-mem handlers a pre-#4196 install left under
// top-level event keys, and whether a stale pre-#4911 PreInvocation handler
// remains registered. Other tools' entries there are not counted, because
// re-running install only migrates claude-mem's. Exported for tests (#4196, #4911).
export function describeAntigravityHooks(
  config: AntigravityHooksConfig,
): { installedEvents: string[]; legacyHandlerCount: number; hasStalePreInvocation: boolean } {
  const installedEvents: string[] = [];
  let hasStalePreInvocation = false;
  const namedHook = config[HOOK_NAME];
  if (namedHook && typeof namedHook === 'object' && !Array.isArray(namedHook)) {
    // PreInvocation is current when it routes to session-init; only the
    // pre-#4911 handler that routed it to `context` is stale, and that one is
    // not the mapped event, so it isn't listed as installed.
    const preInvocation = (namedHook as Record<string, unknown>)['PreInvocation'];
    if (hasStalePreInvocationHandlers(preInvocation)) {
      hasStalePreInvocation = true;
    }

    for (const event of Object.keys(ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT)) {
      if (event === 'PreInvocation' && hasStalePreInvocation) continue;
      const value = (namedHook as Record<string, unknown>)[event];
      if (Array.isArray(value) && value.length > 0) {
        installedEvents.push(event);
      }
    }
  }

  // stripLegacyEventHooks replaces top-level keys on the copy only.
  const legacyHandlerCount = stripLegacyEventHooks({ ...config });
  return { installedEvents, legacyHandlerCount, hasStalePreInvocation };
}

export function checkAntigravityCliHooksStatus(): number {
  console.log('\nClaude-Mem Antigravity CLI Status\n');

  if (!existsSync(GEMINI_HOOKS_CONFIG_PATH)) {
    console.log('Antigravity CLI hooks.json: Not found');
    console.log(`  Expected at: ${GEMINI_HOOKS_CONFIG_PATH}\n`);
    console.log('No hooks installed. Run: claude-mem install --ide antigravity\n');
    return 0;
  }

  let hooksConfig: AntigravityHooksConfig;
  try {
    hooksConfig = readAntigravityHooksConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('WORKER', 'Failed to read Antigravity CLI hooks config', { path: GEMINI_HOOKS_CONFIG_PATH }, error instanceof Error ? error : new Error(String(error)));
    console.log(`Antigravity CLI hooks.json: ${message}\n`);
    return 0;
  }

  const { installedEvents, legacyHandlerCount, hasStalePreInvocation } = describeAntigravityHooks(hooksConfig);

  if (installedEvents.length === 0 && !hasStalePreInvocation) {
    console.log('Hooks: Not installed');
    console.log('Run: claude-mem install --ide antigravity\n');
  } else {
    console.log(`Hooks config: ${GEMINI_HOOKS_CONFIG_PATH}`);
    console.log(`Mode: Unified CLI (bun worker-service.cjs hook antigravity-cli)`);
    console.log(`Events: ${installedEvents.length} of ${Object.keys(ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT).length} mapped`);
    for (const event of installedEvents) {
      const internalEvent = ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT[event] ?? 'unknown';
      console.log(`  ${event} → ${internalEvent}`);
    }
  }

  // A pre-#4911 install leaves a named PreInvocation handler that injects context
  // on every invocation, busting prefix cache. Warn the user to migrate.
  if (hasStalePreInvocation) {
    console.log(`\nStale hooks: PreInvocation context handler found (pre-#4911). This invalidates LLM prefix caching on every invocation.`);
    console.log('Re-run install to migrate: claude-mem install --ide antigravity\n');
  }

  // A pre-#4196 install leaves claude-mem under top-level event keys, which agy
  // ignores. Point at the migration whenever any are left, including next to a
  // current install.
  if (legacyHandlerCount > 0) {
    console.log(`Legacy hooks: ${legacyHandlerCount} pre-#4196 event-keyed claude-mem hook(s) found. Re-run install to migrate them.\n`);
  }

  if (existsSync(GEMINI_MD_PATH)) {
    const mdContent = readFileSync(GEMINI_MD_PATH, 'utf-8');
    if (mdContent.includes('<claude-mem-context>')) {
      console.log(`Context (GEMINI.md): Active (${GEMINI_MD_PATH})`);
    } else {
      console.log('Context (GEMINI.md): exists but missing claude-mem section');
    }
  } else {
    console.log('Context (GEMINI.md): No GEMINI.md found');
  }

  console.log('');
  for (const mcpConfigPath of ANTIGRAVITY_MCP_CONFIG_PATHS) {
    if (!existsSync(mcpConfigPath)) {
      console.log(`MCP config (${mcpConfigPath}): Not found`);
      continue;
    }
    const config = readMcpConfigTolerantly(mcpConfigPath);
    const hasEntry = Boolean(config.mcpServers?.['claude-mem']);
    console.log(`MCP config (${mcpConfigPath}): ${hasEntry ? 'claude-mem registered' : 'found, but no claude-mem entry'}`);
  }

  console.log('');
  return 0;
}

export async function handleAntigravityCliCommand(subcommand: string, _args: string[]): Promise<number> {
  switch (subcommand) {
    case 'install':
      return installAntigravityCliHooks();

    case 'uninstall':
      return uninstallAntigravityCliHooks();

    case 'status':
      return checkAntigravityCliHooksStatus();

    default:
      console.log(`
Claude-Mem Antigravity CLI Integration

Usage: claude-mem antigravity-cli <command>

Commands:
  install             Install hooks into ~/.gemini/config/hooks.json + MCP config
  uninstall           Remove claude-mem hooks/MCP entries (preserves other config)
  status              Check installation status

Examples:
  claude-mem antigravity-cli install     # Install hooks + MCP
  claude-mem antigravity-cli status      # Check if installed
  claude-mem antigravity-cli uninstall   # Remove hooks + MCP

For more info: https://docs.claude-mem.ai/antigravity-cli/setup
      `);
      return 0;
  }
}
