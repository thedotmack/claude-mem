import type { SettingsDefaults } from './SettingsDefaultsManager.js';
import { parseContextCountValue } from './context-count.js';
import { parseSearchMaxDistance, parseSearchRecencyWindowMs } from './search-settings.js';
import {
  AGY_CLI_EFFORTS, CLAUDE_EFFORTS, CODEX_REASONING_EFFORTS, OPENAI_COMPAT_REASONING_EFFORTS, OPENROUTER_REASONING_EFFORTS,
  CLAUDE_AUTH_METHODS, QUOTA_FALLBACK_OPTIONS, SELECTABLE_PROVIDERS, type ClaudeAuthMethod, type SelectableProvider,
} from '../ui/provider-options.js';
import { WORK_VIEW_AGENT_OPTIONS } from './work-view-agent-options.js';

export const SETTINGS_GROUPS = ['start', 'next-session', 'record-and-summarize', 'search', 'privacy', 'backups', 'appearance', 'advanced'] as const;
export type SettingsGroup = typeof SETTINGS_GROUPS[number];
export const PRESET_IDS = ['standard', 'lower-cost', 'thorough'] as const;
export type PresetId = typeof PRESET_IDS[number];

type Option = { value: string; label: string };
export type SettingKind =
  | { kind: 'boolean' | 'secret' | 'readonly' }
  | { kind: 'text' | 'list'; maxLength?: number }
  | { kind: 'select'; options: readonly Option[]; allowCustom?: boolean }
  | { kind: 'count' | 'number'; min: number; max?: number; allowEmpty?: boolean };

export type SettingDefinition = SettingKind & {
  group: SettingsGroup;
  label: string;
  help: string;
  restart: boolean;
  fileOnly: boolean;
  secret: boolean;
  visibleFor?: readonly SelectableProvider[];
  presets?: Readonly<Partial<Record<PresetId, string | 'default'>>>;
};

/**
 * Floor for the CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW override. Prompt
 * scaffolding alone is on the order of 1k tokens, so below this no budget
 * produces a request that fits (PR #3516 review); a smaller override is a
 * misconfiguration and is clamped up with a warning.
 */
export const MIN_CONTEXT_WINDOW_TOKENS = 8_192;
/** Fewer cannot hold an observation or a summary; more is a typo. */
export const OBSERVER_MAX_OUTPUT_TOKENS_BOUNDS = { min: 256, max: 1_000_000 } as const;

export const PROVIDER_LABELS: Record<SelectableProvider, string> = {
  claude: 'Claude',
  gemini: 'Gemini (uses API key)',
  openrouter: 'OpenRouter / claude-mem observer',
  codex: 'Codex (uses your ChatGPT subscription)',
  'openai-compatible': 'OpenAI-compatible endpoint',
  'agy-cli': 'Antigravity CLI (local agy login)',
};

const claudeAuthLabels: Record<ClaudeAuthMethod, string> = {
  subscription: 'subscription (Claude account login)',
  'api-key': 'api-key (ANTHROPIC_API_KEY)',
  gateway: 'gateway (custom endpoint + token)',
  cli: 'cli (Claude Code credentials)',
};

const effortLabels: Record<typeof CODEX_REASONING_EFFORTS[number], string> = {
  none: 'None (reasoning off)', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High',
  xhigh: 'Extra high', max: 'Maximum', ultra: 'Ultra',
};

function efforts(values: readonly (keyof typeof effortLabels)[], empty: string): Option[] {
  return [{ value: '', label: empty }, ...values.map(value => ({ value, label: effortLabels[value] }))];
}

function field(group: SettingsGroup, label: string, help: string, control: SettingKind,
  flags: Partial<Pick<SettingDefinition, 'restart' | 'fileOnly' | 'secret' | 'visibleFor' | 'presets'>> = {}): SettingDefinition {
  return { ...control, group, label, help, restart: false, fileOnly: false, secret: false, ...flags };
}

function options(labels: Record<string, string>): Option[] {
  return Object.entries(labels).map(([value, label]) => ({ value, label }));
}

