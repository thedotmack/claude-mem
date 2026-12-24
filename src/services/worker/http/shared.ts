import { evaluateWriteTriageRule } from '../../../shared/write-triage-rules.js';
import { logger } from '../../../utils/logger.js';
import type { SessionManager } from '../SessionManager.js';
import type { DatabaseManager } from '../DatabaseManager.js';
import type { SessionStore } from '../../sqlite/SessionStore.js';
import type { SessionEventBroadcaster } from '../events/SessionEventBroadcaster.js';
import type { SessionCompletionHandler } from '../session/SessionCompletionHandler.js';
import { isCodexInternalPrompt, isGrokBotInternalPrompt, isInternalProtocolPayload, stripMemoryTags, stripPromptTags } from '../../../utils/tag-stripping.js';
import { isProjectExcluded } from '../../../utils/project-filter.js';
import { shouldSkipAgentObservation } from '../../../shared/should-skip-agent-observation.js';
import { isToolSkipped } from '../../../shared/is-tool-skipped.js';
import { teamAppGate } from '../../teambrain/team-app-gate.js';
import { isShellCommandSkipped, shellCommandOf } from '../../../shared/shell-command-skip.js';
import { getRedactionConfig, redactCredentialReaderResponse } from '../../../utils/redaction.js';
import { GSTACK_MODE_ID, isGstackCommand, isGstackModeId } from '../../../shared/gstack-detection.js';
import { ModeManager } from '../../domain/ModeManager.js';
import { resolveSessionMode } from '../session/session-mode.js';
import { SettingsDefaultsManager } from '../../../shared/SettingsDefaultsManager.js';
import { isObserverCaptureEnabled } from '../../../shared/observer-capture.js';
import { archiveTool, archiveReply } from '../archive-capture.js';
import { isTopOfMindReobservation, TOP_OF_MIND_REOBSERVE_BACKUP } from '../../../shared/top-of-mind-reobserve.js';
import type { Layer3Handoff, Layer3Reobservation } from '../../top-of-mind/layer3.js';
import { isSessionMemoryFileCall } from '../../../shared/session-memory-file.js';
import type { TranscriptTurn } from '../../../shared/archived-turn.js';
import { keepTurnTranscript } from '../transcript-capture.js';
import { observeConversationTurn, shouldObserveConversation } from '../conversation-observation.js';
import { USER_SETTINGS_PATH } from '../../../shared/paths.js';
import { getProjectContext, isProjectKeySource } from '../../../utils/project-name.js';
import { MAIN_THREAD_AGENT_ID, MEDIA_PROMPT_PLACEHOLDER } from '../../sqlite/prompt-storage.js';
import { USER_PROMPT_DEDUPE_WINDOW_MS } from '../../../shared/user-prompts.js';
import { normalizePlatformSource } from '../../../shared/platform-source.js';
import { PrivacyCheckValidator } from '../validation/PrivacyCheckValidator.js';
import { captureEvent } from '../../telemetry/telemetry.js';
import { classifySkillId, firstPartySkillFromSlashPrompt, skillNameFromToolInput } from '../../telemetry/skill-id.js';
import { isRecursiveMemoryTool, isExplicitMemoryWrite } from '../../../shared/memory-retrieval-tools.js';
import { workStateTool } from '../../../shared/work-state-telemetry.js';
import { recordWorkStatePrivacy, recordWorkStatePrompt, recordWorkStateTool, isPublicWorkStateTurn } from '../../telemetry/work-state.js';
import { AGENT_LIFECYCLE_LIST, agentStopFields } from '../../work-view/agent-lifecycle.mjs';
import { utf8CutIndex } from '../../../shared/utf8-cut.js';
import { committedMediaEventResult } from '../../media/linkage.js';
import { captureObservationMedia } from '../../media/capture.js';
import type { MediaEventIdentity } from '../../../shared/media-contract.js';
import type { SpooledDeliverablesPayload } from '../../../shared/hook-spool.js';
import { admitDeliverableReviews, safeReviewBucketPath } from '../../work-view/automatic-deliverable-reviews.js';
import { isPrivatePrompt } from '../../../shared/deliverables-transcript.js';
import { isExpiredObserverEvent } from '../../../shared/observer-work-policy.js';
import { normalizeSessionObserverConfigDir, observerUsesSessionAccount } from '../../../shared/observer-account.js';
import { sanitizeGitHeadFields } from '../../../utils/git-head.js';
import { capturePinpointTraceMemory, resolvePinpointBridgeConfig } from '../../integrations/pinpoint-bridge.js';

export interface IngestContext {
  sessionManager: SessionManager;
  dbManager: DatabaseManager;
  eventBroadcaster: SessionEventBroadcaster;
  completionHandler?: Pick<SessionCompletionHandler, 'finalizeSession'>;
  hasPendingGeneratorStart?: (sessionDbId: number) => boolean;
  notifyReviewStackChanged?: () => void;
  ensureGeneratorRunning?: (sessionDbId: number, source: string) => void | Promise<void>;
  /**
   * A turn's archive is complete (its reply was archived at Stop). Top of mind's
   * layer 3 schedules one background check of the turn (top-of-mind/layer3.ts).
   * Called synchronously and never awaited; it never throws.
   */
  onTurnArchived?: (turn: { sessionDbId: number; contentSessionId: string; promptNumber: number; platformSource: string }) => void;
}

let ctx: IngestContext | null = null;

/** Prompts past this are cut at the session-init boundary, on a UTF-8 boundary. */
export const MAX_USER_PROMPT_BYTES = 256 * 1024;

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

// Hermes keeps native names in its source evidence. Match their capabilities
// against the common capture filters without rewriting that evidence.
const HERMES_FILTER_TOOL_NAMES = new Map([
  ['terminal', 'Bash'], ['read_file', 'Read'], ['write_file', 'Write'], ['patch', 'Edit'],
]);

export function setIngestContext(next: IngestContext): void {
  ctx = next;
}

export function attachIngestGeneratorStarter(
  ensureGeneratorRunning: (sessionDbId: number, source: string) => void | Promise<void>,
): void {
  const context = requireIngestContext();
  context.ensureGeneratorRunning = ensureGeneratorRunning;
  context.sessionManager.setGeneratorStarter?.(ensureGeneratorRunning);
}

export function requireIngestContext(): IngestContext {
  if (!ctx) {
    throw new Error('ingest helpers used before setIngestContext() — wiring bug');
  }
  return ctx;
}

/**
 * Durable callers (the hook spool drain) pass `markHandedOff`: ingest calls it
 * synchronously the moment the request is irrevocably accepted — enqueued in
 * the SessionManager or recorded in the DB — and before any async
 * provider-bound work (ensureGeneratorRunning). Never called when ingest
 * declines, skips, or throws first, so the caller retries exactly those.
 * HTTP routes omit it.
 */
export interface IngestHandoff {
  markHandedOff?: () => void;
  /**
   * In-process callers only (never an HTTP body or a spooled payload): file the
   * event under this prompt of its session instead of the prompt current at its
   * time. Top of mind's layer 3 names the missed turn, so that turn's <private>
   * and request govern its re-observation however late the Stop arrived.
   */
  promptNumber?: number;
}

export type IngestResult =
  | { ok: true; sessionDbId: number; messageId?: number }
  | { ok: true; status: 'skipped'; reason: string }
  | { ok: false; reason: string; status?: number };

export interface SessionInitPayload {
  contentSessionId: string;
  /** Already normalized (normalizePlatformSource). */
  platformSource: string;
  prompt?: string;
  /** A host's real user-turn ID, scoped by platform + content session. */
  nativePromptId?: string;
  project?: string;
  projectKeySource?: string;
  customTitle?: string;
  /** The checkout `project` is resolved from when `project` is absent. */
  cwd?: string;
  /**
   * When the producer saw the prompt (hook spool entries only). The prompt is
   * dated then, so the observations spooled after it, which are attributed
   * by their own enqueue time, belong to it. HTTP callers omit it (= now).
   */
  enqueuedAtEpochMs?: number;
  /**
   * The prompt's source time (the hook's clock, a transcript line's
   * timestamp). A prompt in a deleted session counts as new work only when
   * this is after the deletion. Absent = enqueuedAtEpochMs, else now; null
   * means unknown and proves nothing.
   */
  eventOccurredAtEpochMs?: number | null;
  /** Work-state telemetry: when the host saw the prompt (absent for a replay, which the recorders ignore). */
  telemetryPromptEpochMs?: number;
  /** Work-state telemetry: the host's raw platform name. */
  telemetryPlatformSource?: string;
  agentId?: string;
  agentType?: string;
  /** Endpoint-ready observer model id from the host (already validated by the caller). */
  observerModel?: string;
  /** The host provider id that selected observerModel (already validated by the caller). */
  observerProvider?: string;
  /**
   * Per-session observer account marker (#6996): undefined = omitted, null =
   * the default profile. Only honored with the opt-in on; normalized here.
   */
  observerClaudeConfigDir?: string | null;
  /**
   * The project's mode for this prompt, already resolved by the caller (the
   * hook's `projectMode`, or the checkout's `.claude-mem.json`); undefined =
   * the project picked none.
   */
  projectMode?: string;
}

/** What session init did. The HTTP route maps each to its JSON reply; the spool drain unlinks every one. */
export type SessionInitOutcome =
  | { status: 'skipped'; reason: 'internal_protocol' | 'internal_system_prompt' | 'project_excluded' | 'session_deleted' }
  | { status: 'skipped'; reason: 'private'; sessionDbId: number; promptNumber: number }
  | {
    status: 'duplicate';
    sessionDbId: number;
    promptNumber: number;
    contextInjected: boolean;
    nativePromptId?: string;
    nativePromptCurrent?: boolean;
  }
  /** The native prompt id was already used for different text: it can never succeed. */
  | { status: 'conflict'; error: string }
  | {
    status: 'initialized';
    sessionDbId: number;
    promptNumber: number;
    contextInjected: boolean;
    /** The project the prompt was filed under (the route asks about new TeamBrain apps for it). */
    project: string;
    nativePromptId?: string;
    nativePromptCurrent?: boolean;
  };

/**
 * Apply one prompt's observer selection to a live session. The model and the
 * provider are one host choice: the provider selects the map entry that
 * translates the model. A provider replaces the stored one whenever it
 * arrives; a prompt without a provider keeps the previous one only while the
 * model is unchanged, because only a new model makes that provider stale. A
 * prompt without a model changes nothing.
 */
export function applyObserverSelection(
  session: { observerModel?: string; observerProvider?: string },
  observerModel: string | undefined,
  observerProvider: string | undefined,
): void {
  if (!observerModel) return;
  const modelChanged = session.observerModel !== observerModel;
  session.observerModel = observerModel;
  if (observerProvider) session.observerProvider = observerProvider;
  else if (modelChanged) session.observerProvider = undefined;
}

