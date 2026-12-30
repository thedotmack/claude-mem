import { queuedObservationFields } from './observation-batch.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { buildObservationPrompt, renderObservationPrompt, type ObservationPromptParts } from '../../sdk/prompts.js';
import { logger } from '../../utils/logger.js';
import type { PendingMessageWithId } from '../worker-types.js';

/**
 * Codex-only prompt pieces: Codex keeps each event's pending id, timestamp and
 * tool-use id as metadata and bounds the first event by its own character cap.
 * The provider-neutral claim/append loop lives in observation-batch.ts.
 */

export function observationMetadata(message: PendingMessageWithId): string {
  return `Observation metadata: ${JSON.stringify({ pendingId: message._persistentId,
    timestamp: message._originalTimestamp, promptNumber: message.prompt_number,
    agentId: message.agentId, agentType: message.agentType, toolUseId: message.toolUseId })}\n`;
}

export function queuedObservationPrompt(message: PendingMessageWithId, fieldMaxChars: number, sanitize: boolean): string {
  return observationMetadata(message) + buildObservationPrompt({ id: message._persistentId,
    tool_name: message.tool_name!, ...queuedObservationFields(message, fieldMaxChars, sanitize), created_at_epoch: message._originalTimestamp,
    cwd: message.cwd }, fieldMaxChars);
}

/** Keep structure and metadata; an exceptional oversized single item uses explicit elision. */
export function boundObservationPrompt(parts: ObservationPromptParts, maxChars: number, metadata = ''): string {
  const prompt = metadata + renderObservationPrompt(parts);
  if (prompt.length <= maxChars) return prompt;
  const shrinkField = (text: string, budget: number): string => {
    if (text.length <= budget) return text;
    const headChars = Math.floor(budget / 2);
    const { head, tail } = retainTextHeadTail(text, headChars, budget - headChars);
    return `${head}<elided chars="${text.length - head.length - tail.length}" />${tail}`;
  };
  const shrink = (budget: number) => metadata + renderObservationPrompt({ ...parts,
    parameters: shrinkField(parts.parameters, budget), outcome: shrinkField(parts.outcome, budget) });
  if (shrink(0).length > maxChars) {
    // The wrapper alone (tool name, cwd, metadata) is over budget. That is the
    // same on every retry, so send it with both fields elided rather than
    // fail a turn that can never fit; the budget only bounds batching.
    logger.warn('SDK', 'Codex observation metadata exceeds the batch character limit; sending it with both fields elided', {
      boundedChars: shrink(0).length, maxChars,
    });
    return shrink(0);
  }
  let low = 0, high = maxChars;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (shrink(mid).length <= maxChars) low = mid;
    else high = mid - 1;
  }
  const bounded = shrink(low);
  logger.debug('SDK', 'Codex observation elided to batch limit', { originalChars: prompt.length, boundedChars: bounded.length, maxChars });
  return bounded;
}
