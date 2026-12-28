/**
 * Retire a full observer conversation and start a fresh generation (#3800).
 *
 * Two paths reach here:
 *  - proactive: the generation has spent its character budget, checked BEFORE
 *    a send, so the request that would cross the ceiling is never paid for;
 *  - reactive: the provider refused a request as too long, which is the safety
 *    net for models whose window is narrower than the budget assumes.
 *
 * Both do the same thing, because the conversation is not the memory. The
 * claimed batch goes back to pending, the outgrown conversation is dropped, and
 * the next captured tool call opens a fresh generation seeded with the
 * session's own observations. No turn is "trimmed" and no gap is invented:
 * continuity rides on the observations claude-mem has already written.
 */

import { randomUUID } from 'crypto';
import type { ActiveSession, PendingMessage } from '../../worker-types.js';
import type { ModeConfig } from '../../domain/types.js';
import type { ContextConfig } from '../../context/types.js';
import { buildUserRequest } from '../../../sdk/prompts.js';
import type { SessionManager } from '../SessionManager.js';
import type { WorkerRef } from '../agents/types.js';
import { generateContext } from '../../context-generator.js';
import { loadContextConfig } from '../../context/ContextConfigLoader.js';
import { ModeManager } from '../../domain/ModeManager.js';
import { resolveSessionMode } from './session-mode.js';
import { logger } from '../../../utils/logger.js';
import { SettingsDefaultsManager } from '../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../shared/paths.js';

/**
 * The briefing reads what this session recorded: in its own mode (the
 * project's, GStack's after a switch, or its platform's, like iMessage's
 * group-chat) and in the global mode it used before. When the session runs in
 * the global mode, the default global briefing.
 */
export function sessionContextMode(session: ActiveSession): { mode?: ModeConfig; config?: ContextConfig } {
  const global = ModeManager.getInstance().getActiveMode();
  const mode = resolveSessionMode(session);
  if (mode === global) return {};
  return { mode, config: loadContextConfig(mode, [global]) };
}

/**
 * The session-start context for a generation that begins partway through a
 * session.
 *
 * This is the SAME builder the SessionStart hook uses to brief a brand-new
 * Claude Code session on what came before it. A recycled observer generation is
 * in exactly that position, so it is briefed exactly that way — rather than by
 * a second, parallel rendering of the same rows.
 *
 * Keying on project + cwd (not on the SDK session id) is deliberate: the id is
 * reset on every generator start, so anything keyed to it reads empty by the
 * time a generation is actually built.
 *
 * Used on every generator start, not just after a recycle: a generator also
 * starts fresh after a quota or auth pause, and in each case the observer
 * should know what it already captured rather than re-recording it.
 */
export async function loadSessionStartContext(
  session: ActiveSession,
  cwd?: string,
): Promise<string> {
  // The recovery manifest already supplied the permitted prior context.
  // Never mix today's project-wide brief into a selected historical turn.
  if (session.isTransientRecovery) return '';
  try {
    const context = await generateContext({
      cwd: cwd ?? process.cwd(),
      projects: [session.project],
      platformSource: session.platformSource,
      source: 'compact',
      // This briefing is read by the observer, not by a user. The outage banner
      // ends with an instruction addressed to the primary assistant, and a
      // model that reads it here obeys it rather than emitting <observation>
      // XML, so the batch is confirmed and dropped while the banner keeps
      // itself up (#4221).
      includeHealthWarning: false,
    }, false, { execution: 'worker', ...sessionContextMode(session) });
    logger.info('SESSION', 'Briefed the observer generation with session-start context', {
      sessionId: session.sessionDbId,
      project: session.project,
      contextChars: context.length,
    });
    return context;
  } catch (error) {
    // Briefing is an optimization; a fresh generation is still correct without
    // it. Never let this stop the observer from starting.
    logger.warn('SESSION', 'Could not build session-start context for the observer generation', {
      sessionId: session.sessionDbId,
    }, error instanceof Error ? error : new Error(String(error)));
    return '';
  }
}

/**
 * Start a new generation with this init prompt, dropping whatever the previous
 * generator left in the history (#3479).
 *
 * A generator start never continues an earlier conversation: the Claude
 * observer spawns a fresh, non-resuming SDK process each time, and an HTTP
 * provider re-sends exactly the history it holds. Appending the init prompt to
 * the old history therefore re-sent a dead generation over HTTP and inflated
 * the budget proxy for Claude. After a quota, auth or transport pause every
 * retry stacked one more init prompt on top, so a retry loop grew the history
 * without bound. The init prompt already carries the session-start context, so
 * continuity rides on memory here exactly as it does after a recycle.
 */
