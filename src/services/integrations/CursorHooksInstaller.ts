
import path from 'path';
import { homedir } from 'os';
import { existsSync, lstatSync, readFileSync, unlinkSync, statSync } from 'fs';
import { logger } from '../../utils/logger.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { parseJsonWithBom } from '../../shared/atomic-json.js';
import { getProjectContext } from '../../utils/project-name.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { DATA_DIR, USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { publishContextRefresh } from './context-refresh.js';
import {
  readCursorRegistry as readCursorRegistryFromFile,
  registerCursorProject as registerCursorProjectInFile,
  unregisterCursorProject as unregisterCursorProjectInFile,
  writeContextFile,
  cursorContextFile,
  CURSOR_CONTEXT_PENDING,
  type CursorMcpConfig,
  type CursorProjectRegistry
} from '../../utils/cursor-utils.js';
import type { CursorInstallTarget } from './types.js';
import {
  getMcpServerAbsolutePath,
  getWorkerServiceAbsolutePath,
  getBunAbsolutePath,
} from './install-paths.js';
import {
  CURSOR_LEGACY_HOOK_SCRIPT_BASENAMES,
  CURSOR_PLACEHOLDER_RULES,
  cursorHookItems,
  cursorMcpItem,
  isLegacyClaudeMemCursorHook,
  isUnifiedClaudeMemCursorHook,
  libraryRemovalEnvironment,
  rulesFileItem,
  type LibraryInstallEnvironment,
} from '../wire-gateway/library/agent-library-targets.js';
import {
  applyLibraryForInstaller,
  currentLibraryInstallEnvironment,
  removeLibraryForInstaller,
  withoutInstructionsWhenWireInjects,
} from '../wire-gateway/library/library-runtime.js';

const CURSOR_REGISTRY_FILE = path.join(DATA_DIR, 'cursor-projects.json');

export function readCursorRegistry(): CursorProjectRegistry {
  return readCursorRegistryFromFile(CURSOR_REGISTRY_FILE);
}

export function registerCursorProject(projectName: string, workspacePath: string): void {
  registerCursorProjectInFile(CURSOR_REGISTRY_FILE, projectName, workspacePath);
  logger.info('CURSOR', 'Registered project for auto-context updates', { projectName, workspacePath });
}

export function unregisterCursorProject(projectName: string): void {
  unregisterCursorProjectInFile(CURSOR_REGISTRY_FILE, projectName);
  logger.info('CURSOR', 'Unregistered project', { projectName });
}

export async function updateCursorContextForProject(projectName: string): Promise<void> {
  const registry = readCursorRegistry();
  const entry = registry[projectName];

  if (!entry) return; 

  try {
    const written = await publishContextRefresh(
      path.join(entry.workspacePath, '.cursor', 'rules', 'claude-mem-context.mdc'),
      async () => {
        const response = await workerHttpRequest(
          `/api/context/inject?project=${encodeURIComponent(projectName)}`
        );
        return response.ok ? await response.text() : '';
      },
      (context) => {
        writeContextFile(entry.workspacePath, context);
        return true;
      },
    );
    if (written) logger.debug('CURSOR', 'Updated context file', { projectName, workspacePath: entry.workspacePath });
  } catch (error) {
    if (error instanceof Error) {
      logger.error('WORKER', 'Failed to update context file', { projectName }, error);
    } else {
      logger.error('WORKER', 'Failed to update context file', { projectName }, new Error(String(error)));
    }
  }
}

export function getTargetDir(target: CursorInstallTarget): string | null {
  switch (target) {
    case 'project':
      return path.join(process.cwd(), '.cursor');
    case 'user':
      return path.join(homedir(), '.cursor');
    case 'enterprise':
      if (process.platform === 'darwin') {
        return '/Library/Application Support/Cursor';
      } else if (process.platform === 'linux') {
        return '/etc/cursor';
      } else if (process.platform === 'win32') {
        return path.join(process.env.ProgramData || 'C:\\ProgramData', 'Cursor');
      }
      return null;
    default:
      return null;
  }
}

