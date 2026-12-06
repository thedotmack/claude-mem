import type { SettingsDefaults } from '../../../../shared/SettingsDefaultsManager.js';
import { parseContextCountValue } from '../../../../shared/context-count.js';
import { parseProviderBySource } from '../../../../shared/provider-by-source.js';
import { isSettingKey, SETTINGS_SCHEMA, type SettingIssue, type SettingIssueCode, type SettingKey } from '../../../../shared/settings-schema.js';
import { isCodexReasoningEffort, parseOpenAICompatReasoningEffort, parseOpenRouterReasoningEffort } from '../../../../ui/provider-options.js';
import { CORPUS_AGENT_CHOICES } from '../../knowledge/CorpusAgent.js';
import { parseOpenAICompatReasoning } from '../../reasoning-budget.js';
import { parseSearchMaxDistance, parseSearchRecencyWindowMs, SEARCH_CONSTANTS } from '../../search/types.js';
import { WORK_VIEW_AGENT_CHOICES } from '../../../work-view/refresh-task.js';

const WORK_VIEW_MODEL_KEYS = [
  'CLAUDE_MEM_WORK_VIEW_CLAUDE_MODEL', 'CLAUDE_MEM_WORK_VIEW_CODEX_MODEL',
  'CLAUDE_MEM_WORK_VIEW_GEMINI_MODEL', 'CLAUDE_MEM_WORK_VIEW_OPENCODE_MODEL', 'CLAUDE_MEM_WORK_VIEW_API_MODEL',
] as const satisfies readonly (keyof SettingsDefaults)[];

const legacyKeys = [
  ...WORK_VIEW_MODEL_KEYS,
  'CLAUDE_MEM_WORK_VIEW_AGENT', 'CLAUDE_MEM_CORPUS_AGENT',
  'CLAUDE_MEM_PYTHON_VERSION', 'CLAUDE_MEM_CLAUDE_CONFIG_DIR', 'CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR',
  'CLAUDE_MEM_CONTEXT_OBSERVATION_TYPES', 'CLAUDE_MEM_CONTEXT_OBSERVATION_CONCEPTS', 'CLAUDE_MEM_FOLDER_CLAUDEMD_ENABLED',
  'CLAUDE_MEM_GEMINI_API_KEYS', 'CLAUDE_MEM_OPENROUTER_API_KEYS',
] as const satisfies readonly (keyof SettingsDefaults)[];

export const LEGACY_WRITABLE_SETTINGS: ReadonlySet<string> = new Set(legacyKeys);

type Rejection = { error: string; issues: SettingIssue[] };

function refuse(key: keyof SettingsDefaults, code: SettingIssueCode, error: string, params: SettingIssue['params'] = {}): Rejection {
  return { error, issues: [{ key, code, params }] };
}

function textLength(key: keyof SettingsDefaults, value: unknown, max: number): Rejection | undefined {
  if (typeof value !== 'string' || value.length > max) {
    return refuse(key, 'type', `${key} must be a string of at most ${max} characters`, { max });
  }
}

