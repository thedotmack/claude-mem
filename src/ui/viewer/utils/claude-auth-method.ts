import type { ClaudeAuthMethod } from '../../provider-options';

/** The stored default; every provider dropdown treats it (and any unknown value) as this. */
export const DEFAULT_CLAUDE_AUTH_METHOD: ClaudeAuthMethod = 'subscription';

const PROVIDER_WORDS: Record<ClaudeAuthMethod, string> = {
  subscription: 'Claude (uses your Claude account)',
  'api-key': 'Claude (uses an API key)',
  gateway: 'Claude (via a gateway)',
  cli: 'Claude (via Claude Code CLI)',
};

/**
 * The Claude option label for the AI Provider / Quota Fallback dropdowns.
 * Both selects offer the same single Claude provider, so both labels read
 * from the one shared auth-method setting — "uses your Claude account" for a
 * subscription, an API key from ~/.claude-mem/.env, or a gateway endpoint —
 * instead of hard-coding the subscription wording (#4598). Unknown or missing
 * values fall back to the subscription label, the historical default.
 */
export function claudeProviderOptionLabel(authMethod: string | undefined): string {
  return authMethod && Object.hasOwn(PROVIDER_WORDS, authMethod)
    ? PROVIDER_WORDS[authMethod as ClaudeAuthMethod]
    : PROVIDER_WORDS[DEFAULT_CLAUDE_AUTH_METHOD];
}
