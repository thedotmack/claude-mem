
import { readFileSync, existsSync, writeFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import { homedir, hostname } from 'os';
import { HOOK_TIMEOUTS, defaultSessionInitRequestTimeoutMs, getTimeout } from './hook-constants.js';
import { defaultLiveObserverHandoffTimeoutMs } from './live-observer-handoff.js';
import { parseEnv } from 'util';
import { DEFAULT_API_AGENT_LIMITS } from './api-agent-limits.js';
import { parseJsonWithBom, stripUtf8Bom, writeJsonFileAtomic } from './atomic-json.js';
import { isOpenRouterApiUrl } from './openrouter-base-url.js';
import { settingsTarget, withoutStaleRootCopies } from './settings-document.js';
import { expandHome } from './expand-home.js';
import { getDefaultServerPort, getDefaultWorkerPort, parseWorkerPortValue } from './install-port.js';

// A fresh settings.json seeds the Telegram default (see loadFromFile), and
// persisted values then win over DEFAULTS. So any install created after the
// Telegram notifier shipped (#2084) has that era's trigger list frozen on
// disk, and adding a type to the default list can never reach it — the new
// type would silently never notify. Rewrite the one exact legacy value to the
// current default; any other list is user-customized and is left untouched.
//
// This cannot distinguish a user who deliberately set exactly 'security_alert'
// from the seeded default — they read identically. Such a user is migrated and
// starts receiving `sensitive` notifications, which is the recoverable side of
// the trade: it is opt-out via this same key, whereas the alternative leaves
// the feature dead on arrival for every pre-existing install.
const LEGACY_TELEGRAM_TRIGGER_TYPES = 'security_alert';

/** Pinned workers.dev hub from the Cloudflare SyncHub era. */
const LEGACY_CLOUD_SYNC_HUB_HOST = 'sync-hub.black-pond-afbb.workers.dev';
/**
 * Production cmem-sync Supabase function, which Connect handed out for a few
 * hours after the Supabase cutover. Supabase's Cloudflare WAF blocks plain
 * memory pushes there; the sync.cmem.ai proxy gzips them through.
 */
const DIRECT_SUPABASE_CLOUD_SYNC_HUB_HOST = 'ziczmqtpmaxbornfghye.supabase.co';
/** Canonical Pro hub after the Fly cutover. */
export const CANONICAL_CLOUD_SYNC_HUB_URL = 'https://sync.cmem.ai';

// OpenRouter retires `:free` model ids on its own schedule, and the same seeding
// (every default written on first load, persisted values winning over
// DEFAULTS) freezes the shipped OpenRouter default on disk. When that id is
// retired, every observer call 404s and nothing is remembered — the
// xiaomi/mimo-v2-flash:free outage (#3659). Rewrite a retired shipped default
// to the current one, but only for a tuple that talks to openrouter.ai (blank
// or openrouter.ai base URL): a custom OpenAI-compatible endpoint or the cmem
// gateway serves its own model ids, and any other value is a deliberate
// choice. Add the next retired shipped default here.
const RETIRED_OPENROUTER_DEFAULT_MODELS: ReadonlySet<string> = new Set([
  'xiaomi/mimo-v2-flash:free',
  // OpenRouter lists no endpoint for it any more: every observer call 404s (#7179).
  'cohere/north-mini-code:free',
  // Its endpoint list emptied around 2026-12-16 (#7440).
  'meta/muse-ember-1.1:free',
]);

/**
 * Every SettingsDefaults key is declared `string`, because that is how every
 * writer seeds it and how every gate reads it. settings.json is hand-editable,
 * so a switch can also be written as an unquoted JSON boolean.
 *
 * Render a JSON boolean as the string the key declares so both spellings mean
 * the same thing to every consumer. Numbers are deliberately left alone: the
 * deadline migrations treat a hand-written number as the user choosing it, and
 * anything else is passed through untouched so this never rewrites a value it
 * does not understand.
 *
 * Exported for the auto-updater, which reads its own keys from the parsed
 * document the same way (src/services/auto-update/auto-update-check.ts
 * readAutoUpdateSettings).
 */
export function coercePersistedSettingValue(value: unknown): unknown {
  return typeof value === 'boolean' ? String(value) : value;
}

/** Comma-separated settings whose readers expect text. The other list settings take a JSON list themselves. */
const COMMA_SEPARATED_SETTINGS: ReadonlySet<keyof SettingsDefaults> = new Set<keyof SettingsDefaults>([
  'CLAUDE_MEM_ALLOWED_ORIGINS',
  'CLAUDE_MEM_SKIP_AGENT_TYPES',
  'CLAUDE_MEM_REDACT_DISABLED_BUILTINS',
  'CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES',
  'CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS',
  'CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES',
  'CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS',
  'CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES',
  'CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS',
  'CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS',
  'CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES',
  'CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS',
  'CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS',
  'CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS',
  'CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES',
  'CLAUDE_MEM_WIRE_GATEWAY_ALLOW_IPS',
]);

/**
 * A list saved as a JSON list (`["a", "b"]`), as the text its readers split.
 * CLAUDE_MEM_SKIP_BASH_PATTERNS is one regular expression, so its entries
 * become alternatives.
 */
function listSettingAsText(key: keyof SettingsDefaults, value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  if (COMMA_SEPARATED_SETTINGS.has(key)) return value.join(',');
  if (key !== 'CLAUDE_MEM_SKIP_BASH_PATTERNS') return value;
  const patterns = value.filter(entry => typeof entry === 'string' && entry.trim());
  return patterns.map(pattern => `(?:${pattern.trim()})`).join('|');
}

// Model policy: claude-mem never pins a dated Claude model id. Defaults use
// Claude Code's aliases (`haiku`, `sonnet`, `opus`), which resolve to the
// newest model of that tier, because each new Anthropic release is cheaper or
// better at the same price. Older installs had `claude-haiku-4-5-20251001`
// written into settings.json by the default or the installer; rewrite exactly
// those shipped ids to the alias. Before Haiku, the shipped default was
// `claude-sonnet-4-5` (until b81281fd6) and then `claude-sonnet-4-6` (until
// 9e2973059); the API now rejects both, so every observer call failed with
// model_unavailable (#6927). Those move to the Sonnet alias, keeping the tier
// the install had. A gateway install is left alone, since a custom
// endpoint serves its own model names: either the saved auth method says gateway,
// or the claude-mem .env next to settings.json sets ANTHROPIC_BASE_URL (how the
// installer detects one; such installs often never save the auth method).
const PINNED_SHIPPED_HAIKU_MODELS: ReadonlySet<string> = new Set([
  'claude-haiku-4-5-20251001',
  'claude-haiku-4-5',
]);
const PINNED_SHIPPED_SONNET_MODELS: ReadonlySet<string> = new Set([
  'claude-sonnet-4-5',
  'claude-sonnet-4-6',
]);

function envFileSetsAnthropicBaseUrl(settingsPath: string): boolean {
  const envFile = process.env.CLAUDE_MEM_ENV_FILE ?? join(dirname(settingsPath), '.env');
  try {
    if (!existsSync(envFile)) return false;
    // Parse it the way the worker does (EnvManager's parseEnvFile), so this sees
    // exactly the base URL the worker will use: BOM stripped, empty means unset.
    const parsed = parseEnv(stripUtf8Bom(readFileSync(envFile, 'utf-8'))) as Record<string, string>;
    return Boolean(parsed.ANTHROPIC_BASE_URL);
  } catch {
    return true;  // unreadable: assume a gateway and leave the model alone
  }
}

/** The alias a shipped pinned Claude model moves to, or null to leave the model alone. */
function aliasForPinnedShippedModel(flatSettings: Record<string, any>, settingsPath: string): 'haiku' | 'sonnet' | null {
  const model = flatSettings.CLAUDE_MEM_MODEL;
  if (typeof model !== 'string') return null;
  const trimmed = model.trim();
  const alias = PINNED_SHIPPED_HAIKU_MODELS.has(trimmed) ? 'haiku'
    : PINNED_SHIPPED_SONNET_MODELS.has(trimmed) ? 'sonnet'
    : null;
  if (alias === null) return null;
  const authMethod = typeof flatSettings.CLAUDE_MEM_CLAUDE_AUTH_METHOD === 'string'
    ? flatSettings.CLAUDE_MEM_CLAUDE_AUTH_METHOD.trim()
    : '';
  return authMethod !== 'gateway' && !envFileSetsAnthropicBaseUrl(settingsPath) ? alias : null;
}

function hasRetiredOpenRouterDefault(flatSettings: Record<string, any>): boolean {
  const model = flatSettings.CLAUDE_MEM_OPENROUTER_MODEL;
  if (typeof model !== 'string' || !RETIRED_OPENROUTER_DEFAULT_MODELS.has(model.trim())) {
    return false;
  }
  const baseUrl = typeof flatSettings.CLAUDE_MEM_OPENROUTER_BASE_URL === 'string'
    ? flatSettings.CLAUDE_MEM_OPENROUTER_BASE_URL.trim()
    : '';
  return baseUrl === '' || isOpenRouterApiUrl(baseUrl);
}

/**
 * Per-attempt deadline for one observer LLM request, in ms (retry.ts), shared
 * by every non-streamed request (Gemini, Codex, the cmem.ai gateway, and an
 * OpenAI-compatible endpoint that refuses streaming). Streamed OpenRouter and
 * OpenAI-compatible requests are bounded by liveness instead: a 90s idle
 * timeout and a 300s cap (streamed-chat-completion.ts).
 *
 * A deadline exists to catch a hung request, not to cut off a slow one. The
 * gateway's normal latency runs p90 40–72s and p99 ~100–140s by day, so the old
 * 30s abandoned ~20% of served requests — output discarded while the gateway,
 * which does not stop upstream work when a client disconnects, can still
 * complete and bill it. 180s clears the worst observed daily p99 with margin,
 * stays below the gateway's own 240s request timeout, and matches the 3 minutes
 * the Claude provider already waits before calling an observer response stalled.
 */
export const DEFAULT_LLM_TIMEOUT_MS = 180_000;

/**
 * A shipped default that changed after installs had seeded the old one: two
 * per-request deadlines (below), the image capture switch, the observer
 * generation budget and the Windows hook handoff timeout. Every settings.json
 * seeded while 30000 was the default holds it on disk, and persisted values
 * win over DEFAULTS, so a raise could
 * never reach those installs. The move rewrites the exact string the seeders
 * wrote; any other value, including a hand-written number, is a deliberate
 * choice and is left untouched.
 *
 * It runs once per settings file and key (see the marker below), so a "30000"
 * the user sets afterwards is kept. The first run, like the Telegram migration,
 * cannot tell a deliberately kept "30000" from the seeded one. The trade favors
 * the recoverable side: a deadline that is too long only delays noticing a hung
 * request, one that is too short discards work that may be paid for, and any
 * other value (or the env var) keeps a short one.
 */
interface ChangedShippedDefault {
  key:
    | 'CLAUDE_MEM_LLM_TIMEOUT_MS'
    | 'CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS'
    | 'CLAUDE_MEM_MEDIA_CAPTURE_ENABLED'
    | 'CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS'
    | 'CLAUDE_MEM_REDACT_ENABLED'
    | 'CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS';
  /** The exact string the seeders wrote while it was the default. */
  legacy: string;
  /** Names this key's marker, so each move gets its own one chance. */
  markerTag: string;
  /** Printed after both values in the log line ('ms' for deadlines). */
  unit: string;
  /**
   * Use the new default only once settings.json holds it. A read-only load or
   * a failed rewrite then keeps the old value, so the file always says what
   * the worker does. Required for a switch a user must be able to keep off
   * by editing the file, such as image capture.
   */
  applyOnlyWhenSaved: boolean;
}

const CHANGED_SHIPPED_DEFAULTS: readonly ChangedShippedDefault[] = [
  // Seeded from #4125 (13.25.2) until #4278.
  { key: 'CLAUDE_MEM_LLM_TIMEOUT_MS', legacy: '30000', markerTag: 'llm-timeout-migrated-v1', unit: 'ms', applyOnlyWhenSaved: false },
  // Seeded from #4136 until the field pass got the same deadline.
  { key: 'CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS', legacy: '30000', markerTag: 'field-optimize-timeout-migrated-v1', unit: 'ms', applyOnlyWhenSaved: false },
  // Seeded 'false' from #4341 (image capture, off) until capture became on by
  // default. No viewer switch existed before then, so a saved 'false' is almost
  // always the seeded value. A 'false' typed by hand reads the same and moves
  // too; typing it changed nothing while 'false' was the default. After this
  // one move, a 'false' saved by the "Keep images" switch or by hand stays.
  { key: 'CLAUDE_MEM_MEDIA_CAPTURE_ENABLED', legacy: 'false', markerTag: 'media-capture-default-on-v1', unit: '', applyOnlyWhenSaved: true },
  // Seeded '400000' from #3800 until the default came down to 100000 (#5023):
  // an observer turn measured about 100K tokens at 400000 and about 26K at
  // 100000. Any other saved value is a deliberate choice and stays. A budget
  // too long only costs tokens, so a failed rewrite may use the new default in
  // memory, like the deadlines.
  { key: 'CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS', legacy: '400000', markerTag: 'observer-max-conversation-chars-v1', unit: ' chars', applyOnlyWhenSaved: false },
  // Seeded 'false' until secret redaction became on by default. Turning off a
  // switch that was already off changed nothing, so a saved 'false' is almost
  // always the seeded value and moves to 'true' once. After this one move, a
  // 'false' saved by the "Redact sensitive text" switch or by hand stays. A
  // read-only load or a failed rewrite keeps the saved 'false', so the file
  // always says what the worker does.
  { key: 'CLAUDE_MEM_REDACT_ENABLED', legacy: 'false', markerTag: 'redaction-default-on-v1', unit: '', applyOnlyWhenSaved: true },
  // Seeded '250' until Windows hook start-up needed the longer default. POSIX
  // keeps 250, so the loop skips this entry where the default did not change.
  { key: 'CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS', legacy: '250', markerTag: 'hook-handoff-timeout-windows-v1', unit: 'ms', applyOnlyWhenSaved: false },
];

// Present ⇔ this settings file has had its one chance at the move for that key.
// It is the marker-file shape of ProcessManager's `.cwd-remap-applied-v1`, kept
// next to the settings file and named after it. It is written once the file
// holds a value the move leaves alone: after a saved rewrite, or when there was
// nothing to move. It is never written after a failed rewrite, so a read-only
// settings.json keeps getting the new default in memory.
function migrationMarkerPath(settingsPath: string, markerTag: string): string {
  return join(dirname(settingsPath), `.${basename(settingsPath)}.${markerTag}`);
}

function markSettingsMigrationDone(settingsPath: string, markerTag: string): void {
  try {
    writeFileSync(migrationMarkerPath(settingsPath, markerTag), new Date().toISOString(), {
      encoding: 'utf-8',
      mode: 0o600,
    });
  } catch {
    // Nothing is lost: without the marker the next load checks again, and a
    // file that no longer holds "30000" is left alone either way.
  }
}

// Moves whose rewrite already failed in this process, per key and settings
// file. A read-only settings.json (a symlink into the Nix store) fails on every
// load, and every observer request loads settings (retry.ts), so the failure is
// said once.
const settingsMigrationFailuresReported = new Set<string>();
const SEARCH_BY_MEANING_MIGRATION = 'search-by-meaning-migrated-v1';
const SEARCH_DISTANCE_MIGRATION = 'search-cosine-distance-migrated-v1';
const warnedRemoteChromaTargets = new Set<string>();

function warnRemoteChromaUnsupportedOnce(
  target: string,
  warn: (...args: unknown[]) => void = console.warn,
): void {
  if (warnedRemoteChromaTargets.has(target)) return;
  warnedRemoteChromaTargets.add(target);
  warn(
    `[SETTINGS] CLAUDE_MEM_CHROMA_MODE=remote is no longer supported; search by meaning is disabled (${target}). Set CLAUDE_MEM_SEARCH_BY_MEANING=true to use the local in-process index instead.`,
  );
}

function migratedCloudSyncHubUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const hostname = new URL(trimmed).hostname;
    if (hostname === LEGACY_CLOUD_SYNC_HUB_HOST || hostname === DIRECT_SUPABASE_CLOUD_SYNC_HUB_HOST) {
      return CANONICAL_CLOUD_SYNC_HUB_URL;
    }
  } catch {
    return null;
  }
  return null;
}

