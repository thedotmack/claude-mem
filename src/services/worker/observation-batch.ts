import type { PendingMessageWithId } from '../worker-types.js';
import { prepareObservationFields } from './field-optimizer.js';

export function queuedObservationFields(message: PendingMessageWithId, maxChars: number, enabled: boolean) {
  const fields = prepareObservationFields({
    toolName: message.tool_name, toolInput: message.tool_input, toolOutput: message.tool_response,
  }, maxChars, enabled, false);
  return { tool_input: JSON.stringify(fields.toolInput), tool_output: JSON.stringify(fields.toolOutput) };
}

/** Storage has one attribution context per response, so changes are batch barriers. */
export function sameObservationContext(first: PendingMessageWithId, next: PendingMessageWithId): boolean {
  return next.type === 'observation' && first.prompt_number === next.prompt_number
    && first.captureProject === next.captureProject
    && first.agentId === next.agentId && first.agentType === next.agentType && first.cwd === next.cwd
    // Branch-scoped memory stamps one checkout commit per stored batch.
    && first.commitSha === next.commitSha && (first.branch ?? null) === (next.branch ?? null);
}

/**
 * Parallel subagents share one session queue, so their observations interleave.
 * Another agent's observation can wait for its own turn while this agent's
 * batch fills. Everything else keeps its place: a summary, and this agent's
 * own next event when its context differs or it needs its own pass.
 */
export function isOtherAgentObservation(first: PendingMessageWithId, next: PendingMessageWithId): boolean {
  return next.type === 'observation' && (first.agentId ?? '') !== (next.agentId ?? '');
}

/**
 * One provider-neutral observation batch: the first rendered event plus every
 * same-context event the provider's claim and budget accept, in FIFO order.
 *
 * The loop never waits for more work, passes over nothing but other agents'
 * observations (every other rejected event is a barrier that ends the batch),
 * and never renders an event of another context: `needsOwnPass` rejects before `render`, and `fits` decides on the rendered
 * addition. Providers own the rendering and the budget; this function owns the
 * claim/append order so four providers cannot drift apart.
 */
export interface ObservationBatchSpec {
  /** Maximum events in the prompt, including the first; 1 disables batching. */
  count: number;
  /** The already-rendered (and, where needed, bounded) first event. */
  firstPrompt: string;
  /** Claim the next queued event `accepts` takes, looking behind a rejected one only when `mayPassOver` allows it. */
  claim: (
    accepts: (candidate: PendingMessageWithId) => boolean,
    mayPassOver: (candidate: PendingMessageWithId) => boolean,
  ) => PendingMessageWithId | null;
  /** Render one additional event. */
  render: (candidate: PendingMessageWithId) => string;
  /** Whether the rendered addition still fits the provider's batch budget. */
  fits: (addition: string, combined: string, candidate: PendingMessageWithId) => boolean;
  /** Reject an event that needs its own condensation pass. */
  needsOwnPass?: (candidate: PendingMessageWithId) => boolean;
}

export function extendObservationPrompt(first: PendingMessageWithId, spec: ObservationBatchSpec): string {
  let combined = spec.firstPrompt;
  for (let size = 1; size < spec.count; size++) {
    let addition = '';
    const next = spec.claim(candidate => {
      if (!sameObservationContext(first, candidate)) return false;
      if (spec.needsOwnPass?.(candidate)) return false;
      addition = spec.render(candidate);
      return spec.fits(addition, combined, candidate);
    }, candidate => isOtherAgentObservation(first, candidate));
    if (!next) break;
    combined += '\n\n' + addition;
  }
  return combined;
}
