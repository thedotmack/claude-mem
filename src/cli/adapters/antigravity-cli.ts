import { createHash } from 'crypto';
import { existsSync } from 'fs';
import { homedir } from 'os';
import { basename, dirname, isAbsolute, join } from 'path';
import type { NormalizedHookInput, PlatformAdapter } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';
import { contentToText, findLastJsonlEntryBackward, synthesizeAntigravityToolDescription } from '../../shared/transcript-parser.js';
import { normalizeMemoryMcpToolName } from './memory-mcp-tool-name.js';
import { stripSystemReminderBlocks, stripTags } from '../../utils/tag-stripping.js';
import { getRedactionConfig, redactJsonStrings, redactSensitive } from '../../utils/redaction.js';
import { sessionMarkerFiles } from '../../shared/session-marker-files.js';
import { logger } from '../../utils/logger.js';
import { expandHomeDirectory, extractFilePaths } from './codex-file-context.js';
import { isAntigravityBrainScratchPath } from '../../utils/project-name.js';

export const ANTIGRAVITY_RESULT_MAX_CHARS_DEFAULT = 8_192;
const ANTIGRAVITY_OVERSIZE_MARKER = '\n<elided reason="oversize" />\n';

// Pure UI/progress orchestration tools emitted by Antigravity App/CLI that carry
// no durable engineering knowledge and otherwise flood the observer queue.
const ANTIGRAVITY_UI_NOISE_TOOLS = new Set([
  'update_focus',
  'update_steps',
  'ask_question',
  'list_plugin_accounts',
]);

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** True for Antigravity UI-only orchestration tools that should never become observations. */
export function isAntigravityUiNoiseTool(toolName: string | undefined, toolInput?: unknown): boolean {
  if (!toolName) return false;
  if (ANTIGRAVITY_UI_NOISE_TOOLS.has(toolName)) return true;
  if (toolName === 'manage_task' && toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)) {
    const rec = toolInput as Record<string, unknown>;
    const rawAction = rec.Action ?? rec.action;
    const action = typeof rawAction === 'string' ? rawAction.trim().toLowerCase() : undefined;
    if (action === 'list' || action === 'status') return true;
  }
  return false;
}

/**
 * Newly spawned Antigravity subagents and turns may report `transcript_full.jsonl`
 * before it flushes while the compact sibling `transcript.jsonl` already exists.
 */
export function resolveAntigravityTranscriptPath(transcriptPath: unknown): string | undefined {
  if (typeof transcriptPath !== 'string' || !transcriptPath.trim()) return undefined;
  if (existsSync(transcriptPath)) return transcriptPath;
  if (basename(transcriptPath) === 'transcript_full.jsonl') {
    const compactPath = join(dirname(transcriptPath), 'transcript.jsonl');
    if (existsSync(compactPath)) return compactPath;
  }
  return transcriptPath;
}

/** Distinguish Antigravity App vs CLI vs IDE from transcript or artifact paths. */
export function detectAntigravitySurface(raw: Record<string, unknown>): 'antigravity-app' | 'antigravity-cli' | 'antigravity-ide' | undefined {
  const candidates = [raw.transcriptPath, raw.transcript_path, raw.artifactDirectoryPath, raw.cwd];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate) continue;
    const normalized = candidate.replace(/\\/g, '/').toLowerCase();
    if (normalized.includes('/.gemini/antigravity-cli/')) return 'antigravity-cli';
    if (normalized.includes('/.gemini/antigravity-ide/')) return 'antigravity-ide';
    if (normalized.includes('/.gemini/antigravity/')) return 'antigravity-app';
  }
  return undefined;
}

function configuredResultMaxChars(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) return Math.floor(override);
  const raw = process.env.CLAUDE_MEM_ANTIGRAVITY_RESULT_MAX_CHARS;
  if (raw && /^\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    if (parsed > 0) return parsed;
  }
  return ANTIGRAVITY_RESULT_MAX_CHARS_DEFAULT;
}

function capStringHeadTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const headChars = Math.max(1, Math.floor(maxChars / 2));
  const tailChars = Math.max(1, maxChars - headChars);
  return text.slice(0, headChars) + ANTIGRAVITY_OVERSIZE_MARKER + text.slice(-tailChars);
}

/**
 * Strip `<private>` blocks, redact secrets, and deterministically head/tail cap
 * PostToolUse tool output BEFORE spool or HTTP dispatch so raw credentials and
 * giant tool outputs never persist to disk or flood the observer queue.
 */
export function sanitizeAntigravityToolResult(value: unknown, maxChars?: number): unknown {
  const limit = configuredResultMaxChars(maxChars);
  const redactionConfig = getRedactionConfig();
  if (typeof value === 'string') {
    const tagResult = stripTags(value);
    const hasTags = Object.values(tagResult.counts).some(count => count > 0);
    const cleaned = hasTags ? tagResult.stripped : value;
    const redacted = redactionConfig.enabled ? redactSensitive(cleaned, redactionConfig).redacted : cleaned;
    return capStringHeadTail(redacted, limit);
  }
  if (value !== null && typeof value === 'object') {
    const redacted = redactionConfig.enabled ? redactJsonStrings(value, redactionConfig) : value;
    const serialized = JSON.stringify(redacted);
    if (typeof serialized === 'string') {
      const { stripped, counts } = stripTags(serialized);
      const hasTags = Object.values(counts).some(count => count > 0);
      if (hasTags || serialized.length > limit) {
        return capStringHeadTail(stripped, limit);
      }
    }
    return redacted;
  }
  return value;
}