const boolean = { kind: 'boolean' } as const;
const text = { kind: 'text' } as const;
const readonly = { kind: 'readonly' } as const;
const secret = { kind: 'secret' } as const;
const restart = { restart: true };
const operational = { restart: true, fileOnly: true };

export const SETTINGS_SCHEMA = {
  CLAUDE_MEM_CONTEXT_OBSERVATIONS: field('next-session', "Observations",
    "Number of recent observations to include in context ({min}-{max})", { kind: 'count', min: 0, max: 200 }, { presets: { standard: 'default', 'lower-cost': '25', thorough: '100' } }),
  CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES: field('next-session', 'Include all sources at session start',
    'Show observations from Claude, Codex, and other harnesses in startup context', boolean),
  CLAUDE_MEM_CONTEXT_SESSION_COUNT: field('next-session', "Sessions",
    "Maximum number of session summary entries in the startup timeline ({min}-{max})", { kind: 'count', min: 0, max: 50 }, { presets: { standard: 'default', 'lower-cost': '5', thorough: '20' } }),
  CLAUDE_MEM_CONTEXT_FULL_COUNT: field('next-session', "Full observations count",
    "How many observations show expanded details ({min}-{max})", { kind: 'count', min: 0, max: 20 }, { presets: { standard: 'default', 'lower-cost': '0', thorough: '5' } }),
  CLAUDE_MEM_CONTEXT_FULL_FIELD: field('next-session', 'Field',
    'Which field to expand for full observations', { kind: 'select', options: options({"narrative": "Narrative", "facts": "Facts"}) }),
  CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS: field('next-session', 'Read cost',
    'Tokens to read this observation', boolean),
  CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS: field('next-session', 'Work investment',
    'Tokens spent creating this observation', boolean),
  CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY: field('next-session', 'Include last summary',
    "Expand the latest session summary when it has details and is at least as recent as the latest observation.", boolean),
  CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE: field('next-session', 'Include last message',
    "Include the last assistant reply from the most recent prior Claude Code session found in the observations, when its transcript is available.", boolean),
  CLAUDE_MEM_FILE_READ_GATE_ENABLED: field('next-session', 'Block full-file reads',
    'In Claude Code, guide the main agent to code outlines and observations when it tries to read an entire eligible workspace file of at least 32 KiB with up-to-date history. Targeted reads remain available.', boolean),
  CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT: field('next-session', "Show terminal output",
    "Show the startup memory banner in the terminal on supported clients.", boolean),
  CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY: field('next-session', "Main agent only",
    "Exclude observations created by subagents from startup context. Turn this off to include them.", boolean),
  CLAUDE_MEM_BRANCH_SCOPED_MEMORY: field('next-session', 'Branch-scoped memory',
    "In a git checkout, leave memories made on your other unmerged local branches out of startup context and search. Merged, deleted and non-git work stays visible.", boolean),
  CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED: field('next-session', "Memory instructions",
    "Add memory-search guidance to the MCP instructions and the Rules + Tools file.", boolean),
  CLAUDE_MEM_TOP_OF_MIND: field('next-session', 'Top of mind',
    'Before each prompt, check your how-to graph and the rules and tools you marked as top of mind against it with one quick call to your memory model, and add the ones that fit. Nothing is marked, nothing is asked. Turn this off to skip the check on every prompt.', boolean),
  CLAUDE_MEM_TOP_OF_MIND_LAYER3: field('next-session', 'Learn missing how-to steps',
    'When a prompt, or an agent\'s own top-of-mind check or memory search, asks for a job your how-to graph does not cover, your memory observer re-observes that turn and earlier ones after it ends, and the observation it writes is saved as a how-to node. Turn this off to never re-observe.', boolean),
  CLAUDE_MEM_WELCOME_HINT_ENABLED: field('next-session', "Welcome hint",
    "Show the welcome hint for projects with no observations and allow eligible Claude-Mem messages at startup.", boolean),
  CLAUDE_MEM_OBSERVER_ENABLED: field('record-and-summarize', 'Memory capture',
    'Generate new observations and session summaries with the selected AI provider. Turn this off to stop those capture calls; existing memories, search, and SessionStart context remain available.', boolean),
  CLAUDE_MEM_PROVIDER: field('record-and-summarize', 'AI Provider',
    'Choose the provider that generates observations: Claude (via Agent SDK), Gemini (via REST API), OpenRouter (also used by the claude-mem observer), Codex (your ChatGPT subscription), Antigravity CLI (local agy login), or any OpenAI-compatible endpoint', { kind: 'select', options: SELECTABLE_PROVIDERS.map(value => ({ value, label: PROVIDER_LABELS[value] })) }),
  CLAUDE_MEM_PROVIDER_BY_SOURCE: field('record-and-summarize', "Provider by source",
    "Map session sources to providers in JSON. Leave blank to use the selected provider for every source.", text),
  CLAUDE_MEM_MODEL: field('record-and-summarize', 'Claude Model',
    'Claude model used for generating observations', { kind: 'select', options: options({"haiku": "haiku (fastest)", "sonnet": "sonnet (balanced)", "opus": "opus (highest quality)"}), allowCustom: true }, { visibleFor: ['claude'] }),
  CLAUDE_MEM_CLAUDE_AUTH_METHOD: field('record-and-summarize', 'Claude Auth Method',
    "Records the authentication method chosen during setup. The Claude observer can use the Claude Code login or credentials from the Claude-Mem .env file. An API key or gateway configured there takes precedence over the login, including when Claude is the fallback provider.", { kind: 'select', options: CLAUDE_AUTH_METHODS.map(value => ({ value, label: claudeAuthLabels[value] })) }, { visibleFor: ['claude'] }),
  CLAUDE_MEM_OBSERVER_EFFORT: field('record-and-summarize', 'Claude effort',
    "How much work Claude puts into observer replies, thinking included. Leave blank for the model's default. Low keeps thinking short on models that always think, such as Opus 5.6 and Sonnet 5.6.", { kind: 'select', options: efforts(CLAUDE_EFFORTS, 'Default') }, { visibleFor: ['claude'] }),
  CLAUDE_MEM_CODEX_MODEL: field('record-and-summarize', 'Codex Model',
    'Optional model available through your Codex subscription; leave empty for the Codex default. Run codex login before starting the worker.', text, { visibleFor: ['codex'] }),
  CLAUDE_MEM_CODEX_REASONING_EFFORT: field('record-and-summarize', "Codex reasoning effort",
    "Choose how much reasoning Codex uses. Leave blank for its default.", { kind: 'select', options: efforts(CODEX_REASONING_EFFORTS, 'Default') }, { visibleFor: ['codex'] }),
  CLAUDE_MEM_AGY_CLI_MODEL: field('record-and-summarize', 'Antigravity CLI Model',
    'Optional model available through your Antigravity CLI login; leave empty for the agy CLI default. Run agy login before starting the worker.', text, { visibleFor: ['agy-cli'] }),
  CLAUDE_MEM_AGY_CLI_REASONING_EFFORT: field('record-and-summarize', 'Antigravity CLI effort',
    'Choose how much reasoning Antigravity CLI uses (--effort). Leave blank for its default.', { kind: 'select', options: efforts(AGY_CLI_EFFORTS, 'Default') }, { visibleFor: ['agy-cli'] }),
  CLAUDE_MEM_GEMINI_API_KEY: field('record-and-summarize', "Gemini API Key",
    "Your Google AI Studio API key (or set GEMINI_API_KEY env var)", secret, { visibleFor: ['gemini'], secret: true }),
  CLAUDE_MEM_GEMINI_MODEL: field('record-and-summarize', 'Gemini Model',
    'Gemini model used for generating observations', { kind: 'select', options: options({"gemini-flash-latest": "gemini-flash-latest (default, latest GA Flash)", "gemini-flash-lite-latest": "gemini-flash-lite-latest (latest GA Flash-Lite)", "gemini-3.5-flash": "gemini-3.5-flash", "gemini-3.1-flash-lite": "gemini-3.1-flash-lite", "gemini-3-flash-preview": "gemini-3-flash-preview (preview)"}) }, { visibleFor: ['gemini'] }),
  CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED: field('record-and-summarize', 'Rate Limiting',
    'Space out Gemini observer requests based on the model. Turning this off removes the local delay. Gemini still applies its own limits.', boolean, { visibleFor: ['gemini'] }),
  CLAUDE_MEM_OPENROUTER_API_KEY: field('record-and-summarize', "OpenRouter API Key",
    "Your OpenRouter API key (or set OPENROUTER_API_KEY env var)", secret, { visibleFor: ['openrouter'], secret: true }),
  CLAUDE_MEM_OPENROUTER_MODEL: field('record-and-summarize', 'OpenRouter Model',
    'Model identifier from openrouter.ai/models (e.g., anthropic/claude-haiku-4.5, google/gemini-2.5-flash)', text, { visibleFor: ['openrouter'] }),
  CLAUDE_MEM_OPENROUTER_BASE_URL: field('record-and-summarize', "OpenRouter Base URL",
    "Configure the endpoint in settings.json or the worker environment. If empty, use OPENROUTER_BASE_URL when set, then openrouter.ai.", readonly, { visibleFor: ['openrouter'], fileOnly: true }),
  CLAUDE_MEM_OPENROUTER_REASONING_EFFORT: field('record-and-summarize', 'Reasoning effort',
    'Set the reasoning effort for observation requests sent to openrouter.ai. Summary turns cap a set effort at low. Leave blank to ask OpenRouter to disable reasoning.', { kind: 'select', options: efforts(OPENROUTER_REASONING_EFFORTS, 'Off (default)') }, { visibleFor: ['openrouter'] }),
  CLAUDE_MEM_OPENROUTER_SITE_URL: field('record-and-summarize', 'Site URL (Optional)',
    'Your site URL for OpenRouter analytics (optional)', text, { visibleFor: ['openrouter'] }),
  CLAUDE_MEM_OPENROUTER_APP_NAME: field('record-and-summarize', 'App Name (Optional)',
    'Your app name for OpenRouter analytics (optional)', text, { visibleFor: ['openrouter'] }),
  CLAUDE_MEM_OPENAI_COMPAT_PRESET: field('record-and-summarize', "Endpoint preset",
    "Configure this outside the viewer. Presets can supply a base URL and a default model. Explicit settings take precedence.", readonly, { visibleFor: ['openai-compatible'], fileOnly: true }),
  CLAUDE_MEM_OPENAI_COMPAT_BASE_URL: field('record-and-summarize', "Base URL",
    "Configure the endpoint in settings.json or the worker environment. Leave blank if the selected preset supplies an endpoint.", readonly, { visibleFor: ['openai-compatible'], fileOnly: true }),
  CLAUDE_MEM_OPENAI_COMPAT_API_KEY: field('record-and-summarize', "Compatible endpoint API key",
    "Local endpoints can leave this blank if they accept requests without a key.", secret, { visibleFor: ['openai-compatible'], fileOnly: true, secret: true }),
  CLAUDE_MEM_OPENAI_COMPAT_MODEL: field('record-and-summarize', 'Model',
    "Model ID for the observer. Leave blank to use the configured or preset default, if available. When Model from session is on, the model chosen in the host session overrides this setting.", text, { visibleFor: ['openai-compatible'] }),
  CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL: field('record-and-summarize', 'Implicit default model override',
    'Leave blank to use the preset default, or the last model served by this endpoint when host or session model selection is enabled. Enter none to disable the implicit default, or enter a model ID to override it.', text, { visibleFor: ['openai-compatible'] }),
  CLAUDE_MEM_OPENAI_COMPAT_REASONING: field('record-and-summarize', 'Reasoning',
    'Off asks the endpoint to disable reasoning. On uses the endpoint default for the initial request. An explicit reasoning effort takes precedence.', { kind: 'select', options: options({"": "Off (default)", "off": "Off", "on": "On (endpoint decides)"}) }, { visibleFor: ['openai-compatible'] }),
  CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT: field('record-and-summarize', 'Reasoning effort',
    'Select an effort supported by your model to override the reasoning setting for the observer and API agent. Summary turns cap a set effort at low.', { kind: 'select', options: efforts(OPENAI_COMPAT_REASONING_EFFORTS, 'No override') }, { visibleFor: ['openai-compatible'] }),
  CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW: field('record-and-summarize', "Observer context window",
    "Set the window used to budget observer prompts (minimum {min} tokens). Leave blank to use the known model window or a built-in fallback.", { kind: 'count', min: MIN_CONTEXT_WINDOW_TOKENS, allowEmpty: true }),
  CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS: field('record-and-summarize', "Observer output cap",
    "Token budget for each HTTP observer reply ({min}-{max}). OpenRouter can add a separate reasoning budget.", { kind: 'count', ...OBSERVER_MAX_OUTPUT_TOKENS_BOUNDS }, { visibleFor: ['gemini', 'openrouter', 'openai-compatible'], presets: { standard: 'default', 'lower-cost': '3072', thorough: '8192' } }),
  CLAUDE_MEM_FIELD_CONDENSE_ENABLED: field('record-and-summarize', 'Summarize long tool outputs',
    'For providers that summarize long tool outputs, turning this off skips the extra call and cuts those outputs, losing some details.', boolean),
  CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED: field('record-and-summarize', 'Keep conversation transcripts',
    'Keep the words of each turn on this computer so search can show the conversation behind a memory. Turning this off stops keeping new turns.', boolean),
  CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED: field('record-and-summarize', 'Archive transcript events',
    'Requires Memory capture and Keep conversation transcripts. Save messages, tool inputs and results locally with gzip and a SQLite text index. Archiving does not sync data or call a model. Search can return excerpts to your agent.', boolean),
  CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED: field('record-and-summarize', 'Conversation signals',
    'After each turn, make one extra observer call to note corrections, commitments, frustration and overconfident claims. Turning this off skips that call.', boolean),
  CLAUDE_MEM_SKIP_TOOLS: field('record-and-summarize', 'Tools excluded from recording',
    'Enter tool names separated by commas.', { kind: 'list' }),
  CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER: field('record-and-summarize', 'Quota Fallback',
    'Use this provider for new capture while the primary provider is unavailable, if the fallback can serve. Claude is the default and needs a login or key. If no provider can take the work, capture is skipped.', { kind: 'select', options: QUOTA_FALLBACK_OPTIONS.map(value => ({ value, label: value === 'off' ? 'Off' : PROVIDER_LABELS[value] })) }),
  CLAUDE_MEM_QUOTA_FALLBACK_MODEL: field('record-and-summarize', 'Fallback Claude Model',
    'Claude model for fallback runs only. Blank uses the Claude Model setting and tier routing.', text),
  CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD: field('record-and-summarize', 'Claude Credential Fallback',
    'For a Claude observer: the other credential to run on while the primary one is held for quota, tried before the Quota Fallback provider. Subscription: a spent ANTHROPIC_API_KEY (e.g. credit balance too low) hands over to your Claude Code login, still protected by the quota guard. API key: a login that is spent or paused by the quota guard hands over to ANTHROPIC_FALLBACK_API_KEY in ~/.claude-mem/.env, billed per request. Either returns to the primary once it recovers; neither applies under ANTHROPIC_BASE_URL.', { kind: 'select', options: options({"": "Off", "subscription": "Subscription (Claude Code login)", "api-key": "API key (ANTHROPIC_FALLBACK_API_KEY)"}) }),
  CLAUDE_MEM_SEARCH_BY_MEANING: field('search', 'Search by meaning',
    'Find memories by meaning. The model runs locally unless you opt in to sending memories and queries to an embedding provider. Turn this off for keyword search only.', boolean, restart),
  CLAUDE_MEM_SEARCH_HYBRID_FUSION: field('search', 'Hybrid fusion',
    'Combine keyword matches with search by meaning in relevance order. Turn this off to rank relevance-ordered search by meaning alone, so weak keyword matches cannot outrank the top semantic hits. Keyword-only search, empty categories and a meaning search that matched nothing still answer from keywords.', boolean, restart),
  CLAUDE_MEM_SEARCH_RECENCY_DAYS: field('search', "Search recency in days",
    "Age limit in days for search by meaning and the keyword results that supplement it. Keyword-only fallback has no default age limit. Leave blank for the default window or enter 0 to remove the age limit.", { kind: 'count', min: 0, allowEmpty: true }, restart),
  CLAUDE_MEM_SEARCH_MAX_DISTANCE: field('search', "Maximum search distance",
    "Filter matches by meaning by cosine distance, from 0 to 2. Leave blank to disable the cutoff.", { kind: 'number', min: 0, allowEmpty: true }, restart),
  CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: field('privacy', 'Keep images',
    'Keep the screenshots and images your agent reads or makes, so they show on your requests in My Work. Images stay on this computer until their event is deleted. With Cloud Sync on, they are also uploaded privately to your cmem.ai account. This switch never sends images to an AI model. Turning it off stops keeping new images; images already kept stay.', boolean),
  CLAUDE_MEM_REPO_RECALL_PAUSED: field('privacy', 'Pause repository recall',
    'Stop adding local paths and symbols to model prompts. Indexing continues. Enroll folders with claude-mem repo-index setup or stop maintenance with claude-mem repo-index disable.', boolean),
  CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS: field('privacy', 'Share file previews in Review Stack',
    'Add thumbnails of saved PNG, JPEG and WebP deliverables to your review cards, including older files. Shared My Work syncs these thumbnails to your account. Turning this off stops adding previews.', boolean),
  CLAUDE_MEM_REDACT_ENABLED: field('privacy', "Redact sensitive text",
    "Redact secrets in new eligible content.", boolean),
  CLAUDE_MEM_REDACT_GENERIC_ENABLED: field('privacy', "Redact common secret patterns",
    "Redact common credential patterns in new eligible content. Requires redaction.", boolean),
  CLAUDE_MEM_EXCLUDED_PROJECTS: field('privacy', "Excluded projects",
    "Comma-separated glob patterns for project paths to exclude from capture.", { kind: 'list' }),
  CLAUDE_MEM_BACKUP_ENABLED: field('backups', 'Automatic snapshots',
    'Snapshot the database on a schedule (restart the worker to apply)', boolean, restart),
  CLAUDE_MEM_BACKUP_INTERVAL_HOURS: field('backups', "Interval (hours)",
    "Hours between automatic snapshots ({min}-{max})", { kind: 'number', min: 1, max: 168 }, restart),
  CLAUDE_MEM_BACKUP_RETAIN_COUNT: field('backups', "Snapshots to keep",
    "How many local snapshots to retain before old ones are deleted ({min}-{max})", { kind: 'count', min: 1, max: 100 }, restart),
  CLAUDE_MEM_WORK_VIEW_AGENT: field('advanced', 'My Work refresh agent',
    "Runs the refresh that groups, reviews and titles your work, on that agent's own login. It does not change the AI provider that writes memories. If that provider is an API, following it uses the first signed-in agent.", { kind: 'select', options: WORK_VIEW_AGENT_OPTIONS }),
  CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT: field('advanced', 'My Work Claude effort',
    "Effort for My Work refresh steps on Claude Code and for card summaries written by Claude Code. Leave blank for each model's default, except summaries on Opus or Sonnet 5.5 and 5.6 model IDs, which use low.", { kind: 'select', options: efforts(CLAUDE_EFFORTS, 'Default') }),
  CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER: field('advanced', 'My Work summary provider',
    'Claude Code uses your sign-in and asks to turn thinking off where supported. Leave empty to use OpenRouter only when it is the primary observer provider. Selecting a provider may use quota or incur charges.', { kind: 'select', options: options({"": "OpenRouter when it is the primary provider", "claude": "Claude Code", "openrouter": "OpenRouter", "openai-compatible": "OpenAI-compatible endpoint", "off": "Off (recorded wording only)"}) }),
  CLAUDE_MEM_WORK_VIEW_COPY_MODEL: field('advanced', 'My Work summary model override',
    "Optional model id for generated card wording. Empty uses the selected provider's configured model.", { kind: 'text', maxLength: 200 }),
  CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER: field('advanced', 'My Work decision model',
    'Files new conversations under the request they continue, suggests focus areas and labels open work. Empty uses Jev when CMEM Pro or OpenRouter is the observer provider. Drex works with any observer provider and needs a Drex API key; its calls are billed by Nace.', { kind: 'select', options: options({"": "Jev (CMEM Pro or OpenRouter installs)", "drex": "Drex (Nace)"}) }),
  CLAUDE_MEM_DREX_API_KEY: field('advanced', 'Drex API Key',
    'Your Drex API key from console.nace.ai (or set CLAUDE_MEM_DREX_API_KEY in the worker environment). Used when Drex is the My Work decision model or picks the memories added to each prompt.', secret, { secret: true }),
  CLAUDE_MEM_DREX_MODEL: field('advanced', 'Drex model',
    'Drex model id. drex-latest follows the current release; a pinned id such as drex-max-v1.2 holds one.', { kind: 'text', maxLength: 200 }),
  CLAUDE_MEM_DREX_BASE_URL: field('advanced', 'Drex base URL',
    'Configure the endpoint in settings.json or the worker environment. If empty, use https://console.nace.ai/v1.', readonly, { fileOnly: true }),
  CLAUDE_MEM_LOG_LEVEL: field('advanced', "Log level",
    "Minimum severity written to the worker log.", { kind: 'select', options: options({"DEBUG": "DEBUG", "INFO": "INFO", "WARN": "WARN", "ERROR": "ERROR", "SILENT": "SILENT"}) }, restart),
  CLAUDE_MEM_WORKER_PORT: field('advanced', "Worker Port",
    "Port where the local worker listens.", readonly, operational),
  CLAUDE_MEM_DATA_DIR: field('advanced', "Data directory",
    "Directory where the worker keeps memories and settings.", readonly, operational),
  CLAUDE_CODE_PATH: field('advanced', "Claude executable",
    "Path to the Claude Code executable.", readonly, operational),
  CLAUDE_MEM_CODEX_PATH: field('advanced', "Codex executable",
    "Path to the Codex executable.", readonly, operational),
  CLAUDE_MEM_AGY_CLI_PATH: field('advanced', "Antigravity CLI executable",
    "Path to the Antigravity CLI (agy) executable.", readonly, operational),
} satisfies Partial<Record<keyof SettingsDefaults, SettingDefinition>>;

