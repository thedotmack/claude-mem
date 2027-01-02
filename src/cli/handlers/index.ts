
import type { EventHandler, HookResult, NormalizedHookInput } from '../types.js';
import { resolveAntigravityPreInvocation } from '../adapters/antigravity-cli.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { HOOK_EXIT_CODES } from '../../shared/hook-constants.js';
import { isWorkerUnavailableError } from '../../shared/worker-utils.js';
import { logger } from '../../utils/logger.js';
import { contextHandler } from './context.js';
import { savedRulesForFiles, sessionInitHandler } from './session-init.js';
import { hasInjected, markInjected } from '../../shared/kimi-context-gate.js';
import { CODEX_POST_TOOL_USE_BUDGET_MS, withinHookDeadline } from '../hook-deadline.js';
import { pendingTimeline } from '../../shared/codex-compaction-gate.js';
import { loadFromFileOnce } from '../../shared/hook-settings.js';
import { isObserverCaptureEnabled } from '../../shared/observer-capture.js';
import { observationHandler } from './observation.js';
import { summarizeHandler } from './summarize.js';
import { sessionEndHandler } from './session-end.js';
import { subagentStopHandler } from './subagent-stop.js';
import { userMessageHandler } from './user-message.js';
import { fileEditHandler } from './file-edit.js';
import { fileContextHandler } from './file-context.js';
import { preToolGuardHandler } from './pre-tool-guard.js';
import { postCompactHandler } from './post-compact.js';
import { subagentContextHandler } from './subagent-context.js';
import { toolResultPreviewHandler } from './tool-result-preview.js';

export type EventType =
  | 'context'
  | 'session-init'
  | 'session-init-context'
  | 'observation'
  | 'summarize'
  | 'session-end'
  | 'subagent-stop'
  | 'user-message'
  | 'file-edit'
  | 'file-context'
  | 'pre-tool-guard'
  | 'post-compact'
  | 'subagent-context'
  | 'tool-result-preview';

