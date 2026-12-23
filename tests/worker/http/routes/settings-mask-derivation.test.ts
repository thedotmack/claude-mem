// SPDX-License-Identifier: Apache-2.0
//
// GET /api/settings is unauthenticated. The mask list was hand-maintained in
// SettingsRoutes beside two other registries (schema secret flags, file-only
// keys) that decide the same question independently - a secret added to one
// and not the hand list leaks in cleartext. The mask is now derived, and this
// test pins the derivation so the sets cannot drift apart again.

import { describe, expect, it } from 'bun:test';
import { FILE_ONLY_SETTING_KEYS, SECRET_SETTING_KEYS } from '../../../../src/services/worker/http/routes/SettingsRoutes.js';

describe('settings secret masking derivation', () => {
  it('masks every file-only credential-shaped key', () => {
    // File-only keys that are not credentials (worker host, update toggle,
    // base URLs, extra-body JSON) are configuration, shown as-is by design;
    // anything credential-shaped must be in the mask set.
    const credentialShaped = [...FILE_ONLY_SETTING_KEYS].filter((key) =>
      /TOKEN|SECRET|API_KEY|_KEYS$|PASSWORD|PROFILE/.test(key));
    for (const key of credentialShaped) {
      expect(SECRET_SETTING_KEYS.has(key), key).toBe(true);
    }
  });

  it('still masks the known credential keys', () => {
    for (const key of [
      'CLAUDE_MEM_WORKER_INGEST_TOKEN',
      'CLAUDE_MEM_LOCAL_API_TOKEN',
      'CLAUDE_MEM_CLOUD_SYNC_TOKEN',
      'CLAUDE_MEM_GEMINI_API_KEYS',
      'CLAUDE_MEM_OPENAI_COMPAT_PROFILES',
    ]) {
      expect(SECRET_SETTING_KEYS.has(key), key).toBe(true);
    }
  });

  it('does not mask display tokens or plain configuration', () => {
    for (const key of [
      'CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS',
      'CLAUDE_MEM_WORKER_HOST',
      'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL',
      'CLAUDE_MEM_MODEL',
    ]) {
      expect(SECRET_SETTING_KEYS.has(key), key).toBe(false);
    }
  });
});
