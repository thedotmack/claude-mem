export const SELECTABLE_PROVIDERS = ['claude', 'gemini', 'openrouter', 'codex', 'openai-compatible', 'agy-cli'] as const;
export type SelectableProvider = typeof SELECTABLE_PROVIDERS[number];

/** Valid values of CLAUDE_MEM_CLAUDE_AUTH_METHOD. */
export const CLAUDE_AUTH_METHODS = ['subscription', 'api-key', 'gateway', 'cli'] as const;
export type ClaudeAuthMethod = (typeof CLAUDE_AUTH_METHODS)[number];

export const QUOTA_FALLBACK_OFF = 'off';
export const QUOTA_FALLBACK_OPTIONS = [QUOTA_FALLBACK_OFF, ...SELECTABLE_PROVIDERS] as const;

export type QuotaFallbackOption = typeof QUOTA_FALLBACK_OPTIONS[number];

export const OPENAI_COMPAT_REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type OpenAICompatReasoningEffort = typeof OPENAI_COMPAT_REASONING_EFFORTS[number];

/** Trimmed and case-insensitive, like CLAUDE_MEM_OPENAI_COMPAT_REASONING. Empty or unrecognized → undefined. */
export function parseOpenAICompatReasoningEffort(value: unknown): OpenAICompatReasoningEffort | undefined {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return OPENAI_COMPAT_REASONING_EFFORTS.find(effort => effort === normalized);
}

/**
 * Every reasoning effort a Codex release has accepted. The app-server passes
 * the value through untyped, so the settings boundary checks it; an older CLI
 * or a model that serves fewer refuses the rest, which is classified as setup.
 */
export const CODEX_REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;

export function isCodexReasoningEffort(value: string): boolean {
  return (CODEX_REASONING_EFFORTS as readonly string[]).includes(value);
}

/** Effort levels Antigravity CLI's `--effort` flag accepts. */
export const AGY_CLI_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type AgyCliEffort = typeof AGY_CLI_EFFORTS[number];

export function isAgyCliEffort(value: string): boolean {
  return (AGY_CLI_EFFORTS as readonly string[]).includes(value);
}

/** Effort levels Claude Code's --effort takes (the Agent SDK's EffortLevel). A model may serve fewer. */
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ClaudeEffort = typeof CLAUDE_EFFORTS[number];

/** Trimmed and case-insensitive. Empty or unrecognized → undefined, so nothing is sent. */
export function parseClaudeEffort(raw: unknown): ClaudeEffort | undefined {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return CLAUDE_EFFORTS.find(effort => effort === value);
}

export const OPENROUTER_REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high'] as const;
export type OpenRouterReasoningEffort = typeof OPENROUTER_REASONING_EFFORTS[number];

/** The setting as an effort, or undefined when unset or not one of the values. */
export function parseOpenRouterReasoningEffort(raw: unknown): OpenRouterReasoningEffort | undefined {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return OPENROUTER_REASONING_EFFORTS.find(effort => effort === value);
}