export type SettingKey = keyof typeof SETTINGS_SCHEMA;
export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS_SCHEMA, key);
}
export const SETTING_KEYS = Object.keys(SETTINGS_SCHEMA).filter(isSettingKey);

/** Validate the entire input so a saved number has the same meaning at runtime. */
export function isValidNumericSetting(key: SettingKey, value: unknown): boolean {
  const field = SETTINGS_SCHEMA[key];
  if (field.kind !== 'count' && field.kind !== 'number') return false;
  if (key === 'CLAUDE_MEM_SEARCH_RECENCY_DAYS') return parseSearchRecencyWindowMs(value) !== null;
  if (key === 'CLAUDE_MEM_SEARCH_MAX_DISTANCE') return parseSearchMaxDistance(value) !== null;
  if (value === '') return field.allowEmpty === true;

  const number = field.kind === 'count' ? parseContextCountValue(value)
    : typeof value === 'number' ? value
    : typeof value === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()) ? Number(value)
    : undefined;
  return number !== undefined && Number.isFinite(number) && number >= field.min && (field.max === undefined || number <= field.max);
}

export const SETTING_ISSUE_CODES = ['boolean', 'type', 'option', 'range', 'format', 'env-overridden'] as const;
export type SettingIssueCode = typeof SETTING_ISSUE_CODES[number];
export type SettingIssue = { key: keyof SettingsDefaults; code: SettingIssueCode; params: Record<string, string | number> };
export type SettingsMetadata = {
  defaults: Partial<Record<SettingKey, string>>;
  envOverriddenKeys: SettingKey[];
  restartRequiredKeys: SettingKey[];
  fileOnlyKeys: SettingKey[];
  configuredSecretKeys: SettingKey[];
  /** Single keys stored in settings.json that the viewer can clear. */
  clearableSecretKeys: SettingKey[];
  /** Credentials resolved independently of the clearable single key. */
  remainingSecretKeys: SettingKey[];
  restartPendingKeys: SettingKey[];
};
