/**
 * Adds the Bash result preview hook to the installed hooks.json while
 * CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED is on, and takes it out again when it
 * is off. The hook has to be synchronous to replace a result, so shipping it
 * would start a process on every Bash call of everyone who never turned it on.
 * The published hooks.json and the source checkout never list it.
 */
import { readHookSelectionSetting, rewriteInstalledHooksJson } from './hooks-module-selection.js';

export const TOOL_RESULT_PREVIEW_SETTING = 'CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED';
const PREVIEW_EVENT = 'tool-result-preview';
const PREVIEW_HOOK_GROUP = {
  matcher: '^Bash$',
  hooks: [{
    type: 'command',
    command: 'claude-mem',
    args: ['hook', 'claude-code', PREVIEW_EVENT],
    // Seconds. The largest file Claude Code saves (64 MB) took about 3 s on an
    // Apple silicon Mac; this leaves a machine three times slower room. Past it
    // Claude Code drops the hook and shows the model its own cut as usual.
    timeout: 10,
  }],
};

export function isToolResultPreviewEnabled(value: unknown): boolean {
  return value === true || value === 'true';
}

function isPreviewGroup(group: unknown): boolean {
  const hooks = (group as { hooks?: unknown } | null)?.hooks;
  return Array.isArray(hooks) && hooks.some(hook => Array.isArray(hook?.args) && hook.args.includes(PREVIEW_EVENT));
}

/** True when the installed hooks.json changed; Claude Code reads it when it starts. */
export function applyToolResultPreviewHookSelection(pluginRoot: string, enabled: boolean): boolean {
  return rewriteInstalledHooksJson(pluginRoot, 'Bash result preview selection', (hooksJson, hooksJsonPath) => {
    const events = hooksJson.hooks as Record<string, unknown> | undefined;
    const groups = events?.PostToolUse ?? [];
    if (!Array.isArray(groups)) throw new Error(`${hooksJsonPath} has a PostToolUse entry that is not a list`);
    if (groups.some(isPreviewGroup) === enabled) return null;
    const PostToolUse = enabled ? [...groups, PREVIEW_HOOK_GROUP] : groups.filter(group => !isPreviewGroup(group));
    return { ...hooksJson, hooks: { ...events, PostToolUse } };
  });
}

export function applyConfiguredToolResultPreviewHookSelection(pluginRoot: string): boolean {
  return applyToolResultPreviewHookSelection(pluginRoot, isToolResultPreviewEnabled(readHookSelectionSetting(TOOL_RESULT_PREVIEW_SETTING)));
}
