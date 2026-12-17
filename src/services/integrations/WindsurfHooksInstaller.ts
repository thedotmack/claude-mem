
import path from 'path';
import { homedir } from 'os';
import { existsSync, lstatSync, readFileSync, mkdirSync, unlinkSync } from 'fs';
import { logger } from '../../utils/logger.js';
import { getProjectContext } from '../../utils/project-name.js';
import { getWorkerBaseUrl, withWorkerAuth } from '../../shared/worker-utils.js';
import { parseJsonWithBom, writeJsonFileAtomic, writeTextFileAtomic } from '../../shared/atomic-json.js';
import type { LibraryItem } from '../wire-gateway/library/types.js';
import { isPlainObjectValue as isPlainObject } from '../wire-gateway/edit/text-shape.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { toBmpSafe } from '../../utils/bmp-safe.js';
import { DATA_DIR } from '../../shared/paths.js';
import { getBunAbsolutePath as findBunPath, getWorkerServiceAbsolutePath as findWorkerServicePath } from './install-paths.js';
import {
  LIBRARY_GROUPS,
  WINDSURF_HOOK_TABLE,
  WINDSURF_PLACEHOLDER_RULES,
  isClaudeMemWindsurfHook,
  libraryRemovalEnvironment,
  rulesFileItem,
  windsurfHookItems,
  windsurfRulesPath,
} from '../wire-gateway/library/agent-library-targets.js';
import {
  applyLibraryForInstaller,
  currentLibraryInstallEnvironment,
  removeLibraryForInstaller,
  withoutInstructionsWhenWireInjects,
} from '../wire-gateway/library/library-runtime.js';

interface WindsurfHookEntry {
  command: string;
  show_output: boolean;
  working_directory?: string;
}

interface WindsurfHooksJson {
  hooks: {
    [eventName: string]: WindsurfHookEntry[];
  };
}

interface WindsurfProjectRegistry {
  [workspacePath: string]: {
    installedAt: string;
  };
}

const WINDSURF_HOOKS_DIR = path.join(homedir(), '.codeium', 'windsurf');
const WINDSURF_HOOKS_JSON_PATH = path.join(WINDSURF_HOOKS_DIR, 'hooks.json');

const WINDSURF_CONTEXT_CHAR_LIMIT = 6000;

/** Kept inside the cap, so a truncated file is still at most WINDSURF_CONTEXT_CHAR_LIMIT characters. */
const WINDSURF_TRUNCATION_NOTE = '\n\n*[Truncated — use MCP search for full history]*\n';

const WINDSURF_REGISTRY_FILE = path.join(DATA_DIR, 'windsurf-projects.json');

const WINDSURF_HOOK_EVENTS = WINDSURF_HOOK_TABLE.map((row) => row.event);

export function readWindsurfRegistry(): WindsurfProjectRegistry {
  try {
    if (!existsSync(WINDSURF_REGISTRY_FILE)) return {};
    return JSON.parse(readFileSync(WINDSURF_REGISTRY_FILE, 'utf-8'));
  } catch (error) {
    if (error instanceof Error) {
      logger.error('WORKER', 'Failed to read registry, using empty', { file: WINDSURF_REGISTRY_FILE }, error);
    } else {
      logger.error('WORKER', 'Failed to read registry, using empty', { file: WINDSURF_REGISTRY_FILE }, new Error(String(error)));
    }
    return {};
  }
}

export function writeWindsurfRegistry(registry: WindsurfProjectRegistry): void {
  const dir = path.dirname(WINDSURF_REGISTRY_FILE);
  mkdirSync(dir, { recursive: true });
  writeJsonFileAtomic(WINDSURF_REGISTRY_FILE, registry);
}

export function registerWindsurfProject(workspacePath: string): void {
  const registry = readWindsurfRegistry();
  registry[workspacePath] = {
    installedAt: new Date().toISOString(),
  };
  writeWindsurfRegistry(registry);
  logger.info('WINDSURF', 'Registered project for auto-context updates', { workspacePath });
}

export function unregisterWindsurfProject(workspacePath: string): void {
  const registry = readWindsurfRegistry();
  if (registry[workspacePath]) {
    delete registry[workspacePath];
    writeWindsurfRegistry(registry);
    logger.info('WINDSURF', 'Unregistered project', { workspacePath });
  }
}

