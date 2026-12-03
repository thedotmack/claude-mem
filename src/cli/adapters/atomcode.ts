import type { HookResult, NormalizedHookInput, PlatformAdapter } from '../types.js';
import { claudeCodeAdapter } from './claude-code.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

// AtomCode sends Claude Code field names (session_id, hook_event_name, cwd,
// tool_name, tool_input, tool_response, transcript_path) but snake_case tool
// names of its own. Capture keys on the Claude Code names, so only tools with a
// direct counterpart are mapped; the rest (`task`, `skill`, `ls`, `apply_patch`,
// `mcp__<server>__<tool>`) pass through unchanged.
const ATOMCODE_TOOL_NAMES: Record<string, string> = {
  bash: 'Bash',
  read_file: 'Read',
  write_file: 'Write',
  edit_file: 'Edit',
  grep: 'Grep',
  glob: 'Glob',
  web_search: 'WebSearch',
  web_fetch: 'WebFetch',
};

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit']);

// AtomCode's file tools take `file_path` already; only a payload that names
// `path` instead needs the rename.
function withFilePath(toolName: string | undefined, toolInput: unknown): unknown {
  if (!toolName || !FILE_TOOLS.has(toolName)) return toolInput;
  if (!toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) return toolInput;
  const record = toolInput as Record<string, unknown>;
  if (stringOrUndefined(record.file_path) || !stringOrUndefined(record.path)) return toolInput;
  return { ...record, file_path: record.path };
}

// AtomCode's hook config is its own `hooks.json` shape, but the payload it
// sends and the `hookSpecificOutput` envelope it accepts are Claude Code's
// (docs/hooks.md: "the CC shape" is accepted on stdout), so the Claude Code
// adapter does the rest of the mapping, PostToolUseFailure included.
export const atomcodeAdapter: PlatformAdapter = {
  normalizeInput(raw): NormalizedHookInput {
    const r = (raw ?? {}) as Record<string, unknown>;
    // A CLAUDE_PROJECT_DIR inherited from the shell that started AtomCode names
    // another project, so it must not replace this cwd.
    const cwd = stringOrUndefined(r.cwd) ?? process.cwd();
    if (!isValidCwd(cwd)) {
      throw new AdapterRejectedInput('invalid_cwd');
    }
    const rawToolName = stringOrUndefined(r.tool_name);
    const mapped = rawToolName && Object.hasOwn(ATOMCODE_TOOL_NAMES, rawToolName)
      ? ATOMCODE_TOOL_NAMES[rawToolName]
      : undefined;
    const toolName = mapped ?? rawToolName;
    const input = claudeCodeAdapter.normalizeInput({
      ...r,
      cwd,
      tool_name: toolName,
      tool_input: withFilePath(toolName, r.tool_input),
    });
    if (!stringOrUndefined(input.sessionId)) {
      throw new AdapterRejectedInput('missing_session_id');
    }
    return {
      ...input,
      cwd,
      nativeToolName: mapped ? rawToolName : undefined,
    };
  },

  // AtomCode reads `hookSpecificOutput.additionalContext`, the Claude Code envelope.
  formatOutput(result: HookResult): unknown {
    return claudeCodeAdapter.formatOutput(result);
  },
};