export interface SettingsDefaults {
  CLAUDE_MEM_SKILLS_DISABLED: string;
  CLAUDE_MEM_HOOKS_MODULE_DISABLED: string;
  CLAUDE_MEM_LAUNCHER: string;
  CLAUDE_MEM_MEMORY_SEARCH_HOOK_ENABLED: string;
  CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED: string;
  CLAUDE_MEM_MEMORY_WATCH_ROOTS: string;
  CLAUDE_MEM_MODEL: string;
  CLAUDE_MEM_CONTEXT_OBSERVATIONS: string;
  CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: string;
  CLAUDE_MEM_CONTEXT_PROJECTS: string;
  CLAUDE_MEM_WORKER_PORT: string;
  CLAUDE_MEM_WORKER_HOST: string;
  CLAUDE_MEM_WORKER_URL: string;
  CLAUDE_MEM_WORKER_INGEST_TOKEN: string;
  CLAUDE_MEM_WORKER_INGEST_MAX_BYTES: string;
  CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: string;
  CLAUDE_MEM_ALLOWED_ORIGINS: string;
  CLAUDE_MEM_PUBLIC_URL: string;
  CLAUDE_MEM_API_TIMEOUT_MS: string;
  CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS: string;
  CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS: string;
  CLAUDE_MEM_IDLE_EXIT_SEC: string;  // Worker idle-exit window in seconds; '0' (default) = never idle-exit.
  CLAUDE_MEM_SKIP_TOOLS: string;
  CLAUDE_MEM_SKIP_BASH_PATTERNS: string;
  CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT: string;  // 'true' = skip a shell command only when every part of it matches CLAUDE_MEM_SKIP_BASH_PATTERNS
  CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS: string;  // #2736 — skip ALL subagent observations (agent id AND agent type present)
  CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT: string;       // Opt-in: skip startup memory and semantic context injection on spawned subagent sessions
  CLAUDE_MEM_SKIP_AGENT_TYPES: string;            // #2736 — comma-separated subagent agent_type values to skip (e.g. workflow-subagent,Explore)
  CLAUDE_MEM_CAPTURE_ADVISOR_CALLS: string;       // #3165 — record Claude Code `advisor` tool calls (advice text) at Stop
  CLAUDE_MEM_DELIVERABLES_ENABLED: string;        // Stop hook copies the turn's deliverables into ~/.claude-mem/deliverables/<project>/ and My Work links them
  CLAUDE_MEM_PROVIDER: string;
  CLAUDE_MEM_PROVIDER_BY_SOURCE: string;          // JSON object mapping a platform source to a provider, e.g. {"codex":"codex"}; empty = off, global provider for every source
  CLAUDE_MEM_OBSERVER_ENABLED: string;
  /** 'session' bills each observed session to its own CLAUDE_CONFIG_DIR account; '' keeps one worker-wide account. */
  CLAUDE_MEM_OBSERVER_ACCOUNT: string;
  CLAUDE_MEM_REPO_RECALL_PAUSED: string;
  CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS: string;
  CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: string;
  CLAUDE_MEM_MEDIA_INFERENCE_ENABLED: string;
  CLAUDE_MEM_CODEX_MODEL: string;
  CLAUDE_MEM_CODEX_PATH: string;
  CLAUDE_MEM_CODEX_REASONING_EFFORT: string;
  CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS: string;
  CLAUDE_MEM_CODEX_FIELD_CONDENSE_BACKLOG: string;
  CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE: string;
  CLAUDE_MEM_CLAUDE_OBSERVATION_BATCH_SIZE: string;
  CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS: string;
  CLAUDE_MEM_CLAUDE_AUTH_METHOD: string;  
  CLAUDE_MEM_GEMINI_API_KEY: string;
  CLAUDE_MEM_GEMINI_API_KEYS: string;
  CLAUDE_MEM_GEMINI_MODEL: string;
  CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED: string;
  CLAUDE_MEM_OPENROUTER_API_KEY: string;
  CLAUDE_MEM_OPENROUTER_API_KEYS: string;
  CLAUDE_MEM_OPENROUTER_MODEL: string;
  CLAUDE_MEM_OPENROUTER_BASE_URL: string;
  CLAUDE_MEM_OPENROUTER_TEMPERATURE: string;
  CLAUDE_MEM_OPENROUTER_SITE_URL: string;
  CLAUDE_MEM_OPENROUTER_APP_NAME: string;
  CLAUDE_MEM_OPENROUTER_EXTRA_BODY: string;
  CLAUDE_MEM_OPENROUTER_REASONING_EFFORT: string;
  CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE: string;
  CLAUDE_MEM_OPENAI_COMPAT_PRESET: string;
  CLAUDE_MEM_OPENAI_COMPAT_API_KEY: string;
  CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: string;
  CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: string;
  CLAUDE_MEM_OPENAI_COMPAT_MODEL: string;
  CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL: string;
  CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION: string;
  CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST: string;
  // JSON provider id → { baseUrl, modelMap?, keyIndexes? }; file/env only; '' = off.
  CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS: string;
  CLAUDE_MEM_OPENAI_COMPAT_REASONING: string;
  CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT: string;
  CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY: string;
  CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE: string;
  // Opt-in pre-work failover for openai-compatible (file/env only; '' = off).
  CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS: string;
  CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PRESET: string;
  CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL: string;
  CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL: string;
  CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY: string;
  CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS: string;
  // Declarative named profiles registry and role selectors (file/env only; '' = off).
  CLAUDE_MEM_OPENAI_COMPAT_PROFILES: string;
  CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: string;
  CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: string;
  // Quota fallback. Both empty (the default) = off: dispatch is unchanged.
  CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER: string;
  CLAUDE_MEM_QUOTA_FALLBACK_MODEL: string;
  CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD: string;
  CLAUDE_MEM_QUOTA_ALLOW_EXTRA_USAGE: string;
  // Quota guard: per-window utilization (0–1) at which a subscription observer stops (#4230).
  CLAUDE_MEM_QUOTA_THRESHOLD_FIVE_HOUR: string;
  CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY: string;
  CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_OPUS: string;
  CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_SONNET: string;
  CLAUDE_MEM_QUOTA_THRESHOLD_OVERAGE: string;
  CLAUDE_MEM_DATA_DIR: string;
  CLAUDE_MEM_LOG_LEVEL: string;
  CLAUDE_CODE_PATH: string;
  /** #2753 — override the effective CLAUDE_CONFIG_DIR for the keychain lookup + SDK subprocess env only. Empty = fall through to process.env.CLAUDE_CONFIG_DIR / default. Never touches the worker's own MARKETPLACE_ROOT/paths. */
  CLAUDE_MEM_CLAUDE_CONFIG_DIR: string;
  /** #4689 — transcript-only CLAUDE_CONFIG_DIR for the spawned SDK subprocess (keeps internal session transcripts out of ~/.claude/projects). Credentials stay on the default profile; only honored when CLAUDE_MEM_CLAUDE_CONFIG_DIR is empty. Empty = transcripts follow the credential profile dir. */
  CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR: string;
  CLAUDE_MEM_MODE: string;
  CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS: string;
  CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS: string;
  CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES: string;
  CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS: string;
  CLAUDE_MEM_CONTEXT_FULL_COUNT: string;
  CLAUDE_MEM_CONTEXT_FULL_FIELD: string;
  CLAUDE_MEM_CONTEXT_SESSION_COUNT: string;
  CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY: string;
  CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE: string;
  CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY: string;
  CLAUDE_MEM_BRANCH_SCOPED_MEMORY: string;  // 'true' (default) = startup memory and search leave out memories made on other live git branches
  CLAUDE_MEM_REINFORCE_ALPHA: string;
  CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT: string;
  CLAUDE_MEM_WELCOME_HINT_ENABLED: string;
  CLAUDE_MEM_WORK_STATE_ENABLED: string;
  CLAUDE_MEM_WORK_STATE_BATCH_ENABLED: string;  // 'true' = advertise the grouped `items` form of work_state_write
  CLAUDE_MEM_COMPACTION_NOTE_ENABLED: string;  // opt-in: quote this thread's prompts above the timeline after a compaction
  CLAUDE_MEM_ENRICH_ALL_TOOLS: string;  // 'true' = extend error enrichment to third-party OpenCode tools
  CLAUDE_MEM_AUTO_CLEAR_ENABLED: string;
  CLAUDE_MEM_AUTO_CLEAR_PERCENT: string;
  CLAUDE_MEM_ENDLESS_MODE_ENABLED: string;
  CLAUDE_MEM_FILE_READ_GATE_ENABLED: string;
  CLAUDE_MEM_PRE_TOOL_GUARD: string;
  CLAUDE_MEM_PRE_TOOL_GUARD_TIMEOUT_MS: string;
  CLAUDE_MEM_LINE_ANCHORS_ENABLED: string;
  CLAUDE_MEM_PI_TOOL_HINT_ENABLED: string;
  CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: string;
  CLAUDE_MEM_FOLDER_USE_LOCAL_MD: string;  
  CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED: string;
  CLAUDE_MEM_TRANSCRIPTS_ENABLED: string;  
  CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH: string;  
  CLAUDE_MEM_CODEX_TRANSCRIPT_INGESTION: string;
  CLAUDE_MEM_CODEX_SUBAGENT_INGESTION: string;
  CLAUDE_MEM_MAX_CONCURRENT_AGENTS: string;  
  CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS: string;
  CLAUDE_MEM_OBSERVER_THINKING: string;  // Observer thinking param: 'disabled' | 'adaptive' | 'enabled[:budget]' | 'omit' (#4732)
  CLAUDE_MEM_OBSERVER_EFFORT: string;  // Claude observer effort: CLAUDE_EFFORTS; '' sends none (#8040)
  CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW: string;  // Observer model context window in tokens; '' = resolve automatically
  CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS: string;  // Output-token cap on every HTTP observer request (OpenRouter, custom, gateway, Gemini)
  CLAUDE_MEM_OBSERVE_BARE_PROMPTS: string;  // 'true' sends a user prompt to the observer on its own; default 'false' carries it on the next tool event
  CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD: string;
  CLAUDE_MEM_REDACT_ENABLED: string;
  CLAUDE_MEM_REDACT_DISABLED_BUILTINS: string;
  CLAUDE_MEM_REDACT_CUSTOM_PATTERNS: string;
  CLAUDE_MEM_REDACT_LOG_MATCHES: string;
  CLAUDE_MEM_REDACT_GENERIC_ENABLED: string;
  CLAUDE_MEM_EXCLUDED_PROJECTS: string;
  CLAUDE_MEM_PROJECT_ENVIRONMENTS: string;
  CLAUDE_MEM_FOLDER_MD_EXCLUDE: string;
  CLAUDE_MEM_FOLDER_MD_PROJECTS: string;
  CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST: string;
  CLAUDE_MEM_SEMANTIC_INJECT: string;        
  CLAUDE_MEM_SEMANTIC_INJECT_LIMIT: string;  
  CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION: string;
  CLAUDE_MEM_SEMANTIC_INJECT_FORMAT: string;
  CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL: string;
  CLAUDE_MEM_SEMANTIC_INJECT_MIN_SCORE: string;
  CLAUDE_MEM_SEARCH_RERANK_ENABLED: string;
  CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES: string;
  CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS: string;
  CLAUDE_MEM_RULES_INJECT_MODE: string;
  CLAUDE_MEM_RULES_STATIC_MAX_CHARS: string;
  CLAUDE_MEM_TOP_OF_MIND: string;
  CLAUDE_MEM_TOP_OF_MIND_LAYER3: string;
  CLAUDE_MEM_TIER_ROUTING_ENABLED: string;
  CLAUDE_MEM_TIER_SIMPLE_MODEL: string;
  CLAUDE_MEM_TIER_SUMMARY_MODEL: string;
  CLAUDE_MEM_TIER_FAST_MODEL: string;        // #2289 — resolved by $TIER:fast in CLAUDE_MEM_MODEL
  CLAUDE_MEM_TIER_SMART_MODEL: string;       // #2289 — resolved by $TIER:smart in CLAUDE_MEM_MODEL
  CLAUDE_MEM_SERVER_VECTOR_SEARCH: string;       // server search by meaning: 'auto', 'true' or 'false'
  CLAUDE_MEM_EMBEDDING_BACKFILL_THREADS: string; // hosted server only: CPU threads for embedding stored rows; '' = half, 0 = all
  CLAUDE_MEM_EMBEDDING_PROCESS_NICE: string;     // niceness for local embedding host (non-Windows, needs `nice`); 0 = off, 0-19
  CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO: string; // local backfill sleeps embed-time x ratio after each batch; 0 = off, 0-10
  CLAUDE_MEM_EMBEDDING_MAX_THREADS: string;      // local embedding host intra-op thread cap; '' = half cores, 0 = uncapped
  CLAUDE_MEM_WORKER_EMBEDDING_MODEL: string;     // local worker's search model; '' = granite-embedding-97m-multilingual-r2
  CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS: string;    // local worker's shorter vector width, where the model supports it; '' = full width
  CLAUDE_MEM_EMBEDDING_MODEL: string;            // in-process embedding model for server search by meaning
  CLAUDE_MEM_SEARCH_RECENCY_DAYS: string;        // Implicit 90-day recency window on date-less semantic searches (#4770); 0 = no window
  CLAUDE_MEM_SEARCH_MAX_DISTANCE: string;
  CLAUDE_MEM_SEARCH_BY_MEANING: string;
  CLAUDE_MEM_SEARCH_HYBRID_FUSION: string;   // false = relevance order ranks by meaning alone, no keyword vote (#7538)
  // Worker-native cloud sync. Active ⇔ TOKEN, USER_ID, and HUB_URL are all
  // non-empty — there is no separate enabled flag. HUB_URL points at the
  // two-lane sync hub (services/sync-hub); while it is empty, sync is OFF
  // entirely (the old per-kind cmem.ai lane was deleted in the hub cutover).
  CLAUDE_MEM_CLOUD_SYNC_TOKEN: string;
  CLAUDE_MEM_CLOUD_SYNC_USER_ID: string;
  CLAUDE_MEM_CLOUD_SYNC_HUB_URL: string;
  CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: string;
  CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: string;
  CLAUDE_MEM_CLOUD_SYNC_WS: string;    // live updates via Supabase Realtime — 'false' disables live updates (HTTP polling only)
  CLAUDE_MEM_CLOUD_SYNC_KEEP_PULLING: string;    // 'true' keeps pulling with no local session (cloud viewer replica)
  // Content flush knobs. 200-op pages + 30s timeout hit hub projection_busy
  // (#3618). Defaults: 40 ops / 90s (hub projection lease).
  CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE: string;
  CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS: string;
  CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH: string;
  CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID: string;
  // TeamBrain, written by `npx claude-mem teambrain join`. TeamBrain is ON ⇔
  // TEAMBRAIN_URL is non-empty; its calls authenticate with the cloud sync
  // token and user id above, so it needs no credential of its own.
  CLAUDE_MEM_TEAMBRAIN_URL: string;
  CLAUDE_MEM_TEAMBRAIN_TEAM_ID: string;
  CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE: string;
  CLAUDE_MEM_LLM_TIMEOUT_MS: string;
  CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS: string;
  CLAUDE_MEM_FIELD_CONDENSE_ENABLED: string;
  CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED: string;   // 'false' stops keeping each turn's words on this device (Layer 3 transcripts)
  CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED: string;    // 'false' disables local gzip storage of transcript events, including tool inputs and results
  CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED: string; // 'false' skips the per-turn conversation-signal observer call (TITANS)
  CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS: string;
  CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS: string;
  CLAUDE_MEM_LLM_STREAM_IDLE_TIMEOUT_MS: string;
  CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS: string;
  // Local API token (#5141), for hosts with more than one OS user. EMPTY = OFF:
  // nothing changes. Set, the worker API and the MCP HTTP transport refuse a
  // request that does not carry it (X-Claude-Mem-Token or Authorization:
  // Bearer), except GET /api/health and the MCP /health. The viewer opens as
  // /?token=... File-only: HTTP cannot write it and the environment does not
  // switch it. Read once at boot; restart to change. Mint with:
  //   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  CLAUDE_MEM_LOCAL_API_TOKEN: string;
  CLAUDE_MEM_LOCAL_MIRROR_ENABLED: string;
  CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED: string;
  // The one non-loopback worker that may receive that token (#6390). EMPTY = none,
  // so the token stays on loopback and nothing changes. It must equal
  // CLAUDE_MEM_WORKER_HOST exactly, or no client sends the token: a token that
  // settings.json holds for one worker must never reach a host the user did not
  // name. File-only, like the token it accompanies.
  CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST: string;
  // claude-mem sign-in funnel state, written by the installer's browser-login
  // step (install.ts promptBrowserLogin/completeTrialPairing). Declared here so
  // loadFromFile round-trips them instead of dropping unknown keys.
  CLAUDE_MEM_PRO_TRIAL_EMAIL: string;
  CLAUDE_MEM_PRO_TRIAL_AT: string;
  CLAUDE_MEM_PRO_TRIAL_STATE: string;
  CLAUDE_MEM_PRO_TRIAL_ENDS_AT: string;
  // The installer's optional email opt-in (install.ts promptEmailOptIn).
  // Declared so loadFromFile round-trips them: a dropped email would re-ask
  // and POST the waitlist again.
  CLAUDE_MEM_ONLINE_SIGNUP_EMAIL: string;
  CLAUDE_MEM_ONLINE_SIGNUP_NOTE: string;
  CLAUDE_MEM_ONLINE_SIGNUP_AT: string;
  CLAUDE_MEM_ONLINE_SIGNUP_SENT: string;
  CLAUDE_MEM_CLAUDE_AUTO_MEMORY_DISABLED: string;
  CLAUDE_MEM_PRO_PLAN: string;
  CLAUDE_MEM_PRO_FALLBACK_AT: string;
  // The gateway's own words for the rejection that set CLAUDE_MEM_PRO_FALLBACK_AT,
  // written and cleared with it, so the session-start notice relays them.
  CLAUDE_MEM_PRO_FALLBACK_MESSAGE: string;
  CLAUDE_MEM_PRO_FALLBACK_ACTION: string;
  CLAUDE_MEM_PRO_FALLBACK_URL: string;
  // One-shot memory credentials delivered by browser pairing. These staging
  // fields keep the key recoverable until the user chooses a provider; when
  // claude-mem is selected the installer atomically moves them into the
  // generic OpenRouter fields and clears the staging copy.
  CLAUDE_MEM_PRO_MEMORY_KEY: string;
  CLAUDE_MEM_PRO_MEMORY_BASE_URL: string;
  CLAUDE_MEM_PRO_MEMORY_MODEL: string;
  CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH: string;
  CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN: string;
  CLAUDE_MEM_WORK_VIEW_SHARED_STATE: string;
  CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER: string;
  CLAUDE_MEM_WORK_VIEW_COPY_MODEL: string;
  CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER: string;
  CLAUDE_MEM_DREX_API_KEY: string;
  CLAUDE_MEM_DREX_MODEL: string;
  CLAUDE_MEM_DREX_BASE_URL: string;
  CLAUDE_MEM_DECISION_PROVIDER: string;
  CLAUDE_MEM_DECISION_API_KEY: string;
  CLAUDE_MEM_DECISION_MODEL: string;
  CLAUDE_MEM_DECISION_BASE_URL: string;
  CLAUDE_MEM_DECISION_TIMEOUT_MS: string;
  CLAUDE_MEM_SANITIZE_PAYLOADS: string;
  CLAUDE_MEM_WRITE_TRIAGE_RULES: string;
  CLAUDE_MEM_WRITE_TRIAGE_MODEL: string;
  CLAUDE_MEM_WRITE_TRIAGE_THRESHOLD: string;
  CLAUDE_MEM_MEMORY_SUPERSEDE: string;
  CLAUDE_MEM_MEMORY_SUPERSEDE_THRESHOLD: string;
  CLAUDE_MEM_MEMORY_SUPERSEDE_MAX_CANDIDATES: string;
  CLAUDE_MEM_WORK_VIEW_AGENT: string;
  CLAUDE_MEM_WORK_VIEW_CLAUDE_MODEL: string;
  CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT: string;
  CLAUDE_MEM_WORK_VIEW_CODEX_MODEL: string;
  CLAUDE_MEM_WORK_VIEW_GEMINI_MODEL: string;
  CLAUDE_MEM_WORK_VIEW_OPENCODE_MODEL: string;
  CLAUDE_MEM_WORK_VIEW_API_MODEL: string;
  CLAUDE_MEM_WORK_VIEW_API_TIMEOUT_MS: string;
  CLAUDE_MEM_WORK_VIEW_MAX_OUTPUT_TOKENS: string;
  CLAUDE_MEM_WORK_VIEW_REVIEW_BATCH: string;
  CLAUDE_MEM_CORPUS_AGENT: string;
  CLAUDE_MEM_API_AGENT_EXTRA_BODY: string;
  CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE: string;
  // Automatic local DB snapshots (BackupManager). Opt-in via ENABLED.
  CLAUDE_MEM_BACKUP_ENABLED: string;
  CLAUDE_MEM_BACKUP_INTERVAL_HOURS: string;
  CLAUDE_MEM_BACKUP_RETAIN_COUNT: string;
  CLAUDE_MEM_TELEGRAM_ENABLED: string;
  CLAUDE_MEM_TELEGRAM_BOT_TOKEN: string;
  CLAUDE_MEM_TELEGRAM_CHAT_ID: string;
  CLAUDE_MEM_TELEGRAM_WRAPUPS_ENABLED: string;
  CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED: string;
  CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES: string;
  CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES: string;
  CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS: string;
  CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED: string;
  CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS: string;
  CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES: string;
  CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS: string;
  CLAUDE_MEM_GROK_BOT_WEBHOOK_URL: string;
  CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET: string;
  CLAUDE_MEM_NOTION_ENABLED: string;
  CLAUDE_MEM_NOTION_TOKEN: string;
  CLAUDE_MEM_NOTION_DATABASE_ID: string;
  CLAUDE_MEM_NOTION_AUTO_CREATE_PROPERTIES: string;
  CLAUDE_MEM_HINDSIGHT_ENABLED: string;
  CLAUDE_MEM_HINDSIGHT_URL: string;
  CLAUDE_MEM_HINDSIGHT_API_KEY: string;
  CLAUDE_MEM_HINDSIGHT_BANK_ID: string;
  CLAUDE_MEM_GBRAIN_ENABLED: string;
  CLAUDE_MEM_GBRAIN_BIN: string;
  CLAUDE_MEM_GBRAIN_SLUG_PREFIX: string;
  CLAUDE_MEM_PERSONAL_AI_DIR: string;
  CLAUDE_MEM_GROK_BOT_INJECT_ENABLED: string;
  CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS: string;
  CLAUDE_MEM_GROK_BOT_INJECT_TIER: string;
  CLAUDE_MEM_GROK_BOT_INJECT_WINDOW: string;
  CLAUDE_MEM_GROK_BOT_INJECT_FALLBACK: string;
  CLAUDE_MEM_GROK_BOT_INJECT_PLATFORM_SOURCE: string;
  CLAUDE_MEM_GROK_BOT_INJECT_PROJECTS_BY_AGENT: string;
  CLAUDE_MEM_GROK_BOT_INJECT_MAX_LINE_CHARS: string;
  CLAUDE_MEM_GROK_BOT_INJECT_DEBOUNCE_MS: string;
  CLAUDE_MEM_GROK_BOT_INJECT_STANDING_LINE: string;
  // CCS Align (Worker Watch seat, Phase 0 breathing slice). Seat-owned middle
  // cache under ~/.claude-mem/ccs-align/<viewerId>/; pull-only, never a second
  // writer on LFG/Orifice logs. See plans/2026-09-09-ccs-align.md.
  CLAUDE_MEM_CCS_ALIGN_ENABLED: string;
  CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS: string;
  CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES: string;
  CLAUDE_MEM_CCS_ALIGN_PATCH_SHADOWS: string;
  CLAUDE_MEM_QUEUE_ENGINE: string;
  CLAUDE_MEM_REDIS_URL: string;
  CLAUDE_MEM_REDIS_HOST: string;
  CLAUDE_MEM_REDIS_PORT: string;
  CLAUDE_MEM_REDIS_MODE: string;
  CLAUDE_MEM_QUEUE_REDIS_PREFIX: string;
  CLAUDE_MEM_AUTH_MODE: string;
  CLAUDE_MEM_RUNTIME: string;
  // Phase 1a (cmem-sdk rename): canonical server settings keys. Hooks read
  // these first and fall back to the legacy `*_BETA_*` keys below.
  CLAUDE_MEM_SERVER_URL: string;
  CLAUDE_MEM_SERVER_API_KEY: string;
  CLAUDE_MEM_SERVER_PROJECT_ID: string;
  // Legacy keys retained for back-compat with existing settings.json files.
  CLAUDE_MEM_SERVER_BETA_URL: string;
  CLAUDE_MEM_SERVER_BETA_API_KEY: string;
  CLAUDE_MEM_SERVER_BETA_PROJECT_ID: string;
  CLAUDE_MEM_DEDUP_ENABLED: string;                // #3038 — near-duplicate dedup (off by default; probabilistic)
  CLAUDE_MEM_DEDUP_COSINE_THRESHOLD: string;       // Tier-1 IDF-cosine threshold (0.80 = empirical short-title sweet spot)
  CLAUDE_MEM_DEDUP_IDF_VETO_DF: string;            // token in <= N project records is "discriminating" (vetoes a merge)
  CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS: string;      // require >= N shared tokens before computing cosine (sparse-vector guard)
  CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS: string;       // cold-start: skip fuzzy Tier-1 below N docs/project (IDF unreliable)
  CLAUDE_MEM_DEDUP_MAX_SCAN: string;               // cap Tier-1 candidate scan per insert (logged when hit)
  CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS: string;      // dedup-scan safety valve: skip a project larger than this (avoids OOM)
  CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED: string; // opt-in raw-tool full-text index; applied on worker restart
  CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED: string; // opt-in preview of Bash results Claude Code saved to a file; adds its hook to the installed hooks.json only while 'true'
  CLAUDE_MEM_TOOL_USES_RETENTION_DAYS: string;     // 0 = keep tool_uses forever; N = at worker start, drop rows older than N days that are linked to an observation
  CLAUDE_MEM_LOG_RETENTION_DAYS: string;           // 0 = keep daily logs forever; N = the worker deletes claude-mem-YYYY-MM-DD.log files older than N days, 5 min after start and daily
  CLAUDE_MEM_WORKER_AUTOSTART: string;
  // Daily update to the release the owner promotes (src/services/auto-update/).
  // SettingsRoutes FILE_ONLY_SETTING_KEYS keeps HTTP from writing them. The
  // updater reads CLAUDE_MEM_AUTO_UPDATE from the file and the environment,
  // and the release URL from the file alone (auto-update-check.ts readAutoUpdateSettings).
  CLAUDE_MEM_AUTO_UPDATE: string;
  CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL: string;
  CLAUDE_MEM_PROJECT_NAME_SOURCE: string;
  // Wire gateway (src/services/wire-gateway/): a separate loopback daemon that
  // relays agent model traffic. Never the worker's port or process.
  CLAUDE_MEM_WIRE_GATEWAY_PORT: string;
  CLAUDE_MEM_WIRE_GATEWAY_HOST: string;
  CLAUDE_MEM_WIRE_GATEWAY_AUTOSTART: string;
  CLAUDE_MEM_WIRE_GATEWAY_DRAIN_TIMEOUT_MS: string;
  CLAUDE_MEM_WIRE_GATEWAY_MAX_REQUEST_BYTES: string;
  CLAUDE_MEM_WIRE_GATEWAY_RETENTION_DAYS: string;
  CLAUDE_MEM_WIRE_GATEWAY_RECORDING: string;
  CLAUDE_MEM_WIRE_GATEWAY_OUTBOUND_REDACTION: string;
  CLAUDE_MEM_WIRE_GATEWAY_FORWARD_SUBSCRIPTION_SIGNINS: string;
  CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_MODE: string;
  CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_ROW_FORMAT: string;
  CLAUDE_MEM_WIRE_GATEWAY_MEMORY_INJECTION: string;
  CLAUDE_MEM_WIRE_GATEWAY_DURABLE_HEADER: string;
  CLAUDE_MEM_WIRE_GATEWAY_CONTEXT_TIMEOUT_MS: string;
  CLAUDE_MEM_WIRE_GATEWAY_MEMORY_SEARCH_TOOL: string;
  CLAUDE_MEM_WIRE_GATEWAY_OTLP: string;
  CLAUDE_MEM_WIRE_GATEWAY_MAGPIE_RECORDINGS_DIR: string;
  CLAUDE_MEM_WIRE_GATEWAY_SHARED: string;
  CLAUDE_MEM_WIRE_GATEWAY_SHARED_HOST: string;
  CLAUDE_MEM_WIRE_GATEWAY_SHARED_PORT: string;
  CLAUDE_MEM_WIRE_GATEWAY_ALLOW_IPS: string;
  CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: string;
  CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: string;
  CLAUDE_MEM_PINPOINT_BRIDGE_MAX_CHARS: string;
}