export function writeWindsurfContextFile(workspacePath: string, context: string): void {
  const rulesDir = path.join(workspacePath, '.windsurf', 'rules');
  const rulesFile = path.join(rulesDir, 'claude-mem-context.md');

  mkdirSync(rulesDir, { recursive: true });

  // Windsurf auto-loads this file into every prompt, so it gets the same
  // BMP-only text as every other auto-loaded writer (#2787).
  let content = `# Memory Context from Past Sessions

The following context is from claude-mem, a persistent memory system that tracks your coding sessions.

${toBmpSafe(context)}

---
*Auto-updated by claude-mem after each session. Use MCP search tools for detailed queries.*
`;

  if (content.length > WINDSURF_CONTEXT_CHAR_LIMIT) {
    // Cut on a code point boundary, the same cut the work-product title makes
    // (#6613). The context is BMP-only already; this keeps the cut whole if the
    // fixed header ever gains a character outside the BMP.
    const room = WINDSURF_CONTEXT_CHAR_LIMIT - WINDSURF_TRUNCATION_NOTE.length;
    content = retainTextHeadTail(content, room, 0).head + WINDSURF_TRUNCATION_NOTE;
  }

  writeTextFileAtomic(rulesFile, content);
}

/**
 * Windsurf's hooks and (for this workspace) its rules file, through the
 * Library engine: only entries claude-mem wrote are replaced, and every other
 * hook in ~/.codeium/windsurf/hooks.json keeps its place and bytes.
 */
function windsurfLibraryRequest(workspaceRoot: string, rulesContents: string | null | undefined, forRemoval = false) {
  const installEnvironment = { ...currentLibraryInstallEnvironment(), cwd: workspaceRoot };
  const environment = forRemoval ? libraryRemovalEnvironment(installEnvironment) : installEnvironment;
  const hookItems = windsurfHookItems(environment);
  const items: LibraryItem[] = [...hookItems.items];
  const jsonStyles = hookItems.jsonStyles;
  const ownedGroups: string[] = [LIBRARY_GROUPS.hooks];
  if (rulesContents !== undefined) {
    const rulesItem = rulesFileItem(windsurfRulesPath(workspaceRoot), rulesContents, workspaceRoot);
    items.push(...withoutInstructionsWhenWireInjects('windsurf', [rulesItem]));
    ownedGroups.push(rulesItem.group);
  }
  return { agentId: 'windsurf', items, ownedGroups, jsonStyles };
}

/**
 * Refuses a hooks.json whose shape a merge would have to coerce: a top level
 * that is not an object, a `hooks` that is not an object, or an event that is
 * not a list. Writing our hooks into such a file would leave hooks Windsurf
 * never runs, so the file is left as it is and the install fails.
 */
function assertMergeableHooksJson(): void {
  if (!existsSync(WINDSURF_HOOKS_JSON_PATH)) return;
  try {
    const parsed: unknown = parseJsonWithBom(readFileSync(WINDSURF_HOOKS_JSON_PATH, 'utf-8'));
    if (!isPlainObject(parsed)) throw new Error('top-level value is not an object');
    if (parsed.hooks === undefined || parsed.hooks === null) return;
    if (!isPlainObject(parsed.hooks)) throw new Error('"hooks" is not an object');
    for (const eventName of WINDSURF_HOOK_EVENTS) {
      const entries = parsed.hooks[eventName];
      if (entries !== undefined && !Array.isArray(entries)) throw new Error(`"hooks.${eventName}" is not an array`);
    }
  } catch (error) {
    const cause = error instanceof Error ? error : new Error(String(error));
    logger.error('WORKER', 'Corrupt hooks.json, refusing to overwrite', { path: WINDSURF_HOOKS_JSON_PATH }, cause);
    throw new Error(`Corrupt hooks.json at ${WINDSURF_HOOKS_JSON_PATH}, refusing to overwrite (${cause.message})`);
  }
}

/**
 * Whether uninstall can edit hooks.json. A file that is not an object, or whose
 * `hooks` is not an object, (or that does not parse) holds nothing claude-mem can safely edit, so it is left
 * exactly as it is rather than refused or coerced.
 */