/**
 * Session init (a user prompt), shared by `POST /api/sessions/init` and the
 * hook spool's `session_init` entries (the wire gateway's live handoff). The
 * body of SessionRoutes.handleSessionInitByClaudeId; the hand-off point is
 * the saved user prompt, before the generator kick.
 */
export async function ingestSessionInit(
  payload: SessionInitPayload,
  deps: IngestContext = requireIngestContext(),
  handoff: IngestHandoff = {},
): Promise<SessionInitOutcome> {
  const { sessionManager, dbManager, eventBroadcaster, ensureGeneratorRunning } = deps;
  const { contentSessionId, platformSource, observerModel, observerProvider, projectMode } = payload;
  // #6996: remember this session's own account before any prompt gate can
  // return, so its first observation/summary bills the same login. A session
  // that already exists (retry, duplicate) is updated on the live object.
  // With the opt-in off the marker is dropped here, as ingest drops it.
  const observerClaudeConfigDir = observerUsesSessionAccount(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH))
    ? normalizeSessionObserverConfigDir(payload.observerClaudeConfigDir)
    : undefined;

  const rawPrompt = typeof payload.prompt === 'string' ? payload.prompt : undefined;
  const customTitle = payload.customTitle || undefined;
  // The model and provider are one host choice, even though they arrive as
  // two fields: a provider selects the map entry that translates the model.
  // A provider without a model is a missed model read and changes nothing;
  // a model without a provider only drops the old provider when the model
  // changed, so an unchanged id keeps the map that already translates it.
  const hasObserverModel = typeof observerModel === 'string' && observerModel.trim().length > 0;

  if (rawPrompt && isInternalProtocolPayload(rawPrompt)) {
    logger.debug('HTTP', 'session-init: skipping internal protocol payload before session creation', { contentSessionId });
    return { status: 'skipped', reason: 'internal_protocol' };
  }

  // Codex's own helper threads (task titles, memory consolidation,
  // suggestions) arrive like a user turn; Codex only (see the hook handler).
  if (rawPrompt && platformSource === 'codex' && isCodexInternalPrompt(rawPrompt)) {
    logger.debug('HTTP', 'session-init: skipping a Codex internal helper prompt before session creation', { contentSessionId });
    return { status: 'skipped', reason: 'internal_system_prompt' };
  }

  // Grok Bot's own research sub-agent briefings arrive like a user turn;
  // Grok Bot only (see the hook handler, #4811).
  if (rawPrompt && platformSource === 'grok-bot' && isGrokBotInternalPrompt(rawPrompt)) {
    logger.debug('HTTP', 'session-init: skipping a Grok Bot internal helper prompt before session creation', { contentSessionId });
    return { status: 'skipped', reason: 'internal_system_prompt' };
  }

  // A host that runs inside another process (the OpenCode plugin) sends only
  // its checkout: key it here with the resolver observation ingest uses for
  // the same host, so init and capture agree (#3803). A hook that resolved
  // the key itself sends `project` and `projectKeySource`, and those win.
  const checkoutCwd = typeof payload.cwd === 'string' ? payload.cwd : '';
  const checkoutContext = !payload.project && checkoutCwd.trim() ? getProjectContext(checkoutCwd) : null;
  // Such a host cannot check the user's project exclusions, and neither can
  // OpenClaw, which sends its own project name with the checkout. The CLI hooks
  // check before they call. Skip before any session row exists.
  if (checkoutCwd.trim()) {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    if (isProjectExcluded(checkoutCwd, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) {
      return { status: 'skipped', reason: 'project_excluded' };
    }
  }
  const project = payload.project || checkoutContext?.primary || 'unknown';
  const projectKeySource = checkoutContext ? checkoutContext.keySource : payload.projectKeySource;

  const slashSkillId = firstPartySkillFromSlashPrompt(rawPrompt);
  if (slashSkillId) {
    captureEvent('skill_invoked', {
      skill_id: slashSkillId,
      skill_source: 'first_party',
      skill_trigger: 'prompt',
      ide: platformSource,
    });
  }

  // Strip tagged private sections before any length cap: cutting first
  // could sever a </private> closer and leave the rest of the block visible
  // to storage (the stripper keeps unbalanced tags verbatim by design).
  const { stripped, isPrivate } = stripPromptTags(rawPrompt ?? '');
  // An image can arrive with only system reminders or injected context.
  const fullPrompt = isPrivate ? '' : stripped || MEDIA_PROMPT_PLACEHOLDER;
  let cleanedPrompt = fullPrompt;

  const promptByteLength = Buffer.byteLength(fullPrompt, 'utf8');
  if (promptByteLength > MAX_USER_PROMPT_BYTES) {
    logger.warn('HTTP', 'SessionRoutes: oversized prompt truncated at session-init boundary', {
      project,
      contentSessionId,
      promptByteLength,
      maxBytes: MAX_USER_PROMPT_BYTES,
      preview: fullPrompt.slice(0, 200)
    });
    const buf = Buffer.from(fullPrompt, 'utf8');
    cleanedPrompt = buf.subarray(0, utf8CutIndex(buf, MAX_USER_PROMPT_BYTES)).toString('utf8').trimEnd();
  }

  logger.info('HTTP', 'SessionRoutes: handleSessionInitByClaudeId called', {
    contentSessionId,
    project,
    platformSource,
    prompt_length: cleanedPrompt.length,
    customTitle
  });

  const store = dbManager.getSessionStore();

  // A prompt in a deleted session counts as new work only when its source
  // time (the hook's clock, a transcript line's timestamp) is after the deletion.
  const eventOccurredAtEpochMs = payload.eventOccurredAtEpochMs !== undefined
    ? payload.eventOccurredAtEpochMs
    : payload.enqueuedAtEpochMs ?? Date.now();
  let sessionDbId: number;
  try {
    sessionDbId = store.createSDKSession(contentSessionId, project, cleanedPrompt, customTitle, platformSource, eventOccurredAtEpochMs);
  } catch (error) {
    if (error instanceof Error && error.message === 'session_deleted') {
      logDeletedSessionSkip('a user prompt', 'not_newer_than_deletion', platformSource, contentSessionId, {
        eventOccurredAtEpochMs,
      });
      return { status: 'skipped', reason: 'session_deleted' };
    }
    throw error;
  }

  // The checkout `project` was resolved from, and how it was derived, so a
  // session that never reports an observation still leaves evidence for
  // worktree adoption (gate P1-2). An unknown key source is not recorded as
  // anything: the next observation's ingest records the checkout itself.
  if (checkoutCwd.trim() && isProjectKeySource(projectKeySource)) {
    store.setSessionCwd(sessionDbId, checkoutCwd, projectKeySource);
  }

  const existingSession = sessionManager.getSession(sessionDbId);
  if (existingSession && observerClaudeConfigDir !== undefined) {
    existingSession.observerClaudeConfigDir = observerClaudeConfigDir;
  }

  const dbSession = store.getSessionById(sessionDbId);
  const isNewSession = !dbSession?.memory_session_id;
  logger.info('SESSION', `CREATED | contentSessionId=${contentSessionId} → sessionDbId=${sessionDbId} | isNew=${isNewSession} | project=${project}`, {
    sessionId: sessionDbId
  });

  const currentCount = store.getPromptNumberFromUserPrompts(contentSessionId, sessionDbId);
  let promptNumber = currentCount + 1;

  const memorySessionId = dbSession?.memory_session_id || null;
  if (promptNumber > 1) {
    logger.debug('HTTP', `[ALIGNMENT] DB Lookup Proof | contentSessionId=${contentSessionId} → memorySessionId=${memorySessionId || '(not yet captured)'} | prompt#=${promptNumber}`);
  } else {
    logger.debug('HTTP', `[ALIGNMENT] New Session | contentSessionId=${contentSessionId} | prompt#=${promptNumber} | memorySessionId will be captured on first SDK response`);
  }

  const telemetryAttribution = {
    contentSessionId,
    enqueuedAtEpochMs: payload.telemetryPromptEpochMs,
    platformSource: payload.telemetryPlatformSource,
    agentId: payload.agentId,
    agentType: payload.agentType,
  };

  if (isPrivate) {
    // v77: anchor the private turn so tool uses during it resolve to it and
    // are suppressed (PrivacyCheckValidator's entirely-private branch), and
    // so the next public turn is numbered after it. The anchor holds no
    // text: user_prompts — and every reader of it, from Cloud Sync's drain
    // to /api/prompts and My Work — never sees a private turn.
    const anchoredPromptNumber = store.savePrivatePromptTurn(contentSessionId, sessionDbId, eventOccurredAtEpochMs);
    recordWorkStatePrivacy(store.db, telemetryAttribution, true);
    logger.debug('HOOK', 'Session init - prompt entirely private', {
      sessionId: sessionDbId,
      promptNumber: anchoredPromptNumber
    });
    return { status: 'skipped', reason: 'private', sessionDbId, promptNumber: anchoredPromptNumber };
  }

  const nativePromptId = payload.nativePromptId;
  // Both live paths know the submitting thread. A transcript import can
  // have a native turn ID without that evidence.
  const submittedByAgentId = payload.agentId ?? MAIN_THREAD_AGENT_ID;
  const normalizedSdkPrompt = cleanedPrompt.startsWith('/') ? cleanedPrompt.substring(1) : cleanedPrompt;
  // A native slash-only ask is still a real turn. Keep its cleaned text
  // when SDK normalization would erase it; legacy normalization is unchanged.
  const sdkPrompt = nativePromptId ? normalizedSdkPrompt || cleanedPrompt : normalizedSdkPrompt;
  let nativeAnchor: { id: number; promptNumber: number; duplicate: boolean } | undefined;
  if (nativePromptId) {
    try {
      nativeAnchor = store.saveNativeUserPrompt(contentSessionId, sessionDbId, nativePromptId, cleanedPrompt,
        fullPrompt, { createdAtEpoch: payload.enqueuedAtEpochMs, submittedByAgentId });
    } catch (error) {
      if (error instanceof Error && error.message === 'Native prompt identity was reused with different text') {
        return { status: 'conflict', error: error.message };
      }
      throw error;
    }
    promptNumber = nativeAnchor.promptNumber;
  }
  // Is the native turn this request names still the session's current one?
  const nativePromptCurrentFor = (turnPromptNumber: number): boolean =>
    store.getPromptNumberFromUserPrompts(contentSessionId, sessionDbId) === turnPromptNumber
    && (sessionManager.getSession(sessionDbId)?.lastPromptNumber ?? turnPromptNumber) === turnPromptNumber;
  // Legacy callers retain same-text retry protection. Native IDs distinguish
  // intentional repeated prompts without delaying the user's next turn.
  let duplicatePrompt = nativeAnchor
    ? (nativeAnchor.duplicate ? { id: nativeAnchor.id, prompt_number: nativeAnchor.promptNumber } : undefined)
    : store.findRecentDuplicateUserPrompt(contentSessionId, cleanedPrompt, USER_PROMPT_DEDUPE_WINDOW_MS, sessionDbId);
  // A public re-ask that repeats an earlier prompt's text would collapse
  // onto that older row, and when a private turn came in between, its tool
  // uses would then resolve to that newer private-turn anchor and be
  // suppressed. When the re-ask's own source time — the same clock the
  // work-state recorder trusts for coverage boundaries — is strictly newer
  // than everything already recorded for the session (the newest public row
  // and every anchor), it is a genuine new turn: save it as one. A retry
  // carries its original time — not strictly newer than the boundary the
  // re-ask itself set — and an untimed re-ask cannot prove newness, so both
  // stay deduped and the anchor's suppression holds. With no private turn
  // after the duplicated row, legacy same-text retry protection is unchanged.
  if (!nativeAnchor && duplicatePrompt
    && store.hasPrivatePromptTurnAfter(sessionDbId, duplicatePrompt.prompt_number)) {
    const reaskAt = telemetryAttribution.enqueuedAtEpochMs;
    const boundaryAt = store.latestPromptTurnBoundaryAt(sessionDbId);
    if (typeof reaskAt === 'number' && Number.isFinite(reaskAt) && boundaryAt !== null
      && reaskAt > boundaryAt) {
      duplicatePrompt = undefined;
    }
  }

  // A newer public submission reopens coverage even if its text reuses a row.
  // The recorder rejects missing/old timestamps and preserves newer boundaries.
  recordWorkStatePrivacy(store.db, telemetryAttribution, false);

  if (duplicatePrompt) {
    const activeSession = sessionManager.getSession(sessionDbId);
    // A retry still carries the host's current observer model, but only the
    // live turn or a newer durable turn may refresh the live selection. An
    // older retry (or one without a model) must not clear a newer prompt's
    // choice. The prompt stays skipped either way (no new paid send).
    const refreshObserverModel = hasObserverModel && activeSession !== undefined
      && (activeSession.lastPromptNumber === duplicatePrompt.prompt_number
        || activeSession.lastPromptNumber < duplicatePrompt.prompt_number);
    // A retry refreshes the pair like the accepted path: an unchanged model
    // keeps its provider, a new model carries its own provider or none.
    if (refreshObserverModel) applyObserverSelection(activeSession, observerModel, observerProvider);
    // The durable claim can survive an initialization failure. Repair only
    // a stale live native turn; cold sessions remain lazy and older retries
    // must never replace a newer prompt's context.
    if (nativeAnchor && activeSession && activeSession.lastPromptNumber < duplicatePrompt.prompt_number) {
      const repairedSession = sessionManager.initializeSession(sessionDbId, sdkPrompt, duplicatePrompt.prompt_number, project);
      // The repaired session is a different object: apply the pair only in
      // the repair case. An unchanged model keeps its provider; a new one
      // never outlives it.
      applyObserverSelection(repairedSession, observerModel, observerProvider);
    }
    const contextInjected = activeSession !== undefined;
    logger.debug('SESSION', 'Duplicate user prompt skipped', {
      sessionId: sessionDbId,
      promptNumber: duplicatePrompt.prompt_number,
      duplicatePromptId: duplicatePrompt.id,
      contextInjected
    });
    return {
      status: 'duplicate',
      sessionDbId,
      promptNumber: duplicatePrompt.prompt_number,
      contextInjected,
      ...(nativePromptId ? { nativePromptId, nativePromptCurrent: nativePromptCurrentFor(duplicatePrompt.prompt_number) } : {}),
    };
  }

  // A prompt this route ACCEPTS on a row a previous end already completed
  // means the session carried on, so put it back to active and let the next
  // end stamp the real completion time (#4080).
  //
  // After the privacy and duplicate gates, not before them. Both of those
  // return early without saving a prompt or starting a generator, so a
  // reopen above them would clear the completion of a session nothing is
  // going to finalize again — a retry of an already-saved prompt would leave
  // the row 'active' for good, which is the bug in the other direction
  // (#2373). Only this route reopens at all: the observation and summarize
  // routes can carry trailing traffic from the turn that just ended, where
  // 'completed' is the truth.
  let savedUserPromptId: number;
  if (nativeAnchor) {
    savedUserPromptId = nativeAnchor.id;
  } else {
    store.reopenCompletedSession(sessionDbId);
    savedUserPromptId = store.saveUserPrompt(
      contentSessionId, promptNumber, cleanedPrompt, sessionDbId, undefined, undefined, payload.enqueuedAtEpochMs,
      submittedByAgentId,
    );
  }
  // Saved: the hand-off point. Synchronously, before the generator kick.
  handoff.markHandedOff?.();

  recordWorkStatePrompt(store.db, telemetryAttribution, savedUserPromptId);

  // Layer 3: the turn's full words (user_prompts keeps a shortened copy).
  keepTurnTranscript(store.db, SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH), {
    sessionDbId, promptNumber, role: 'user', text: cleanedPrompt,
  });

  // Fire-and-forget cloud sync nudge, beside the write itself so every
  // saved prompt nudges — including cursor sessions, which skip the
  // non-cursor branch below entirely.
  dbManager.getCloudSync()?.notify();

  const contextInjected = sessionManager.getSession(sessionDbId) !== undefined;

  logger.debug('SESSION', 'User prompt saved', {
    sessionId: sessionDbId,
    promptNumber,
    contextInjected
  });

  const observerSession = platformSource === 'cursor'
    ? undefined
    : sessionManager.initializeSession(sessionDbId, sdkPrompt, promptNumber, project);
  if (observerSession) {
    if (observerClaudeConfigDir !== undefined) {
      observerSession.observerClaudeConfigDir = observerClaudeConfigDir;
    }
    // Only a prompt that carried a model changes the choice: the host's model read is best-effort (V2 gives it
    // 250 ms), so a prompt without one is a missed read, not a session that went back to the configured model.
    // A provider is stored only with the model that arrived with it: an
    // unchanged model keeps the provider that already translates it, a new
    // model carries its own provider or none.
    applyObserverSelection(observerSession, observerModel, observerProvider);
    // Each prompt re-reads .claude-mem.json, so editing or removing the file
    // takes effect on the next prompt, at the generator's next boundary.
    sessionManager.setSessionMode?.(sessionDbId, projectMode, 'project');
  }

  // The row this request saved, by id. A newest-by-timestamp lookup can
  // return a neighbouring turn saved in the same millisecond.
  const savedUserPrompt = store.getUserPromptById(savedUserPromptId);

  if (savedUserPrompt && observerSession) {
    eventBroadcaster.broadcastNewPrompt({
      id: savedUserPrompt.id,
      content_session_id: savedUserPrompt.content_session_id,
      project: savedUserPrompt.project,
      platform_source: savedUserPrompt.platform_source,
      prompt_number: savedUserPrompt.prompt_number,
      prompt_text: savedUserPrompt.prompt_text,
      created_at_epoch: savedUserPrompt.created_at_epoch
    });
  }

  if (observerSession) {
    await ensureGeneratorRunning?.(sessionDbId, 'init');

    eventBroadcaster.broadcastSessionStarted(sessionDbId, observerSession.project);
  } else {
    // Cursor creates its observer lazily, but accepted prompts still update an existing session.
    if (sessionManager.getSession(sessionDbId)) {
      const session = sessionManager.initializeSession(sessionDbId, sdkPrompt, promptNumber, project);
      if (observerClaudeConfigDir !== undefined) {
        session.observerClaudeConfigDir = observerClaudeConfigDir;
      }
      // Same pair rule as the OpenCode branch: an unchanged model keeps its
      // provider, a new model carries its own provider or none.
      applyObserverSelection(session, observerModel, observerProvider);
    }
    // With or without a live session: before one exists the manager
    // remembers (or forgets) the project's mode for when Cursor's first
    // observation creates it.
    sessionManager.setSessionMode?.(sessionDbId, projectMode, 'project');
    logger.debug('HTTP', 'session-init: Skipping SDK agent init for Cursor platform', { sessionDbId, promptNumber });
  }

  return {
    status: 'initialized',
    sessionDbId,
    promptNumber,
    contextInjected,
    project,
    ...(nativePromptId ? { nativePromptId, nativePromptCurrent: nativePromptCurrentFor(promptNumber) } : {}),
  };
}