export class SettingsDefaultsManager {
  private static readonly DEFAULTS: SettingsDefaults = {
    CLAUDE_MEM_SKILLS_DISABLED: '',
    // 'true' drops ./hooks-module.js from the installed hooks.json (hooks-module-selection.ts).
    CLAUDE_MEM_HOOKS_MODULE_DISABLED: 'false',
    // auto | compiled | node: what the installed hooks.json runs (hooks-launcher-selection.ts).
    // File/env only, never settings-schema.ts: it decides what Claude Code executes.
    CLAUDE_MEM_LAUNCHER: 'auto',
    CLAUDE_MEM_MEMORY_SEARCH_HOOK_ENABLED: 'true',
    CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED: 'true',
    // Explicit JSON [{path, project, platformSource?}]. Empty means no files imported.
    CLAUDE_MEM_MEMORY_WATCH_ROOTS: '',
    // Never a dated id: `haiku` is Claude Code's alias for the newest Haiku, so the
    // note-taker moves to each new (cheaper) release on its own. See CLAUDE.md, Model policy.
    CLAUDE_MEM_MODEL: 'haiku',
    CLAUDE_MEM_CONTEXT_OBSERVATIONS: '50',
    CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: 'false',
    CLAUDE_MEM_CONTEXT_PROJECTS: 'current', // 'current' = this checkout only; 'all' = SessionStart context spans every project
    CLAUDE_MEM_WORKER_PORT: String(getDefaultWorkerPort()),
    CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
    CLAUDE_MEM_WORKER_URL: '',
    CLAUDE_MEM_WORKER_INGEST_TOKEN: '',
    CLAUDE_MEM_WORKER_INGEST_MAX_BYTES: '5242880',
    CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: 'auto',
    CLAUDE_MEM_ALLOWED_ORIGINS: '',  // Comma-separated browser origins allowed to call the worker
                                     // cross-origin besides http://localhost:* / http://127.0.0.1:*.
                                     // Their host names also pass the DNS-rebinding Host check.
    CLAUDE_MEM_PUBLIC_URL: '',  // Browser-reachable base for the live-view URL when the
                                // worker runs behind a port-forward (e.g.
                                // https://37700.host.<user>.<domain>). Empty => localhost.
    CLAUDE_MEM_API_TIMEOUT_MS: String(getTimeout(HOOK_TIMEOUTS.API_REQUEST)),
    CLAUDE_MEM_SESSION_INIT_TIMEOUT_MS: String(defaultSessionInitRequestTimeoutMs()),  // 10s; 7s on Windows, whose hook start-up the budget never sees
    CLAUDE_MEM_HOOK_HANDOFF_TIMEOUT_MS: String(defaultLiveObserverHandoffTimeoutMs()),
    // Worker idle exit (opt-in; minimum 60): after this many seconds with no
    // session activity, no queued work, no open or recent requests and no AI
    // interaction, the worker shuts itself down through the graceful stop
    // sequence (shutdown_reason 'idle'). The next hook that reads memory
    // starts it again. Never armed with CLAUDE_MEM_WORKER_AUTOSTART=false or
    // while transcript watches run.
    CLAUDE_MEM_IDLE_EXIT_SEC: '0',
    CLAUDE_MEM_SKIP_TOOLS: 'ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion',
    CLAUDE_MEM_SKIP_BASH_PATTERNS: '',  // Regex matched against a shell command (Bash; PowerShell; Codex exec_command); when it matches, the observation is skipped. Empty = capture every command. Use alternation for several patterns, e.g. ^(ls|cat|pwd)\b
    CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT: 'false',  // Opt in to matching every segment of a simple compound shell command. It only ever skips fewer commands: any `$`, backslash or other syntax it will not guess about keeps the command.
    CLAUDE_MEM_SKIP_SUBAGENT_OBSERVATIONS: 'false',  // #2736 — default off preserves current behavior; set 'true' to skip every subagent observation (recommended for heavy Dynamic Workflows users)
    CLAUDE_MEM_SKIP_SUBAGENT_CONTEXT: 'false',       // Opt-in — default off preserves fresh subagent memory timeline (#4760); set 'true' to skip global memory/semantic injection on spawned subagents
    CLAUDE_MEM_SKIP_AGENT_TYPES: '',                 // #2736 — default empty preserves current behavior; recommended value 'workflow-subagent' to drop Dynamic Workflows fan-out noise
    CLAUDE_MEM_CAPTURE_ADVISOR_CALLS: 'false',       // #3165 — opt-in: the Stop hook scans the transcript's tail for advisor calls and stores the advice locally (worker runtime only)
    CLAUDE_MEM_DELIVERABLES_ENABLED: 'true',         // 'false' = the Stop hook neither copies deliverables into the bucket nor records them; files already in the bucket stay
    // Deliberate divergence from the installer prompt: the interactive
    // provider prompt defaults to 'cmem' (the hosted observer), but headless
    // installs land here — no delivered key exists headlessly, so the settings
    // default stays 'claude'.
    CLAUDE_MEM_PROVIDER: 'claude',
    CLAUDE_MEM_PROVIDER_BY_SOURCE: '',
    CLAUDE_MEM_OBSERVER_ENABLED: 'true',  // 'false' disables new observation and session-summary capture calls
    CLAUDE_MEM_OBSERVER_ACCOUNT: '', // '' = one worker-wide Claude account; 'session' = each session's own CLAUDE_CONFIG_DIR account
    // Image capture is on: the viewer's "Keep images" switch turns it off.
    // No total local cap, by the owner's call (2026-11-05): each image is
    // bounded (MEDIA_LIMITS in media-contract.ts: 3 MiB canonical, 256 KiB
    // model copy), an event keeps at most 4, and the local database and
    // transcripts have no total cap either. Images stay until their event is
    // deleted. Installs seeded with 'false' move once (CHANGED_SHIPPED_DEFAULTS).
    CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: 'true',
    CLAUDE_MEM_REPO_RECALL_PAUSED: 'false',
    CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS: 'false',
    // Stays off: sending images to the observer model is separate and paid.
    CLAUDE_MEM_MEDIA_INFERENCE_ENABLED: 'false',
    CLAUDE_MEM_CODEX_MODEL: '', // Empty uses the Codex default model.
    CLAUDE_MEM_CODEX_PATH: 'codex',
    CLAUDE_MEM_CODEX_REASONING_EFFORT: 'low',
    CLAUDE_MEM_CODEX_MAX_CONCURRENT_AGENTS: '2',
    CLAUDE_MEM_CODEX_FIELD_CONDENSE_BACKLOG: '0',  // 0 keeps field compression unchanged at every queue depth.
    CLAUDE_MEM_CODEX_OBSERVATION_BATCH_SIZE: '8',
    CLAUDE_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS: '32000',
    CLAUDE_MEM_CLAUDE_OBSERVATION_BATCH_SIZE: '1', // Queued same-context events per Claude observer prompt (1-32). 1 = one event per prompt.
    CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'subscription',  // Default to logged-in Claude SDK auth (not API key)
    CLAUDE_MEM_GEMINI_API_KEY: '',  // Empty by default, can be set via UI or env
    CLAUDE_MEM_GEMINI_API_KEYS: '',  // Optional extra keys (newline/comma separated). Rotates on rate_limit/quota_exhausted/auth_invalid — see src/shared/api-key-pool.ts.
    CLAUDE_MEM_GEMINI_MODEL: 'gemini-flash-latest',  // Google-maintained alias → current GA Flash model (stays valid for new API keys)
    CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED: 'true',  // Rate limiting ON by default for free tier users
    CLAUDE_MEM_OPENROUTER_API_KEY: '',  // Empty by default, can be set via UI or env
    CLAUDE_MEM_OPENROUTER_API_KEYS: '',  // Optional extra keys (newline/comma separated). Rotates on rate_limit/quota_exhausted/auth_invalid — see src/shared/api-key-pool.ts.
    // Default OpenRouter model (free tier). The same id is hard-coded three
    // times in openclaw/install.sh (settings defaults, openrouter override,
    // completion summary); tests/shared/settings-defaults-manager.test.ts keeps
    // them equal, and the hosted server runtime falls back to it through
    // OpenRouterObservationProvider when CLAUDE_MEM_SERVER_MODEL is unset.
    // Changing it strands installs that were seeded with the old id: add that
    // id to RETIRED_OPENROUTER_DEFAULT_MODELS.
    // Picked 2026-12-18: 0.2% of 71,102 observer turns on it ended in an error
    // in the week before, the lowest rate of the widely used free models.
    CLAUDE_MEM_OPENROUTER_MODEL: 'nvidia/nemotron-3.5-super-vl:free',
    CLAUDE_MEM_OPENROUTER_BASE_URL: '',  // #2382/#2590/#2622/#2393 — optional OpenAI-compatible base URL (e.g. https://api.deepseek.com, http://localhost:1234/v1). Empty = default OpenRouter endpoint.
    CLAUDE_MEM_OPENROUTER_TEMPERATURE: '',
    CLAUDE_MEM_OPENROUTER_SITE_URL: '',  // Optional: for OpenRouter analytics
    CLAUDE_MEM_OPENROUTER_APP_NAME: 'claude-mem',  // App name for OpenRouter analytics
    // JSON object of provider-specific request fields, e.g. {"reasoning":{"enabled":false}}.
    // Settings file or env only (never the HTTP settings API); never sent to the cmem gateway.
    CLAUDE_MEM_OPENROUTER_EXTRA_BODY: '',
    CLAUDE_MEM_OPENROUTER_REASONING_EFFORT: '',  // none | minimal | low | medium | high. Empty disables reasoning on openrouter.ai and the cmem gateway. A set effort is openrouter.ai only.
    CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE: '1', // Queued same-context events per OpenRouter observer prompt (1-32); opt-in.
    CLAUDE_MEM_OPENAI_COMPAT_PRESET: '',  // Named endpoint preset for the openai-compatible provider (nvidia-nim, deepseek, groq, together, vllm, ollama, lmstudio, rapidmlx, dory2-metal). Empty = 'custom', configure the base URL by hand.
    CLAUDE_MEM_OPENAI_COMPAT_API_KEY: '',  // Key for the openai-compatible provider. Never shares the OpenRouter key or its attribution headers.
    CLAUDE_MEM_OPENAI_COMPAT_API_KEYS: '',  // Optional extra keys (newline/comma separated) for the openai-compatible provider.
    CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: '',  // OpenAI-compatible base URL, e.g. https://integrate.api.nvidia.com/v1. Overrides the preset's base URL when set.
    CLAUDE_MEM_OPENAI_COMPAT_MODEL: '',  // Model id passed verbatim. Empty = the preset's default model.
    CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL: '',  // Override of the implicit default chain (last served, then preset.defaultModel): empty keeps it, 'none' removes both, any other id replaces both.
    CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_SESSION: 'false',  // opt-in: use the model selected in the host session
    CLAUDE_MEM_OPENAI_COMPAT_MODEL_FROM_HOST: 'false',  // opt-in: read host configured model
    // JSON provider id → { baseUrl, modelMap?, keyIndexes? }; file/env only; empty = off.
    CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS: '',
    CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT: '',
    CLAUDE_MEM_OPENAI_COMPAT_REASONING: '',  // off | on. Empty = off: every openai-compatible request sends reasoning:{enabled:false}. "on" leaves reasoning to the endpoint.
    CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY: '',
    CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE: '1', // Queued same-context events per observer prompt (1-32); opt-in.
    CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS: '', // Opt-in ordered same-endpoint fallback models (comma/newline separated); file/env only.
    CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PRESET: '', // Opt-in secondary openai-compatible preset; file/env only.
    CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL: '', // Opt-in secondary openai-compatible base URL; file/env only.
    CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL: '', // Opt-in secondary openai-compatible model id; file/env only.
    CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY: '', // Opt-in secondary openai-compatible API key; never inherits primary key; file/env only.
    CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS: '', // Opt-in secondary openai-compatible API key pool; file/env only.
    CLAUDE_MEM_OPENAI_COMPAT_PROFILES: '', // JSON map of named openai-compatible profiles (no raw credentials); file/env only.
    CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE: '', // Optional named profile from CLAUDE_MEM_OPENAI_COMPAT_PROFILES for primary endpoint; file/env only.
    CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: '', // Optional named profile from CLAUDE_MEM_OPENAI_COMPAT_PROFILES for secondary failover; file/env only.
    CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER: 'claude',  // 'claude' (the Anthropic plan; '' means this too) | 'codex' (the local Codex CLI's ChatGPT login) | 'gemini' | 'openrouter' | 'openai-compatible' | 'off': where observer work goes while the selected provider cannot serve (spent allowance, rate limit or over capacity past its retries, outage, repeated unusable replies). Claude is used only when a Claude login or key exists; Codex only when a ChatGPT login exists. Values: QUOTA_FALLBACK_OPTIONS in src/ui/provider-options.ts
    CLAUDE_MEM_QUOTA_FALLBACK_MODEL: '',     // Claude model for a Claude fallback run; '' = CLAUDE_MEM_MODEL and tier routing. Ignored for other fallbacks (only ClaudeProvider reads modelOverride)
    CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD: '', // '' (off) | 'subscription' | 'api-key': the Claude credential to run on while the primary one is held for quota. 'subscription': the Claude Code login, for a spent ANTHROPIC_API_KEY. 'api-key': ANTHROPIC_FALLBACK_API_KEY from .env, for a login that is spent or paused by the quota guard. Tried before CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER
    CLAUDE_MEM_QUOTA_ALLOW_EXTRA_USAGE: 'false', // Opt-in: when Claude's current rate-limit event confirms extra usage, the subscription observer skips the included windows (five-hour, weekly); the overage window's threshold and refusal still apply
    CLAUDE_MEM_QUOTA_THRESHOLD_FIVE_HOUR: '0.95',          // Quota guard (#4230): subscription observer stops at this utilization of the window. A provider rejection always stops it, unless CLAUDE_MEM_QUOTA_ALLOW_EXTRA_USAGE is on and Claude confirms extra usage
    CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY: '0.93',
    CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_OPUS: '0.93',
    CLAUDE_MEM_QUOTA_THRESHOLD_SEVEN_DAY_SONNET: '0.92',
    CLAUDE_MEM_QUOTA_THRESHOLD_OVERAGE: '0.95',
    CLAUDE_MEM_DATA_DIR: join(homedir(), '.claude-mem'),
    CLAUDE_MEM_LOG_LEVEL: 'INFO',
    CLAUDE_CODE_PATH: '', // Empty means auto-detect via 'which claude'
    CLAUDE_MEM_CLAUDE_CONFIG_DIR: '', // #2753 — override CLAUDE_CONFIG_DIR for the keychain lookup + SDK subprocess only; empty = fall through to process.env.CLAUDE_CONFIG_DIR/default
    CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR: '', // #4689 — transcript-only CLAUDE_CONFIG_DIR for the SDK subprocess (out of ~/.claude/projects); credentials stay on the default profile; only honored when CLAUDE_MEM_CLAUDE_CONFIG_DIR is empty
    CLAUDE_MEM_MODE: 'code', // Default mode profile
    CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS: 'false',
    CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS: 'false',
    CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES: '',  // Comma-separated observation types to inject. Empty = every type in the active mode
    CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS: '',  // Comma-separated observation concepts to inject. Empty = every concept in the active mode
    CLAUDE_MEM_CONTEXT_FULL_COUNT: '0',
    CLAUDE_MEM_CONTEXT_FULL_FIELD: 'narrative',
    CLAUDE_MEM_CONTEXT_SESSION_COUNT: '10',
    CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY: 'true',
    CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE: 'false',
    CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY: 'true',
    CLAUDE_MEM_BRANCH_SCOPED_MEMORY: 'true',
    CLAUDE_MEM_REINFORCE_ALPHA: '0',  // ACT-R reinforcement weight for SessionStart ranking. 0 = off (the N most recent observations, unchanged); >0 lets re-confirmed older observations climb into the window
    CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT: 'true',
    CLAUDE_MEM_WELCOME_HINT_ENABLED: 'true',
    CLAUDE_MEM_WORK_STATE_ENABLED: 'true',  // 'false' = no work-state section at SessionStart and no work_state_* MCP tools, for hosts that track work their own way
    CLAUDE_MEM_WORK_STATE_BATCH_ENABLED: 'false',  // opt-in grouped writes: only 'true' adds the `items` form to work_state_write
    CLAUDE_MEM_COMPACTION_NOTE_ENABLED: 'false',  // opt-in: after a compaction, open the block with this thread's own prompts and the project's last recorded work state
    CLAUDE_MEM_ENRICH_ALL_TOOLS: 'false',  // opt-in: only 'true' extends error enrichment to third-party OpenCode tools
    CLAUDE_MEM_AUTO_CLEAR_ENABLED: 'false', // Claude Code mod (src/mods/auto-clear, in plugin/hooks/hooks-module.js): at CLAUDE_MEM_AUTO_CLEAR_PERCENT of the context window, Claude saves its work state, then /clear runs and a continuation prompt built from that save is sent ("continue" when the save left its blanks out). Off unless set to 'true'. Needs work state on
    CLAUDE_MEM_AUTO_CLEAR_PERCENT: '40',    // Context window use (1-95) that starts the auto-clear. 40: the maintainer's choice (raised from 33 on 2026-11-17); src/mods/auto-clear/settings.ts keeps the same value
    CLAUDE_MEM_ENDLESS_MODE_ENABLED: 'false', // Claude Code mod (src/mods/endless-mode, in plugin/hooks/hooks-module.js): after a turn, tool calls that have an observation leave the conversation and the observations' timeline rows stand in their place. Off unless set to 'true'. The Wire Gateway's Endless Mode is CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_MODE
    CLAUDE_MEM_FILE_READ_GATE_ENABLED: 'true',  // 'false' = never block a full-file Read; the file's observation timeline is still added as context
    CLAUDE_MEM_PRE_TOOL_GUARD: 'false',
    CLAUDE_MEM_PRE_TOOL_GUARD_TIMEOUT_MS: '300',
    CLAUDE_MEM_LINE_ANCHORS_ENABLED: 'false',  // #4943, opt-in: the worker records line anchors in observation metadata and the file-context timeline shows where that code is now (@L123) or "(code changed since)". Only 'true' turns it on
    CLAUDE_MEM_PI_TOOL_HINT_ENABLED: 'false',  // opt-in: inject a bounded allowlisted one-shot <claude-mem-tool-hint> block into Pi's next turn after a rejected tool validation error
    CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
    CLAUDE_MEM_FOLDER_USE_LOCAL_MD: 'false',  // When true, writes to CLAUDE.local.md instead of CLAUDE.md
    CLAUDE_MEM_AUTO_AGENTS_MD_ENABLED: 'false',  // Opt-in: keep project root AGENTS.md updated from saved memories; off unless 'true'
    CLAUDE_MEM_TRANSCRIPTS_ENABLED: 'true',
    CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH: join(homedir(), '.claude-mem', 'transcript-watch.json'),
    CLAUDE_MEM_CODEX_TRANSCRIPT_INGESTION: 'false',
    // Codex subagent rollouts through the transcript watch: each one's tool
    // calls are new observer spend (the gateway allowance, or the user's own
    // plan), so capture is opt-in (Wave 3 gate R4-5).
    CLAUDE_MEM_CODEX_SUBAGENT_INGESTION: 'false',
    CLAUDE_MEM_MAX_CONCURRENT_AGENTS: '2',  // Max concurrent Claude SDK agent subprocesses
    // Retire an observer conversation past this size and start a fresh generation (#3800).
    // 100000, not the first default of 400000: #5023 measured about 100K tokens per
    // observer turn at 400000 and about 26K at 100000. Installs seeded with '400000'
    // move once (CHANGED_SHIPPED_DEFAULTS).
    CLAUDE_MEM_OBSERVER_MAX_CONVERSATION_CHARS: '100000',
    CLAUDE_MEM_OBSERVER_THINKING: 'disabled',  // Observer thinking param: 'disabled' (shipped) | 'adaptive' | 'enabled[:budget]' | 'omit' — an always-thinking gateway upstream rejects 'disabled' with 400/1210 (#4732)
    CLAUDE_MEM_OBSERVER_EFFORT: '',  // Effort the Claude observer sends: low | medium | high | xhigh | max. '' sends none, because some models reject the field (#8040, #2357)
    CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW: '',  // Observer model context window in tokens; '' = resolve it (OpenRouter catalogue, Gemini/Claude maps). Lowers the budget above to half the window (#3625)
    CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS: '4096',  // max_tokens / max_completion_tokens / Gemini maxOutputTokens on every HTTP observer request (#3868)
    CLAUDE_MEM_OBSERVE_BARE_PROMPTS: 'false',  // 'true' restores one observer call per user prompt; 'false' carries the prompt on the next tool event's call
    CLAUDE_MEM_HOOK_FAIL_LOUD_THRESHOLD: '3',  // After N consecutive worker-unreachable hook invocations, show the worker-outage notice once per session (never blocks; plan-17)
    CLAUDE_MEM_REDACT_ENABLED: 'true',                    // Opt-out auto-redaction of common secret patterns (see docs/public/usage/auto-redaction.mdx)
    CLAUDE_MEM_REDACT_DISABLED_BUILTINS: '',              // CSV of built-in pattern names to disable, e.g. 'jwt,slack_token'
    CLAUDE_MEM_REDACT_CUSTOM_PATTERNS: '[]',              // JSON array of { name, regex } objects
    CLAUDE_MEM_REDACT_LOG_MATCHES: 'false',               // Log pattern,count per invocation (no payload)
    CLAUDE_MEM_REDACT_GENERIC_ENABLED: 'false',           // #4745 — opt-in: also redact un-prefixed credentials (password=, *_TOKEN=, *_SECRET=, *_API_KEY=, Authorization: Bearer, Authorization: Basic)
    CLAUDE_MEM_EXCLUDED_PROJECTS: '',  // Comma-separated glob patterns for excluded project paths
    CLAUDE_MEM_PROJECT_ENVIRONMENTS: '[]',  // JSON array of {"name","patterns","inherit"?}: directories matching an environment's globs share one project named after it; an explicit inherit list replaces the derived read keys ([] reads only the environment)
    CLAUDE_MEM_FOLDER_MD_EXCLUDE: '[]',  // JSON array of folder paths to exclude from CLAUDE.md generation
    CLAUDE_MEM_FOLDER_MD_PROJECTS: '[]',  // JSON array of folder (TeamBrain project) names that get CLAUDE.md files with the switch above off; written by teambrain join/share
    CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST: '[]',  // #2400 — JSON array of glob patterns; when a folder matches AND its generated CLAUDE.md would be empty/skeleton, skip injection (avoids polluting non-content dirs with empty skeletons). Default [] preserves existing behavior.
    CLAUDE_MEM_SEMANTIC_INJECT: 'false',             // Inject relevant past observations into prompts: 'true' = every prompt, 'auto' = only prompts that refer to earlier work, 'false' = none
    CLAUDE_MEM_SEMANTIC_INJECT_LIMIT: '5',           // Top-N most relevant observations to inject per prompt
    CLAUDE_MEM_SEMANTIC_INJECT_MAX_PER_SESSION: '0',
    CLAUDE_MEM_SEMANTIC_INJECT_FORMAT: 'narrative',  // 'narrative' = title + full narrative per match; 'index' = id + title + subtitle, expanded via get_observations
    CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL: '', // How per-prompt injection picks observations: '' = search (as before); 'drex' = Drex reads session summaries, then observations (needs CLAUDE_MEM_DREX_API_KEY); 'decision' = the same with CLAUDE_MEM_DECISION_PROVIDER, or name a provider
    CLAUDE_MEM_SEMANTIC_INJECT_MIN_SCORE: '0', // Decision retrieval leaves out memories scored below this (0-1)
    CLAUDE_MEM_SEARCH_RERANK_ENABLED: 'false', // Rerank /api/search results with an HTTP reranker or the decision model
    CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_TYPES: '',
    CLAUDE_MEM_SEMANTIC_INJECT_OBSERVATION_CONCEPTS: '',
    CLAUDE_MEM_RULES_INJECT_MODE: 'file',            // 'file' = saved rules only in MY-RULES.md; 'smart' = also sent at session start and with matching prompts (rules-inject-mode.ts)
    CLAUDE_MEM_TOP_OF_MIND: 'true',                  // Each prompt: one model call checks the how-to graph and the marked rules and tools (top of mind) against it; 'false' = no hook step, no call. Nothing marked = no call either way
    CLAUDE_MEM_TOP_OF_MIND_LAYER3: 'true',           // After a turn with a miss (its prompt, an agent's own top_of_mind call or an agent's empty memory search asked for a job no how-to node covers): the memory observer re-observes the turn and earlier archived turns through its own queue, and its observation is saved as a how-to node. 'false' = never
    CLAUDE_MEM_RULES_STATIC_MAX_CHARS: '',           // 'smart' only: the person's own cap on the session-start rules. Empty = only the 10,000-character block limit
    CLAUDE_MEM_TIER_ROUTING_ENABLED: 'true',         // Route observations to models by complexity
    CLAUDE_MEM_TIER_SIMPLE_MODEL: 'haiku', // Portable tier alias — works across Direct API, Bedrock, Vertex, Azure (see #1463)
    CLAUDE_MEM_TIER_SUMMARY_MODEL: '',                // Empty = use default model for summaries
    CLAUDE_MEM_TIER_FAST_MODEL: 'haiku',              // #2289 — $TIER:fast resolves here (portable alias)
    CLAUDE_MEM_TIER_SMART_MODEL: 'sonnet',            // #2289 — $TIER:smart resolves here (portable alias)
    // The server's search by meaning (pgvector): it embeds every observation
    // in process, existing rows in the background at startup. 'true'
    // turns it on and 'false' off. 'auto' turns it on for a new database and
    // leaves a database from before it keyword-only, so an upgrade adds no
    // embedding work until that deployment sets 'true'.
    CLAUDE_MEM_SERVER_VECTOR_SEARCH: 'auto',
    // A server start that finds stored observations without vectors from the
    // current model (search by meaning just turned on, or the model changed)
    // embeds them in the background, which can take hours on a large store.
    // That start caps the embedder at this many CPU threads until the next
    // restart: empty is half the machine's threads, 0 is every thread.
    CLAUDE_MEM_EMBEDDING_BACKFILL_THREADS: '',
    // Embedding model the server's search by meaning uses: a key of
    // EMBEDDING_MODELS in src/services/vector/models.ts that is not workerOnly.
    // The table also lists their vector widths. 'all-MiniLM-L6-v2' is the English default
    // (English-tuned). Any other value is rejected. Changing it re-embeds
    // every observation, and search by meaning covers only rows already
    // re-embedded until that finishes.
    CLAUDE_MEM_EMBEDDING_PROCESS_NICE: '10',           // Local embedding host starts under `nice -n N` where `nice` exists (non-Windows). 0 = off, max 19.
    CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO: '1',    // Local backfill sleeps (batch embed time x ratio) after each batch: 1 = ~50% duty, 0 = off, max 10.
    CLAUDE_MEM_EMBEDDING_MAX_THREADS: '',              // Local embedding host intra-op thread cap: '' = half the CPU cores, 0 = uncapped.
    CLAUDE_MEM_WORKER_EMBEDDING_MODEL: '',             // Local worker's search model, a key of EMBEDDING_MODELS: '' = granite-embedding-97m-multilingual-r2. A change re-indexes everything, then deletes the old local vectors. Restart after changing it.
    CLAUDE_MEM_EMBEDDING_TRUNCATE_DIMS: '',            // Local worker's vector width: '' = full. Only widths in the model's matryoshkaDims (embeddinggemma-2: 128, 256, 512). Re-indexes like a model change.
    CLAUDE_MEM_EMBEDDING_MODEL: 'all-MiniLM-L6-v2',
    CLAUDE_MEM_SEARCH_RECENCY_DAYS: '90',      // Per-prompt injection, date-ordered search and the timeline only rank matches from the last N days (#4770); relevance-ordered search reads any age. 0 = no window (every match eligible); an explicit dateStart/dateEnd always wins. Restart the worker after changing it
    CLAUDE_MEM_SEARCH_MAX_DISTANCE: '',       // Empty disables the semantic cutoff; keyword matches are unaffected. Restart after changing it.
    CLAUDE_MEM_SEARCH_BY_MEANING: 'true',
    CLAUDE_MEM_SEARCH_HYBRID_FUSION: 'true',   // false = relevance order ignores keyword votes (#7538); keyword-only search and empty-category refill still apply. Restart after changing it.
    // Worker-native cloud sync: credentials come from cmem.ai → Connect.
    CLAUDE_MEM_CLOUD_SYNC_TOKEN: '',
    CLAUDE_MEM_CLOUD_SYNC_USER_ID: '',
    CLAUDE_MEM_CLOUD_SYNC_HUB_URL: '',  // sync-hub base URL (e.g. https://sync.cmem.ai). Empty = sync OFF
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: '',      // Minted at first CloudSync start, then persisted back here
    CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: hostname(),  // Human-readable label for the cmem.ai Devices panel
    CLAUDE_MEM_CLOUD_SYNC_WS: 'true',  // Live updates (Supabase Realtime `advance` broadcasts). 'false' disables live updates — sync stays fully correct, just poll-latency (prime directive #2)
    CLAUDE_MEM_CLOUD_SYNC_KEEP_PULLING: 'false',  // 'true' keeps pulling with no sessions running instead of suspending after an hour (the cloud viewer replica, which runs no hooks)
    CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE: '40',  // Drain page size; 200-op content pushes timed out under hub projection_busy
    CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS: '90000',  // Content-push AbortSignal; matches hub PROJECTION_LEASE_MS (90s)
    CLAUDE_MEM_CLOUD_SYNC_UPLOAD_AFTER_EPOCH: '',  // Epoch ms boundary set on sync-account switch; pre-switch local rows never upload to the new account
    CLAUDE_MEM_CLOUD_SYNC_PREVIOUS_USER_ID: '',    // Prior sync user id preserved across seat-only leave so joining as another account still isolates pre-leave rows
    CLAUDE_MEM_TEAMBRAIN_URL: '',      // TeamBrain base URL (e.g. https://cmem.ai). Empty = TeamBrain OFF
    CLAUDE_MEM_TEAMBRAIN_TEAM_ID: '',  // The team this install joined (teambrain share/leave default to it)
    CLAUDE_MEM_TEAMBRAIN_BRIEF_EXCLUDE: '[]',  // JSON array of folder (TeamBrain project) names whose sessions start without the team brief; written by teambrain join/share
    CLAUDE_MEM_LLM_TIMEOUT_MS: String(DEFAULT_LLM_TIMEOUT_MS),  // Per-attempt deadline for non-streamed observer requests (retry.ts); streamed OpenRouter/OpenAI-compatible requests use a 90s idle timeout + 300s cap (streamed-chat-completion.ts)
    CLAUDE_MEM_FIELD_OPTIMIZE_TIMEOUT_MS: String(DEFAULT_LLM_TIMEOUT_MS),  // Oversized-field condensation deadline (field-optimizer.ts); a request to the same backend, so the same deadline
    CLAUDE_MEM_FIELD_CONDENSE_ENABLED: 'true',  // 'false' skips the oversized-field condense model call; the field is cut by head/tail elision instead (#6503)
    CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED: 'true',    // keep each turn's user and assistant words locally so search can show the conversation behind a memory
    CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED: 'true',
    CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED: 'true',  // one extra observer call per turn for conversation signals (corrections, commitments, frustration, overconfidence)
    CLAUDE_MEM_FIELD_CONDENSE_MAX_THINKING_TOKENS: '',  // Optional streaming thinking-token cap (estimated_tokens) for Claude condense calls; empty = uncapped (#6503)
    CLAUDE_MEM_FIELD_CONDENSE_MAX_REPLY_CHARS: '',  // Optional streaming reply-character cap (text_delta) for Claude condense calls; empty = uncapped (#6503)
    CLAUDE_MEM_LLM_STREAM_IDLE_TIMEOUT_MS: '90000',  // Streamed request idle window (streamed-chat-completion.ts): silence that ends a stream. Self-hosted backends queue behind a load balancer, and the queue wait reads as idle (#4737) — raise it there. Literal because shared cannot import from the worker; a drift test pins it to the shipped constant
    CLAUDE_MEM_WORKER_HEARTBEAT_STALE_MS: '120000', // A silent worker whose liveness heartbeat is younger than this is slow, not dead (10000-3600000).
    CLAUDE_MEM_LOCAL_API_TOKEN: '', // Local API token. Empty = off. See the declaration above.
    CLAUDE_MEM_LOCAL_MIRROR_ENABLED: 'false', // Opt-in: the server runtime's events also go to the local worker, which spends its own observer tokens on them; off unless 'true'
    CLAUDE_MEM_ANTIGRAVITY_PANEL_DISABLED: 'false', // Set 'true' in settings.json to hide the Antigravity App MCP memory board panel while keeping hooks and MCP search active
    CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST: '', // The one remote worker that may receive it. Empty = loopback only.
    // claude-mem sign-in funnel state: all empty until the installer's
    // browser-login step writes them.
    CLAUDE_MEM_PRO_TRIAL_EMAIL: '',     // Email the sign-in link was sent to (don't-re-nag marker)
    CLAUDE_MEM_PRO_TRIAL_AT: '',        // ISO timestamp of the last sign-in link send
    CLAUDE_MEM_PRO_TRIAL_STATE: '',     // 'link_sent' (started, credentials never picked up) | 'active' (done)
    CLAUDE_MEM_PRO_TRIAL_ENDS_AT: '',   // ISO date the free trial ends (from poll trial.ends_at); '' when absent
    // Installer email opt-in: empty until someone shares an email.
    CLAUDE_MEM_ONLINE_SIGNUP_EMAIL: '',
    CLAUDE_MEM_ONLINE_SIGNUP_NOTE: '',
    CLAUDE_MEM_ONLINE_SIGNUP_AT: '',
    CLAUDE_MEM_ONLINE_SIGNUP_SENT: '',  // 'true' once the waitlist accepted it, 'false' to retry next install
    CLAUDE_MEM_CLAUDE_AUTO_MEMORY_DISABLED: '', // 'true' when install wrote CLAUDE_CODE_DISABLE_AUTO_MEMORY itself; uninstall removes only then
    CLAUDE_MEM_PRO_PLAN: '',            // 'trial' | 'pro' | 'none' — plan reported by the poll on ready
    CLAUDE_MEM_PRO_FALLBACK_AT: '',     // ISO timestamp when the cmem gateway terminally rejected the delivered key and memory fell back to the Anthropic plan; '' = no fallback. Event-driven only (never set from trial dates); cleared by a successful gateway response or fresh installer key material.
    CLAUDE_MEM_PRO_FALLBACK_MESSAGE: '', // The gateway's message for that rejection ('' = plan-neutral notice copy)
    CLAUDE_MEM_PRO_FALLBACK_ACTION: '',  // The gateway's "what to do" for that rejection
    CLAUDE_MEM_PRO_FALLBACK_URL: '',     // The gateway's link for that rejection ('' = the cmem.ai/account renewal link)
    CLAUDE_MEM_PRO_MEMORY_KEY: '',       // One-shot browser-pairing memory key, staged until provider selection (settings.json is chmod 0600 by the installer)
    CLAUDE_MEM_PRO_MEMORY_BASE_URL: '',  // Backend-supplied endpoint paired with CLAUDE_MEM_PRO_MEMORY_KEY
    CLAUDE_MEM_PRO_MEMORY_MODEL: '',     // Backend-supplied model paired with CLAUDE_MEM_PRO_MEMORY_KEY
    CLAUDE_MEM_WORK_VIEW_AUTO_REFRESH: 'true', // 'false' = My Work never runs owner-goals / request-progress on its own (refresh.json in ~/.claude-mem/work-view)
    CLAUDE_MEM_WORK_VIEW_REFRESH_INTERVAL_MIN: '10', // Minutes between My Work's scheduled checks (each is a read-only database look; an agent runs only when something is due). 1440 = once a day. Read when the worker starts.
    CLAUDE_MEM_WORK_VIEW_SHARED_STATE: '', // Off until explicitly configured. A pinned 'false' remains an opt-out.
    CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER: '', // '' uses OpenRouter only when it is the primary provider; claude/openrouter/openai-compatible explicitly select that provider; off disables generated My Work copy
    CLAUDE_MEM_WORK_VIEW_COPY_MODEL: '', // Optional model override for generated My Work copy; empty uses the selected provider's configured model
    CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER: '', // My Work's decision model (request and focus judges, work-state labels): '' = Jev on a CMEM Pro or OpenRouter install, as before; 'drex' = Drex with CLAUDE_MEM_DREX_API_KEY
    CLAUDE_MEM_DREX_API_KEY: '', // Drex key from console.nace.ai; used when CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER or CLAUDE_MEM_SEMANTIC_INJECT_RETRIEVAL is 'drex'
    CLAUDE_MEM_DREX_MODEL: 'drex-latest', // Drex model id: drex-latest follows Nace's current release, a pinned id (e.g. drex-max-v1.2) holds one
    CLAUDE_MEM_DREX_BASE_URL: '', // Empty = https://console.nace.ai/v1
    CLAUDE_MEM_DECISION_PROVIDER: '', // drex, jev, gemini, openai-logprobs (alias local)
    CLAUDE_MEM_DECISION_API_KEY: '', // Sent only to the provider named above
    CLAUDE_MEM_DECISION_MODEL: '',
    CLAUDE_MEM_DECISION_BASE_URL: '', // Empty = the provider's own endpoint; openai-logprobs needs one
    CLAUDE_MEM_DECISION_TIMEOUT_MS: '5000',
    CLAUDE_MEM_SANITIZE_PAYLOADS: 'true',
    CLAUDE_MEM_WRITE_TRIAGE_RULES: 'false',
    CLAUDE_MEM_WRITE_TRIAGE_MODEL: 'false',
    CLAUDE_MEM_WRITE_TRIAGE_THRESHOLD: '0.4',
    CLAUDE_MEM_MEMORY_SUPERSEDE: 'false',
    CLAUDE_MEM_MEMORY_SUPERSEDE_THRESHOLD: '0.75',
    CLAUDE_MEM_MEMORY_SUPERSEDE_MAX_CANDIDATES: '5',
    CLAUDE_MEM_WORK_VIEW_AGENT: '', // Which agent runs the My Work refresh: '' follows CLAUDE_MEM_PROVIDER and stays on one agent; claude-code/codex/gemini/opencode pick one; off runs none; all falls through every logged-in agent (#5189)
    CLAUDE_MEM_WORK_VIEW_CLAUDE_MODEL: '', // #5164 — model for every My Work refresh step on Claude Code (an alias like 'haiku'); empty keeps haiku/sonnet per step
    CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT: '', // #8040 — effort for My Work refresh steps on Claude Code and its card summaries; empty sends none, except 'low' for summaries on explicit Opus/Sonnet 5.5 and 5.6 model IDs
    CLAUDE_MEM_WORK_VIEW_CODEX_MODEL: '',  // #5164 — same for Codex; empty keeps the per-step table
    CLAUDE_MEM_WORK_VIEW_GEMINI_MODEL: '', // #5164 — same for Gemini; empty keeps flash-lite/flash per step
    CLAUDE_MEM_WORK_VIEW_OPENCODE_MODEL: '', // #5535 — model for every My Work refresh step on OpenCode ('provider/model'); empty uses OpenCode's configured default
    CLAUDE_MEM_WORK_VIEW_API_MODEL: '', // Model for every My Work refresh step on the selected API provider; empty keeps the provider's configured model
    CLAUDE_MEM_WORK_VIEW_API_TIMEOUT_MS: String(DEFAULT_API_AGENT_LIMITS.timeoutMs),
    CLAUDE_MEM_WORK_VIEW_MAX_OUTPUT_TOKENS: String(DEFAULT_API_AGENT_LIMITS.maxOutputTokens),
    CLAUDE_MEM_WORK_VIEW_REVIEW_BATCH: '8', // Most groups one review question carries; each question is also measured against the refresh's input budget and split before it would pass it (#6766). File/env only.
    CLAUDE_MEM_CORPUS_AGENT: '', // Which agent answers knowledge-corpus prime/query/reprime: '' uses the Claude Agent SDK (the Claude subscription); 'api' answers over chat completions on the selected openrouter/openai-compatible provider and spends that provider's credit
    CLAUDE_MEM_API_AGENT_EXTRA_BODY: '', // JSON object merged into every api agent request (My Work refresh, corpus), e.g. {"chat_template_kwargs":{"enable_thinking":false}} for vLLM (#6223). Parsed like CLAUDE_MEM_OPENROUTER_EXTRA_BODY; never sets reasoning or response_format. File/env only
    CLAUDE_MEM_WORK_VIEW_TEXT_LANGUAGE: '', // Language for My Work's generated text (titles, reviews, story), such as 'Turkish'. Empty uses the language the grouping step finds in the owner's asks (#5660), else the one an earlier run recorded, else the computer's own (LC_ALL/LC_MESSAGES/LANG, macOS's preferred language, else English)
    // Automatic local DB snapshots (BackupManager). Off by default; opt-in.
    CLAUDE_MEM_BACKUP_ENABLED: 'false',
    CLAUDE_MEM_BACKUP_INTERVAL_HOURS: '24',   // Snapshot cadence in hours
    CLAUDE_MEM_BACKUP_RETAIN_COUNT: '7',      // Keep the N most-recent snapshots
    CLAUDE_MEM_TELEGRAM_ENABLED: 'true',
    CLAUDE_MEM_TELEGRAM_BOT_TOKEN: '',
    CLAUDE_MEM_TELEGRAM_CHAT_ID: '',
    CLAUDE_MEM_TELEGRAM_WRAPUPS_ENABLED: 'true', // Session-end wrap-ups require an explicit project route before sending.
    CLAUDE_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED: 'false', // Existing per-observation Telegram alerts are opt-in.
    CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES: '{}', // JSON project-to-Telegram-route map; entries may carry bot-token overrides.
    CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES: 'security_alert,sensitive',
    CLAUDE_MEM_TELEGRAM_TRIGGER_CONCEPTS: '',
    CLAUDE_MEM_GROK_BOT_AWARENESS_ENABLED: 'false',
    // Opt-in agent IDs. Empty list = no writes.
    CLAUDE_MEM_GROK_BOT_AWARENESS_AGENT_IDS: '',
    CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES: 'decision,bugfix,security_alert,sensitive',
    CLAUDE_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS: '',
    // Optional brainbeat webhook: awareness-trigger matches are POSTed here
    // (off while empty). File/env only; both are masked on GET /api/settings.
    CLAUDE_MEM_GROK_BOT_WEBHOOK_URL: '',
    CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET: '',
    // Optional Notion export: each new observation is upserted into a Notion
    // database. Off by default; a no-op until the token and database id are set.
    // The token is file/env only and masked on GET /api/settings.
    CLAUDE_MEM_NOTION_ENABLED: 'false',
    CLAUDE_MEM_NOTION_TOKEN: '',
    CLAUDE_MEM_NOTION_DATABASE_ID: '',
    CLAUDE_MEM_NOTION_AUTO_CREATE_PROPERTIES: 'true',
    // Optional Hindsight export: each new observation is retained into a
    // Hindsight memory bank, where Epimetheus (the pi coding agent's memory
    // extension) can recall it. Off by default; a no-op until the server URL
    // and bank id are set. The API key is file/env only and masked on
    // GET /api/settings.
    CLAUDE_MEM_HINDSIGHT_ENABLED: 'false',
    CLAUDE_MEM_HINDSIGHT_URL: 'http://localhost:8888',
    CLAUDE_MEM_HINDSIGHT_API_KEY: '',
    CLAUDE_MEM_HINDSIGHT_BANK_ID: 'claude-mem',
    // Optional gbrain export: each new observation is written as a page in the
    // gbrain brain the local `gbrain` command already uses. Off by default.
    // File/env only (not in the viewer schema, so POST /api/settings ignores them).
    CLAUDE_MEM_GBRAIN_ENABLED: 'false',
    CLAUDE_MEM_GBRAIN_BIN: 'gbrain',
    CLAUDE_MEM_GBRAIN_SLUG_PREFIX: 'claude-mem',
    // The owner's personal AI folder (src/services/personal-ai/folder.ts).
    // Empty means ~/personal-ai. File/env only: it decides where files about
    // the owner's life are written and read.
    CLAUDE_MEM_PERSONAL_AI_DIR: '',
    // Live Grok Bot Memory INDEX. Worker writes zz-claude-mem-inject.md as
    // observations land. Default on; no-op when no Grok Bot seats exist.
    CLAUDE_MEM_GROK_BOT_INJECT_ENABLED: 'true',
    CLAUDE_MEM_GROK_BOT_INJECT_AGENT_IDS: '*',
    CLAUDE_MEM_GROK_BOT_INJECT_TIER: 'episode',
    CLAUDE_MEM_GROK_BOT_INJECT_WINDOW: '80',
    CLAUDE_MEM_GROK_BOT_INJECT_FALLBACK: 'house',
    CLAUDE_MEM_GROK_BOT_INJECT_PLATFORM_SOURCE: '',
    CLAUDE_MEM_GROK_BOT_INJECT_PROJECTS_BY_AGENT: '',
    CLAUDE_MEM_GROK_BOT_INJECT_MAX_LINE_CHARS: '160',
    CLAUDE_MEM_GROK_BOT_INJECT_DEBOUNCE_MS: '1500',
    CLAUDE_MEM_GROK_BOT_INJECT_STANDING_LINE: '',
    CLAUDE_MEM_CCS_ALIGN_ENABLED: 'true',
    CLAUDE_MEM_CCS_ALIGN_VIEWER_IDS: 'ccs-align',
    // Copy of the Grok needle list (D6). Same episodic needles, seat-owned cache.
    CLAUDE_MEM_CCS_ALIGN_TRIGGER_TYPES: 'decision,bugfix,security_alert,sensitive',
    // Phase 2 rules-shadow patch stays a Prioritizer flag, not a silent /do (D8).
    CLAUDE_MEM_CCS_ALIGN_PATCH_SHADOWS: 'false',
    CLAUDE_MEM_QUEUE_ENGINE: 'sqlite',
    CLAUDE_MEM_REDIS_URL: '',
    CLAUDE_MEM_REDIS_HOST: '127.0.0.1',
    CLAUDE_MEM_REDIS_PORT: '6379',
    CLAUDE_MEM_REDIS_MODE: 'external',
    CLAUDE_MEM_QUEUE_REDIS_PREFIX: `claude_mem_${process.env.CLAUDE_MEM_WORKER_PORT ?? String(getDefaultWorkerPort())}`,
    CLAUDE_MEM_AUTH_MODE: 'api-key',
    CLAUDE_MEM_RUNTIME: 'worker',
    // Phase 1a (cmem-sdk rename): canonical server settings keys. Hooks read
    // these first; the legacy `*_BETA_*` defaults below remain so existing
    // settings.json files still resolve correctly.
    CLAUDE_MEM_SERVER_URL: `http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT ?? String(getDefaultServerPort())}`,  // Default server runtime URL — aligned with the per-install port fallback
    CLAUDE_MEM_SERVER_API_KEY: '',                          // Local hook API key, populated by installer when runtime=server
    CLAUDE_MEM_SERVER_PROJECT_ID: '',                       // Default Postgres project_id used by hooks when runtime=server
    CLAUDE_MEM_SERVER_BETA_URL: `http://127.0.0.1:${process.env.CLAUDE_MEM_SERVER_PORT ?? String(getDefaultServerPort())}`,  // Legacy server-beta runtime URL — aligned with the per-install port fallback
    CLAUDE_MEM_SERVER_BETA_API_KEY: '',                     // Legacy local hook API key (read as fallback when CLAUDE_MEM_SERVER_API_KEY unset)
    CLAUDE_MEM_SERVER_BETA_PROJECT_ID: '',                  // Legacy Postgres project_id (read as fallback when CLAUDE_MEM_SERVER_PROJECT_ID unset)
    CLAUDE_MEM_DEDUP_ENABLED: 'false',                      // #3038 — opt-in; Tier-0 exact auto-merge + Tier-1 review-only candidates
    CLAUDE_MEM_DEDUP_COSINE_THRESHOLD: '0.80',             // empirical near-dup sweet spot for short titles (F1≈0.95)
    CLAUDE_MEM_DEDUP_IDF_VETO_DF: '10',                   // token in <=10 project records vetoes the merge (Fellegi-Sunter blocking key)
    CLAUDE_MEM_DEDUP_MIN_SHARED_TOKENS: '2',             // >=2 shared tokens before cosine (kills sparse-vector noise)
    CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS: '10',            // cold-start gate: IDF unreliable below ~10 docs/project
    CLAUDE_MEM_DEDUP_MAX_SCAN: '2000',                  // per-insert candidate-scan cap (logged when exceeded)
    CLAUDE_MEM_DEDUP_MAX_BACKFILL_ROWS: '50000',        // dedup-scan skips a project with more rows than this (memory safety)
    CLAUDE_MEM_TOOL_USES_SEARCH_ENABLED: 'false',
    CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED: 'false',
    CLAUDE_MEM_TOOL_USES_RETENTION_DAYS: '0',           // 0 = keep forever (default); N = purge linked tool_uses older than N days at worker start
    CLAUDE_MEM_LOG_RETENTION_DAYS: '30',                // 30 days of daily logs; 0 = keep forever. Today's and yesterday's files are always kept
    CLAUDE_MEM_WORKER_AUTOSTART: 'true',                    // 'false' = the worker is managed externally: hooks, the MCP server and `start` use a running worker but never launch, kill or recycle one.
    // Daily update to the release the owner promotes. On by default; Claude
    // Code's DISABLE_AUTOUPDATER (unless FORCE_AUTOUPDATE_PLUGINS=1),
    // DISABLE_UPDATES and CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC also turn it
    // off, set in the environment or in the env block of Claude Code's user or
    // managed settings.
    CLAUDE_MEM_AUTO_UPDATE: 'true',                         // only 'true' (any case) is on; 'false' or any other value = never check for or install an update
    CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL: '',        // Empty = the built-in release switch (DEFAULT_PROMOTED_RELEASE_URL in src/services/auto-update/auto-update-check.ts), so a saved settings.json never pins it; tests and the sandbox run point it at a local server or a file:// path in settings.json, since the updater never reads its environment variable
    CLAUDE_MEM_PROJECT_NAME_SOURCE: 'path',                 // 'path' (default) = folder/git-root basename; 'git-remote' = stable org/repo slug from the git `origin` URL (survives directory renames). Opt-in; default preserves existing behavior.
    // Mirrors the worker formula above, 100 ports lower: 37600–37699 sits below
    // the worker (37700–37799) and the server runtime (37877+). 37677 on Windows.
    CLAUDE_MEM_WIRE_GATEWAY_PORT: String(37600 + ((process.getuid?.() ?? 77) % 100)),
    CLAUDE_MEM_WIRE_GATEWAY_HOST: '127.0.0.1',
    CLAUDE_MEM_WIRE_GATEWAY_AUTOSTART: 'true',             // worker starts the wire gateway at boot while routes.json has a route
    CLAUDE_MEM_WIRE_GATEWAY_DRAIN_TIMEOUT_MS: '600000',    // stop/restart waits this long for in-flight streams before force-closing
    CLAUDE_MEM_WIRE_GATEWAY_MAX_REQUEST_BYTES: '67108864', // 64 MiB: largest request body the relay reads; larger ones get a protocol-native 413
    CLAUDE_MEM_WIRE_GATEWAY_RETENTION_DAYS: '7',           // days of raw wire recordings (turns.jsonl) kept, when recording is consented to
    CLAUDE_MEM_WIRE_GATEWAY_RECORDING: '',                 // 'false' forces raw recording off; nothing here turns it on (consent.json decides)
    CLAUDE_MEM_WIRE_GATEWAY_OUTBOUND_REDACTION: 'false',   // routes without their own setting swap secrets for placeholders before the provider sees them
    CLAUDE_MEM_WIRE_GATEWAY_FORWARD_SUBSCRIPTION_SIGNINS: 'false', // 'true' lifts D4 locally: subscription sign-ins are forwarded instead of refused
    CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_MODE: 'false',         // routes without their own features.endlessMode fold finished work into one growing timeline (read at gateway start)
    CLAUDE_MEM_WIRE_GATEWAY_ENDLESS_ROW_FORMAT: 'timeline', // how the timeline shows each observation: timeline | observation | observation-with-narrative (read at gateway start)
    CLAUDE_MEM_WIRE_GATEWAY_MEMORY_INJECTION: 'true',      // captureSource:'wire' routes without their own features.memoryInjection get claude-mem context once per conversation (read at gateway start)
    CLAUDE_MEM_WIRE_GATEWAY_DURABLE_HEADER: 'true',        // captureSource:'wire' routes without their own features.durableHeader get the owner's rules as a cached system block, changed only at a turn start (read at gateway start)
    CLAUDE_MEM_WIRE_GATEWAY_CONTEXT_TIMEOUT_MS: '1500',    // how long a conversation's first request waits for that context (read at gateway start)
    CLAUDE_MEM_WIRE_GATEWAY_MEMORY_SEARCH_TOOL: 'false',   // routes without their own features.memorySearchTool get the hidden memory_search tool (extra billed rounds; read at gateway start)
    CLAUDE_MEM_WIRE_GATEWAY_OTLP: 'true',                  // POST /v1/traces takes OTLP/HTTP JSON spans (magpie, GenAI emitters) into memory capture; 'false' answers 404 (read at gateway start)
    CLAUDE_MEM_WIRE_GATEWAY_MAGPIE_RECORDINGS_DIR: '',     // magpie's gateway-conversations folder to follow into memory capture; '' = off (`claude-mem wire magpie enable` sets it; read at gateway start)
    CLAUDE_MEM_WIRE_GATEWAY_SHARED: 'false',               // 'true' = shared team gateway: a second, team listener (SHARED_HOST:SHARED_PORT) where every request needs a client key in the base URL (/k/<key>/r/<route>); capture goes to each key's claude-mem server runtime; CLAUDE_MEM_WIRE_GATEWAY_HOST stays loopback (read at gateway start)
    CLAUDE_MEM_WIRE_GATEWAY_SHARED_HOST: '0.0.0.0',        // shared mode: the team listener's address (every interface by default; a client key is always required there, loopback peers included)
    CLAUDE_MEM_WIRE_GATEWAY_SHARED_PORT: '',               // shared mode: the team listener's port, required when SHARED=true (the port a TLS proxy forwards to; never the loopback listener's)
    CLAUDE_MEM_WIRE_GATEWAY_ALLOW_IPS: '',                 // shared mode: IPs/CIDR ranges (comma or space separated) other computers may connect from, judged on the socket address only; '' = every address; a malformed entry lets nothing in (read at gateway start)
    CLAUDE_MEM_PINPOINT_BRIDGE_ENABLED: 'false',            // Opt-in Pinpoint runtime trace bridge (off by default).
    CLAUDE_MEM_PINPOINT_BRIDGE_SKIP_OBSERVER: 'false',      // Opt-in: skip passive Stop summarization when the Pinpoint bridge inserts a new trace observation.
    CLAUDE_MEM_PINPOINT_BRIDGE_MAX_CHARS: '1500',           // Hard character cap for scrubbed Pinpoint bridge summaries.
  };