export function configureCursorMcp(target: CursorInstallTarget): number {
  const mcpServerPath = getMcpServerAbsolutePath();

  if (!mcpServerPath) {
    console.error('Could not find MCP server script');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs');
    return 1;
  }

  const targetDir = getTargetDir(target);
  if (!targetDir) {
    console.error(`Invalid target: ${target}. Use: project or user`);
    return 1;
  }

  const mcpJsonPath = path.join(targetDir, 'mcp.json');

  try {
    configureCursorMcpFile(mcpJsonPath, mcpServerPath);
    console.log(`  Configured MCP server in ${target === 'user' ? '~/.cursor' : '.cursor'}/mcp.json`);
    console.log(`    Server path: ${mcpServerPath}`);

    return 0;
  } catch (error) {
    console.error(`Failed to configure MCP: ${(error as Error).message}`);
    return 1;
  }
}

export async function installCursorHooks(target: CursorInstallTarget): Promise<number> {
  console.log(`\nInstalling Claude-Mem Cursor hooks (${target} level)...\n`);

  const targetDir = getTargetDir(target);
  if (!targetDir) {
    console.error(`Invalid target: ${target}. Use: project, user, or enterprise`);
    return 1;
  }

  const workerServicePath = getWorkerServiceAbsolutePath();
  if (!workerServicePath) {
    console.error('Could not find worker-service.cjs');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/thedotmack/plugin/scripts/worker-service.cjs');
    return 1;
  }

  const workspaceRoot = process.cwd();
  const bunPath = getBunAbsolutePath();
  console.log(`  Using Bun runtime: ${bunPath}`);

  try {
    await writeHooksJsonAndSetupProject(workerServicePath, target, targetDir, workspaceRoot);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    if (target === 'enterprise') {
      console.error('   Tip: Enterprise installation may require sudo/admin privileges');
    }
    return 1;
  }
}

/** Register claude-mem's MCP server in a Cursor mcp.json through the Library; every other server stays. */
export function configureCursorMcpFile(mcpJsonPath: string, mcpServerScriptPath: string): void {
  const { item, jsonStyles } = cursorMcpItem(mcpServerScriptPath, mcpJsonPath);
  applyLibraryForInstaller({ agentId: 'cursor', items: [item], ownedGroups: [item.group], jsonStyles });
}

/**
 * The hooks (and, for a project, its rules file) through the Library: only
 * entries claude-mem wrote — recorded, or from an earlier install by their
 * command — are replaced; every other hook in hooks.json stays where it is.
 */
function cursorLibraryRequest(targetDir: string, workspaceRoot: string, rulesContents: string | null | undefined, environment: LibraryInstallEnvironment = currentLibraryInstallEnvironment()) {
  const { items, jsonStyles } = cursorHookItems(environment, targetDir);
  const ownedGroups = [items[0].group];
  if (rulesContents !== undefined) {
    const rulesItem = rulesFileItem(path.join(targetDir, 'rules', 'claude-mem-context.mdc'), rulesContents, workspaceRoot);
    items.push(...withoutInstructionsWhenWireInjects('cursor', [rulesItem]));
    ownedGroups.push(rulesItem.group);
  }
  return { agentId: 'cursor', items, ownedGroups, jsonStyles };
}

async function writeHooksJsonAndSetupProject(
  workerServicePath: string,
  target: CursorInstallTarget,
  targetDir: string,
  workspaceRoot: string,
): Promise<void> {
  const rulesContents = target === 'project' ? await projectRulesContents(targetDir, workspaceRoot) : undefined;
  applyLibraryForInstaller(cursorLibraryRequest(targetDir, workspaceRoot, rulesContents));
  console.log(`  Wrote hooks.json (unified CLI mode, existing hooks preserved)`);
  console.log(`  Worker service: ${workerServicePath}`);

  if (target === 'project') {
    if (rulesContents !== null) console.log(`  Created placeholder context file (will populate after first session)`);
    registerCursorProject(getProjectContext(workspaceRoot).primary, workspaceRoot);
    console.log(`  Registered for auto-context updates`);
  }

  console.log(`
Installation complete!

Hooks installed to: ${targetDir}/hooks.json
Using unified CLI: bun worker-service.cjs hook cursor <command>

Next steps:
  1. Start claude-mem worker: claude-mem start
  2. Restart Cursor to load the hooks
  3. Check Cursor Settings → Hooks tab to verify

Context Injection:
  ${target === 'project'
    ? 'Context from past sessions is stored in .cursor/rules/claude-mem-context.mdc\n  and automatically included in every chat. It updates after each session ends.'
    : 'Each new chat receives the context from past sessions when it starts.'}
`);
}

