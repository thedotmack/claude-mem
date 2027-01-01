/**
 * OpenCode V2 plugin adapter.
 *
 * V2 replaced the returned-hooks-object contract with `Plugin.define`:
 * the default export is `{ id, setup }` (or `{ id, effect }`), and `setup(ctx)`
 * registers behavior imperatively instead of returning a hook map. V2 validates
 * the module with `Schema.Struct({ id, effect })` / `Schema.Struct({ id, setup })`
 * and rejects anything else with "Plugin must export a default definition with an
 * id and an effect or setup function" — a v1 hooks object is not accepted, and
 * the two APIs are not translated into each other.
 *
 * The v1 -> v2 hook mapping this file implements:
 *
 *   v1 `tool.execute.after`              -> ctx.tool.hook("execute.after")
 *   —  (pre-validation detection, no V1 equivalent)
 *                                       -> ctx.tool.hook("execute.before")
 *   v1 `chat.message` (user)             -> ctx.session.hook("prompt")
 *   v1 `experimental.session.compacting` -> ctx.session.hook("compaction") drops the
 *                                           cached memory; the bus event
 *                                           `session.compaction.ended` summarizes
 *   v1 `event` `session.idle`            -> bus `session.execution.succeeded`
 *   v1 `event` `session.deleted`         -> bus `session.deleted`
 *   v1 `experimental.chat.system.transform` -> ctx.session.hook("context")
 *   v1 `tool` (custom tool map)          -> ctx.tool.transform()
 *
 * The bus is `ctx.event.subscribe()`. Its events are `{ type, data, location }`
 * envelopes (`@opencode/schema` Event), not V1's `{ type, properties }`, and V2
 * has no `session.idle`: a finished turn is `session.execution.succeeded`. The
 * last `session.text.ended` before it carries the assistant reply for the
 * summary, since V2's context has no V1 `client` to read messages back from.
 *
 * V2's `ctx` is structurally unknown to this package (it ships no dependency on
 * `@opencode/plugin`, to stay bundle-safe), so the surface is typed locally
 * and read defensively: the plugin API is still beta and field shapes can move.
 */

import { nativeSearchDescription } from "../../shared/search-first.js";
import { join } from "path";
import { isEnrichAllToolsEnabled } from "../../shared/enrich-all-tools-setting.js";
import { SettingsDefaultsManager } from "../../shared/SettingsDefaultsManager.js";
import { isClaudeMemTool, WORK_STATE_WRITE_TOOL } from "../../shared/work-state-tool.js";
import { CompactionSaveRequests } from "./compaction-save.js";
import { CONTEXT_TAG_CLOSE, CONTEXT_TAG_OPEN } from "../../utils/context-injection.js";
import {
  codePointHead,
  guidanceForPaths,
  hintForPath,
  MAX_ENRICHMENT_CHARS,
  normalizeSchema,
  renderKeyList,
} from "./tool-call-guidance.js";
import { createCore, workStateEnabled, type ClaudeMemCore, type CoreContext, type SemanticLookup } from "./core.js";
import { parseValidationIssues, type ValidationIssue } from "../tool-call-issues.js";
import { REAL_OPENCODE_V2_EVENT_TYPES } from "./contract.js";
import {
  appendResultNote,
  createDroppedArgumentsTracker,
  type DroppedArgumentsTracker,
} from "./dropped-arguments.js";

/** The V2 plugin id. Also the handle `opencode.json(c)` uses to disable it. */
export const CLAUDE_MEM_PLUGIN_ID = "claude-mem";

export interface V2Registration {
  dispose(): Promise<void>;
}

export interface V2ToolExecuteAfterEvent {
  status?: string;
  tool?: string;
  sessionID?: string;
  /** Correlates the call with the raw `session.tool.called` bus event. */
  id?: string;
  /** Code Mode nested calls have no bus row and are deliberately not matched. */
  codemode?: boolean;
  info?: { name?: string; input?: unknown };
  input?: Record<string, unknown>;
  args?: Record<string, unknown>;
  result?: unknown;
  error?: { message?: string } | string;
}

/** The V2 `execute.before` envelope, before the host validates the tool input. */
export interface V2ToolExecuteBeforeEvent {
  tool: string;
  sessionID: string;
  agent: string;
  info?: { name?: string; description?: string; input?: unknown };
  input: Record<string, unknown>;
}

export interface V2PromptEvent {
  sessionID: string;
  messageID?: string;
  prompt: { text?: string };
}

export interface V2MessagePart {
  type: string;
  text?: string;
}

export interface V2ContextMessage {
  id?: string;
  role?: string;
  content?: string | V2MessagePart[];
}

export interface V2ContextEvent {
  sessionID: string;
  system: Array<{ type: string; text?: string }>;
  messages?: V2ContextMessage[];
}

export interface V2CompactionEvent {
  sessionID: string;
  messages?: unknown;
}

/**
 * One envelope from `ctx.event.subscribe()`. Every session event carries its
 * session in `data.sessionID`; `session.text.ended` adds the text.
 */
export interface V2BusEvent {
  type?: string;
  data?: {
    sessionID?: string;
    text?: string;
    /** `session.tool.called`: the call id and the raw model input. */
    id?: string;
    input?: Record<string, unknown>;
  };
  /**
   * Where the event happened. The stream covers every location the server
   * hosts, and OpenCode 2.0.23 sends `session.execution.*` and
   * `session.deleted` with `location: null` (found on a live host in #4519).
   */
  location?: { directory?: string } | null;
}

