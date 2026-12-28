import type { ClaudeAuthMethod } from '../../provider-options';

/** The stored default; every provider dropdown treats it (and any unknown value) as this. */
export const DEFAULT_CLAUDE_AUTH_METHOD: ClaudeAuthMethod = 'subscription';

const PROVIDER_WORDS: Record<ClaudeAuthMethod, string> = {
  subscription: 'Claude (configured for account login)',
  'api-key': 'Claude (configured for an API key)',
  gateway: 'Claude (configured for a gateway)',
  cli: 'Claude (configured for Claude Code CLI)',
};

export function claudeProviderOptionLabel(authMethod: string | undefined): string {
  return authMethod && Object.hasOwn(PROVIDER_WORDS, authMethod)
    ? PROVIDER_WORDS[authMethod as ClaudeAuthMethod]
    : PROVIDER_WORDS[DEFAULT_CLAUDE_AUTH_METHOD];
}
