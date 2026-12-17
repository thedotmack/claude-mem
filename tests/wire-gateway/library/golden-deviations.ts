// Where a ported installer's bytes may differ from the pre-Library golden,
// and why (plan Phase 14 task 4: "every ported installer must reproduce the
// old outputs byte-for-byte", with the deviations the plan's own rules
// force). Anything not listed must match the golden exactly; a listed path
// must equal the recorded post-port bytes in library-golden/deviations.json.

export interface GoldenDeviationReason {
  scenario: RegExp;
  path: RegExp;
  reason: string;
}

export const GOLDEN_DEVIATION_REASONS: readonly GoldenDeviationReason[] = [
  {
    scenario: /^kimi-(existing|reinstall|uninstall)$/,
    path: /^home\/\.kimi-code\/config\.toml\.bak-<YYYYMMDD>$/,
    reason: 'Kimi\'s own day-stamped sibling backup is gone: the Library backs up every file it writes (task 3) under <DATA_DIR>/wire-gateway/library/backups, keeping the last 30 changes.',
  },
  {
    scenario: /^codex-existing$/,
    path: /^home\/\.codex\/config\.toml$/,
    reason: 'Codex TOML edits moved to the Phase 7 TOML editor (task 4), which adds a missing key at the end of its existing table; the old line setter put it right under the header. Same TOML value.',
  },
  {
    scenario: /^codex-uninstall$/,
    path: /^home\/\.codex\/config\.toml$/,
    reason: 'Uninstall takes out the settings claude-mem recorded (features.hooks, both plugin tables) instead of leaving `enabled = false` and `hooks = true` behind: never leave claude-mem\'s writes in a user config, restore what was there.',
  },
  {
    scenario: /^mcp-(fresh|existing)$/,
    path: /^home\/\.config\/goose\/config\.yaml$/,
    reason: 'Goose moved from the regex splice to the Phase 7 YAML editor (task 4): `args` is written as a flow sequence and a new extension is added after the existing ones. Bun.YAML parses both to the same value.',
  },
  {
    scenario: /^antigravity-uninstall$/,
    path: /^home\/\.gemini\/config\/hooks\.json$/,
    reason: 'Never remove unrecorded entries: the old uninstall deleted the whole `claude-mem` named hook, including a `Notification` handler claude-mem never wrote. Main\'s route-aware ownership (#7262) also keeps the scenario\'s `old context hook` and `legacy` handlers: only a generated `bun … worker-service.cjs hook antigravity-cli <route>` command is claude-mem\'s.',
  },
  {
    scenario: /^antigravity-uninstall$/,
    path: /^home\/\.gemini\/(GEMINI\.md|config\/mcp_config\.json)$/,
    reason: 'Uninstall restores the exact bytes (verification): GEMINI.md is back to its own bytes (the old remover added a final newline the user never had), and the 0-byte mcp_config.json is 0 bytes again instead of `{"mcpServers": {}}`.',
  },
  {
    scenario: /^openclaw-uninstall$/,
    path: /^home\/\.openclaw\/openclaw\.json$/,
    reason: 'Uninstall restores the exact bytes (verification): no empty `slots: {}` that claude-mem created is left behind.',
  },
  // Behavior main changed after the goldens were taken (merged into the Library port).
  {
    scenario: /^cursor-(fresh|existing|reinstall|project)$/,
    path: /^(home|workspace)\/\.cursor\/hooks\.json$/,
    reason: 'Cursor also records reads, searches and failed calls through postToolUse (matcher Read|Grep|Task) and postToolUseFailure (Read|Grep|Task|Write) (#5399). The Library appends them after stop so the recorded ids of the older rows never move. The context hook runs once per chat on sessionStart instead of on every beforeSubmitPrompt (#7104).',
  },
  {
    scenario: /^cursor-project$/,
    path: /^data\/cursor-projects\.json$/,
    reason: 'The Cursor project registry is written atomically through writeJsonFileAtomic, which ends the file with a newline (#6958).',
  },
  {
    scenario: /^opencode-v2-existing$/,
    path: /^home\/\.config\/opencode\/opencode\.json$/,
    reason: 'A config that already uses OpenCode v2\'s `mcp.servers` form gets the server there, as a local command array, instead of a v1 `mcp.claude-mem` entry (#7073).',
  },
  {
    scenario: /^omp-fresh$/,
    path: /^home\/\.omp\/agent\/mcp\.json$/,
    reason: 'OMP also registers the claude-mem stdio MCP server in <agentDir>/mcp.json (#7182).',
  },
  {
    scenario: /^(codex|t3code)-(fresh|existing|uninstall)$/,
    path: /^home\/(\.codex|t3-codex-home)\/hooks\.json$/,
    reason: 'Codex hooks are registered in the user-level <codexHome>/hooks.json so one approval lasts across updates (#6058). Uninstall leaves `{"hooks": {}}`, which main\'s own test pins (tests/integration/codex-user-hooks.test.ts).',
  },
  {
    scenario: /^codex-(fresh|existing|uninstall)$/,
    path: /^cli-calls\.log$/,
    reason: 'Install verification lists only claude-mem\'s own marketplace, as JSON (`codex plugin list --marketplace claude-mem-local --json`, #7043).',
  },
  {
    scenario: /^antigravity-(fresh|existing|reinstall)$/,
    path: /^home\/(\.gemini\/config\/(hooks\.json|mcp_config\.json|plugins\/claude-mem\/.*)|\.gemini\/antigravity\/mcp_config\.json|\.gemini\/GEMINI\.md|\.agents\/rules\/claude-mem-context\.md)$/,
    reason: 'agy gets claude-mem as a native plugin in ~/.gemini/config/plugins/claude-mem (manifest, hooks.json, mcp_config.json, static rules and mem-search skill) instead of the standalone hooks.json, MCP registrations and GEMINI.md/rules context blocks (#7262). Its hooks have no PreToolUse, whose "allow" auto-approved every tool call, and PreInvocation runs session-init (#5078). Handlers in the user\'s hooks.json that are not generated worker routes stay (#7262).',
  },
  {
    scenario: /^antigravity-uninstall$/,
    path: /^home\/\.gemini\/config\/plugins\/$/,
    reason: 'Uninstall removes the claude-mem plugin folder (#7262) but leaves agy\'s own plugins folder, as main\'s uninstall does.',
  },
  {
    scenario: /^dsh-(fresh|uninstall)$/,
    path: /^(data|home\/\.claude-mem)\/transcript-watch\.json$/,
    reason: 'The transcript-watch config resolves under CLAUDE_MEM_DATA_DIR, not the home install\'s ~/.claude-mem, when a custom data dir is set (#5070).',
  },
  {
    scenario: /^mcp-(fresh|existing)$/,
    path: /^home\/(\.copilot\/mcp-config\.json|\.github\/copilot\/mcp\.json)$/,
    reason: 'Copilot CLI loads user-level MCP servers from mcpServers in ~/.copilot/mcp-config.json (or $COPILOT_HOME), not ~/.github/copilot/mcp.json (#5305), and the entry names `type: "local"` and `tools: ["*"]` (#6286).',
  },
  {
    scenario: /^windsurf-(fresh|existing|reinstall|uninstall)$/,
    path: /^data\/windsurf-projects\.json$/,
    reason: 'The Windsurf project registry is written atomically through writeJsonFileAtomic, which ends the file with a newline (#5542).',
  },
];

export function deviationReasonFor(scenario: string, path: string): string | null {
  return GOLDEN_DEVIATION_REASONS.find((entry) => entry.scenario.test(scenario) && entry.path.test(path))?.reason ?? null;
}
