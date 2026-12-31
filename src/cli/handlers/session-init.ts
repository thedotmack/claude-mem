// IO discipline (see src/shared/hook-io.ts): this handler is PURE. It returns a
// HookResult and MUST NOT call process.stderr.write / process.stdout.write /
// console.* / process.exit. logger.* calls are DIAGNOSTIC; thrown errors are
// caught by hookCommand, logged, and answered with a no-op (never exit 2).
import { createHash } from 'node:crypto';
import { noteCodexSubmit } from './codex-unconfirmed-submit.js';
import { repositoryRecall } from '../../shared/repository-recall.js';
import type { EventHandler, NormalizedHookInput, HookResult } from '../types.js';
import {
  executeWithWorkerFallback as defaultExecuteWithWorkerFallback,
  getSessionInitRequestTimeoutMs as defaultGetSessionInitRequestTimeoutMs,
  isWorkerFallback as defaultIsWorkerFallback,
  consumeWorkerOutageNotice as defaultConsumeWorkerOutageNotice,
  getWorkerPort,
  type WorkerFallbackOptions,
} from '../../shared/worker-utils.js';
import { getProjectContext, getProjectContextWithRoot } from '../../utils/project-name.js';
import { logger } from '../../utils/logger.js';
import { HOOK_EXIT_CODES, HOOK_TIMEOUTS } from '../../shared/hook-constants.js';
import { shouldTrackProject as defaultShouldTrackProject } from '../../shared/should-track-project.js';
import { loadFromFileOnce as defaultLoadFromFileOnce } from '../../shared/hook-settings.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { teamAppNotice } from '../../shared/team-app-notice.js';
import { observerConfigDirForHook } from '../../shared/observer-account.js';
import { referencesPastConversation, SEMANTIC_CONTEXT_MIN_QUERY_CHARS } from '../../shared/semantic-context.js';
import { ruleFiles } from '../../services/context/RuleFileMatcher.js';
import { parseRulesInjectMode } from '../../shared/rules-inject-mode.js';
import { hostLoadsSavedRules, isQwenCodeHookEvent } from '../claude-code-host.js';
import { workStatePlatform } from '../../shared/work-state-telemetry.js';
import { isCodexInternalPrompt, isGrokBotInternalPrompt, isInternalProtocolPayload, stripMemoryTags } from '../../utils/tag-stripping.js';
import {
  resolveRuntimeContext as defaultResolveRuntimeContext,
  logServerFallback as defaultLogServerFallback,
  type ServerRuntimeContext,
} from '../../services/hooks/runtime-selector.js';
import { isServerClientError } from '../../services/hooks/server-client.js';
import { readProjectModeId } from '../../utils/project-mode-file.js';
import { branchHeadBody, readBranchHead } from '../../utils/git-head.js';
import { isTopOfMindEnabled } from '../../services/top-of-mind/ask.js';
import { CONTEXT_OUTPUT_LIMIT } from '../../services/context/ContextBudget.js';
import { refreshWindsurfWorkspaceContext } from '../../services/integrations/WindsurfHooksInstaller.js';

interface SessionInitResponse {
  sessionDbId: number;
  promptNumber: number;
  skipped?: boolean;
  reason?: string;
  contextInjected?: boolean;
  teamAppAsks?: string[];
  /** TeamBrain access requests waiting on this install's person, worded for the agent. */
  accessRequests?: string;
}

interface SemanticContextResponse {
  context: string;
  count: number;
}

/** Hosts that show a UserPromptSubmit systemMessage to the person. */
const NOTIFYING_PLATFORMS = new Set(['claude-code', 'codex', 'gemini']);

// Treat a Grok Bot transcript as current only while it could belong to this turn.
const GROK_BOT_TRANSCRIPT_FRESHNESS_MS = 5 * 60_000;

const defaultDependencies = {
  executeWithWorkerFallback: defaultExecuteWithWorkerFallback,
  getSessionInitRequestTimeoutMs: defaultGetSessionInitRequestTimeoutMs,
  isWorkerFallback: defaultIsWorkerFallback,
  consumeWorkerOutageNotice: defaultConsumeWorkerOutageNotice,
  loadFromFileOnce: defaultLoadFromFileOnce,
  resolveRuntimeContext: defaultResolveRuntimeContext,
  logServerFallback: defaultLogServerFallback,
  shouldTrackProject: defaultShouldTrackProject,
  readHookEnvironment: (): NodeJS.ProcessEnv => process.env,
  refreshWindsurfContext: refreshWindsurfWorkspaceContext,
};