function cursorRulesFile(targetDir: string): string {
  return path.join(targetDir, 'rules', 'claude-mem-context.mdc');
}

/**
 * What the rules item writes: null (record the file as it is) when the worker
 * just generated it, or when a rules file is already there — an earlier
 * context must not be replaced by the placeholder — otherwise the placeholder.
 */
async function projectRulesContents(targetDir: string, workspaceRoot: string): Promise<string | null> {
  const generatedContext = await generateProjectContext(workspaceRoot);
  return generatedContext || existsSync(cursorRulesFile(targetDir)) ? null : CURSOR_PLACEHOLDER_RULES;
}

/** The rules item alone, for project recall without hooks (`cursor context`). */
function cursorRulesLibraryRequest(targetDir: string, workspaceRoot: string, rulesContents: string | null) {
  const rulesItem = rulesFileItem(cursorRulesFile(targetDir), rulesContents, workspaceRoot);
  return { agentId: 'cursor', items: withoutInstructionsWhenWireInjects('cursor', [rulesItem]), ownedGroups: [rulesItem.group] };
}

/** Project recall only: the context rule (through the Library) and the auto-context registration. */
async function setupProjectContext(targetDir: string, workspaceRoot: string): Promise<void> {
  const rulesContents = await projectRulesContents(targetDir, workspaceRoot);
  applyLibraryForInstaller(cursorRulesLibraryRequest(targetDir, workspaceRoot, rulesContents));
  if (rulesContents !== null) console.log(`  Created placeholder context file (will populate after first session)`);
  registerCursorProject(getProjectContext(workspaceRoot).primary, workspaceRoot);
  console.log(`  Registered for auto-context updates`);
}

/** Ask a running worker for the project's context; true when it was written to the rules file. */
async function generateProjectContext(workspaceRoot: string): Promise<boolean> {
  const projectName = getProjectContext(workspaceRoot).primary;
  console.log(`  Generating initial context...`);
  try {
    return await fetchInitialContextFromWorker(projectName, workspaceRoot);
  } catch (error) {
    logger.debug('WORKER', 'Worker not running during install', {}, error instanceof Error ? error : new Error(String(error)));
    return false;
  }
}

/** Prepare recall for this checkout without duplicating the user-level capture hooks. */
export async function handleCursorContextCommand(action: string | undefined): Promise<number> {
  const cwd = process.cwd();
  const project = getProjectContext(cwd).primary;
  const registry = readCursorRegistry();
  const registered = Object.hasOwn(registry, project) ? registry[project] : undefined;
  const owned = registered?.workspacePath === cwd;
  const rule = cursorContextFile(cwd);
  switch (action) {
    case 'status': {
      const userHooks = readJsonSafe<Record<string, unknown> | null>(
        path.join(homedir(), '.cursor', 'hooks.json'), null,
      );
      const projectHooks = readJsonSafe<Record<string, unknown> | null>(
        path.join(cwd, '.cursor', 'hooks.json'), null,
      );
      if (userHooks && projectHooks && allCursorHookEntries(userHooks).some(isClaudeMemCursorHook)
          && allCursorHookEntries(projectHooks).some(isClaudeMemCursorHook)) {
        console.warn('Claude-Mem hooks are present at both user and project scope. A turn may be captured twice.');
      }
      if (!owned) {
        console.log('Cursor project recall is not registered here, so new chats receive the timeline from the Cursor hooks. Run `npx claude-mem cursor install` to keep it in a project rule instead.');
      } else if (!existsSync(rule)) {
        console.log('Cursor project recall is registered, but the context rule is missing. Run `npx claude-mem cursor install` to restore it.');
      } else {
        const pending = readFileSync(rule, 'utf8').includes(CURSOR_CONTEXT_PENDING);
        console.log(pending
          ? 'Cursor project recall is registered and waiting for its first context refresh.'
          : `Cursor project context rule last written ${statSync(rule).mtime.toISOString()}.`);
        console.log(`Rule: ${rule}`);
      }
      return 0;
    }
    case 'install': {
      const excluded = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true }).CLAUDE_MEM_EXCLUDED_PROJECTS;
      if (!shouldTrackProject(cwd) || isProjectExcluded(cwd, excluded)) {
        console.error('Claude-Mem does not track this folder.');
        return 1;
      }
      const staleRegistration = registered && !owned && !existsSync(registered.workspacePath);
      const movedRule = staleRegistration && existsSync(rule) && !lstatSync(rule).isSymbolicLink()
        && lstatSync(rule).isFile()
        && readFileSync(rule, 'utf8').startsWith('---\nalwaysApply: true\ndescription: "Claude-mem context from past sessions (auto-updated)"\n');
      if ((registered && !owned && !staleRegistration) || (existsSync(rule) && !owned && !movedRule)) {
        console.error('Cursor project recall would replace an existing rule or another checkout registration.');
        return 1;
      }
      await setupProjectContext(path.join(cwd, '.cursor'), cwd);
      console.log(`Open a fresh Cursor session in this checkout. Keep ${rule} out of source control because it contains project memory.`);
      return 0;
    }
    case 'uninstall':
      if (owned) {
        unregisterCursorProject(project);
        // The rule goes through the Library like the rest of the install, so its record goes with it.
        const rulesItem = rulesFileItem(rule, null, cwd);
        removeLibraryForInstaller({ agentId: 'cursor', items: [rulesItem], groups: [rulesItem.group] });
        console.log('Removed Cursor project recall. User-level capture hooks and saved memories are kept.');
      } else {
        console.log('Cursor project recall is not registered here.');
      }
      return 0;
    default:
      console.error('Usage: npx claude-mem cursor install|status|uninstall');
      return 1;
  }
}

