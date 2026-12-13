/**
 * Opt-out for claude-mem's Claude Code hooks module (#6449). On Team and
 * Enterprise accounts Claude Code seats its security default outermost, which
 * passes the module's `classic.SessionStart` and `session.append` handlers by
 * and prints a "hook was skipped" line for each at every session start.
 * Claude Code reads which events a module hooks from its source and gives
 * `register` no settings, so the handlers cannot be registered only for some
 * people. Instead, CLAUDE_MEM_HOOKS_MODULE_DISABLED drops `./hooks-module.js`
 * from the `modules` list of the installed hooks.json, and puts it back when
 * the setting is turned off. The published package and the source checkout keep
 * the module. Without it the session-start card and auto-clear are gone; the
 * command hooks, capture and the plain text context banner are unaffected.
 */
import { existsSync, lstatSync, readFileSync } from 'fs';
import { join } from 'path';
import { parseJsonWithBom, writeJsonFileAtomic } from './atomic-json.js';
import { settingsTarget } from './settings-document-shape.js';
import { resolveDataDir } from './data-dir.js';
import { checkInstalledRoot } from './skill-selection.js';

const SETTING = 'CLAUDE_MEM_HOOKS_MODULE_DISABLED';
export const HOOKS_MODULE_ENTRY = './hooks-module.js';

export type HooksModuleSelectionResult = 'removed' | 'restored' | 'unchanged';

/** `true`/`false` as a string or a JSON boolean; unset or empty means the module stays on. */
export function parseHooksModuleDisabled(value: unknown): boolean {
  if (value === undefined || value === false) return false;
  if (value === true) return true;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === '' || normalized === 'false') return false;
    if (normalized === 'true') return true;
  }
  throw new Error(`${SETTING} must be true or false`);
}

/** The saved value of a setting that edits the installed hooks.json. A set environment variable wins, even empty. */
export function readHookSelectionSetting(name: string): unknown {
  if (process.env[name] !== undefined) return process.env[name];
  const settingsPath = join(resolveDataDir(), 'settings.json');
  if (!existsSync(settingsPath)) return undefined;
  const raw = parseJsonWithBom<unknown>(readFileSync(settingsPath, 'utf-8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Cannot apply ${name}: settings.json must be an object`);
  }
  return settingsTarget(raw as Record<string, unknown>)[name];
}

export function readHooksModuleDisabled(): boolean {
  return parseHooksModuleDisabled(readHookSelectionSetting(SETTING));
}

/**
 * Rewrite the installed hooks.json with what `change` returns; null leaves it.
 * Writes only inside an installed claude-mem cache version or marketplace
 * plugin. False when nothing was written.
 */
export function rewriteInstalledHooksJson(
  pluginRoot: string,
  purpose: string,
  change: (hooksJson: Record<string, unknown>, hooksJsonPath: string) => Record<string, unknown> | null,
): boolean {
  const hooksJsonPath = join(pluginRoot, 'hooks', 'hooks.json');
  if (!existsSync(hooksJsonPath)) return false;
  // The atomic writer follows a symbolic link at the target, so a linked hooks/
  // or hooks.json would carry the write out of the installed copy. Note it
  // before reading: a linked file is only ever read, never written back, and
  // a linked development checkout with nothing to change stays quiet.
  const linked = isLink(join(pluginRoot, 'hooks')) || isLink(hooksJsonPath);
  const raw = readFileSync(hooksJsonPath, 'utf-8');
  const document = parseJsonWithBom<unknown>(raw);
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error(`${hooksJsonPath} must hold a JSON object`);
  }
  const next = change(document as Record<string, unknown>, hooksJsonPath);
  if (next === null) return false;
  if (linked) throw new Error(`Refusing a symbolic link in ${join(pluginRoot, 'hooks')}`);
  checkInstalledRoot(pluginRoot, purpose);
  // An install, update or repair may have replaced hooks.json (or the whole
  // version folder) since it was read. Write only over the content this
  // decision was made from; otherwise leave it to the next session start.
  // The writer creates missing parent folders, so a folder removed in the
  // meantime must stop the write here rather than be recreated half-empty.
  refuseLink(join(pluginRoot, 'hooks'), 'directory');
  refuseLink(hooksJsonPath, 'file');
  if (readFileSync(hooksJsonPath, 'utf-8') !== raw) return false;
  writeJsonFileAtomic(hooksJsonPath, next);
  return true;
}

/**
 * Bring the installed hooks.json in line with `disabled`. Writes only when the
 * `modules` list has to change. Other module entries and every hook are kept.
 * A restored entry goes first, as in the shipped hooks.json, which lists only it.
 */
export function applyHooksModuleSelection(pluginRoot: string, disabled: boolean): HooksModuleSelectionResult {
  const written = rewriteInstalledHooksJson(pluginRoot, 'Hooks module selection', (hooks, hooksJsonPath) => {
    const modules = hooks.modules;
    if (modules !== undefined && (!Array.isArray(modules) || modules.some(entry => typeof entry !== 'string'))) {
      throw new Error(`${hooksJsonPath} has a modules entry that is not a list of paths`);
    }
    const listed = (modules as string[] | undefined) ?? [];
    const isListed = listed.includes(HOOKS_MODULE_ENTRY);
    const next: Record<string, unknown> = {};
    if (disabled && isListed) {
      const kept = listed.filter(entry => entry !== HOOKS_MODULE_ENTRY);
      for (const [key, value] of Object.entries(hooks)) {
        if (key !== 'modules') next[key] = value;
        else if (kept.length) next[key] = kept;
      }
      return next;
    }
    if (!disabled && !isListed && existsSync(join(pluginRoot, 'hooks', HOOKS_MODULE_ENTRY))) {
      const restored = [HOOKS_MODULE_ENTRY, ...listed];
      for (const [key, value] of Object.entries(hooks)) {
        // The shipped file lists modules before hooks; put a dropped key back there.
        if (key === 'hooks' && modules === undefined) next.modules = restored;
        next[key] = key === 'modules' ? restored : value;
      }
      if (!('modules' in next)) next.modules = restored;
      return next;
    }
    return null;
  });
  if (!written) return 'unchanged';
  return disabled ? 'removed' : 'restored';
}

function isLink(path: string): boolean {
  return lstatSync(path).isSymbolicLink();
}

function refuseLink(path: string, kind: 'directory' | 'file'): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || (kind === 'directory' ? !stat.isDirectory() : !stat.isFile())) {
    throw new Error(`Refusing non-${kind} or symbolic link: ${path}`);
  }
}

export function applyConfiguredHooksModuleSelection(pluginRoot: string): HooksModuleSelectionResult {
  return applyHooksModuleSelection(pluginRoot, readHooksModuleDisabled());
}

/** The one notice for a changed selection: Claude Code reads hooks.json when it starts. */
export const HOOKS_MODULE_SELECTION_RESTART_NOTICE =
  'claude-mem: hooks module selection updated. Restart Claude Code to apply it.';

/** The one wording for a selection that could not be applied; hooks.json stays as it was. */
export function hooksModuleSelectionFailureMessage(error: unknown): string {
  return `claude-mem: could not apply the hooks module selection: ${error instanceof Error ? error.message : String(error)}`;
}
