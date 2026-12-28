import { describe, expect, it } from 'bun:test';
import { claudeProviderOptionLabel } from '../../../src/ui/viewer/utils/claude-auth-method.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';

// #4598: the viewer had no control for CLAUDE_MEM_CLAUDE_AUTH_METHOD and both
// provider dropdowns hard-coded "Claude (uses your Claude account)". The
// interactive wiring (both selects, both labels, the saved value) is covered
// by settings-claude-auth-method.browser.test.ts.

describe('claudeProviderOptionLabel', () => {
  it('labels each auth method the settings validator accepts', () => {
    expect(claudeProviderOptionLabel('subscription')).toBe('Claude (configured for account login)');
    expect(claudeProviderOptionLabel('api-key')).toBe('Claude (configured for an API key)');
    expect(claudeProviderOptionLabel('gateway')).toBe('Claude (configured for a gateway)');
    expect(claudeProviderOptionLabel('cli')).toBe('Claude (configured for Claude Code CLI)');
  });

  it('falls back to the subscription wording for missing and unknown values', () => {
    for (const value of [undefined, '', 'bogus']) {
      expect(claudeProviderOptionLabel(value)).toBe('Claude (configured for account login)');
    }
  });
});

describe('worker Claude auth method default', () => {
  it('matches the worker default of subscription', () => {
    const sharedDefaults = SettingsDefaultsManager.getAllDefaults() as Record<string, string>;
    expect(sharedDefaults.CLAUDE_MEM_CLAUDE_AUTH_METHOD).toBe('subscription');
  });
});
