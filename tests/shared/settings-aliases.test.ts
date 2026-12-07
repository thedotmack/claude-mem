import { describe, expect, it } from 'bun:test';
import {
  OPENROUTER_SLOT_ALIASES, canonicalSettingKey, hasAliasedEnvOverride,
  resolveAliasedEnv, withCanonicalAliases, withLegacyMirrors, withoutLegacyAliases,
} from '../../src/shared/settings-aliases.js';

describe('openrouter slot aliases', () => {
  it('maps exactly the nine legacy keys to their canonical slot key', () => {
    expect(Object.keys(OPENROUTER_SLOT_ALIASES)).toHaveLength(9);
    for (const [legacy, canonical] of Object.entries(OPENROUTER_SLOT_ALIASES)) {
      expect(canonical).toBe(`CLAUDE_MEM_OPENROUTER_SLOT_${legacy.slice('CLAUDE_MEM_OPENROUTER_'.length)}`);
    }
    expect(canonicalSettingKey('CLAUDE_MEM_PROVIDER')).toBe('CLAUDE_MEM_PROVIDER');
  });

  it('copies a legacy value, lets the canonical win, and mirrors it back', () => {
    expect(withCanonicalAliases({ CLAUDE_MEM_OPENROUTER_MODEL: 'legacy' })).toMatchObject({
      CLAUDE_MEM_OPENROUTER_MODEL: 'legacy', CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'legacy',
    });
    expect(withCanonicalAliases({
      CLAUDE_MEM_OPENROUTER_MODEL: 'legacy', CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'canonical',
    }).CLAUDE_MEM_OPENROUTER_SLOT_MODEL).toBe('canonical');
    expect(withLegacyMirrors({ CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'canonical' }).CLAUDE_MEM_OPENROUTER_MODEL).toBe('canonical');
    expect(withoutLegacyAliases({ CLAUDE_MEM_OPENROUTER_MODEL: 'legacy', CLAUDE_MEM_PROVIDER: 'openrouter' }))
      .toEqual({ CLAUDE_MEM_PROVIDER: 'openrouter' });
  });

  it('resolves the canonical env first, then the legacy one, including an empty override', () => {
    expect(resolveAliasedEnv('CLAUDE_MEM_OPENROUTER_MODEL', {
      CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'canonical', CLAUDE_MEM_OPENROUTER_MODEL: 'legacy',
    })).toBe('canonical');
    expect(resolveAliasedEnv('CLAUDE_MEM_OPENROUTER_MODEL', { CLAUDE_MEM_OPENROUTER_MODEL: 'legacy' })).toBe('legacy');
    expect(resolveAliasedEnv('CLAUDE_MEM_OPENROUTER_MODEL', {
      CLAUDE_MEM_OPENROUTER_SLOT_MODEL: '', CLAUDE_MEM_OPENROUTER_MODEL: 'legacy',
    })).toBe('');
    expect(hasAliasedEnvOverride('CLAUDE_MEM_OPENROUTER_MODEL', { CLAUDE_MEM_OPENROUTER_SLOT_MODEL: '' })).toBe(true);
  });

  it('accepts either spelling in the env helpers', () => {
    const env = {
      CLAUDE_MEM_OPENROUTER_SLOT_MODEL: 'canonical', CLAUDE_MEM_OPENROUTER_MODEL: 'legacy',
    };
    expect(resolveAliasedEnv('CLAUDE_MEM_OPENROUTER_SLOT_MODEL', env)).toBe('canonical');
    expect(hasAliasedEnvOverride('CLAUDE_MEM_OPENROUTER_SLOT_MODEL', env)).toBe(true);
    expect(hasAliasedEnvOverride('CLAUDE_MEM_OPENROUTER_MODEL', {})).toBe(false);
    expect(resolveAliasedEnv('CLAUDE_MEM_PROVIDER', { CLAUDE_MEM_PROVIDER: 'openrouter' })).toBe('openrouter');
    expect(hasAliasedEnvOverride('CLAUDE_MEM_PROVIDER', {})).toBe(false);
  });

  it('treats an empty, null or false canonical value as present and never drops the legacy key', () => {
    expect(withCanonicalAliases({
      CLAUDE_MEM_OPENROUTER_MODEL: 'legacy', CLAUDE_MEM_OPENROUTER_SLOT_MODEL: '',
    })).toEqual({ CLAUDE_MEM_OPENROUTER_MODEL: 'legacy', CLAUDE_MEM_OPENROUTER_SLOT_MODEL: '' });
    expect(withCanonicalAliases({
      CLAUDE_MEM_OPENROUTER_TEMPERATURE: '0.7', CLAUDE_MEM_OPENROUTER_SLOT_TEMPERATURE: null,
    }).CLAUDE_MEM_OPENROUTER_SLOT_TEMPERATURE).toBeNull();
    const copied = withCanonicalAliases({ CLAUDE_MEM_OPENROUTER_MODEL: 'legacy' });
    expect(copied.CLAUDE_MEM_OPENROUTER_MODEL).toBe('legacy');
    expect(withLegacyMirrors({ CLAUDE_MEM_OPENROUTER_SLOT_MODEL: '' }).CLAUDE_MEM_OPENROUTER_MODEL).toBe('');
    expect(withLegacyMirrors({ CLAUDE_MEM_OPENROUTER_MODEL: 'stale' })).toEqual({ CLAUDE_MEM_OPENROUTER_MODEL: 'stale' });
  });

  it('never mutates its input', () => {
    const flat = { CLAUDE_MEM_OPENROUTER_MODEL: 'legacy', CLAUDE_MEM_PROVIDER: 'openrouter' };
    withCanonicalAliases(flat);
    withoutLegacyAliases(flat);
    withLegacyMirrors(flat);
    expect(flat).toEqual({ CLAUDE_MEM_OPENROUTER_MODEL: 'legacy', CLAUDE_MEM_PROVIDER: 'openrouter' });
  });

  it('treats inherited object keys as ordinary unknown keys', () => {
    expect(canonicalSettingKey('toString')).toBe('toString');
    expect(canonicalSettingKey('constructor')).toBe('constructor');
    expect(resolveAliasedEnv('constructor', {})).toBeUndefined();
    expect(hasAliasedEnvOverride('toString', {})).toBe(false);
  });
});