let dependencies = defaultDependencies;

// #3434 / plan-17 step 3: UserPromptSubmit is synchronous, so the whole
// session-init round-trip spends ONE budget (getSessionInitRequestTimeoutMs)
// that stays inside the host's 15 s hook timeout. The server runtime gets half
// of it, so a server fallback still leaves the worker path a real share.
const SESSION_INIT_SERVER_TIMEOUT_DIVISOR = 2;
const SESSION_INIT_MIN_REMAINING_TIMEOUT_MS = 500;
const CODEX_SESSION_INIT_REQUEST_TIMEOUT_MS = 2_000;

export function setSessionInitDependenciesForTesting(
  overrides: Partial<typeof defaultDependencies> = {},
): void {
  dependencies = { ...defaultDependencies, ...overrides };
}

/**
 * The worker did not record the prompt for a reason that passes: it was
 * unreachable, answered 429/5xx, or the budget ran out before the call. Only
 * recordSessionPrompt throws this; the hook handler stays fail-open.
 *
 * A rejection that does not pass (a server-runtime 4xx, a reply the hook
 * cannot read) is not thrown: a retry could never succeed, and the transcript
 * watcher would stop on that turn for good, holding back every later turn in
 * the file. It is logged and the turn moves on.
 */
export class SessionPromptNotRecordedError extends Error {
  constructor(readonly reason: string) {
    super(`session-init did not record the prompt (${reason})`);
    this.name = 'SessionPromptNotRecordedError';
  }
}

export const sessionInitHandler: EventHandler = {
  execute(input: NormalizedHookInput): Promise<HookResult> {
    return sessionInit.run(input, false);
  },
};

/**
 * The transcript watcher's anchor for a turn (#3653): the hook's own path,
 * except that a prompt the worker did not record throws
 * SessionPromptNotRecordedError instead of returning the fail-open no-op, so
 * the watcher retries the turn rather than filing its observations under no
 * prompt. Deliberate skips (excluded project, internal or private prompt)
 * still return normally.
 */
export function recordSessionPrompt(input: NormalizedHookInput): Promise<HookResult> {
  return sessionInit.run(input, true);
}

const PRIVATE_TAG = /<private\b/i;


/** What /api/context/rules matches saved rules against. */
interface SavedRulesQuery {
  q?: string;
  files?: string[];
  cwd: string;
  sessionId: string;
  contextRestarted?: boolean;
  /** Characters of the hook's output that are already spoken for. */
  reserveChars: number;
}

/**
 * The saved rules that apply to a prompt or to files, or '' when there are none
 * or the worker cannot say: rules never hold up or fail the prompt. The worker
 * is asked first whether it matches rules, so the text of a prompt or a path
 * never goes to one that does not. Both calls spend what is left of the prompt's
 * one budget, like semantic injection, rather than a limit of their own.
 */
async function fetchMatchingRules(query: SavedRulesQuery, platformSource: string, startedAt: number, budgetMs: number): Promise<string> {
  const optionsForTimeLeft = (): WorkerFallbackOptions | null => {
    const leftMs = remainingSessionInitTimeoutMs(startedAt, budgetMs);
    if (leftMs >= SESSION_INIT_MIN_REMAINING_TIMEOUT_MS) return workerSessionInitOptions(platformSource, leftMs);
    logger.warn('HOOK', 'session-init: skipping saved rules because the prompt budget is spent', { contentSessionId: query.sessionId, remainingMs: leftMs });
    return null;
  };
  try {
    const probeOptions = optionsForTimeLeft();
    if (!probeOptions) return '';
    const capability = await dependencies.executeWithWorkerFallback<{ dynamicRules?: number }>(
      '/api/sessions/native-prompt-capability', 'GET', undefined, probeOptions,
    );
    if (dependencies.isWorkerFallback(capability) || capability?.dynamicRules !== 1) return '';

    const matchOptions = optionsForTimeLeft();
    if (!matchOptions) return '';
    // A worker on another computer cannot resolve this checkout itself.
    const { context, repoRoot } = getProjectContextWithRoot(query.cwd);
    const result = await dependencies.executeWithWorkerFallback<{ context?: string }>(
      '/api/context/rules', 'POST',
      { ...query, project: context.primary, projects: context.allProjects, ...(repoRoot ? { repoRoot } : {}) },
      matchOptions,
    );
    return !dependencies.isWorkerFallback(result) && typeof result?.context === 'string' ? result.context : '';
  } catch (error) {
    logger.warn('HOOK', 'session-init: could not match saved rules, continuing without them', {
      error: error instanceof Error ? error.message : String(error),
    });
    return '';
  }
}

