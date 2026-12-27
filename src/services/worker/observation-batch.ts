import type { PendingMessageWithId } from '../worker-types.js';

/** Storage has one attribution context per response, so changes are batch barriers. */
export function sameObservationContext(first: PendingMessageWithId, next: PendingMessageWithId): boolean {
  return next.type === 'observation' && first.prompt_number === next.prompt_number
    && first.captureProject === next.captureProject
    && first.agentId === next.agentId && first.agentType === next.agentType && first.cwd === next.cwd
    // Branch-scoped memory stamps one checkout commit per stored batch.
    && first.commitSha === next.commitSha && (first.branch ?? null) === (next.branch ?? null);
}

/**
 * One provider-neutral observation batch: the first rendered event plus every
 * same-context event the provider's claim and budget accept, in FIFO order.
 *
 * The loop never waits for more work. The claim source scans the live buffer
 * for the next matching event, skipping other contexts, summaries and events
 * that need their own pass, and never renders an event it does not keep:
 * `needsOwnPass` rejects before `render`, and `fits` decides on the rendered
 * addition. Providers own the rendering and the budget; this function owns the
 * claim/append order so four providers cannot drift apart.
 */
export interface ObservationBatchSpec {
  /** Maximum events in the prompt, including the first; 1 disables batching. */
  count: number;
  /** The already-rendered (and, where needed, bounded) first event. */
  firstPrompt: string;
  /** Claim the next queued event when the predicate accepts it. */
  claim: (accepts: (candidate: PendingMessageWithId) => boolean) => PendingMessageWithId | null;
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
    });
    if (!next) break;
    combined += '\n\n' + addition;
  }
  return combined;
}
