/**
 * Bounded reminders after a successful compaction. The host's compaction
 * request is a summary that forbids tool calls, so the save is asked for at
 * the next primary requests instead, never inside the compaction itself.
 * A failed or ignored save earns one retry; a successful write clears it.
 */

export const COMPACTION_SAVE_REMINDER =
  "[claude-mem] The conversation was compacted since the last request. Before continuing, save the work state with work_state_write: the list, the current task, its status, and the open items.";

/** Bounds the per-session marks on a long-lived server, like the adapter's other maps. */
export const MAX_PENDING_SAVE_SESSIONS = 1000;

/** One reminder plus one retry: enough for an ignored or failed save, never a loop. */
export const MAX_SAVE_REMINDERS = 2;

export class CompactionSaveRequests {
  /** Reminders left per session; a new compaction resets the budget. */
  private readonly remaining = new Map<string, number>();

  /** A successful compaction; repeated marks keep one entry and refresh its recency. */
  mark(sessionID: string): void {
    this.remaining.delete(sessionID);
    this.remaining.set(sessionID, MAX_SAVE_REMINDERS);
    while (this.remaining.size > MAX_PENDING_SAVE_SESSIONS) {
      const oldest = this.remaining.keys().next().value;
      if (oldest === undefined) break;
      this.remaining.delete(oldest);
    }
  }

  /** The reminder for this request while the budget lasts, or null. */
  consume(sessionID: string): string | null {
    const left = this.remaining.get(sessionID);
    if (left === undefined) return null;
    if (left <= 1) this.remaining.delete(sessionID);
    else this.remaining.set(sessionID, left - 1);
    return COMPACTION_SAVE_REMINDER;
  }

  /** A successful work_state_write: nothing left to ask. */
  saved(sessionID: string): void {
    this.remaining.delete(sessionID);
  }

  forget(sessionID: string): void {
    this.remaining.delete(sessionID);
  }

  get size(): number {
    return this.remaining.size;
  }
}
