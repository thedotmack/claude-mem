

import { readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

interface PluginLogger {
  debug?: (message: string) => void;
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

interface PluginServiceContext {
  config: Record<string, unknown>;
  workspaceDir?: string;
  stateDir: string;
  logger: PluginLogger;
}

interface PluginCommandContext {
  senderId?: string;
  channel: string;
  isAuthorizedSender: boolean;
  args?: string;
  commandBody: string;
  config: Record<string, unknown>;
}

type PluginCommandResult = string | { text: string } | { text: string; format?: string };

interface BeforeAgentStartEvent {
  prompt?: string;
}

interface BeforePromptBuildEvent {
  prompt: string;
  /** The user's request before history projection; newer hosts only. An empty string means no textual request. */
  currentUserMessage?: string;
  /** Stable across rebuilds and retries of one admitted request; newer hosts only. */
  currentUserMessageId?: string;
  messages: unknown[];
}

interface BeforePromptBuildResult {
  systemPrompt?: string;
  prependContext?: string;
  prependSystemContext?: string;
  appendSystemContext?: string;
}

// OpenClaw's PluginHookAfterToolCallEvent. A failed call reports its message in
// `error`. `params` is required upstream, but a host build that omits it must
// not throw here.
interface AfterToolCallEvent {
  toolName: string;
  params?: Record<string, unknown>;
  toolCallId?: string;
  result?: unknown;
  error?: string;
}

function stripPrivateSpans(text: string): string {
  const tags = /<private(?=[\s>]|$)[^>]*(?:>|$)|<\/private\s*>/gi;
  let depth = 0;
  let cursor = 0;
  let result = "";
  for (const match of text.matchAll(tags)) {
    if (match[0].startsWith("</")) {
      if (depth > 0 && --depth === 0) cursor = match.index! + match[0].length;
    } else {
      if (depth === 0) result += text.slice(cursor, match.index);
      depth++;
    }
  }
  return result + (depth === 0 ? text.slice(cursor) : "");
}

const CAPTURE_TOOL_NAMES = new Map([
  ["read", "Read"],
  ["write", "Write"],
  ["edit", "Edit"],
]);

interface AgentEndEvent {
  messages?: Array<{
    role: string;
    content: string | Array<{ type: string; text?: string }>;
  }>;
}

interface SessionStartEvent {
  sessionId: string;
  resumedFrom?: string;
}

interface AfterCompactionEvent {
  messageCount: number;
  tokenCount?: number;
  compactedCount: number;
}

interface SessionEndEvent {
  sessionId: string;
  messageCount: number;
  durationMs?: number;
}

interface MessageReceivedEvent {
  from: string;
  content: string;
  timestamp?: number;
  metadata?: Record<string, unknown>;
}

interface EventContext {
  sessionKey?: string;
  sessionId?: string;
  workspaceDir?: string;
  agentId?: string;
}

interface MessageContext {
  channelId: string;
  accountId?: string;
  conversationId?: string;
}

type EventCallback<T> = (event: T, ctx: EventContext) => void | Promise<void>;
type PromptBuildCallback = (event: BeforePromptBuildEvent, ctx: EventContext) => BeforePromptBuildResult | Promise<BeforePromptBuildResult | void> | void;
type MessageEventCallback<T> = (event: T, ctx: MessageContext) => void | Promise<void>;

interface OpenClawPluginApi {
  id: string;
  name: string;
  version?: string;
  source: string;
  config: Record<string, unknown>;
  pluginConfig?: Record<string, unknown>;
  logger: PluginLogger;
  registerService: (service: {
    id: string;
    start: (ctx: PluginServiceContext) => void | Promise<void>;
    stop?: (ctx: PluginServiceContext) => void | Promise<void>;
  }) => void;
  registerCommand: (command: {
    name: string;
    description: string;
    acceptsArgs?: boolean;
    requireAuth?: boolean;
    handler: (ctx: PluginCommandContext) => PluginCommandResult | Promise<PluginCommandResult>;
  }) => void;
  on: ((event: "before_prompt_build", callback: PromptBuildCallback) => void) &
      ((event: "before_agent_start", callback: EventCallback<BeforeAgentStartEvent>) => void) &
      ((event: "after_tool_call", callback: EventCallback<AfterToolCallEvent>) => void) &
      ((event: "agent_end", callback: EventCallback<AgentEndEvent>) => void) &
      ((event: "session_start", callback: EventCallback<SessionStartEvent>) => void) &
      ((event: "session_end", callback: EventCallback<SessionEndEvent>) => void) &
      ((event: "message_received", callback: MessageEventCallback<MessageReceivedEvent>) => void) &
      ((event: "after_compaction", callback: EventCallback<AfterCompactionEvent>) => void) &
      ((event: "gateway_start", callback: EventCallback<Record<string, never>>) => void);
  runtime: {
    /** The OpenClaw host version, e.g. "2026.11.2". */
    version?: string;
    channel: Record<string, Record<string, (...args: any[]) => Promise<any>>>;
  };
}

// OpenClaw's validated hook set has before_agent_start through 2026.7.35 and
// drops it from 2026.8.1-beta.1 on, where registering it only produces an
// "unknown typed hook" warning. While a host has it, it carries the raw user
// prompt; before_prompt_build's `prompt` there may include rebuilt history.
const FIRST_OPENCLAW_VERSION_WITHOUT_BEFORE_AGENT_START = [2026, 8, 1] as const;

/** null when the host's version is unreadable (OpenClaw 2026.2.9 reports "unknown"). */
function openClawHostHasBeforeAgentStart(hostVersion: string | undefined): boolean | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(hostVersion ?? "");
  if (!match) return null;
  const hostParts = match.slice(1, 4).map(Number);
  for (let i = 0; i < hostParts.length; i++) {
    const boundary = FIRST_OPENCLAW_VERSION_WITHOUT_BEFORE_AGENT_START[i];
    if (hostParts[i] !== boundary) return hostParts[i] < boundary;
  }
  return false;
}

// The worker refuses a native prompt ID longer than 256 characters or one that
// contains whitespace or control characters (SessionStore.saveNativeUserPrompt).
const WORKER_ACCEPTED_NATIVE_PROMPT_ID = /^[^\s\x00-\x1f\x7f]{1,256}$/;

interface ObservationSSEPayload {
  id: number;
  memory_session_id: string;
  session_id: string;
  type: string;
  title: string | null;
  subtitle: string | null;
  text: string | null;
  narrative: string | null;
  facts: string | null;
  concepts: string | null;
  files_read: string | null;
  files_modified: string | null;
  project: string | null;
  prompt_number: number;
  created_at_epoch: number;
}

interface SSENewObservationEvent {
  type: "new_observation";
  observation: ObservationSSEPayload;
  timestamp: number;
}

type ConnectionState = "disconnected" | "connected" | "reconnecting";

const DETAILED_FEED_TYPES = new Set(["security_alert", "security_note", "sensitive", "bugfix", "decision"]);
const COMPACT_FEED_MAX_CHARS = 900;
const DETAILED_FEED_MAX_CHARS = 2200;
const DETAILED_FACT_LIMIT = 5;

interface FeedEmojiConfig {
  primary?: string;
  claudeCode?: string;
  claudeCodeLabel?: string;
  default?: string;
  agents?: Record<string, string>;
}

interface ClaudeMemPluginConfig {
  syncMemoryFile?: boolean;
  syncMemoryFileExclude?: string[];
  project?: string;
  workerPort?: number;
  workerHost?: string;
  observationFeed?: {
    enabled?: boolean;
    channel?: string;
    to?: string;
    botToken?: string;
    emojis?: FeedEmojiConfig;
  };
}

const MAX_SSE_BUFFER_SIZE = 1024 * 1024; 
// The worker's own default (src/shared/install-port.ts): 37700 + (uid % 100).
// Without a uid (Windows) that default depends on the data directory, so keep
// the old 37777 there; the installer writes workerPort explicitly.
export function defaultWorkerPort(uid: number | null = typeof process.getuid === "function" ? process.getuid() : null): number {
  return uid === null ? 37777 : 37700 + (((uid % 100) + 100) % 100);
}
const DEFAULT_WORKER_HOST = "127.0.0.1";
// Stamped on every session post so OpenClaw memory is not stored as Claude Code's.
const PLATFORM_SOURCE = "openclaw";

const EMOJI_POOL = [
  "🔧","📐","🔍","💻","🧪","🐛","🛡️","☁️","📦","🎯",
  "🔮","⚡","🌊","🎨","📊","🚀","🔬","🏗️","📝","🎭",
];

function poolEmojiForAgent(agentId: string): string {
  let hash = 0;
  for (let i = 0; i < agentId.length; i++) {
    hash = ((hash << 5) - hash + agentId.charCodeAt(i)) | 0;
  }
  return EMOJI_POOL[Math.abs(hash) % EMOJI_POOL.length];
}

const DEFAULT_PRIMARY_EMOJI = "🦞";
const DEFAULT_CLAUDE_CODE_EMOJI = "⌨️";
const DEFAULT_CLAUDE_CODE_LABEL = "Claude Code Session";
const DEFAULT_FALLBACK_EMOJI = "🦀";

function buildGetSourceLabel(
  emojiConfig: FeedEmojiConfig | undefined
): (project: string | null | undefined) => string {
  const primary = emojiConfig?.primary ?? DEFAULT_PRIMARY_EMOJI;
  const claudeCode = emojiConfig?.claudeCode ?? DEFAULT_CLAUDE_CODE_EMOJI;
  const claudeCodeLabel = emojiConfig?.claudeCodeLabel ?? DEFAULT_CLAUDE_CODE_LABEL;
  const fallback = emojiConfig?.default ?? DEFAULT_FALLBACK_EMOJI;
  const pinnedAgents = emojiConfig?.agents ?? {};

  return function getSourceLabel(project: string | null | undefined): string {
    if (!project) return fallback;
    if (project.startsWith("openclaw-")) {
      const agentId = project.slice("openclaw-".length);
      if (!agentId) return `${primary} openclaw`;
      const emoji = pinnedAgents[agentId] || poolEmojiForAgent(agentId);
      return `${emoji} ${agentId}`;
    }
    if (project === "openclaw") {
      return `${primary} openclaw`;
    }
    const trimmedLabel = claudeCodeLabel.trim();
    if (!trimmedLabel) {
      return `${claudeCode} ${project}`;
    }
    return `${claudeCode} ${trimmedLabel} (${project})`;
  };
}

let _workerHost = DEFAULT_WORKER_HOST;
// The local API token header (#5141), or empty when the worker is not to be sent one.
let _workerAuth: Record<string, string> = {};

function workerBaseUrl(port: number): string {
  const host = _workerHost.includes(":") && !_workerHost.startsWith("[")
    ? `[${_workerHost}]` : _workerHost;
  return `http://${host}:${port}`;
}

/** The settings.json of a data directory; its keys may sit under `env`. Empty when it cannot be read. */
function readClaudeMemSettings(dataDir: string): Record<string, unknown> {
  try {
    const doc = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8").replace(/^\uFEFF/, ""));
    const env = doc?.env;
    const nested = env !== null && typeof env === "object" && !Array.isArray(env)
      && Object.keys(env).some((key) => key.startsWith("CLAUDE_MEM_"));
    return nested ? env : (doc ?? {});
  } catch {
    return {};
  }
}

/**
 * The local API token as a header, for this machine's worker only: a loopback host at the port
 * settings.json names. Another loopback port may be an SSH forward to another machine. The token
 * is read where the worker reads it, in the data directory the home settings may point elsewhere.
 */
function resolveWorkerAuth(host: string, port: number): Record<string, string> {
  if (!/^(?:(?:[\w-]+\.)*localhost|127(?:\.\d{1,3}){3}|::1|\[::1\])$/i.test(host)) return {};
  const settings = readClaudeMemSettings(join(homedir(), ".claude-mem"));
  if (Number(settings.CLAUDE_MEM_WORKER_PORT || defaultWorkerPort()) !== port) return {};
  const dataDir = settings.CLAUDE_MEM_DATA_DIR;
  const token = (typeof dataDir === "string" && dataDir
    ? readClaudeMemSettings(dataDir.replace(/^~(?=[\\/]|$)/, () => homedir()))
    : settings).CLAUDE_MEM_LOCAL_API_TOKEN;
  return typeof token === "string" && token.trim() ? { "X-Claude-Mem-Token": token.trim() } : {};
}

const CIRCUIT_BREAKER_THRESHOLD = 3;
const CIRCUIT_BREAKER_COOLDOWN_MS = 30_000;
// Covers both response headers and body reads; optional memory must not leave
// an OpenClaw hook waiting indefinitely on an unresponsive worker. 5 s is the
// bound the Hermes plugin, the other in-process host, already uses for the same
// worker endpoints (WRITE_TIMEOUT_S in hermes/claude-mem/client.py; its context
// reads use READ_TIMEOUT_S = 3 s), so context injection fits inside it too.
const WORKER_REQUEST_TIMEOUT_MS = 5_000;

type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

let _circuitState: CircuitState = "CLOSED";
let _circuitFailures = 0;
let _circuitOpenedAt = 0;
let _halfOpenProbeInFlight = false;

function circuitAllow(logger: PluginLogger): boolean {
  if (_circuitState === "CLOSED") return true;
  if (_circuitState === "OPEN") {
    if (Date.now() - _circuitOpenedAt >= CIRCUIT_BREAKER_COOLDOWN_MS) {
      _circuitState = "HALF_OPEN";
      logger.info("[claude-mem] Circuit breaker: probing worker connection");
      if (_halfOpenProbeInFlight) return false;
      _halfOpenProbeInFlight = true;
      return true;
    }
    return false;
  }
  if (_halfOpenProbeInFlight) return false;
  _halfOpenProbeInFlight = true;
  return true;
}

function circuitOnSuccess(logger: PluginLogger): void {
  if (_circuitState !== "CLOSED") {
    logger.info("[claude-mem] Worker connection restored — circuit closed");
  }
  _circuitState = "CLOSED";
  _circuitFailures = 0;
  _halfOpenProbeInFlight = false;
}

function circuitOnFailure(logger: PluginLogger): void {
  _halfOpenProbeInFlight = false;
  _circuitFailures++;
  if (
    _circuitState === "HALF_OPEN" ||
    (_circuitState === "CLOSED" && _circuitFailures >= CIRCUIT_BREAKER_THRESHOLD)
  ) {
    _circuitState = "OPEN";
    _circuitOpenedAt = Date.now();
    logger.warn(
      `[claude-mem] Worker unreachable — disabling requests for ${CIRCUIT_BREAKER_COOLDOWN_MS / 1000}s`
    );
  }
}

function circuitReset(): void {
  _circuitState = "CLOSED";
  _circuitFailures = 0;
  _circuitOpenedAt = 0;
  _halfOpenProbeInFlight = false;
}

async function workerPost(
  port: number,
  path: string,
  body: Record<string, unknown>,
  logger: PluginLogger
): Promise<Record<string, unknown> | null> {
  if (!circuitAllow(logger)) return null;
  try {
    const response = await fetch(`${workerBaseUrl(port)}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ..._workerAuth },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(WORKER_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      circuitOnFailure(logger);
      logger.warn(`[claude-mem] Worker POST ${path} returned ${response.status}`);
      return null;
    }
    const result = (await response.json()) as Record<string, unknown>;
    circuitOnSuccess(logger);
    return result;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    circuitOnFailure(logger);
    if (_circuitState !== "OPEN") {
      logger.warn(`[claude-mem] Worker POST ${path} failed: ${message}`);
    }
    return null;
  }
}

function workerPostFireAndForget(
  port: number,
  path: string,
  body: Record<string, unknown>,
  logger: PluginLogger
): void {
  if (!circuitAllow(logger)) return;
  fetch(`${workerBaseUrl(port)}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ..._workerAuth },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(WORKER_REQUEST_TIMEOUT_MS),
  }).then(async (response) => {
    // This caller needs only the status, so release the unused response body.
    await response.body?.cancel();
    if (!response.ok) {
      circuitOnFailure(logger);
      logger.warn(`[claude-mem] Worker POST ${path} returned ${response.status}`);
      return;
    }
    circuitOnSuccess(logger);
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    circuitOnFailure(logger);
    if (_circuitState !== "OPEN") {
      logger.warn(`[claude-mem] Worker POST ${path} failed: ${message}`);
    }
  });
}