async function fetchInitialContextFromWorker(
  projectName: string,
  workspaceRoot: string,
): Promise<boolean> {
  const healthResponse = await workerHttpRequest('/api/readiness');
  if (!healthResponse.ok) return false;

  const contextResponse = await workerHttpRequest(
    `/api/context/inject?project=${encodeURIComponent(projectName)}`,
  );
  if (!contextResponse.ok) return false;

  const context = await contextResponse.text();
  if (context && context.trim()) {
    writeContextFile(workspaceRoot, context);
    console.log(`  Generated initial context from existing memory`);
    return true;
  }
  return false;
}

/**
 * Whether claude-mem's Cursor integration is set up at `target`: one of its
 * `hook cursor` entries in hooks.json, or its server in mcp.json. The legacy
 * script names don't count, as the user's own hooks can have them too.
 */
export function hasCursorIntegration(target: CursorInstallTarget): boolean {
  const targetDir = getTargetDir(target);
  if (!targetDir) return false;
  const hooksJson = readExistingCursorHooksJson(path.join(targetDir, 'hooks.json'));
  if (hooksJson && allCursorHookEntries(hooksJson).some(isUnifiedClaudeMemCursorHook)) return true;
  const mcpConfig = readJsonSafe<Partial<CursorMcpConfig> | null>(path.join(targetDir, 'mcp.json'), null);
  return Boolean(mcpConfig?.mcpServers?.['claude-mem']);
}

