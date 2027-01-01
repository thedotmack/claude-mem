/**
 * Framework-agnostic core of the OpenCode integration.
 *
 * Everything that decides WHAT gets remembered lives here: worker requests,
 * the OpenCode-session -> content-session mapping, memory-context caching and
 * the search client. The host-specific adapters (`index.ts`) translate their
 * own hook shapes into calls on a `ClaudeMemCore`, so the v1 and the v2 plugin
 * contracts cannot drift apart.
 *
 * Dependency-free (no worker-only imports) so it stays bundle-safe.
 */

import { join } from "node:path";
import { canonicalCaptureToolName } from "../../shared/capture-tool-names.js";
import { resolveDataDir } from "../../shared/data-dir.js";
import { SettingsDefaultsManager } from "../../shared/SettingsDefaultsManager.js";
import { formatWorkerMcpResponse } from '../../servers/mcp-text-format.js';
import { parseSearchResponse } from "./contract.js";
import { MEMORY_SEARCH_CALLER_TIMEOUT_MS } from "../../ui/memory-search-contract.js";
import { normalizePlatformSource } from "../../shared/platform-source.js";
import { isConnectionRefusedError } from "../../shared/connection-errors.js";
import { formatHostForUrl, normalizeWorkerBaseUrl } from "../../shared/worker-url.js";
import { localApiTokenHeadersFor } from "../../shared/local-api-token.js";
import { bypassProxyForLoopback } from "../../shared/loopback-proxy-bypass.js";
import { isWorkStateEnabled } from "../../shared/work-state-setting.js";
import { stripMemoryTags } from "../../utils/tag-stripping.js";
import { branchHeadBody, branchHeadQuery, gitHeadFields, parseBranchHead, readBranchHead, readGitHead, type BranchHead } from "../../utils/git-head.js";
import { retainTextHeadTail } from "../../shared/text-truncation.js";
import { deliverLiveObserverHandoff } from "../../shared/live-observer-handoff.js";
import {
  SEMANTIC_CONTEXT_MAX_LIMIT,
  SEMANTIC_CONTEXT_MIN_QUERY_CHARS,
} from "../../shared/semantic-context.js";

export type SemanticInjectionSettings = {
  enabled: boolean;
  limit: number;
  format: string;
};

export function semanticInjectionSettings(raw: Record<string, unknown>): SemanticInjectionSettings {
  const enabled = String(raw.CLAUDE_MEM_SEMANTIC_INJECT ?? "").trim().toLowerCase() === "true";
  const parsedLimit = Number.parseInt(String(raw.CLAUDE_MEM_SEMANTIC_INJECT_LIMIT ?? ""), 10);
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), SEMANTIC_CONTEXT_MAX_LIMIT)
    : 5;
  const rawFormat = typeof raw.CLAUDE_MEM_SEMANTIC_INJECT_FORMAT === "string"
    ? raw.CLAUDE_MEM_SEMANTIC_INJECT_FORMAT.trim()
    : "";
  return {
    enabled,
    limit,
    format: rawFormat || "narrative",
  };
}

export interface OpenCodeClient {
  session?: {
    messages?(options: {
      path: { id: string };
      query?: { directory?: string };
    }): Promise<{ data?: OpenCodeMessageSnapshot[] }>;
  };
}

export interface OpenCodeMessageSnapshot {
  info?: {
    id?: string;
    parentID?: string;
    role?: string;
    summary?: boolean;
    time?: { completed?: number };
  };
  parts?: Array<{ type: string; text?: string; ignored?: boolean; synthetic?: boolean }>;
}

/** The bits of the host context claude-mem actually reads. */
export interface CoreContext {
  directory: string;
  client?: OpenCodeClient;
}

function resolveWorkerBaseUrl(): string {
  const settingsPath = join(
    SettingsDefaultsManager.get("CLAUDE_MEM_DATA_DIR"),
    "settings.json",
  );
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
  // An explicit URL wins, as it does for every other client: a remote worker is reached at
  // its https address, and deriving host and port would silently downgrade that to http
  // and send the local API token in the clear (#6390).
  return normalizeWorkerBaseUrl(settings.CLAUDE_MEM_WORKER_URL)
    || `http://${formatHostForUrl(settings.CLAUDE_MEM_WORKER_HOST)}:${settings.CLAUDE_MEM_WORKER_PORT}`;
}

