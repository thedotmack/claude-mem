// SPDX-License-Identifier: Apache-2.0

import { buildKeyPool } from './api-key-pool.js';
import { getCredential } from './EnvManager.js';
import type { SettingsDefaults } from './SettingsDefaultsManager.js';

/**
 * The configured openai-compatible key pool: CLAUDE_MEM_OPENAI_COMPAT_API_KEY
 * (or OPENAI_COMPAT_API_KEY from .env) followed by the
 * CLAUDE_MEM_OPENAI_COMPAT_API_KEYS pool. Named profiles and session endpoints
 * pick positions from this list by `keyIndexes`. The fallback's own
 * CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY(S) are not part of it.
 */
export function configuredOpenAICompatKeyPool(settings: SettingsDefaults): string[] {
  const stored = settings.CLAUDE_MEM_OPENAI_COMPAT_API_KEY;
  const primaryKey = (typeof stored === 'string' ? stored.trim() : '')
    || getCredential('OPENAI_COMPAT_API_KEY')
    || '';
  return buildKeyPool(
    primaryKey,
    settings.CLAUDE_MEM_OPENAI_COMPAT_API_KEYS || getCredential('OPENAI_COMPAT_API_KEYS') || '',
  );
}
