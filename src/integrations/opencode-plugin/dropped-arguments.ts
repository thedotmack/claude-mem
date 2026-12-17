/**
 * Names of tool arguments that OpenCode's built-in input repair removed before
 * validation. The tracker is in-memory only: it stores key names, never values,
 * and is purged when an `execute.after` hook consumes its call.
 *
 * The host drops an undeclared root key only when `additionalProperties` is
 * `false`, the schema has no `patternProperties`/composition, and no required
 * key is missing (`packages/core/src/plugin/tool-input-repair.ts:170`, 2.4.4).
 * This module never copies that predicate: it compares the raw bus keys with
 * the repaired input the host hands to `execute.after`.
 */

// Memory bounds on a long-lived OpenCode server. None is measured; each keeps
// the tracker small, and hitting one only means a note is not shown.
// Same cap as the adapter's other per-session maps (MAX_TRACKED_SESSIONS,
// MAX_SESSION_MAP_ENTRIES): a call is consumed by its own `execute.after`, so
// only calls whose hook never fires accumulate here.
export const MAX_TRACKED_CALLS = 1000;
// A row older than this belongs to a call whose hook never came (a crash or an
// aborted turn); real calls are consumed well within one tool run.
export const TRACKED_CALL_TTL_MS = 5 * 60_000;
// Abuse protection: names come from model output. A real call has a handful of
// root keys, so these bounds only cut a pathological input short; a cut key is
// simply not named in the note.
export const MAX_TRACKED_KEYS_PER_CALL = 32;
export const MAX_TRACKED_KEY_CHARS = 64;

export interface DroppedArgumentsTracker {
  trackCalled(id: string, sessionID: string | undefined, keys: Iterable<string>): void;
  has(id: string): boolean;
  consume(
    id: string,
    sessionID: string | undefined,
    claudeMemCall: boolean,
    repairedKeys: Iterable<string>,
    declaredKeys: ReadonlySet<string> | undefined,
  ): string[];
  forgetSession(sessionID: string): void;
  size(): number;
}

interface TrackedCall {
  sessionID: string | undefined;
  keys: string[];
  at: number;
}

/** One cleaning rule for tracked, repaired and declared names; never a value. */
function normalizeTrackedKey(key: string): string {
  return key.replace(/[\r\n\t]/g, "").trim().slice(0, MAX_TRACKED_KEY_CHARS);
}

function normalizedKeys(keys: Iterable<string>): string[] {
  const names = new Set<string>();
  for (const key of keys) {
    if (typeof key !== "string") continue;
    const name = normalizeTrackedKey(key);
    if (name) names.add(name);
  }
  return [...names];
}

/**
 * Raw keys missing from the repaired input and not declared; never values.
 * `declaredKeys` absent means an opaque schema (`$ref`, composition), so no
 * name is invented. A raw set of exactly `{value}` is the sentinel a
 * stringified input produces after `asRecord`; it is not an argument name.
 *
 * Every side of the comparison goes through `normalizeTrackedKey`: a retained
 * long or control-character key must match the bounded name stored by the
 * tracker, and a dropped `"fields "` must be recognized as declared `fields`.
 */
export function detectDroppedKeys(
  rawKeys: Iterable<string>,
  repairedKeys: Iterable<string>,
  declaredKeys: ReadonlySet<string> | undefined,
): string[] {
  if (declaredKeys === undefined) return [];

  const repaired = new Set(normalizedKeys(repairedKeys));
  const raw = normalizedKeys(rawKeys);
  const declared = new Set(normalizedKeys(declaredKeys));
  if (raw.length === 1 && raw[0] === "value" && !declared.has("value")) return [];

  return raw.filter((key) => !repaired.has(key) && !declared.has(key)).sort();
}

export function createDroppedArgumentsTracker(options?: {
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
}): DroppedArgumentsTracker {
  const maxEntries = options?.maxEntries ?? MAX_TRACKED_CALLS;
  const ttlMs = options?.ttlMs ?? TRACKED_CALL_TTL_MS;
  const now = options?.now ?? Date.now;
  const calls = new Map<string, TrackedCall>();

  const expired = (entry: TrackedCall): boolean => now() - entry.at >= ttlMs;

  const purgeExpired = (): void => {
    for (const [id, entry] of calls) {
      if (expired(entry)) calls.delete(id);
    }
  };

  return {
    trackCalled(id, sessionID, keys) {
      if (!id) return;

      const cleaned = new Set<string>();
      for (const key of keys) {
        if (typeof key !== "string") continue;
        const name = normalizeTrackedKey(key);
        if (name) cleaned.add(name);
      }

      purgeExpired();
      calls.delete(id);
      calls.set(id, {
        sessionID,
        keys: [...cleaned].sort().slice(0, MAX_TRACKED_KEYS_PER_CALL),
        at: now(),
      });

      while (calls.size > maxEntries) {
        const oldest = calls.keys().next().value;
        if (oldest === undefined) break;
        calls.delete(oldest);
      }
    },

    has(id) {
      const entry = calls.get(id);
      return entry !== undefined && !expired(entry);
    },

    consume(id, sessionID, claudeMemCall, repairedKeys, declaredKeys) {
      const entry = calls.get(id);
      calls.delete(id);
      if (!entry || expired(entry) || !claudeMemCall) return [];
      if (entry.sessionID !== undefined && sessionID !== undefined && entry.sessionID !== sessionID) {
        return [];
      }
      return detectDroppedKeys(entry.keys, repairedKeys, declaredKeys);
    },

    forgetSession(sessionID) {
      for (const [id, entry] of calls) {
        if (entry.sessionID === sessionID) calls.delete(id);
      }
    },

    size() {
      return calls.size;
    },
  };
}

interface TextPart {
  type: "text";
  text: string;
}

function textPart(text: string): TextPart {
  return { type: "text", text };
}

/** Small local formatter: the shared `renderKeyList` formats key names, not values. */
function stringifyOutput(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    try {
      return String(value);
    } catch {
      return "";
    }
  }
}

/**
 * Prefix a note to the model-facing result. The host reads `result.content`
 * (`packages/core/src/tool.ts:225`) and normalizes string/array content
 * (`packages/core/src/tool/runtime.ts:322-326`), so this never returns a bare
 * string for `event.result`. A frozen object is annotated in a new object; an
 * accessor that throws, an array, or another non-object returns the original
 * unchanged so the call-site can leave `event.result` alone.
 */
export function appendResultNote(result: unknown, line: string): unknown {
  if (typeof result === "string") {
    return { content: [textPart(line), textPart(result)] };
  }
  if (result === null || typeof result !== "object" || Array.isArray(result)) return result;

  try {
    const record = result as Record<string, unknown>;
    const content = record.content;
    let preserved: unknown[];

    if (typeof content === "string") {
      preserved = [textPart(content)];
    } else if (Array.isArray(content)) {
      // An empty content array is how the host represents "no content"; keep
      // its `output` visible exactly like the absent/null case.
      preserved = content.length === 0 && record.output !== undefined
        ? [textPart(stringifyOutput(record.output))]
        : [...content];
    } else if (content === undefined || content === null) {
      preserved = record.output === undefined ? [] : [textPart(stringifyOutput(record.output))];
    } else {
      return result;
    }

    return { ...record, content: [textPart(line), ...preserved] };
  } catch {
    return result;
  }
}
