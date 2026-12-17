import { describe, it, expect } from "bun:test";
import {
  MAX_TRACKED_CALLS,
  MAX_TRACKED_KEYS_PER_CALL,
  MAX_TRACKED_KEY_CHARS,
  TRACKED_CALL_TTL_MS,
  appendResultNote,
  createDroppedArgumentsTracker,
  detectDroppedKeys,
} from "../../src/integrations/opencode-plugin/dropped-arguments";

describe("detectDroppedKeys", () => {
  const declared = new Set(["list", "fields"]);

  it("returns a raw key the host removed and the schema does not declare", () => {
    expect(detectDroppedKeys(["items"], [], declared)).toEqual(["items"]);
  });

  it("returns nothing when the repaired input still holds the key", () => {
    expect(detectDroppedKeys(["items"], ["items"], declared)).toEqual([]);
  });

  it("never reports a declared key that disappeared", () => {
    expect(detectDroppedKeys(["list", "fields"], ["list"], declared)).toEqual([]);
  });

  it("ignores the value sentinel used for a stringified input", () => {
    expect(detectDroppedKeys(["value"], [], declared)).toEqual([]);
  });

  it("still reports an undeclared key next to the value sentinel", () => {
    expect(detectDroppedKeys(["value", "bogus"], [], declared)).toEqual(["bogus", "value"]);
  });

  it("reports an undeclared key the host removed", () => {
    expect(detectDroppedKeys(["bogus"], [], declared)).toEqual(["bogus"]);
  });

  it("returns nothing for an opaque schema without literal properties", () => {
    expect(detectDroppedKeys(["items"], [], undefined)).toEqual([]);
  });

  it("sorts and deduplicates every dropped name", () => {
    expect(detectDroppedKeys(["e", "d", "c", "b", "a", "a"], [], new Set())).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });

  it("returns nothing when nothing was dropped", () => {
    expect(detectDroppedKeys([], [], declared)).toEqual([]);
    expect(detectDroppedKeys(["list", "fields"], ["list", "fields"], declared)).toEqual([]);
  });
});

describe("dropped arguments tracker", () => {
  it("exposes the documented defaults", () => {
    expect(MAX_TRACKED_CALLS).toBe(1000);
    expect(TRACKED_CALL_TTL_MS).toBe(5 * 60_000);
    expect(MAX_TRACKED_KEYS_PER_CALL).toBe(32);
    expect(MAX_TRACKED_KEY_CHARS).toBe(64);
  });

  it("evicts the oldest entry beyond maxEntries", () => {
    const tracker = createDroppedArgumentsTracker({ maxEntries: 2 });
    tracker.trackCalled("a", "ses", ["one"]);
    tracker.trackCalled("b", "ses", ["two"]);
    tracker.trackCalled("c", "ses", ["three"]);

    expect(tracker.size()).toBe(2);
    expect(tracker.has("a")).toBe(false);
    expect(tracker.has("b")).toBe(true);
    expect(tracker.has("c")).toBe(true);
  });

  it("expires entries after the TTL", () => {
    let now = 1_000;
    const tracker = createDroppedArgumentsTracker({ ttlMs: 50, now: () => now });
    tracker.trackCalled("call", "ses", ["items"]);

    now += 49;
    expect(tracker.has("call")).toBe(true);
    now = now + 1;
    expect(tracker.has("call")).toBe(false);
    expect(tracker.consume("call", "ses", true, [], new Set(["list"]))).toEqual([]);
  });

  it("drops an entry whose session does not match when both are provided", () => {
    const tracker = createDroppedArgumentsTracker();
    tracker.trackCalled("call", "ses-a", ["items"]);

    expect(tracker.consume("call", "ses-b", true, [], new Set(["list"]))).toEqual([]);
    expect(tracker.has("call")).toBe(false);
  });

  it("does not reject when only one side has a session", () => {
    const tracker = createDroppedArgumentsTracker();
    tracker.trackCalled("call", undefined, ["items"]);

    expect(tracker.consume("call", "ses", true, [], new Set(["list"]))).toEqual(["items"]);
  });

  it("returns the diff for a claude-mem call and purges the entry", () => {
    const tracker = createDroppedArgumentsTracker();
    tracker.trackCalled("call", "ses", ["list", "items"]);

    expect(tracker.consume("call", "ses", true, ["list"], new Set(["list", "fields"]))).toEqual([
      "items",
    ]);
    expect(tracker.has("call")).toBe(false);
  });

  it("returns nothing and still purges for a non claude-mem call", () => {
    const tracker = createDroppedArgumentsTracker();
    tracker.trackCalled("call", "ses", ["items"]);

    expect(tracker.consume("call", "ses", false, [], new Set(["list"]))).toEqual([]);
    expect(tracker.has("call")).toBe(false);
  });

  it("returns nothing for an unknown id", () => {
    const tracker = createDroppedArgumentsTracker();
    expect(tracker.consume("missing", "ses", true, [], new Set(["list"]))).toEqual([]);
  });

  it("ignores an empty id", () => {
    const tracker = createDroppedArgumentsTracker();
    tracker.trackCalled("", "ses", ["items"]);
    expect(tracker.size()).toBe(0);
  });

  it("forgets every entry of one session only", () => {
    const tracker = createDroppedArgumentsTracker();
    tracker.trackCalled("a", "ses-a", ["one"]);
    tracker.trackCalled("b", "ses-a", ["two"]);
    tracker.trackCalled("c", "ses-b", ["three"]);

    tracker.forgetSession("ses-a");

    expect(tracker.has("a")).toBe(false);
    expect(tracker.has("b")).toBe(false);
    expect(tracker.has("c")).toBe(true);
  });

  it("cleans, deduplicates, sorts and caps tracked key names", () => {
    const tracker = createDroppedArgumentsTracker();
    const noisy = "  it\nem\ts  ";
    const long = "x".repeat(MAX_TRACKED_KEY_CHARS + 10);
    const many = Array.from({ length: MAX_TRACKED_KEYS_PER_CALL + 5 }, (_, index) =>
      String.fromCharCode(97 + index),
    );
    tracker.trackCalled("call", "ses", [noisy, noisy, long, "", "   ", ...many]);

    const keys = tracker.consume("call", "ses", true, [], new Set());
    expect(keys).toContain("items");
    expect(keys).toContain("x".repeat(MAX_TRACKED_KEY_CHARS));
    expect(keys).not.toContain("x".repeat(MAX_TRACKED_KEY_CHARS + 1));
    expect(keys).not.toContain(noisy);
    expect(keys).not.toContain("");
    expect(keys).toHaveLength(MAX_TRACKED_KEYS_PER_CALL);
    expect(keys).toEqual([...keys].sort());
  });

  it("matches a retained long key after the same normalization", () => {
    const tracker = createDroppedArgumentsTracker();
    const long = "x".repeat(MAX_TRACKED_KEY_CHARS + 6);
    tracker.trackCalled("call", "ses", [long]);

    expect(tracker.consume("call", "ses", true, [long], new Set())).toEqual([]);
  });

  it("does not report a retained control-character key as dropped", () => {
    const tracker = createDroppedArgumentsTracker();
    tracker.trackCalled("call", "ses", ["it\nems"]);

    expect(tracker.consume("call", "ses", true, ["it\nems"], new Set(["list"]))).toEqual([]);
  });

  it("still reports a dropped key as its cleaned name", () => {
    const tracker = createDroppedArgumentsTracker();
    tracker.trackCalled("call", "ses", ["it\nems"]);

    expect(tracker.consume("call", "ses", true, [], new Set(["list"]))).toEqual(["items"]);
  });

  it("silences a dropped key that normalizes to a declared name", () => {
    const tracker = createDroppedArgumentsTracker();
    tracker.trackCalled("call", "ses", ["fields "]);

    expect(tracker.consume("call", "ses", true, [], new Set(["fields"]))).toEqual([]);
  });
});