function validateLegacySetting(key: typeof legacyKeys[number], value: unknown): Rejection | undefined {
  if (WORK_VIEW_MODEL_KEYS.some(modelKey => key === modelKey)) return textLength(key, value, 200);
  switch (key) {
    case 'CLAUDE_MEM_PYTHON_VERSION':
      if (value && (typeof value !== 'string' || !/^3\.\d{1,2}$/.test(value))) {
        return refuse(key, 'format', `${key} must be in format "3.X" or "3.XX" (e.g., "3.13")`);
      }
      break;
    case 'CLAUDE_MEM_CLAUDE_CONFIG_DIR':
    case 'CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR':
      if (value !== '' && (typeof value !== 'string' || !value.trim())) {
        const reason = key === 'CLAUDE_MEM_CLAUDE_CONFIG_DIR' ? 'use the default' : 'keep transcripts beside the credential profile';
        return refuse(key, 'format', `${key} must be a non-empty path string, or "" to ${reason}`);
      }
      break;
    case 'CLAUDE_MEM_WORK_VIEW_AGENT':
      if (!WORK_VIEW_AGENT_CHOICES.some(choice => choice === value)) {
        return refuse(key, 'option', `${key} must be empty (follow CLAUDE_MEM_PROVIDER), "claude-code", "codex", "gemini", "opencode", "api", "off", or "all"`);
      }
      break;
    case 'CLAUDE_MEM_CORPUS_AGENT':
      if (!CORPUS_AGENT_CHOICES.some(choice => choice === value)) {
        const choices = CORPUS_AGENT_CHOICES.filter(Boolean).map(choice => JSON.stringify(choice)).join(', ');
        return refuse(key, 'option', `${key} must be empty (Claude Agent SDK) or ${choices} (the selected openrouter / openai-compatible provider)`);
      }
      break;
  }
}

const legacyOptionErrors: Partial<Record<SettingKey, string>> = {
  CLAUDE_MEM_PROVIDER: 'must be "claude", "gemini", "openrouter", "codex", or "openai-compatible"',
  CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'must be "subscription", "api-key", "gateway", or "cli"',
  CLAUDE_MEM_CONTEXT_FULL_FIELD: 'must be "narrative" or "facts"',
  CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD: 'must be "subscription", "api-key", or empty (off, the default)',
  CLAUDE_MEM_OPENAI_COMPAT_REASONING: 'must be "off" (default) or "on"',
  CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER: 'must be empty (follow the primary provider), "openrouter", "openai-compatible", or "off"',
};

function selectValueAllowed(key: SettingKey, value: unknown, options: readonly { value: string }[]): boolean {
  switch (key) {
    case 'CLAUDE_MEM_CODEX_REASONING_EFFORT':
      return typeof value === 'string' && (!value.trim() || isCodexReasoningEffort(value.trim()));
    case 'CLAUDE_MEM_OPENROUTER_REASONING_EFFORT':
      return value === '' || parseOpenRouterReasoningEffort(value) !== undefined;
    case 'CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT':
      return typeof value === 'string' && (!value.trim() || parseOpenAICompatReasoningEffort(value) !== undefined);
    case 'CLAUDE_MEM_OPENAI_COMPAT_REASONING':
      return parseOpenAICompatReasoning(value) !== undefined;
    case 'CLAUDE_MEM_LOG_LEVEL':
      return value === '' || (typeof value === 'string' && options.some(option => option.value === value.toUpperCase()));
    default:
      return value === '' || options.some(option => option.value === value);
  }
}