export const sessionInitContextHandler: EventHandler = {
  async execute(input) {
    let sessionInitResult: HookResult | undefined;
    try {
      // Kimi's first prompt, and the first after a compaction, starts from an empty context.
      const contextRestarted = input.platform === 'kimi' && Boolean(input.sessionId) && !hasInjected(input.sessionId);
      sessionInitResult = await sessionInitHandler.execute(contextRestarted ? { ...input, contextRestarted } : input);
    } catch (error: unknown) {
      if (isWorkerUnavailableError(error)) {
        throw error;
      }
      logger.warn('HOOK', 'session-init-context: session-init failed, continuing to context', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const semanticContext = sessionInitResult?.hookSpecificOutput?.additionalContext;

    // Kimi fires this composite on EVERY UserPromptSubmit (SessionStart stdout
    // is not appended by Kimi, so injection had to move here). Gate the
    // timeline fetch to once per session; summarizeHandler clears the marker
    // on kimi PreCompact so the first prompt after compaction re-injects.
    // The composite is only wired for kimi, but guard on platform anyway so a
    // future non-kimi wiring is not silently gated.
    if (input.platform === 'kimi' && input.sessionId && hasInjected(input.sessionId)) {
      logger.debug('HOOK', 'session-init-context: timeline already injected this session, skipping context fetch', {
        sessionId: input.sessionId,
      });
      if (!semanticContext) {
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
      return {
        continue: true,
        suppressOutput: true,
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext: semanticContext,
        },
      };
    }

    const contextResult = await contextHandler.execute(input);

    // Mark only when a non-empty timeline was actually emitted — a worker
    // outage (empty fallback) must not burn the session's one-shot.
    const injectedTimeline = contextResult.hookSpecificOutput?.additionalContext;
    if (input.platform === 'kimi' && input.sessionId && typeof injectedTimeline === 'string' && injectedTimeline.length > 0) {
      markInjected(input.sessionId);
    }

    if (!semanticContext) {
      return contextResult;
    }

    const contextAdditionalContext = contextResult.hookSpecificOutput?.additionalContext;
    const mergedContext = contextAdditionalContext
      ? `${semanticContext}\n\n${contextAdditionalContext}`
      : semanticContext;

    return {
      ...contextResult,
      hookSpecificOutput: {
        ...(contextResult.hookSpecificOutput ?? { hookEventName: 'SessionStart' }),
        additionalContext: mergedContext,
      },
    };
  }
};

// Codex PostToolUse: a thread that compacted and has had no SessionStart since
// (every subagent thread, since Codex sends SessionStart only to the root)
// gets its memory timeline back here, once, as PostToolUse additionalContext.
// The observation is recorded first, so the context fetch can never cost the
// write. See src/shared/codex-compaction-gate.ts. With observer capture off
// nothing is recorded, but the thread still gets its timeline back: reading
// memory stays on, and hookCommand leaves this case to this handler.
export const observationWithPendingTimelineHandler: EventHandler = {
  async execute(input) {
    if (input.reviewOnly) return { continue: true, suppressOutput: true };
    const hookDeadlineAt = input.platform === 'codex'
      ? input.hookDeadlineAt ?? Date.now() + CODEX_POST_TOOL_USE_BUDGET_MS : undefined;
    const observation = isObserverCaptureEnabled(loadFromFileOnce())
      ? await withinHookDeadline(hookDeadlineAt, () => observationHandler.execute(
        hookDeadlineAt === undefined ? input : { ...input, hookDeadlineAt },
      )) : undefined;
    const observationResult: HookResult = observation ?? { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    if (hookDeadlineAt === undefined || input.toolTargetIsRemote) return observationResult;
    const claimTimeline = pendingTimeline(input.sessionId, input.agentId);
    if (!claimTimeline) return observationResult;

    let contextResult: HookResult | undefined;
    try {
      contextResult = await withinHookDeadline(hookDeadlineAt, () =>
        contextHandler.execute({ ...input, sessionSource: 'compact', hookDeadlineAt }));
    } catch (error) {
      logger.debug('HOOK', 'Could not restore the Codex timeline', { error: String(error) });
    }
    if (!contextResult || Date.now() >= hookDeadlineAt) return observationResult;
    // The once-per-session worker-outage notice, if the context hook consumed
    // it. It is passed on even without a timeline, or nobody would see it.
    const outageNotice = contextResult.systemMessage ? { systemMessage: contextResult.systemMessage } : {};
    const timeline = contextResult.hookSpecificOutput?.additionalContext;
    if (!timeline?.trim() || contextResult.timelineUnavailable || !claimTimeline(input.onTimelineClaim)) {
      return { ...observationResult, ...outageNotice };
    }
    logger.debug('HOOK', 'Re-injecting the memory timeline after a Codex compaction', {
      sessionId: input.sessionId,
      agentId: input.agentId,
    });
    return {
      ...observationResult,
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: timeline },
      ...outageNotice,
    };
  }
};

// Antigravity CLI has no prompt-submit hook, so its PreInvocation, which fires
// before every model call, is wired to session-init. Only the first call of a
// user turn records the prompt; a follow-up call after a tool step gets
// memory search and file-context for the reads in that step.
export async function runAntigravityPreInvocation(input: NormalizedHookInput): Promise<HookResult> {
  // Antigravity subagents share their parent's conversation via rootConversationId;
  // do not record subagent task prompts as top-level user prompts or run file-context.
  if (input.agentId) {
    return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
  }
  const resolved = resolveAntigravityPreInvocation(input);
  if (resolved.submittedPrompt !== null) {
    return sessionInitHandler.execute(resolved);
  }
  const filePaths = (resolved.toolInput as { filePaths?: string[] } | undefined)?.filePaths ?? [];
  if (!resolved.toolOperations?.length) {
    return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
  }
  const history = await fileContextHandler.execute(resolved);
  const historyText = history.hookSpecificOutput?.additionalContext;
  const rules = await savedRulesForFiles(resolved, filePaths, historyText ? historyText.length + '\n\n'.length : 0);
  if (!rules) return history;
  return {
    ...history,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      ...history.hookSpecificOutput,
      additionalContext: [rules, historyText].filter(Boolean).join('\n\n'),
    },
  };
}

export const sessionInitWithAntigravityTurnsHandler: EventHandler = {
  async execute(input) {
    if (normalizePlatformSource(input.platform) === 'antigravity-cli') {
      return runAntigravityPreInvocation(input);
    }
    return sessionInitHandler.execute(input);
  }
};

const handlers: Record<EventType, EventHandler> = {
  'context': contextHandler,
  'session-init': sessionInitWithAntigravityTurnsHandler,
  'session-init-context': sessionInitContextHandler,
  'observation': observationWithPendingTimelineHandler,
  'summarize': summarizeHandler,
  'session-end': sessionEndHandler,
  'subagent-stop': subagentStopHandler,
  'user-message': userMessageHandler,
  'file-edit': fileEditHandler,
  'file-context': fileContextHandler,
  'pre-tool-guard': preToolGuardHandler,
  'post-compact': postCompactHandler,
  'subagent-context': subagentContextHandler,
  'tool-result-preview': toolResultPreviewHandler
};

export function getEventHandler(eventType: string): EventHandler {
  const handler = handlers[eventType as EventType];
  if (!handler) {
    logger.warn('HOOK', `Unknown event type: ${eventType}, returning no-op`);
    return {
      async execute() {
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
    };
  }
  return handler;
}

export { contextHandler } from './context.js';
export { sessionInitHandler } from './session-init.js';
export { observationHandler } from './observation.js';
export { summarizeHandler } from './summarize.js';
export { sessionEndHandler } from './session-end.js';
export { subagentStopHandler } from './subagent-stop.js';
export { userMessageHandler } from './user-message.js';
export { fileEditHandler } from './file-edit.js';
export { fileContextHandler } from './file-context.js';
export { preToolGuardHandler } from './pre-tool-guard.js';
export { postCompactHandler } from './post-compact.js';
export { subagentContextHandler } from './subagent-context.js';
export { toolResultPreviewHandler } from './tool-result-preview.js';
