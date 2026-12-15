import { createHash } from 'crypto';
import { homedir } from 'os';
import { isAbsolute } from 'path';
import type { NormalizedHookInput, PlatformAdapter } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';
import { contentToText, findLastJsonlEntryBackward, synthesizeAntigravityToolDescription } from '../../shared/transcript-parser.js';
import { normalizeMemoryMcpToolName } from './memory-mcp-tool-name.js';
import { stripSystemReminderBlocks } from '../../utils/tag-stripping.js';
import { sessionMarkerFiles } from '../../shared/session-marker-files.js';
import { logger } from '../../utils/logger.js';
import { expandHomeDirectory, extractFilePaths } from './codex-file-context.js';

// `agy` wraps the real user message in <USER_REQUEST>...</USER_REQUEST> and
// appends injected <ADDITIONAL_METADATA> (local time) and <USER_SETTINGS_CHANGE>
// (model switches) blocks. Keep only the genuine request text.
function unwrapAgyUserInput(text: string): string {
  // Only the outer envelope belongs to the host. A request quoted inside
  // private content must never lose its enclosing privacy tags.
  const privateInput = /<private\b/i.test(text);
  const stripped = text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
    .trim();
  const request = /^<USER_REQUEST>([\s\S]*)<\/USER_REQUEST>$/.exec(stripped)?.[1].trim() ?? stripped;
  return privateInput && !/<private\b/i.test(request) ? text.trim() : request;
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

// Lazy MCP calls arrive as the built-in `call_mcp_tool`, with args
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

// Keep arguments paired with the operation that produced them. In particular,
// a grep of a memory directory has a query even when it names no regular file.
function previousOperations(toolCalls: unknown, cwd: string, home: string) {
  const operations: NonNullable<NormalizedHookInput['toolOperations']> = [];
  const paths = new Set<string>();
  for (const call of Array.isArray(toolCalls) ? toolCalls : []) {
    const args = call?.args;
    if (call?.name === 'read_file' || call?.name === 'view_file') {
      const raw = unwrapArgString(args?.Path ?? args?.file_path ?? args?.path);
      if (!raw || /<private\b/i.test(raw)) continue;
      const filePath = expandHomeDirectory(raw, home);
      paths.add(filePath);
      operations.push({ toolName: 'Read', toolInput: { file_path: filePath } });
    } else if (call?.name === 'run_command') {
      const command = unwrapArgString(args?.CommandLine ?? args?.command);
      if (!command || /<private\b/i.test(command)) continue;
      const filePaths = extractFilePaths('Bash', { command }, cwd, home);
      filePaths.forEach(file => paths.add(file));
      operations.push({ toolName: 'Bash', toolInput: { command, filePaths } });
    }
  }
  return { operations, filePaths: [...paths] };
}

export interface AntigravityTurnState {
  isNewUserTurn: boolean;
  filePaths: string[];
  operations?: NormalizedHookInput['toolOperations'];
}

const NOT_A_NEW_TURN: AntigravityTurnState = { isNewUserTurn: false, filePaths: [] };

function stepIndex(node: { step_index?: number }) {
  const index = node.step_index;
  return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? index : undefined;
}

// All three consumers must reach the same USER_INPUT before using anything
// from the tail. A missing boundary (including a truncated transcript) or a
// different live prompt makes that tail inconclusive.
function currentTurn(transcriptPath: string, livePrompt?: string, forStop = false) {
  let count = 0;
  let latest: { step_index?: number; content?: unknown; tool_calls?: unknown } | undefined;
  let previousStep: number | undefined;
  let text = '';
  let fallback = '';
  let model: string | undefined;
  return findLastJsonlEntryBackward(transcriptPath, (node, userOffset) => {
    if (node.type === 'USER_INPUT') {
      const user = unwrapAgyUserInput(contentToText(node.content) ?? '');
      if (!user || (livePrompt && livePrompt !== user)) return null;
      return { user, userOffset, userStep: stepIndex(node), count, latest, previousStep, text: text || fallback, model };
    }
    if (node.type !== 'PLANNER_RESPONSE') return undefined;
    count++;
    if (count === 1) latest = node;
    if (count === 2) previousStep = stepIndex(node);
    if (forStop) {
      if (!model && typeof node.model === 'string') model = node.model;
      text ||= stripSystemReminderBlocks(contentToText(node.content) ?? '').trim();
      if (!text && Array.isArray(node.tool_calls)) fallback ||= synthesizeAntigravityToolDescription(node.tool_calls);
    }
    return undefined;
  });
}

// Without an indexed boundary, pair the live Pre/Post hooks at the same
// USER_INPUT byte position. agy runs one model call at a time per
// conversation, so each conversation holds one pairing file: PreInvocation
// overwrites it, PostInvocation takes it, and Stop removes it. An interrupted
// call therefore leaves nothing behind past its turn. The file holds only the
// pairing position and is named by the conversation id. Taking it before
// handoff is atomic across hook processes. A missing or different pairing, or
// an I/O failure, skips capture. There is no retry path.
const liveInvocations = sessionMarkerFiles('antigravity-invocation', 'antigravity');
function invocationPairing(path: string, userOffset: number, invocation: number) {
  return JSON.stringify([path, userOffset, invocation]);
}

// The USER_INPUT position of the last turn Stop summarized, one file per
// conversation. A repeated prompt ("continue") whose new USER_INPUT has not
// flushed matches the previous turn's USER_INPUT; this keeps Stop from
// summarizing that previous reply a second time. agy fires Stop once per
// turn, so a plain read-then-write is enough here.
const summarizedTurns = sessionMarkerFiles('antigravity-stop', 'antigravity');

// Only hosts without invocationNum need the transcript to classify a turn.
// A continuation can use operations only from its immediate predecessor.
export function inspectAntigravityTurn(
  transcriptPath: string | undefined,
  cwd: string,
  homeDirectory: string = homedir(),
  input?: NormalizedHookInput,
): AntigravityTurnState {
  if (!transcriptPath) return NOT_A_NEW_TURN;
  const { initialNumSteps, prompt, invocationNum, sessionId } = input ?? {};
  try {
    const turn = currentTurn(transcriptPath, prompt);
    if (!turn) return NOT_A_NEW_TURN;
    if (sessionId && invocationNum !== undefined && !initialNumSteps) {
      if (turn.count === invocationNum && prompt && !/<private\b/i.test(turn.user)) {
        liveInvocations.mark(sessionId, invocationPairing(transcriptPath, turn.userOffset, invocationNum));
      } else liveInvocations.clear(sessionId);
    }
    if (!turn.latest) return { isNewUserTurn: true, filePaths: [] };
    if (input && !prompt) return NOT_A_NEW_TURN;
    if (/<private\b/i.test(turn.user) || (invocationNum !== undefined && turn.count !== invocationNum)
        || (initialNumSteps && (stepIndex(turn.latest) ?? -1) >= initialNumSteps)) return NOT_A_NEW_TURN;
    return { isNewUserTurn: false, ...previousOperations(turn.latest.tool_calls, cwd, homeDirectory) };
  } catch (error) {
    logger.warn('HOOK', 'antigravity: transcript unreadable, skipping turn inspection', {
      transcriptPath, error: error instanceof Error ? error.message : String(error),
    });
    return NOT_A_NEW_TURN;
  }
}

function transcriptUserInput(transcriptPath?: string): string | undefined {
  if (!transcriptPath) return undefined;
  try {
    return findLastJsonlEntryBackward(transcriptPath, node => {
      if (node.type === 'PLANNER_RESPONSE') return null;
      if (node.type === 'USER_INPUT') return unwrapAgyUserInput(contentToText(node.content) ?? '');
      return undefined;
    }) || undefined;
  } catch {
    return undefined;
  }
}

function antigravityInvocationResponse(
  sessionId: string, transcriptPath?: string, initialNumSteps?: number, invocationNum?: number, livePrompt?: string,
) {
  if (!transcriptPath) return;
  const turn = currentTurn(transcriptPath, livePrompt);
  if (!turn || !sessionId) return;
  // Consume even if Post supplies an index that Pre omitted, or the reply
  // has not flushed. A later hook may never spend this call's marker.
  const pairing = liveInvocations.read(sessionId);
  const paired = liveInvocations.take(sessionId) && invocationNum !== undefined
    && pairing === invocationPairing(transcriptPath, turn.userOffset, invocationNum);
  if (!turn.latest || (!initialNumSteps && !paired)) return;
  // A positive boundary must isolate exactly one new response. With no
  // usable boundary the zero-based invocation requires an exact planner
  // count, including tool-only steps. Never retry a lagging previous reply.
  const step = stepIndex(turn.latest);
  if (initialNumSteps) {
    if (step === undefined || step < initialNumSteps) return;
    const preceding = turn.count > 1 ? turn.previousStep : turn.userStep;
    if (preceding !== undefined && preceding >= initialNumSteps) return;
    if (preceding === undefined && step !== initialNumSteps) return;
  }
  if (invocationNum !== undefined && turn.count !== invocationNum + 1) return;
  const response = contentToText(turn.latest.content);
  if (!response?.trim()) return;
  // Only transcript evidence names the response, never mutable hook counters.
  const key = step ?? createHash('sha256')
    .update(JSON.stringify([turn.userOffset, turn.userStep, turn.user, turn.count, response])).digest('hex');
  return { response, key, user: turn.user };
}

export function antigravityStopTurn(transcriptPath: string, prompt: string | undefined, sessionId: string) {
  const turn = prompt ? currentTurn(transcriptPath, prompt, true) : undefined;
  if (!turn || turn.count < 1) return { text: '', model: undefined };
  const position = JSON.stringify([transcriptPath, turn.userOffset]);
  if (summarizedTurns.read(sessionId) === position) return { text: '', model: undefined };
  summarizedTurns.mark(sessionId, position);
  return { text: turn.text, model: turn.model };
}

export function resolveAntigravityPreInvocation(
  input: NormalizedHookInput,
  homeDirectory: string = homedir(),
): NormalizedHookInput {
  const turn = input.invocationNum === 0 && input.initialNumSteps ? NOT_A_NEW_TURN : inspectAntigravityTurn(
    input.transcriptPath, input.cwd, homeDirectory, input,
  );
  if (input.invocationNum === 0 || (input.invocationNum === undefined && turn.isNewUserTurn)) {
    return { ...input, submittedPrompt: input.prompt ?? null };
  }
  const first = turn.operations?.[0];
  return {
    ...input,
    submittedPrompt: null,
    toolName: first?.toolName,
    toolOperations: turn.operations,
    toolInput: { ...first?.toolInput, filePaths: turn.filePaths },
    toolResponse: undefined,
    toolUseId: undefined,
  };
}

export const antigravityCliAdapter: PlatformAdapter = {
  normalizeInput(raw, event) {
    const r = (raw ?? {}) as any;

    const cwd = (isValidCwd(r.cwd) && isAbsolute(r.cwd) && !r.cwd.includes('\0') ? r.cwd : undefined)
      ?? (Array.isArray(r.workspacePaths) ? r.workspacePaths[0] : undefined)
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
    const hookEventName = r.hookEventName;
    const invocationNum = typeof r.invocationNum === 'number' ? r.invocationNum : undefined;
    const initialNumSteps = Number.isSafeInteger(r.initialNumSteps) && r.initialNumSteps >= 0 ? r.initialNumSteps : undefined;
    // Older hosts omit the event name. Only the observation route consumes
    // the response, and only PostToolUse has a toolCall.
    const isPostInvocation = !hasToolCall && (hookEventName === 'PostInvocation'
      || (!hookEventName && (!event || event === 'observation') && invocationNum !== undefined && r.terminationReason === undefined));

    let toolName: string | undefined = r.toolCall?.name ?? r.tool_name;
    let toolInput: unknown = r.toolCall?.args ?? r.tool_input;
    const nativeToolName = toolName;
    const mcpCall = unwrapAgyMcpCall(toolName, toolInput);
    if (mcpCall) ({ toolName, toolInput } = mcpCall);
    toolName = normalizeMemoryMcpToolName(toolName);
    toolInput = normalizeAgyToolInput(toolName, toolInput, cwd);
    let toolResponse: unknown = r.tool_response;
    let toolUseId = hasToolCall ? agyToolUseId(r.conversationId, r.stepIdx, r.toolCall?.id) : undefined;

    // The transcript may not have flushed the new user turn yet.
    const livePrompt = (typeof r.lastUserInput === 'string' && unwrapAgyUserInput(r.lastUserInput))
      || (typeof r.prompt === 'string' && unwrapAgyUserInput(r.prompt)) || undefined;
    const needsPrompt = !hasToolCall && event !== 'summarize' && hookEventName !== 'Stop' && r.terminationReason === undefined;
    let prompt = livePrompt;
    // Every Stop ends the turn, whatever its reason, so no pairing outlives it.
    if (sessionId && (hookEventName === 'Stop' || event === 'summarize')) liveInvocations.clear(sessionId);
    if (isPostInvocation) {
      const reply = antigravityInvocationResponse(sessionId, transcriptPath, initialNumSteps, invocationNum, livePrompt);
      prompt ??= reply?.user;
      toolName = reply ? 'AntigravityProvider' : undefined;
      toolInput = { prompt: prompt ?? 'User Query' };
      toolResponse = reply ? { response: reply.response } : undefined;
      if (reply && sessionId) toolUseId = `${sessionId}-assistant-${reply.key}`;
    } else if (needsPrompt && !invocationNum) {
      prompt ??= transcriptUserInput(transcriptPath);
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
      invocationNum,
      initialNumSteps,
      terminationReason: r.terminationReason,
      continuationActive: r.continuationActive,
      hookEventName,
      ...(nativeToolName && nativeToolName !== toolName ? { nativeToolName } : {}),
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
  // Use the CLI route even on early exits and on hosts without hookEventName.
  formatOutput(result, event = result?.hookSpecificOutput?.hookEventName) {
    if (event === 'summarize' || event === 'Stop') return { decision: '' };
    if (event === 'observation' || event === 'PostToolUse' || event === 'PostInvocation') return {};
    const r = result ?? {};

    if (r.continue === false || r.decision === 'block') {
      if (event && event !== 'PreToolUse') return {};
      return { decision: 'deny', reason: r.reason ?? 'Denied by hook' };
    }

    // Context injection (SessionStart / PreInvocation) surfaces as additionalContext /
    // systemMessage on the result. Antigravity injects it via injectSteps.
    const additionalContext = r.hookSpecificOutput?.additionalContext ?? r.systemMessage;
    if (additionalContext) {
      const ansiRegex = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;
      const cleanMessage = (additionalContext as string).replace(ansiRegex, '');
      return { injectSteps: [{ systemMessage: { systemMessage: cleanMessage } }] };
    }

    return {};
  }
};