export function uninstallCursorHooks(target: CursorInstallTarget): number {
  console.log(`\nUninstalling Claude-Mem Cursor hooks (${target} level)...\n`);

  const targetDir = getTargetDir(target);
  if (!targetDir) {
    console.error(`Invalid target: ${target}`);
    return 1;
  }

  try {
    const workspaceRoot = process.cwd();
    // Built for removal: a plugin folder that is gone must not stop the uninstall (libraryRemovalEnvironment).
    const environment = libraryRemovalEnvironment(currentLibraryInstallEnvironment());
    const request = cursorLibraryRequest(targetDir, workspaceRoot, target === 'project' ? null : undefined, environment);
    removeLibraryForInstaller({ agentId: 'cursor', items: request.items, jsonStyles: request.jsonStyles, groups: request.ownedGroups });
    console.log(`  Removed claude-mem entries from hooks.json (other hooks preserved)`);

    // The MCP entry is its own change: an mcp.json that does not parse is left
    // as it is and fails the uninstall, but never keeps the hooks (or the rules
    // above) from going, as before the Library.
    let mcpRemoveFailed = false;
    try {
      const mcp = cursorMcpItem(environment.mcpServerPath!, path.join(targetDir, 'mcp.json'));
      removeLibraryForInstaller({ agentId: 'cursor', items: [mcp.item], jsonStyles: mcp.jsonStyles, groups: [mcp.item.group] });
    } catch (error) {
      mcpRemoveFailed = true;
      console.error(`  Could not remove claude-mem from mcp.json: ${error instanceof Error ? error.message : String(error)}`);
    }

    // Scripts older installers copied next to hooks.json; hooks.json no longer runs them.
    for (const name of CURSOR_LEGACY_HOOK_SCRIPT_BASENAMES) {
      for (const script of [`${name}.sh`, `${name}.ps1`]) {
        const scriptPath = path.join(targetDir, 'hooks', script);
        if (existsSync(scriptPath)) {
          unlinkSync(scriptPath);
          console.log(`  Removed legacy script: ${script}`);
        }
      }
    }

    if (target === 'project') {
      unregisterCursorProject(getProjectContext(workspaceRoot).primary);
      console.log(`  Unregistered from auto-context updates`);
    }

    if (mcpRemoveFailed) {
      console.error(`\nUninstallation incomplete: the claude-mem MCP server is still in ${path.join(targetDir, 'mcp.json')}`);
      return 1;
    }
    console.log(`\nUninstallation complete!\n`);
    console.log('Restart Cursor to apply changes.');
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nUninstallation failed: ${message}`);
    return 1;
  }
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cursorHookCommand(hook: unknown): string | null {
  const command = (hook as { command?: unknown } | null)?.command;
  return typeof command === 'string' ? command.trim() : null;
}

/**
 * A hook entry is ours when it runs `worker-service ... hook cursor <command>`
 * or one of the legacy hook scripts older installers wrote. Anything else in
 * hooks.json belongs to the user (or another tool).
 */
function isClaudeMemCursorHook(hook: unknown): boolean {
  return isUnifiedClaudeMemCursorHook(hook) || isLegacyClaudeMemCursorHook(hook);
}

/** Every hook entry in a parsed hooks.json, across all events. */
function allCursorHookEntries(config: Record<string, any>): unknown[] {
  if (!isPlainObject(config.hooks)) return [];
  return Object.values(config.hooks).flatMap((entries) => (Array.isArray(entries) ? entries : []));
}

/** A hooks.json read for inspection only; one that does not parse or has a shape we don't understand throws. */
function readExistingCursorHooksJson(hooksJsonPath: string): Record<string, any> | null {
  if (!existsSync(hooksJsonPath)) return null;
  try {
    const parsed = parseJsonWithBom<unknown>(readFileSync(hooksJsonPath, 'utf-8'));
    if (!isPlainObject(parsed)) {
      throw new Error('top-level value is not an object');
    }
    if (parsed.hooks !== undefined) {
      if (!isPlainObject(parsed.hooks)) {
        throw new Error('"hooks" is not an object');
      }
      for (const [eventName, entries] of Object.entries(parsed.hooks)) {
        if (!Array.isArray(entries)) {
          throw new Error(`"hooks.${eventName}" is not an array`);
        }
      }
    }
    return parsed;
  } catch (error) {
    const cause = error instanceof Error ? error : new Error(String(error));
    logger.error('WORKER', 'Corrupt hooks.json', { path: hooksJsonPath }, cause);
    throw new Error(`Corrupt hooks.json at ${hooksJsonPath} (${cause.message})`);
  }
}

export function checkCursorHooksStatus(): number {
  console.log('\nClaude-Mem Cursor Hooks Status\n');

  const locations: Array<{ name: string; dir: string }> = [
    { name: 'Project', dir: path.join(process.cwd(), '.cursor') },
    { name: 'User', dir: path.join(homedir(), '.cursor') },
  ];

  if (process.platform === 'darwin') {
    locations.push({ name: 'Enterprise', dir: '/Library/Application Support/Cursor' });
  } else if (process.platform === 'linux') {
    locations.push({ name: 'Enterprise', dir: '/etc/cursor' });
  }

  let anyInstalled = false;

  for (const loc of locations) {
    const hooksJson = path.join(loc.dir, 'hooks.json');

    if (!existsSync(hooksJson)) {
      console.log(`${loc.name}: Not installed`);
      console.log('');
      continue;
    }

    let hooksContent: Record<string, any>;
    try {
      const parsed = parseJsonWithBom<unknown>(readFileSync(hooksJson, 'utf-8'));
      if (!isPlainObject(parsed)) throw new Error('top-level value is not an object');
      hooksContent = parsed;
    } catch (error) {
      const cause = error instanceof Error ? error : new Error(String(error));
      logger.error('WORKER', 'Unable to parse hooks.json', { path: hooksJson }, cause);
      console.log(`${loc.name}: Unknown (unable to parse hooks.json)`);
      console.log(`   Config: ${hooksJson}`);
      console.log('');
      continue;
    }

    // hooks.json is shared with the user's own hooks, so its existence says
    // nothing: installed means at least one of our entries is in it.
    const entries = allCursorHookEntries(hooksContent);
    const unifiedEntries = entries.filter(isUnifiedClaudeMemCursorHook);
    const legacyCommands = entries.filter(isLegacyClaudeMemCursorHook).map((hook) => cursorHookCommand(hook) ?? '');
    const userHookCount = entries.length - unifiedEntries.length - legacyCommands.length;

    if (unifiedEntries.length === 0 && legacyCommands.length === 0) {
      console.log(`${loc.name}: Not installed (hooks.json has ${userHookCount} user hook${userHookCount === 1 ? '' : 's'})`);
      console.log('');
      continue;
    }

    anyInstalled = true;
    console.log(`${loc.name}: Installed`);
    console.log(`   Config: ${hooksJson}`);
    if (unifiedEntries.length > 0) {
      console.log(`   Mode: Unified CLI (bun worker-service.cjs)`);
    }
    if (legacyCommands.length > 0) {
      const hasBash = legacyCommands.some((command) => /\.sh["']?$/.test(command));
      const hasPs = legacyCommands.some((command) => /\.ps1["']?$/.test(command));
      console.log(`   Mode: Legacy shell scripts (consider reinstalling for unified CLI)`);
      if (hasBash && hasPs) {
        console.log(`   Platform: Both (bash + PowerShell)`);
      } else if (hasBash) {
        console.log(`   Platform: Unix (bash)`);
      } else {
        console.log(`   Platform: Windows (PowerShell)`);
      }
    }
    if (userHookCount > 0) {
      console.log(`   Other hooks: ${userHookCount} (preserved)`);
    }

    if (loc.name === 'Project') {
      const contextFile = path.join(loc.dir, 'rules', 'claude-mem-context.mdc');
      if (existsSync(contextFile)) {
        console.log(`   Context: Active`);
      } else {
        console.log(`   Context: Not yet generated (will be created on first prompt)`);
      }
    }
    console.log('');
  }

  if (!anyInstalled) {
    console.log('No hooks installed. Run: claude-mem cursor install\n');
  }

  return 0;
}

export async function handleCursorCommand(subcommand: string, args: string[]): Promise<number> {
  switch (subcommand) {
    case 'install': {
      const target = (args[0] || 'project') as CursorInstallTarget;
      return installCursorHooks(target);
    }

    case 'uninstall': {
      const target = (args[0] || 'project') as CursorInstallTarget;
      return uninstallCursorHooks(target);
    }

    case 'status': {
      return checkCursorHooksStatus();
    }

    case 'setup': {
      console.log('Use the main entry point for setup');
      return 0;
    }

    default: {
      console.log(`
Claude-Mem Cursor Integration

Usage: claude-mem cursor <command> [options]

Commands:
  setup               Interactive guided setup (recommended for first-time users)

  install [target]    Install Cursor hooks
                      target: project (default), user, or enterprise

  uninstall [target]  Remove Cursor hooks
                      target: project (default), user, or enterprise

  status              Check installation status

Examples:
  npm run cursor:setup                   # Interactive wizard (recommended)
  npm run cursor:install                 # Install for current project
  claude-mem cursor install user         # Install globally for user
  claude-mem cursor uninstall            # Remove from current project
  claude-mem cursor status               # Check if hooks are installed

For more info: https://docs.claude-mem.ai/cursor
      `);
      return 0;
    }
  }
}
