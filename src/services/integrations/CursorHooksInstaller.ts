
import path from 'path';
import { homedir } from 'os';
import { existsSync, lstatSync, readFileSync, rmSync, unlinkSync, mkdirSync, statSync } from 'fs';
import { logger } from '../../utils/logger.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { parseJsonWithBom, writeJsonFileAtomic, writeTextFileAtomic } from '../../shared/atomic-json.js';
import { getProjectContext } from '../../utils/project-name.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { DATA_DIR, USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { publishContextRefresh, workspaceBranchQuery } from './context-refresh.js';
import {
  readCursorRegistry as readCursorRegistryFromFile,
  registerCursorProject as registerCursorProjectInFile,
  unregisterCursorProject as unregisterCursorProjectInFile,
  configureCursorMcp as configureCursorMcpFile,
  writeContextFile,
  cursorContextFile,
  CURSOR_CONTEXT_PENDING,
  type CursorMcpConfig,
  type CursorProjectRegistry
} from '../../utils/cursor-utils.js';
import type { CursorInstallTarget, CursorHooksJson } from './types.js';
import {
  getMcpServerAbsolutePath,
  getWorkerServiceAbsolutePath,
  getBunAbsolutePath,
} from './install-paths.js';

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

  // Writing the rule would bring a deleted or moved checkout's folder back.
  if (!entry || !existsSync(entry.workspacePath)) return;

  try {
    const written = await publishContextRefresh(
      path.join(entry.workspacePath, '.cursor', 'rules', 'claude-mem-context.mdc'),
      async () => {
        const response = await workerHttpRequest(
          `/api/context/inject?project=${encodeURIComponent(projectName)}${workspaceBranchQuery(entry.workspacePath)}`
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

  const hooksJsonPath = path.join(targetDir, 'hooks.json');

  const bunPath = getBunAbsolutePath();
  const escapedBunPath = bunPath.replace(/\\/g, '\\\\');

  const escapedWorkerPath = workerServicePath.replace(/\\/g, '\\\\');

  const callOperator = process.platform === 'win32' ? '& ' : '';
  const makeHookCommand = (command: string) => {
    return `${callOperator}"${escapedBunPath}" "${escapedWorkerPath}" hook cursor ${command}`;
  };

  console.log(`  Using Bun runtime: ${bunPath}`);

  const hooksJson: CursorHooksJson = {
    version: 1,
    hooks: {
      sessionStart: [{ command: makeHookCommand('context') }],
      beforeSubmitPrompt: [{ command: makeHookCommand('session-init') }],
      afterMCPExecution: [
        { command: makeHookCommand('observation') }
      ],
      afterShellExecution: [
        { command: makeHookCommand('observation') }
      ],
      afterFileEdit: [
        { command: makeHookCommand('file-edit') }
      ],
      // afterFileEdit records writes only. Cursor's generic postToolUse event is
      // the one that fires for reads, searches and subagent runs, so it is
      // matched narrowly here: shell, MCP and file-edit calls keep their own
      // hooks above and are never recorded twice.
      postToolUse: [
        { matcher: 'Read|Grep|Task', command: makeHookCommand('observation') }
      ],
      // Denied, failed and timed-out calls. Their payload carries error_message
      // instead of a result; the adapter turns that into an is_error response,
      // so the worker does not read the attempted paths as completed work.
      // Matched to the tools postToolUse and afterFileEdit cover (Cursor's
      // file-edit tool is `Write`). Shell and MCP calls stay on
      // afterShellExecution / afterMCPExecution: Cursor's hooks reference does
      // not say whether those fire for failed calls, so an unmatched
      // postToolUseFailure could record one call twice.
      postToolUseFailure: [
        { matcher: 'Read|Grep|Task|Write', command: makeHookCommand('observation') }
      ],
      stop: [
        { command: makeHookCommand('summarize') }
      ]
    }
  };

  try {
    mkdirSync(targetDir, { recursive: true });
    await writeHooksJsonAndSetupProject(hooksJsonPath, hooksJson, workerServicePath, target, targetDir, workspaceRoot);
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

type CursorHookEntry = { command?: unknown };

// Older installers copied these scripts into <target>/hooks/ and pointed
// hooks.json at them (`./.cursor/hooks/session-init.sh`, an absolute
// `<dir>/hooks/session-init.sh`, or `powershell.exe ... -File "<dir>/hooks/session-init.ps1"`).
const LEGACY_HOOK_SCRIPT_BASENAMES = [
  'common', 'session-init', 'context-inject', 'save-observation', 'save-file-edit', 'session-summary',
];
const LEGACY_BASH_SCRIPTS = LEGACY_HOOK_SCRIPT_BASENAMES.map((name) => `${name}.sh`);
const LEGACY_POWERSHELL_SCRIPTS = LEGACY_HOOK_SCRIPT_BASENAMES.map((name) => `${name}.ps1`);

// Narrow on purpose: the script must sit directly in a `hooks` directory and
// have one of our exact basenames, so a user's `./my-session-init.sh` stays theirs.
const LEGACY_HOOK_COMMAND_PATTERN = new RegExp(
  `(?:^|[\\s"'\\\\/])hooks[\\\\/](?:${LEGACY_HOOK_SCRIPT_BASENAMES.join('|')})\\.(?:sh|ps1)["']?$`,
);

function cursorHookCommand(hook: unknown): string | null {
  const command = (hook as CursorHookEntry | null)?.command;
  return typeof command === 'string' ? command.trim() : null;
}

function isUnifiedClaudeMemCursorHook(hook: unknown): boolean {
  const command = cursorHookCommand(hook);
  return command !== null && command.includes('worker-service') && command.includes('hook cursor');
}

function isLegacyClaudeMemCursorHook(hook: unknown): boolean {
  const command = cursorHookCommand(hook);
  return command !== null && LEGACY_HOOK_COMMAND_PATTERN.test(command);
}

/**
 * A hook entry is ours when it runs `worker-service ... hook cursor <command>`
 * or one of the legacy hook scripts older installers wrote. Anything else in
 * hooks.json belongs to the user (or another tool).
 */
function isClaudeMemCursorHook(hook: unknown): boolean {
  return isUnifiedClaudeMemCursorHook(hook) || isLegacyClaudeMemCursorHook(hook);
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Every hook entry in a parsed hooks.json, across all events. */
function allCursorHookEntries(config: Record<string, any>): unknown[] {
  if (!isPlainObject(config.hooks)) return [];
  return Object.values(config.hooks).flatMap((entries) => (Array.isArray(entries) ? entries : []));
}

function readExistingCursorHooksJson(hooksJsonPath: string): Record<string, any> | null {
  if (!existsSync(hooksJsonPath)) return null;
  try {
    const parsed = parseJsonWithBom<unknown>(readFileSync(hooksJsonPath, 'utf-8'));
    if (!isPlainObject(parsed)) {
      throw new Error('top-level value is not an object');
    }
    // A shape we don't understand is the user's to fix: rewriting it would
    // silently drop whatever they meant to put there.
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
    logger.error('WORKER', 'Corrupt hooks.json, refusing to overwrite', { path: hooksJsonPath }, cause);
    throw new Error(`Corrupt hooks.json at ${hooksJsonPath}, refusing to overwrite (${cause.message})`);
  }
}

/** Merge our hooks into whatever the user already has, replacing only our own earlier entries. */
function mergeCursorHooksJson(existing: Record<string, any> | null, ours: CursorHooksJson): Record<string, any> {
  const merged: Record<string, any> = { ...(existing ?? {}) };
  if (typeof merged.version !== 'number') merged.version = ours.version;
  const existingHooks: Record<string, any> =
    merged.hooks && typeof merged.hooks === 'object' && !Array.isArray(merged.hooks) ? merged.hooks : {};
  const mergedHooks: Record<string, any> = { ...existingHooks };

  for (const [eventName, entries] of Object.entries(ours.hooks)) {
    const kept = Array.isArray(existingHooks[eventName])
      ? existingHooks[eventName].filter((hook: unknown) => !isClaudeMemCursorHook(hook))
      : [];
    mergedHooks[eventName] = [...kept, ...(entries ?? [])];
  }

  merged.hooks = mergedHooks;
  return merged;
}

/** Drop only our entries. Returns the file's remaining content, or null when no hooks remain. */
function removeClaudeMemCursorHooks(existing: Record<string, any>): Record<string, any> | null {
  const hooks: Record<string, any> =
    existing.hooks && typeof existing.hooks === 'object' && !Array.isArray(existing.hooks) ? { ...existing.hooks } : {};

  for (const [eventName, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) continue;
    const kept = entries.filter((hook) => !isClaudeMemCursorHook(hook));
    if (kept.length === 0) {
      delete hooks[eventName];
    } else {
      hooks[eventName] = kept;
    }
  }

  if (Object.keys(hooks).length === 0) return null;
  return { ...existing, hooks };
}

async function writeHooksJsonAndSetupProject(
  hooksJsonPath: string,
  hooksJson: CursorHooksJson,
  workerServicePath: string,
  target: CursorInstallTarget,
  targetDir: string,
  workspaceRoot: string,
): Promise<void> {
  const merged = mergeCursorHooksJson(readExistingCursorHooksJson(hooksJsonPath), hooksJson);
  writeJsonFileAtomic(hooksJsonPath, merged);
  console.log(`  Wrote hooks.json (unified CLI mode, existing hooks preserved)`);
  console.log(`  Worker service: ${workerServicePath}`);

  if (target === 'project') {
    await setupProjectContext(targetDir, workspaceRoot);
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

async function setupProjectContext(targetDir: string, workspaceRoot: string): Promise<void> {
  const rulesDir = path.join(targetDir, 'rules');
  mkdirSync(rulesDir, { recursive: true });

  const projectName = getProjectContext(workspaceRoot).primary;
  let contextGenerated = false;

  console.log(`  Generating initial context...`);

  try {
    contextGenerated = await fetchInitialContextFromWorker(projectName, workspaceRoot);
  } catch (error) {
    if (error instanceof Error) {
      logger.debug('WORKER', 'Worker not running during install', {}, error);
    } else {
      logger.debug('WORKER', 'Worker not running during install', {}, new Error(String(error)));
    }
  }

  const rulesFile = cursorContextFile(workspaceRoot);
  if (!contextGenerated && !existsSync(rulesFile)) {
    const placeholderContent = `---
alwaysApply: true
description: "Claude-mem context from past sessions (auto-updated)"
---

# Memory Context from Past Sessions

${CURSOR_CONTEXT_PENDING}

Use claude-mem's MCP search tools for manual memory queries.
`;
    writeTextFileAtomic(rulesFile, placeholderContent);
    console.log(`  Created placeholder context file (will populate after first session)`);
  }

  registerCursorProject(projectName, workspaceRoot);
  console.log(`  Registered for auto-context updates`);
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
        if (existsSync(rule)) unlinkSync(rule);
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
    `/api/context/inject?project=${encodeURIComponent(projectName)}${workspaceBranchQuery(workspaceRoot)}`,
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

/** Full uninstall: the context rule of every checkout that registered project recall. A checkout that fails stays registered. */
export function removeCursorProjectRules(): { removed: number; failed: number } {
  let removed = 0;
  let failed = 0;
  for (const [projectName, project] of Object.entries(readCursorRegistry())) {
    try {
      rmSync(cursorContextFile(project.workspacePath), { force: true });
      unregisterCursorProject(projectName);
      removed++;
    } catch (error) {
      // One checkout failing must not stop the others.
      failed++;
      console.warn(`  Could not remove the Cursor rule for ${projectName}:`, error instanceof Error ? error.message : String(error));
    }
  }
  return { removed, failed };
}

export function uninstallCursorHooks(target: CursorInstallTarget): number {
  console.log(`\nUninstalling Claude-Mem Cursor hooks (${target} level)...\n`);

  const targetDir = getTargetDir(target);
  if (!targetDir) {
    console.error(`Invalid target: ${target}`);
    return 1;
  }

  const hooksDir = path.join(targetDir, 'hooks');
  const hooksJsonPath = path.join(targetDir, 'hooks.json');

  const allScripts = [...LEGACY_BASH_SCRIPTS, ...LEGACY_POWERSHELL_SCRIPTS];

  try {
    removeCursorHooksFiles(hooksDir, allScripts, hooksJsonPath, target, targetDir);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nUninstallation failed: ${message}`);
    return 1;
  }
}

function removeCursorHooksFiles(
  hooksDir: string,
  allScripts: string[],
  hooksJsonPath: string,
  target: CursorInstallTarget,
  targetDir: string,
): void {
  // hooks.json first: a file we can't parse may still point at the legacy
  // scripts, so those stay too rather than leaving Cursor running missing files.
  let hooksJsonUnderstood = true;
  if (existsSync(hooksJsonPath)) {
    let remaining: Record<string, any> | null = null;
    try {
      remaining = removeClaudeMemCursorHooks(readExistingCursorHooksJson(hooksJsonPath)!);
    } catch {
      hooksJsonUnderstood = false;
      console.log(`  Warning: could not parse hooks.json — leaving it and any legacy hook scripts intact to preserve other hooks`);
    }
    if (hooksJsonUnderstood) {
      if (remaining === null) {
        unlinkSync(hooksJsonPath);
        console.log(`  Removed hooks.json (no hooks remaining)`);
      } else {
        writeJsonFileAtomic(hooksJsonPath, remaining);
        console.log(`  Removed claude-mem entries from hooks.json (other hooks preserved)`);
      }
    }
  }

  if (hooksJsonUnderstood) {
    for (const script of allScripts) {
      const scriptPath = path.join(hooksDir, script);
      if (existsSync(scriptPath)) {
        unlinkSync(scriptPath);
        console.log(`  Removed legacy script: ${script}`);
      }
    }
  }

  if (target === 'project') {
    const contextFile = path.join(targetDir, 'rules', 'claude-mem-context.mdc');
    if (existsSync(contextFile)) {
      unlinkSync(contextFile);
      console.log(`  Removed context file`);
    }

    const projectName = getProjectContext(process.cwd()).primary;
    unregisterCursorProject(projectName);
    console.log(`  Unregistered from auto-context updates`);
  }

  // The MCP server configureCursorMcp() registered. Removed last, so an
  // mcp.json that does not parse (readJsonSafe throws and the file is left as
  // it is) cannot keep the hooks above in place.
  const mcpJsonPath = path.join(targetDir, 'mcp.json');
  const mcpConfig = readJsonSafe<Partial<CursorMcpConfig> | null>(mcpJsonPath, null);
  if (mcpConfig?.mcpServers?.['claude-mem']) {
    delete mcpConfig.mcpServers['claude-mem'];
    writeJsonFileAtomic(mcpJsonPath, mcpConfig);
    console.log(`  Removed claude-mem from mcp.json (other servers preserved)`);
  }

  console.log(`\nUninstallation complete!\n`);
  console.log('Restart Cursor to apply changes.');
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