function validateField(key: SettingKey, value: unknown): Rejection | undefined {
  const field = SETTINGS_SCHEMA[key];
  const stringError = () => refuse(key, 'type', `${key} must be a string`);

  switch (field.kind) {
    case 'boolean':
      if (value !== 'true' && value !== 'false') return refuse(key, 'boolean', `${key} must be "true" or "false"`);
      return;
    case 'select': {
      if (key === 'CLAUDE_MEM_CODEX_REASONING_EFFORT' && typeof value !== 'string') return stringError();
      if (field.allowCustom ? typeof value === 'string' : selectValueAllowed(key, value, field.options)) return;
      const options = field.options.filter(option => option.value).map(option => option.value).join(', ');
      const prefix = key === 'CLAUDE_MEM_CODEX_REASONING_EFFORT' ? "must be empty (Codex's default) or one of:"
        : key === 'CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER' ? 'must be empty (default) or one of:'
        : key === 'CLAUDE_MEM_OPENROUTER_REASONING_EFFORT' || key === 'CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT' ? 'must be empty or one of:'
        : 'must be one of:';
      return refuse(key, 'option', `${key} ${legacyOptionErrors[key] ?? `${prefix} ${options}`}`, { options });
    }
    case 'count':
    case 'number': {
      const { min, max, allowEmpty } = field;
      if (key === 'CLAUDE_MEM_SEARCH_RECENCY_DAYS' && parseSearchRecencyWindowMs(value) !== null) return;
      if (key === 'CLAUDE_MEM_SEARCH_MAX_DISTANCE' && parseSearchMaxDistance(value) !== null) return;
      const isBackup = key === 'CLAUDE_MEM_BACKUP_INTERVAL_HOURS' || key === 'CLAUDE_MEM_BACKUP_RETAIN_COUNT';
      if ((allowEmpty || isBackup) && value === '') return;
      const count = isBackup && (typeof value === 'number' || typeof value === 'string')
        ? (field.kind === 'count' ? Number.parseInt(String(value), 10) : Number.parseFloat(String(value)))
        : parseContextCountValue(value);
      if (!allowEmpty && count !== undefined && Number.isFinite(count) && count >= min && (max === undefined || count <= max)) return;
      const range: SettingIssue["params"] = max === undefined ? { min } : { min, max };
      if (key === 'CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW') {
        const tokens = parseContextCountValue(value);
        if (tokens !== undefined && tokens >= min) return;
        return refuse(key, 'range', `${key} must be empty (automatic) or a whole number of tokens, at least ${min}`, range);
      }
      const bounds = max === undefined ? `at least ${min}` : `between ${min} and ${max}`;
      const expected = key === 'CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS' ? `a whole number of tokens ${bounds}` : bounds;
      return refuse(key, 'range', `${key} must be ${expected}`, range);
    }
    case 'text':
    case 'list':
      if (key === 'CLAUDE_MEM_PROVIDER_BY_SOURCE') {
        if (parseProviderBySource(value).ok) return;
        return refuse(key, 'format', `${key} must be empty or a JSON object mapping a source to a provider`);
      }
      if (field.maxLength !== undefined) return textLength(key, value, field.maxLength);
      if (typeof value !== 'string') return stringError();
      if (key === 'CLAUDE_MEM_OPENROUTER_SITE_URL' && value) {
        try { new URL(value); }
        catch { return refuse(key, 'format', `${key} must be a valid URL`); }
      }
      return;
    case 'secret':
      if (typeof value !== 'string') return stringError();
      return;
    case 'readonly':
      return;
  }
}

export function validateSettings(changes: Record<string, unknown>): { valid: true } | ({ valid: false } & Rejection) {
  const issues: SettingIssue[] = [];
  let error: string | undefined;
  for (const [key, value] of Object.entries(changes)) {
    const legacyKey = legacyKeys.find(candidate => candidate === key);
    const rejection = isSettingKey(key) ? validateField(key, value)
      : legacyKey ? validateLegacySetting(legacyKey, value) : undefined;
    if (!rejection) continue;
    error ??= rejection.error;
    issues.push(...rejection.issues);
  }
  return error ? { valid: false, error, issues } : { valid: true };
}

export function restartSettingValue(key: SettingKey, value: unknown, fallback: string): string | number | boolean {
  switch (key) {
    case 'CLAUDE_MEM_SEARCH_RECENCY_DAYS':
      return parseSearchRecencyWindowMs(value) ?? SEARCH_CONSTANTS.RECENCY_WINDOW_MS;
    case 'CLAUDE_MEM_SEARCH_MAX_DISTANCE':
      return parseSearchMaxDistance(value) ?? Infinity;
    case 'CLAUDE_MEM_BACKUP_ENABLED':
      return value === 'true';
    case 'CLAUDE_MEM_BACKUP_INTERVAL_HOURS': {
      const hours = Number.parseFloat(String(value));
      return Number.isFinite(hours) && hours > 0 ? Math.max(hours, 1) : Number(fallback);
    }
    case 'CLAUDE_MEM_BACKUP_RETAIN_COUNT': {
      const count = Number.parseInt(String(value), 10);
      return Number.isFinite(count) && count > 0 ? count : Number(fallback);
    }
    default:
      return String(value ?? fallback);
  }
}
