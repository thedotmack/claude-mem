import { homedir } from 'os';
import type { NormalizedHookInput, PlatformAdapter } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';
import { contentToText, extractLastMessage, findLastJsonlEntryBackward } from '../../shared/transcript-parser.js';
import { logger } from '../../utils/logger.js';
import { expandHomeDirectory, extractFilePaths } from './codex-file-context.js';

// `agy` wraps the real user message in <USER_REQUEST>...</USER_REQUEST> and
// appends injected <ADDITIONAL_METADATA> (local time) and <USER_SETTINGS_CHANGE>
// (model switches) blocks. Keep only the genuine request text.
function unwrapAgyUserInput(text: string): string {
  const match = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (match) return match[1].trim();
  return text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
    .trim();
}

// Antigravity transcript tool_calls encode string args as JSON-quoted literals
// (e.g. `"\"/path/to/file\""`), whereas hook stdin passes plain strings.
function unwrapArgString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed.trim() || undefined;
    } catch {
      return trimmed.slice(1, -1).trim() || undefined;
    }
  }
  return trimmed;
}

function normalizeAgyToolInput(toolName: string | undefined, toolInput: unknown, cwd: string): unknown {
  if (!toolName || !toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) {
    return toolInput;
  }
  const input = toolInput as Record<string, unknown>;
  if (toolName === 'read_file' || toolName === 'view_file' || toolName === 'edit_file' || toolName === 'write_file') {
    const filePath = unwrapArgString(input.file_path ?? input.Path ?? input.path);
    if (filePath && input.file_path !== filePath) {
      return { ...input, file_path: filePath };
    }
    return input;
  }
  if (toolName === 'run_command') {
    const command = unwrapArgString(input.command ?? input.CommandLine);
    if (!command) return input;
    const filePaths = extractFilePaths('Bash', { command }, cwd);
    return {
      ...input,
      command,
      ...(filePaths.length > 0 ? { filePaths } : {}),
    };
  }
  return input;
}

// agy reports every MCP call as one built-in tool, `call_mcp_tool`, with args
// { ServerName, ToolName, Arguments } (captured from agy 1.4.9, #5093). Name it
// the way Claude Code and Codex name MCP tools, mcp__<server>__<tool>, with the
// tool's own arguments, so the work-state, memory-retrieval and save_memory
// handling all see the tool that really ran. Any other shape is kept as sent.
function unwrapAgyMcpCall(toolName: string | undefined, toolInput: unknown): { toolName: string; toolInput: unknown } | null {
  if (toolName !== 'call_mcp_tool' || !toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) return null;
  const { ServerName: server, ToolName: tool, Arguments: args } = toolInput as Record<string, unknown>;
  if (typeof server !== 'string' || !server.trim() || typeof tool !== 'string' || !tool.trim()) return null;
  return { toolName: `mcp__${server.trim()}__${tool.trim()}`, toolInput: args ?? {} };
}

// agy 1.4.9 sends no tool-call id; stepIdx is shared by a step's PreToolUse and
// PostToolUse and keeps counting across the turns of a conversation, so
// conversation + step names one tool call: a replayed hook updates the same
// tool_uses row instead of being skipped for lack of an id. agy 1.5+ also sends
// `toolCall.id`, used as a fallback when stepIdx is absent.
function agyToolUseId(conversationId: unknown, stepIdx: unknown, toolCallId?: unknown): string | undefined {
  if (typeof conversationId !== 'string' || !conversationId) return undefined;
  if (typeof stepIdx === 'number' && Number.isInteger(stepIdx) && stepIdx >= 0) {
    return `${conversationId}-step-${stepIdx}`;
  }
  if (typeof toolCallId === 'string' && toolCallId.trim()) {
    return `${conversationId}-${toolCallId.trim()}`;
  }
  return undefined;
}

function hasNonEmptyToolResult(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  return true;
}

// Files named by the tool calls of an agy transcript PLANNER_RESPONSE that
// read them (read_file / view_file, and read commands in run_command).
function filePathsReadByToolCalls(toolCalls: unknown, cwd: string, homeDirectory: string): string[] {
  const filePaths: string[] = [];
  const seen = new Set<string>();
  const add = (filePath: string) => {
    if (seen.has(filePath)) return;
    seen.add(filePath);
    filePaths.push(filePath);
  };
  for (const call of Array.isArray(toolCalls) ? toolCalls : []) {
    const callName = typeof call?.name === 'string' ? call.name : '';
    const args = (call?.args && typeof call.args === 'object') ? call.args as Record<string, unknown> : {};
    if (callName === 'read_file' || callName === 'view_file') {
      const filePath = unwrapArgString(args.Path ?? args.file_path ?? args.path);
      if (filePath) add(expandHomeDirectory(filePath, homeDirectory));
    } else if (callName === 'run_command') {
      const command = unwrapArgString(args.CommandLine ?? args.command);
      if (command) extractFilePaths('Bash', { command }, cwd, homeDirectory).forEach(add);
    }
  }
  return filePaths;
}