const WORKER_BASE_URL = resolveWorkerBaseUrl();
// OpenCode runs on Bun, whose fetch sends 127.0.0.1 through HTTP_PROXY too.
bypassProxyForLoopback();
const MAX_TOOL_RESPONSE_LENGTH = 1000;

// SessionStart context is source-scoped by default: the worker filters
// observations to the platform that recorded them, so a session started by one
// harness only sees that harness's memory. The Claude Code hook path honors
// CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES to opt out of that (#4251).
// The OpenCode plugin must honor the same switch, or a user who moves between
// harnesses sees their earlier memories disappear, and the setting silently
// does nothing for OpenCode.
//
// Read per request, not at module load: the worker URL is frozen at import,
// but this decides which memories a session can see, and the file is the
// user's own switch. A settings change should not need an OpenCode restart.
function contextSettings() {
  const settingsPath = join(
    SettingsDefaultsManager.get("CLAUDE_MEM_DATA_DIR"),
    "settings.json",
  );
  // readOnly: the plugin only reads the switch. loadFromFile would otherwise
  // rewrite the settings file to migrate defaults, and the plugin must not
  // mutate user settings as a side effect of rendering context.
  return SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true });
}

// Read on every system prompt build, so it leaves out the refs fingerprint:
// that one reads every branch file, and only the startup block's request uses it.
function checkoutHead(cwd: string, settings = contextSettings()): BranchHead | null {
  if (settings.CLAUDE_MEM_BRANCH_SCOPED_MEMORY === "false") return null;
  const head = readGitHead(cwd);
  return head && parseBranchHead(head.repoRoot, head.branch, head.commitSha);
}

/**
 * What a cached block belongs to: the branch, not its commit. A commit or a
 * fetch must not rewrite a running session's system prompt, which would also
 * throw away the provider's prompt cache.
 */
function branchScope(head: BranchHead | null): string {
  return head ? JSON.stringify([head.repoRoot, head.branch]) : "";
}

/** CLAUDE_MEM_WORK_STATE_ENABLED, read per request like the other user switches. */
export function workStateEnabled(): boolean {
  const settingsPath = join(
    SettingsDefaultsManager.get("CLAUDE_MEM_DATA_DIR"),
    "settings.json",
  );
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true });
  return isWorkStateEnabled(settings.CLAUDE_MEM_WORK_STATE_ENABLED);
}

// Identifies these POSTs as coming from OpenCode. Without it the worker
// attributes OpenCode sessions to its default platform source ("claude"), so
// viewer badges and source-scoped session lookups are wrong (#3678).
const PLATFORM_SOURCE = "opencode";

// Local API token mode (#5141): the worker refuses a request without the token. Read once, like the
// worker URL, and only for the worker this plugin talks to: another host is not ours to hand the
// token to. The one exception is the remote host the user names in
// CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST (#6390), which must equal CLAUDE_MEM_WORKER_HOST exactly.
// The token comes from settings.json alone, as the worker reads it, so the environment cannot
// change what is sent. That is the settings.json of the data dir, including one named in
// ~/.claude-mem/settings.json (#6845); host and port stay on the file resolveWorkerBaseUrl reads.
function localApiHeaders(): Record<string, string> {
  const settingsPath = join(SettingsDefaultsManager.get("CLAUDE_MEM_DATA_DIR"), "settings.json");
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true });
  const tokenSettings = SettingsDefaultsManager.loadFromFile(join(resolveDataDir(), "settings.json"), false, { readOnly: true });
  const host = settings.CLAUDE_MEM_WORKER_HOST;
  return localApiTokenHeadersFor({
    token: tokenSettings.CLAUDE_MEM_LOCAL_API_TOKEN,
    workerOrigin: WORKER_BASE_URL,
    localOrigin: `http://${formatHostForUrl(host)}:${settings.CLAUDE_MEM_WORKER_PORT}`,
    configuredHost: host,
    remoteTokenHost: tokenSettings.CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST,
  });
}

const JSON_HEADERS: Record<string, string> = { "Content-Type": "application/json", ...localApiHeaders() };

