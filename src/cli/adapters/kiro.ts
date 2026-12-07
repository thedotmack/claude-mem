import type { HookResult, NormalizedHookInput, PlatformAdapter } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

// Kiro IDE sends its internal snake_case tool ids (tests/fixtures/hosts/kiro-hooks.json).
// Capture keys on the Claude Code names, so only tools with a direct Claude Code
// counterpart are mapped; the rest (and `mcp_<server>_<tool>`) pass through.
// `execute_pwsh` is PowerShell, not Bash.
const KIRO_TOOL_NAMES: Record<string, string> = {
  read_file: 'Read',
  fs_write: 'Write',
  str_replace: 'Edit',
  execute_bash: 'Bash',
  grep_search: 'Grep',
  file_search: 'Glob',
  web_fetch: 'WebFetch',
  remote_web_search: 'WebSearch',
};

// Only decode the installed server's prefix, not arbitrary MCP server names:
// underscores can be part of both server names and tool names.
const MEMORY_MCP_PREFIX = 'mcp_claude-mem_';

// Claude Code field names that file paths, edit line anchors and deliverables
// read, added next to Kiro's own fields (same idea as pi-extension/index.ts).
const KIRO_FILE_FIELDS: Record<string, Array<[kiro: string, claude: string]>> = {
  read_file: [['path', 'file_path']],
  fs_write: [['path', 'file_path'], ['text', 'content']],
  str_replace: [['path', 'file_path'], ['oldStr', 'old_string'], ['newStr', 'new_string']],
};

function normalizeToolInput(rawToolName: string | undefined, toolInput: unknown): unknown {
  if (!rawToolName || !Object.hasOwn(KIRO_FILE_FIELDS, rawToolName)) return toolInput;
  if (!toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) return toolInput;
  const input: Record<string, unknown> = { ...toolInput };
  for (const [kiroField, claudeField] of KIRO_FILE_FIELDS[rawToolName]) {
    if (typeof input[kiroField] === 'string' && input[claudeField] === undefined) {
      input[claudeField] = input[kiroField];
    }
  }
  return input;
}

export const kiroAdapter: PlatformAdapter = {
  normalizeInput(raw): NormalizedHookInput {
    const r = (raw ?? {}) as Record<string, unknown>;
    // Kiro sends the workspace root as `cwd`; a present but unusable value is rejected.
    const cwd = stringOrUndefined(r.cwd) ?? r.cwd ?? process.cwd();
    if (!isValidCwd(cwd)) {
      throw new AdapterRejectedInput('invalid_cwd');
    }
    const sessionId = stringOrUndefined(r.session_id);
    if (!sessionId) {
      throw new AdapterRejectedInput('missing_session_id');
    }
    const rawToolName = stringOrUndefined(r.tool_name);
    const toolName = rawToolName?.startsWith(MEMORY_MCP_PREFIX) && rawToolName.length > MEMORY_MCP_PREFIX.length
      ? `mcp__claude-mem__${rawToolName.slice(MEMORY_MCP_PREFIX.length)}`
      : rawToolName && Object.hasOwn(KIRO_TOOL_NAMES, rawToolName) ? KIRO_TOOL_NAMES[rawToolName] : rawToolName;
    return {
      sessionId,
      cwd,
      prompt: stringOrUndefined(r.prompt),
      toolName,
      nativeToolName: toolName !== rawToolName ? rawToolName : undefined,
      toolInput: normalizeToolInput(rawToolName, r.tool_input),
      // A plain string on Kiro; kept as is.
      toolResponse: r.tool_response,
      // Kiro sends no tool_use_id, so toolUseId stays undefined.
      reason: stringOrUndefined(r.reason),
      hookEventName: stringOrUndefined(r.hook_event_name),
    };
  },

  formatOutput(result: HookResult): unknown {
    // Kiro adds plain stdout to the model context (SessionStart, UserPromptSubmit);
    // the Claude Code JSON envelope would reach the model as raw JSON.
    const context = result?.hookSpecificOutput?.additionalContext;
    if (typeof context === 'string' && context.length > 0) return context;
    return '';
  },
};