export interface AntigravityTurnState {
  /** True only when the newest conversational node is the user's USER_INPUT. */
  isNewUserTurn: boolean;
  /** Files read by the tool calls of the newest PLANNER_RESPONSE. */
  filePaths: string[];
}

const NOT_A_NEW_TURN: AntigravityTurnState = { isNewUserTurn: false, filePaths: [] };

// agy fires PreInvocation before EVERY model call of a turn, so it can't be
// read as a prompt submit. The newest USER_INPUT or PLANNER_RESPONSE node in
// the transcript tells the calls apart:
//   - USER_INPUT: the model hasn't answered yet, so this is the turn's first
//     call and the prompt is recorded once.
//   - PLANNER_RESPONSE: a follow-up call after a tool step; the files that
//     step read get their file-context.
// The scan reads backward in chunks and stops at that node. Anything that
// can't positively identify a new turn (no transcript, unreadable, no node)
// counts as a follow-up, so a broken transcript can't bring back one prompt
// row per model call (#5078).
export function inspectAntigravityTurn(
  transcriptPath: string | undefined,
  cwd: string,
  homeDirectory: string = homedir(),
): AntigravityTurnState {
  if (!transcriptPath) return NOT_A_NEW_TURN;
  try {
    return findLastJsonlEntryBackward<AntigravityTurnState>(transcriptPath, (node) => {
      if (node?.type === 'USER_INPUT') return { isNewUserTurn: true, filePaths: [] };
      if (node?.type === 'PLANNER_RESPONSE') {
        return { isNewUserTurn: false, filePaths: filePathsReadByToolCalls(node.tool_calls, cwd, homeDirectory) };
      }
      return undefined;
    }) ?? NOT_A_NEW_TURN;
  } catch (error) {
    logger.warn('HOOK', 'antigravity: transcript unreadable, not recording a prompt for this model call', {
      transcriptPath,
      error: error instanceof Error ? error.message : String(error),
    });
    return NOT_A_NEW_TURN;
  }
}

// agy fires PostInvocation after EVERY model call of a turn, including the
// steps that only call tools. What the call said is the text of the newest
// PLANNER_RESPONSE, read only back to the newest USER_INPUT: a tool-only step
// has no text, and an older turn's reply is not this call's, so both give ''
// (#5665).
function antigravityInvocationResponse(transcriptPath: string | undefined): string {
  if (!transcriptPath) return '';
  const text = findLastJsonlEntryBackward<string>(transcriptPath, (node) => {
    if (node?.type === 'USER_INPUT') return '';
    if (node?.type === 'PLANNER_RESPONSE') return contentToText(node.content) ?? '';
    return undefined;
  });
  return text?.trim() ? text : '';
}

// Session-init input for an agy PreInvocation. A new user turn keeps the
// prompt (as `submittedPrompt`); a follow-up call gets `submittedPrompt: null`,
// session-init's "not a user turn", plus the files its tool step read.
export function resolveAntigravityPreInvocation(
  input: NormalizedHookInput,
  homeDirectory: string = homedir(),
): NormalizedHookInput {
  const { isNewUserTurn, filePaths } = inspectAntigravityTurn(input.transcriptPath, input.cwd, homeDirectory);
  if (isNewUserTurn) {
    return input.prompt === undefined ? input : { ...input, submittedPrompt: input.prompt };
  }
  return {
    ...input,
    submittedPrompt: null,
    toolInput: { prompt: input.prompt ?? 'User Query', filePaths },
  };
}

// Antigravity's hook stdin is camelCase protojson with NO explicit event-name
// field (issue #4057). The event is encoded by which hook fired (the CLI arg in
// hooks.json → internal handler), and the payload key shape tells the events
// apart:
//   - SessionStart   : { conversationId, workspacePaths, transcriptPath,
//                        artifactDirectoryPath, modelName }
//   - PostToolUse    : { ..., toolCall, error?, result? }   (agy 1.5+ adds result & toolCall.id)
//   - Pre/PostInvocation : { ..., invocationNum, initialNumSteps } (no toolCall)
//   - Stop           : { ..., terminationReason }
// PreToolUse is never registered (#5078), so a toolCall payload is a PostToolUse.

