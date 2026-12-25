import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { buildHardenedSdkOptions, OBSERVER_DISALLOWED_TOOLS, resolveClaudeEffort } from '../../src/sdk/hardened-options.js';
import { CLAUDE_EFFORTS } from '../../src/ui/provider-options.js';
import { logger } from '../../src/utils/logger.js';

/**
 * #8040: effort is claude-mem's own opt-in setting. Unset must keep sending
 * nothing, because models without effort support reject the field (#2357).
 */
describe('resolveClaudeEffort (#8040)', () => {
  let warnSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('resolves an unset or blank setting to no effort, without a warning', () => {
    for (const raw of [undefined, '', '  ']) {
      expect(resolveClaudeEffort(raw, 'CLAUDE_MEM_OBSERVER_EFFORT')).toBeUndefined();
    }
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('accepts exactly the levels Claude Code takes, trimmed and case-insensitive', () => {
    expect([...CLAUDE_EFFORTS]).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    for (const effort of CLAUDE_EFFORTS) {
      expect(resolveClaudeEffort(effort, 'CLAUDE_MEM_OBSERVER_EFFORT')).toBe(effort);
    }
    expect(resolveClaudeEffort(' LOW ', 'CLAUDE_MEM_OBSERVER_EFFORT')).toBe('low');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each(['none', 'minimal', 'ultra', 'turbo'])('treats %s as unset and warns once, naming the setting', raw => {
    expect(resolveClaudeEffort(raw, 'CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT')).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][1])).toContain('CLAUDE_MEM_WORK_VIEW_CLAUDE_EFFORT');
  });
});

describe('buildHardenedSdkOptions effort (#8040)', () => {
  const build = (input: Partial<Parameters<typeof buildHardenedSdkOptions>[0]> = {}) =>
    buildHardenedSdkOptions({
      source: 'Observer',
      model: 'haiku',
      env: {} as NodeJS.ProcessEnv,
      pathToClaudeCodeExecutable: '/usr/bin/claude',
      ...input,
    });

  it('sends no effort for any source that passes none', () => {
    for (const source of ['Observer', 'MyWork', 'TopOfMind', 'KnowledgeAgent'] as const) {
      expect('effort' in build({ source })).toBe(false);
    }
  });

  it('passes a given effort through', () => {
    expect(build({ effort: 'low' }).effort).toBe('low');
    expect(build({ source: 'MyWork', model: 'claude-opus-5-6', effort: 'max' }).effort).toBe('max');
  });

  it.each(['xhigh', 'max'] as const)('sends high for %s while Haiku thinking is pinned off', effort => {
    for (const model of ['haiku', 'claude-haiku-5-5']) {
      expect(build({ model, thinking: { type: 'disabled' }, effort }).effort).toBe('high');
    }
    expect(build({ source: 'MyWork', effort }).effort).toBe('high');
  });

  it('keeps every other level and every unpinned request as configured', () => {
    const disabled = { type: 'disabled' } as const;
    expect(build({ thinking: disabled, effort: 'high' }).effort).toBe('high');
    expect(build({ thinking: disabled, effort: 'low' }).effort).toBe('low');
    expect(build({ thinking: { type: 'adaptive' }, effort: 'max' }).effort).toBe('max');
    expect(build({ model: 'claude-opus-5-6', thinking: disabled, effort: 'max' }).effort).toBe('max');
    const gateway = { ANTHROPIC_BASE_URL: 'https://gateway.example.com' } as NodeJS.ProcessEnv;
    expect(build({ env: gateway, thinking: disabled, effort: 'max' }).effort).toBe('max');
    expect('effort' in build({ thinking: disabled })).toBe(false);
  });

  it('leaves thinking, the Haiku pin and the lockdown boundary as they were', () => {
    const { canUseTool: _plainCallback, ...plain } = build();
    const { canUseTool, effort, ...withEffort } = build({ effort: 'low' });
    expect(effort).toBe('low');
    expect(withEffort).toEqual(plain);
    expect(withEffort.thinking).toEqual({ type: 'disabled' });
    expect(JSON.parse(withEffort.settings as string).env.CLAUDE_CODE_EXTRA_BODY).toBe('{"thinking":{"type":"disabled"}}');
    expect(withEffort.tools).toEqual([]);
    expect(withEffort.disallowedTools).toEqual([...OBSERVER_DISALLOWED_TOOLS]);
    expect(withEffort.permissionMode).toBe('dontAsk');
    expect(typeof canUseTool).toBe('function');
  });
});