async function workerGetText(
  port: number,
  path: string,
  logger: PluginLogger
): Promise<string | null> {
  if (!circuitAllow(logger)) return null;
  try {
    const response = await fetch(`${workerBaseUrl(port)}${path}`, {
      headers: _workerAuth,
      signal: AbortSignal.timeout(WORKER_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      circuitOnFailure(logger);
      logger.warn(`[claude-mem] Worker GET ${path} returned ${response.status}`);
      return null;
    }
    const text = await response.text();
    circuitOnSuccess(logger);
    return text;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    circuitOnFailure(logger);
    if (_circuitState !== "OPEN") {
      logger.warn(`[claude-mem] Worker GET ${path} failed: ${message}`);
    }
    return null;
  }
}

async function workerGetJson(
  port: number,
  path: string,
  logger: PluginLogger
): Promise<Record<string, unknown> | null> {
  const text = await workerGetText(port, path, logger);
  if (!text) return null;

  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    logger.warn(`[claude-mem] Worker GET ${path} returned non-JSON response`);
    return null;
  }
}

interface TeamBrainHttpResult {
  ok: boolean;
  status: number;
  text: string;
  json: Record<string, unknown> | null;
}

async function workerTeamBrainRequest(
  port: number,
  method: "GET" | "POST",
  path: string,
  body: Record<string, unknown> | undefined,
  logger: PluginLogger
): Promise<TeamBrainHttpResult | null> {
  if (!circuitAllow(logger)) return null;
  try {
    const response = await fetch(`${workerBaseUrl(port)}${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json", ..._workerAuth } : _workerAuth,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(WORKER_REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    // Semantic denials (409 unconfigured, 404 not_a_member) and upstream 502/504
    // mean the local worker itself responded, so do not trip the worker breaker.
    circuitOnSuccess(logger);
    let json: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      // Plain text response (e.g. /api/teambrain/brief or /api/teambrain/search)
    }
    return { ok: response.ok, status: response.status, text, json };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    circuitOnFailure(logger);
    if (_circuitState !== "OPEN") {
      logger.warn(`[claude-mem] Worker ${method} ${path} failed: ${message}`);
    }
    return null;
  }
}

/**
 * How captured observation text is escaped for one channel's Markdown. Only the
 * channels whose renderer honours a backslash escape get one: Telegram's legacy
 * `Markdown` parse mode escapes exactly _, *, backtick and [ (Bot API docs), and Discord
 * escapes its own markdown set. Every other channel renders backslashes as text,
 * so its message is left unchanged.
 */
type EscapeDynamicText = (value: string) => string;

const leaveTextUnchanged: EscapeDynamicText = (value) => value;

const ESCAPE_DYNAMIC_TEXT_BY_CHANNEL: Record<string, EscapeDynamicText> = {
  telegram: (value) => value.replace(/([_*`\[])/g, "\\$1"),
  discord: (value) => value.replace(/([\\_*`~|>\[\]])/g, "\\$1"),
};

export function escapeDynamicTextForChannel(channel: string): EscapeDynamicText {
  return ESCAPE_DYNAMIC_TEXT_BY_CHANNEL[channel] ?? leaveTextUnchanged;
}

export function formatObservationMessage(
  observation: ObservationSSEPayload,
  getSourceLabel: (project: string | null | undefined) => string,
  escapeDynamicText: EscapeDynamicText = leaveTextUnchanged,
): string {
  const title = escapeDynamicText(observation.title || "Untitled");
  const source = escapeDynamicText(getSourceLabel(observation.project));
  const isDetailed = DETAILED_FEED_TYPES.has(observation.type);
  const parts = [`${source}\n**${title}**`];
  if (observation.subtitle) {
    parts.push(escapeDynamicText(truncateText(observation.subtitle, isDetailed ? 500 : 260)));
  }

  if (!isDetailed) {
    return truncateText(parts.join("\n"), COMPACT_FEED_MAX_CHARS);
  }

  if (observation.narrative) {
    parts.push(`Narrative\n${escapeDynamicText(truncateText(observation.narrative, 900))}`);
  }

  const facts = parseStringArray(observation.facts).slice(0, DETAILED_FACT_LIMIT);
  if (facts.length > 0) {
    parts.push(`Facts\n${facts.map((fact) => `- ${escapeDynamicText(truncateText(fact, 320))}`).join("\n")}`);
  }

  const concepts = parseStringArray(observation.concepts).slice(0, 8);
  if (concepts.length > 0) {
    parts.push(`Concepts: ${concepts.map(escapeDynamicText).join(", ")}`);
  }

  return truncateText(parts.join("\n\n"), DETAILED_FEED_MAX_CHARS);
}

/** Cut without keeping half of an emoji, which is not valid text. */
function cutWholeCharacters(value: string, maxChars: number): string {
  return value.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/, "");
}

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const hardLimit = Math.max(0, maxChars - 3);
  const truncated = cutWholeCharacters(value, hardLimit);
  const lastWhitespace = truncated.search(/\s+\S*$/);
  const boundary = lastWhitespace > Math.floor(hardLimit * 0.65) ? lastWhitespace : hardLimit;
  return `${truncated.slice(0, boundary).trimEnd()}...`;
}

function parseStringArray(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

const CHANNEL_SEND_MAP: Record<string, { namespace: string; functionName: string }> = {
  telegram: { namespace: "telegram", functionName: "sendMessageTelegram" },
  whatsapp: { namespace: "whatsapp", functionName: "sendMessageWhatsApp" },
  discord: { namespace: "discord", functionName: "sendMessageDiscord" },
  slack: { namespace: "slack", functionName: "sendMessageSlack" },
  signal: { namespace: "signal", functionName: "sendMessageSignal" },
  imessage: { namespace: "imessage", functionName: "sendMessageIMessage" },
  line: { namespace: "line", functionName: "sendMessageLine" },
};

async function sendDirectTelegram(
  botToken: string,
  chatId: string,
  text: string,
  logger: PluginLogger
): Promise<void> {
  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "Markdown",
      }),
    });
    if (!response.ok) {
      const body = await response.text();
      logger.warn(`[claude-mem] Direct Telegram send failed (${response.status}): ${body}`);
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`[claude-mem] Direct Telegram send error: ${message}`);
  }
}

function sendToChannel(
  api: OpenClawPluginApi,
  channel: string,
  to: string,
  text: string,
  botToken?: string
): Promise<void> {
  if (botToken && channel === "telegram") {
    return sendDirectTelegram(botToken, to, text, api.logger);
  }

  const mapping = CHANNEL_SEND_MAP[channel];
  if (!mapping) {
    api.logger.warn(`[claude-mem] Unsupported channel type: ${channel}`);
    return Promise.resolve();
  }

  const channelApi = api.runtime.channel[mapping.namespace];
  if (!channelApi) {
    api.logger.warn(`[claude-mem] Channel "${channel}" not available in runtime`);
    return Promise.resolve();
  }

  const senderFunction = channelApi[mapping.functionName];
  if (!senderFunction) {
    api.logger.warn(`[claude-mem] Channel "${channel}" has no ${mapping.functionName} function`);
    return Promise.resolve();
  }

  const args: unknown[] = channel === "whatsapp"
    ? [to, text, { verbose: false }]
    : [to, text];

  return senderFunction(...args).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    api.logger.error(`[claude-mem] Failed to send to ${channel}: ${message}`);
  });
}

async function connectToSSEStream(
  api: OpenClawPluginApi,
  port: number,
  channel: string,
  to: string,
  abortController: AbortController,
  setConnectionState: (state: ConnectionState) => void,
  getSourceLabel: (project: string | null | undefined) => string,
  botToken?: string
): Promise<void> {
  let backoffMs = 1000;
  const maxBackoffMs = 30000;
  const escapeDynamicText = escapeDynamicTextForChannel(channel);

  while (!abortController.signal.aborted) {
    try {
      setConnectionState("reconnecting");
      api.logger.info(`[claude-mem] Connecting to SSE stream at ${workerBaseUrl(port)}/stream`);

      const response = await fetch(`${workerBaseUrl(port)}/stream`, {
        signal: abortController.signal,
        headers: { Accept: "text/event-stream", ..._workerAuth },
      });

      if (!response.ok) {
        throw new Error(`SSE stream returned HTTP ${response.status}`);
      }

      if (!response.body) {
        throw new Error("SSE stream response has no body");
      }

      setConnectionState("connected");
      backoffMs = 1000;
      api.logger.info("[claude-mem] Connected to SSE stream");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split("\n\n");
        buffer = frames.pop() || "";

        // Bound only the unfinished frame. Complete frames in this read are
        // still delivered below, however large the buffer was before the split.
        if (buffer.length > MAX_SSE_BUFFER_SIZE) {
          api.logger.warn("[claude-mem] SSE buffer overflow, dropping the unfinished frame");
          buffer = "";
        }

        for (const frame of frames) {
          const dataLines = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim());
          if (dataLines.length === 0) continue;

          const jsonStr = dataLines.join("\n");
          if (!jsonStr) continue;

          try {
            const parsed = JSON.parse(jsonStr);
            if (parsed.type === "new_observation" && parsed.observation) {
              const event = parsed as SSENewObservationEvent;
              const message = formatObservationMessage(event.observation, getSourceLabel, escapeDynamicText);
              await sendToChannel(api, channel, to, message, botToken);
            }
          } catch (parseError: unknown) {
            const errorMessage = parseError instanceof Error ? parseError.message : String(parseError);
            api.logger.warn(`[claude-mem] Failed to parse SSE frame: ${errorMessage}`);
          }
        }
      }
    } catch (error: unknown) {
      if (abortController.signal.aborted) {
        break;
      }
      setConnectionState("reconnecting");
      const errorMessage = error instanceof Error ? error.message : String(error);
      api.logger.warn(`[claude-mem] SSE stream error: ${errorMessage}. Reconnecting in ${backoffMs / 1000}s`);
    }

    if (abortController.signal.aborted) break;

    await new Promise((resolve) => setTimeout(resolve, backoffMs));
    backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
  }

  setConnectionState("disconnected");
}

export default function claudeMemPlugin(api: OpenClawPluginApi): void {
  const userConfig = (api.pluginConfig || {}) as ClaudeMemPluginConfig;
  const workerPort = userConfig.workerPort || defaultWorkerPort();
  _workerHost = userConfig.workerHost || DEFAULT_WORKER_HOST;
  _workerAuth = resolveWorkerAuth(_workerHost, workerPort);
  const baseProjectName = userConfig.project || "openclaw";
  const getSourceLabel = buildGetSourceLabel(userConfig.observationFeed?.emojis);

  function getProjectName(ctx: EventContext): string {
    if (ctx.agentId) {
      return `openclaw-${ctx.agentId}`;
    }
    return baseProjectName;
  }

  type TrackedSession = {
    canonicalKey: string;
    sessionId?: string;
    contentSessionId: string;
    aliases: Set<string>;
    workspaceDir?: string;
  };
  const sessionsByKey = new Map<string, TrackedSession>();
  const sessionsByAlias = new Map<string, TrackedSession>();
  type RecentPromptInit = { contentSessionId: string; project: string; prompt: string; nativePromptId?: string; timestamp: number };
  const recentPromptInits = new Set<RecentPromptInit>();
  const syncMemoryFile = userConfig.syncMemoryFile !== false; 
  const syncMemoryFileExclude = new Set(userConfig.syncMemoryFileExclude || []);

  function shouldInjectContext(ctx?: EventContext): boolean {
    if (!syncMemoryFile) return false;
    const agentId = ctx?.agentId;
    if (agentId && syncMemoryFileExclude.has(agentId)) return false;
    return true;
  }

  type SessionTrackingContext = EventContext & {
    channelId?: string;
    conversationId?: string;
  };

  function resolveSessionContext(ctx: SessionTrackingContext) {
    const [sessionKey, ...fallbacks] = [ctx.sessionKey, ctx.conversationId, ctx.channelId]
      .map((key) => typeof key === "string" ? key.trim() : "");
    const aliases = fallbacks.filter(Boolean);
    if (!sessionKey && !aliases.length) aliases.push("default");

    // Resumed sessions can share a channel without a fresh session_start.
    // Only hooks missing a session key should follow a conversation or channel alias.
    const session = sessionKey
      ? sessionsByKey.get(sessionKey)
      : aliases.map((alias) => sessionsByAlias.get(alias) ?? sessionsByKey.get(alias)).find(Boolean);
    const sessionId = typeof ctx.sessionId === "string" ? ctx.sessionId.trim() || undefined : undefined;
    const differentSession = Boolean(session?.sessionId && sessionId && session.sessionId !== sessionId);
    return { sessionKey, aliases, session, sessionId, differentSession };
  }

  function rememberSessionContext(ctx: SessionTrackingContext, startsSession = false): TrackedSession {
    const { sessionKey, aliases, session, sessionId, differentSession } = resolveSessionContext(ctx);
    const canonicalKey = sessionKey || aliases[0];
    // A reset reuses the routing key. The host ID survives gateway restarts
    // and keeps native prompt receipts scoped to the same conversation.
    const current: TrackedSession = session && !differentSession ? session : {
      canonicalKey,
      contentSessionId: sessionId
        ? `openclaw-${canonicalKey}-session:${encodeURIComponent(sessionId)}`
        : `openclaw-${canonicalKey}-${Date.now()}`,
      aliases: new Set<string>(),
    };
    current.sessionId ??= sessionId;
    // after_tool_call carries no workspaceDir, so keep the one the prompt hooks report.
    if (ctx.workspaceDir) current.workspaceDir = ctx.workspaceDir;
    if (session && differentSession) {
      // A late tool or summary may still name the old session. It must not
      // take over the route or borrow the new session's working directory.
      if (!startsSession) return current;
      if (session.canonicalKey === canonicalKey) releaseSession(session);
    }
    if (sessionKey) sessionsByKey.set(sessionKey, current);
    for (const alias of aliases) {
      const previous = sessionsByAlias.get(alias);
      if (previous === current) continue;
      // A late session_end for the previous owner must leave this alias intact.
      previous?.aliases.delete(alias);
      current.aliases.add(alias);
      sessionsByAlias.set(alias, current);
    }
    return current;
  }

  function shouldSkipDuplicatePromptInit(contentSessionId: string, project: string, prompt: string, nativePromptId?: string): boolean {
    const now = Date.now();
    let match: RecentPromptInit | undefined;
    for (const init of recentPromptInits) {
      if (now - init.timestamp > 2000) {
        recentPromptInits.delete(init);
        continue;
      }
      if (init.contentSessionId !== contentSessionId || init.project !== project || init.prompt !== prompt) continue;
      if (nativePromptId && init.nativePromptId && init.nativePromptId !== nativePromptId) continue;
      match = init;
    }
    if (match) {
      // If the legacy hook came first, remember the matching ID so the next
      // user message with the same text can still start a distinct turn.
      match.nativePromptId ??= nativePromptId;
      match.timestamp = now;
      return true;
    }
    recentPromptInits.add({ contentSessionId, project, prompt, nativePromptId, timestamp: now });
    return false;
  }

  function releaseSession(session: TrackedSession): void {
    if (sessionsByKey.get(session.canonicalKey) === session) sessionsByKey.delete(session.canonicalKey);
    for (const alias of session.aliases) sessionsByAlias.delete(alias);
  }

  const CONTEXT_CACHE_TTL_MS = 60_000;
  // A backstop, not a budget: the worker fits memory plus the team brief into
  // 10,000 characters (CONTEXT_OUTPUT_LIMIT, less teamBriefReserveChars), so
  // only an unexpected answer is ever cut here.
  const MAX_PROMPT_CONTEXT_CHARS = 16_000;
  const contextCache = new Map<string, { text: string; fetchedAt: number }>();

  async function getContextForPrompt(ctx?: EventContext): Promise<string | null> {
    const projects = [baseProjectName];
    const agentProject = ctx ? getProjectName(ctx) : null;
    if (agentProject && agentProject !== baseProjectName) {
      projects.push(agentProject);
    }
    const cacheKey = projects.join(",");

    const cached = contextCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CONTEXT_CACHE_TTL_MS) {
      return cached.text;
    }

    const contextText = await workerGetText(
      workerPort,
      `/api/context/inject?projects=${encodeURIComponent(cacheKey)}&includeTeamBrief=true`,
      api.logger
    );
    if (contextText && contextText.trim().length > 0) {
      const trimmed = contextText.trim();
      contextCache.set(cacheKey, { text: trimmed, fetchedAt: Date.now() });
      return trimmed;
    }
    return null;
  }

  // Centralized session-init POST. session_start and the prompt hook
  // (before_agent_start while the host has it, else before_prompt_build) each
  // call this; the 2s dedup guard (shouldSkipDuplicatePromptInit) collapses the
  // redundant inits a single user-message flow produces into one prompt record,
  // while still ensuring a session is initialized even on flows that never
  // reach the prompt hook. A native prompt ID lets the worker recognize a
  // rebuilt or retried request as the prompt it already recorded.
  async function initSessionOnce(ctx: EventContext, promptText: string, via: string, nativePromptId?: string): Promise<void> {
    const { contentSessionId, workspaceDir } = rememberSessionContext(ctx, true);
    const projectName = getProjectName(ctx);

    if (shouldSkipDuplicatePromptInit(contentSessionId, projectName, promptText, nativePromptId)) {
      api.logger.info(`[claude-mem] Skipping duplicate prompt init: contentSessionId=${contentSessionId} project=${projectName} via=${via}`);
      return;
    }

    await workerPost(workerPort, "/api/sessions/init", {
      contentSessionId,
      project: projectName,
      prompt: promptText,
      // The worker checks CLAUDE_MEM_EXCLUDED_PROJECTS against the workspace.
      ...(workspaceDir ? { cwd: workspaceDir } : {}),
      platformSource: PLATFORM_SOURCE,
      ...(nativePromptId ? { nativePromptId } : {}),
    }, api.logger);

    api.logger.info(`[claude-mem] Session initialized via ${via}: contentSessionId=${contentSessionId} project=${projectName}`);
  }

  api.on("session_start", async (event, ctx) => {
    await initSessionOnce({ ...ctx, sessionId: event.sessionId || ctx.sessionId }, "session start", "session_start");
  });

  api.on("message_received", async (event, ctx) => {
    const { canonicalKey, contentSessionId } = rememberSessionContext(ctx);
    api.logger.info(`[claude-mem] Message received — prompt capture deferred to the agent prompt hook: session=${canonicalKey} contentSessionId=${contentSessionId} hasContent=${Boolean(event.content)}`);
  });

  // OpenClaw also compacts between two tool calls. An init here would store a
  // prompt nobody sent, and the rest of a wholly private turn would belong to it.
  api.on("after_compaction", async (_event, ctx) => {
    rememberSessionContext(ctx);
  });

  // Record each prompt from the cleanest source the host has: the raw prompt on
  // before_agent_start while the host still has that hook (2026.2.9 through at
  // least 2026.3.2 report their version as "unknown", and those all have it),
  // otherwise the explicit request on before_prompt_build.
  const hostHasBeforeAgentStart = openClawHostHasBeforeAgentStart(api.runtime?.version);
  const recordPromptOnBeforeAgentStart = hostHasBeforeAgentStart !== false;
  if (hostHasBeforeAgentStart === null) {
    api.logger.info(`[claude-mem] OpenClaw host version "${api.runtime?.version ?? ""}" is unreadable; recording prompts on before_agent_start`);
  }
  if (recordPromptOnBeforeAgentStart) {
    api.on("before_agent_start", async (event, ctx) => {
      await initSessionOnce(ctx, event.prompt || "agent run", "before_agent_start");
    });
  }

  api.on("before_prompt_build", async (event, ctx) => {
    // A string currentUserMessage is the host's explicit request. Without text
    // (image-only input or a continuation) there is no prompt to record, and
    // OpenClaw says not to fall back to history. `prompt` may contain
    // reconstructed history, so it is a prompt source only on a host that sends
    // no currentUserMessage and has no before_agent_start.
    const hasExplicitRequest = typeof event.currentUserMessage === "string";
    const explicitRequestText = hasExplicitRequest ? event.currentUserMessage!.trim() : "";
    const recordPrompt = hasExplicitRequest ? explicitRequestText.length > 0 : !recordPromptOnBeforeAgentStart;
    const promptText = hasExplicitRequest ? event.currentUserMessage! : event.prompt || "agent run";
    const nativePromptId = hasExplicitRequest && typeof event.currentUserMessageId === "string"
      && WORKER_ACCEPTED_NATIVE_PROMPT_ID.test(event.currentUserMessageId)
      ? event.currentUserMessageId
      : undefined;

    const [, contextText] = await Promise.all([
      recordPrompt ? initSessionOnce(ctx, promptText, "before_prompt_build", nativePromptId) : Promise.resolve(),
      shouldInjectContext(ctx) ? getContextForPrompt(ctx) : Promise.resolve(null),
    ]);
    if (contextText) {
      const boundedContext = contextText.length > MAX_PROMPT_CONTEXT_CHARS
        ? truncateText(contextText, MAX_PROMPT_CONTEXT_CHARS)
        : contextText;
      api.logger.info(`[claude-mem] Context injected via system prompt for agent=${ctx.agentId ?? "unknown"}`);
      return { appendSystemContext: boundedContext };
    }
  });

  api.on("after_tool_call", (event, ctx) => {
    api.logger.info(`[claude-mem] after_tool_call fired: tool=${event.toolName ?? "unknown"} agent=${ctx.agentId ?? "none"} session=${ctx.sessionKey ?? "none"}`);
    const toolName = event.toolName;
    if (!toolName) return;

    if (toolName.startsWith("memory_")) return;

    const { canonicalKey, contentSessionId, workspaceDir } = rememberSessionContext(ctx);

    const failed = (typeof event.error === "string" && event.error.length > 0)
      || (event.result !== null && typeof event.result === "object"
        && (event.result as { isError?: unknown }).isError === true);
    let toolResponseText = typeof event.result === "string" ? event.result : "";
    const content = event.result && typeof event.result === "object"
      ? (event.result as { content?: Array<{ type: string; text?: string }> }).content
      : undefined;
    if (Array.isArray(content)) {
      toolResponseText = content
        .filter((block) => (block.type === "tool_result" || block.type === "text") && "text" in block)
        .map((block) => String(block.text))
        .join("\n");
    }

    // Ahead of any partial result, so the cap never cuts off why the call failed.
    if (typeof event.error === "string" && event.error.length > 0) {
      toolResponseText = [`Error: ${event.error}`, toolResponseText].filter(Boolean).join("\n");
    }

    toolResponseText = stripPrivateSpans(toolResponseText);
    const MAX_TOOL_RESPONSE_LENGTH = 1000;
    if (toolResponseText.length > MAX_TOOL_RESPONSE_LENGTH) {
      toolResponseText = cutWholeCharacters(toolResponseText, MAX_TOOL_RESPONSE_LENGTH);
    }

    // Fall back to the process cwd when no hook reported a workspaceDir, so a
    // missing ctx field never silently drops a captured observation.
    if (!workspaceDir) {
      api.logger.info(`[claude-mem] after_tool_call missing workspaceDir; using process.cwd(): session=${canonicalKey} tool=${toolName}`);
    }

    const params = event.params ?? {};
    let toolInput = params;
    if (toolName === "read" && typeof params.path === "string"
      && !(typeof params.file_path === "string" && params.file_path.length > 0)) {
      toolInput = { ...params, file_path: params.path };
    } else if (toolName === "apply_patch" && typeof params.input === "string") {
      // The worker reads the changed files from `patch`. Renamed rather than
      // copied, so the observer is not sent the patch twice.
      const { input, ...rest } = params;
      toolInput = { ...rest, patch: input };
    }
    workerPostFireAndForget(workerPort, "/api/sessions/observations", {
      contentSessionId,
      tool_name: CAPTURE_TOOL_NAMES.get(toolName) ?? toolName,
      tool_input: toolInput,
      // A failed file operation is evidence of an attempt, not a completed
      // read/edit. Keep the shared worker's structured failure marker.
      tool_response: failed ? { is_error: true, error: toolResponseText } : toolResponseText,
      // The worker needs the native ID to retain and link the raw tool receipt.
      ...(typeof event.toolCallId === "string" && event.toolCallId ? { tool_use_id: event.toolCallId } : {}),
      cwd: workspaceDir || process.cwd(),
      platformSource: PLATFORM_SOURCE,
    }, api.logger);
  });

  api.on("agent_end", async (event, ctx) => {
    const { contentSessionId, workspaceDir } = rememberSessionContext(ctx);

    let lastAssistantMessage = "";
    if (Array.isArray(event.messages)) {
      for (let i = event.messages.length - 1; i >= 0; i--) {
        const message = event.messages[i];
        // A blocked run can end with a user message and no reply of its own.
        if (message?.role === "user") break;
        if (message?.role === "assistant") {
          if (typeof message.content === "string") {
            lastAssistantMessage = message.content;
          } else if (Array.isArray(message.content)) {
            lastAssistantMessage = message.content
              .filter((block) => block.type === "text")
              .map((block) => block.text || "")
              .join("\n");
          }
          break;
        }
      }
    }

    await workerPost(workerPort, "/api/sessions/summarize", {
      contentSessionId,
      last_assistant_message: lastAssistantMessage,
      ...(workspaceDir ? { cwd: workspaceDir } : {}),
      platformSource: PLATFORM_SOURCE,
      // Without a time a private turn's reply is filed under the last public prompt.
      enqueuedAtEpochMs: Date.now(),
    }, api.logger);
  });

  api.on("session_end", async (event, ctx) => {
    const { session, differentSession } = resolveSessionContext({ ...ctx, sessionId: event.sessionId || ctx.sessionId });
    if (!session || differentSession) return;
    releaseSession(session);
    api.logger.info(`[claude-mem] Session tracking cleaned up`);
  });

  api.on("gateway_start", async () => {
    circuitReset();
    sessionsByKey.clear();
    sessionsByAlias.clear();
    contextCache.clear();
    recentPromptInits.clear();
    api.logger.info("[claude-mem] Gateway started — session tracking reset");
  });

  let sseAbortController: AbortController | null = null;
  let connectionState: ConnectionState = "disconnected";
  let connectionPromise: Promise<void> | null = null;

  api.registerService({
    id: "claude-mem-observation-feed",
    start: async (_ctx) => {
      if (sseAbortController) {
        sseAbortController.abort();
        if (connectionPromise) {
          await connectionPromise;
          connectionPromise = null;
        }
      }

      const feedConfig = userConfig.observationFeed;

      if (!feedConfig?.enabled) {
        api.logger.info("[claude-mem] Observation feed disabled");
        return;
      }

      if (!feedConfig.channel || !feedConfig.to) {
        api.logger.warn("[claude-mem] Observation feed misconfigured — channel or target missing");
        return;
      }

      api.logger.info(`[claude-mem] Observation feed starting — channel: ${feedConfig.channel}, target: ${feedConfig.to}`);

      sseAbortController = new AbortController();
      connectionPromise = connectToSSEStream(
        api,
        workerPort,
        feedConfig.channel,
        feedConfig.to,
        sseAbortController,
        (state) => { connectionState = state; },
        getSourceLabel,
        feedConfig.botToken
      );
    },
    stop: async (_ctx) => {
      if (sseAbortController) {
        sseAbortController.abort();
        sseAbortController = null;
      }
      if (connectionPromise) {
        await connectionPromise;
        connectionPromise = null;
      }
      connectionState = "disconnected";
      api.logger.info("[claude-mem] Observation feed stopped — SSE connection closed");
    },
  });

  // The worker's search, recent-context and timeline routes answer in the MCP
  // tool shape ({ content: [{ type: "text", text }] }) with the rendered result.
  function workerResultText(data: Record<string, unknown>): string {
    const content = Array.isArray(data.content) ? data.content : [];
    const text = content
      .filter((block: any) => block?.type === "text" && typeof block.text === "string")
      .map((block: any) => block.text)
      .join("\n")
      .trim();
    return text || "No results found.";
  }

  function parseLimit(arg: string | undefined, fallback = 10): number {
    const parsed = Number(arg);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(1, Math.min(50, Math.trunc(parsed)));
  }

  api.registerCommand({
    name: "claude_mem_feed",
    description: "Show or toggle Claude-Mem observation feed status",
    acceptsArgs: true,
    handler: async (ctx) => {
      const feedConfig = userConfig.observationFeed;

      if (!feedConfig) {
        return { text: "Observation feed not configured. Add observationFeed to your plugin config." };
      }

      const arg = ctx.args?.trim();

      if (arg === "on") {
        api.logger.info("[claude-mem] Feed enable requested via command");
        return { text: "Feed enable requested. Update observationFeed.enabled in your plugin config to persist." };
      }

      if (arg === "off") {
        api.logger.info("[claude-mem] Feed disable requested via command");
        return { text: "Feed disable requested. Update observationFeed.enabled in your plugin config to persist." };
      }

      return { text: [
        "Claude-Mem Observation Feed",
        `Enabled: ${feedConfig.enabled ? "yes" : "no"}`,
        `Channel: ${feedConfig.channel || "not set"}`,
        `Target: ${feedConfig.to || "not set"}`,
        `Connection: ${connectionState}`,
      ].join("\n") };
    },
  });

  api.registerCommand({
    name: "claude-mem-search",
    description: "Search Claude-Mem observations by query",
    acceptsArgs: true,
    handler: async (ctx) => {
      const raw = ctx.args?.trim() || "";
      if (!raw) {
        return "Usage: /claude-mem-search <query> [limit]";
      }

      const pieces = raw.split(/\s+/);
      const maybeLimit = pieces[pieces.length - 1];
      // A lone number is the query (a PR number, port or year), not a limit, as in /claude-mem-timeline.
      const hasTrailingLimit = pieces.length >= 2 && /^\d+$/.test(maybeLimit);
      const limit = hasTrailingLimit ? parseLimit(maybeLimit, 10) : 10;
      const query = hasTrailingLimit ? pieces.slice(0, -1).join(" ") : raw;

      const data = await workerGetJson(
        workerPort,
        `/api/search/observations?query=${encodeURIComponent(query)}&limit=${limit}`,
        api.logger,
      );

      if (!data) {
        return "Claude-Mem search failed (worker unavailable or invalid response).";
      }

      return [
        `Claude-Mem Search: \"${query}\"`,
        workerResultText(data),
      ].join("\n");
    },
  });

  api.registerCommand({
    name: "claude-mem-recent",
    description: "Show recent Claude-Mem context for a project",
    acceptsArgs: true,
    handler: async (ctx) => {
      const raw = ctx.args?.trim() || "";
      const parts = raw ? raw.split(/\s+/) : [];
      const maybeLimit = parts.length > 0 ? parts[parts.length - 1] : "";
      const hasTrailingLimit = /^\d+$/.test(maybeLimit);
      const limit = hasTrailingLimit ? parseLimit(maybeLimit, 3) : 3;
      const project = hasTrailingLimit ? parts.slice(0, -1).join(" ") : raw;

      const params = new URLSearchParams();
      params.set("limit", String(limit));
      if (project) params.set("project", project);

      const data = await workerGetJson(
        workerPort,
        `/api/context/recent?${params.toString()}`,
        api.logger,
      );

      if (!data) {
        return "Claude-Mem recent context failed (worker unavailable or invalid response).";
      }

      return [
        "Claude-Mem Recent Context",
        `Project: ${project || "(auto)"}`,
        workerResultText(data),
      ].join("\n");
    },
  });

  api.registerCommand({
    name: "claude-mem-timeline",
    description: "Find best memory match and show nearby timeline events",
    acceptsArgs: true,
    handler: async (ctx) => {
      const raw = ctx.args?.trim() || "";
      if (!raw) {
        return "Usage: /claude-mem-timeline <query> [depthBefore] [depthAfter]";
      }

      const parts = raw.split(/\s+/);
      const depths: number[] = [];
      while (depths.length < 2 && parts.length >= 2 && /^\d+$/.test(parts[parts.length - 1])) {
        depths.unshift(parseLimit(parts.pop(), 5));
      }
      const depthBefore = depths[0] ?? 5;
      const depthAfter = depths[1] ?? 5;

      const query = parts.join(" ");
      const params = new URLSearchParams({
        query,
        depth_before: String(depthBefore),
        depth_after: String(depthAfter),
      });

      const data = await workerGetJson(
        workerPort,
        `/api/timeline/by-query?${params.toString()}`,
        api.logger,
      );

      if (!data) {
        return "Claude-Mem timeline lookup failed (worker unavailable or invalid response).";
      }

      return [
        `Claude-Mem Timeline: \"${query}\"`,
        workerResultText(data),
      ].join("\n");
    },
  });

  api.registerCommand({
    name: "claude_mem_status",
    description: "Check Claude-Mem worker health and session status",
    handler: async () => {
      const healthText = await workerGetText(workerPort, "/api/health", api.logger);
      if (!healthText) {
        return { text: `Claude-Mem worker unreachable at port ${workerPort}` };
      }

      try {
        const health = JSON.parse(healthText);
        return { text: [
          "Claude-Mem Worker Status",
          `Status: ${health.status || "unknown"}`,
          `Port: ${workerPort}`,
          `Active sessions: ${new Set([...sessionsByKey.values(), ...sessionsByAlias.values()]).size}`,
          `Observation feed: ${connectionState}`,
        ].join("\n") };
      } catch {
        return { text: `Claude-Mem worker responded but returned unexpected data` };
      }
    },
  });

  function formatTeamSetupHint(startUrl?: unknown): string {
    const urlLine = typeof startUrl === "string" && startUrl.trim() ? `\nSetup: ${startUrl.trim()}` : "";
    return [
      "TeamBrain is not configured on this install.",
      "Join a team: npx claude-mem teambrain join <invite-link>",
      "Or start a team: npx claude-mem teambrain start",
    ].join("\n") + urlLine;
  }

  function formatTeamError(result: TeamBrainHttpResult, fallback: string): string {
    const err = typeof result.json?.error === "string" ? result.json.error : fallback;
    const fix = typeof result.json?.fix === "string" ? result.json.fix : "";
    return fix ? `${err}\n${fix}` : err;
  }

  function formatTeamBoardText(teamName: string, board: Record<string, unknown>): string {
    const lists = Array.isArray(board.lists) ? (board.lists as Array<Record<string, unknown>>) : [];
    const findings = Array.isArray(board.findings) ? (board.findings as Array<Record<string, unknown>>) : [];
    const lines: string[] = [`TeamBrain Board (${teamName})`];
    if (findings.length > 0) {
      lines.push("Alerts:");
      for (const finding of findings.slice(0, 10)) {
        const type = typeof finding.type === "string" ? finding.type : "alert";
        const title = typeof finding.title === "string" ? finding.title : "Alert";
        const subtitle = typeof finding.subtitle === "string" && finding.subtitle ? ` — ${finding.subtitle}` : "";
        lines.push(`- [${type}] ${title}${subtitle}`);
      }
    }
    if (lists.length === 0) {
      if (findings.length === 0) {
        lines.push("No active teammate tasks on the board right now.");
      }
      return lines.join("\n");
    }
    for (const list of lists.slice(0, 12)) {
      const displayName = typeof list.display_name === "string" && list.display_name ? list.display_name : "Teammate";
      const project = typeof list.project === "string" ? list.project : "";
      const name = typeof list.name === "string" ? list.name : "Work";
      const stateLabel = list.closed === true ? "closed" : "open";
      lines.push(`[${stateLabel}] ${displayName}${project ? ` · ${project}` : ""} · ${name}`);
      const tasks = Array.isArray(list.tasks) ? (list.tasks as Array<Record<string, unknown>>) : [];
      for (const task of tasks.slice(0, 5)) {
        const taskName = typeof task.name === "string" ? task.name : "";
        if (!taskName) continue;
        const taskStatus = typeof task.status === "string" && task.status ? ` [${task.status}]` : "";
        lines.push(`  - ${taskName}${taskStatus}`);
      }
    }
    return lines.join("\n");
  }

  async function runTeamSearch(rawArgs: string): Promise<string> {
    const raw = rawArgs.trim();
    if (!raw) {
      return "Usage: /claude-mem-team-search <query> [limit]";
    }
    const pieces = raw.split(/\s+/);
    const maybeLimit = pieces[pieces.length - 1];
    const hasTrailingLimit = pieces.length >= 2 && /^\d+$/.test(maybeLimit);
    const limit = hasTrailingLimit ? parseLimit(maybeLimit, 10) : 10;
    const query = hasTrailingLimit ? pieces.slice(0, -1).join(" ") : raw;

    const res = await workerTeamBrainRequest(
      workerPort,
      "POST",
      "/api/teambrain/search",
      { query, limit },
      api.logger,
    );
    if (!res) {
      return "Claude-Mem TeamBrain search failed (worker unavailable).";
    }
    if (!res.ok) {
      return formatTeamError(res, `TeamBrain search failed (HTTP ${res.status}).`);
    }
    const body = res.text.trim() || `TeamBrain found nothing your team shared for "${query}".`;
    return [`TeamBrain Search: "${query}"`, body].join("\n");
  }

  async function handleTeamCommand(ctx: PluginCommandContext): Promise<{ text: string }> {
    const raw = ctx.args?.trim() || "";
    const firstSpace = raw.search(/\s/);
    const sub = (firstSpace === -1 ? raw : raw.slice(0, firstSpace)).toLowerCase();
    const rest = firstSpace === -1 ? "" : raw.slice(firstSpace).trim();

    if (sub === "help") {
      return {
        text: [
          "TeamBrain commands:",
          "/claude_mem_team [status] — team status and project brief",
          "/claude_mem_team brief [project] — team brief for a project",
          "/claude_mem_team board — active teammate tasks and collision alerts",
          "/claude_mem_team search <query> [limit] — search shared team memories",
        ].join("\n"),
      };
    }

    if (sub === "search") {
      return { text: await runTeamSearch(rest) };
    }

    const statusRes = await workerTeamBrainRequest(workerPort, "GET", "/api/teambrain/status", undefined, api.logger);
    if (!statusRes) {
      return { text: `Claude-Mem worker unreachable at port ${workerPort}` };
    }
    if (!statusRes.ok) {
      return { text: formatTeamError(statusRes, `TeamBrain status unavailable (HTTP ${statusRes.status}).`) };
    }
    if (statusRes.json?.configured !== true) {
      return { text: formatTeamSetupHint(statusRes.json?.startUrl) };
    }

    const teams = Array.isArray(statusRes.json?.teams) ? (statusRes.json.teams as Array<Record<string, unknown>>) : [];
    const selectedId = typeof statusRes.json?.selectedTeamId === "string" ? statusRes.json.selectedTeamId : "";
    const activeTeam = (selectedId
      ? teams.find((team) => String(team.id ?? "").toLowerCase() === selectedId.toLowerCase())
      : undefined) ?? teams[0];
    if (!activeTeam || typeof activeTeam.id !== "string" || !activeTeam.id) {
      return { text: formatTeamSetupHint(statusRes.json?.startUrl) };
    }

    const teamName = typeof activeTeam.name === "string" && activeTeam.name.trim() ? activeTeam.name.trim() : activeTeam.id;

    if (sub === "board") {
      const boardRes = await workerTeamBrainRequest(
        workerPort,
        "GET",
        `/api/teambrain/board?team_id=${encodeURIComponent(activeTeam.id)}`,
        undefined,
        api.logger,
      );
      if (!boardRes) {
        return { text: `Claude-Mem worker unreachable at port ${workerPort}` };
      }
      if (!boardRes.ok) {
        return { text: formatTeamError(boardRes, `TeamBrain board unavailable (HTTP ${boardRes.status}).`) };
      }
      return { text: formatTeamBoardText(teamName, boardRes.json ?? {}) };
    }

    if (sub === "brief") {
      const project = rest || baseProjectName;
      const briefRes = await workerTeamBrainRequest(
        workerPort,
        "GET",
        `/api/teambrain/brief?project=${encodeURIComponent(project)}`,
        undefined,
        api.logger,
      );
      if (!briefRes) {
        return { text: `Claude-Mem worker unreachable at port ${workerPort}` };
      }
      if (!briefRes.ok) {
        return { text: formatTeamError(briefRes, `TeamBrain brief unavailable (HTTP ${briefRes.status}).`) };
      }
      return { text: briefRes.text.trim() || `TeamBrain (${teamName}) has nothing for ${project} right now.` };
    }

    const lines = [
      `TeamBrain: ${teamName}`,
      `Role: ${typeof activeTeam.role === "string" ? activeTeam.role : "member"}`,
      `Broadcasting: ${activeTeam.broadcasting === true ? "yes" : "no"}`,
    ];
    if (typeof activeTeam.seatsUsed === "number" && typeof activeTeam.seatLimit === "number") {
      lines.push(`Seats: ${activeTeam.seatsUsed}/${activeTeam.seatLimit}`);
    }
    const briefRes = await workerTeamBrainRequest(
      workerPort,
      "GET",
      `/api/teambrain/brief?project=${encodeURIComponent(baseProjectName)}`,
      undefined,
      api.logger,
    );
    if (briefRes?.ok && briefRes.text.trim()) {
      lines.push("", briefRes.text.trim());
    }
    return { text: lines.join("\n") };
  }

  api.registerCommand({
    name: "claude_mem_team",
    description: "Show TeamBrain status, brief, board, or search team memories",
    acceptsArgs: true,
    handler: handleTeamCommand,
  });

  api.registerCommand({
    name: "claude-mem-team",
    description: "Show TeamBrain status, brief, board, or search team memories",
    acceptsArgs: true,
    handler: handleTeamCommand,
  });

  api.registerCommand({
    name: "claude-mem-team-search",
    description: "Search TeamBrain shared memories across your team",
    acceptsArgs: true,
    handler: async (ctx) => runTeamSearch(ctx.args ?? ""),
  });

  api.logger.info(`[claude-mem] OpenClaw plugin loaded — v1.0.0 (worker: ${_workerHost}:${workerPort})`);
}
