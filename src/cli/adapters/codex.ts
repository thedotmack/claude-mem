import type { HookResult, NormalizedHookInput, PlatformAdapter } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';
import { extractFilePaths } from './codex-file-context.js';

const EVENT_NAMES = [
  'PreToolUse', 'PermissionRequest', 'PostToolUse', 'SessionStart', 'SessionEnd',
  'SubagentStart', 'SubagentStop', 'UserPromptSubmit', 'Stop', 'PostCompact',
] as const;
type CodexEventName = typeof EVENT_NAMES[number];

function eventName(value: unknown): CodexEventName | undefined {
  return EVENT_NAMES.find(name => name === value);
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

const MAX_AGENT_FIELD_LEN = 128;

function agentFieldOrUndefined(value: unknown): string | undefined {
  const field = stringOrUndefined(value);
  return field && field.length <= MAX_AGENT_FIELD_LEN ? field : undefined;
}

function booleanOrUndefined(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

function cloneToolInput(toolInput: unknown): unknown {
  if (toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)) {
    return { ...(toolInput as Record<string, unknown>) };
  }
  return toolInput;
}

function buildBaseOutput(result: HookResult): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  if (result.continue !== undefined) output.continue = result.continue;
  if (result.systemMessage) output.systemMessage = result.systemMessage;
  if (result.decision === 'block') output.decision = 'block';
  if (result.reason) output.reason = result.reason;
  return output;
}

function inferOutputEvent(result: HookResult): CodexEventName | undefined {
  return eventName(result.hookSpecificOutput?.hookEventName);
}

export const codexAdapter: PlatformAdapter = {
  normalizeInput(raw): NormalizedHookInput {
    const r = (raw ?? {}) as Record<string, unknown>;
    const cwd = (typeof r.cwd === 'string' && r.cwd) || process.cwd();
    if (!isValidCwd(cwd)) {
      throw new AdapterRejectedInput('invalid_cwd');
    }

    const hookEventName = eventName(r.hook_event_name);
    const toolName = stringOrUndefined(r.tool_name);
    let toolInput = cloneToolInput(r.tool_input);

    const reviewOnly = booleanOrUndefined(r.review_only);
    const toolTargetIsRemote = booleanOrUndefined(r.tool_target_is_remote);
    if (hookEventName === 'PreToolUse' && toolName && !reviewOnly && !toolTargetIsRemote) {
      const filePaths = extractFilePaths(toolName, toolInput, cwd);
      if (filePaths.length > 0 && toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)) {
        toolInput = { ...(toolInput as Record<string, unknown>), filePaths };
      }
    }

    const source = r.source;
    const sessionSource =
      source === 'startup' || source === 'resume' || source === 'clear' || source === 'compact' || source === 'fork'
        ? source
        : undefined;
    const sessionId = stringOrUndefined(r.session_id);
    if (!sessionId) {
      throw new AdapterRejectedInput('missing_session_id');
    }

    return {
      sessionId,
      cwd,
      hookEventName,
      reviewOnly,
      toolTargetIsRemote,
      reason: stringOrUndefined(r.reason),
      prompt: stringOrUndefined(r.prompt),
      toolName,
      toolInput,
      toolResponse: r.tool_response,
      toolUseId: stringOrUndefined(r.tool_use_id),
      agentId: agentFieldOrUndefined(r.agent_id),
      agentType: agentFieldOrUndefined(r.agent_type),
      transcriptPath: stringOrUndefined(r.transcript_path),
      lastAssistantMessage: stringOrUndefined(r.last_assistant_message),
      turnId: stringOrUndefined(r.turn_id),
      stopHookActive: booleanOrUndefined(r.stop_hook_active),
      permissionMode: stringOrUndefined(r.permission_mode),
      model: stringOrUndefined(r.model),
      sessionSource,
    };
  },

  formatOutput(result): unknown {
    const r = result ?? {};
    const output = buildBaseOutput(r);
    const hookSpecific = r.hookSpecificOutput;
    const outputEvent = inferOutputEvent(r);

    if (!hookSpecific || !outputEvent || ['Stop', 'SessionEnd', 'SubagentStop', 'PostCompact'].includes(outputEvent)) {
      return output;
    }

    const specific: Record<string, unknown> = {
      hookEventName: outputEvent,
    };

    if (typeof hookSpecific.additionalContext === 'string') {
      specific.additionalContext = hookSpecific.additionalContext;
    }

    if (outputEvent === 'PreToolUse') {
      if (hookSpecific.permissionDecision === 'deny') {
        specific.permissionDecision = 'deny';
        if (hookSpecific.permissionDecisionReason) {
          specific.permissionDecisionReason = hookSpecific.permissionDecisionReason;
        }
      } else if (hookSpecific.permissionDecision === 'allow' && hookSpecific.updatedInput) {
        specific.permissionDecision = 'allow';
        specific.updatedInput = hookSpecific.updatedInput;
      }
    }

    output.hookSpecificOutput = specific;
    return output;
  },
};