export interface SetupV2Options {
  /** Wait before subscribing again after the event stream ends or fails. */
  resubscribeDelayMs?: number;
}

const RESUBSCRIBE_DELAY_MS = 10_000;

// The prompt hook's model read is best-effort. Bound it to the worker handoff
// deadline so a beta `session.get()` that never settles cannot hold a prompt.
const OBSERVER_MODEL_READ_TIMEOUT_MS = 250;

// Bounds the per-session reply cache on a long-lived server, as core.ts
// bounds its session maps.
const MAX_TRACKED_SESSIONS = 1000;

// Abuse bound: the host's "Arguments provided" block is JSON-parsed only for
// its top-level key names, so a block past this size is not parsed at all.
const MAX_PROVIDED_ARGUMENTS_CHARS = 8 * 1024;

/** The slice of the V2 context this adapter uses. Every member is optional so
 * a beta API change degrades to a no-op instead of failing the whole load. */
export interface OpenCodePluginContextV2 extends CoreContext {
  /**
   * V2 moved the checkout out of the context root: V1 read `ctx.directory`,
   * V2 exposes it as `ctx.location.directory`. Every worker write is keyed by
   * the checkout, so passing an undefined cwd makes the worker reject the
   * observation ("Missing cwd when ingesting observation").
   */
  location?: { directory?: string; workspaceID?: string };
  tool?: {
    hook?: {
      (
        name: "execute.before",
        callback: (event: V2ToolExecuteBeforeEvent) => Promise<void> | void,
      ): Promise<V2Registration>;
      (
        name: "execute.after",
        callback: (event: V2ToolExecuteAfterEvent) => Promise<void> | void,
      ): Promise<V2Registration>;
    };
    transform?: (
      callback: (editor: {
        add(tool: {
          name: string;
          description: string;
          input: Record<string, unknown>;
          execute: (input: Record<string, unknown>) => Promise<{ content: string }>;
        }): void;
      }) => void,
    ) => Promise<V2Registration>;
  };
  session?: {
    hook?: <E>(
      name: string,
      callback: (event: E) => Promise<void> | void,
    ) => Promise<V2Registration>;
    context?: (input: { sessionID: string }) => Promise<readonly unknown[]>;
    /**
     * V2 exposes the session's selected model here, rather than on a
     * chat-message input. Only `id` is endpoint-ready; `providerID` is a map
     * key for the session's endpoints, never an inference model name, and the
     * two must never be concatenated. The read is best-effort (see the
     * `prompt` hook).
     */
    get?: (input: { sessionID: string }) => Promise<{
      model?: { providerID?: string; id?: string };
      parentID?: string | null;
    } | undefined>;
  };
  event?: {
    subscribe?: (options?: {
      signal?: AbortSignal;
      types?: readonly string[];
    }) => AsyncIterable<V2BusEvent>;
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  // A V2 Tool.Error that crossed a serialization boundary is a plain object.
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : String(error);
}

function formatContextBlock(content: string): string {
  return `${CONTEXT_TAG_OPEN}\n${content}\n${CONTEXT_TAG_CLOSE}`;
}

function messageKey(message: V2ContextMessage, index: number): string {
  return typeof message.id === "string" && message.id.length > 0 ? message.id : String(index);
}

/**
 * Appends a text part to a message without mutating its original content array
 * or breaking its prototype chain. Skips injection when an identical text part
 * is already present so repeated hook invocations never stack blocks.
 */
function appendTextToMessage(message: V2ContextMessage, text: string): V2ContextMessage {
  if (Array.isArray(message.content)) {
    const alreadyPresent = message.content.some(
      (part) => part?.type === "text" && part.text === text,
    );
    if (alreadyPresent) return message;
    return Object.assign(Object.create(Object.getPrototypeOf(message)), message, {
      content: [...message.content, { type: "text", text }],
    });
  }
  if (typeof message.content === "string") {
    if (message.content.includes(text)) return message;
    return Object.assign(Object.create(Object.getPrototypeOf(message)), message, {
      content: message.content ? `${message.content}\n\n${text}` : text,
    });
  }
  return Object.assign(Object.create(Object.getPrototypeOf(message)), message, {
    content: [{ type: "text", text }],
  });
}

function findLastUserMessageIndex(messages: V2ContextMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "user") return index;
  }
  return -1;
}

/**
 * Removes the memory blocks an earlier context build left in the system
 * prompt, in place, so the list the host reads back never holds two.
 */
function removeMemoryParts(system: Array<{ type: string; text?: string }>): void {
  for (let index = system.length - 1; index >= 0; index--) {
    const part = system[index];
    if (part?.type === "text" && part.text?.startsWith(CONTEXT_TAG_OPEN)) system.splice(index, 1);
  }
}

function waitUnlessAborted(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    // A pending retry must not keep the host process alive.
    (timer as { unref?: () => void }).unref?.();
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Bounded wait for the bus row that carries the raw keys. The host publishes
 * `session.tool.called` before execution, but the hook and the bus are
 * independent paths; an absent row means silence, never a fabricated key.
 */
// Not measured. The wait only bounds hook-versus-bus ordering: the row is
// published before the tool runs, so it is normally already here and the loop
// never sleeps. When it is missing (a host that does not publish it), a
// claude-mem tool call is delayed by at most this much, and no note is added.
const TRACKED_CALL_WAIT_MS = 50;
// Re-check interval inside that wait: the shortest timer tick, since each
// check is a single map lookup.
const TRACKED_CALL_POLL_MS = 1;

async function waitForTrackedCall(
  tracker: DroppedArgumentsTracker,
  id: string,
  timeoutMs = TRACKED_CALL_WAIT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!tracker.has(id) && Date.now() < deadline) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.min(TRACKED_CALL_POLL_MS, timeoutMs));
      // A pending correlation must not keep the host process alive.
      (timer as { unref?: () => void }).unref?.();
    });
  }
}