/**
 * The saved rules for files an Antigravity tool step just read, sent beside the
 * file history. Only the paths are matched: a PreInvocation can also carry the
 * previous prompt and model output, and neither belongs in a file match.
 */
export async function savedRulesForFiles(input: NormalizedHookInput, filePaths: string[], reserveChars: number): Promise<string> {
  if (parseRulesInjectMode(dependencies.loadFromFileOnce().CLAUDE_MEM_RULES_INJECT_MODE) !== 'smart') return '';
  const { sessionId, cwd, prompt } = input;
  if (!sessionId || !cwd || input.agentId || !dependencies.shouldTrackProject(cwd)) return '';
  if (dependencies.resolveRuntimeContext().runtime === 'server') return '';
  if (prompt && (PRIVATE_TAG.test(prompt) || isInternalProtocolPayload(prompt))) return '';
  // A path outside the checkout matches no rule, so it is not sent at all.
  const root = getProjectContextWithRoot(cwd).repoRoot ?? cwd;
  const files = filePaths.filter(file => !PRIVATE_TAG.test(file) && ruleFiles('', { files: [file], cwd, repoRoot: root }).length > 0);
  if (files.length === 0) return '';
  return fetchMatchingRules({ files, cwd, sessionId, reserveChars }, normalizePlatformSource(input.platform),
    Date.now(), dependencies.getSessionInitRequestTimeoutMs());
}

/** What /api/top-of-mind/ask is asked about one prompt. */
interface TopOfMindQuery {
  prompt: string;
  project: string;
  contentSessionId: string;
  platformSource: string;
  agentId?: string;
  observerClaudeConfigDir?: string | null;
  /** The prompt's number in its session, so a miss can name the prompt without storing it. */
  promptNumber?: number;
  /** What Claude Code's 10,000-character context limit leaves for the note after the lines already in the block. */
  noteMaxChars: number;
}

/**
 * The top-of-mind lines for a prompt, or '' when nothing fits, the budget is
 * spent, or the call fails: top of mind never holds up or fails the prompt.
 * The worker gets the time left as its own budget, so it gives up on a slow
 * model before this request times out.
 */
async function fetchTopOfMind(query: TopOfMindQuery, startedAt: number, budgetMs: number): Promise<string> {
  const leftMs = remainingSessionInitTimeoutMs(startedAt, budgetMs);
  if (leftMs < SESSION_INIT_MIN_REMAINING_TIMEOUT_MS) {
    logger.warn('HOOK', 'session-init: skipping top of mind because the prompt budget is spent', { contentSessionId: query.contentSessionId, remainingMs: leftMs });
    return '';
  }
  try {
    // Every host spends what is left of the prompt budget, Codex too: a Haiku answer took 2.0 to 4.1 s (measured
    // 2026-12-23), so Codex's 2 s request cap would wait on every prompt and show nothing. The worker is already up.
    const result = await dependencies.executeWithWorkerFallback<{ context?: string }>(
      '/api/top-of-mind/ask', 'POST', { ...query, budgetMs: Math.floor(leftMs) }, { timeoutMs: leftMs },
    );
    return !dependencies.isWorkerFallback(result) && typeof result?.context === 'string' ? result.context : '';
  } catch (error) {
    logger.warn('HOOK', 'session-init: top of mind failed, continuing without it', {
      error: error instanceof Error ? error.message : String(error),
    });
    return '';
  }
}

