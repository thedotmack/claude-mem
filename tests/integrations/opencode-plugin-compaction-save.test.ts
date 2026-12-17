import { describe, it, expect } from "bun:test";
import {
  COMPACTION_SAVE_REMINDER,
  CompactionSaveRequests,
  MAX_PENDING_SAVE_SESSIONS,
  MAX_SAVE_REMINDERS,
} from "../../src/integrations/opencode-plugin/compaction-save";

describe("compaction save requests", () => {
  it("returns the reminder twice at most for a marked session", () => {
    const requests = new CompactionSaveRequests();
    requests.mark("ses_one");
    expect(requests.consume("ses_one")).toBe(COMPACTION_SAVE_REMINDER);
    expect(requests.consume("ses_one")).toBe(COMPACTION_SAVE_REMINDER);
    expect(requests.consume("ses_one")).toBeNull();
  });

  it("keeps sessions isolated", () => {
    const requests = new CompactionSaveRequests();
    requests.mark("ses_one");
    expect(requests.consume("ses_two")).toBeNull();
    expect(requests.consume("ses_one")).toBe(COMPACTION_SAVE_REMINDER);
  });

  it("stops after a successful save", () => {
    const requests = new CompactionSaveRequests();
    requests.mark("ses_one");
    expect(requests.consume("ses_one")).toBe(COMPACTION_SAVE_REMINDER);
    requests.saved("ses_one");
    expect(requests.consume("ses_one")).toBeNull();
  });

  it("resets the retry budget on a new compaction", () => {
    const requests = new CompactionSaveRequests();
    requests.mark("ses_one");
    requests.consume("ses_one");
    requests.consume("ses_one");
    requests.mark("ses_one");
    expect(requests.size).toBe(1);
    expect(requests.consume("ses_one")).toBe(COMPACTION_SAVE_REMINDER);
  });

  it("forgets a deleted session", () => {
    const requests = new CompactionSaveRequests();
    requests.mark("ses_one");
    requests.forget("ses_one");
    expect(requests.consume("ses_one")).toBeNull();
  });

  it("bounds the pending set", () => {
    const requests = new CompactionSaveRequests();
    for (let index = 0; index <= MAX_PENDING_SAVE_SESSIONS; index += 1) requests.mark(`ses_${index}`);
    expect(requests.size).toBe(MAX_PENDING_SAVE_SESSIONS);
    expect(requests.consume("ses_0")).toBeNull();
    expect(requests.consume(`ses_${MAX_PENDING_SAVE_SESSIONS}`)).toBe(COMPACTION_SAVE_REMINDER);
  });

  it("refreshes recency on a repeated mark, so the oldest entry is evicted", () => {
    const requests = new CompactionSaveRequests();
    for (let index = 0; index < MAX_PENDING_SAVE_SESSIONS; index += 1) requests.mark(`ses_${index}`);
    requests.mark("ses_0");
    requests.mark("ses_new");
    expect(requests.size).toBe(MAX_PENDING_SAVE_SESSIONS);
    expect(requests.consume("ses_0")).toBe(COMPACTION_SAVE_REMINDER);
    expect(requests.consume("ses_1")).toBeNull();
    expect(requests.consume("ses_new")).toBe(COMPACTION_SAVE_REMINDER);
  });

  it("keeps the reminder short and free of dynamic values", () => {
    expect(MAX_SAVE_REMINDERS).toBe(2);
    expect(COMPACTION_SAVE_REMINDER.length).toBeLessThanOrEqual(400);
    expect(COMPACTION_SAVE_REMINDER).toContain("work_state_write");
    expect(COMPACTION_SAVE_REMINDER).not.toContain("${");
    expect(COMPACTION_SAVE_REMINDER).not.toContain("<private>");
  });
});
