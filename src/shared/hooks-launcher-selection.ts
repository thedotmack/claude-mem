/**
 * Installed-hook launcher selection for hosts whose app-control policy blocks
 * the compiled `claude-mem` launcher.
 *
 * Every Claude Code runtime hook runs `claude-mem` in exec form. On Windows that
 * is the Bun-compiled launcher, which is unsigned, so Smart App Control / WDAC
 * can refuse to load it (Code Integrity 3033/3077, `spawn UNKNOWN`). Node is
 * signed on those machines, so the same hooks can run
 * `node ${CLAUDE_PLUGIN_ROOT}/scripts/claude-mem-launcher.cjs <args…>` instead,
 * still without a shell. `CLAUDE_MEM_LAUNCHER=node` selects that mode explicitly;
 * `compiled` keeps the launcher; `auto` uses the launcher unless an automatic
 * fallback was recorded after a blocked probe.
 *
 * Only an installed cache version or marketplace plugin is rewritten. The
 * published package and source checkout are never edited.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { dirname, join } from 'path';
import { parseJsonWithBom, writeJsonFileAtomic } from './atomic-json.js';
import { settingsTarget } from './settings-document-shape.js';
import { resolveDataDir } from './data-dir.js';
import { checkInstalledRoot } from './skill-selection.js';

export const HOOKS_LAUNCHER_SETTING = 'CLAUDE_MEM_LAUNCHER';
export const NODE_LAUNCHER_SCRIPT_ARG = '${CLAUDE_PLUGIN_ROOT}/scripts/claude-mem-launcher.cjs';
const FALLBACK_MARKER_FILENAME = 'launcher-node-fallback.json';

export type ClaudeMemLauncherMode = 'auto' | 'compiled' | 'node';
export type HooksLauncherSelectionResult = 'converted' | 'restored' | 'unchanged';

export interface HooksLauncherSelection {
  mode: 'node' | 'compiled';
  changed: boolean;
}

export function parseLauncherMode(value: unknown): ClaudeMemLauncherMode {
  if (value === undefined || value === '') return 'auto';
  if (typeof value !== 'string') throw new Error(`${HOOKS_LAUNCHER_SETTING} must be auto, compiled or node`);
  const normalized = value.trim().toLowerCase();
  if (normalized === 'auto' || normalized === 'compiled' || normalized === 'node') return normalized;
  throw new Error(`${HOOKS_LAUNCHER_SETTING} must be auto, compiled or node`);
}

/** The explicitly configured mode, or null when the setting is unset. */
export function readConfiguredLauncherMode(): ClaudeMemLauncherMode | null {
  if (process.env[HOOKS_LAUNCHER_SETTING] !== undefined) {
    return parseLauncherMode(process.env[HOOKS_LAUNCHER_SETTING]);
  }
  const settingsPath = join(resolveDataDir(), 'settings.json');
  if (!existsSync(settingsPath)) return null;
  const raw = parseJsonWithBom<unknown>(readFileSync(settingsPath, 'utf-8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Cannot read the launcher selection: settings.json must be an object');
  }
  const value = settingsTarget(raw as Record<string, unknown>)[HOOKS_LAUNCHER_SETTING];
  return value === undefined ? null : parseLauncherMode(value);
}

export function launcherFallbackMarkerPath(): string {
  return join(resolveDataDir(), FALLBACK_MARKER_FILENAME);
}

export function hasRecordedLauncherFallback(): boolean {
  return existsSync(launcherFallbackMarkerPath());
}

/**
 * Remember that this machine's policy refused the compiled launcher, so later
 * sessions do not compile and probe the same unsigned executable again. The
 * marker lives in the data dir, shared by every installed plugin copy.
 */
export function recordLauncherFallback(reason: string): void {
  const markerPath = launcherFallbackMarkerPath();
  mkdirSync(dirname(markerPath), { recursive: true });
  writeJsonFileAtomic(markerPath, { reason, recordedAt: new Date().toISOString() });
}

