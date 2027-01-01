// CLAUDE_MEM_SKIP_TOOLS matching, shared by every capture path so the setting
// means the same thing whichever runtime the user picked:
//   - the worker ingest path (src/services/worker/http/shared.ts), and
//   - the hook handlers' server-runtime branches (observation.ts, file-edit.ts),
//     which send events straight to the server and never pass through worker
//     ingest.
//
// Matching is case-insensitive, because hosts spell the same tool differently
// and adapters rename some (OpenCode's `read` arrives as `Read`). A user's
// `read` or `Read` entry keeps matching either way.
//
// settings.json is hand-editable JSON and SettingsDefaultsManager passes a
// non-string value through untouched, so the list can also arrive as a JSON
// array (`["Read", "Bash"]`) — the natural spelling of a list setting. That
// form means the same list and is honoured. Any other type is a typo: it
// skips nothing rather than throwing on every capture, which would silently
// discard memory events until the setting is fixed.

export function isToolSkipped(toolName: string, skipToolsSetting: unknown, nativeToolName?: string): boolean {
  if (typeof toolName !== 'string') return false;
  const entries = typeof skipToolsSetting === 'string'
    ? skipToolsSetting.split(',')
    : Array.isArray(skipToolsSetting)
      ? skipToolsSetting.flatMap(entry => typeof entry === 'string' ? entry.split(',') : [])
      : [];
  const skipTools = new Set(
    entries.map(tool => tool.trim().toLowerCase()).filter(Boolean)
  );
  if (skipTools.has(toolName.toLowerCase())) return true;
  // Match the host's actual name after an adapter renames it for evidence.
  // Qualified MCP exclusions keep their server scope: a native name that
  // happens to look qualified must not match a different server's tool.
  const nativeName = typeof nativeToolName === 'string' ? nativeToolName.toLowerCase() : undefined;
  return !!nativeName && !nativeName.startsWith('mcp__') && skipTools.has(nativeName);
}

// Kimi Code's bookkeeping tools (its todo list, background-task polling and
// cron scheduling) carry no project knowledge. Several share a name with a
// Claude Code tool, so they are skipped for Kimi sessions only, not through
// the global CLAUDE_MEM_SKIP_TOOLS default.
const KIMI_BOOKKEEPING_TOOLS = new Set([
  'SetTodoList',
  'TodoList',
  'TaskList',
  'TaskOutput',
  'TaskStop',
  'CronCreate',
  'CronList',
  'CronDelete',
]);

export function isHostBookkeepingTool(toolName: string, platformSource: string): boolean {
  return platformSource === 'kimi' && KIMI_BOOKKEEPING_TOOLS.has(toolName);
}
