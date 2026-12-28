import { describe, expect, it } from 'bun:test';
import { claudePluginToggleApplies } from '../../src/shared/claude-plugin-toggle-scope.js';

// The launcher and worker-service both ask this before reading Claude Code's
// plugin toggle. Disabling the Claude Code plugin must stop Claude's own
// hooks and its SessionStart `claude-mem start`, and nothing else.
describe('claudePluginToggleApplies', () => {
  const claudePluginHook = { CLAUDE_PLUGIN_ROOT: '/plugins/claude-mem' };

  it("applies to Claude Code's own start and restart hooks", () => {
    expect(claudePluginToggleApplies(['start'], claudePluginHook)).toBe(true);
    expect(claudePluginToggleApplies(['restart'], claudePluginHook)).toBe(true);
  });

  it('leaves a start from a terminal or another host alone', () => {
    expect(claudePluginToggleApplies(['start'], {})).toBe(false);
    expect(claudePluginToggleApplies(['start'], { ...claudePluginHook, CLAUDE_MEM_QODER_HOOK: '1' })).toBe(false);
  });

  it("never stops the daemon another host's hook spawns", () => {
    expect(claudePluginToggleApplies(['--daemon'], claudePluginHook)).toBe(false);
  });

  it('applies to Claude hooks only', () => {
    expect(claudePluginToggleApplies(['hook', 'claude-code', 'context'], {})).toBe(true);
    expect(claudePluginToggleApplies(['hook', 'claude', 'context'], {})).toBe(true);
    for (const platform of ['codex', 'antigravity-cli', 'cursor', 'gemini']) {
      expect(claudePluginToggleApplies(['hook', platform, 'context'], claudePluginHook)).toBe(false);
    }
    expect(claudePluginToggleApplies(['hook', 'claude-code', 'context'], { CLAUDE_MEM_QODER_HOOK: '1' })).toBe(false);
  });
});
