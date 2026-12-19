import { canonicalIntegrationId } from './integration-id.js';

/**
 * Which worker-service commands Claude Code's plugin toggle
 * (enabledPlugins["claude-mem@thedotmack"] === false) stops. The toggle is
 * Claude Code's alone, so it never stops another host's hook or a command a
 * person runs:
 *   - `hook claude-code|claude <event>`: Claude Code's own hooks.
 *   - `start` / `restart` with CLAUDE_PLUGIN_ROOT set: Claude Code runs
 *     `claude-mem start` from its SessionStart hook (plugin/hooks/hooks.json)
 *     and sets CLAUDE_PLUGIN_ROOT for every plugin hook. Without this a
 *     disabled plugin still spawns the worker (#781).
 *   - Never `--daemon`: a Codex or Antigravity hook's worker auto-start spawns
 *     it, and that host is still enabled.
 * A Qoder hook (CLAUDE_MEM_QODER_HOOK=1, set by qoder-hook-launcher.cjs) also
 * runs through the Claude Code adapter but has its own toggle.
 */
export function claudePluginToggleApplies(
  workerServiceArguments: readonly (string | undefined)[],
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  if (environment.CLAUDE_MEM_QODER_HOOK === '1') return false;
  const [command, platform] = workerServiceArguments;
  if (command === 'hook') return canonicalIntegrationId(platform ?? '') === 'claude-code';
  return (command === 'start' || command === 'restart') && Boolean(environment.CLAUDE_PLUGIN_ROOT);
}