/**
 * Literal top-level `properties` only; an opaque schema yields no declared set.
 * The host's Effect Schema form goes through `normalizeSchema` first, like the
 * error guidance, so it is read the same way as a JSON Schema.
 */
function declaredKeys(schema: unknown): Set<string> | undefined {
  const normalized = normalizeSchema(schema);
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) return undefined;
  const properties = (normalized as { properties?: unknown }).properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return undefined;
  return new Set(Object.keys(properties));
}

/**
 * Best-effort, time-bounded read of the prompt's own selected model and
 * provider. A missing `get`, a failed read, or one that never settles all
 * degrade to `{}` (the worker's global model fallback applies) without
 * rejecting or stalling the prompt.
 */
async function readSessionMeta(
  sessionDomain: OpenCodePluginContextV2["session"],
  sessionID: string,
): Promise<{ model?: string; provider?: string; isChild?: boolean }> {
  const get = sessionDomain?.get;
  if (!get) return {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Resolve instead of reject on timeout: the race stays settled even if the
  // real read finishes later, so no rejection goes unhandled.
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), OBSERVER_MODEL_READ_TIMEOUT_MS);
    // A pending read must not keep the host process alive.
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    const session = await Promise.race([
      // Member call preserves the host's `this` binding.
      get.call(sessionDomain, { sessionID }),
      deadline,
    ]);
    if (!session || typeof session !== "object") return {};
    // Both fields come from the same read: the model is the endpoint-ready id,
    // the provider is the map key that selected it. They travel side by side.
    // Trim like V1 before deciding anything: a padded value is still the same
    // id, and a whitespace-only one is no value at all.
    const rawModelID = session.model?.id;
    const modelID = typeof rawModelID === "string" ? rawModelID.trim() : "";
    const rawProviderID = session.model?.providerID;
    const providerID = typeof rawProviderID === "string" ? rawProviderID.trim() : "";
    const isChild = typeof session.parentID === "string" && session.parentID.trim().length > 0;
    return {
      ...(modelID ? { model: modelID } : {}),
      ...(providerID ? { provider: providerID } : {}),
      isChild,
    };
  } catch {
    // Session metadata capture is best-effort; never reject a hook for it.
    return {};
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Reads `ctx.event.subscribe()` until the plugin is cleaned up. The stream is
 * long-lived, so when it ends or fails it is opened again after a delay;
 * otherwise one dropped connection would stop every later summary.
 */
async function consumeBus(
  subscribe: (options: {
    signal: AbortSignal;
    types?: readonly string[];
  }) => AsyncIterable<V2BusEvent>,
  onEvent: (event: V2BusEvent) => void,
  signal: AbortSignal,
  resubscribeDelayMs: number,
): Promise<void> {
  while (!signal.aborted) {
    try {
      for await (const event of subscribe({
        signal,
        types: REAL_OPENCODE_V2_EVENT_TYPES,
      })) {
        if (signal.aborted) break;
        onEvent(event);
      }
    } catch (error: unknown) {
      if (!signal.aborted) {
        console.warn(`[claude-mem] OpenCode event stream failed: ${errorMessage(error)}`);
      }
    }
    if (!signal.aborted) await waitUnlessAborted(resubscribeDelayMs, signal);
  }
}

/**
 * Names the root-level `required` keys a tool call did not supply, so the
 * `execute.before` trace can log key names without ever logging input values.
 * Only a literal top-level array is trusted: `$ref`/`anyOf` and nested schemas
 * are deliberately not resolved, because guessing a key name would produce a
 * false warning about a call that may still be valid.
 */
export function missingRequiredKeys(schema: unknown, input: Record<string, unknown>): string[] {
  if (!schema || typeof schema !== "object") return [];
  const required = (schema as { required?: unknown }).required;
  if (!Array.isArray(required)) return [];
  // An own key carrying `undefined` is not a supplied value: a client that
  // serializes `{ fields: undefined }` drops the key entirely on the wire.
  return required.filter(
    (key): key is string =>
      typeof key === "string"
      && (!Object.prototype.hasOwnProperty.call(input, key) || input[key] === undefined),
  );
}

/**
 * CLAUDE_MEM_ENRICH_ALL_TOOLS: read per rejected third-party call, never cached,
 * so the operator's settings change applies without an OpenCode restart. The
 * read is readOnly: the plugin must not rewrite user settings as a side effect
 * of rendering an error.
 */
function loadReadOnlySettings() {
  const settingsPath = join(
    SettingsDefaultsManager.get("CLAUDE_MEM_DATA_DIR"),
    "settings.json",
  );
  return SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true });
}

function enrichAllToolsEnabled(): boolean {
  return isEnrichAllToolsEnabled(loadReadOnlySettings().CLAUDE_MEM_ENRICH_ALL_TOOLS);
}