  static getAllDefaults(): SettingsDefaults {
    return { ...this.DEFAULTS };
  }

  static defaultsForSettingsPath(settingsPath: string): SettingsDefaults {
    const defaults = { ...this.DEFAULTS };
    const dataDir = dirname(settingsPath);
    const workerPort = String(parseWorkerPortValue(process.env.CLAUDE_MEM_WORKER_PORT) ?? getDefaultWorkerPort(dataDir));
    const serverPort = process.env.CLAUDE_MEM_SERVER_PORT ?? String(getDefaultServerPort(dataDir));
    defaults.CLAUDE_MEM_WORKER_PORT = workerPort;
    defaults.CLAUDE_MEM_QUEUE_REDIS_PREFIX = `claude_mem_${workerPort}`;
    defaults.CLAUDE_MEM_SERVER_URL = `http://127.0.0.1:${serverPort}`;
    defaults.CLAUDE_MEM_SERVER_BETA_URL = `http://127.0.0.1:${serverPort}`;
    return defaults;
  }

  static get(key: keyof SettingsDefaults): string {
    const value = process.env[key] ?? this.DEFAULTS[key];
    if (key === 'CLAUDE_MEM_WORKER_HOST') {
      return this.normalizeLoopbackHost(value);
    }
    // Callers join the data dir into file paths, and fs reads a leading `~` as
    // a directory name, so expand it the way paths.ts resolves the data dir
    // (#3350). Otherwise an env value like `~/.claude-mem-work` sends the worker
    // settings to `<cwd>/~/.claude-mem-work/settings.json`.
    if (key === 'CLAUDE_MEM_DATA_DIR') {
      return expandHome(value);
    }
    return value;
  }