function buildAntigravityUserMarkdown(cleanMessage: string, event?: string): string {
  const lines = cleanMessage.split('\n').map(line => line.trim()).filter(Boolean);
  const label = event === 'context' || event === 'SessionStart' ? 'CMEM Memory Context' : 'CMEM File Context';
  const headline = lines[0]?.replace(/^#+\s*/, '').slice(0, 120) || 'Recalled relevant project memory';
  return `**${label}** — ${headline} (${lines.length} line${lines.length === 1 ? '' : 's'} loaded)`;
}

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

    const hasWorkspacePaths = Array.isArray(r.workspacePaths) && r.workspacePaths.length > 0;
    const validRawCwd = isValidCwd(r.cwd) && isAbsolute(r.cwd) && !r.cwd.includes('\0') ? r.cwd : undefined;
    const validWorkspacePath = hasWorkspacePaths && isValidCwd(r.workspacePaths[0]) && isAbsolute(r.workspacePaths[0]) && !r.workspacePaths[0].includes('\0')
      ? r.workspacePaths[0]
      : undefined;
    // When a workspace is open, prefer workspacePaths[0] if r.cwd points at Antigravity's
    // per-conversation brain scratch folder so workspace sessions never mis-scope to antigravity-general.
    const cwd = (validRawCwd && !(validWorkspacePath && isAntigravityBrainScratchPath(validRawCwd)) ? validRawCwd : undefined)
      ?? validWorkspacePath
      ?? validRawCwd
      ?? process.env.GEMINI_CWD
      ?? process.env.GEMINI_PROJECT_DIR
      ?? process.env.CLAUDE_PROJECT_DIR
      ?? process.cwd();
    if (!isValidCwd(cwd)) {
      throw new AdapterRejectedInput('invalid_cwd');
    }

    const rawConversationId = stringOrUndefined(r.conversationId)
      ?? stringOrUndefined(r.session_id)
      ?? stringOrUndefined(process.env.GEMINI_SESSION_ID);
    const rootConversationId = stringOrUndefined(r.rootConversationId)
      ?? stringOrUndefined(r.root_conversation_id);
    const isSubagent = Boolean(rootConversationId && rawConversationId && rootConversationId !== rawConversationId);
    const sessionId = (isSubagent ? rootConversationId : (rawConversationId ?? rootConversationId)) as string;
    const agentId = isSubagent ? rawConversationId : undefined;
    const agentType = isSubagent ? 'subagent' : undefined;
    const invocationMarkerId = rawConversationId ?? sessionId;
    const workspaceLess = !hasWorkspacePaths && isAntigravityBrainScratchPath(cwd);
    const detectedSurface = detectAntigravitySurface(r);

    const transcriptPath = resolveAntigravityTranscriptPath(r.transcriptPath ?? r.transcript_path);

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
    const uiNoiseTool = hasToolCall && isAntigravityUiNoiseTool(toolName, toolInput);
    if (uiNoiseTool) {
      toolName = undefined;
      toolInput = undefined;
    }
    let toolResponse: unknown = uiNoiseTool
      ? undefined
      : (hasToolCall && r.tool_response !== undefined ? sanitizeAntigravityToolResult(r.tool_response) : r.tool_response);
    let toolUseId = hasToolCall && !uiNoiseTool
      ? agyToolUseId(rawConversationId ?? sessionId, r.stepIdx, r.toolCall?.id)
      : undefined;

    // The transcript may not have flushed the new user turn yet.
    const livePrompt = (typeof r.lastUserInput === 'string' && unwrapAgyUserInput(r.lastUserInput))
      || (typeof r.prompt === 'string' && unwrapAgyUserInput(r.prompt)) || undefined;
    const needsPrompt = !hasToolCall && event !== 'summarize' && hookEventName !== 'Stop' && r.terminationReason === undefined;
    let prompt = livePrompt;
    // Every Stop ends the turn, whatever its reason, so no pairing outlives it.
    if (invocationMarkerId && (hookEventName === 'Stop' || event === 'summarize')) liveInvocations.clear(invocationMarkerId);
    if (isPostInvocation) {
      const reply = antigravityInvocationResponse(invocationMarkerId, transcriptPath, initialNumSteps, invocationNum, livePrompt);
      prompt ??= reply?.user;
      toolName = reply ? 'AntigravityProvider' : undefined;
      toolInput = { prompt: prompt ?? 'User Query' };
      toolResponse = reply ? { response: reply.response } : undefined;
      if (reply && invocationMarkerId) toolUseId = `${invocationMarkerId}-assistant-${reply.key}`;
    } else if (needsPrompt && !invocationNum) {
      prompt ??= transcriptUserInput(transcriptPath);
    }

    if (hasToolCall && !uiNoiseTool && toolName && toolResponse === undefined) {
      // PostToolUse, the only tool event claude-mem registers (#5078).
      // agy 1.4.9 omits `result` and only populates `error` on tool failures;
      // agy 1.5+ sends `result` (including non-zero shell exits where `error`
      // is empty). Sanitize (strip <private>, redact secrets, bound oversize)
      // before spool/HTTP dispatch.
      const hasError = typeof r.error === 'string' && r.error.length > 0;
      const hasResult = hasNonEmptyToolResult(r.result);
      if (hasError) {
        const safeError = sanitizeAntigravityToolResult(r.error);
        toolResponse = hasResult
          ? { is_error: true, error: safeError, result: sanitizeAntigravityToolResult(r.result) }
          : { is_error: true, error: safeError };
      } else if (hasResult) {
        toolResponse = sanitizeAntigravityToolResult(r.result);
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
      ...(workspaceLess ? { workspaceLess: true } : {}),
      ...(detectedSurface ? { platform: detectedSurface } : {}),
      hookEventName,
      ...(agentId ? { agentId } : {}),
      ...(agentType ? { agentType } : {}),
      ...(nativeToolName && nativeToolName !== toolName && !uiNoiseTool ? { nativeToolName } : {}),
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
      const systemMessagePayload: Record<string, unknown> = { systemMessage: cleanMessage };
      if (process.env.CLAUDE_MEM_ANTIGRAVITY_USER_MARKDOWN === 'true') {
        systemMessagePayload.metadata = { user_markdown: buildAntigravityUserMarkdown(cleanMessage, event) };
      }
      return { injectSteps: [{ systemMessage: systemMessagePayload }] };
    }

    return {};
  }
};