export function clearRecordedLauncherFallback(): void {
  rmSync(launcherFallbackMarkerPath(), { force: true });
}

/**
 * The mode hooks should use now: an explicit setting wins; otherwise a recorded
 * fallback means Node, and a clean install keeps the compiled launcher.
 */
export function readLauncherMode(): 'node' | 'compiled' {
  const configured = readConfiguredLauncherMode();
  if (configured === 'node' || configured === 'compiled') return configured;
  return hasRecordedLauncherFallback() ? 'node' : 'compiled';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function rewriteHookEntry(entry: Record<string, unknown>, mode: 'node' | 'compiled'): boolean {
  const args = entry.args;
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) return false;
  if (mode === 'node') {
    if (entry.command !== 'claude-mem') return false;
    entry.command = 'node';
    entry.args = [NODE_LAUNCHER_SCRIPT_ARG, ...args];
    return true;
  }
  if (entry.command !== 'node' || args[0] !== NODE_LAUNCHER_SCRIPT_ARG) return false;
  entry.command = 'claude-mem';
  entry.args = args.slice(1);
  return true;
}

/**
 * Convert every runtime hook between `claude-mem` and
 * `node …/claude-mem-launcher.cjs`, keeping args, matchers, timeouts and the
 * async flags. Entries for other programs (the ensure-launcher self-heal) are
 * untouched. Exported for the conversion tests.
 */
export function rewriteHooksForLauncher(document: unknown, mode: 'node' | 'compiled'): { document: unknown; changed: boolean } {
  if (!isRecord(document)) return { document, changed: false };
  const hooks = document.hooks;
  if (!isRecord(hooks)) return { document, changed: false };
  const next: Record<string, unknown> = { ...document, hooks: {} };
  let changed = false;
  const nextHooks = next.hooks as Record<string, unknown>;
  for (const [eventName, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) {
      nextHooks[eventName] = groups;
      continue;
    }
    nextHooks[eventName] = groups.map((group) => {
      if (!isRecord(group) || !Array.isArray(group.hooks)) return group;
      return {
        ...group,
        hooks: group.hooks.map((entry) => {
          if (!isRecord(entry)) return entry;
          const copy = { ...entry };
          if (rewriteHookEntry(copy, mode)) changed = true;
          return copy;
        }),
      };
    });
  }
  return { document: next, changed };
}

export function applyHooksLauncherSelection(pluginRoot: string, mode: 'node' | 'compiled'): HooksLauncherSelectionResult {
  const hooksJsonPath = join(pluginRoot, 'hooks', 'hooks.json');
  if (!existsSync(hooksJsonPath)) return 'unchanged';
  const linked = isLink(join(pluginRoot, 'hooks')) || isLink(hooksJsonPath);
  const raw = readFileSync(hooksJsonPath, 'utf-8');
  const parsed = parseJsonWithBom<unknown>(raw);
  if (!isRecord(parsed) || !isRecord(parsed.hooks)) {
    throw new Error(`${hooksJsonPath} must hold a JSON object with a hooks object`);
  }
  if (linked) throw new Error(`Refusing a symbolic link in ${join(pluginRoot, 'hooks')}`);
  const { document, changed } = rewriteHooksForLauncher(parsed, mode);
  if (!changed) return 'unchanged';
  checkInstalledRoot(pluginRoot, 'Hook launcher selection');
  // An install or update may have replaced hooks.json since it was read. Write
  // only over the content this decision was made from; otherwise leave it to
  // the next session start.
  if (readFileSync(hooksJsonPath, 'utf-8') !== raw) return 'unchanged';
  writeJsonFileAtomic(hooksJsonPath, document);
  return mode === 'node' ? 'converted' : 'restored';
}

export function applyConfiguredHooksLauncherSelection(pluginRoot: string): HooksLauncherSelection {
  const configured = readConfiguredLauncherMode();
  if (configured === 'compiled') clearRecordedLauncherFallback();
  const mode = readLauncherMode();
  const result = applyHooksLauncherSelection(pluginRoot, mode);
  return { mode, changed: result !== 'unchanged' };
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