const sessionInit = {
  async run(input: NormalizedHookInput, requireRecordedPrompt: boolean): Promise<HookResult> {
    // Count recent Grok Bot lines using their original timestamps. Imports
    // and older transcript replays are not evidence of a live connection.
    const now = Date.now();
    const transcriptTime = input.eventOccurredAtEpochMs;
    const telemetryPromptEpochMs = !requireRecordedPrompt ? now
      : input.platform === 'grok-bot' && typeof transcriptTime === 'number'
        && transcriptTime <= now && transcriptTime > now - GROK_BOT_TRANSCRIPT_FRESHNESS_MS ? transcriptTime : undefined;
    // Separate from telemetry: the transcript anchor passes its line's own
    // timestamp, so a deleted session takes only prompts made after deletion.
    const eventOccurredAtEpochMs = input.eventOccurredAtEpochMs === undefined ? Date.now() : input.eventOccurredAtEpochMs;
    const { sessionId, prompt: rawPrompt, submittedPrompt } = input;
    const cwd = input.cwd ?? process.cwd();  

    if (!sessionId) {
      logger.warn('HOOK', 'session-init: No sessionId provided, skipping (Codex CLI or unknown platform)');
      return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    if (!dependencies.shouldTrackProject(cwd)) {
      logger.info('HOOK', 'Project excluded from tracking', { cwd });
      return { continue: true, suppressOutput: true };
    }

    // Codex runs its own helper threads (task titles, memory consolidation,
    // suggestions) through the same hook as a user turn. Codex only: the same
    // text from another host is a person's prompt.
    if (rawPrompt && normalizePlatformSource(input.platform) === 'codex' && isCodexInternalPrompt(rawPrompt)) {
      logger.debug('HOOK', 'session-init: skipping a Codex internal helper prompt', {
        reason: 'internal_system_prompt',
        preview: rawPrompt.slice(0, 80),
      });
      return { continue: true, suppressOutput: true };
    }

    // Grok Bot runs its own research sub-agent briefings through the same hook
    // as a user turn. Grok Bot only: the same text from another host is a
    // person's prompt (#4811).
    if (rawPrompt && normalizePlatformSource(input.platform) === 'grok-bot' && isGrokBotInternalPrompt(rawPrompt)) {
      logger.debug('HOOK', 'session-init: skipping a Grok Bot internal helper prompt', {
        reason: 'internal_system_prompt',
        preview: rawPrompt.slice(0, 80),
      });
      return { continue: true, suppressOutput: true };
    }

    // The host says this send carried no user-submitted text, so it is a
    // continuation, retry, or tool-result send rather than a user turn. The
    // `[media prompt]` placeholder is for genuinely image-only submissions
    // (#928); storing it here wrote a fake prompt row for every tool round of
    // an agent loop, and the session itself already exists from the turn that
    // WAS submitted.
    if (submittedPrompt === null) {
      logger.debug('HOOK', 'session-init: host reported no user-submitted text; not storing a prompt', {
        sessionId,
      });
      return { continue: true, suppressOutput: true };
    }

    // Qwen's continuation and ToolResult sends leave `submitted_prompt` out
    // entirely rather than sending it empty, so the field arrives absent
    // (`undefined`) and the fallback below stores `[media prompt]` once per
    // tool round of an agent loop (#4215). The absence is only safe to read as
    // "not a user turn" on Qwen, which is why this is host-scoped: Claude Code
    // sends no field on the same command, and an empty prompt there is a real
    // image-only submission (#928). A send that carries prompt text still
    // records, so a session whose first turn arrives without the field (Qwen
    // only sets it at supported submission boundaries) is still created here.
    if (
      submittedPrompt === undefined &&
      !rawPrompt?.trim() &&
      isQwenCodeHookEvent(input.transcriptPath, dependencies.readHookEnvironment())
    ) {
      logger.debug('HOOK', 'session-init: Qwen send carried no submitted_prompt and no prompt text; not storing a prompt', {
        sessionId,
      });
      return { continue: true, suppressOutput: true };
    }

    // When the host does supply it, `submittedPrompt` outranks `prompt`: it is
    // the text the human submitted, where `prompt` may be a tool result or a
    // hook send that merely reuses this event.
    const effectivePrompt = submittedPrompt ?? rawPrompt;
    if (effectivePrompt && isInternalProtocolPayload(effectivePrompt)) {
      logger.debug('HOOK', 'session-init: skipping internal protocol payload', { sessionId });
      return { continue: true, suppressOutput: true };
    }
    const prompt = (!effectivePrompt || !effectivePrompt.trim()) ? '[media prompt]' : effectivePrompt;

    const projectContext = getProjectContext(cwd);
    const project = projectContext.primary;
    const platformSource = normalizePlatformSource(input.platform);
    const settings = dependencies.loadFromFileOnce();
    const observerClaudeConfigDir = observerConfigDirForHook(settings);
    const privateAntigravityTurn = platformSource === 'antigravity-cli' && PRIVATE_TAG.test(prompt);
    const mode = String(settings.CLAUDE_MEM_SEMANTIC_INJECT).toLowerCase();
    const autoRecall = mode === 'auto' && !requireRecordedPrompt && input.platform !== 'windsurf';
    const semanticQuery = !privateAntigravityTurn && (mode === 'true' || autoRecall)
      ? stripMemoryTags(prompt) : '';
    const semanticInject = semanticQuery.length >= SEMANTIC_CONTEXT_MIN_QUERY_CHARS
      && semanticQuery !== '[media prompt]' && (!autoRecall || referencesPastConversation(semanticQuery));
    // Sharing affects reads only. Session ownership and hook timeouts stay host-specific.
    const semanticSource = settings.CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES === 'true' ? undefined : platformSource;

    const runtime = dependencies.resolveRuntimeContext();
    const sessionInitStartedAt = Date.now();
    const sessionInitTimeoutMs = dependencies.getSessionInitRequestTimeoutMs();
    // Phase 1a (cmem-sdk rename): `runtime.runtime` is the canonical `'server'`
    // value. Legacy `'server-beta'` is normalized inside `selectRuntime()`.
    let serverAdditionalContext = '';
    // Set once the server has recorded this prompt and a local copy follows
    // (CLAUDE_MEM_LOCAL_MIRROR_ENABLED). A local copy that can't be made ends
    // with this result: the prompt is recorded and the server's context stands.
    let serverResult: HookResult | null = null;
    if (runtime.runtime === 'server') {
      try {
        await startServerSession(
          runtime,
          input,
          sessionId,
          platformSource,
          project,
          prompt,
          Math.max(
            SESSION_INIT_MIN_REMAINING_TIMEOUT_MS,
            Math.floor(sessionInitTimeoutMs / SESSION_INIT_SERVER_TIMEOUT_DIVISOR),
          ),
        );
        if (semanticInject) {
          serverAdditionalContext = await fetchServerSemanticContext(
            runtime,
            sessionId,
            semanticQuery,
            settings.CLAUDE_MEM_SEMANTIC_INJECT_LIMIT,
            semanticSource,
            projectContext.allProjects,
            remainingSessionInitTimeoutMs(sessionInitStartedAt, sessionInitTimeoutMs),
          );
        }
        serverResult = {
          continue: true,
          suppressOutput: true,
          ...(serverAdditionalContext
            ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: serverAdditionalContext } }
            : {}),
        };
        if (settings.CLAUDE_MEM_LOCAL_MIRROR_ENABLED !== 'true') return serverResult;
      } catch (error: unknown) {
        if (isServerClientError(error) && error.isFallbackEligible()) {
          dependencies.logServerFallback(error.kind, {
            status: error.status,
            message: error.message,
            route: '/v1/sessions/start',
          });
          // fall through to worker fallback
        } else {
          // Not thrown for recordSessionPrompt either: a rejection that does
          // not pass would stop the transcript watcher on this turn for good
          // (see SessionPromptNotRecordedError).
          logger.error('HOOK', 'Server session-start failed (non-recoverable)', {
            error: error instanceof Error ? error.message : String(error),
          });
          return { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
        }
      }
    }

    logger.debug('HOOK', 'session-init: Calling /api/sessions/init', { contentSessionId: sessionId, project });
    // A retry has the same turn and body. Steering can submit a different
    // body in one turn, and separate turns may repeat exactly the same text.
    let nativePromptId: string | undefined;
    if (platformSource === 'codex' && input.turnId && /^[\w-]{1,128}$/.test(input.turnId)) {
      nativePromptId = 'codex-turn:' + input.turnId + ':' +
        createHash('sha256').update(input.turnId).update('\0').update(prompt).digest('hex');
    } else if (requireRecordedPrompt && platformSource === 'dsh' && input.turnId && /^\d{1,16}$/.test(input.turnId)) {
      nativePromptId = 'dsh-message:' + input.turnId;
    }
    const initTimeoutMs = remainingSessionInitTimeoutMs(sessionInitStartedAt, sessionInitTimeoutMs);
    if (initTimeoutMs < SESSION_INIT_MIN_REMAINING_TIMEOUT_MS) {
      logger.warn('HOOK', 'session-init: skipping the worker call because the prompt budget is spent', {
        contentSessionId: sessionId,
        project,
        remainingMs: initTimeoutMs,
      });
      if (requireRecordedPrompt && !serverResult) throw new SessionPromptNotRecordedError('budget_exhausted');
      if (!requireRecordedPrompt) noteCodexSubmit(input, nativePromptId, false);
      return serverResult ?? { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    const initResult = await dependencies.executeWithWorkerFallback<SessionInitResponse>(
      '/api/sessions/init',
      'POST',
      {
        contentSessionId: sessionId,
        project,
        prompt,
        platformSource,
        ...(nativePromptId ? { nativePromptId } : {}),
        telemetryPlatformSource: workStatePlatform(input.platform),
        telemetryPromptEpochMs,
        eventOccurredAtEpochMs,
        agentId: input.agentId,
        agentType: input.agentType,
        // Where `project` was resolved from and how, so the worker can record
        // the session's checkout even if it never reports an observation.
        cwd,
        projectKeySource: projectContext.keySource,
        // The mode this project picked in .claude-mem.json, or null for none,
        // so a worker on another machine never has to read this folder.
        projectMode: readProjectModeId(cwd) ?? null,
        // Only where a hook's systemMessage reaches the person; elsewhere the question waits.
        ...(!requireRecordedPrompt && NOTIFYING_PLATFORMS.has(input.platform ?? '') ? { canNotify: true } : {}),
        // Only a turn whose agent reads this hook's context is given an access request.
        ...(!requireRecordedPrompt && input.platform !== 'windsurf' && !privateAntigravityTurn ? { canAddContext: true } : {}),
        // #6996: the account this session's observations will bill.
        ...(observerClaudeConfigDir !== undefined ? { observerClaudeConfigDir } : {}),
      },
      workerSessionInitOptions(platformSource, initTimeoutMs),
    ).catch(error => {
      if (!requireRecordedPrompt) noteCodexSubmit(input, nativePromptId, false);
      throw error;
    });

    const fallback = dependencies.isWorkerFallback(initResult);
    if (!requireRecordedPrompt) {
      noteCodexSubmit(input, nativePromptId, !fallback && typeof initResult?.sessionDbId === 'number');
    }
    if (fallback) {
      if (serverResult) return serverResult;
      if (requireRecordedPrompt) {
        throw new SessionPromptNotRecordedError('reason' in initResult ? initResult.reason : 'worker_fallback');
      }
      // The prompt always goes through. Once an outage has tripped the
      // fail-loud latch, tell the user once per session: UserPromptSubmit is
      // synchronous, so its systemMessage is shown to them. The agent gets the
      // same notice as context, because when it says to restart, the agent
      // is the one that restarts.
      const outageNotice = await dependencies.consumeWorkerOutageNotice(sessionId);
      return {
        continue: true,
        suppressOutput: true,
        exitCode: HOOK_EXIT_CODES.SUCCESS,
        ...(outageNotice ? {
          systemMessage: outageNotice,
          hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: outageNotice },
        } : {}),
      };
    }

    if (initResult?.skipped && initResult.reason === 'session_deleted') {
      // The worker logged why; the prompt predates the session's deletion.
      logger.info('HOOK', 'session-init: prompt not recorded, its session was deleted', { contentSessionId: sessionId });
      return serverResult ?? { continue: true, suppressOutput: true };
    }

    if (typeof initResult?.sessionDbId !== 'number') {
      logger.failure('HOOK', 'Session initialization returned malformed response', { contentSessionId: sessionId, project });
      return serverResult ?? { continue: true, suppressOutput: true, exitCode: HOOK_EXIT_CODES.SUCCESS };
    }

    const sessionDbId = initResult.sessionDbId;
    const promptNumber = initResult.promptNumber;

    logger.debug('HOOK', 'session-init: Received from /api/sessions/init', { sessionDbId, promptNumber, skipped: initResult.skipped, contextInjected: initResult.contextInjected });

    logger.debug('HOOK', `[ALIGNMENT] Hook Entry | contentSessionId=${sessionId} | prompt#=${promptNumber} | sessionDbId=${sessionDbId}`);

    if (initResult.skipped && initResult.reason === 'private') {
      logger.info('HOOK', `INIT_COMPLETE | sessionDbId=${sessionDbId} | promptNumber=${promptNumber} | skipped=true | reason=private`, {
        sessionId: sessionDbId
      });
      return serverResult ?? { continue: true, suppressOutput: true };
    }

    // Someone waiting on this person's answer comes first; what follows fits in the room it leaves.
    let additionalContext = [
      typeof initResult.accessRequests === 'string' ? initResult.accessRequests : '',
      serverAdditionalContext,
    ].filter(Boolean).join('\n\n');

    if (semanticInject && !serverAdditionalContext) {
      const limit = settings.CLAUDE_MEM_SEMANTIC_INJECT_LIMIT || '5';
      const semanticTimeoutMs = remainingSessionInitTimeoutMs(sessionInitStartedAt, sessionInitTimeoutMs);
      if (semanticTimeoutMs < SESSION_INIT_MIN_REMAINING_TIMEOUT_MS) {
        logger.warn('HOOK', 'session-init: skipping semantic injection because the prompt budget is spent', {
          contentSessionId: sessionId,
          project,
          remainingMs: semanticTimeoutMs,
        });
      } else {
        const semanticOptions = workerSessionInitOptions(platformSource, semanticTimeoutMs);
        // Relative, so a remote worker applies it on its own clock.
        const budgetMs = semanticOptions.timeoutMs ?? semanticTimeoutMs;
        const semanticResult = await dependencies.executeWithWorkerFallback<SemanticContextResponse>(
          '/api/context/semantic',
          'POST',
          // Every key this checkout reads, so memory it stored before a re-key
          // (slug, environment, marker) is found too (gate P2-5).
          // The branch head lets the worker leave out other branches' unmerged work (#1246).
          {
            q: semanticQuery, project, projects: projectContext.allProjects, limit,
            format: settings.CLAUDE_MEM_SEMANTIC_INJECT_FORMAT, budgetMs,
            ...(semanticSource ? { platformSource: semanticSource } : {}),
            ...branchHeadBody(settings.CLAUDE_MEM_BRANCH_SCOPED_MEMORY === 'false' ? null : readBranchHead(cwd)),
          },
          semanticOptions,
        );
        if (!dependencies.isWorkerFallback(semanticResult) && semanticResult?.context) {
          logger.debug('HOOK', `Semantic injection: ${semanticResult.count} observations for prompt`, { sessionId: sessionDbId, count: semanticResult.count });
          additionalContext = [additionalContext, semanticResult.context].filter(Boolean).join('\n\n');
        }
      }
    }

    // The transcript watcher records prompts without showing anything to a
    // model, and Windsurf's hook cannot, so neither may use up the session's rules.
    if (!privateAntigravityTurn && !requireRecordedPrompt && input.platform !== 'windsurf' && prompt !== '[media prompt]'
        && parseRulesInjectMode(settings.CLAUDE_MEM_RULES_INJECT_MODE) === 'smart' && !hostLoadsSavedRules(input, dependencies.readHookEnvironment())) {
      const rules = await fetchMatchingRules({
        q: stripMemoryTags(prompt),
        cwd,
        sessionId,
        ...(input.contextRestarted ? { contextRestarted: true } : {}),
        reserveChars: additionalContext ? additionalContext.length + '\n\n'.length : 0,
      }, platformSource, sessionInitStartedAt, sessionInitTimeoutMs);
      additionalContext = [rules, additionalContext].filter(Boolean).join('\n\n');
    }

    // Top of mind: the owner's marked rules and tools that fit this prompt, asked with what is left of the budget.
    // The agent waits for it; a late or failed answer adds nothing. Off, nothing is asked.
    if (isTopOfMindEnabled(settings.CLAUDE_MEM_TOP_OF_MIND) && !initResult.skipped && !requireRecordedPrompt
        && input.platform !== 'windsurf' && prompt !== '[media prompt]' && !PRIVATE_TAG.test(prompt) && !isInternalProtocolPayload(prompt)) {
      const topOfMind = await fetchTopOfMind({
        prompt: stripMemoryTags(prompt),
        project,
        contentSessionId: sessionId,
        platformSource,
        ...(input.agentId ? { agentId: input.agentId } : {}),
        ...(observerClaudeConfigDir !== undefined ? { observerClaudeConfigDir } : {}),
        ...(Number.isSafeInteger(promptNumber) && promptNumber > 0 ? { promptNumber } : {}),
        // Past the limit Claude Code drops the whole block, so the note gets only the room the block has left.
        noteMaxChars: Math.max(0, CONTEXT_OUTPUT_LIMIT - (additionalContext ? additionalContext.length + '\n\n'.length : 0)),
      }, sessionInitStartedAt, sessionInitTimeoutMs);
      if (topOfMind) additionalContext = [additionalContext, topOfMind].filter(Boolean).join('\n\n');
    }

    logger.info('HOOK', `INIT_COMPLETE | sessionDbId=${sessionDbId} | promptNumber=${promptNumber} | project=${project}`, {
      sessionId: sessionDbId
    });

    // Run only for a visible, recorded turn after normal memory and rules have priority.
    if (settings.CLAUDE_MEM_REPO_RECALL_PAUSED !== 'true' && !initResult.skipped &&
        !requireRecordedPrompt && input.platform !== 'windsurf' && prompt !== '[media prompt]' &&
        !PRIVATE_TAG.test(prompt) && !isInternalProtocolPayload(prompt)) {
      const locations = await repositoryRecall(
        { cwd, project, sessionId, prompt: stripMemoryTags(prompt) },
        remainingSessionInitTimeoutMs(sessionInitStartedAt, sessionInitTimeoutMs),
        undefined, additionalContext ?? '',
      );
      if (locations) additionalContext = [additionalContext, locations].filter(Boolean).join('\n\n');
    }

    if (!requireRecordedPrompt && input.platform === 'windsurf' && !initResult.skipped) {
      const refreshTimeoutMs = Math.min(remainingSessionInitTimeoutMs(sessionInitStartedAt, sessionInitTimeoutMs), 2_000);
      if (refreshTimeoutMs >= SESSION_INIT_MIN_REMAINING_TIMEOUT_MS) {
        try {
          await dependencies.refreshWindsurfContext(cwd, refreshTimeoutMs);
        } catch (error) {
          logger.debug('HOOK', 'session-init: Windsurf context refresh failed, continuing without updating rules file', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    const asks = Array.isArray(initResult.teamAppAsks) ? initResult.teamAppAsks : [];
    return {
      continue: true,
      suppressOutput: true,
      ...(asks.length > 0 ? { systemMessage: teamAppNotice(asks, project, getWorkerPort()) } : {}),
      ...(additionalContext ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } } : {}),
    };
  }
};

async function startServerSession(
  runtime: ServerRuntimeContext,
  input: NormalizedHookInput,
  sessionId: string,
  platformSource: string,
  project: string,
  prompt: string,
  timeoutMs: number,
): Promise<void> {
  await runtime.client.startSession({
    projectId: runtime.projectId,
    externalSessionId: sessionId,
    contentSessionId: sessionId,
    agentId: input.agentId ?? null,
    agentType: input.agentType ?? null,
    platformSource,
    metadata: { project, prompt },
  }, { timeoutMs });
  logger.info('HOOK', 'session-init: server session started', {
    contentSessionId: sessionId,
    project,
  });
}

/**
 * The server's /v1/context/semantic answer for a prompt, or '' when it has
 * none, the budget is spent, or the call fails: injection never holds up or
 * fails the prompt.
 */
async function fetchServerSemanticContext(
  runtime: ServerRuntimeContext,
  sessionId: string,
  prompt: string,
  limit: string | number,
  platformSource: string | undefined,
  folderProjects: string[],
  timeoutMs: number,
): Promise<string> {
  if (timeoutMs < SESSION_INIT_MIN_REMAINING_TIMEOUT_MS) {
    logger.warn('HOOK', 'session-init: skipping semantic injection because the prompt budget is spent', {
      remainingMs: timeoutMs,
    });
    return '';
  }
  try {
    const result = await runtime.client.semanticContext({
      projectId: runtime.projectId,
      query: prompt,
      limit: parseSemanticInjectLimit(limit),
      ...(platformSource ? { platformSource } : {}),
      folderProjects,
      contentSessionId: sessionId,
    }, { timeoutMs });
    return result.context ?? '';
  } catch (error: unknown) {
    logger.warn('HOOK', 'session-init: server semantic injection failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return '';
  }
}

function parseSemanticInjectLimit(value: string | number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 5;
  return parsed;
}

function remainingSessionInitTimeoutMs(startedAt: number, timeoutMs: number): number {
  return Math.max(0, timeoutMs - (Date.now() - startedAt));
}

/**
 * Codex keeps main's bounded startup (its 20 s hook timeout in
 * codex-hooks.json already covers the 15 s startup wait plus a 2 s request).
 * Its request is still capped at what is left of the prompt budget, so a
 * shorter CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS bounds Codex requests too.
 * Every other host spends the remaining prompt budget on the whole call.
 */
function workerSessionInitOptions(platformSource: string, budgetLeftMs: number): WorkerFallbackOptions {
  if (platformSource === 'codex') {
    return {
      workerStartupTimeoutMs: HOOK_TIMEOUTS.POST_SPAWN_WAIT,
      timeoutMs: Math.min(CODEX_SESSION_INIT_REQUEST_TIMEOUT_MS, budgetLeftMs),
    };
  }
  return { timeoutMs: budgetLeftMs };
}