export const antigravityCliAdapter: PlatformAdapter = {
  normalizeInput(raw) {
    const r = (raw ?? {}) as any;

    const cwd = r.workspacePaths?.[0]
      ?? r.cwd
      ?? process.env.GEMINI_CWD
      ?? process.env.GEMINI_PROJECT_DIR
      ?? process.env.CLAUDE_PROJECT_DIR
      ?? process.cwd();
    if (!isValidCwd(cwd)) {
      throw new AdapterRejectedInput('invalid_cwd');
    }

    const sessionId = r.conversationId
      ?? r.session_id
      ?? process.env.GEMINI_SESSION_ID
      ?? undefined;

    const transcriptPath = r.transcriptPath ?? r.transcript_path;

    const hasToolCall = Boolean(r.toolCall);
    // Pre/PostInvocation payloads are identical; both carry invocationNum and no
    // toolCall.
    const isInvocationEvent = 'invocationNum' in r && !hasToolCall;

    let toolName: string | undefined = r.toolCall?.name ?? r.tool_name;
    let toolInput: unknown = r.toolCall?.args ?? r.tool_input;
    const mcpCall = unwrapAgyMcpCall(toolName, toolInput);
    if (mcpCall) ({ toolName, toolInput } = mcpCall);
    toolInput = normalizeAgyToolInput(toolName, toolInput, cwd);
    let toolResponse: unknown = r.tool_response;
    const toolUseId = hasToolCall ? agyToolUseId(r.conversationId, r.stepIdx, r.toolCall?.id) : undefined;

    // Antigravity puts the user's prompt in the transcript's USER_INPUT node
    // (and may also include `lastUserInput` on stdin). Pull it (unwrapped) for
    // session-init and invocation observations.
    const transcriptPrompt = transcriptPath
      ? unwrapAgyUserInput(extractLastMessage(transcriptPath, 'user'))
      : '';
    const lastUserInputPrompt = typeof r.lastUserInput === 'string' && r.lastUserInput.trim()
      ? unwrapAgyUserInput(r.lastUserInput)
      : '';
    const prompt: string | undefined = r.prompt ?? (transcriptPrompt || lastUserInputPrompt || undefined);

    if (isInvocationEvent) {
      // PreInvocation routes to session-init, which works out whether this
      // model call starts a user turn (resolveAntigravityPreInvocation, run
      // only there); PostInvocation routes to observation and records what
      // this model call said. A call with nothing to say has no toolName, so
      // the observation handler records nothing for it.
      const response = antigravityInvocationResponse(transcriptPath);
      toolName = response ? 'AntigravityProvider' : undefined;
      toolInput = { prompt: prompt ?? 'User Query' };
      toolResponse = response ? { response } : undefined;
    }

    if (hasToolCall && toolName && toolResponse === undefined) {
      // PostToolUse, the only tool event claude-mem registers (#5078).
      // agy 1.4.9 omits `result` and only populates `error` on tool failures;
      // agy 1.5+ sends `result` (including non-zero shell exits where `error`
      // is empty). Preserve `result` when non-empty and fall back to
      // `{ status: 'completed' }` when neither error nor output is present.
      const hasError = typeof r.error === 'string' && r.error.length > 0;
      const hasResult = hasNonEmptyToolResult(r.result);
      if (hasError) {
        toolResponse = hasResult
          ? { is_error: true, error: r.error, result: r.result }
          : { is_error: true, error: r.error };
      } else if (hasResult) {
        toolResponse = r.result;
      } else {
        toolResponse = { status: 'completed' };
      }
    }

    return {
      sessionId,
      cwd,
      prompt,
      // Only the prompt carried by this particular completed tool event
      // can authorize reading its output. A transcript tail may already
      // describe another request by the time a delayed hook runs.
      ...(hasToolCall ? {submittedPrompt: hasNonEmptyToolResult(r.result ?? r.tool_response)
        ? lastUserInputPrompt || (typeof r.prompt === 'string' ? r.prompt : null) : null} : {}),
      toolName,
      toolInput,
      toolResponse,
      toolUseId,
      transcriptPath,
    };
  },

  // Antigravity deserializes hook stdout with strict protojson: unknown fields
  // (continue / suppressOutput / systemMessage / hookSpecificOutput) make it
  // discard the whole payload (issue #4057). Emit ONLY fields agy understands:
  //   - SessionStart   → { "injectSteps": [ ... ] } (startup context injection, issue #4911)
  //   - PreInvocation  → { "injectSteps": [ ... ] } (file-context for files the
  //                       previous tool step read, or semantic context on a new
  //                       turn when CLAUDE_MEM_SEMANTIC_INJECT is on; else {})
  //   - PostToolUse / PostInvocation / Stop → {}
  formatOutput(result) {
    const r = result ?? {};

    if (r.continue === false || r.decision === 'block') {
      return { decision: 'deny', reason: r.reason ?? 'Denied by hook' };
    }

    // Context injection (SessionStart / PreInvocation) surfaces as additionalContext /
    // systemMessage on the result. Antigravity injects it via injectSteps.
    const additionalContext = r.hookSpecificOutput?.additionalContext ?? r.systemMessage;
    if (additionalContext) {
      const ansiRegex = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;
      const cleanMessage = (additionalContext as string).replace(ansiRegex, '');
      return { injectSteps: [{ ephemeralMessage: cleanMessage }] };
    }

    return {};
  }
};
