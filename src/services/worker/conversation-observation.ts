import { observationModelLabel, withObservationProvenance } from '../../shared/observation-provenance.js';
import type { SelectableProvider } from '../../ui/provider-options.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import type { ModeConfig } from '../domain/types.js';
import { ModeManager } from '../domain/ModeManager.js';
import { isObserverCaptureEnabled } from '../../shared/observer-capture.js';
import {
  isObserverQuotaCooldownActive,
  isObserverUnhealthy,
  readObserverHealth,
  type ObserverHealthState,
} from '../../shared/observer-health.js';
import { getTranscriptText } from '../sqlite/transcript-segments.js';
import { buildConversationObservationPrompt, parseConversationObservations } from '../../sdk/conversation-observer.js';
import { logger } from '../../utils/logger.js';

/**
 * TITANS, the conversation observer: after a turn's summary is handed off,
 * one extra observer request reads the turn's words (Layer 3) and records
 * corrections, commitments, frustration and unverified claims.
 *
 * It is live only. Nothing is queued, retried or swept at startup: a turn the
 * gates skip, or a request that fails, is simply not observed. Each request
 * gets a budget of one paid send, so an outage costs at most one failed
 * request per turn until observer health turns unhealthy, and then none.
 */

export interface ConversationObserverInput {
  sessionDbId: number;
  contentSessionId: string;
  project: string;
  platformSource: string;
  promptNumber: number;
  prompt: string;
  /**
   * Who asks, when it is not TITANS: an applied history replay
   * (history-import/observer-replay.ts) sends each of its requests through
   * the same path. It names the request for the provider's usage records.
   */
  purpose?: 'history_replay';
}

export interface ConversationObserverReply {
  text: string;
  /** The model that answered, recorded on the stored rows when known. */
  model?: string;
  provider?: SelectableProvider;
  /** The tokens the provider reported for this request, when it reported them. Never an estimate. */
  usage?: { inputTokens?: number; outputTokens?: number };
}

/** Sends one conversation-observation request through the session's provider. */
export type ConversationObserverCall = (input: ConversationObserverInput) => Promise<ConversationObserverReply>;

export type ConversationObservationOutcome =
  | { status: 'stored'; observationIds: number[] }
  | { status: 'skipped'; reason: ConversationObservationSkip };

export type ConversationObservationSkip =
  | 'disabled'
  | 'no_observer'
  | 'unknown_session'
  | 'no_memory_session'
  | 'no_words'
  | 'busy'
  | 'already_observed'
  | 'observer_unhealthy'
  | 'quota_cooldown'
  | 'failed'
  | 'nothing_noted';

export interface ConversationTurn {
  observedModel?: string;
  sessionDbId: number;
  promptNumber: number;
  /** The project that sent the Stop when the host can move between checkouts. */
  captureProject?: string;
  /** The same validated checkout as the summary, captured at Stop. */
  gitHead?: { branch: string | null; commitSha: string } | null;
  /** The reply as the summary path cleaned it; the user's words come from the stored transcript. */
  assistantText: string | null | undefined;
}

export interface ConversationObservationDeps {
  store: SessionStore;
  settings: SettingsDefaults;
  observer: ConversationObserverCall | null | undefined;
  readHealth?: () => ObserverHealthState | null;
  mode?: () => ModeConfig;
  now?: () => number;
}

/** At most one request per session at a time; a turn that finds one running is skipped, not queued. */
const inFlightSessions = new Set<number>();

/** At most this many TITANS requests run at once across all sessions; more are skipped as busy. */
export const MAX_CONCURRENT_CONVERSATION_OBSERVATIONS = 2;

/**
 * The last turn each session sent to TITANS, so a retried or repeated Stop of
 * the same turn never pays twice. Bounded: the oldest entries go first.
 */
const lastObservedTurn = new Map<number, number>();
const MAX_REMEMBERED_SESSIONS = 500;

function rememberObservedTurn(sessionDbId: number, promptNumber: number): void {
  lastObservedTurn.delete(sessionDbId);
  lastObservedTurn.set(sessionDbId, promptNumber);
  while (lastObservedTurn.size > MAX_REMEMBERED_SESSIONS) {
    const oldest = lastObservedTurn.keys().next().value;
    if (oldest === undefined) break;
    lastObservedTurn.delete(oldest);
  }
}

