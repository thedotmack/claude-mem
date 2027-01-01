// IO discipline (see src/shared/hook-io.ts): this handler is PURE. It returns a
// HookResult and MUST NOT call process.stderr.write / process.stdout.write /
// console.* / process.exit. logger.* calls are DIAGNOSTIC; thrown errors are
// caught by hookCommand, logged, and answered with a no-op (never exit 2).
import type { EventHandler, NormalizedHookInput, HookResult } from '../types.js';
import { spoolHookEvent } from '../spool-hook-event.js';
import { unconfirmedCodexSubmit } from './codex-unconfirmed-submit.js';
import { logger } from '../../utils/logger.js';
import { getRedactionConfig, redactCredentialReaderResponse } from '../../utils/redaction.js';
import { logSafeToolSummary } from '../../utils/tag-stripping.js';
import { HOOK_EXIT_CODES } from '../../shared/hook-constants.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import { shouldSkipAgentObservation } from '../../shared/should-skip-agent-observation.js';
import { loadFromFileOnce } from '../../shared/hook-settings.js';
import { observerConfigDirForHook } from '../../shared/observer-account.js';
import { isHostBookkeepingTool, isToolSkipped } from '../../shared/is-tool-skipped.js';
import { isSessionMemoryFileCall } from '../../shared/session-memory-file.js';
import { isShellCommandSkipped, shellCommandOf } from '../../shared/shell-command-skip.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { resolveRuntimeContext, logServerFallback } from '../../services/hooks/runtime-selector.js';
import { isServerClientError, type ServerRecordEventRequest } from '../../services/hooks/server-client.js';
import { isRecursiveMemoryTool, isExplicitMemoryWrite } from '../../shared/memory-retrieval-tools.js';
import { workStatePlatform } from '../../shared/work-state-telemetry.js';
import { boundObservationDispatch, scanMediaFields } from '../../shared/media-ingress.js';
import { gitHeadFields } from '../../utils/git-head.js';
import { claudeTurnProject } from '../claude-turn-project.js';
import { isPrivateTurn } from '../private-turn.js';

// Derived from the Codex PostToolUse wire timeout of 5 s (`timeout: 5` on
// 'PostToolUse.0.0' in scripts/build-hooks.js). Measured hook startup plus
// spool write is ~0.3 s warm and ~0.5 s on a first run (Apple Silicon Mac,
// 2026-10-25); Windows cold start was not measured. 5 s minus that cost
// leaves ~4.5 s; 2 s for the server attempt keeps more than half of that
// as margin for slow starts, so a stalled server still falls back to the
// local spool before Codex kills the hook. Change both values together.
const SERVER_OBSERVATION_TIMEOUT_MS = 2_000;

function spoolObservation(input: NormalizedHookInput, platformSource: string): HookResult {
  // Same pre-dispatch bound as the server path: image bodies survive for
  // worker-side capture unless they would push the event past the JSON cap.
  const bounded = boundObservationDispatch({ tool_input: input.toolInput, tool_response: input.toolResponse });
  // #6996: only the opt-in changes the shape; undefined keeps the old payload.
  const observerClaudeConfigDir = observerConfigDirForHook(loadFromFileOnce());
  spoolHookEvent('observation', {
    ...unconfirmedCodexSubmit(input),
    contentSessionId: input.sessionId,
    platformSource,
    telemetryPlatformSource: workStatePlatform(input.platform),
    toolName: input.toolName!,
    nativeToolName: input.nativeToolName,
    mcpToolName: input.mcpToolName,
    toolInput: bounded.tool_input,
    toolResponse: bounded.tool_response,
    cwd: input.cwd,
    ...claudeTurnProject(input),
    agentId: input.agentId,
    agentType: input.agentType,
    toolUseId: input.toolUseId,
    ...(observerClaudeConfigDir !== undefined ? { observerClaudeConfigDir } : {}),
    // The hook's own clock: this tool use is happening now.
    eventOccurredAtEpochMs: Date.now(),
    // Branch-scoped memory: stamp the checkout this tool use happened in.
    ...(input.toolTargetIsRemote ? {} : gitHeadFields(input.cwd)),
  }, input.hookDeadlineAt);
  return { continue: true, suppressOutput: true };
}