function windsurfHooksJsonIsEditable(): boolean {
  if (!existsSync(WINDSURF_HOOKS_JSON_PATH)) return true;
  let parsed: unknown;
  try {
    parsed = parseJsonWithBom(readFileSync(WINDSURF_HOOKS_JSON_PATH, 'utf-8'));
  } catch (error) {
    logger.error('WORKER', 'Could not parse hooks.json during uninstall', { path: WINDSURF_HOOKS_JSON_PATH }, error instanceof Error ? error : new Error(String(error)));
    return false;
  }
  if (!isPlainObject(parsed)) return false;
  return parsed.hooks === undefined || parsed.hooks === null || isPlainObject(parsed.hooks);
}

/**
 * After our entries are gone, a `hooks` object left empty is dropped, and a file
 * left with no key at all goes away; every key claude-mem does not own stays.
 */
function dropEmptiedWindsurfHooksJson(): void {
  if (!existsSync(WINDSURF_HOOKS_JSON_PATH)) return;
  const parsed: unknown = parseJsonWithBom(readFileSync(WINDSURF_HOOKS_JSON_PATH, 'utf-8'));
  if (!isPlainObject(parsed) || !isPlainObject(parsed.hooks) || Object.keys(parsed.hooks).length > 0) return;
  const config: Record<string, unknown> = { ...parsed };
  delete config.hooks;
  // A linked hooks.json (a dotfiles link) stays a link; it is emptied instead.
  if (Object.keys(config).length === 0 && !lstatSync(WINDSURF_HOOKS_JSON_PATH).isSymbolicLink()) {
    unlinkSync(WINDSURF_HOOKS_JSON_PATH);
    console.log(`  Removed hooks.json (no hooks remaining)`);
  } else {
    writeJsonFileAtomic(WINDSURF_HOOKS_JSON_PATH, config);
  }
}

export async function installWindsurfHooks(): Promise<number> {
  console.log('\nInstalling Claude-Mem Windsurf hooks (user level)...\n');

  const workerServicePath = findWorkerServicePath();
  if (!workerServicePath) {
    console.error('Could not find worker-service.cjs');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/worker-service.cjs');
    return 1;
  }

  const bunPath = findBunPath();
  if (!bunPath) {
    console.error('Could not find Bun runtime');
    console.error('   Install Bun: curl -fsSL https://bun.sh/install | bash');
    return 1;
  }

  console.log(`  Using Bun runtime: ${bunPath}`);
  console.log(`  Worker service: ${workerServicePath}`);

  const workspaceRoot = process.cwd();

  try {
    await writeWindsurfHooksAndSetupContext(workspaceRoot);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    return 1;
  }
}

async function writeWindsurfHooksAndSetupContext(workspaceRoot: string): Promise<void> {
  assertMergeableHooksJson();
  const generatedContext = await setupWindsurfProjectContext(workspaceRoot);
  // A context the worker generated was written by writeWindsurfContextFile; it is recorded, not rewritten.
  applyLibraryForInstaller(windsurfLibraryRequest(workspaceRoot, generatedContext ? null : WINDSURF_PLACEHOLDER_RULES));
  console.log(`  Created/merged hooks.json`);
  if (!generatedContext) console.log(`  Created placeholder context file (will populate after first session)`);

  registerWindsurfProject(workspaceRoot);
  console.log(`  Registered for auto-context updates`);

  console.log(`
Installation complete!

Hooks installed to: ${WINDSURF_HOOKS_JSON_PATH}
Using unified CLI: bun worker-service.cjs hook windsurf <command>

Events registered:
  - pre_user_prompt      (session init + context injection)
  - post_write_code      (code generation observation)
  - post_run_command     (command execution observation)
  - post_mcp_tool_use    (MCP tool results)
  - post_cascade_response (full AI response)

Next steps:
  1. Start claude-mem worker: claude-mem start
  2. Restart Windsurf to load the hooks
  3. Context is injected via .windsurf/rules/claude-mem-context.md (workspace-level)
`);
}

/** Ask a running worker for this workspace's context; true when it was written to the rules file. */
async function setupWindsurfProjectContext(workspaceRoot: string): Promise<boolean> {
  const projectName = getProjectContext(workspaceRoot).primary;
  console.log(`  Generating initial context...`);
  try {
    return await fetchWindsurfContextFromWorker(projectName, workspaceRoot);
  } catch (error) {
    logger.debug('WORKER', 'Worker not running during install', {}, error instanceof Error ? error : new Error(String(error)));
    return false;
  }
}