/** For tests: forget which turns were observed and what is running. */
export function resetConversationObservationState(): void {
  inFlightSessions.clear();
  lastObservedTurn.clear();
}

export function shouldObserveConversation(settings: SettingsDefaults): boolean {
  return isObserverCaptureEnabled(settings)
    && settings.CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED !== 'false'
    && settings.CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED !== 'false';
}

/** For tests: whether a request for this session is running. */
export function isConversationObservationRunning(sessionDbId: number): boolean {
  return inFlightSessions.has(sessionDbId);
}

export async function observeConversationTurn(
  deps: ConversationObservationDeps,
  turn: ConversationTurn,
): Promise<ConversationObservationOutcome> {
  const skip = (reason: ConversationObservationSkip): ConversationObservationOutcome => ({ status: 'skipped', reason });

  if (!shouldObserveConversation(deps.settings)) return skip('disabled');
  if (!deps.observer) return skip('no_observer');

  const session = deps.store.getSessionById(turn.sessionDbId);
  if (!session) return skip('unknown_session');
  // Observations hang off the observer's own session id; a session whose
  // observer has not answered yet has none, and its first turn goes unobserved.
  if (!session.memory_session_id) return skip('no_memory_session');
  const project = turn.captureProject ?? session.project;

  const assistantText = turn.assistantText?.trim() ?? '';
  const userText = getTranscriptText(deps.store.db, turn.sessionDbId, turn.promptNumber, 'user').trim();
  if (!assistantText || !userText) return skip('no_words');

  if ((lastObservedTurn.get(turn.sessionDbId) ?? 0) >= turn.promptNumber) return skip('already_observed');
  if (inFlightSessions.has(turn.sessionDbId)) return skip('busy');
  if (inFlightSessions.size >= MAX_CONCURRENT_CONVERSATION_OBSERVATIONS) return skip('busy');

  const health = (deps.readHealth ?? readObserverHealth)();
  if (isObserverUnhealthy(health)) return skip('observer_unhealthy');
  if (isObserverQuotaCooldownActive(health, (deps.now ?? Date.now)())) return skip('quota_cooldown');

  const mode = (deps.mode ?? (() => ModeManager.getInstance().getActiveMode()))();
  const prompt = buildConversationObservationPrompt(
    { promptNumber: turn.promptNumber, userText, assistantText },
    mode,
  );

  inFlightSessions.add(turn.sessionDbId);
  rememberObservedTurn(turn.sessionDbId, turn.promptNumber);
  try {
    let reply: ConversationObserverReply;
    try {
      reply = await deps.observer({
        sessionDbId: turn.sessionDbId,
        contentSessionId: session.content_session_id,
        project,
        platformSource: session.platform_source,
        promptNumber: turn.promptNumber,
        prompt,
      });
    } catch (error) {
      logger.warn('SESSION', 'Conversation observation request failed; this turn is not observed', {
        sessionId: turn.sessionDbId,
        promptNumber: turn.promptNumber,
      }, error instanceof Error ? error : new Error(String(error)));
      return skip('failed');
    }

    const observations = parseConversationObservations(reply.text, turn.sessionDbId);
    if (observations.length === 0) return skip('nothing_noted');

    const metadata = withObservationProvenance(null, {
      platformSource: session.platform_source,
      producer: 'conversation-observer',
      provider: reply.provider,
      observedModel: turn.observedModel,
    });
    const stored = deps.store.storeObservations(
      session.memory_session_id,
      project,
      observations.map(({ attachments: _attachments, ...observation }) => ({
        ...observation,
        metadata,
        agent_type: null,
        agent_id: null,
        branch: turn.gitHead?.branch ?? null,
        commit_sha: turn.gitHead?.commitSha ?? null,
      })),
      null,
      turn.promptNumber,
      0,
      undefined,
      observationModelLabel(reply.model),
    );
    logger.info('SESSION', 'Conversation observations stored', {
      sessionId: turn.sessionDbId,
      promptNumber: turn.promptNumber,
      observationIds: stored.observationIds.join(','),
    });
    return { status: 'stored', observationIds: stored.observationIds };
  } catch (error) {
    logger.warn('SESSION', 'Conversation observations could not be stored', {
      sessionId: turn.sessionDbId,
      promptNumber: turn.promptNumber,
    }, error instanceof Error ? error : new Error(String(error)));
    return skip('failed');
  } finally {
    inFlightSessions.delete(turn.sessionDbId);
  }
}
