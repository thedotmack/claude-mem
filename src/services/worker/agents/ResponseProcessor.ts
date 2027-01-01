
import { enqueueTeamOutcomes } from '../../teambrain/automatic-filing.js';
import { enqueueAccessRequests } from '../../teambrain/access-requests.js';
import { logger } from '../../../utils/logger.js';
import { hasStorableTitle } from '../../sqlite/observations/store.js';
import { hasUnfinishedObservationBlock, parseAgentXml, type ParsedObservation, type ParsedSummary } from '../../../sdk/parser.js';
import {
  classifyObserverOutput,
  isAnthropicVerificationHoldObserverOutput,
  isAuthFailureObserverOutput,
  isContextOverflowObserverOutput,
  isOrgDisabledSubscriptionObserverOutput,
  isQuotaLimitedObserverOutput,
  isRateLimitedObserverOutput,
  isTransportFailureObserverOutput,
  previewOutput,
} from '../../../sdk/output-classifier.js';
import { updateCursorContextForProject } from '../../integrations/CursorHooksInstaller.js';
import { updateGrokContextForProject } from '../../integrations/GrokBuildRules.js';
import { updateWindsurfContextForProject } from '../../integrations/WindsurfHooksInstaller.js';
import { notifyTelegram } from '../../integrations/TelegramNotifier.js';
import { notifyNotion } from '../../integrations/NotionExporter.js';
import { notifyHindsight } from '../../integrations/HindsightExporter.js';
import { supersedeMemories } from '../memory-supersede.js';
import { notifyGbrain } from '../../integrations/GbrainExporter.js';
import { notifyGrokBotAwareness } from '../../integrations/GrokBotAwarenessPusher.js';
import { notifyGrokBotBrainbeat } from '../../integrations/GrokBotBrainbeat.js';
import { notifyGrokBotIndex } from '../../integrations/GrokBotIndexWriter.js';
import { updateFolderClaudeMdFiles } from '../../../utils/claude-md-utils.js';
import { syncRootAgentsMd } from '../../memory/agents-md-sync.js';
import { emitContextInvalidation } from '../../../shared/context-invalidation.js';
import { folderFilesOn } from '../../../shared/folder-context.js';
import { ACCESS_REQUEST_TYPE } from '../../../shared/access-requests.js';
import { getWorkerPort } from '../../../shared/worker-utils.js';
import { recordObserverFailure, recordObserverSuccess } from '../../../shared/observer-health.js';
import {
  clearQuotaCooldown,
  routeAroundUnservableProviderIfLoaded,
  syncObserverHealthQuotaCooldown,
} from '../../../shared/quota-cooldown.js';
import { recycleObserverConversation } from '../session/recycle-conversation.js';
import { OBSERVER_TEXT_RATE_LIMIT_ABORT_REASON } from '../session/abort-reason.js';
import { clearRejectedOutput, recordProviderOutputFailure, recordRejectedOutput } from '../session/OutputRecovery.js';
import { isClaimedBatchOutOfPaidSends } from '../paid-send-budget.js';
import { SettingsDefaultsManager } from '../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../shared/paths.js';
import { sessionObserverProfileKey } from '../../../shared/observer-account.js';
import type { ActiveSession, PendingMessage, PendingMessageWithId } from '../../worker-types.js';
import type { DatabaseManager } from '../DatabaseManager.js';
import type { SessionManager } from '../SessionManager.js';
import type { WorkerRef, StorageResult } from './types.js';
import { broadcastObservation, broadcastSummary } from './ObservationBroadcaster.js';
import { telemetryBuffer } from '../../telemetry/buffer.js';
import { linkAttachmentRefs, type ResponseMediaContext } from '../../media/inference.js';
import { observationMediaFromMetadata } from '../../media/feed.js';
import { captureOnlyLinkWrites, hasWaitingCaptureOnlyEvents, skippedTurnCaptureOnlyLinkWrites, withWaitingCaptureOnlyLinkWrites, writeMediaEventResults, writeObservationMediaLinks, type MediaLinkageWriteResult, type ObservationLinkWrite } from '../../media/linkage.js';
import { deriveLineAnchors, lineAnchorsForObservation, withLineAnchors, type LineAnchor } from '../../../shared/line-anchors.js';
import {
  projectToolErrorQualification,
  summarizeBatchToolErrorQualification,
  withToolErrorQualification,
} from '../../../shared/tool-error-qualification.js';
import { observationModelLabel, projectObservationProvenance, withObservationProvenance } from '../../../shared/observation-provenance.js';
import { SELECTABLE_PROVIDERS } from '../../../ui/provider-options.js';
import { normalizePlatformSource } from '../../../shared/platform-source.js';
import { hasSummaryProgress } from './summary-content.js';
import type { Database } from 'bun:sqlite';
import { resolveSessionMode } from '../session/session-mode.js';

type ObservationFileEvidenceMessage = Pick<PendingMessage, 'type' | 'tool_name' | 'tool_input' | 'tool_response'>;

export interface ObservationFileEvidence {
  files_read: string[];
  files_modified: string[];
}

const READ_TOOL_NAMES = new Set(['Read', 'read_file', 'view_file']);
// Lowercase `edit` is Qwen Code's tool id. Hermes's `patch` edits one file by
// `path`, or several with the patch text in `patch`.
const WRITE_TOOL_NAMES = new Set(['Edit', 'edit', 'MultiEdit', 'Write', 'NotebookEdit', 'write_file', 'edit_file', 'patch']);
const PATCH_TOOL_NAMES = new Set(['apply_patch', 'patch']);

export function extractObservationFileEvidence(messages: ReadonlyArray<ObservationFileEvidenceMessage>): ObservationFileEvidence {
  const filesRead: string[] = [];
  const filesModified: string[] = [];
  const seenRead = new Set<string>();
  const seenModified = new Set<string>();

  for (const message of messages) {
    if (message.type !== 'observation') {
      continue;
    }

    const toolName = typeof message.tool_name === 'string' ? message.tool_name : '';
    if (!toolName) {
      continue;
    }

    // A denied, failed or timed-out call changed nothing, so the paths in its
    // input are not evidence of a read or an edit. Cursor's postToolUseFailure
    // reports failures this way (#5371).
    if (toolResponseIndicatesError(message.tool_response)) {
      continue;
    }

    if (READ_TOOL_NAMES.has(toolName)) {
      for (const filePath of extractPathsFromToolInput(message.tool_input, 'read')) {
        pushUnique(seenRead, filesRead, filePath);
      }
    }

    if (WRITE_TOOL_NAMES.has(toolName)) {
      for (const filePath of extractPathsFromToolInput(message.tool_input, 'write', toolName)) {
        pushUnique(seenModified, filesModified, filePath);
      }
    }

    if (PATCH_TOOL_NAMES.has(toolName)) {
      for (const filePath of extractPatchPaths(message.tool_input)) {
        pushUnique(seenModified, filesModified, filePath);
      }
    }
  }

  return {
    files_read: filesRead,
    files_modified: filesModified,
  };
}

/**
 * True when a tool response is marked as an error rather than a result.
 * Pending messages store tool_response as text (ingest JSON.stringify()s it),
 * so a JSON-string response is parsed the same way tool_input is.
 */
function toolResponseIndicatesError(toolResponse: unknown): boolean {
  const record = maybeParseObject(toolResponse);
  return record !== null && (record.is_error === true || record.isError === true);
}

/**
 * Build the `observations.metadata` JSON string for one stored observation by
 * merging optional line anchors with privacy-safe tool-error qualification from
 * the claimed batch (set only when every tool call in the batch failed).
 * Returns null when neither is present.
 */
export function deriveObservationMetadata(
  observation: { files_read?: readonly string[]; files_modified?: readonly string[] },
  lineAnchors: ReadonlyArray<LineAnchor>,
  claimedMessages: ReadonlyArray<Pick<PendingMessage, 'type' | 'tool_response'>>,
  batchError: ReturnType<typeof summarizeBatchToolErrorQualification> = summarizeBatchToolErrorQualification(claimedMessages),
): string | null {
  const anchors = lineAnchorsForObservation(observation, lineAnchors);
  let metadata = anchors.length > 0 ? withLineAnchors(null, anchors) : null;
  if (batchError.hasToolError) {
    metadata = withToolErrorQualification(metadata, {
      isError: batchError.hasToolError,
      validationIssueCount: batchError.validationIssueCount,
    });
  }
  return metadata;
}

/**
 * Line anchors (#4943), opt-in with CLAUDE_MEM_LINE_ANCHORS_ENABLED: where in
 * each file the batch's successful Edit, MultiEdit and targeted Read calls
 * landed (src/shared/line-anchors.ts). Claude Code sessions only: other hosts'
 * adapters rename their own tools to these names. Off, no source file is
 * read. Runs outside the storage transaction, and a failure stores the batch
 * without anchors: it must never fail or retry a batch.
 */