  // 'localhost' resolves IPv6-first on modern Windows resolvers while
  // server.listen(port, 'localhost') binds ::1 only, so the hook client and
  // the worker can land on different loopback families (#2992). Pin the
  // documented IPv4 loopback so every consumer of the setting agrees (the
  // worker's host here, the wire gateway's in its config.ts).
  static normalizeLoopbackHost(host: string): string {
    return host === 'localhost' ? '127.0.0.1' : host;
  }

  private static finalizeSettings(
    settings: SettingsDefaults,
    applyEnvOverrides: boolean,
    warn: (...args: unknown[]) => void = console.warn,
  ): SettingsDefaults {
    const result = applyEnvOverrides ? this.applyEnvOverrides(settings, warn) : settings;
    result.CLAUDE_MEM_WORKER_HOST = this.normalizeLoopbackHost(result.CLAUDE_MEM_WORKER_HOST);
    // The default points at <home>/.claude-mem, and fresh settings files persist
    // it, so a custom CLAUDE_MEM_DATA_DIR would still share the home install's
    // transcript watches. Only an explicitly configured path is kept as is.
    // The data dir is home-expanded the same way paths.ts resolves it, so every
    // reader of this setting gets one absolute path.
    const dataDir = result.CLAUDE_MEM_DATA_DIR?.trim();
    if (dataDir && result.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH === this.DEFAULTS.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH) {
      result.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH = join(expandHome(dataDir), 'transcript-watch.json');
    }
    return result;
  }