export const observationHandler: EventHandler = {
  async execute(input: NormalizedHookInput): Promise<HookResult> {
    const { sessionId, cwd, toolName, toolInput, toolResponse } = input;
    const platformSource = normalizePlatformSource(input.platform);

    if (!toolName) {
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    if (isRecursiveMemoryTool(toolName)) {
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    // A Bash command line or URL can carry a secret; logs get the log-safe
    // form: redacted, then stripped of memory tags.
    const toolStr = logSafeToolSummary(toolName, scanMediaFields(toolInput, undefined, 'disabled').toolInput);

    logger.dataIn('HOOK', `PostToolUse: ${toolStr}`, {});

    if (!cwd) {
      throw new Error(`Missing cwd in PostToolUse hook input for session ${sessionId}, tool ${toolName}`);
    }

    if (!shouldTrackProject(cwd)) {
      logger.debug('HOOK', 'Project excluded from tracking, skipping observation', { cwd, toolName });
      return { continue: true, suppressOutput: true };
    }

    // #2736 — drop subagent observations BEFORE any worker HTTP call or provider
    // request. Placed ahead of the runtime branch so it covers both the worker
    // and server runtimes. Saves the round-trip and the provider tokens, and
    // prevents Dynamic Workflows fan-out from exhausting provider quota.
    const skip = shouldSkipAgentObservation(input.agentId, input.agentType, loadFromFileOnce());
    if (skip.skip) {
      logger.debug('HOOK', `Skipping observation: ${skip.reason}`, {
        toolName,
        agentId: input.agentId,
        agentType: input.agentType,
      });
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    // Save echoes go through the worker spool so ingest can retain a write
    // receipt, without generating a second observation of the explicit note.
    if (isExplicitMemoryWrite(toolName)) {
      return spoolObservation(input, platformSource);
    }

    const runtime = resolveRuntimeContext();
    // Phase 1a (cmem-sdk rename): `runtime.runtime` is the canonical `'server'`
    // value. `runtime-selector.selectRuntime()` continues to accept the legacy
    // `'server-beta'` literal in settings.json and normalizes it to `'server'`.
    if (runtime.runtime === 'server') {
      if (isPrivateTurn(input)) {
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
      // Server events never pass through worker ingest, which is where
      // CLAUDE_MEM_SKIP_TOOLS applies in worker runtime, so apply it here.
      if (isToolSkipped(toolName, loadFromFileOnce().CLAUDE_MEM_SKIP_TOOLS, input.nativeToolName)) {
        logger.debug('HOOK', 'Server runtime: tool excluded by CLAUDE_MEM_SKIP_TOOLS', { toolName });
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
      // So are the two built-in exclusions no setting turns off.
      if (isHostBookkeepingTool(toolName, platformSource) || isSessionMemoryFileCall(toolName, toolInput, platformSource)) {
        logger.debug('HOOK', 'Server runtime: host bookkeeping, not recorded', { toolName });
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
      // CLAUDE_MEM_SKIP_BASH_PATTERNS is applied there too, for the same reason.
      if (isShellCommandSkipped(toolName, toolInput, loadFromFileOnce())) {
        logger.debug('HOOK', 'Server runtime: command excluded by CLAUDE_MEM_SKIP_BASH_PATTERNS', { toolName });
        return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
      }
      const event: ServerRecordEventRequest = {
        projectId: runtime.projectId,
        contentSessionId: sessionId,
        platformSource,
        sourceType: 'hook',
        eventType: 'tool_use',
        occurredAtEpoch: Date.now(),
        payload: boundObservationDispatch({
          tool_name: toolName,
          tool_input: toolInput,
          tool_response: redactCredentialReaderResponse(shellCommandOf(toolName, toolInput), getRedactionConfig()) ?? toolResponse,
          cwd,
          agentId: input.agentId,
          agentType: input.agentType,
          platformSource,
          tool_use_id: input.toolUseId,
        }),
      };
      try {
        const remaining = input.hookDeadlineAt === undefined ? Infinity : input.hookDeadlineAt - Date.now();
        if (remaining <= 0) return { continue: true, suppressOutput: true };
        await runtime.client.recordEvent(
          event,
          input.platform === 'codex' ? { timeoutMs: Math.min(SERVER_OBSERVATION_TIMEOUT_MS, remaining) } : undefined,
        );
        logger.debug('HOOK', 'Observation sent successfully via server', { toolName });
        if (loadFromFileOnce().CLAUDE_MEM_LOCAL_MIRROR_ENABLED === 'true') {
          return spoolObservation(input, platformSource);
        }
        return { continue: true, suppressOutput: true };
      } catch (error: unknown) {
        if (isServerClientError(error) && error.isFallbackEligible()) {
          logServerFallback(error.kind, { status: error.status, message: error.message, route: '/v1/events' });
          // fall through to the worker spool
        } else {
          logger.error('HOOK', 'Server event failed (non-recoverable)', {
            error: error instanceof Error ? error.message : String(error),
          });
          return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
        }
      }
    }

    return spoolObservation(input, platformSource);
  },
};