/**
 * Opt-in subagent skip switches (#2736 / #4760 parity): read read-only so
 * settings changes apply without restarting OpenCode and defaults remain off.
 */
function subagentSkipSettings(): { skipContext: boolean; skipObservations: boolean } {
  const settings = loadReadOnlySettings();
  return {
    skipContext: String(settings.CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT ?? "").trim().toLowerCase() === "true",
    skipObservations: String(settings.CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS ?? "").trim().toLowerCase() === "true",
  };
}

/**
 * Enriches the error the model sees in the same turn, after `core.captureTool`
 * has stored the host's original message. Literal schema guidance and
 * undeclared argument names are appended to the existing message under one
 * bound. The error object and every other
 * event field keep their identity; no input is repaired or replayed and no
 * argument value is logged.
 */
export function enrichValidationError(
  event: V2ToolExecuteAfterEvent,
  droppedKeys: string[] = [],
): boolean {
  if (event.status !== "error") return false;
  const error = event.error;
  if (!error || typeof error !== "object" || typeof error.message !== "string") return false;
  const original = error.message;
  // A policy refusal is the host's decision: it must not be rewritten.
  if (!original || original.includes("<private>")) return false;

  const schema = event.info?.input;
  const tool = event.info?.name ?? event.tool;
  const issues = parseValidationIssues(original);
  const details = issues.filter((issue) => issue.path !== "");
  const counter = issues.find((issue) => issue.path === "")?.message;
  // Root missing keys outrank root value errors, which outrank nested paths.
  const rank = (issue: ValidationIssue): number =>
    /[.[\]]/.test(issue.path) ? 2 : /missing key/i.test(issue.message) ? 0 : 1;
  const ranked = [...details].sort((left, right) => rank(left) - rank(right));
  const kept = ranked.slice(0, 3);

  const lines: string[] = [];
  // Guidance comes from literal schema fields only. The primary key is the
  // first kept issue. It goes first: the single truncation bound must never
  // cut the most actionable instruction after a long list of issues.
  const primary = kept[0]?.path;
  if (tool && primary) {
    const [entry] = guidanceForPaths(schema, [primary]);
    if (entry?.type) {
      lines.push(`Reissue ${tool} with ${entry.key}: ${entry.type}${entry.description ? ` — ${entry.description}` : ""}`);
    }
  }

  // A name the host already removed cannot appear in `Arguments provided`;
  // keep its trace next to the guidance, before the truncation-prone details.
  // Only a real validation error gets this line: permission/execution errors
  // must still fall through to the `lines.length === 0` guard.
  const dropped = new Set(droppedKeys);
  if (issues.length > 0 && dropped.size > 0) {
    const ignored = renderKeyList(dropped);
    if (ignored) lines.push(`ignored: ${ignored}`);
  }

  for (const issue of kept) {
    const hint = hintForPath(schema, issue.path);
    lines.push(`- ${issue.path}: ${issue.message}${hint ? ` (${hint})` : ""}`);
  }
  if (counter) lines.push(`- ${counter}`);

  // Only the diagnostic JSON block is read, bounded and under try/catch. Its
  // top-level keys are names; a value never enters the enrichment.
  const header = "Arguments provided:\n";
  const start = original.indexOf(header);
  if (start >= 0) {
    const rest = original.slice(start + header.length);
    const block = rest.length <= MAX_PROVIDED_ARGUMENTS_CHARS ? rest.split(/\n\s*\n/, 1)[0] : "";
    if (block) {
      try {
        const provided: unknown = JSON.parse(block);
        if (provided && typeof provided === "object" && !Array.isArray(provided)) {
          const normalized = normalizeSchema(schema) as {
            properties?: unknown;
            additionalProperties?: unknown;
          } | null;
          const open = normalized?.additionalProperties !== undefined && normalized.additionalProperties !== false;
          const properties = normalized?.properties;
          if (!open && properties && typeof properties === "object" && !Array.isArray(properties)) {
            const undeclared = Object.keys(provided).filter(
              (key) =>
                !Object.prototype.hasOwnProperty.call(properties, key)
                && !dropped.has(key),
            );
            const names = renderKeyList(undeclared);
            if (names) lines.push(`undeclared: ${names}`);
          }
        }
      } catch {
        // A malformed diagnostic block is not a contract to parse.
      }
    }
  }

  if (lines.length === 0) return false;
  // One emission bound; the host's prefix stays untouched and ours goes last.
  const addition = codePointHead(`\n${lines.join("\n")}`, MAX_ENRICHMENT_CHARS);
  try {
    error.message = original + addition;
    return true;
  } catch {
    // A frozen or accessor-backed host error must not throw out of the hook.
    return false;
  }
}

/**
 * V2 hands the tool result over as an object, not the string V1's
 * `output.output` carried. The observed shape is
 * `{ output: { exit, truncated, output }, content: [{ type: "text", text }] }`,
 * so the text blocks are the reliable source; `output` is a tool-specific
 * object for shell and a plain string elsewhere.
 */
export function extractResultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "";

  const shape = result as { output?: unknown; content?: unknown };
  // Tool.Result allows `content` as a plain string as well as a block list.
  if (typeof shape.content === "string" && shape.content.trim()) return shape.content;
  if (Array.isArray(shape.content)) {
    const text = (shape.content as Array<{ type?: string; text?: string }>)
      .filter((block) => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text as string)
      .join("\n");
    if (text.trim()) return text;
  }
  if (typeof shape.output === "string") return shape.output;
  if (shape.output && typeof shape.output === "object") {
    const nested = (shape.output as { output?: unknown }).output;
    if (typeof nested === "string") return nested;
  }
  return "";
}

