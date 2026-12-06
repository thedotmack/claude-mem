// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import { validateSettings } from '../../src/services/worker/http/routes/settings-validation.js';

describe('SettingsRoutes observer capture validation', () => {
  it('accepts only explicit string booleans', () => {
    expect(validateSettings({ CLAUDE_MEM_OBSERVER_ENABLED: 'true' }).valid).toBe(true);
    expect(validateSettings({ CLAUDE_MEM_OBSERVER_ENABLED: 'false' }).valid).toBe(true);
    expect(validateSettings({ CLAUDE_MEM_OBSERVER_ENABLED: 'False' })).toEqual({
      valid: false,
      error: 'CLAUDE_MEM_OBSERVER_ENABLED must be "true" or "false"',
      issues: [{ key: 'CLAUDE_MEM_OBSERVER_ENABLED', code: 'boolean', params: {} }],
    });
  });

  it('accepts only explicit string booleans for the "Keep images" switch', () => {
    expect(validateSettings({ CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: 'true' }).valid).toBe(true);
    expect(validateSettings({ CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: 'false' }).valid).toBe(true);
    expect(validateSettings({ CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: 'off' })).toEqual({
      valid: false,
      error: 'CLAUDE_MEM_MEDIA_CAPTURE_ENABLED must be "true" or "false"',
      issues: [{ key: 'CLAUDE_MEM_MEDIA_CAPTURE_ENABLED', code: 'boolean', params: {} }],
    });
  });
});