  static getInt(key: keyof SettingsDefaults): number {
    const value = this.get(key);
    return parseInt(value, 10);
  }

  static environmentOverride(key: string, warn: (...args: unknown[]) => void = console.warn): string | undefined {
    if (process.env[key] !== undefined) return process.env[key];
    if (key === 'CLAUDE_MEM_EMBEDDING_PROCESS_NICE') return process.env.CLAUDE_MEM_CHROMA_PROCESS_NICE;
    if (key === 'CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO') return process.env.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO;
    if (key === 'CLAUDE_MEM_EMBEDDING_MAX_THREADS') {
      const legacyThreads = process.env.CLAUDE_MEM_CHROMA_MAX_THREADS?.trim();
      return legacyThreads && legacyThreads !== '0' ? legacyThreads : undefined;
    }
    if (key !== 'CLAUDE_MEM_SEARCH_BY_MEANING') return undefined;
    if (process.env.CLAUDE_MEM_DISABLE_VECTOR_SEARCH?.trim().toLowerCase() === 'true') return 'false';
    if (process.env.CLAUDE_MEM_CHROMA_MODE?.trim().toLowerCase() === 'remote') {
      warnRemoteChromaUnsupportedOnce('env', warn);
      return 'false';
    }
    const legacyMeaning = process.env.CLAUDE_MEM_CHROMA_ENABLED;
    return legacyMeaning === 'true' || legacyMeaning === 'false' ? legacyMeaning : undefined;
  }