async function fetchWindsurfContextFromWorker(
  projectName: string,
  workspaceRoot: string,
): Promise<boolean> {
  const workerUrl = getWorkerBaseUrl();
  const healthResponse = await fetch(`${workerUrl}/api/readiness`, withWorkerAuth());
  if (!healthResponse.ok) return false;

  const contextResponse = await fetch(
    `${workerUrl}/api/context/inject?project=${encodeURIComponent(projectName)}`,
    withWorkerAuth(),
  );
  if (!contextResponse.ok) return false;

  const context = await contextResponse.text();
  if (context && context.trim()) {
    writeWindsurfContextFile(workspaceRoot, context);
    console.log(`  Generated initial context from existing memory`);
    return true;
  }
  return false;
}

export function uninstallWindsurfHooks(): number {
  console.log('\nUninstalling Claude-Mem Windsurf hooks...\n');

  const workspaceRoot = process.cwd();
  try {
    // Built for removal: with the plugin folder gone the items still carry the signatures pre-Library entries are found by.
    if (windsurfHooksJsonIsEditable()) {
      const request = windsurfLibraryRequest(workspaceRoot, null, true);
      removeLibraryForInstaller({ agentId: 'windsurf', items: request.items, jsonStyles: request.jsonStyles });
      console.log(`  Removed claude-mem entries from hooks.json (other hooks preserved)`);
      dropEmptiedWindsurfHooksJson();
    } else {
      console.log(`  Warning: hooks.json is not an object we can edit — leaving file intact to preserve other hooks`);
      // The workspace's memory rules still go, so Windsurf stops loading context nothing refreshes.
      const rulesPath = windsurfRulesPath(workspaceRoot);
      const request = windsurfLibraryRequest(workspaceRoot, null, true);
      removeLibraryForInstaller({
        agentId: 'windsurf',
        items: request.items.filter((item) => item.group !== LIBRARY_GROUPS.hooks),
        jsonStyles: request.jsonStyles,
        paths: [rulesPath],
      });
    }
    unregisterWindsurfProject(workspaceRoot);
    console.log(`  Unregistered from auto-context updates`);
    console.log(`\nUninstallation complete!\n`);
    console.log('Restart Windsurf to apply changes.');
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nUninstallation failed: ${message}`);
    return 1;
  }
}

export function checkWindsurfHooksStatus(): number {
  console.log('\nClaude-Mem Windsurf Hooks Status\n');

  if (existsSync(WINDSURF_HOOKS_JSON_PATH)) {
    console.log(`User-level: Installed`);
    console.log(`   Config: ${WINDSURF_HOOKS_JSON_PATH}`);

    let parsedConfig: Partial<WindsurfHooksJson> | null = null;
    try {
      parsedConfig = parseJsonWithBom(readFileSync(WINDSURF_HOOKS_JSON_PATH, 'utf-8'));
    } catch (error) {
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      logger.error('WORKER', 'Unable to parse hooks.json', { path: WINDSURF_HOOKS_JSON_PATH }, normalizedError);
      console.log(`   Mode: Unable to parse hooks.json`);
    }

    if (parsedConfig) {
      const registeredEvents = WINDSURF_HOOK_EVENTS.filter(
        (event) => {
          const entries = parsedConfig?.hooks?.[event];
          return Array.isArray(entries) && entries.some(isClaudeMemWindsurfHook);
        }
      );
      console.log(`   Events: ${registeredEvents.length}/${WINDSURF_HOOK_EVENTS.length} registered`);
      for (const event of registeredEvents) {
        console.log(`     - ${event}`);
      }
    }

    const contextFile = path.join(process.cwd(), '.windsurf', 'rules', 'claude-mem-context.md');
    if (existsSync(contextFile)) {
      console.log(`   Context: Active (current workspace)`);
    } else {
      console.log(`   Context: Not yet generated for this workspace`);
    }
  } else {
    console.log(`User-level: Not installed`);
    console.log(`\nNo hooks installed. Run: claude-mem windsurf install\n`);
  }

  console.log('');
  return 0;
}