function captureLineAnchors(
  messages: ReadonlyArray<PendingMessage>,
  sessionDbId: number,
  platformSource: string | undefined,
): LineAnchor[] {
  try {
    if (SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_LINE_ANCHORS_ENABLED !== 'true') return [];
    if (normalizePlatformSource(platformSource) !== 'claude') return [];
    // A denied or failed call changed nothing, as with file evidence above.
    return deriveLineAnchors(messages.filter(message => !toolResponseIndicatesError(message.tool_response)));
  } catch (error) {
    logger.debug('DB', 'Line anchors skipped for this batch', {
      sessionId: sessionDbId,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

function pushUnique(seen: Set<string>, output: string[], filePath: string): void {
  if (!seen.has(filePath)) {
    seen.add(filePath);
    output.push(filePath);
  }
}

function normalizePathValue(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  return value.trim() ? value : null;
}

function maybeParseObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed || !(trimmed.startsWith('{') || trimmed.startsWith('['))) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function extractPathsFromToolInput(
  toolInput: unknown,
  mode: 'read' | 'write',
  toolName?: string
): string[] {
  const input = maybeParseObject(toolInput);
  if (!input) {
    return [];
  }

  const paths: string[] = [];
  // A read's canonical `file_path` wins over a conflicting `path` (Kimi and
  // OpenClaw send both), so reads never take `path`. agy's `Path` argument is
  // mapped to `file_path` by its adapter (normalizeAgyToolInput).
  const directFields = mode === 'read'
    ? ['file_path', 'filePath', 'notebook_path', 'notebookPath', 'filePaths']
    : ['file_path', 'filePath', 'notebook_path', 'notebookPath', 'path', 'filePaths'];

  for (const field of directFields) {
    const value = input[field];
    if (Array.isArray(value)) {
      for (const entry of value) {
        const path = normalizePathValue(entry);
        if (path) {
          paths.push(path);
        }
      }
      continue;
    }

    const path = normalizePathValue(value);
    if (path) {
      paths.push(path);
    }
  }

  if (mode === 'write') {
    const edits = input.edits;
    if (Array.isArray(edits)) {
      for (const edit of edits) {
        if (!edit || typeof edit !== 'object') {
          continue;
        }
        const record = edit as Record<string, unknown>;
        for (const field of ['file_path', 'filePath', 'notebook_path', 'notebookPath', 'path']) {
          const path = normalizePathValue(record[field]);
          if (path) {
            paths.push(path);
          }
        }
        const patch = normalizePathValue(record.patch);
        if (patch && toolName === 'apply_patch') {
          paths.push(...extractPatchPaths(patch));
        }
      }
    }
  }

  return dedupeStable(paths);
}

function extractPatchPaths(toolInput: unknown): string[] {
  const input = maybeParseObject(toolInput);
  if (!input) {
    return typeof toolInput === 'string' ? parsePatchFiles(toolInput) : [];
  }

  const patches: string[] = [];
  // Codex's apply_patch hook carries the raw patch in tool_input.command.
  for (const field of ['patch', 'command']) {
    const patch = normalizePathValue(input[field]);
    if (patch) {
      patches.push(patch);
    }
  }

  const edits = input.edits;
  if (Array.isArray(edits)) {
    for (const edit of edits) {
      if (typeof edit === 'string') {
        patches.push(edit);
        continue;
      }
      if (!edit || typeof edit !== 'object') {
        continue;
      }
      const record = edit as Record<string, unknown>;
      const nestedPatch = normalizePathValue(record.patch);
      if (nestedPatch) {
        patches.push(nestedPatch);
      }
    }
  }

  return dedupeStable(patches.flatMap(parsePatchFiles));
}

function parsePatchFiles(patch: string): string[] {
  const files: string[] = [];
  let customPatch = false;
  let oldLines = 0;
  let newLines = 0;
  for (const line of patch.split(/\r?\n/)) {
    // Unified hunks can contain header-shaped context and +/- content. Count
    // their lines so a later file header is still recognized without treating
    // an added "++ b/path" line as another modified file.
    // A `diff --git` line always starts a new file, so overstated hunk counts
    // from a model-written diff cannot swallow the next file's headers.
    if (line.startsWith('diff --git ')) {
      oldLines = 0;
      newLines = 0;
    }
    if (oldLines > 0 || newLines > 0) {
      // An empty line is a context line whose single leading space was
      // stripped by an editor or model.
      const context = line === '' || line.startsWith(' ');
      if (context || line.startsWith('-')) oldLines--;
      if (context || line.startsWith('+')) newLines--;
      continue;
    }
    if (line === '*** Begin Patch') {
      customPatch = true;
      continue;
    }
    const customHeader = line.match(/^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/);
    if (customHeader) {
      customPatch = true;
      files.push(customHeader[1].trim());
      continue;
    }
    if (line === '*** End Patch') {
      customPatch = false;
      continue;
    }
    // Custom patch body lines use a leading space, + or -. Their file
    // directives start in column zero; +++ is never a header in this format.
    if (customPatch) continue;
    const hunk = line.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
    if (hunk) {
      oldLines = Number(hunk[1] ?? 1);
      newLines = Number(hunk[2] ?? 1);
      continue;
    }
    if (line.startsWith('+++ ')) {
      const filePath = line.slice(4).replace(/^b\//, '').trim();
      if (filePath && filePath !== '/dev/null') {
        files.push(filePath);
      }
    }
  }
  return dedupeStable(files);
}

function dedupeStable(values: string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    deduped.push(value);
  }
  return deduped;
}

function sanitizeObservationFiles(
  observations: ParsedObservation[],
  fileEvidence: ObservationFileEvidence
): ParsedObservation[] {
  return observations.map(obs => ({
    ...obs,
    files_read: mergeFileLists(fileEvidence.files_read, obs.files_read),
    files_modified: fileEvidence.files_modified,
  }));
}

function mergeFileLists(primary: string[], secondary: string[]): string[] {
  return dedupeStable([...primary, ...secondary]);
}

export interface ResponseContext {
  project: string;
  promptNumber: number;
  pendingAgentId: string | null;
  pendingAgentType: string | null;
  /**
   * The turn's source events and its request label -> (event_key,
   * attachment_id, event_label) map, frozen when the request was sent. Batch
   * labels resolve through this, never through mutable session state.
   */
  media?: ResponseMediaContext;
}

export function snapshotResponseContext(session: ActiveSession, media?: ResponseMediaContext): ResponseContext {
  return {
    project: session.project,
    promptNumber: session.lastPromptNumber,
    pendingAgentId: session.pendingAgentId ?? null,
    pendingAgentType: session.pendingAgentType ?? null,
    ...(media ? { media } : {}),
  };
}

/**
 * The durable media source events this reply answers. `attributed` events get
 * this reply's observation rows: the frozen turn events when the request
 * recorded them, otherwise every claimed event (a provider that never sends
 * images still records the text outcome). `unattributed` are other claimed
 * events confirmed with this batch; they get a result but no observation rows.
 */
interface TurnMediaEventKeys { attributed: string[]; unattributed: string[] }

/**
 * Branch-scoped memory: the checkout commit to stamp on this turn's rows.
 * Observations get one only when every claimed observation agrees (the batch
 * barrier makes that the normal case); otherwise they stay unstamped, which
 * means visible on every branch. The summary prefers its own Stop's commit.
 */
export function claimedGitHeads(claimed: PendingMessageWithId[]): {
  observations: { branch: string | null; commitSha: string } | null;
  summary: { branch: string | null; commitSha: string } | null;
} {
  const observationMessages = claimed.filter(message => message.type === 'observation');
  const first = observationMessages[0];
  const observations = first?.commitSha
    && observationMessages.every(message => message.commitSha === first.commitSha && (message.branch ?? null) === (first.branch ?? null))
    ? { branch: first.branch ?? null, commitSha: first.commitSha }
    : null;
  const stop = [...claimed].reverse().find(message => message.type === 'summarize' && message.commitSha);
  const summary = stop?.commitSha ? { branch: stop.branch ?? null, commitSha: stop.commitSha } : observations;
  return { observations, summary };
}

function claimedMessagesFor(session: ActiveSession, sessionManager: SessionManager): PendingMessageWithId[] {
  if (session.transientMessageSource) return session.transientMessageSource.getClaimedMessages();
  return typeof sessionManager.getClaimedMessages === 'function' ? sessionManager.getClaimedMessages(session.sessionDbId) : [];
}

async function confirmClaimedFor(session: ActiveSession, sessionManager: SessionManager): Promise<void> {
  if (session.transientMessageSource) {
    session.transientMessageSource.confirmClaimedMessages();
    return;
  }
  await sessionManager.confirmClaimedMessages(session.sessionDbId);
}

async function resetProcessingFor(session: ActiveSession, sessionManager: SessionManager): Promise<void> {
  if (session.transientMessageSource) {
    session.transientMessageSource.resetProcessingToPending();
    return;
  }
  await sessionManager.resetProcessingToPending(session.sessionDbId);
}

function turnMediaEventKeys(context: ResponseContext, session: ActiveSession, sessionManager: SessionManager): TurnMediaEventKeys {
  const claimed = [...new Set(claimedMessagesFor(session, sessionManager)
    .map(message => message.mediaEventKey)
    .filter((key): key is string => typeof key === 'string' && key.length > 0))];
  if (!context.media) return { attributed: claimed, unattributed: [] };
  const attributed = context.media.events.map(event => event.eventKey);
  return { attributed, unattributed: claimed.filter(key => !attributed.includes(key)) };
}

function hasMediaEvents(keys: TurnMediaEventKeys): boolean {
  return keys.attributed.length > 0 || keys.unattributed.length > 0;
}

/** A SQLite/media error code for logs; never the message, which can carry data. */
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : 'storage_unavailable';
}

/**
 * Record a confirmed-without-storage outcome (skip, dropped batch) on the
 * turn's source events before the batch is confirmed, and hand the turn's
 * images on within its prompt (capture-only linkage, a turn that stored no
 * observation). An outcome-write failure propagates to the caller; terminal
 * answered batches report the durability gap and still settle their inference
 * work. A failed link write only degrades the images to event-level.
 */
function recordSkippedMediaEvents(dbManager: DatabaseManager, keys: TurnMediaEventKeys, sessionDbId: number, promptNumber: number): void {
  if (!hasMediaEvents(keys)) return;
  const db = dbManager.getSessionStore().db;
  const linkResult = db.transaction(() => {
    writeMediaEventResults(db, [...keys.attributed, ...keys.unattributed], 'skipped', []);
    if (keys.attributed.length === 0) return null;
    return writeLinksInSavepoint(db, sessionDbId, () =>
      skippedTurnCaptureOnlyLinkWrites(db, sessionDbId, promptNumber, keys.attributed));
  })();
  if (!linkResult) return;
  logger.info('DB', 'Observation media linked capture-only (uninspected) from a turn that stored no observation', {
    sessionId: sessionDbId,
    changedRows: linkResult.changedNativeRows.length,
    eventLevelRefs: linkResult.eventLevelRefs,
  });
  if (linkResult.changedNativeRows.length > 0) dbManager.getCloudSync()?.notify();
}

/**
 * Release the quota breaker after the provider answered a turn. Codex clears
 * its breaker in query using the admitted cooldown identity: an earlier
 * response here must not erase a newer failure from a concurrent pool slot.
 * A quota-fallback run proves its own credential works, not the spent primary one.
 *
 * Every clear restates the SessionStart notice from the settings in force now.
 * Codex skips the clear here, so it restates the notice itself: otherwise a
 * Claude hold mirrored before CLAUDE_MEM_PROVIDER was switched to codex keeps
 * saying capture is paused while Codex is saving (#6372).
 */
function releaseQuotaBreaker(session: ActiveSession): void {
  if (session.currentProvider === 'codex') {
    syncObserverHealthQuotaCooldown();
  } else if (session.currentProvider && !session.claudeAuthOverride) {
    // #6996: undefined unless CLAUDE_MEM_OBSERVER_ACCOUNT=session.
    const claudeProfile = sessionObserverProfileKey(session);
    clearQuotaCooldown(session.currentProvider, {
      ...(session.observerModel ? { sessionModel: session.observerModel } : {}),
      ...(session.observerProvider ? { sessionProvider: session.observerProvider } : {}),
      ...(claudeProfile ? { claudeProfile } : {}),
    });
  }
}

/** End a turn without a memory row, keeping its source and any existing receipts. */
export async function confirmWithoutStorage(
  session: ActiveSession,
  context: ResponseContext,
  dbManager: DatabaseManager,
  sessionManager: SessionManager,
  worker: WorkerRef | undefined,
  { recordCompletion = true } = {},
): Promise<void> {
  session.lastSummaryStored = false;
  try {
    recordSkippedMediaEvents(dbManager, turnMediaEventKeys(context, session, sessionManager), session.sessionDbId, context.promptNumber);
  } catch (error) {
    // A DB failure cannot turn an answered batch into another paid request.
    // Keep original media evidence; report the missing result/link separately.
    logger.error('DB', 'Answered batch media outcome could not be saved; no inference replay', {
      sessionId: session.sessionDbId, code: errorCode(error),
    });
  }
  const toolUseIds = Array.from(new Set(
    claimedMessagesFor(session, sessionManager)
      .map(message => message.toolUseId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
  ));
  // A final answer with no memory still spent this batch's budget. Do not
  // let a later hook/transcript delivery buy another send of the same event.
  if (recordCompletion && toolUseIds.length > 0) {
    try {
      dbManager.getSessionStore().markCommittedToolUses({
        platformSource: session.platformSource,
        contentSessionId: session.contentSessionId,
        toolUseIds,
      });
    } catch (error) {
      // The live buffer still remembers these tool IDs. Durability is degraded,
      // not repaired by regenerating a response or persisting inference work.
      logger.error('DB', 'Answered batch completion receipt could not be saved; no inference replay', {
        sessionId: session.sessionDbId, code: errorCode(error),
      });
    }
  }
  session.pendingAgentId = null;
  session.pendingAgentType = null;
  await confirmClaimedFor(session, sessionManager);
  session.earliestPendingTimestamp = null;
  worker?.broadcastProcessingStatus?.();
}

/** The provider already ran. Settle the claim without a new generation or a false coverage receipt. */
export async function settleProviderOutputFailure(
  session: ActiveSession,
  previousPromptNumber: number | undefined,
  context: ResponseContext,
  dbManager: DatabaseManager,
  sessionManager: SessionManager,
  worker: WorkerRef | undefined,
): Promise<void> {
  // Without an assistant turn the next request would merge this failed prompt
  // into its own. Let it carry the user's request again if this turn introduced it.
  session.conversationHistory.pop();
  session.observerPromptNumber = previousPromptNumber;
  session.lastGeneratorActivity = Date.now();
  session.lastFinishReason = null;
  const providerIsNotServing = recordProviderOutputFailure(session);
  clearDebtForAnsweredWork(session);
  await confirmWithoutStorage(session, context, dbManager, sessionManager, worker, { recordCompletion: false });
  // One failure can be a glitch. A second in a row holds the provider briefly,
  // so fresh work goes to the fallback instead of being billed and dropped here.
  // The settled batches do not go along.
  const fallback = providerIsNotServing && session.currentProvider && !session.isTransientRecovery
    ? routeAroundUnservableProviderIfLoaded(
      session.currentProvider,
      'The provider answered two batches in a row with unusable output',
      'unavailable',
      session.observerProfile,
    )
    : null;
  if (fallback !== null) {
    session.providerSwitchPending = true;
    logger.warn('SDK', `Two billed output failures in a row; new activity goes to the ${fallback} fallback`, {
      sessionId: session.sessionDbId, provider: session.currentProvider,
    });
  } else if (session.currentProvider) {
    recordObserverFailure(session.currentProvider, 'The provider answered but its output was unusable. The batch was dropped without a retry.');
  }
}

/**
 * Inside the storeObservations transaction. The durable event results are
 * written in that outer transaction, with the observation rows. Only the
 * manifest and junction writes run in a savepoint: if they fail, the
 * observations and event results still commit, the images degrade to
 * event-level/uninspected, and replay does not ask the model again.
 */
function commitTurnMediaLinkage(
  db: Database,
  stored: StorageResult,
  storedLinks: string[][],
  media: ResponseMediaContext | undefined,
  keys: TurnMediaEventKeys,
  sessionDbId: number,
  promptNumber: number,
): MediaLinkageWriteResult | null {
  writeMediaEventResults(db, keys.attributed, stored.observationIds.length > 0 ? 'stored' : 'skipped', stored.observationIds);
  writeMediaEventResults(db, keys.unattributed, 'skipped', []);
  if (stored.observationIds.length === 0) {
    // Capture-only linkage, a turn that stored no observation: its images go
    // to the prompt's most recent observation, or wait for its next one.
    if (keys.attributed.length === 0) return null;
    return writeLinksInSavepoint(db, sessionDbId, () =>
      skippedTurnCaptureOnlyLinkWrites(db, sessionDbId, promptNumber, keys.attributed));
  }
  const inserted = stored.insertedObservationIds ?? [];
  return writeLinksInSavepoint(db, sessionDbId, () => withWaitingCaptureOnlyLinkWrites(
    db, sessionDbId, promptNumber, stored.observationIds, inserted, turnLinkWrites(db, stored, storedLinks, media, keys)));
}

/** This turn's own links: capture-only when the request carried none of its images, else the model's labels. */
function turnLinkWrites(
  db: Database,
  stored: StorageResult,
  storedLinks: string[][],
  media: ResponseMediaContext | undefined,
  keys: TurnMediaEventKeys,
): ObservationLinkWrite[] {
  if (!media?.imagesDelivered) {
    // Capture-only linkage (docs/media-contract-v1.md): the request carried
    // none of the turn's images, so every stored observation links every
    // retained image of the attributed events as uninspected.
    if (keys.attributed.length === 0) return [];
    return captureOnlyLinkWrites(db, keys.attributed, stored.observationIds, stored.insertedObservationIds ?? []);
  }
  const imageByRequestLabel = new Map(media.images.map(image => [image.requestLabel, image]));
  const inserted = new Set(stored.insertedObservationIds ?? []);
  const writes = new Map<number, ObservationLinkWrite>();
  storedLinks.forEach((requestLabels, index) => {
    const observationId = stored.observationIds[index];
    if (observationId === undefined || requestLabels.length === 0) return;
    const write = writes.get(observationId) ?? { observationId, insertedThisTurn: inserted.has(observationId), refs: [] };
    for (const requestLabel of requestLabels) {
      const image = imageByRequestLabel.get(requestLabel);
      if (!image || write.refs.some(ref => ref.id === image.attachmentId)) continue;
      write.refs.push({ id: image.attachmentId, label: image.eventLabel, inspection: 'inspected', eventKey: image.eventKey });
    }
    writes.set(observationId, write);
  });
  return [...writes.values()];
}

/** The manifest and junction writes in a savepoint of the storage transaction; a failure degrades the images to event-level. */
function writeLinksInSavepoint(
  db: Database,
  sessionDbId: number,
  buildWrites: () => ObservationLinkWrite[],
): MediaLinkageWriteResult | null {
  try {
    return db.transaction(() => {
      const writes = buildWrites();
      return writes.length === 0 ? null : writeObservationMediaLinks(db, writes);
    })();
  } catch (error) {
    logger.error('DB', 'Observation media links were not written; images stay event-level and uninspected', {
      sessionId: sessionDbId,
      code: errorCode(error),
    });
    return null;
  }
}

/**
 * An accepted reply proves the conversation fits and the provider is alive, so
 * the overflow, stall, rate-limit and unattended-gateway-resume debts reset — but only when the reply answered queued
 * work. The init prompt is answered on every fresh generation, so letting it
 * reset the debt meant an oversized message or a too-small budget went
 * init -> reset -> recycle -> restart forever and never reached the exhausted
 * pause (#4066). With the Claude feed paced to one unanswered prompt,
 * lastGeneratorSource names the prompt this reply answers.
 */
/**
 * Drifted replies allowed in a row before the generation is ended so the next
 * one starts from the schema. A clean reply resets the count.
 */
const MAX_CONSECUTIVE_SCHEMA_DRIFTS = 3;

/**
 * A reply that drifted off the observation schema (#3461: `<kind>`/`<detail>`
 * for `<type>`/`<title>`). Its rows were salvaged and stored, so nothing is
 * asked again; what must not survive is the drifted turn itself — left in the
 * conversation, it is the example the model copies for the rest of the
 * generation. Replace it with the canonical XML of what was stored, remind the
 * next observation prompt of the schema, and after
 * MAX_CONSECUTIVE_SCHEMA_DRIFTS in a row end the generation (abort reason
 * 'drift', preserved) so the next one starts clean.
 */
function correctSchemaDrift(
  session: ActiveSession,
  text: string,
  observations: ParsedObservation[],
  driftedTags: string[],
  agentName: string,
): void {
  session.consecutiveSchemaDrifts = (session.consecutiveSchemaDrifts ?? 0) + 1;
  const history = session.conversationHistory;
  for (let index = history.length - 1; index >= 0; index--) {
    if (history[index].role === 'assistant' && history[index].content === text) {
      history[index] = { role: 'assistant', content: observations.map(renderObservationXml).join('\n') };
      break;
    }
  }
  session.observerSchemaReminder = true;
  logger.warn('PARSER', `${agentName} reply used tags outside the observation schema; stored the salvaged rows and corrected the turn`, {
    sessionId: session.sessionDbId,
    driftedTags,
    consecutiveSchemaDrifts: session.consecutiveSchemaDrifts,
  });

  if (session.consecutiveSchemaDrifts >= MAX_CONSECUTIVE_SCHEMA_DRIFTS) {
    logger.error('PARSER', `${agentName} drifted off the observation schema ${session.consecutiveSchemaDrifts} times in a row; starting a fresh generation`, {
      sessionId: session.sessionDbId,
      driftedTags,
    });
    session.consecutiveSchemaDrifts = 0;
    session.abortReason = 'drift:observer_schema';
    try {
      session.abortController.abort();
    } catch {
      // best-effort; AbortController.abort() should not throw in normal use.
    }
  }
}

function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** One stored observation in the schema's own XML, for the corrected turn. */
function renderObservationXml(observation: ParsedObservation): string {
  const field = (name: string, value: string | null) =>
    value ? `  <${name}>${escapeXmlText(value)}</${name}>` : null;
  const list = (wrapper: string, element: string, values: string[]) =>
    values.length > 0
      ? `  <${wrapper}>${values.map(value => `<${element}>${escapeXmlText(value)}</${element}>`).join('')}</${wrapper}>`
      : null;
  return [
    '<observation>',
    field('type', observation.type),
    field('title', observation.title),
    field('subtitle', observation.subtitle),
    list('facts', 'fact', observation.facts),
    field('narrative', observation.narrative),
    list('concepts', 'concept', observation.concepts),
    list('files_read', 'file', observation.files_read),
    list('files_modified', 'file', observation.files_modified),
    '</observation>',
  ].filter((line): line is string => line !== null).join('\n');
}

/**
 * Whether the next observation prompt should restate the schema, after a
 * drifted reply. Reading it consumes it: one reminder per drift.
 */
export function takeObserverSchemaReminder(session: ActiveSession): boolean {
  const remind = session.observerSchemaReminder === true;
  session.observerSchemaReminder = false;
  return remind;
}

function clearDebtForAnsweredWork(session: ActiveSession): void {
  if (session.lastGeneratorSource === 'init') return;
  session.consecutiveContextOverflows = 0;
  session.consecutiveResponseStalls = 0;
  session.consecutiveSdkStreamExits = 0;
  session.consecutiveRateLimitResumes = 0;
  session.consecutiveUnattendedGatewayResumes = 0;
}

/** finish_reason values that mean the reply hit its output-token cap (OpenAI-style and Gemini). */
export function isOutputCapFinishReason(finishReason: string | null | undefined): boolean {
  const reason = (finishReason ?? '').trim().toLowerCase();
  return reason === 'length' || reason === 'max_tokens';
}

export { hasUnfinishedObservationBlock } from '../../../sdk/parser.js';

export async function processAgentResponse(
  text: string,
  session: ActiveSession,
  dbManager: DatabaseManager,
  sessionManager: SessionManager,
  worker: WorkerRef | undefined,
  discoveryTokens: number,
  originalTimestamp: number | null,
  agentName: string,
  projectRoot?: string,
  modelId?: string,
  responseContext?: ResponseContext,
  /** Why an empty turn was empty (block kinds only, never content), for the idle WARN line. */
  emptyOutputReason?: string
): Promise<StorageResult | null> {
  const processingStartedAt = Date.now();
  session.lastGeneratorActivity = Date.now();
  const context = responseContext ?? snapshotResponseContext(session);
  // Scoped to the reply that produced `text`: consumed here, before any branch,
  // so a later reply (from any provider) never reads one an earlier turn set.
  const finishReason = session.lastFinishReason ?? null;
  session.lastFinishReason = null;

  // Classify rejections BEFORE growing the window. "Prompt is too long", quota
  // prose and auth prose are refusals, not conversational turns; appending them
  // makes the next request strictly larger than the one that just failed, which
  // is how an overflowed session could never recover on its own (#3800).
  const isRejectionProse =
    !!text &&
    (isContextOverflowObserverOutput(text) ||
      isQuotaLimitedObserverOutput(text) ||
      isRateLimitedObserverOutput(text) ||
      isAnthropicVerificationHoldObserverOutput(text) ||
      isAuthFailureObserverOutput(text) ||
      isTransportFailureObserverOutput(text));

  if (text && !isRejectionProse) {
    session.conversationHistory.push({ role: 'assistant', content: text });
  }

  const parsed = parseAgentXml(text, session.contentSessionId, { mode: resolveSessionMode(session) });

  // Provider enum for telemetry, derived once so the invalid-output and
  // success paths stamp the same value.
  const providerName =
    session.currentProvider ??
    ({ SDK: 'claude', Gemini: 'gemini', OpenRouter: 'openrouter' } as Record<string, string>)[agentName] ??
    'claude';

  if (!parsed.valid) {
    // The conversation filled up. Retire it and start a fresh generation
    // seeded with this session's own observations, rather than re-queueing into
    // a conversation that can only keep growing.
    if (isContextOverflowObserverOutput(text)) {
      await recycleObserverConversation(
        session,
        sessionManager,
        worker,
        'refused',
        `${agentName} refused the prompt as too long: ${previewOutput(text)}`,
      );
      return null;
    }

    if (isQuotaLimitedObserverOutput(text)) {
      logger.warn('PARSER', `${agentName} returned quota-limit prose — pausing generator and preserving queued batch`, {
        sessionId: session.sessionDbId,
        outputClass: 'prose',
        preview: previewOutput(text),
      });

      await resetProcessingFor(session, sessionManager);
      session.abortReason = 'quota:observer_text';
      try {
        session.abortController.abort();
      } catch {
        // best-effort; AbortController.abort() should not throw in normal use.
      }
      worker?.broadcastProcessingStatus?.();
      return null;
    }

    // A 429 the CLI wrote as the reply (#5428). The provider never ran the
    // batch, so confirming it would lose the work; it is a throttle, not a
    // spent allowance, so it pauses under its own 'rate_limit' category and
    // the runner books the short rate-limit window a thrown 429 gets.
    if (isRateLimitedObserverOutput(text)) {
      logger.warn('PARSER', `${agentName} returned a rate-limit reply — pausing generator and preserving queued batch`, {
        sessionId: session.sessionDbId,
        outputClass: 'prose',
        preview: previewOutput(text),
      });

      await resetProcessingFor(session, sessionManager);
      session.abortReason = OBSERVER_TEXT_RATE_LIMIT_ABORT_REASON;
      try {
        session.abortController.abort();
      } catch {
        // best-effort; AbortController.abort() should not throw in normal use.
      }
      worker?.broadcastProcessingStatus?.();
      return null;
    }

    if (isAnthropicVerificationHoldObserverOutput(text)) {
      await resetProcessingFor(session, sessionManager);
      session.abortReason = 'auth:observer_verification_hold';
      try {
        session.abortController.abort();
      } catch {
        // best-effort; AbortController.abort() should not throw in normal use.
      }
      worker?.broadcastProcessingStatus?.();
      worker?.recordAiInteraction?.({ success: false, error: 'unauthenticated', provider: providerName });
      // Do not log the response preview: its verification URL contains an account identifier.
      logger.error('PARSER', `${agentName} refused: Claude account verification is required; new work can be captured after verification`, {
        sessionId: session.sessionDbId,
        outputClass: 'prose',
        remediation: 'anthropic_verification_portal',
      });
      return null;
    }

    if (isAuthFailureObserverOutput(text)) {
      // An org that disabled subscription access is refused like a signed-out
      // observer, but /login cannot fix it (#4677): keep it apart so the
      // runner books the API-key / admin remedy instead.
      const orgDisabledSubscription = isOrgDisabledSubscriptionObserverOutput(text);
      await resetProcessingFor(session, sessionManager);
      session.abortReason = orgDisabledSubscription ? 'auth:observer_org_policy' : 'auth:observer_text';
      try {
        session.abortController.abort();
      } catch {
        // best-effort; AbortController.abort() should not throw in normal use.
      }
      worker?.broadcastProcessingStatus?.();
      // /api/health's ai.lastInteraction: the observer is signed out and will
      // keep producing nothing until re-auth, so say so instead of "ok".
      worker?.recordAiInteraction?.({ success: false, error: 'unauthenticated', provider: providerName });
      logger.error('PARSER', orgDisabledSubscription
        ? `${agentName} refused: the organization has disabled Claude subscription access; pending inputs will be discarded`
        : `${agentName} authentication failed; check provider access before starting new work`, {
        sessionId: session.sessionDbId,
        outputClass: 'prose',
        remediation: orgDisabledSubscription ? 'api_key_or_admin' : '/login',
      });
      return null;
    }

    // A response that is the child's OWN transport/API failure is not the
    // observer declining to say anything — it is the observer never having
    // run. Preserve the batch like the quota and auth cases above; confirming
    // it here would turn a transient network fault into permanent data loss
    // (#3752).
    if (isTransportFailureObserverOutput(text)) {
      await resetProcessingFor(session, sessionManager);
      session.abortReason = 'transport:observer_text';
      try {
        session.abortController.abort();
      } catch {
        // best-effort; AbortController.abort() should not throw in normal use.
      }
      worker?.broadcastProcessingStatus?.();
      logger.error('PARSER', `${agentName} could not reach the provider; queued batch preserved for retry`, {
        sessionId: session.sessionDbId,
        outputClass: 'transport',
        preview: previewOutput(text),
      });
      return null;
    }

    // Classify the non-XML output so a rejected batch is visible, not silent.
    const outputClass = classifyObserverOutput(text);
    const preview = previewOutput(text);
    // The overflow/quota/auth rejections returned above, so reaching here means
    // the provider accepted this prompt and answered it. That is proof the
    // conversation fits, whether or not the answer parsed — so the recycle
    // counter resets here too. Resetting only on a valid parse let a generation
    // that answered "idle" twice in a row trip the exhausted branch and wedge.
    // An init reply does not count (#4066).
    clearDebtForAnsweredWork(session);
    const replyDiagnostics = {
      // An HTTP reply cut off at the output-token cap reads as xml/prose here;
      // name it, so a truncation is not mistaken for a skip (#3868).
      ...(finishReason ? { finishReason, truncated: isOutputCapFinishReason(finishReason) } : {}),
      // Only an idle turn has a shape worth naming: blank text, thinking or
      // tool_use blocks only, or no content blocks at all (#3454).
      ...(outputClass === 'idle' && emptyOutputReason ? { emptyOutputReason } : {}),
    };

    // Every mode now names the <skip_summary /> sentinel, so a reply to queued
    // work that is neither XML nor the sentinel did not answer the batch, and
    // confirming it lost the batch silently. It earns the batch one more try,
    // in a fresh generation (the reply stays out of the next request); a second
    // rejection of the same batch drops it with an error, so one stubborn batch
    // can neither loop nor stall the queue behind it. An earlier send of the
    // batch that ended without a reply counts too: with no paid send left there
    // is no retry to ask for, and the failure is reported now. An init reply has
    // no batch, and is confirmed as before.
    const answersQueuedWork = session.lastGeneratorSource !== 'init' && session.claimedMessageIds.length > 0;
    if (answersQueuedWork && recordRejectedOutput(session) === 'retry' && !isClaimedBatchOutOfPaidSends(session)) {
      logger.warn('PARSER', `${agentName} returned non-XML ${outputClass} response — asking for the queued batch again in a fresh generation`, {
        sessionId: session.sessionDbId,
        outputClass,
        preview,
        ...replyDiagnostics,
      });
      await resetProcessingFor(session, sessionManager);
      session.abortReason = `output_retry:${outputClass}`;
      try {
        session.abortController.abort();
      } catch {
        // best-effort; AbortController.abort() should not throw in normal use.
      }
      worker?.broadcastProcessingStatus?.();
      return null;
    }

    if (answersQueuedWork) {
      clearRejectedOutput(session);
      // A provider that gives no usable output for the same batch in two tries
      // is not serving it. When the fallback (by default the Anthropic plan) can
      // take the work, hold the provider briefly and send what comes next there.
      // This batch does not go along: its paid-send budget covers every
      // provider and is spent, so the generator's exit parks it. The fallback
      // is never routed around itself.
      const fallback = session.currentProvider && !session.isTransientRecovery
        ? routeAroundUnservableProviderIfLoaded(
          session.currentProvider,
          `The observer gave no usable output for a queued batch in two tries (${outputClass})`,
          'unavailable',
          session.observerProfile,
        )
        : null;
      if (fallback !== null) {
        logger.warn('PARSER', `${agentName} returned non-XML ${outputClass} response and the queued batch has no paid send left — not sending it again; new activity goes to the ${fallback} fallback`, {
          sessionId: session.sessionDbId,
          outputClass,
          preview,
          ...replyDiagnostics,
        });
        await resetProcessingFor(session, sessionManager);
        session.abortReason = `output_retry:${outputClass}`;
        try {
          session.abortController.abort();
        } catch {
          // best-effort; AbortController.abort() should not throw in normal use.
        }
        worker?.broadcastProcessingStatus?.();
        return null;
      }
      logger.error('PARSER', `${agentName} returned non-XML ${outputClass} response and the queued batch has no try left — dropping it`, {
        sessionId: session.sessionDbId,
        outputClass,
        preview,
        ...replyDiagnostics,
      });
      recordObserverFailure(providerName, `The observer gave no usable output for a queued batch in two tries (${outputClass}); the batch was dropped`);
      recordSkippedMediaEvents(dbManager, turnMediaEventKeys(context, session, sessionManager), session.sessionDbId, context.promptNumber);
    } else {
      logger.warn('PARSER', `${agentName} returned non-XML ${outputClass} response to a prompt with no queued batch`, {
        sessionId: session.sessionDbId,
        outputClass,
        preview,
        ...replyDiagnostics,
        consecutiveContextOverflows: session.consecutiveContextOverflows,
      });
    }
    await confirmClaimedFor(session, sessionManager);
    session.earliestPendingTimestamp = null;
    return null;
  }

  // A reply to the init prompt answers the user's request, not a tool call: an
  // <observation> in it was invented from <user_request> alone and would be
  // stored as memory for work that never happened. The OpenAI-compatible
  // providers never hand that reply here; the Claude feed does when it observes
  // bare prompts, and with the feed paced to one unanswered prompt,
  // lastGeneratorSource names the prompt this reply answers. The turn is kept
  // (appended above, so role alternation holds); nothing is stored, no batch is
  // acknowledged, and no batch state is touched.
  if (session.lastGeneratorSource === 'init') {
    logger.debug('PARSER', `${agentName} answered the init prompt with XML; nothing to store before tool evidence`, {
      sessionId: session.sessionDbId,
    });
    return null;
  }

  // A parseable title/plan is an answered request, but not progress worth
  // saving. Keep this out of the invalid-XML recovery path: that path retries
  // and can route to another provider. Settle only this batch, even before a
  // memory session ID arrives, so fresh work can continue without a new send.
  if (parsed.summary && !parsed.summary.skipped && !hasSummaryProgress(text)) {
    clearRejectedOutput(session);
    clearDebtForAnsweredWork(session);
    logger.warn('PARSER', 'Summary has no progress content; not storing or retrying the answered batch', {
      sessionId: session.sessionDbId,
      reason: 'missing_progress_content',
      ...(finishReason ? { finishReason, truncated: isOutputCapFinishReason(finishReason) } : {}),
    });
    await confirmWithoutStorage(session, context, dbManager, sessionManager, worker);
    return null;
  }

  // A reply cut off at the output-token cap can still hold complete blocks.
  // They are stored, but the unfinished tail is lost, so say so: hitting the
  // cap is never silent. A provider that reports no finish reason (the Claude
  // SDK path) still shows a cut reply as an <observation> with no close.
  const hasUnfinishedBlock = hasUnfinishedObservationBlock(text);
  if (isOutputCapFinishReason(finishReason) || hasUnfinishedBlock) {
    logger.error('PARSER', `${agentName} reply was cut off; storing its complete blocks, the unfinished tail is lost. Raise CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS if this repeats`, {
      sessionId: session.sessionDbId,
      finishReason,
      completeObservations: parsed.observations.length,
      hasUnfinishedObservationBlock: hasUnfinishedBlock,
      hasSummary: parsed.summary !== null,
    });
  }

  // Valid parse — clear the invalid-output counter so transient misses don't
  // accumulate toward a respawn across a healthy session, and clear the overflow
  // counter so recycles only ever trip on *consecutive* failures (not on an
  // init reply, #4066).
  clearRejectedOutput(session);
  clearDebtForAnsweredWork(session);

  if (!session.memorySessionId) {
    // A valid <skip_summary/> stores nothing, so it does not wait for the
    // memory session id: confirm it now. Resetting it to pending re-asked the
    // same batch, for the same final answer, until the id appeared.
    if (parsed.summary?.skipped) {
      await confirmWithoutStorage(session, context, dbManager, sessionManager, worker);
      releaseQuotaBreaker(session);
      return null;
    }
    logger.warn('SDK', 'memorySessionId not yet captured; deferring storage until next round', {
      sessionId: session.sessionDbId
    });
    // Reset any claimed-but-undelivered messages back to pending so they don't
    // count as "in progress" and trigger a respawn loop while we wait for the
    // memory session id to appear. The next generator pass will re-claim them.
    await resetProcessingFor(session, sessionManager);
    return null;
  }

  const { observations, summary } = parsed;
  const claimedMessages = claimedMessagesFor(session, sessionManager);
  const claimedToolUseIds = Array.from(new Set(
    claimedMessages
      .map(message => message.toolUseId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
  ));
  const fileEvidence = extractObservationFileEvidence(claimedMessages);
  const sanitizedObservations = sanitizeObservationFiles(observations, fileEvidence);
  // Include claimed-message file evidence even for summary-only responses
  // (no parsed observations), otherwise files_read/files_edited persist as [].
  const summaryForStore = attachObservationFilesToSummary(
    normalizeSummaryForStorage(summary),
    [
      {
        files_read: fileEvidence.files_read,
        files_modified: fileEvidence.files_modified,
      },
      ...sanitizedObservations,
    ]
  );

  const sessionStore = dbManager.getSessionStore();
  // ensure registers only when the stored id is NULL. Persist against the
  // registered identity so a later turn's fresh SDK session_id cannot FK-miss
  // observations/summaries that already hang off the first id.
  const registeredMemorySessionId =
    sessionStore.ensureMemorySessionIdRegistered(session.sessionDbId, session.memorySessionId, getWorkerPort())
    || session.memorySessionId;

  logger.info('DB', `STORING | sessionDbId=${session.sessionDbId} | memorySessionId=${registeredMemorySessionId} | obsCount=${sanitizedObservations.length} | hasSummary=${!!summaryForStore}`, {
    sessionId: session.sessionDbId,
    memorySessionId: registeredMemorySessionId
  });

  // Storage skips an observation without a title, and everything after it pairs
  // parsed observations with stored ids by position (SSE, alerts,
  // the brainbeat webhook). Drop them here so one list feeds both sides: a
  // skipped row in the middle would shift every later id onto the wrong one.
  // Attachment refs are resolved against the labels frozen when the request
  // was sent, and only when that accepted request carried the pixels. A
  // text-only turn or fallback gets capture-only links instead, and a turn
  // that stores nothing hands its images on within its prompt.
  const mediaEventKeys = turnMediaEventKeys(context, session, sessionManager);
  const attachmentLinkage = context.media?.imagesDelivered
    ? linkAttachmentRefs(sanitizedObservations, context.media.images.map(image => ({ label: image.requestLabel, event: image.eventOrdinal })))
    : null;
  const storableEntries = sanitizedObservations
    .map((obs, index) => ({ obs, requestLabels: attachmentLinkage?.observations[index]?.refs ?? [] }))
    .filter(entry => hasStorableTitle(entry.obs.title));
  const storableObservations = storableEntries.map(entry => entry.obs);
  if (storableObservations.length < sanitizedObservations.length) {
    logger.debug('DB', 'Dropped observations without a title before storage', {
      sessionId: session.sessionDbId,
      dropped: sanitizedObservations.length - storableObservations.length,
    });
  }
  // A batch that stores no observation reads no file for line anchors (#4943).
  const lineAnchors = storableObservations.length > 0
    ? captureLineAnchors(claimedMessages, session.sessionDbId, session.platformSource)
    : [];
  // Summarize the batch once: every stored observation shares the same tool-error
  // qualification, and re-parsing each tool_response per observation is wasted work.
  const batchError = summarizeBatchToolErrorQualification(claimedMessages);
  const gitHeads = claimedGitHeads(claimedMessages);
  // Keep the telemetry fallback out of durable attribution. Standalone
  // providers can supply their own name even without an active generator.
  const provider = session.currentProvider ?? (agentName === 'SDK'
    ? 'claude' : SELECTABLE_PROVIDERS.find(name => name === agentName.toLowerCase()));
  // The session-level telemetry value could describe another turn.
  const observedModel = claimedMessages.find(message =>
    message.type === 'summarize' && message.prompt_number === context.promptNumber
  )?.observedModel;
  const labeledObservations = storableObservations.map(({ attachments: _attachmentLabels, ...obs }) => {
    const metadata = withObservationProvenance(
      deriveObservationMetadata(obs, lineAnchors, claimedMessages, batchError),
      { platformSource: session.platformSource, producer: 'observer', provider, observedModel },
    );
    return {
      ...obs,
      agent_type: context.pendingAgentType,
      agent_id: context.pendingAgentId,
      ...(metadata !== null ? { metadata } : {}),
      ...(gitHeads.observations ? { branch: gitHeads.observations.branch, commit_sha: gitHeads.observations.commitSha } : {}),
    };
  });

  let result: ReturnType<typeof sessionStore.storeObservations>;
  let mediaLinkResult: MediaLinkageWriteResult | null = null;
  try {
    const storeTurn = () => sessionStore.storeObservations(
      registeredMemorySessionId,
      context.project,
      labeledObservations,
      summaryForStore,
      context.promptNumber,
      discoveryTokens,
      originalTimestamp ?? undefined,
      observationModelLabel(modelId),
      {
        deferRestoreInvalidation: true,
        // A cut-off reply is terminal too: the lost tail is logged above, and
        // replaying its tool uses after a restart would be unrequested spend.
        committedToolUses: claimedToolUseIds.length > 0
          ? { platformSource: session.platformSource, contentSessionId: session.contentSessionId, toolUseIds: claimedToolUseIds }
          : undefined,
        summaryGitHead: gitHeads.summary,
        includeTurnFiles: !!summaryForStore && claimedMessages.some(message => message.type === 'summarize'),
      }
    );
    // Events a skipped turn of this prompt left waiting link to this turn's
    // observations even when the turn has no images of its own.
    const linksMedia = hasMediaEvents(mediaEventKeys)
      || (labeledObservations.length > 0
        && hasWaitingCaptureOnlyEvents(sessionStore.db, session.sessionDbId, context.promptNumber));
    if (!linksMedia) {
      result = storeTurn();
    } else {
      // Observation rows, manifests, junctions and the durable event result
      // commit together, before the RAM batch is confirmed below.
      result = sessionStore.db.transaction(() => {
        const stored = storeTurn();
        mediaLinkResult = commitTurnMediaLinkage(
          sessionStore.db, stored, storableEntries.map(entry => entry.requestLabels),
          context.media, mediaEventKeys, session.sessionDbId, context.promptNumber,
        );
        return stored;
      })();
      sessionStore.notifySearchDocumentsSaved(result.observationIds, result.summaryId);
    }
  } finally {
    session.pendingAgentId = null;
    session.pendingAgentType = null;
  }

  logger.info('DB', `STORED | sessionDbId=${session.sessionDbId} | memorySessionId=${registeredMemorySessionId} | obsCount=${result.observationIds.length} | obsIds=[${result.observationIds.join(',')}] | summaryId=${result.summaryId || 'none'}`, {
    sessionId: session.sessionDbId,
    memorySessionId: registeredMemorySessionId
  });
  if (attachmentLinkage) {
    // Reason codes and counts only, never label text from model output.
    const rejectionCounts: Record<string, number> = {};
    for (const observation of attachmentLinkage.observations) {
      for (const rejection of observation.rejected) rejectionCounts[rejection.reason] = (rejectionCounts[rejection.reason] ?? 0) + 1;
    }
    const linkResult = mediaLinkResult as MediaLinkageWriteResult | null;
    logger.info('DB', 'Observation media linked', {
      sessionId: session.sessionDbId,
      images: context.media?.images.length ?? 0,
      unassigned: attachmentLinkage.unassigned.length,
      rejected: rejectionCounts,
      changedRows: linkResult?.changedNativeRows.length ?? 0,
      eventLevelRefs: linkResult?.eventLevelRefs ?? 0,
    });
  } else if (mediaLinkResult) {
    const linkResult = mediaLinkResult as MediaLinkageWriteResult;
    logger.info('DB', 'Observation media linked capture-only (uninspected)', {
      sessionId: session.sessionDbId,
      changedRows: linkResult.changedNativeRows.length,
      eventLevelRefs: linkResult.eventLevelRefs,
    });
  }
  if ((mediaLinkResult as MediaLinkageWriteResult | null)?.changedNativeRows.length) {
    dbManager.getCloudSync()?.notify();
  }

  // Storage is the irreversible step: confirm the batch at once, before the
  // telemetry and integration side effects below, so an exception in any of
  // them cannot replay an already-stored batch as duplicate observations.
  try {
    await confirmClaimedFor(session, sessionManager);
  } finally {
    if (result.restoredObservationIds?.length) {
      // Always evict the cached block that omitted a reconfirmed decision, even if confirmation throws.
      emitContextInvalidation({ projects: [context.project] }, 'storeObservations', 'removal');
    }
  }
  if (!session.isTransientRecovery) {
    const obsCount = claimedMessages.filter(m => m.type === 'observation').length;
    if (obsCount > 0) sessionManager.recordTriageSummarized?.(obsCount);
  }
  session.earliestPendingTimestamp = null;
  worker?.broadcastProcessingStatus?.();

  if (parsed.schemaDrift) {
    correctSchemaDrift(session, text, labeledObservations, parsed.schemaDrift, agentName);
  } else {
    session.consecutiveSchemaDrifts = 0;
  }

  // The provider that produced THIS response (the session's), not whichever
  // provider the settings name right now.
  worker?.recordAiInteraction?.({ success: true, provider: providerName });

  session.lastSummaryStored = result.summaryId !== null;

  // Late link: point the durable tool_uses rows this batch was generated from
  // at the observation that now summarizes them. It has to happen here and not
  // at ingest — the observation did not exist yet, and neither did
  // memorySessionId. The batch's FIRST observation id owns the link (see
  // linkToolUsesToObservation), and docs/receipt-join.md documents that
  // observation_id is a pointer into the batch, not a 1:1 mapping; the reliable
  // per-call join is (platform_source, content_session_id, tool_use_id). Every
  // observation the batch stored is recorded beside it
  // (tool_use_observation_batches), so Endless Mode's timeline gets a row for
  // each, not only the first.
  //
  // Never fatal: a failed link costs a back-reference, not an observation.
  const linkObservationId = firstStoredObservationId(result);
  if (claimedToolUseIds.length > 0 && linkObservationId !== undefined) {
    try {
      const linked = sessionStore.linkToolUsesToObservation({
        contentSessionId: session.contentSessionId,
        platformSource: session.platformSource,
        toolUseIds: claimedToolUseIds,
        observationId: linkObservationId,
        memorySessionId: registeredMemorySessionId,
        batchObservationIds: freshlyStoredObservations(result.observationIds, result).observationIds,
      });
      logger.debug('DB', `TOOL_USES_LINKED | sessionDbId=${session.sessionDbId} | rows=${linked} | observationId=${linkObservationId}`, {
        sessionId: session.sessionDbId
      });
    } catch (error) {
      logger.warn('DB', 'tool_uses observation link failed', {
        sessionId: session.sessionDbId,
        observationId: linkObservationId,
      }, error instanceof Error ? error : new Error(String(error)));
    }
  }

  // A store that wrote memory proves the observer pipeline works end-to-end — clear
  // the failure streak in the observer-health ledger, and release any quota
  // breaker so a re-probe that succeeds restores full speed at once rather
  // than waiting out the remaining cooldown (#3634). A valid <skip_summary/>
  // writes no memory but still proves the provider is serving, so it releases
  // the breaker too; without that a probe session that only skips re-probes
  // forever (#6322).
  if (result.observationIds.length > 0 || result.summaryId !== null) {
    recordObserverSuccess();
    releaseQuotaBreaker(session);
  } else if (parsed.summary?.skipped) {
    releaseQuotaBreaker(session);
  }

  // Telemetry: counts, enums, and REAL usage only (lastUsage is never an
  // estimate — providers leave it null when the API gave no usage split).
  const typeCounts: Record<string, number> = { bugfix: 0, discovery: 0, decision: 0, refactor: 0, other: 0 };
  for (const obs of labeledObservations) {
    const bucket = obs.type in typeCounts && obs.type !== 'other' ? obs.type : 'other';
    typeCounts[bucket]++;
  }
  const dominantType = (Object.entries(typeCounts) as Array<[string, number]>)
    .reduce((best, entry) => (entry[1] > best[1] ? entry : best), ['other', -1])[0];
  const usage = session.lastUsage;
  const compressionMs = session.lastPromptSentAt ? Date.now() - session.lastPromptSentAt : undefined;
  session.lastUsage = null;
  session.lastPromptSentAt = null;

  const compressionProps: Record<string, unknown> = {
    outcome: 'ok',
    duration_ms: Date.now() - processingStartedAt,
    count: result.observationIds.length,
    has_summary: session.lastSummaryStored,
    provider: providerName,
    // Settings are raw JSON passthrough, so a misconfigured model can arrive
    // as an array/null; the scrubber drops non-strings silently, which read
    // as "no model" in PostHog — stamp 'unknown' instead.
    model: typeof modelId === 'string' && modelId ? modelId : 'unknown',
    ide: session.platformSource,
    // Observed-session identity (NOT the observer): the model the user's IDE
    // session ran and its billing posture, stamped by the Stop hook. Omitted
    // when unknown — the rollup fills 'unknown' at flush time.
    observed_model: session.observedModel,
    observed_billing: session.observedBilling,
    hook: session.lastGeneratorSource,
    endpoint_class: session.endpointClass,
    compression_ms: compressionMs,
    observation_type: labeledObservations.length > 0 ? dominantType : undefined,
    obs_type_bugfix: typeCounts.bugfix,
    obs_type_discovery: typeCounts.discovery,
    obs_type_decision: typeCounts.decision,
    obs_type_refactor: typeCounts.refactor,
    obs_type_other: typeCounts.other,
  };

  if (agentName === 'SDK') {
    // Claude path: the streamed assistant message's usage.output_tokens is an
    // early-streaming placeholder (single digits), not the real count. The
    // finalized per-turn usage and cumulative cost arrive on the SDK `result`
    // message — stash the event and let ClaudeProvider fire it from there. A
    // still-stashed event here means the prior turn never produced a result
    // (abort/kill): ship it without token fields rather than lose it.
    if (session.pendingCompressionEvent) {
      telemetryBuffer.record('session_compressed', session.sessionDbId, session.pendingCompressionEvent);
    }
    session.pendingCompressionEvent = compressionProps;
  } else {
    telemetryBuffer.record('session_compressed', session.sessionDbId, {
      ...compressionProps,
      tokens_input: usage?.input,
      tokens_output: usage?.output,
      cost_usd: usage?.costUsd,
      // input > 0 guard: a gateway that reports output without input must not
      // produce a literal 0.0 ratio (it crushed per-model averages in PostHog).
      compression_ratio:
        usage && usage.input > 0 && usage.output > 0
          ? Math.round((usage.input / usage.output) * 100) / 100
          : undefined,
    });
  }

  // Alerts fire for newly stored observations only; a Tier-0 merge (#3038)
  // re-confirms a row that already alerted.
  const fresh = freshlyStoredObservations(labeledObservations, result);

  if (!session.isTransientRecovery) {
    void supersedeMemories(sessionStore, {
      ...fresh,
      project: context.project,
      insertedObservationIds: result.insertedObservationIds,
      createdAtEpoch: result.createdAtEpoch,
    });
  }

  void notifyTelegram({
    observations: fresh.observations,
    observationIds: fresh.observationIds,
    project: context.project,
    memorySessionId: registeredMemorySessionId,
  });

  void notifyGrokBotAwareness({
    observations: fresh.observations,
    observationIds: fresh.observationIds,
    project: context.project,
    memorySessionId: registeredMemorySessionId,
    agentId: context.pendingAgentId,
  });

  // Optional brainbeat webhook (off unless CLAUDE_MEM_GROK_BOT_WEBHOOK_URL is set).
  // Like the alerts above, only newly stored rows fire (a dedup merge re-confirms one that already did).
  void notifyGrokBotBrainbeat({
    observations: fresh.observations,
    observationIds: fresh.observationIds,
    project: context.project,
  });

  // Optional Notion export (off unless CLAUDE_MEM_NOTION_ENABLED). Queues and
  // returns; the upserts run in the background and never fail capture.
  notifyNotion({
    observations: fresh.observations,
    observationIds: fresh.observationIds,
    project: context.project,
    memorySessionId: registeredMemorySessionId,
    createdAtEpoch: result.createdAtEpoch,
  });

  // Optional Hindsight export (off unless CLAUDE_MEM_HINDSIGHT_ENABLED). Queues
  // and returns; the retains run in the background and never fail capture.
  notifyHindsight({
    observations: fresh.observations,
    observationIds: fresh.observationIds,
    project: context.project,
    memorySessionId: registeredMemorySessionId,
    createdAtEpoch: result.createdAtEpoch,
  });

  // Both exports need just the rows this turn inserted. An exact duplicate
  // reuses an earlier id and is not a new observation.
  const insertedObservationIds = new Set(result.insertedObservationIds ?? []);
  const insertedObservations: typeof fresh.observations = [];
  const insertedIds: number[] = [];
  fresh.observations.forEach((observation, index) => {
    const observationId = fresh.observationIds[index];
    if (observationId === undefined) return;
    if (result.insertedObservationIds && !insertedObservationIds.has(observationId)) return;
    insertedObservations.push(observation);
    insertedIds.push(observationId);
  });
  notifyGbrain({
    observations: insertedObservations,
    observationIds: insertedIds,
    project: context.project,
    memorySessionId: registeredMemorySessionId,
    createdAtEpoch: result.createdAtEpoch,
  });

  // Growing Grok Bot INDEX: any new observation (any project) can fill a
  // thin seat diary via the house fallback, so refresh all mapped seats.
  notifyGrokBotIndex();

  await syncAndBroadcastObservations(
    labeledObservations,
    result,
    session,
    context,
    dbManager,
    worker,
    agentName,
    registeredMemorySessionId,
    projectRoot
  );

  await syncAndBroadcastSummary(
    summaryForStore,
    result,
    session,
    context,
    dbManager,
    worker,
    registeredMemorySessionId
  );

  // The original batch has committed and been broadcast. File into TeamBrain
  // asynchronously in a bounded background queue so slow/offline status checks
  // never stall the observer response pipeline or SSE delivery.
  if (!session.isTransientRecovery && !session.teamFilingBlocked && result.insertedObservationIds?.length) {
    enqueueTeamOutcomes(dbManager, context.project, session.platformSource, claimedMessages, insertedObservations);
  }
  // A new access request from an observed chat goes to the agents of whoever was asked.
  if (!session.isTransientRecovery && session.platformSource === 'imessage' && insertedObservations.some(note => note.type === ACCESS_REQUEST_TYPE)) {
    enqueueAccessRequests(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH), session.platformSource, claimedMessages, insertedObservations);
  }

  if (result.summaryId) {
    if (!session.isTransientRecovery) {
      sessionManager.deliverRequestedSessionWrapup?.(session.sessionDbId);
    }
  }
  return result;
}

function normalizeSummaryForStorage(summary: ParsedSummary | null): {
  request: string;
  investigated: string;
  learned: string;
  completed: string;
  next_steps: string;
  notes: string | null;
  files_read: string[];
  files_edited: string[];
} | null {
  if (!summary) return null;
  if (summary.skipped) return null;

  return {
    request: summary.request || '',
    investigated: summary.investigated || '',
    learned: summary.learned || '',
    completed: summary.completed || '',
    next_steps: summary.next_steps || '',
    notes: summary.notes,
    files_read: [],
    files_edited: [],
  };
}

export function attachObservationFilesToSummary(
  summary: {
    request: string;
    investigated: string;
    learned: string;
    completed: string;
    next_steps: string;
    notes: string | null;
    files_read?: string[];
    files_edited?: string[];
  } | null,
  observations: Array<{ files_read?: string[] | null; files_modified?: string[] | null }>
): {
  request: string;
  investigated: string;
  learned: string;
  completed: string;
  next_steps: string;
  notes: string | null;
  files_read: string[];
  files_edited: string[];
} | null {
  if (!summary) return null;
  const filesRead = dedupeStable([
    ...(summary.files_read ?? []),
    ...observations.flatMap((obs) => obs.files_read ?? []),
  ]);
  const filesEdited = dedupeStable([
    ...(summary.files_edited ?? []),
    ...observations.flatMap((obs) => obs.files_modified ?? []),
  ]);
  return {
    ...summary,
    files_read: filesRead,
    files_edited: filesEdited,
  };
}

/**
 * The batch's first newly stored observation id, for the tool_uses late link.
 * A Tier-0 merge (#3038) reuses a row from another session, so prefer a fresh
 * row; when every item merged, the re-confirmed canonical row is the pointer.
 */
function firstStoredObservationId(result: StorageResult): number | undefined {
  const freshIndex = result.mergedIntoExisting?.findIndex(merged => !merged) ?? 0;
  return result.observationIds[freshIndex >= 0 ? freshIndex : 0];
}

/** Parsed observations and ids for rows this batch actually stored (Tier-0 merges dropped). */
function freshlyStoredObservations<T>(
  observations: T[],
  result: StorageResult,
): { observations: T[]; observationIds: number[] } {
  // Dedup off (the default) or nothing merged: pass through untouched.
  if (!result.mergedIntoExisting?.some(Boolean)) {
    return { observations, observationIds: result.observationIds };
  }
  const freshObservations: T[] = [];
  const freshIds: number[] = [];
  result.observationIds.forEach((id, index) => {
    if (result.mergedIntoExisting?.[index]) return;
    freshObservations.push(observations[index]);
    freshIds.push(id);
  });
  return { observations: freshObservations, observationIds: freshIds };
}

async function syncAndBroadcastObservations(
  observations: Array<ParsedObservation & { metadata?: string }>,
  result: StorageResult,
  session: ActiveSession,
  context: ResponseContext,
  dbManager: DatabaseManager,
  worker: WorkerRef | undefined,
  agentName: string,
  memorySessionId: string,
  projectRoot?: string
): Promise<void> {
  if (!memorySessionId) {
    return;
  }

  // Broadcast each stored row once. Tier-0 merges reuse a row with different text.
  const handledObservationIds = new Set<number>();

  for (let observationIndex = 0; observationIndex < result.observationIds.length; observationIndex++) {
    const obsId = result.observationIds[observationIndex];
    if (result.mergedIntoExisting?.[observationIndex] || handledObservationIds.has(obsId)) continue;
    handledObservationIds.add(obsId);
    const obs = observations[observationIndex];
    if (!obs) {
      logger.warn('DB', `${agentName} storage returned observation id without matching parsed observation`, {
        sessionId: session.sessionDbId,
        obsId,
        observationIndex
      });
      continue;
    }
    dbManager.getCloudSync()?.notify();

    // Exact retries reuse a prior observation. Its model, agents, media,
    // qualifications and branch must match the saved row after a reload.
    const saved = savedObservationFields(dbManager, obsId);
    const media = observationMediaFromMetadata(saved?.metadata);
    const qualification = projectToolErrorQualification(saved ? saved.metadata : obs.metadata);
    const branch = saved?.branch;
    broadcastObservation(worker, {
      id: obsId,
      memory_session_id: memorySessionId,
      session_id: session.contentSessionId,
      content_session_id: session.contentSessionId,
      platform_source: session.platformSource,
      ...projectObservationProvenance({ ...saved, memory_session_id: memorySessionId, platform_source: session.platformSource }),
      type: obs.type,
      title: obs.title,
      subtitle: obs.subtitle,
      text: null,
      narrative: obs.narrative || null,
      facts: JSON.stringify(obs.facts || []),
      concepts: JSON.stringify(obs.concepts || []),
      files_read: JSON.stringify(obs.files_read || []),
      files_modified: JSON.stringify(obs.files_modified || []),
      project: context.project,
      prompt_number: context.promptNumber,
      created_at_epoch: result.createdAtEpoch,
      ...qualification,
      ...(media ? { media } : {}),
      ...(branch ? { branch } : {}),
    });
  }

  // Windsurf has no session-end hook, so its sessions never store a summary.
  if (session.platformSource === 'windsurf' && handledObservationIds.size > 0) {
    refreshWindsurfContext(context.project);
  }

  // On for every folder, or for the folders chosen when joining a TeamBrain.
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  const allFilePaths: string[] = [];
  for (const obs of observations) {
    allFilePaths.push(...(obs.files_modified || []));
    allFilePaths.push(...(obs.files_read || []));
  }

  if (folderFilesOn(settings, context.project) && allFilePaths.length > 0) {
    updateFolderClaudeMdFiles(
      allFilePaths,
      context.project,
      projectRoot
    ).catch(error => {
      logger.warn('FOLDER_INDEX', 'CLAUDE.md update failed (non-critical)', { project: context.project }, error as Error);
    });
  }

  if (handledObservationIds.size > 0) {
    void syncRootAgentsMd({
      dbManager,
      project: context.project,
      projectRoot,
      filePaths: allFilePaths,
      settings,
    });
  }
}

/** A failed display lookup after commit must not fail the paid turn. */
function savedObservationFields(dbManager: DatabaseManager, id: number) {
  try {
    return dbManager.getSessionStore().db.prepare(`
      SELECT branch, metadata, generated_by_model, agent_type, agent_id
      FROM observations WHERE id = ?
    `).get(id) as {
      branch: string | null; metadata: string | null; generated_by_model: string | null;
      agent_type: string | null; agent_id: string | null;
    } | null;
  } catch {
    return null;
  }
}

/** The branch a saved summary carries, so a live viewer row matches the paged feed. */
function savedSummaryBranch(dbManager: DatabaseManager, id: number): string | null {
  try {
    const row = dbManager.getSessionStore().db.prepare(`SELECT branch FROM session_summaries WHERE id = ?`).get(id) as { branch: unknown } | null;
    return typeof row?.branch === 'string' && row.branch ? row.branch : null;
  } catch {
    return null;
  }
}

async function syncAndBroadcastSummary(
  summaryForStore: { request: string; investigated: string; learned: string; completed: string; next_steps: string; notes: string | null } | null,
  result: StorageResult,
  session: ActiveSession,
  context: ResponseContext,
  dbManager: DatabaseManager,
  worker: WorkerRef | undefined,
  memorySessionId: string
): Promise<void> {
  if (!summaryForStore || !result.summaryId) {
    return;
  }
  if (!memorySessionId) {
    return;
  }

  dbManager.getCloudSync()?.notify();

  const branch = savedSummaryBranch(dbManager, result.summaryId);
  broadcastSummary(worker, {
    id: result.summaryId,
    session_id: session.contentSessionId,
    platform_source: session.platformSource,
    request: summaryForStore!.request,
    investigated: summaryForStore!.investigated,
    learned: summaryForStore!.learned,
    completed: summaryForStore!.completed,
    next_steps: summaryForStore!.next_steps,
    notes: summaryForStore!.notes,
    project: context.project,
    prompt_number: context.promptNumber,
    created_at_epoch: result.createdAtEpoch,
    ...(branch ? { branch } : {}),
  });

  updateCursorContextForProject(context.project).catch(error => {
    logger.warn('CURSOR', 'Context update failed (non-critical)', { project: context.project }, error as Error);
  });
  updateGrokContextForProject(context.project).catch(error => {
    logger.warn('GROK_BUILD', 'Context update failed (non-critical)', { project: context.project }, error as Error);
  });
  refreshWindsurfContext(context.project);
}

function refreshWindsurfContext(project: string): void {
  updateWindsurfContextForProject(project).catch(error => {
    logger.warn('WINDSURF', 'Context update failed (non-critical)', { project }, error as Error);
  });
}