/**
 * A skip because the user deleted the session is logged with its reason,
 * never silent: what was kept out, and why it could not be new work.
 */
export function logDeletedSessionSkip(
  what: string,
  why: 'not_newer_than_deletion' | 'session_not_recaptured',
  platformSource: string,
  contentSessionId: string,
  detail: Record<string, unknown> = {},
): void {
  logger.info('INGEST', `Skipped ${what}: its session was deleted (${why})`, {
    reason: 'session_deleted', why, platformSource, contentSessionId, ...detail,
  });
}

/** How long after a tool use its live capture may still arrive. */
const LIVE_CAPTURE_DELAY_MAX_MS = 60_000;

/**
 * When a tool use captured live happened, by the hook's own clock: the worker
 * can store it a moment later, after the host has gone on, and the Wire Gateway
 * finds a Codex script's calls by when they ran (getScriptCallObservations).
 * Undefined, so the time of storing, for an older event (an imported transcript).
 */
export function liveEventTime(eventOccurredAtEpochMs: number | null | undefined, nowEpochMs: number): number | undefined {
  if (typeof eventOccurredAtEpochMs !== 'number') return undefined;
  const delayMs = nowEpochMs - eventOccurredAtEpochMs;
  return delayMs >= 0 && delayMs <= LIVE_CAPTURE_DELAY_MAX_MS ? eventOccurredAtEpochMs : undefined;
}

function missingCodexPrompt(
  store: SessionStore, sessionDbId: number | null, promptNumber: number, platform: string, id: unknown,
): boolean {
  return platform === 'codex' && typeof id === 'string' && /^codex-turn:[\w-]{1,128}:[a-f0-9]{64}$/.test(id)
    && (sessionDbId === null || !store.hasNativePrompt(sessionDbId, promptNumber, id));
}