// Every worker request is bounded, so a hung worker can neither hold a hook
// open nor pile up pending requests inside OpenCode's process (plan-23 step 2).
const WORKER_REQUEST_TIMEOUT_MS = 5_000;
// An explicit observation search waits as long as the MCP search tool does.
const WORKER_SEARCH_TIMEOUT_MS = MEMORY_SEARCH_CALLER_TIMEOUT_MS;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One POST attempt, with no replay after a refused connection. */
async function postToWorker(fetchImpl: typeof fetch, path: string, payload: string): Promise<void> {
  try {
    const response = await fetchImpl(`${WORKER_BASE_URL}${path}`, {
      method: "POST",
      keepalive: false, // Bun before 1.4 can resend a POST when a reused socket closes before the reply.
      headers: JSON_HEADERS,
      body: payload,
      signal: AbortSignal.timeout(WORKER_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.warn(`[claude-mem] Worker POST ${path} returned ${response.status}`);
    }
    await response.body?.cancel();
  } catch (error: unknown) {
    if (!isConnectionRefusedError(error)) {
      console.warn(`[claude-mem] Worker POST ${path} failed: ${errorMessage(error)}`);
    }
  }
}

async function workerPost(path: string, body: Record<string, unknown>): Promise<void> {
  const payload = JSON.stringify({
    ...body,
    platformSource: normalizePlatformSource(PLATFORM_SOURCE),
  });
  const fetchImpl = fetch;
  if (path === '/api/sessions/observations' || path === '/api/sessions/summarize') {
    try {
      await deliverLiveObserverHandoff(timeoutMs => fetchImpl(`${WORKER_BASE_URL}${path}`, {
        // Bun before 1.4 can resend a POST when a reused socket closes before the reply.
        method: 'POST', keepalive: false, headers: JSON_HEADERS, body: payload,
        signal: AbortSignal.timeout(timeoutMs),
      }));
    } catch (error) {
      // Ambiguous or refused inference inputs are never retained for replay.
      if (!isConnectionRefusedError(error)) {
        console.warn(`[claude-mem] Live observer handoff ${path} skipped: ${errorMessage(error)}`);
      }
    }
    return;
  }
  await postToWorker(fetchImpl, path, payload);
}

async function workerGetText(path: string, timeoutMs = WORKER_REQUEST_TIMEOUT_MS): Promise<string | null> {
  try {
    const response = await fetch(`${WORKER_BASE_URL}${path}`, {
      headers: JSON_HEADERS,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      console.warn(`[claude-mem] Worker GET ${path} returned ${response.status}`);
      await response.body?.cancel();
      return null;
    }
    return await response.text();
  } catch (error: unknown) {
    if (!isConnectionRefusedError(error)) {
      console.warn(`[claude-mem] Worker GET ${path} failed: ${errorMessage(error)}`);
    }
    return null;
  }
}

export async function fetchSemanticForPrompt(
  promptText: string,
  cwd: string,
  settings: SemanticInjectionSettings,
  platformSource: string,
  head = checkoutHead(cwd),
): Promise<string> {
  const query = stripMemoryTags(promptText).trim();
  if (!settings.enabled || query.length < SEMANTIC_CONTEXT_MIN_QUERY_CHARS) {
    return "";
  }
  try {
    const response = await fetch(`${WORKER_BASE_URL}/api/context/semantic`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        q: query,
        cwd,
        limit: settings.limit,
        format: settings.format,
        platformSource: normalizePlatformSource(platformSource),
        ...branchHeadBody(head),
      }),
      signal: AbortSignal.timeout(WORKER_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return "";
    }
    const data = (await response.json()) as { context?: unknown } | null;
    return typeof data?.context === "string" ? data.context : "";
  } catch {
    return "";
  }
}

const MAX_SESSION_MAP_ENTRIES = 1000;

// Memory context per checkout and OpenCode session: fetched on the session's
// first system prompt build and reused for later turns. V1 also calls system
// transform without a session ID; that shared empty ID must never lend one
// checkout's memory to another. Compaction clears only its own checkout.
interface CachedMemoryContext {
  scope: string;
  request: Promise<string | null>;
  /** When the fetch came back with nothing; set only for a failed fetch. */
  failedAt?: number;
}
const contextByOpenCodeSessionId = new Map<string, CachedMemoryContext>();

interface SemanticCacheEntry {
  scope: string;
  prompt: string;
  request: Promise<string>;
  failedAt?: number;
}
export type SemanticLookup = Pick<SemanticCacheEntry, "scope" | "request">;
const semanticByOpenCodeSessionId = new Map<string, SemanticCacheEntry>();

// A failed context fetch is remembered this long before the next build tries
// again: OpenCode builds a system prompt for every request, and a hung worker
// would otherwise add the full request timeout to each one (plan-17 contract).
const FAILED_CONTEXT_RETRY_MS = 60_000;

/**
 * OpenCode retains its native ID when a session resumes. Use it directly,
 * scoped by platformSource at the worker, so a restart or cache eviction cannot
 * split later prompts and tools into a fresh memory session. Session init
 * means "a user prompt happened", not "ensure a session
 * row exists": observations and summarize create their own rows. Posting init
 * without a prompt manufactures a "[media prompt]" at prompt #1 and attributes
 * a preceding tool observation to it (#3803).
 */
function resolveContentSessionId(openCodeSessionId: string): string {
  return openCodeSessionId;
}

/**
 * OpenCode gives each submitted message its own ID. Two consecutive asks
 * can have identical text; only hosts without an ID need the worker's
 * time-window deduplication.
 *
 * The body carries the checkout, not a project key. `ctx.project?.name` is not
 * the repository (it resolves to "opencode" for every project), and resolving
 * the key here would mean a second copy of the identity rules (markers,
 * environments, git-remote slugs, worktree and submodule composites) inside
 * OpenCode's process. The worker keys the session with the same shared
 * resolver it applies to this plugin's observations, so init and capture
 * always agree.
 */
async function initializeSessionForUserPrompt(
  openCodeSessionId: string,
  cwd: string,
  prompt: string,
  observerModel?: string,
  observerProvider?: string,
  messageID?: string,
): Promise<void> {
  // This helper is entered only from live v1/v2 user-prompt hooks.
  const telemetryPromptEpochMs = Date.now();
  const contentSessionId = resolveContentSessionId(openCodeSessionId);
  await workerPost("/api/sessions/init", {
    contentSessionId,
    prompt,
    ...(typeof messageID === "string" && /^msg_[^\s\x00-\x1f\x7f]{1,252}$/.test(messageID)
      ? { nativePromptId: messageID } : {}),
    cwd,
    platform_source: PLATFORM_SOURCE,
    telemetryPromptEpochMs,
    // The host's chosen observer model rides with this live prompt only. It is
    // not persisted, cached, or replayed: the worker reads it for this session.
    ...(observerModel ? { observerModel } : {}),
    // The provider id rides with the prompt only; no key, no persistence. It
    // selects a map entry in the session's endpoints, never a model name.
    ...(observerProvider ? { observerProvider } : {}),
  });
}

function truncate(text: string): string {
  // Strip tagged private sections before the length cap, not after: a cut
  // through a block would drop its closing tag and the worker-side stripper
  // then keeps the (now unbalanced) remainder verbatim.
  const stripped = stripMemoryTags(text);
  return stripped.length > MAX_TOOL_RESPONSE_LENGTH
    ? retainTextHeadTail(stripped, MAX_TOOL_RESPONSE_LENGTH, 0).head
    : stripped;
}

/**
 * True for a user message OpenCode wrote itself: the compaction marker, which it
 * saves before firing the compacting hook, and synthetic text such as the
 * "Continue" that follows an automatic compaction. The turn goes on across these.
 */
function isWrittenByOpenCode(message: OpenCodeMessageSnapshot): boolean {
  const parts = message.parts ?? [];
  return parts.length > 0 && parts.every((part) => part.type === "compaction" || part.synthetic === true);
}

/**
 * The text of the current turn's latest completed assistant reply, for summarize's
 * last_assistant_message. OpenCode fires chat.message for the user's message,
 * so the reply is read from OpenCode's own message list when the session idles
 * or compacts. Empty when the client offers no message list or it fails.
 */
async function latestAssistantText(
  client: unknown,
  openCodeSessionId: string,
  directory: string,
): Promise<string> {
  const session = (client as OpenCodeClient | undefined)?.session;
  if (typeof session?.messages !== "function") return "";
  try {
    const { data } = await session.messages({ path: { id: openCodeSessionId }, query: { directory } });
    const turnUserIds = new Set<string>();
    let latest: { completed: number; text: string } | null = null;
    for (const message of data ?? []) {
      // The message list is chronological. A new prompt starts with no reply,
      // even if the previous turn had text and this one only used tools.
      if (message.info?.role === "user") {
        if (!isWrittenByOpenCode(message)) {
          turnUserIds.clear();
          latest = null;
        }
        if (message.info.id) turnUserIds.add(message.info.id);
        continue;
      }
      const completed = message.info?.time?.completed;
      if (message.info?.role !== "assistant" || message.info.summary === true || typeof completed !== "number") continue;
      if (turnUserIds.size > 0 && message.info.parentID && !turnUserIds.has(message.info.parentID)) continue;
      const text = (message.parts ?? [])
        .filter((part) => part.type === "text" && part.ignored !== true && typeof part.text === "string")
        .map((part) => part.text as string)
        .join("\n")
        .trim();
      if (text && (!latest || completed >= latest.completed)) latest = { completed, text };
    }
    return latest?.text ?? "";
  } catch (error: unknown) {
    console.warn(`[claude-mem] OpenCode message list failed for ${openCodeSessionId}: ${errorMessage(error)}`);
    return "";
  }
}

export interface ClaudeMemCore {
  /**
   * Capture every tool execution as an observation. This is the primary
   * capture path (#2419). `args` are the tool arguments; OpenCode passes them
   * on the hook input, never on the output (#3678).
   */
  captureTool(input: {
    tool: string;
    /** Actual host name when an adapter changes more than its case. */
    nativeToolName?: string;
    sessionID: string;
    toolUseId?: string;
    args?: Record<string, unknown>;
    output: string;
    failed?: boolean;
  }): Promise<void>;
  /** Capture a real user prompt with session init. */
  captureUserPrompt(sessionID: string, promptText: string, observerModel?: string, observerProvider?: string, messageID?: string): Promise<void>;
  /** Capture an assistant message as an observation. */
  captureAssistantMessage(sessionID: string, messageText: string): Promise<void>;
  /**
   * Summarize the session (compaction and idle both funnel here). The cached
   * memory context is kept: only compaction drops it, through
   * `forgetMemoryContext`. `lastAssistantMessage` is the reply when the host
   * reports it; otherwise it is read back from the client's message list.
   */
  captureSummary(sessionID: string, options?: { lastAssistantMessage?: string }): Promise<void>;
  /** Drop the cached memory context so the next system prompt fetches it again (compaction). */
  forgetMemoryContext(sessionID: string): void;
  /** Forget everything about a session the user deleted. */
  forgetSession(sessionID: string): void;
  /**
   * Memory context for a session's system prompt, cached once per session and
   * re-fetched after a failure window. Returns null/empty when there is none.
   */
  memoryContext(sessionID: string): Promise<string | null>;
  /** Start recall and let a queued turn retain its lookup without retaining the prompt. */
  primeSemanticContext(sessionID: string, promptText: string): SemanticLookup | undefined;
  /** Read a lookup on its original branch, defaulting to the session's latest turn. */
  semanticContext(sessionID: string, lookup?: SemanticLookup): Promise<string>;
  /** Drop the cached semantic block for this session. */
  forgetSemanticContext(sessionID: string): void;
  /** The `claude_mem_search` tool body. */
  search(query: string): Promise<string>;
  timeline(anchor: number): Promise<string>;
  getObservations(ids: number[]): Promise<string>;
}

export function createCore(ctx: CoreContext): ClaudeMemCore {
  const contextKeyFor = (sessionID: string): string => JSON.stringify([ctx.directory, sessionID]);

  function memoryContextFor(openCodeSessionId: string, cwd: string): Promise<string | null> {
    const key = contextKeyFor(openCodeSessionId);
    // A checkout can change branches without changing directory or session ID.
    const settings = contextSettings();
    const source = settings.CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES === "true" ? "" : `&platformSource=${PLATFORM_SOURCE}`;
    const head = checkoutHead(cwd, settings);
    const scope = source + branchScope(head);
    const cached = contextByOpenCodeSessionId.get(key);
    if (cached?.scope === scope && (cached.failedAt === undefined || Date.now() - cached.failedAt < FAILED_CONTEXT_RETRY_MS)) {
      return cached.request;
    }
    contextByOpenCodeSessionId.delete(key);

    while (contextByOpenCodeSessionId.size >= MAX_SESSION_MAP_ENTRIES) {
      const oldestKey = contextByOpenCodeSessionId.keys().next().value;
      if (oldestKey === undefined) break;
      contextByOpenCodeSessionId.delete(oldestKey);
    }
    // The worker resolves the project keys from the checkout, as it does for init.
    const entry: CachedMemoryContext = {
      scope,
      request: workerGetText(
        `/api/context/inject?cwd=${encodeURIComponent(cwd)}${source}${branchHeadQuery(head && readBranchHead(cwd))}`,
      ),
    };
    contextByOpenCodeSessionId.set(key, entry);
    void entry.request.then((context) => {
      if (!context) entry.failedAt = Date.now();
    });
    return entry.request;
  }

  async function captureSummary(
    sessionID: string,
    options: { lastAssistantMessage?: string } = {},
  ): Promise<void> {
    // Taken before the reply is read back, which the next prompt can overtake.
    // Without a time a private turn's reply is filed under the last public prompt.
    const turnEndedAtEpochMs = Date.now();
    const contentSessionId = resolveContentSessionId(sessionID);
    const head = gitHeadFields(ctx.directory);
    const provided = options.lastAssistantMessage?.trim()
      ? options.lastAssistantMessage
      : "";
    const lastAssistantMessage =
      provided || await latestAssistantText(ctx.client, sessionID, ctx.directory);
    await workerPost("/api/sessions/summarize", {
      contentSessionId,
      ...head,
      ...(lastAssistantMessage ? { last_assistant_message: lastAssistantMessage } : {}),
      // The worker skips an excluded checkout; the plugin cannot check it.
      cwd: ctx.directory,
      platform_source: PLATFORM_SOURCE,
      enqueuedAtEpochMs: turnEndedAtEpochMs,
    });
  }

  return {
    async captureTool({ tool, nativeToolName, sessionID, toolUseId, args, output, failed }) {
      const telemetryToolEpochMs = Date.now();
      const contentSessionId = resolveContentSessionId(sessionID);
      // apply_patch carries its patch as `patchText`, and the worker's file
      // evidence reads `patch`. Renamed rather than copied, so the observer
      // is not sent the whole patch twice.
      let toolInput: Record<string, unknown> = args || {};
      if (tool === "apply_patch" && typeof toolInput.patchText === "string") {
        const { patchText, ...otherArgs } = toolInput;
        toolInput = { ...otherArgs, patch: patchText };
      }
      await workerPost("/api/sessions/observations", {
        contentSessionId,
        ...gitHeadFields(ctx.directory),
        tool_name: canonicalCaptureToolName(tool),
        ...(nativeToolName ? { native_tool_name: nativeToolName } : {}),
        // Reading output.args instead shipped an empty tool_input for every
        // observation, and the compressor dismissed them all — the "loads but
        // captures nothing" symptom of #3678.
        tool_input: toolInput,
        tool_response: failed
          ? { is_error: true, error: truncate(output || "") }
          : truncate(output || ""),
        cwd: ctx.directory,
        platform_source: PLATFORM_SOURCE,
        telemetryToolEpochMs,
        ...(toolUseId ? { tool_use_id: toolUseId } : {}),
      });
    },

    async captureUserPrompt(sessionID, promptText, observerModel, observerProvider, messageID) {
      await initializeSessionForUserPrompt(sessionID, ctx.directory, promptText, observerModel, observerProvider, messageID);
    },

    async captureAssistantMessage(sessionID, messageText) {
      const contentSessionId = resolveContentSessionId(sessionID);
      if (!messageText) return;
      await workerPost("/api/sessions/observations", {
        contentSessionId,
        ...gitHeadFields(ctx.directory),
        tool_name: "assistant_message",
        tool_input: {},
        tool_response: truncate(messageText),
        cwd: ctx.directory,
        platform_source: PLATFORM_SOURCE,
      });
    },

    captureSummary,

    forgetMemoryContext(sessionID) {
      contextByOpenCodeSessionId.delete(contextKeyFor(sessionID));
      semanticByOpenCodeSessionId.delete(contextKeyFor(sessionID));
    },

    forgetSession(sessionID) {
      contextByOpenCodeSessionId.delete(contextKeyFor(sessionID));
      semanticByOpenCodeSessionId.delete(contextKeyFor(sessionID));
    },

    memoryContext(sessionID) {
      return memoryContextFor(sessionID, ctx.directory);
    },

    primeSemanticContext(sessionID, promptText) {
      const key = contextKeyFor(sessionID);
      const rawSettings = contextSettings();
      const parsed = semanticInjectionSettings(rawSettings as unknown as Record<string, unknown>);
      const query = stripMemoryTags(promptText).trim();
      if (!parsed.enabled || query.length < SEMANTIC_CONTEXT_MIN_QUERY_CHARS) {
        semanticByOpenCodeSessionId.delete(key);
        return;
      }

      const head = checkoutHead(ctx.directory, rawSettings);
      const scope = branchScope(head);
      const cached = semanticByOpenCodeSessionId.get(key);
      if (
        cached?.scope === scope &&
        cached.prompt === query &&
        cached.failedAt !== undefined &&
        Date.now() - cached.failedAt < FAILED_CONTEXT_RETRY_MS
      ) {
        return;
      }
      semanticByOpenCodeSessionId.delete(key);

      while (semanticByOpenCodeSessionId.size >= MAX_SESSION_MAP_ENTRIES) {
        const oldestKey = semanticByOpenCodeSessionId.keys().next().value;
        if (oldestKey === undefined) break;
        semanticByOpenCodeSessionId.delete(oldestKey);
      }

      const entry: SemanticCacheEntry = {
        scope,
        prompt: query,
        request: fetchSemanticForPrompt(query, ctx.directory, parsed, PLATFORM_SOURCE, head),
      };
      semanticByOpenCodeSessionId.set(key, entry);
      void entry.request.then((context) => {
        if (!context) entry.failedAt = Date.now();
      });
      return { scope, request: entry.request };
    },

    semanticContext(sessionID, lookup) {
      const entry = lookup ?? semanticByOpenCodeSessionId.get(contextKeyFor(sessionID));
      return entry && entry.scope === branchScope(checkoutHead(ctx.directory)) ? entry.request : Promise.resolve("");
    },

    forgetSemanticContext(sessionID) {
      semanticByOpenCodeSessionId.delete(contextKeyFor(sessionID));
    },

    async timeline(anchor) {
      const text = await workerGetText(`/api/timeline?anchor=${encodeURIComponent(anchor)}${branchHeadQuery(checkoutHead(ctx.directory))}`);
      if (!text) return 'claude-mem worker is not running. Start it with: npx claude-mem start';
      try { return formatWorkerMcpResponse('search', JSON.parse(text)).content[0].text; }
      catch { return 'Failed to parse memory timeline.'; }
    },

    async getObservations(ids) {
      if (!ids.length) return 'Select observation IDs from the search index and timeline first.';
      try {
        const response = await fetch(`${WORKER_BASE_URL}/api/observations/batch`, {
          method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ids }),
          signal: AbortSignal.timeout(WORKER_REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) {
          await response.body?.cancel();
          return 'The worker could not fetch the selected observations.';
        }
        return formatWorkerMcpResponse('observations', await response.json()).content[0].text;
      } catch { return 'claude-mem worker is not running. Start it with: npx claude-mem start'; }
    },

    async search(query) {
      if (!query) return "Please provide a search query.";
      const text = await workerGetText(
        `/api/search/observations?query=${encodeURIComponent(query)}&limit=10${branchHeadQuery(checkoutHead(ctx.directory))}`,
        WORKER_SEARCH_TIMEOUT_MS,
      );
      if (!text) {
        return "Memory search did not complete. Check the worker with: npx claude-mem status";
      }
      return parseSearchResponse(text, query);
    },
  };
}
