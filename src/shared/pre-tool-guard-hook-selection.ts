// Only opted-in installations should start a synchronous process before edits.
// Keep the shipped file-context matcher and the source checkout untouched.
import { readHookSelectionSetting, rewriteInstalledHooksJson } from './hooks-module-selection.js';
import { NODE_LAUNCHER_SCRIPT_ARG } from './hooks-launcher-selection.js';

export const PRE_TOOL_GUARD_SETTING = 'CLAUDE_MEM_PRE_TOOL_GUARD';
export const PRE_TOOL_GUARD_MATCHER = '^(Edit|Write|MultiEdit)$';
const GUARD_ARGS = ['hook', 'claude-code', 'pre-tool-guard'];
const GUARD_HOOK_GROUP = {
  matcher: PRE_TOOL_GUARD_MATCHER,
  hooks: [{
    type: 'command',
    command: 'claude-mem',
    args: GUARD_ARGS,
    timeout: 5,
  }],
};

export function isPreToolGuardEnabled(value: unknown): boolean {
  return value === true || value === 'true';
}

// Only remove our dedicated group, including its Node launcher form.
function isGuardGroup(group: unknown): boolean {
  const entry = group as { matcher?: unknown; hooks?: unknown } | null;
  if (entry?.matcher !== PRE_TOOL_GUARD_MATCHER || !Array.isArray(entry.hooks) || entry.hooks.length !== 1) return false;
  const [hook] = entry.hooks;
  if (hook?.type !== 'command' || !Array.isArray(hook.args)) return false;
  const args = hook.command === 'node' && hook.args[0] === NODE_LAUNCHER_SCRIPT_ARG
    ? hook.args.slice(1) : hook.command === 'claude-mem' ? hook.args : [];
  return args.length === GUARD_ARGS.length && GUARD_ARGS.every((arg, index) => args[index] === arg);
}

/** True when the installed hooks.json changed. Claude Code reads it at startup. */
export function applyPreToolGuardHookSelection(pluginRoot: string, enabled: boolean): boolean {
  return rewriteInstalledHooksJson(pluginRoot, 'Edit memory guard selection', (hooksJson, hooksJsonPath) => {
    const events = hooksJson.hooks as Record<string, unknown> | undefined;
    const groups = events?.PreToolUse ?? [];
    if (!Array.isArray(groups)) throw new Error(`${hooksJsonPath} has a PreToolUse entry that is not a list`);
    if (groups.some(isGuardGroup) === enabled) return null;
    const PreToolUse = enabled ? [...groups, GUARD_HOOK_GROUP] : groups.filter(group => !isGuardGroup(group));
    return { ...hooksJson, hooks: { ...events, PreToolUse } };
  });
}

export function applyConfiguredPreToolGuardHookSelection(pluginRoot: string): boolean {
  return applyPreToolGuardHookSelection(pluginRoot, isPreToolGuardEnabled(readHookSelectionSetting(PRE_TOOL_GUARD_SETTING)));
}