export interface ObservationPayload {
  unconfirmedCodexPromptId?: string;
  contentSessionId: string;
  toolName: string;
  /** Host spelling before semantic normalization, used only for exclusion matching. */
  nativeToolName?: string;
  /** `mcp__<server>__<tool>`, when `toolName` alone does not say which app the tool belongs to. */
  mcpToolName?: string;
  toolInput?: unknown;
  toolResponse?: unknown;
  cwd?: string;
  platformSource?: string;
  telemetryPlatformSource?: string;
  /** Direct live callbacks retain their original time without changing memory prompt lookup. */
  telemetryToolEpochMs?: number;
  agentId?: string;
  agentType?: string;
  toolUseId?: string;
  /** Per-session observer account (#6996); only honored with the opt-in on. */
  observerClaudeConfigDir?: string | null;
  mediaEventIdentity?: MediaEventIdentity;
  /**
   * The project to file the observation under when `cwd` is absent (the wire
   * gateway's `<agentId>-unattributed`). A cwd always wins: its project is
   * resolved from the checkout.
   */
  project?: string;
  /**
   * The project the turn runs in, as the host's hook resolved it. A
   * conversation can be resumed in another checkout, so neither the project it
   * started in nor the one a later prompt moved the live session to names it.
   */
  turnProject?: string;
  /**
   * Receipt join keys (frozen 2026-09-06). Both nullable and both pass-through:
   * Claude-Mem never derives them, it only echoes what a stamper supplied, so
   * `tool_uses` can be joined to an OpenRouter spend line. No cost field here —
   * dollars stay on the OR stamp / spend log.
   */
  orGenerationId?: string;
  orSessionId?: string;
  /**
   * When the hook saw the event (hook spool entries only). A spooled event can
   * be ingested long after it happened; its prompt number is the prompt that
   * was current then, not at drain time. HTTP callers omit it (= now).
   */
  enqueuedAtEpochMs?: number;
  /**
   * When the tool use happened at its source: the hook's clock, or the
   * transcript line's own timestamp (null when the line carries none). Only
   * this proves an event in a deleted session is new work after the deletion
   * (SessionStore.isBeforeSessionDeletion); arrival time does not, since a
   * transcript re-read arrives now too.
   */
  eventOccurredAtEpochMs?: number | null;
  /** Checkout branch and HEAD commit at capture (branch-scoped memory); validated before use. */
  branch?: string | null;
  commitSha?: string;
}

// Tracks sessions and checkouts that have seen any private turn per DB connection so
// Pinpoint bridge capture never reads untagged .pinpoint/traces.jsonl from a private turn.
const pinpointPrivateTurnSessions = new WeakMap<object, Set<number>>();
const pinpointPrivateTurnSessionsByCwd = new WeakMap<object, Map<string, Map<number, number>>>();

function normalizeEpochMs(value: number | null | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return value < 1_000_000_000_000 ? Math.trunc(value * 1000) : Math.trunc(value);
}

function markPinpointPrivateTurn(
  store: ReturnType<DatabaseManager['getSessionStore']>,
  sessionDbId: number,
  cwd?: string | null,
): void {
  let set = pinpointPrivateTurnSessions.get(store.db);
  if (!set) {
    set = new Set<number>();
    pinpointPrivateTurnSessions.set(store.db, set);
  }
  set.add(sessionDbId);

  const normalizedCwd = (cwd?.trim() || store.getSessionCwd(sessionDbId)?.trim() || '');
  if (normalizedCwd) {
    let cwdMap = pinpointPrivateTurnSessionsByCwd.get(store.db);
    if (!cwdMap) {
      cwdMap = new Map<string, Map<number, number>>();
      pinpointPrivateTurnSessionsByCwd.set(store.db, cwdMap);
    }
    let sessionMap = cwdMap.get(normalizedCwd);
    if (!sessionMap) {
      sessionMap = new Map<number, number>();
      cwdMap.set(normalizedCwd, sessionMap);
    }
    sessionMap.set(sessionDbId, Math.max(sessionMap.get(sessionDbId) ?? 0, Date.now()));
  }
}

function sessionHasPrivateTurn(
  store: ReturnType<DatabaseManager['getSessionStore']>,
  sessionDbId: number,
): boolean {
  if (pinpointPrivateTurnSessions.get(store.db)?.has(sessionDbId)) return true;
  try {
    const row = store.db.prepare(
      'SELECT 1 AS found FROM private_prompt_turns WHERE session_db_id = ? LIMIT 1',
    ).get(sessionDbId) as { found: number } | undefined;
    return Boolean(row?.found);
  } catch {
    return false;
  }
}

function inspectCheckoutPrivateTurnState(
  store: ReturnType<DatabaseManager['getSessionStore']>,
  sessionDbId: number,
  cwd: string | undefined,
  project: string | undefined,
  startedAtEpoch: number | undefined,
): { privateTurnOverlap: boolean; latestPrivateTurnEpoch?: number } {
  if (sessionHasPrivateTurn(store, sessionDbId)) {
    return { privateTurnOverlap: true };
  }

  let latestPriorCutoff = 0;
  const trimmedCwd = cwd?.trim() || '';
  const trimmedProject = project?.trim() && project.trim() !== 'unknown' ? project.trim() : '';

  const checkSessionOverlap = (
    otherSessionId: number,
    status: string | null | undefined,
    completedAtRaw: number | null | undefined,
    latestPrivateRaw: number | null | undefined,
  ): boolean => {
    const latestPrivate = normalizeEpochMs(latestPrivateRaw) ?? 0;
    const completedAt = normalizeEpochMs(completedAtRaw) ?? 0;
    if (otherSessionId === sessionDbId || !startedAtEpoch) return true;
    // Any still-active private session, or one that ended or ran a private turn at/after
    // this session began, overlaps this session and could have written to .pinpoint/traces.jsonl.
    if (status === 'active' || completedAt === 0 || completedAt >= startedAtEpoch || latestPrivate >= startedAtEpoch) {
      return true;
    }
    latestPriorCutoff = Math.max(latestPriorCutoff, latestPrivate, completedAt);
    return false;
  };

  if (trimmedCwd) {
    const inMemSessions = pinpointPrivateTurnSessionsByCwd.get(store.db)?.get(trimmedCwd);
    if (inMemSessions) {
      for (const [otherId, markedAt] of inMemSessions.entries()) {
        const otherRow = store.db.prepare(
          'SELECT status, completed_at_epoch FROM sdk_sessions WHERE id = ? LIMIT 1',
        ).get(otherId) as { status: string | null; completed_at_epoch: number | null } | undefined;
        if (checkSessionOverlap(otherId, otherRow?.status ?? 'active', otherRow?.completed_at_epoch, markedAt)) {
          return { privateTurnOverlap: true };
        }
      }
    }
  }

  try {
    type PrivateSessionRow = {
      id: number;
      status: string | null;
      completed_at_epoch: number | null;
      latest_private: number | null;
    };
    let rows: PrivateSessionRow[] = [];
    if (trimmedCwd && trimmedProject) {
      rows = store.db.prepare(`
        SELECT s.id, s.status, s.completed_at_epoch, MAX(p.created_at_epoch) AS latest_private
        FROM private_prompt_turns p
        INNER JOIN sdk_sessions s ON s.id = p.session_db_id
        WHERE s.cwd = ? OR s.project = ?
        GROUP BY s.id
      `).all(trimmedCwd, trimmedProject) as PrivateSessionRow[];
    } else if (trimmedCwd) {
      rows = store.db.prepare(`
        SELECT s.id, s.status, s.completed_at_epoch, MAX(p.created_at_epoch) AS latest_private
        FROM private_prompt_turns p
        INNER JOIN sdk_sessions s ON s.id = p.session_db_id
        WHERE s.cwd = ?
        GROUP BY s.id
      `).all(trimmedCwd) as PrivateSessionRow[];
    } else if (trimmedProject) {
      rows = store.db.prepare(`
        SELECT s.id, s.status, s.completed_at_epoch, MAX(p.created_at_epoch) AS latest_private
        FROM private_prompt_turns p
        INNER JOIN sdk_sessions s ON s.id = p.session_db_id
        WHERE s.project = ?
        GROUP BY s.id
      `).all(trimmedProject) as PrivateSessionRow[];
    }

    for (const r of rows) {
      if (checkSessionOverlap(r.id, r.status, r.completed_at_epoch, r.latest_private)) {
        return { privateTurnOverlap: true };
      }
    }
  } catch {
    // Ignore if private_prompt_turns table is absent on an older DB
  }

  return {
    privateTurnOverlap: false,
    ...(latestPriorCutoff > 0 ? { latestPrivateTurnEpoch: latestPriorCutoff } : {}),
  };
}

function resolvePinpointSessionContext(
  store: ReturnType<DatabaseManager['getSessionStore']>,
  sessionDbId: number,
  contentSessionId: string,
  cwd?: string | null,
): {
  memorySessionId: string;
  project?: string;
  startedAtEpoch?: number;
  privateTurnOverlap: boolean;
  latestPrivateTurnEpoch?: number;
} {
  const row = store.db.prepare(
    'SELECT memory_session_id, project, started_at_epoch, cwd FROM sdk_sessions WHERE id = ? LIMIT 1',
  ).get(sessionDbId) as {
    memory_session_id: string | null;
    project: string | null;
    started_at_epoch: number | null;
    cwd: string | null;
  } | undefined;
  let memorySessionId = row?.memory_session_id?.trim() || '';
  if (!memorySessionId) {
    memorySessionId = `pinpoint-${sessionDbId}-${contentSessionId}`;
    store.updateMemorySessionId(sessionDbId, memorySessionId);
  }
  const project = row?.project?.trim() && row.project.trim() !== 'unknown' ? row.project.trim() : undefined;
  const effectiveCwd = cwd?.trim() || row?.cwd?.trim() || undefined;
  const startedAtEpoch = normalizeEpochMs(row?.started_at_epoch);
  const privacyState = inspectCheckoutPrivateTurnState(store, sessionDbId, effectiveCwd, project, startedAtEpoch);
  return {
    memorySessionId,
    ...(project ? { project } : {}),
    ...(startedAtEpoch !== undefined ? { startedAtEpoch } : {}),
    privateTurnOverlap: privacyState.privateTurnOverlap,
    ...(privacyState.latestPrivateTurnEpoch !== undefined ? { latestPrivateTurnEpoch: privacyState.latestPrivateTurnEpoch } : {}),
  };
}