export function openObserverGeneration(session: ActiveSession, initPrompt: string): void {
  const discardedMessages = session.conversationHistory.length;
  // Marked as the framing prompt: HTTP providers anchor it as the system
  // message on every request of the generation (#3868).
  session.conversationHistory = [{ role: 'user', content: initPrompt, framing: true }];
  // A new conversation gets a new id, the trace id every request of this
  // generation carries.
  session.observerGenerationId = randomUUID();
  session.observerPromptNumber = session.lastPromptNumber;
  // The last generation's measured context says nothing about this one (#2957).
  session.lastContextTokens = undefined;
  if (discardedMessages > 0) {
    logger.debug('SESSION', 'Generator start opened a new observer generation', {
      sessionId: session.sessionDbId,
      discardedMessages,
    });
  }
}

/** A generation can span several user turns. Only the opening request is in its framing prompt. */
export function appendObserverTurn(session: ActiveSession, message: PendingMessage, content: string): string {
  if (message.userRequest && message.prompt_number !== session.observerPromptNumber) {
    content = `${buildUserRequest(message.userRequest)}\n\n${content}`;
    session.observerPromptNumber = message.prompt_number;
  }
  session.conversationHistory.push({ role: 'user', content });
  return content;
}

/**
 * Whether a generator sends its init prompt as a request of its own
 * (CLAUDE_MEM_OBSERVE_BARE_PROMPTS). The init prompt carries the user's
 * request and no tool call, so the observer has nothing to record and nearly
 * always answers <skip_summary reason="noise" />: a full prefill for a
 * nine-token reply. Off by default: the prompt opens the generation and goes
 * out with the first tool event or summary, in that event's one request.
 */
export function observesBarePrompts(): boolean {
  return SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_OBSERVE_BARE_PROMPTS === 'true';
}

/**
 * Consecutive recycles allowed before the observer stops trying.
 *
 * A fresh generation carries only the framing prompt, the session-so-far block
 * and one field-truncated observation. That fits only because the Claude feed
 * is paced to one unanswered prompt at a time: unpaced, a backlog burst pushed
 * ~138 unanswered prompts into one generation, so every fresh one tripped the
 * budget on the same batch and never made progress (#4066). Needing several
 * recycles in a row therefore means a single message is genuinely oversized,
 * and continuing would re-send an over-ceiling prompt on every future tool call.
 */
export const MAX_CONSECUTIVE_RECYCLES = 2;

/**
 * How long to withhold observer restarts after recycling failed to produce a
 * conversation that fits. Mirrors the quota breaker: without a gate the next
 * captured tool call simply spawns another generator that aborts on the same
 * budget check.
 */
export const OVERFLOW_EXHAUSTED_COOLDOWN_MS = 10 * 60_000;

export interface RecycleOutcome {
  /** False when the recycle budget is spent and the observer paused instead. */
  recycled: boolean;
  /** Consecutive recycle count after this attempt. */
  attempts: number;
}

export async function recycleObserverConversation(
  session: ActiveSession,
  sessionManager: SessionManager,
  worker: WorkerRef | undefined,
  trigger: 'budget' | 'refused',
  detail: string,
): Promise<RecycleOutcome> {
  const attempts = (session.consecutiveContextOverflows ?? 0) + 1;
  session.consecutiveContextOverflows = attempts;

  // The observations are fine; the conversation carrying them is what filled up.
  if (session.transientMessageSource) {
    session.transientMessageSource.resetProcessingToPending();
  } else {
    await sessionManager.resetProcessingToPending(session.sessionDbId);
  }

  if (attempts > MAX_CONSECUTIVE_RECYCLES) {
    // Drop the conversation here too. Leaving it in place meant the next start
    // re-sent an over-ceiling prompt and grew it further — one spawn, one
    // refusal and one abort per captured tool call, unbounded.
    session.conversationHistory = [];
    session.forceInit = true;
    // Withhold restarts for a cooldown instead of letting the next ingest spawn
    // a generator that can only abort again.
    session.overflowPausedUntilMs = Date.now() + OVERFLOW_EXHAUSTED_COOLDOWN_MS;
    session.abortReason = 'overflow:exhausted';
    abort(session);
    worker?.broadcastProcessingStatus?.();
    logger.error('SESSION', `Observer conversation still does not fit after ${MAX_CONSECUTIVE_RECYCLES} recycles — pausing this session's observer instead of retrying`, {
      sessionId: session.sessionDbId,
      trigger,
      detail,
      consecutiveRecycles: attempts,
    });
    return { recycled: false, attempts };
  }

  const discardedMessages = session.conversationHistory.length;
  session.conversationHistory = [];
  session.forceInit = true;
  session.abortReason = 'overflow:recycle';
  abort(session);
  worker?.broadcastProcessingStatus?.();

  logger.info('SESSION', 'Retiring the observer conversation and starting a fresh generation', {
    sessionId: session.sessionDbId,
    trigger,
    detail,
    discardedMessages,
    consecutiveRecycles: attempts,
  });

  return { recycled: true, attempts };
}

function abort(session: ActiveSession): void {
  try {
    session.abortController.abort();
  } catch {
    // best-effort; AbortController.abort() should not throw in normal use.
  }
}
