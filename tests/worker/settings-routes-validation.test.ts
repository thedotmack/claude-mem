// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import { validateSettings } from '../../src/services/worker/http/routes/settings-validation.js';
import { SETTINGS_SCHEMA } from '../../src/shared/settings-schema.js';
import { CLAUDE_AUTH_METHODS, CLAUDE_EFFORTS, SELECTABLE_PROVIDERS } from '../../src/ui/provider-options.js';

it.each([
  ['CLAUDE_MEM_PROVIDER', SELECTABLE_PROVIDERS],
  ['CLAUDE_MEM_CLAUDE_AUTH_METHOD', CLAUDE_AUTH_METHODS],
] as const)('lists the options of %s in validation errors', (key, values) => {
  const schema = SETTINGS_SCHEMA[key];
  expect(schema.kind).toBe('select');
  if (schema.kind !== 'select') throw new Error('Expected a select setting');
  expect(schema.options.map(option => option.value)).toEqual([...values]);
  for (const value of values) expect(validateSettings({ [key]: value }).valid).toBe(true);
  const result = validateSettings({ [key]: 'unlisted' });
  expect(result).toMatchObject({
    valid: false,
    error: `${key} must be ${values.slice(0, -1).map(value => `"${value}"`).join(', ')}, or "${values.at(-1)}"`,
    issues: [{ key, code: 'option', params: { options: values.join(', ') } }],
  });
});

it.each(['CLAUDE_MEM_OBSERVER_EFFORT', 'CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT'] as const)('accepts an empty %s or a Claude effort level', key => {
  const schema = SETTINGS_SCHEMA[key];
  if (schema.kind !== 'select') throw new Error('Expected a select setting');
  expect(schema.options.map(option => option.value)).toEqual(['', ...CLAUDE_EFFORTS]);
  for (const value of ['', ...CLAUDE_EFFORTS]) expect(validateSettings({ [key]: value }).valid).toBe(true);
  for (const value of ['maximum', 'none']) {
    expect(validateSettings({ [key]: value })).toEqual({
      valid: false,
      error: `${key} must be empty or one of: low, medium, high, xhigh, max`,
      issues: [{ key, code: 'option', params: { options: 'low, medium, high, xhigh, max' } }],
    });
  }
});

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