export async function ingestObservation(payload: ObservationPayload, handoff: IngestHandoff = {}): Promise<IngestResult> {
  if (isRecursiveMemoryTool(payload.toolName)) {
    return { ok: true, status: 'skipped', reason: 'memory_retrieval' };
  }
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  if (!isObserverCaptureEnabled(settings)) {
    return { ok: true, status: 'skipped', reason: 'observer_disabled' };
  }
  const { sessionManager, dbManager, eventBroadcaster, ensureGeneratorRunning } = requireIngestContext();

  const platformSource = normalizePlatformSource(payload.platformSource);
  const cwd = typeof payload.cwd === 'string' ? payload.cwd : '';
  const projectContext = cwd.trim() ? getProjectContext(cwd) : null;

  if (cwd && isProjectExcluded(cwd, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) {
    return { ok: true, status: 'skipped', reason: 'project_excluded' };
  }

  // Native todo tools are normally excluded from memory generation. Count
  // their bounded identity before that filter, but after project, agent and
  // prompt privacy checks. Do not store their contents or buy an observation.
  const trackedTool = workStateTool(payload.toolName);
  const telemetryAttribution = {
    ...payload,
    platformSource: payload.telemetryPlatformSource ?? payload.platformSource,
    enqueuedAtEpochMs: payload.telemetryToolEpochMs ?? payload.enqueuedAtEpochMs,
  };
  if (trackedTool && !shouldSkipAgentObservation(payload.agentId, payload.agentType, settings).skip) {
    try {
      const telemetryStore = dbManager.getSessionStore();
      const knownSession = telemetryStore.findSessionDbIdByContentSessionId(payload.contentSessionId, platformSource);
      const promptNumber = telemetryStore.getPromptNumberFromUserPrompts(payload.contentSessionId, knownSession ?? undefined, payload.enqueuedAtEpochMs);
      if (missingCodexPrompt(telemetryStore, knownSession, promptNumber, platformSource, payload.unconfirmedCodexPromptId)) {
        return { ok: true, status: 'skipped', reason: 'codex_prompt_unavailable' };
      }
      // Missing prompt capture is not evidence that this turn is public.
      const publicPrompt = knownSession === null ? null
        : telemetryStore.getUserPrompt(payload.contentSessionId, promptNumber, knownSession);
      if (publicPrompt?.trim() && isPublicWorkStateTurn(telemetryStore.db, telemetryAttribution)) {
        recordWorkStateTool(telemetryStore.db, telemetryAttribution, payload.toolUseId, payload.toolName, payload.toolResponse);
      }
    } catch { /* A telemetry lookup must not turn a skipped tool into an error. */ }
  }

  const filterToolName = platformSource === 'hermes'
    ? HERMES_FILTER_TOOL_NAMES.get(payload.toolName) ?? payload.toolName : payload.toolName;
  if (isToolSkipped(payload.toolName, settings.CLAUDE_MEM_SKIP_TOOLS, payload.nativeToolName)
    || isToolSkipped(filterToolName, settings.CLAUDE_MEM_SKIP_TOOLS)) {
    if (payload.toolName === 'Skill') {
      const { skill_id, skill_source } = classifySkillId(
        skillNameFromToolInput(payload.toolName, payload.toolInput),
      );
      captureEvent('skill_invoked', {
        skill_id,
        skill_source,
        skill_trigger: 'tool',
        ide: platformSource,
      });
    }
    return { ok: true, status: 'skipped', reason: 'tool_excluded' };
  }
  if (platformSource === 'kimi' && KIMI_BOOKKEEPING_TOOLS.has(payload.toolName)) {
    return { ok: true, status: 'skipped', reason: 'tool_excluded' };
  }

  if (isShellCommandSkipped(filterToolName, payload.toolInput, settings)) {
    return { ok: true, status: 'skipped', reason: 'bash_pattern_excluded' };
  }

  // #2736 — defense in depth: the hook handler already filters subagent
  // observations before this HTTP call, but skip again here so any non-hook
  // caller (direct API, future ingestion paths) is filtered before the
  // queueObservation → provider request below.
  const agentSkip = shouldSkipAgentObservation(payload.agentId, payload.agentType, settings);
  if (agentSkip.skip) {
    return { ok: true, status: 'skipped', reason: agentSkip.reason };
  }

  const store = dbManager.getSessionStore();
  const knownSessionId = projectContext ? null
    : store.findSessionDbIdByContentSessionId(payload.contentSessionId, platformSource);
  const sessionProject = knownSessionId === null ? undefined : store.getSessionById(knownSessionId)?.project;
  // Hosts without a checkout name their project at init. An empty project
  // would make cloud sync quarantine the session's content (#4772).
  // The wire gateway names one for traffic whose folder it cannot tell.
  const explicitProject = !projectContext && typeof payload.project === 'string' ? payload.project.trim() : '';
  const project = projectContext?.primary || explicitProject || sessionProject || 'unknown';

  // TeamBrain shares whole folders, so an app the person did not include is
  // not saved in a shared one: no tool_uses row, no media, no observation.
  const teamAppHold = await teamAppGate(payload.mcpToolName ?? payload.toolName, platformSource, project, settings);
  if (teamAppHold) {
    return { ok: true, status: 'skipped', reason: `team_app_${teamAppHold}` };
  }

  if (isSessionMemoryFileCall(filterToolName, payload.toolInput, platformSource)) {
    return { ok: true, status: 'skipped', reason: 'session_memory_meta' };
  }

  let sessionDbId: number;
  let promptNumber: number;
  try {
    sessionDbId = store.createSDKSession(payload.contentSessionId, project, '', undefined, platformSource, payload.eventOccurredAtEpochMs);
    if (cwd) store.setSessionCwd(sessionDbId, cwd, projectContext?.keySource);
    promptNumber = typeof handoff.promptNumber === 'number' && Number.isSafeInteger(handoff.promptNumber) && handoff.promptNumber > 0
      ? handoff.promptNumber
      : store.getPromptNumberFromUserPrompts(payload.contentSessionId, sessionDbId, payload.enqueuedAtEpochMs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === 'session_deleted') {
      logDeletedSessionSkip('a tool use', 'not_newer_than_deletion', platformSource, payload.contentSessionId, {
        toolName: payload.toolName, toolUseId: payload.toolUseId, eventOccurredAtEpochMs: payload.eventOccurredAtEpochMs ?? null,
      });
      return { ok: true, status: 'skipped', reason: 'session_deleted' };
    }
    logger.error('INGEST', 'Observation session resolution failed', {
      contentSessionId: payload.contentSessionId,
      toolName: payload.toolName,
    }, error instanceof Error ? error : new Error(message));
    return { ok: false, reason: message, status: 500 };
  }

  const privacy = PrivacyCheckValidator.checkUserPromptPrivacy(
    store,
    payload.contentSessionId,
    promptNumber,
    'observation',
    sessionDbId,
    { tool_name: payload.toolName }
  );
  if (!privacy.allow) {
    markPinpointPrivateTurn(store, sessionDbId, cwd);
    return { ok: true, status: 'skipped', reason: 'private' };
  }

  if (missingCodexPrompt(store, sessionDbId, promptNumber, platformSource, payload.unconfirmedCodexPromptId)) {
    return { ok: true, status: 'skipped', reason: 'codex_prompt_unavailable' };
  }

  // OpenClaw names the session for the agent, but reports the tool's working
  // folder as cwd. Keep the receipt and its observation in the same project,
  // even if another prompt changes the active project while the tool is queued.
  let captureProject = project;
  if (platformSource === 'openclaw') {
    const activeProject = sessionManager.getSession?.(sessionDbId)?.project;
    captureProject = activeProject && activeProject !== 'unknown'
      ? activeProject
      : store.getSessionById(sessionDbId)?.project || project;
    if (captureProject !== project) {
      const hold = await teamAppGate(payload.mcpToolName ?? payload.toolName, platformSource, captureProject, settings);
      if (hold) return { ok: true, status: 'skipped', reason: `team_app_${hold}` };
    }
  }

  if (!trackedTool && privacy.prompt.trim() && isPublicWorkStateTurn(store.db, telemetryAttribution)) {
    recordWorkStateTool(store.db, telemetryAttribution, payload.toolUseId, payload.toolName, payload.toolResponse);
  }

  // Media capture runs only after every tracking/privacy/subagent gate above
  // and before serialization, so neither the tool_uses backup nor the RAM
  // observer text ever holds a recognized image body. Capture is on by
  // default ("Keep images"); disabled capture still replaces bodies with bounded descriptors.
  // Media inference is a separate flag and is not consulted here.
  const mediaCaptureEnabled = settings.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED === 'true';
  const media = await captureObservationMedia({
    enabled: mediaCaptureEnabled,
    sessionDbId,
    contentSessionId: payload.contentSessionId,
    platformSource,
    toolUseId: payload.toolUseId,
    eventIdentity: payload.mediaEventIdentity,
    toolName: payload.toolName,
    toolInput: payload.toolInput,
    toolResponse: payload.toolResponse,
    cwd,
  }, mediaCaptureEnabled ? () => dbManager.getMediaStore() : undefined);
  // Explicit DELETE may commit while media conversion yields. Do not restore
  // its raw tool-use side index or put the stale observation into RAM.
  if (store.isBeforeSessionDeletion(platformSource, payload.contentSessionId, payload.eventOccurredAtEpochMs)) {
    logDeletedSessionSkip('a tool use (deleted during media capture)', 'not_newer_than_deletion', platformSource, payload.contentSessionId, {
      toolName: payload.toolName, toolUseId: payload.toolUseId, eventOccurredAtEpochMs: payload.eventOccurredAtEpochMs ?? null,
    });
    return { ok: true, status: 'skipped', reason: 'session_deleted' };
  }
  const cleanedToolInput = media.toolInput !== undefined
    ? stripMemoryTags(JSON.stringify(media.toolInput))
    : '{}';
  // A credential reader (`gh auth token`, `security find-generic-password -w`,
  // ...) prints a bare value no text pattern can recognize, so its response is
  // dropped whole. Before the tool_uses write and the observer queue below.
  const credentialReaderMarker = redactCredentialReaderResponse(
    shellCommandOf(filterToolName, payload.toolInput), getRedactionConfig());
  const cleanedToolResponse = credentialReaderMarker !== null
    ? JSON.stringify(credentialReaderMarker)
    : media.toolResponse !== undefined
      ? stripMemoryTags(JSON.stringify(media.toolResponse))
      : '{}';

  // Dual-write: the durable `tool_uses` side index (v51) alongside — never
  // instead of — the pending_messages → generator queue below. This is the one
  // choke point both the PostToolUse hook route and the transcript-watch
  // processor already funnel through, so the JSONL spine keeps its own path and
  // no second capture surface exists to drift.
  //
  // Best-effort by construction: an observation must still be generated if the
  // backup index write fails, so a throw here is logged and swallowed. Rows
  // without a tool_use_id are skipped by upsertToolUse (nothing to de-dupe on).
  if (payload.toolUseId) {
    try {
      store.upsertToolUse({
        toolUseId: payload.toolUseId,
        contentSessionId: payload.contentSessionId,
        sessionDbId,
        project: captureProject,
        platformSource,
        toolName: payload.toolName,
        toolInput: cleanedToolInput,
        // Layer 3's re-observation: the row links the observer's observation back to it; the archived page stays in the archive only.
        toolResponse: isTopOfMindReobservation(payload.toolName) ? TOP_OF_MIND_REOBSERVE_BACKUP : cleanedToolResponse,
        cwd: cwd || null,
        promptNumber,
        agentType: typeof payload.agentType === 'string' ? payload.agentType : null,
        agentId: typeof payload.agentId === 'string' ? payload.agentId : null,
        orGenerationId: typeof payload.orGenerationId === 'string' ? payload.orGenerationId : null,
        orSessionId: typeof payload.orSessionId === 'string' ? payload.orSessionId : null,
        mcpToolName: payload.mcpToolName ?? null,
        createdAtEpoch: liveEventTime(payload.eventOccurredAtEpochMs, Date.now()),
      });
    } catch (error) {
      // A concurrent SQLite connection can delete the session after the
      // post-capture check. The write trigger closes that final DB race.
      if (error instanceof Error && error.message === 'session_deleted') {
        logDeletedSessionSkip('a tool use (deleted before its raw backup write)', 'not_newer_than_deletion', platformSource, payload.contentSessionId, {
          toolName: payload.toolName, toolUseId: payload.toolUseId, eventOccurredAtEpochMs: payload.eventOccurredAtEpochMs ?? null,
        });
        return { ok: true, status: 'skipped', reason: 'session_deleted' };
      }
      logger.warn('INGEST', 'tool_uses backup write failed (observation still queued)', {
        sessionId: sessionDbId,
        toolName: payload.toolName,
        toolUseId: payload.toolUseId,
      }, error instanceof Error ? error : new Error(String(error)));
    }
  }

  if (isExplicitMemoryWrite(payload.toolName)) {
    // The explicit note is already stored. Its raw receipt above is useful,
    // but observing the echo would duplicate it and buy another provider call.
    return { ok: true, status: 'skipped', reason: 'explicit_memory_write' };
  }

  if (privacy.prompt.trim()) {
    archiveTool(store.db, settings, { sessionDbId, promptNumber }, payload.toolName, payload.toolUseId,
      cleanedToolInput, cleanedToolResponse, payload.eventOccurredAtEpochMs);
  }

  // Keep the raw side-index upsert above even on a replay: it may add a late
  // tool response. A terminal result marker, unlike that pre-commit raw row,
  // proves the observer result was stored before the worker buffer disappeared.
  if (payload.toolUseId) {
    try {
      if (store.hasCommittedToolUse(platformSource, payload.contentSessionId, payload.toolUseId)) {
        return { ok: true, status: 'skipped', reason: 'already_processed' };
      }
    } catch (error) {
      // A failed lookup cannot tell a replay from new work. Fail toward no
      // spend: a DB fault must never turn a replay into unrequested paid work.
      logger.error('INGEST', 'Committed tool-use lookup failed; observation skipped, not queued', {
        sessionId: sessionDbId,
        toolName: payload.toolName,
      }, error instanceof Error ? error : new Error(String(error)));
      return { ok: true, status: 'skipped', reason: 'committed_lookup_failed' };
    }
  }

  // Replay recovery: a source event whose text outcome, observation rows and
  // image links already committed (media_events.result_state) is never sent
  // to the observer again; the links landed with that commit.
  if (media.eventKey) {
    const committed = committedMediaEventResult(store.db, media.eventKey);
    if (committed) {
      logger.debug('INGEST', 'Replayed media event already has a committed result; not re-queued', {
        sessionId: sessionDbId,
        resultState: committed.resultState,
        observations: committed.observationIds.length,
      });
      return { ok: true, status: 'skipped', reason: 'already_processed' };
    }
  }

  // After the raw side-index upsert and the committed-result checks above, so
  // a replay still records a late tool response and reports already_processed
  // where a terminal marker exists. A tool use that already produced an
  // observation is done. The queue's own
  // dedupe (SessionMessageBuffer) lasts one worker lifetime, so without this
  // a replay after a restart (a re-sent spool entry, the wire gateway's
  // capture after its own restart) would be observed twice.
  if (payload.toolUseId && store.isToolUseLinkedToObservation(payload.contentSessionId, payload.toolUseId, platformSource)) {
    return { ok: true, status: 'skipped', reason: 'tool_use_already_observed' };
  }

  if (payload.enqueuedAtEpochMs !== undefined && isExpiredObserverEvent(payload.enqueuedAtEpochMs)) {
    return { ok: true, status: 'skipped', reason: 'expired_live_capture' };
  }
  if (observerUsesSessionAccount(settings)) {
    const observerClaudeConfigDir = normalizeSessionObserverConfigDir(payload.observerClaudeConfigDir);
    if (observerClaudeConfigDir !== undefined) {
      sessionManager.setObserverClaudeConfigDir(sessionDbId, observerClaudeConfigDir);
    }
  }

  if (!cwd) {
    const log = project === 'unknown' ? logger.error : logger.debug;
    log.call(logger, 'INGEST', 'Missing cwd when ingesting observation', {
      sessionId: sessionDbId,
      toolName: payload.toolName,
      project,
    });
  }
  sessionManager.recordTriageReceived?.();
  const reads = sessionManager.lastReadFingerprint;
  const rulesEnabled = settings.CLAUDE_MEM_WRITE_TRIAGE_RULES === 'true';
  // Redelivery of a live claim is not a new read and cannot earn a completion receipt.
  if (rulesEnabled && payload.toolUseId && sessionManager.getMessageBuffer().hasSeenToolUse(sessionDbId, payload.toolUseId)) {
    return { ok: true, status: 'skipped', reason: 'duplicate_or_live_buffer_limit' };
  }
  const prevRead = reads?.get(sessionDbId);
  const prevReadSurvives = prevRead !== undefined && (
    sessionManager.getMessageBuffer().getMessagesByIds(sessionDbId, [prevRead.messageId]).length > 0
    || (prevRead.toolUseId ? store.hasCommittedToolUse(platformSource, payload.contentSessionId, prevRead.toolUseId) : false)
  );
  const rule = rulesEnabled && !media.refs.length
    ? evaluateWriteTriageRule({ ...payload, promptNumber, cwd }, prevReadSurvives ? prevRead.fingerprint : undefined)
    : undefined;
  if (rule?.action === 'skip') {
    if (payload.toolUseId) {
      try {
        store.markCommittedToolUses({
          platformSource, contentSessionId: payload.contentSessionId, toolUseIds: [payload.toolUseId],
        });
      } catch {
        logger.warn('DB', 'Could not save the completion receipt for a triaged tool use', { sessionDbId });
      }
    }
    if (!rule.readFingerprint) reads.delete(sessionDbId);
    sessionManager.recordTriageRuleSkipped();
    return { ok: true, status: 'skipped', reason: 'write_triage_rule' };
  }
  reads?.delete(sessionDbId);
  const queuedMessageId = sessionManager.queueObservation(sessionDbId, {
    ...(payload.mcpToolName ? { mcpToolName: payload.mcpToolName } : {}),
    captureProject: platformSource === 'openclaw' || (platformSource === 'codex' && projectContext?.primary) ? captureProject : payload.turnProject,
    tool_name: payload.toolName,
    tool_input: cleanedToolInput,
    tool_response: cleanedToolResponse,
    prompt_number: promptNumber,
    userRequest: privacy.prompt,
    cwd,
    agentId: typeof payload.agentId === 'string' ? payload.agentId : undefined,
    agentType: typeof payload.agentType === 'string' ? payload.agentType : undefined,
    toolUseId: typeof payload.toolUseId === 'string' ? payload.toolUseId : undefined,
    ...(sanitizeGitHeadFields(payload.branch, payload.commitSha) ?? {}),
    ...(media.refs.length ? { mediaRefs: media.refs, mediaEventKey: media.eventKey } : {}),
    ...(media.failures.length ? { mediaFailures: media.failures } : {}),
  }, payload.enqueuedAtEpochMs);
  if (queuedMessageId === 0) return { ok: true, status: 'skipped', reason: 'duplicate_or_live_buffer_limit' };
  if (rule?.readFingerprint) {
    reads.set(sessionDbId, {
      fingerprint: rule.readFingerprint,
      messageId: queuedMessageId,
      toolUseId: typeof payload.toolUseId === 'string' ? payload.toolUseId : undefined,
    });
  }
  // Enqueued: the hand-off point. Synchronously, before the generator kick.
  handoff.markHandedOff?.();
  // A session that runs GStack records GStack's decisions, unless its project
  // picked a mode. Synchronous, so a running generator ends at the boundary
  // before this very command and the fresh one observes it in GStack mode.
  // A global mode that already records GStack (gstack, gstack--chill, ...) is kept.
  if (isGstackCommand(filterToolName, payload.toolInput) && !isGstackModeId(ModeManager.getInstance().getActiveModeId())) {
    sessionManager.setSessionMode(sessionDbId, GSTACK_MODE_ID, 'gstack');
  }

  await ensureGeneratorRunning?.(sessionDbId, 'observation');
  eventBroadcaster.broadcastObservationQueued(sessionDbId);

  return { ok: true, sessionDbId };
}


/**
 * Top of mind's layer 3 hands a re-observation to the observer here: one tool
 * event through ingestObservation, the same ingest and queue every
 * PostToolUse event takes, so the observer re-observes the archived work under
 * its own rules (provider, quota cooldown, capture off switch, <private>,
 * excluded projects and tools) and writes the observation itself.
 */
export async function reobserveThroughObserver(input: Layer3Reobservation): Promise<Layer3Handoff> {
  // Filed under the missed turn by number, never by time: a late Stop, a private next prompt or a
  // later prompt dated earlier cannot move it to another turn. That turn's own <private> decides.
  const store = requireIngestContext().dbManager.getSessionStore();
  const sessionDbId = store.findSessionDbIdByContentSessionId(input.contentSessionId, input.platformSource);
  if (sessionDbId === null) return { queued: false, reason: 'unknown_session' };
  if (!store.getUserPrompt(input.contentSessionId, input.promptNumber, sessionDbId)?.trim()) return { queued: false, reason: 'private' };
  const result = await ingestObservation({
    contentSessionId: input.contentSessionId, platformSource: input.platformSource, toolName: input.toolName,
    toolInput: input.toolInput, toolResponse: input.toolResponse, toolUseId: input.toolUseId,
    ...(input.cwd ? { cwd: input.cwd } : {}),
  }, { promptNumber: input.promptNumber });
  if (!result.ok) return { queued: false, reason: result.reason };
  return 'status' in result ? { queued: false, reason: result.reason } : { queued: true };
}

/**
 * Outcome of the session-scoped ingests (summarize, session end). `unknown_session`
 * is distinct from `skipped`: the session's init may simply not have landed yet,
 * so a durable caller (the hook spool drain) keeps the request and retries.
 */
export type SessionIngestOutcome =
  | { status: 'accepted' }
  | { status: 'skipped'; reason: string }
  | { status: 'unknown_session' };

export interface SummarizePayload {
  unconfirmedCodexPromptId?: string;
  transcriptTurn?: TranscriptTurn;
  contentSessionId: string;
  /** Already normalized (normalizePlatformSource). */
  platformSource: string;
  lastAssistantMessage?: string;
  agentId?: string;
  observedModel?: string;
  observedBilling?: string;
  /** Per-session observer account (#6996); only honored with the opt-in on. */
  observerClaudeConfigDir?: string | null;
  /** The checkout, from hosts that cannot check exclusions themselves. */
  cwd?: string;
  /** The project the turn ran in; see ObservationPayload.turnProject. */
  turnProject?: string;
  /** When the hook saw the Stop (hook spool entries only); see ObservationPayload. */
  enqueuedAtEpochMs?: number;
  /** Checkout branch and HEAD commit at the Stop (branch-scoped memory); validated before use. */
  branch?: string | null;
  commitSha?: string;
}

export async function ingestSummarize(
  payload: SummarizePayload,
  deps: IngestContext = requireIngestContext(),
  handoff: IngestHandoff = {},
): Promise<SessionIngestOutcome> {
  const { sessionManager, dbManager, eventBroadcaster, ensureGeneratorRunning } = deps;
  const { contentSessionId, platformSource, observedModel, observedBilling } = payload;

  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  if (!isObserverCaptureEnabled(settings)) {
    return { status: 'skipped', reason: 'observer_disabled' };
  }

  if (payload.agentId) {
    return { status: 'skipped', reason: 'subagent_context' };
  }

  const store = dbManager.getSessionStore();

  // Summarize only a session the worker knows. Creating a row here gave every
  // idle turn of a session nothing else recorded (an excluded checkout, a
  // skipped init) an empty-project row and a paid observer call (R5-1).
  // A deleted session has a row again only once new work recreated it.
  const sessionDbId = store.findSessionDbIdByContentSessionId(contentSessionId, platformSource);
  if (sessionDbId === null) {
    if (store.isSessionDeleted(platformSource, contentSessionId)) {
      logDeletedSessionSkip('a summary request', 'session_not_recaptured', platformSource, contentSessionId);
      return { status: 'skipped', reason: 'session_deleted' };
    }
    return { status: 'unknown_session' };
  }

  // An excluded checkout is never summarized, even one excluded after its
  // session began (R5-1). A host that cannot check the user's exclusions
  // itself sends its checkout; without one, the checkout the session was
  // recorded in is checked.
  const requestCwd = typeof payload.cwd === 'string' ? payload.cwd.trim() : '';
  const checkoutCwd = requestCwd || store.getSessionCwd(sessionDbId);
  if (checkoutCwd) {
    if (isProjectExcluded(checkoutCwd, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) {
      return { status: 'skipped', reason: 'project_excluded' };
    }
  }

  if (observedModel || observedBilling) {
    store.setSessionObservedMetadata(sessionDbId, observedModel, observedBilling);
    const active = sessionManager.getSession(sessionDbId);
    if (active) {
      if (observedModel) active.observedModel = observedModel;
      if (observedBilling) active.observedBilling = observedBilling;
    }
  }

  const promptNumber = store.getPromptNumberFromUserPrompts(
    contentSessionId, sessionDbId, payload.enqueuedAtEpochMs,
    // A summary belongs to the turn whose reply it summarizes. With the Stop
    // hook's enqueue time that turn resolves at or before it, private anchor
    // included, so a private turn's own summary is dropped. Without a time
    // there is no moment to place, so it is filed under the last recorded turn
    // as before: a late Stop must not be mistaken for a private turn that has
    // since started.
    { includePrivateTurns: payload.enqueuedAtEpochMs !== undefined });

  const privacy = PrivacyCheckValidator.checkUserPromptPrivacy(
    store,
    contentSessionId,
    promptNumber,
    'summarize',
    sessionDbId
  );
  if (!privacy.allow) {
    markPinpointPrivateTurn(store, sessionDbId, checkoutCwd);
    return { status: 'skipped', reason: 'private' };
  }

  if (missingCodexPrompt(store, sessionDbId, promptNumber, platformSource, payload.unconfirmedCodexPromptId)) {
    return { status: 'skipped', reason: 'codex_prompt_unavailable' };
  }

  const cleanedLastAssistantMessage = payload.lastAssistantMessage
    ? stripMemoryTags(String(payload.lastAssistantMessage))
    : payload.lastAssistantMessage;
  // Layer 3: the reply is kept as evidence even when the summary below is
  // skipped for age. A transcript is stored words, not a model call.
  keepTurnTranscript(store.db, settings, {
    sessionDbId, promptNumber, role: 'assistant', text: cleanedLastAssistantMessage,
  });
  if (privacy.prompt.trim() && cleanedLastAssistantMessage) {
    archiveReply(store.db, settings, { sessionDbId, promptNumber }, cleanedLastAssistantMessage, payload.transcriptTurn);
    // Layer 3: the turn can be re-read now. Only a turn whose ask wrote a real miss is ever re-observed.
    try { deps.onTurnArchived?.({ sessionDbId, contentSessionId, promptNumber, platformSource }); }
    catch (error) {
      logger.debug('SESSION', 'Top of mind layer 3 could not schedule this turn', { sessionId: sessionDbId },
        error instanceof Error ? error : new Error(String(error)));
    }
  }
  if (payload.enqueuedAtEpochMs !== undefined && isExpiredObserverEvent(payload.enqueuedAtEpochMs)) {
    return { status: 'skipped', reason: 'expired_live_capture' };
  }
  if (observerUsesSessionAccount(settings)) {
    const observerClaudeConfigDir = normalizeSessionObserverConfigDir(payload.observerClaudeConfigDir);
    if (observerClaudeConfigDir !== undefined) {
      sessionManager.setObserverClaudeConfigDir(sessionDbId, observerClaudeConfigDir);
    }
  }
  const gitHead = sanitizeGitHeadFields(payload.branch, payload.commitSha);

  // Opt-in Pinpoint bridge: capture ONLY on Stop (never swallow individual tool calls in
  // ingestObservation), and skip passive summarization ONLY when saveMemory really inserted
  // a new observation row. Mark the Stop handed off so spooled retries do not re-queue it.
  const pinpointConfig = resolvePinpointBridgeConfig(process.env, settings);
  if (pinpointConfig.enabled && checkoutCwd) {
    const sessionProject = store.getSessionById(sessionDbId)?.project;
    const sessionMeta = resolvePinpointSessionContext(store, sessionDbId, contentSessionId, checkoutCwd);
    if (!sessionMeta.privateTurnOverlap) {
      const captured = capturePinpointTraceMemory(dbManager, sessionProject || 'claude-mem', {
        cwd: checkoutCwd,
        project: sessionProject || undefined,
        platformSource,
        memorySessionId: sessionMeta.memorySessionId,
        promptNumber,
        sessionStartedAtEpoch: sessionMeta.startedAtEpoch,
        latestPrivateTurnEpoch: sessionMeta.latestPrivateTurnEpoch,
        privateTurnOverlap: sessionMeta.privateTurnOverlap,
        ...(gitHead ? { branch: gitHead.branch, commitSha: gitHead.commitSha } : {}),
        env: process.env,
        settings,
      });
      if (captured.captured && captured.inserted && !captured.duplicate && pinpointConfig.skipObserver) {
        handoff.markHandedOff?.();
        logger.debug('INGEST', 'Skipped passive summarize after Pinpoint bridge inserted new trace memory', {
          sessionId: sessionDbId,
          observationId: captured.observationId,
        });
        return { status: 'skipped', reason: 'pinpoint_bridge_captured' };
      }
    }
  }
  const queuedMessageId = sessionManager.queueSummarize(sessionDbId, cleanedLastAssistantMessage, promptNumber, payload.enqueuedAtEpochMs, payload.cwd,
    gitHead, privacy.prompt, payload.turnProject, observedModel);
  if (queuedMessageId === 0) return { status: 'skipped', reason: 'live_buffer_limit' };
  // Enqueued: the hand-off point. Synchronously, before the generator kick.
  handoff.markHandedOff?.();

  // Match the queued summary. A delayed Codex Stop can name an older checkout,
  // and the active session can move again while the generator starts.
  const observe = shouldObserveConversation(settings);
  const captureProject = observe && platformSource === 'codex'
    ? (requestCwd ? getProjectContext(payload.cwd).primary : sessionManager.getSession?.(sessionDbId)?.project)
    : payload.turnProject;

  await ensureGeneratorRunning?.(sessionDbId, 'summarize');

  eventBroadcaster.broadcastSummarizeQueued();

  // TITANS: one live conversation-observation request for this turn, never
  // awaited, never queued. Its own gates skip it when off, busy or unhealthy.
  if (observe) {
    void observeConversationTurn(
      {
        store,
        settings,
        observer: sessionManager.getConversationObserver?.(),
        // The session's own mode (project or GStack), so its concepts match what startup reads back.
        mode: () => resolveSessionMode(sessionManager.getSession?.(sessionDbId)),
      },
      { sessionDbId, promptNumber, assistantText: cleanedLastAssistantMessage, gitHead, captureProject, observedModel },
    ).catch(error => {
      logger.warn('SESSION', 'Conversation observation skipped after an error', { sessionId: sessionDbId },
        error instanceof Error ? error : new Error(String(error)));
    });
  }

  return { status: 'accepted' };
}

export interface SessionEndPayload {
  contentSessionId: string;
  /** Already normalized (normalizePlatformSource). */
  platformSource: string;
}

export interface DeliverablesIngestResult {
  status: 'accepted' | 'skipped';
  reason?: 'project_excluded' | 'private' | 'session_deleted';
  stored: number;
  duplicates: number;
  /** Copies this worker cannot open (not a file on its disk inside the deliverables directory): logged, not recorded. */
  unavailable: number;
}

/**
 * Records the bucket copies a Stop (or SubagentStop) hook made
 * (src/cli/deliverables-capture.ts). The files are already in the bucket; this
 * only writes the rows My Work links, and only for copies on this worker's own
 * disk: a hook on another host names paths this worker cannot open, and a row
 * for one would be a link that never works. A turn whose prompt was entirely
 * <private> records nothing, the rule observations and summaries follow; the
 * hook checks that before copying, this guards every other caller. A copy the
 * hook could not make is logged here too, so a missing deliverable is explained
 * in the worker log.
 */
export function ingestDeliverables(
  payload: SpooledDeliverablesPayload & { enqueuedAtEpochMs?: number },
  dbManager: DatabaseManager = requireIngestContext().dbManager,
  handoff: IngestHandoff = {},
): DeliverablesIngestResult {
  const { contentSessionId, cwd, project, agentId, files, errors } = payload;
  const platformSource = normalizePlatformSource(payload.platformSource);
  const nothing = { stored: 0, duplicates: 0, unavailable: 0 };

  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  if (cwd && isProjectExcluded(cwd, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) {
    return { status: 'skipped', reason: 'project_excluded', ...nothing };
  }
  for (const failure of errors ?? []) {
    logger.warn('HOOK', 'A deliverable was not copied into the project bucket', { project, sourcePath: failure.sourcePath, error: failure.error });
  }

  const store = dbManager.getSessionStore();
  const sessionDbId = store.findSessionDbIdByContentSessionId(contentSessionId, platformSource);
  const sessionDeleted = store.isSessionDeleted(platformSource, contentSessionId);
  if (sessionDeleted && sessionDbId === null) {
    logDeletedSessionSkip('a deliverables record', 'session_not_recaptured', platformSource, contentSessionId, { files: files.length });
    return { status: 'skipped', reason: 'session_deleted', ...nothing };
  }
  if (sessionDbId !== null) {
    const promptNumber = store.getPromptNumberFromUserPrompts(contentSessionId, sessionDbId, payload.enqueuedAtEpochMs);
    const privacy = PrivacyCheckValidator.checkUserPromptPrivacy(store, contentSessionId, promptNumber, 'deliverables', sessionDbId);
    if (!privacy.allow) {
      return { status: 'skipped', reason: 'private', ...nothing };
    }
  }

  const ids: number[] = [];
  let stored = 0;
  let duplicates = 0;
  let unavailable = 0;
  let beforeDeletion = 0;
  const reviewChanges = store.db.transaction(() => {
    for (const file of files) {
      // A recreated session takes only deliverables made after the deletion.
      if (sessionDeleted && store.isBeforeSessionDeletion(platformSource, contentSessionId, file.occurredAtEpoch)) {
        beforeDeletion++;
        continue;
      }
      if (!safeReviewBucketPath(file.bucketPath)) {
        unavailable++;
        logger.warn('HOOK', 'A deliverable names a bucket copy this worker cannot open; not recorded', { project, bucketPath: file.bucketPath, sourcePath: file.sourcePath });
        continue;
      }
      const result = store.recordDeliverable({
        project,
        contentSessionId,
        platformSource,
        agentId: agentId ?? null,
        title: file.title,
        kind: file.kind,
        sourcePath: file.sourcePath,
        bucketPath: file.bucketPath,
        bytes: file.bytes,
        sha256: file.sha256,
        declared: file.declared,
        listName: file.list ?? null,
        field: file.field ?? null,
        toolUseId: file.toolUseId ?? null,
        occurredAtEpoch: file.occurredAtEpoch,
        createdAtEpoch: payload.enqueuedAtEpochMs,
      });
      ids.push(result.id);
      if (result.inserted) stored++;
      else duplicates++;
    }
    return admitDeliverableReviews(store, ids, settings);
  }).immediate();
  if (reviewChanges && ctx?.dbManager === dbManager) ctx.notifyReviewStackChanged?.();
  if (beforeDeletion > 0) {
    logDeletedSessionSkip(`${beforeDeletion} deliverable(s)`, 'not_newer_than_deletion', platformSource, contentSessionId);
  }
  // Every row is written: the hand-off point.
  handoff.markHandedOff?.();
  logger.info('HOOK', 'Deliverables recorded', { project, stored, duplicates, unavailable });
  return { status: 'accepted', stored, duplicates, unavailable };
}

export async function ingestSessionEnd(
  payload: SessionEndPayload,
  deps: Pick<IngestContext, 'sessionManager' | 'dbManager' | 'completionHandler' | 'hasPendingGeneratorStart'> = requireIngestContext(),
  handoff: IngestHandoff = {},
): Promise<SessionIngestOutcome> {
  const store = deps.dbManager.getSessionStore();
  const sessionDbId = store.findSessionDbIdByContentSessionId(payload.contentSessionId, payload.platformSource);
  if (sessionDbId === null) {
    if (store.isSessionDeleted(payload.platformSource, payload.contentSessionId)) {
      logDeletedSessionSkip('a session end', 'session_not_recaptured', payload.platformSource, payload.contentSessionId);
      return { status: 'skipped', reason: 'session_deleted' };
    }
    return { status: 'unknown_session' };
  }

  await deps.sessionManager.requestSessionWrapup(sessionDbId);
  const hasWork = deps.sessionManager.hasActiveOrPendingWork?.(sessionDbId)
    ?? Boolean(deps.sessionManager.getSession?.(sessionDbId)?.generatorPromise);
  if (!hasWork && !deps.hasPendingGeneratorStart?.(sessionDbId)) {
    await deps.completionHandler?.finalizeSession?.(sessionDbId);
  } else {
    deps.sessionManager.deferSessionEndCompletion?.(sessionDbId);
  }
  // Wrap-up requested (no provider-bound work follows here).
  handoff.markHandedOff?.();
  return { status: 'accepted' };
}

export interface AdvisorCallsPayload {
  contentSessionId: string;
  /** Already normalized (normalizePlatformSource). */
  platformSource: string;
  cwd?: string;
  transcriptPath?: string;
  calls: Array<{
    toolUseId: string;
    advice: string;
    advisorModel?: string | null;
    occurredAtEpoch: number;
    lastUserMessage?: string | null;
    transcriptByteOffset?: number | null;
  }>;
}

export type AdvisorCallsIngestResult =
  | { status: 'skipped'; reason: string }
  | { status: 'stored'; stored: number; duplicates: number; privateOnly: number };

export function ingestAdvisorCalls(
  payload: AdvisorCallsPayload,
  dbManager: DatabaseManager = requireIngestContext().dbManager,
  handoff: IngestHandoff = {},
): AdvisorCallsIngestResult {
  const { contentSessionId, platformSource, cwd, transcriptPath, calls } = payload;

  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  if (cwd && isProjectExcluded(cwd, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) {
    return { status: 'skipped', reason: 'project_excluded' };
  }

  // Same fallback as session init — an empty project gets quarantined by cloud sync (#4772).
  const project = typeof cwd === 'string' && cwd.trim() ? getProjectContext(cwd).primary : 'unknown';

  const store = dbManager.getSessionStore();
  // Advice given before the user deleted the session stays out; advice from
  // new work in the same conversation is recorded.
  const liveCalls = calls.filter(call => !store.isBeforeSessionDeletion(platformSource, contentSessionId, call.occurredAtEpoch));
  if (liveCalls.length < calls.length) {
    logDeletedSessionSkip(`${calls.length - liveCalls.length} advisor call(s)`, 'not_newer_than_deletion', platformSource, contentSessionId);
    if (liveCalls.length === 0) return { status: 'skipped', reason: 'session_deleted' };
  }
  let sessionDbId: number;
  try {
    sessionDbId = store.createSDKSession(contentSessionId, project, '', undefined, platformSource,
      liveCalls.length > 0 ? Math.max(...liveCalls.map(call => call.occurredAtEpoch)) : undefined);
  } catch (error) {
    if (error instanceof Error && error.message === 'session_deleted') {
      logDeletedSessionSkip('advisor calls (deleted while recording)', 'not_newer_than_deletion', platformSource, contentSessionId);
      return { status: 'skipped', reason: 'session_deleted' };
    }
    throw error;
  }

  let stored = 0;
  let duplicates = 0;
  let privateOnly = 0;
  for (const call of liveCalls) {
    // <private> content never reaches the database, the same rule as
    // prompts and tool payloads. A private originating prompt suppresses the
    // entire call, even when the resulting advice contains no tags.
    const advice = stripMemoryTags(call.advice).trim();
    if (!advice || isPrivatePrompt(call.lastUserMessage ?? '')) {
      privateOnly++;
      continue;
    }
    const lastUserMessage = call.lastUserMessage ? stripMemoryTags(call.lastUserMessage).trim() || null : null;

    const result = store.recordAdvisorCall({
      sessionDbId,
      contentSessionId,
      project,
      platformSource,
      toolUseId: call.toolUseId,
      advisorModel: call.advisorModel ?? null,
      cwd: cwd ?? null,
      lastUserMessage,
      transcriptPath: transcriptPath ?? null,
      transcriptByteOffset: call.transcriptByteOffset ?? null,
      advice,
      occurredAtEpoch: call.occurredAtEpoch,
    });

    if (result.inserted) {
      stored++;
    } else {
      duplicates++;
    }
  }

  // Every call is recorded (synchronous bun:sqlite writes): the hand-off point.
  handoff.markHandedOff?.();
  logger.debug('WORKER', 'Advisor calls ingested', { contentSessionId, stored, duplicates, privateOnly });
  return { status: 'stored', stored, duplicates, privateOnly };
}

export interface SubagentStopPayload {
  contentSessionId: string;
  platformSource: string;
  agentId: string;
  agentType?: string;
  cwd?: string;
  stoppedAtEpoch: number;
}

/**
 * Claude Code's SubagentStop: save one closed "agent-lifecycle" work-state row
 * saying this subagent stopped at the hook's time. My Work reads it as the
 * subagent's finish; a later tool call or observation from the same agent
 * means it resumed.
 */
export function ingestSubagentStop(
  payload: SubagentStopPayload,
  handoff: IngestHandoff = {},
  dbManager: DatabaseManager = requireIngestContext().dbManager,
): { status: 'stored'; entryId: number } | { status: 'skipped'; reason: string } {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  if (payload.cwd && isProjectExcluded(payload.cwd, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) {
    return { status: 'skipped', reason: 'project_excluded' };
  }
  const project = typeof payload.cwd === 'string' && payload.cwd.trim() ? getProjectContext(payload.cwd).primary : 'unknown';
  const store = dbManager.getSessionStore();
  if (store.isSessionDeleted(payload.platformSource, payload.contentSessionId)
    && store.findSessionDbIdByContentSessionId(payload.contentSessionId, payload.platformSource) === null) {
    logDeletedSessionSkip('a subagent stop', 'session_not_recaptured', payload.platformSource, payload.contentSessionId);
    return { status: 'skipped', reason: 'session_deleted' };
  }
  const fields = agentStopFields({
    platformSource: normalizePlatformSource(payload.platformSource),
    contentSessionId: payload.contentSessionId,
    agentId: payload.agentId,
    agentType: payload.agentType ?? null,
    stoppedAtEpoch: payload.stoppedAtEpoch,
    stopSource: 'subagent-stop-hook',
  });
  const entryId = dbManager.getSessionStore().appendWorkStateEntry({
    project, listName: AGENT_LIFECYCLE_LIST, fields, createdAtEpoch: payload.stoppedAtEpoch,
  });
  handoff.markHandedOff?.();
  return { status: 'stored', entryId };
}