  /** Test seam to clear once-per-target remote Chroma warnings between isolated tests. */
  static resetRemoteChromaWarningsForTest(): void {
    warnedRemoteChromaTargets.clear();
  }

  private static applyEnvOverrides(
    settings: SettingsDefaults,
    warn: (...args: unknown[]) => void = console.warn,
  ): SettingsDefaults {
    const result = { ...settings };
    for (const key of Object.keys(this.DEFAULTS) as Array<keyof SettingsDefaults>) {
      const override = this.environmentOverride(key, warn);
      if (override !== undefined) result[key] = override;
    }
    return result;
  }

  static loadFromFile(
    settingsPath: string,
    applyEnvOverrides = true,
    options: { readOnly?: boolean; warn?: (...args: unknown[]) => void } = {},
  ): SettingsDefaults {
    const warn = options.warn ?? console.warn;
    const finalize = (settings: SettingsDefaults) => this.finalizeSettings(settings, applyEnvOverrides, warn);
    try {
      const defaults = this.defaultsForSettingsPath(settingsPath);
      if (!existsSync(settingsPath)) {
        if (!options.readOnly) {
          try {
            // Leave the key absent so an environment-only choice keeps working on later loads.
            const seeded: Partial<SettingsDefaults> = { ...defaults };
            delete seeded.CLAUDE_MEM_SEARCH_BY_MEANING;
            writeJsonFileAtomic(settingsPath, seeded, { mode: 0o600 });
            // A fresh file already holds the raised deadlines: nothing to move.
            for (const raised of CHANGED_SHIPPED_DEFAULTS) markSettingsMigrationDone(settingsPath, raised.markerTag);
            markSettingsMigrationDone(settingsPath, SEARCH_BY_MEANING_MIGRATION);
            markSettingsMigrationDone(settingsPath, SEARCH_DISTANCE_MIGRATION);
            // stderr, never stdout: this fires on the first boot in a fresh data
            // dir, and CLI commands like `start` promise machine-readable JSON
            // on stdout to the hook framework.
            warn('[SETTINGS] Created settings file with defaults:', settingsPath);
          } catch (error: unknown) {
            warn('[SETTINGS] Failed to create settings file, using in-memory defaults:', settingsPath, error instanceof Error ? error.message : String(error));
          }
        }
        return finalize(defaults);
      }

      const settingsData = readFileSync(settingsPath, 'utf-8');
      const settings = parseJsonWithBom<Record<string, any>>(settingsData);

      // Where claude-mem's keys live: the same rule every settings writer uses
      // (settings-document.ts), so a value written anywhere is read back here.
      let flatSettings: Record<string, any> = settingsTarget(settings);
      const hasNestedEnv = flatSettings !== settings;
      // Stale root CLAUDE_MEM_* copies beside a wrapped document are not the
      // user's peers: they are never kept, and never block the flatten below.
      const writableRoot = withoutStaleRootCopies(settings);
      const hasPeerRootKeys = hasNestedEnv && Object.keys(writableRoot).some((key) => key !== 'env');
      if (hasNestedEnv) {
        // A legacy file containing only `{ env: {...} }` can be flattened
        // safely. If it also contains peer root keys (hooks, permissions,
        // theme, etc.), retain the wrapper: flattening would destroy user data.
        if (!hasPeerRootKeys && !options.readOnly) {
          try {
            writeJsonFileAtomic(settingsPath, flatSettings, { mode: 0o600 });
            // stderr, never stdout — same JSON-on-stdout contract as above.
            warn('[SETTINGS] Migrated settings file from nested to flat schema:', settingsPath);
          } catch (error: unknown) {
            warn('[SETTINGS] Failed to auto-migrate settings file:', settingsPath, error instanceof Error ? error.message : String(error));
            // Continue with in-memory migration even if write fails
          }
        }
      }

      if (flatSettings.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES === LEGACY_TELEGRAM_TRIGGER_TYPES) {
        flatSettings = {
          ...flatSettings,
          CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES: this.DEFAULTS.CLAUDE_MEM_TELEGRAM_TRIGGER_TYPES,
        };

        if (!options.readOnly) {
          try {
            writeJsonFileAtomic(
              settingsPath,
              hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
              { mode: 0o600 },
            );
            // stderr, never stdout — same JSON-on-stdout contract as above.
            warn('[SETTINGS] Migrated Telegram trigger types off the legacy default:', settingsPath);
          } catch (error: unknown) {
            warn('[SETTINGS] Failed to migrate Telegram trigger types:', settingsPath, error instanceof Error ? error.message : String(error));
            // Continue with the in-memory migration even if the write fails
          }
        }
      }

      const pinnedModelAlias = aliasForPinnedShippedModel(flatSettings, settingsPath);
      if (pinnedModelAlias !== null) {
        const pinnedModel = String(flatSettings.CLAUDE_MEM_MODEL).trim();
        flatSettings = {
          ...flatSettings,
          CLAUDE_MEM_MODEL: pinnedModelAlias,
        };

        if (!options.readOnly) {
          try {
            writeJsonFileAtomic(
              settingsPath,
              hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
              { mode: 0o600 },
            );
            // stderr, never stdout — same JSON-on-stdout contract as above.
            warn(
              `[SETTINGS] Migrated Claude model off the pinned ${pinnedModel} to ${pinnedModelAlias}:`,
              settingsPath,
            );
          } catch (error: unknown) {
            warn('[SETTINGS] Failed to migrate the pinned Claude model:', settingsPath, error instanceof Error ? error.message : String(error));
            // Continue with the in-memory migration even if the write fails
          }
        }
      }

      if (hasRetiredOpenRouterDefault(flatSettings)) {
        const retiredModel = String(flatSettings.CLAUDE_MEM_OPENROUTER_MODEL).trim();
        flatSettings = {
          ...flatSettings,
          CLAUDE_MEM_OPENROUTER_MODEL: this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL,
        };

        if (!options.readOnly) {
          try {
            writeJsonFileAtomic(
              settingsPath,
              hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
              { mode: 0o600 },
            );
            // stderr, never stdout — same JSON-on-stdout contract as above.
            warn(
              `[SETTINGS] Migrated OpenRouter model off the retired default ${retiredModel} to ${this.DEFAULTS.CLAUDE_MEM_OPENROUTER_MODEL}:`,
              settingsPath,
            );
          } catch (error: unknown) {
            warn('[SETTINGS] Failed to migrate the retired OpenRouter model:', settingsPath, error instanceof Error ? error.message : String(error));
            // Continue with the in-memory migration even if the write fails
          }
        }
      }

      const rewrittenHubUrl = migratedCloudSyncHubUrl(flatSettings.CLAUDE_MEM_CLOUD_SYNC_HUB_URL);
      if (rewrittenHubUrl !== null) {
        flatSettings = {
          ...flatSettings,
          CLAUDE_MEM_CLOUD_SYNC_HUB_URL: rewrittenHubUrl,
        };

        if (!options.readOnly) {
          try {
            writeJsonFileAtomic(
              settingsPath,
              hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
              { mode: 0o600 },
            );
            warn('[SETTINGS] Migrated cloud sync hub URL to', rewrittenHubUrl, 'from a retired hub host:', settingsPath);
          } catch (error: unknown) {
            warn('[SETTINGS] Failed to migrate cloud sync hub URL:', settingsPath, error instanceof Error ? error.message : String(error));
          }
        }
      }

      for (const raised of CHANGED_SHIPPED_DEFAULTS) {
        if (existsSync(migrationMarkerPath(settingsPath, raised.markerTag))) continue;
        // A default that did not change on this platform has nothing to move.
        if (this.DEFAULTS[raised.key] === raised.legacy) continue;
        if (flatSettings[raised.key] !== raised.legacy) {
          if (!options.readOnly) markSettingsMigrationDone(settingsPath, raised.markerTag);
          continue;
        }
        // A read-only load never writes, so a key that must be saved first
        // keeps its old value until a writable load (the worker's) moves it.
        if (options.readOnly && raised.applyOnlyWhenSaved) continue;
        const beforeMove = flatSettings;
        flatSettings = {
          ...flatSettings,
          [raised.key]: this.DEFAULTS[raised.key],
        };

        if (!options.readOnly) {
          try {
            writeJsonFileAtomic(
              settingsPath,
              hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
              { mode: 0o600 },
            );
            markSettingsMigrationDone(settingsPath, raised.markerTag);
            // stderr, never stdout — same JSON-on-stdout contract as above.
            warn(
              `[SETTINGS] Migrated ${raised.key} off the old ${raised.legacy}${raised.unit} default to ${this.DEFAULTS[raised.key]}${raised.unit}:`,
              settingsPath,
            );
          } catch (error: unknown) {
            // Deadlines continue with the in-memory move even if the write
            // fails; a key that must be saved first keeps the file's value.
            // With no marker, the next load tries the rewrite again.
            if (raised.applyOnlyWhenSaved) flatSettings = beforeMove;
            const reported = `${raised.key}\0${settingsPath}`;
            if (!settingsMigrationFailuresReported.has(reported)) {
              settingsMigrationFailuresReported.add(reported);
              warn(
                raised.applyOnlyWhenSaved
                  ? `[SETTINGS] Failed to migrate ${raised.key}; keeping the saved ${raised.legacy} (reported once per process):`
                  : `[SETTINGS] Failed to migrate ${raised.key}; using the new default in memory (reported once per process):`,
                settingsPath,
                error instanceof Error ? error.message : String(error),
              );
            }
          }
        }
      }

      const persistedDisableVector = coercePersistedSettingValue(flatSettings.CLAUDE_MEM_DISABLE_VECTOR_SEARCH);
      const persistedChromaMode = coercePersistedSettingValue(flatSettings.CLAUDE_MEM_CHROMA_MODE);
      const legacyDisabledVector = typeof persistedDisableVector === 'string' && persistedDisableVector.trim().toLowerCase() === 'true';
      const legacyRemoteChroma = typeof persistedChromaMode === 'string' && persistedChromaMode.trim().toLowerCase() === 'remote';
      const legacyChromaDisabled = coercePersistedSettingValue(flatSettings.CLAUDE_MEM_CHROMA_ENABLED) === 'false';
      const explicitMeaningSetting = flatSettings.CLAUDE_MEM_SEARCH_BY_MEANING !== undefined;

      if (!explicitMeaningSetting && legacyRemoteChroma) {
        warnRemoteChromaUnsupportedOnce(settingsPath, warn);
      }

      // Carry over legacy Chroma pacing knobs when the renamed embedding knobs are absent.
      if (flatSettings.CLAUDE_MEM_EMBEDDING_PROCESS_NICE === undefined && flatSettings.CLAUDE_MEM_CHROMA_PROCESS_NICE !== undefined) {
        flatSettings = { ...flatSettings, CLAUDE_MEM_EMBEDDING_PROCESS_NICE: flatSettings.CLAUDE_MEM_CHROMA_PROCESS_NICE };
      }
      if (flatSettings.CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO === undefined && flatSettings.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO !== undefined) {
        flatSettings = { ...flatSettings, CLAUDE_MEM_EMBEDDING_BACKFILL_PAUSE_RATIO: flatSettings.CLAUDE_MEM_CHROMA_BACKFILL_PAUSE_RATIO };
      }
      const persistedMaxThreads = coercePersistedSettingValue(flatSettings.CLAUDE_MEM_CHROMA_MAX_THREADS);
      const legacyMaxThreads = typeof persistedMaxThreads === 'number' && Number.isFinite(persistedMaxThreads)
        ? String(persistedMaxThreads)
        : typeof persistedMaxThreads === 'string'
          ? persistedMaxThreads.trim()
          : '';
      if (flatSettings.CLAUDE_MEM_EMBEDDING_MAX_THREADS === undefined && legacyMaxThreads && legacyMaxThreads !== '0') {
        flatSettings = { ...flatSettings, CLAUDE_MEM_EMBEDDING_MAX_THREADS: legacyMaxThreads };
      }

      if (!explicitMeaningSetting && (legacyDisabledVector || legacyRemoteChroma)) {
        flatSettings = { ...flatSettings, CLAUDE_MEM_SEARCH_BY_MEANING: 'false' };
        if (!options.readOnly && !existsSync(migrationMarkerPath(settingsPath, SEARCH_BY_MEANING_MIGRATION))) {
          try {
            writeJsonFileAtomic(
              settingsPath,
              hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
              { mode: 0o600 },
            );
            markSettingsMigrationDone(settingsPath, SEARCH_BY_MEANING_MIGRATION);
          } catch (error: unknown) {
            warn('[SETTINGS] Failed to save the keyword-only search setting:', settingsPath,
              error instanceof Error ? error.message : String(error));
          }
        }
      } else if (!existsSync(migrationMarkerPath(settingsPath, SEARCH_BY_MEANING_MIGRATION))) {
        if (!explicitMeaningSetting && legacyChromaDisabled) {
          flatSettings = { ...flatSettings, CLAUDE_MEM_SEARCH_BY_MEANING: 'false' };
          if (!options.readOnly) {
            try {
              writeJsonFileAtomic(
                settingsPath,
                hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
                { mode: 0o600 },
              );
              markSettingsMigrationDone(settingsPath, SEARCH_BY_MEANING_MIGRATION);
            } catch (error: unknown) {
              // Keep keyword-only in memory and let the next writable load try again.
              warn('[SETTINGS] Failed to save the keyword-only search setting:', settingsPath,
                error instanceof Error ? error.message : String(error));
            }
          }
        } else if (!options.readOnly) {
          markSettingsMigrationDone(settingsPath, SEARCH_BY_MEANING_MIGRATION);
        }
      }

      if (!existsSync(migrationMarkerPath(settingsPath, SEARCH_DISTANCE_MIGRATION))) {
        const legacy = flatSettings.CLAUDE_MEM_SEARCH_MAX_DISTANCE;
        const hasCutoff = typeof legacy === 'number' || (typeof legacy === 'string' && legacy.trim() !== '');
        if (hasCutoff) {
          flatSettings = { ...flatSettings, CLAUDE_MEM_SEARCH_MAX_DISTANCE: defaults.CLAUDE_MEM_SEARCH_MAX_DISTANCE };
          if (!options.readOnly) {
            try {
              writeJsonFileAtomic(settingsPath, hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings, { mode: 0o600 });
              markSettingsMigrationDone(settingsPath, SEARCH_DISTANCE_MIGRATION);
              warn('[SETTINGS] Reset the Chroma CLAUDE_MEM_SEARCH_MAX_DISTANCE cutoff. Set it again using cosine distance:', settingsPath);
            } catch (error) {
              const reported = `${SEARCH_DISTANCE_MIGRATION}\0${settingsPath}`;
              if (!settingsMigrationFailuresReported.has(reported)) {
                settingsMigrationFailuresReported.add(reported);
                warn('[SETTINGS] Could not save the cosine-distance migration. The old Chroma cutoff is disabled in memory:', settingsPath,
                  error instanceof Error ? error.message : String(error));
              }
            }
          }
        } else if (!options.readOnly) {
          markSettingsMigrationDone(settingsPath, SEARCH_DISTANCE_MIGRATION);
        }
      }

      const result: SettingsDefaults = { ...defaults };
      for (const key of Object.keys(defaults) as Array<keyof SettingsDefaults>) {
        if (flatSettings[key] !== undefined) {
          result[key] = listSettingAsText(key, coercePersistedSettingValue(flatSettings[key])) as string;
        }
      }
      return finalize(result);
    } catch (error: unknown) {
      warn('[SETTINGS] Failed to load settings, using defaults:', settingsPath, error instanceof Error ? error.message : String(error));
      const defaults = this.defaultsForSettingsPath(settingsPath);
      return finalize(defaults);
    }
  }
}