describe("appendResultNote", () => {
  const line = "Ignored unknown argument(s): items";

  it("prefixes a string content and preserves metadata", () => {
    const result = { content: "saved", metadata: { ok: true } };
    const annotated = appendResultNote(result, line) as {
      content: Array<{ type: string; text: string }>;
      metadata: unknown;
    };

    expect(annotated.content).toEqual([
      { type: "text", text: line },
      { type: "text", text: "saved" },
    ]);
    expect(annotated.metadata).toEqual({ ok: true });
    expect(result.content).toBe("saved");
  });

  it("copies an array content and puts the note first", () => {
    const original = [{ type: "text", text: "saved" }];
    const result = { content: original };
    const annotated = appendResultNote(result, line) as {
      content: Array<{ type: string; text: string }>;
    };

    expect(annotated.content[0]).toEqual({ type: "text", text: line });
    expect(annotated.content[1]).toEqual({ type: "text", text: "saved" });
    expect(annotated.content).not.toBe(original);
    expect(original).toHaveLength(1);
  });

  it("serializes output when content is absent", () => {
    const annotated = appendResultNote({ output: { ok: true } }, line) as {
      content: Array<{ type: string; text: string }>;
    };

    expect(annotated.content[0]).toEqual({ type: "text", text: line });
    expect(annotated.content[1]?.text).toContain('"ok":true');
  });

  it("serializes output when content is an empty array", () => {
    const annotated = appendResultNote({ content: [], output: { ok: true } }, line) as {
      content: Array<{ type: string; text: string }>;
    };

    expect(annotated.content[0]).toEqual({ type: "text", text: line });
    expect(annotated.content[1]?.text).toContain('"ok":true');
  });

  it("keeps only the note when neither content nor output exists", () => {
    expect(appendResultNote({}, line)).toEqual({ content: [{ type: "text", text: line }] });
    expect(appendResultNote({ content: [] }, line)).toEqual({
      content: [{ type: "text", text: line }],
    });
    expect(appendResultNote({ content: null }, line)).toEqual({
      content: [{ type: "text", text: line }],
    });
  });

  it("wraps a string result instead of returning a string", () => {
    expect(appendResultNote("saved", line)).toEqual({
      content: [
        { type: "text", text: line },
        { type: "text", text: "saved" },
      ],
    });
  });

  it("returns an array result unchanged", () => {
    const result = ["saved"];
    expect(appendResultNote(result, line)).toBe(result);
  });

  it("returns null and primitive results unchanged", () => {
    expect(appendResultNote(null, line)).toBe(null);
    expect(appendResultNote(42, line)).toBe(42);
    expect(appendResultNote(false, line)).toBe(false);
  });

  it("annotates a frozen object in a new object without touching the original", () => {
    const result = Object.freeze({ content: ["saved"], output: "kept" });
    const annotated = appendResultNote(result, line) as {
      content: Array<{ type: string; text: string }>;
      output: string;
    };

    expect(annotated).not.toBe(result);
    expect(annotated.content[0]).toEqual({ type: "text", text: line });
    expect(annotated.output).toBe("kept");
    expect(result.content).toEqual(["saved"]);
  });

  it("returns the original when an accessor throws", () => {
    const result = {
      get content(): string {
        throw new Error("boom");
      },
    };

    expect(appendResultNote(result, line)).toBe(result);
  });

  it("returns the original for an unexpected content shape", () => {
    const result = { content: { type: "text", text: "saved" } };
    expect(appendResultNote(result, line)).toBe(result);
  });
});
