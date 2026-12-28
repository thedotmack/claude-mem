// SPDX-License-Identifier: Apache-2.0

import type { ActiveSession, PendingMessageWithId } from '../../worker-types.js';

/**
 * Isolated RAM-only message source for explicit observer recovery runs.
 *
 * Feeds historical candidates (preserving original `created_at_epoch`
 * timestamps without the live 5-minute buffer age bound) directly to observer
 * providers without touching `SessionManager.sessions` or `SessionMessageBuffer`.
 */
export interface TransientRecoveryMessageSource {
  getMessageIterator(): AsyncIterableIterator<PendingMessageWithId>;
  claimNextObservation(accepts: (message: PendingMessageWithId) => boolean): PendingMessageWithId | null;
  getClaimedMessages(): PendingMessageWithId[];
  confirmClaimedMessages(): void;
  resetProcessingToPending(): number;
  dropRemaining(): number;
  readonly remainingCount: number;
}

export interface TransientRecoveryQueueOptions {
  /** Guard called before claiming each next message; returning false stops iteration. */
  canClaimNext?: () => boolean;
}

export class TransientRecoveryQueue implements TransientRecoveryMessageSource {
  private readonly pending: PendingMessageWithId[];
  private claimed: PendingMessageWithId[] = [];
  private session: ActiveSession | null = null;

  constructor(
    candidates: PendingMessageWithId[],
    private readonly options: TransientRecoveryQueueOptions = {},
  ) {
    this.pending = [...candidates];
  }

  attachSession(session: ActiveSession): void {
    this.session = session;
  }

  get remainingCount(): number {
    return this.pending.length + this.claimed.length;
  }

  async *getMessageIterator(): AsyncIterableIterator<PendingMessageWithId> {
    while (this.pending.length > 0) {
      if (this.session?.abortController.signal.aborted) break;
      if (this.options.canClaimNext && !this.options.canClaimNext()) break;
      const next = this.pending.shift();
      if (!next) break;
      this.claimed.push(next);
      if (this.session) {
        this.session.claimedMessageIds = this.claimed.map((message) => message._persistentId);
        if (this.session.earliestPendingTimestamp === null
          || next._originalTimestamp < this.session.earliestPendingTimestamp) {
          this.session.earliestPendingTimestamp = next._originalTimestamp;
        }
      }
      yield next;
    }
  }

  claimNextObservation(accepts: (message: PendingMessageWithId) => boolean): PendingMessageWithId | null {
    if (this.session?.abortController.signal.aborted) return null;
    if (this.options.canClaimNext && !this.options.canClaimNext()) return null;
    const head = this.pending[0];
    if (!head || head.type !== 'observation' || !accepts(head)) return null;
    this.pending.shift();
    this.claimed.push(head);
    if (this.session) {
      this.session.claimedMessageIds.push(head._persistentId);
      if (this.session.earliestPendingTimestamp === null
        || head._originalTimestamp < this.session.earliestPendingTimestamp) {
        this.session.earliestPendingTimestamp = head._originalTimestamp;
      }
    }
    return head;
  }

  getClaimedMessages(): PendingMessageWithId[] {
    return [...this.claimed];
  }

  confirmClaimedMessages(): void {
    this.claimed = [];
    if (this.session) {
      this.session.claimedMessageIds.length = 0;
    }
  }

  resetProcessingToPending(): number {
    const count = this.claimed.length;
    if (count > 0) {
      this.pending.unshift(...this.claimed);
      this.claimed = [];
    }
    if (this.session) {
      this.session.claimedMessageIds.length = 0;
    }
    return count;
  }

  dropRemaining(): number {
    const dropped = this.pending.length + this.claimed.length;
    this.pending.length = 0;
    this.claimed = [];
    if (this.session) {
      this.session.claimedMessageIds.length = 0;
    }
    return dropped;
  }
}