/**
 * Registers every claude-mem hook on a V2 context. Returns a cleanup function
 * that disposes every registration, per the V2 lifecycle contract.
 */
export async function setupV2(
  context: OpenCodePluginContextV2,
  options: SetupV2Options = {},
): Promise<() => Promise<void>> {
  // V1 read `ctx.directory`; V2 nests it under `ctx.location`. Without this the
  // worker rejects every write with "Missing cwd when ingesting observation".
  const directory = context.location?.directory ?? context.directory;
  if (typeof directory !== "string" || directory === "") {
    // OpenCode also calls setup() with a host registry that has no checkout.
    // Registering hooks there would send every write to the worker without a cwd.
    return async () => {};
  }
  const ctx: CoreContext = {
    directory,
    ...(context.client ? { client: context.client } : {}),
  };

  console.log(`[claude-mem] OpenCode plugin loading (directory: ${ctx.directory})`);
  const core: ClaudeMemCore = createCore(ctx);
  const compactionSaveRequests = new CompactionSaveRequests();
  const dropped = createDroppedArgumentsTracker();
  const registrations: V2Registration[] = [];

  // Per-session map from user-message key to the turn-scoped blocks (semantic
  // recall and one-shot compaction reminders) bound when that turn ran.
  // Replaying each turn's blocks on its own user message keeps the system
  // prompt and all earlier turns byte-identical for KV-cache reuse.
  type TurnInjection = { semantic?: string; reminder?: string };
  const semanticTurnsBySession = new Map<string, Map<string, TurnInjection>>();
  // OpenCode admits queued prompts before they appear in context. Bound the
  // outstanding lookups across all sessions, including prompts never delivered.
  type PendingTurn = { sessionID: string; messageID?: string; lookup?: SemanticLookup };
  const pendingTurns = new Map<string, PendingTurn>();
  const markPendingSemanticTurn = ({ sessionID, messageID }: V2PromptEvent, lookup?: SemanticLookup): void => {
    const key = JSON.stringify([sessionID, messageID]);
    pendingTurns.delete(key);
    if (pendingTurns.size >= MAX_TRACKED_SESSIONS) {
      const oldest = pendingTurns.keys().next().value;
      if (oldest !== undefined) pendingTurns.delete(oldest);
    }
    pendingTurns.set(key, { sessionID, messageID, lookup });
  };
  const clearPendingTurns = (sessionID: string): void => {
    for (const [key, turn] of pendingTurns) {
      if (turn.sessionID === sessionID) pendingTurns.delete(key);
    }
  };
  const getOrCreateSemanticTurns = (sessionID: string): Map<string, TurnInjection> => {
    let turns = semanticTurnsBySession.get(sessionID);
    if (turns) return turns;
    if (semanticTurnsBySession.size >= MAX_TRACKED_SESSIONS) {
      const oldest = semanticTurnsBySession.keys().next().value;
      if (oldest !== undefined) {
        semanticTurnsBySession.delete(oldest);
        clearPendingTurns(oldest);
      }
    }
    turns = new Map<string, TurnInjection>();
    semanticTurnsBySession.set(sessionID, turns);
    return turns;
  };
  // No per-session turn cap: each context build drops the entries for user
  // messages the host no longer sends, so a session holds at most one entry per
  // user message in its current request (and compaction clears them all).
  const getOrCreateTurnEntry = (sessionID: string, key: string): TurnInjection => {
    const turns = getOrCreateSemanticTurns(sessionID);
    let entry = turns.get(key);
    if (entry) return entry;
    entry = {};
    turns.set(key, entry);
    return entry;
  };
  const bindSemanticTurn = (sessionID: string, key: string, block: string): void => {
    const entry = getOrCreateTurnEntry(sessionID, key);
    entry.semantic = block || undefined;
  };
  const bindReminderTurn = (sessionID: string, key: string, reminder: string): void => {
    const entry = getOrCreateTurnEntry(sessionID, key);
    entry.reminder = reminder;
  };
  const clearSemanticTurns = (sessionID: string): void => {
    semanticTurnsBySession.delete(sessionID);
    clearPendingTurns(sessionID);
  };

  // Bounded per-session cache of whether a session is a spawned child subagent
  // (`parentID` present). A failed read leaves the last known identity intact,
  // including one learned by another hook while this read was pending.
  const childSessionCache = new Map<string, boolean>();
  const rememberChildSession = (sessionID: string, isChild: boolean | undefined): boolean => {
    if (isChild === undefined) return childSessionCache.get(sessionID) === true;
    if (!childSessionCache.has(sessionID) && childSessionCache.size >= MAX_TRACKED_SESSIONS) {
      const oldest = childSessionCache.keys().next().value;
      if (oldest !== undefined) childSessionCache.delete(oldest);
    }
    childSessionCache.set(sessionID, isChild);
    return isChild;
  };
  const resolveChildSession = async (sessionID: string): Promise<boolean> => {
    const cached = childSessionCache.get(sessionID);
    if (cached !== undefined) return cached;
    const meta = await readSessionMeta(sessionDomain, sessionID);
    return rememberChildSession(sessionID, meta.isChild);
  };

  // The sessions this plugin captured a prompt or a tool for, each with the
  // latest assistant text the bus reported. Execution and deletion events can
  // arrive without a location, so this is how the bus tells this checkout's
  // sessions from another location's on the same server.
  const replyBySessionId = new Map<string, string>();
  const trackSession = (sessionID: string): void => {
    if (replyBySessionId.has(sessionID)) return;
    if (replyBySessionId.size >= MAX_TRACKED_SESSIONS) {
      const oldest = replyBySessionId.keys().next().value;
      if (oldest !== undefined) replyBySessionId.delete(oldest);
    }
    replyBySessionId.set(sessionID, "");
  };
  const disposeRegistrations = async (): Promise<void> => {
    await Promise.allSettled(registrations.map((registration) => registration.dispose()));
  };
  const register = async (registerHook: () => Promise<V2Registration>): Promise<void> => {
    try {
      registrations.push(await registerHook());
    } catch (error: unknown) {
      // A failed setup must not leave the hooks registered before it behind.
      await disposeRegistrations();
      throw error;
    }
  };

  const toolDomain = context.tool;
  const sessionDomain = context.session;

  // Pre-validation detection. This registration is deliberately local: register()
  // disposes every prior registration when a hook throws, so a host that does
  // not support execute.before must not tear down the capture hooks below.
  if (toolDomain?.hook) {
    const hook = toolDomain.hook.bind(toolDomain);
    try {
      registrations.push(await hook("execute.before", async (event: V2ToolExecuteBeforeEvent) => {
        // Trace only: never enrich or mutate the event at this hook.
        if (!event?.sessionID) return;
        const named = event.info?.name ?? event.tool;
        if (!isClaudeMemTool(event.tool) && !WORK_STATE_WRITE_TOOL.test(named ?? "")) return;
        const input = (event.input ?? {}) as Record<string, unknown>;
        // The call carries its schema in info.input; with none there is no
        // literal required list to check, and therefore no warning.
        const schema: unknown = event.info?.input;
        const missing = missingRequiredKeys(schema, input);
        if (missing.length === 0) return; // before validation: the call may still be repaired or refused by policy
        const sorted = missing.sort();
        // Schema-derived shape only: never the argument bag. One line, bounded,
        // so a verbose description cannot turn the trace into a log flood.
        const hint = schema == null ? undefined : hintForPath(schema, sorted[0] ?? "");
        const boundedHint = hint?.replace(/[\r\n]+/g, " ").slice(0, 200);
        console.warn(`[claude-mem] pre-validation: ${event.tool} session=${event.sessionID} missing=${sorted.join(",")}${boundedHint ? ` hint=${boundedHint}` : ""}`);
      }));
    } catch (error: unknown) {
      // Best effort: a beta host may not expose this hook yet.
      console.warn("[claude-mem] execute.before unavailable", error);
    }
  }

  // Primary capture path: every tool execution becomes an observation.
  if (toolDomain?.hook) {
    const hook = toolDomain.hook.bind(toolDomain);
    await register(() =>
      hook("execute.after", async (event) => {
        const sessionID = event.sessionID;
        let tool = event.tool;
        if (!sessionID || !tool) return;
        const skipChildObservation =
          childSessionCache.get(sessionID) !== false
          && subagentSkipSettings().skipObservations
          && await resolveChildSession(sessionID);
        const named = event.info?.name ?? tool;
        const claudeMemCall = isClaudeMemTool(tool) || WORK_STATE_WRITE_TOOL.test(named ?? "");
        if (WORK_STATE_WRITE_TOOL.test(named ?? "") && event.status !== "error") {
          compactionSaveRequests.saved(sessionID);
        }
        if (!skipChildObservation) {
          trackSession(sessionID);
          // Current V2 built-ins use these names; the core keeps V1's vocabulary.
          if (tool === "patch") tool = "apply_patch";
          if (tool === "shell") tool = "bash";
          // v2 names the argument bag `input`; `args` is tolerated because the
          // beta shape has moved before.
          let args = (event.input ?? event.args) as Record<string, unknown> | undefined;
          const readResultType = (event.result as { output?: { type?: string } } | null)?.output?.type;
          if (tool === "read" && typeof args?.path === "string"
            && (readResultType === "file" || readResultType === "text-page")
            && !/^[a-z][a-z0-9+.-]*:\/\//i.test(args.path)
            && args.file_path === undefined && args.filePath === undefined) {
            const { path, ...rest } = args;
            args = { ...rest, file_path: path };
          }
          // A failed tool still ran, and its error message is the interesting
          // part; v1 received the same string through `output`.
          const result = event.result;
          const output =
            event.status === "error"
              ? errorMessage(event.error ?? "")
              : extractResultText(result);
          await core.captureTool({ tool, sessionID, args, output, failed: event.status === "error",
            toolUseId: event.id,
            ...(tool !== event.tool ? { nativeToolName: event.tool } : {}),
          });
        }
        // The observation above holds the host's original result or error.
        // Only the event the model sees is annotated below, after capture.
        // Code Mode nested calls stay silent for this feature even if a future
        // host starts publishing a bus row for them (D6).
        const trackable = claudeMemCall && !event.codemode;
        if (trackable && event.id) {
          await waitForTrackedCall(dropped, event.id);
        }
        const repaired = event.input && typeof event.input === "object" && !Array.isArray(event.input)
          ? event.input
          : undefined;
        const droppedKeys = dropped.consume(
          event.id ?? "",
          sessionID,
          trackable && repaired !== undefined,
          repaired ? Object.keys(repaired) : [],
          declaredKeys(event.info?.input),
        );
        // The scope stays post-validation annotation, never argument repair
        // (maintainer position #49725). Code Mode arrives through this same hook.
        if (event.status === "error" && (claudeMemCall || enrichAllToolsEnabled())) {
          const enriched = enrichValidationError(event, droppedKeys);
          if (enriched && droppedKeys.length > 0) {
            const names = renderKeyList(droppedKeys);
            if (names) {
              console.warn(`[claude-mem] dropped tool arguments: ${names} status=${event.status}`);
            }
          }
          return;
        }
        if (event.status === "completed" && trackable && droppedKeys.length > 0) {
          const names = renderKeyList(droppedKeys);
          if (!names) return;
          const line = codePointHead(`Ignored unknown argument(s): ${names}`, MAX_ENRICHMENT_CHARS);
          const annotated = appendResultNote(event.result, line);
          if (annotated !== event.result) event.result = annotated;
          console.warn(`[claude-mem] dropped tool arguments: ${names} status=${event.status}`);
        }
      }),
    );
  }

  // User prompts: v1 read them off `chat.message`. V2 admits them through the
  // `prompt` hook, which runs once per admitted prompt.
  if (sessionDomain?.hook) {
    const hook = sessionDomain.hook.bind(sessionDomain);
    await register(() =>
      hook<V2PromptEvent>("prompt", async (event) => {
        if (!event?.sessionID) return;
        // A tool-only turn may reach compaction or completion without a text event.
        if (replyBySessionId.has(event.sessionID)) replyBySessionId.set(event.sessionID, "");
        const promptText = event?.prompt?.text?.trim();
        const { skipContext, skipObservations } = subagentSkipSettings();
        if (!promptText) {
          core.forgetSemanticContext(event.sessionID);
          if (!(skipContext && await resolveChildSession(event.sessionID))) {
            markPendingSemanticTurn(event);
          }
          return;
        }
        // Read the selected model, provider, and parentID from this prompt's own
        // session in a single best-effort read, before the session-init POST runs.
        // The V2 API is beta: a missing `get`, a failed read, or one that never
        // settles must not fail or delay the prompt. Forward `model.id` only as a
        // non-empty string and let core omit the key (the worker's global fallback
        // applies). Never send `providerID/model.id`: the provider id rides beside
        // the model.
        const meta = await readSessionMeta(sessionDomain, event.sessionID);
        const isChild = rememberChildSession(event.sessionID, meta.isChild);
        if (!(isChild && skipObservations)) {
          trackSession(event.sessionID);
          await core.captureUserPrompt(event.sessionID, promptText, meta.model, meta.provider, event.messageID);
        }
        if (isChild && skipContext) {
          core.forgetSemanticContext(event.sessionID);
          return;
        }
        markPendingSemanticTurn(event, core.primeSemanticContext(event.sessionID, promptText));
      }),
    );

    // Memory context: the session-level recency block stays in `event.system`
    // so the system prefix remains byte-identical across turns. Per-prompt
    // semantic recall and one-shot reminders vary per turn, so when the host
    // exposes `event.messages` they are appended to the current user message
    // instead of mutating `event.system` (which would invalidate the prompt KV
    // cache on every user turn).
    await register(() =>
      hook<V2ContextEvent>("context", async (event) => {
        if (!event?.sessionID || !Array.isArray(event.system)) return;
        removeMemoryParts(event.system);
        if (childSessionCache.get(event.sessionID) !== false && subagentSkipSettings().skipContext && await resolveChildSession(event.sessionID)) {
          return;
        }
        const memory = (await core.memoryContext(event.sessionID))?.trim() ?? "";
        const messages = Array.isArray(event.messages) ? event.messages : undefined;
        if (messages) {
          if (memory) event.system.push({ type: "text", text: formatContextBlock(memory) });
          const lastUserIndex = findLastUserMessageIndex(messages);
          if (lastUserIndex < 0) return;
          const lastUserKey = messageKey(messages[lastUserIndex], lastUserIndex);
          for (const [key, turn] of pendingTurns) {
            if (turn.sessionID !== event.sessionID) continue;
            // Older hosts without a prompt ID still use the last user message.
            if (turn.messageID && !messages.some(m => m?.role === "user" && m.id === turn.messageID)) continue;
            const semantic = turn.lookup ? (await core.semanticContext(event.sessionID, turn.lookup)).trim() : "";
            if (pendingTurns.get(key) !== turn) continue; // compacted, deleted or replaced while awaiting recall
            pendingTurns.delete(key);
            bindSemanticTurn(event.sessionID, turn.messageID || lastUserKey, semantic);
          }
          const reminder = compactionSaveRequests.consume(event.sessionID);
          if (reminder && workStateEnabled()) {
            bindReminderTurn(event.sessionID, lastUserKey, reminder);
          }
          const turns = semanticTurnsBySession.get(event.sessionID);
          if (turns && turns.size > 0) {
            const sentUserKeys = new Set<string>();
            for (let index = 0; index < messages.length; index++) {
              const message = messages[index];
              if (message?.role !== "user") continue;
              const key = messageKey(message, index);
              sentUserKeys.add(key);
              const entry = turns.get(key);
              if (!entry) continue;
              let updated = message;
              if (entry.semantic) updated = appendTextToMessage(updated, formatContextBlock(entry.semantic));
              if (entry.reminder) updated = appendTextToMessage(updated, entry.reminder);
              messages[index] = updated;
            }
            for (const key of turns.keys()) {
              if (!sentUserKeys.has(key)) turns.delete(key);
            }
          }
        } else {
          clearPendingTurns(event.sessionID);
          const semantic = (await core.semanticContext(event.sessionID))?.trim() ?? "";
          const combined = [memory, semantic].filter(Boolean).join("\n\n");
          if (combined) event.system.push({ type: "text", text: formatContextBlock(combined) });
          const reminder = compactionSaveRequests.consume(event.sessionID);
          if (reminder && workStateEnabled()) event.system.push({ type: "text", text: reminder });
        }
      }),
    );

    // Compaction: v1's `experimental.session.compacting`. The hook runs before
    // the compaction request, so dropping the cached memory here means the
    // first request after compaction fetches it fresh. The summary is written
    // when the bus reports `session.compaction.ended` (below), so one
    // compaction is summarized once.
    await register(() =>
      hook<V2CompactionEvent>("compaction", (event) => {
        if (event?.sessionID) {
          clearSemanticTurns(event.sessionID);
          core.forgetMemoryContext(event.sessionID);
        }
      }),
    );
  }

  // Custom tool: v1 returned a `tool` map, v2 registers through a transform.
  if (toolDomain?.transform) {
    const transform = toolDomain.transform.bind(toolDomain);
    await register(() =>
      transform((editor) => {
        editor.add({
          name: "claude_mem_search",
          description:
            nativeSearchDescription("claude_mem_"),
          input: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search query for memory observations" },
            },
            required: ["query"],
          },
          execute: async (input: Record<string, unknown>) => ({
            content: await core.search(String(input?.query || "")),
          }),
        });
        editor.add({
          name: "claude_mem_timeline",
          description: "Smart search, step 2: inspect context around an observation ID from claude_mem_search.",
          input: { type: "object", properties: { anchor: { type: "integer" } }, required: ["anchor"] },
          execute: async (input: Record<string, unknown>) => ({ content: await core.timeline(Number(input.anchor)) }),
        });
        editor.add({
          name: "claude_mem_get_observations",
          description: "Smart search, step 3: fetch only IDs selected after reviewing the index and timeline. At most 100 ids per call; split larger selections.",
          input: { type: "object", properties: { ids: { type: "array", items: { type: "integer" }, minItems: 1, maxItems: 100 } }, required: ["ids"] },
          execute: async (input: Record<string, unknown>) => ({ content: await core.getObservations(input.ids as number[]) }),
        });
      }),
    );
  }

  const summarize = (sessionID: string): void => {
    void core
      .captureSummary(sessionID, { lastAssistantMessage: replyBySessionId.get(sessionID) ?? "" })
      .catch((error: unknown) => console.warn(`[claude-mem] OpenCode summary failed: ${errorMessage(error)}`));
  };

  const onBusEvent = (event: V2BusEvent): void => {
    const sessionID = event?.data?.sessionID;
    if (!sessionID) return;
    // The stream covers every location the server hosts. An event that names
    // another checkout is not ours; one without a location is matched by the
    // sessions this plugin has seen.
    const eventDirectory = event.location?.directory;
    if (eventDirectory && ctx.directory && eventDirectory !== ctx.directory) return;

    switch (event.type) {
      case "session.deleted":
        replyBySessionId.delete(sessionID);
        childSessionCache.delete(sessionID);
        clearSemanticTurns(sessionID);
        compactionSaveRequests.forget(sessionID);
        dropped.forgetSession(sessionID);
        core.forgetSession(sessionID);
        return;
      case "session.tool.called": {
        const id = event.data?.id;
        if (!id) return;
        const input = event.data?.input;
        if (!input || typeof input !== "object" || Array.isArray(input)) return;
        dropped.trackCalled(id, sessionID, Object.keys(input));
        return;
      }
      case "session.text.ended":
        if (replyBySessionId.has(sessionID) && typeof event.data?.text === "string") {
          replyBySessionId.set(sessionID, event.data.text);
        }
        return;
      // V1's session.idle: the turn finished.
      case "session.execution.succeeded":
        if (replyBySessionId.has(sessionID) && !(childSessionCache.get(sessionID) === true && subagentSkipSettings().skipObservations)) {
          summarize(sessionID);
        }
        return;
      // Only a successful compaction earns the save reminder.
      case "session.compaction.ended": {
        const isCachedChild = childSessionCache.get(sessionID) === true;
        const skip = isCachedChild ? subagentSkipSettings() : undefined;
        if (!skip?.skipContext) {
          compactionSaveRequests.mark(sessionID);
        }
        if (replyBySessionId.has(sessionID) && !skip?.skipObservations) {
          summarize(sessionID);
        }
        return;
      }
      default:
        return;
    }
  };

  // The bus is a long-lived subscription, so it is driven by an AbortController
  // owned by the plugin cleanup rather than by an awaited hook registration.
  const cleanupController = new AbortController();
  const events = context.event;
  if (events?.subscribe) {
    void consumeBus(
      // Called on the domain object, which may rely on `this`.
      (subscribeOptions) => events.subscribe!(subscribeOptions),
      onBusEvent,
      cleanupController.signal,
      options.resubscribeDelayMs ?? RESUBSCRIBE_DELAY_MS,
    );
  }

  return async () => {
    cleanupController.abort();
    await disposeRegistrations();
  };
}
