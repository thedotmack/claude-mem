import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import path from 'path';
import { CLAUDE_MEM_MCP_TOOL_PREFIX } from '../../src/shared/claude-code-plugin-paths.js';

const projectRoot = path.resolve(import.meta.dir, '../..');

/**
 * Claude Code's plugin-name rule, as `claude plugin validate` states it
 * (thedotmack/claude-mem#7267): a third party's plugin name cannot start with
 * "claude-", "anthropic-", "anthropics-", or "cc-plugin-", be "claude",
 * "anthropic", "anthropics", "claude-code", or "claude-mods", or put
 * "official" beside "claude" or "anthropic". The plugin shipped as
 * "claude-mem" until #7267, which failed validation on every release.
 */
function violatesClaudeCodeReservedNames(name: string): boolean {
  const lower = name.toLowerCase();
  if (/^(?:claude-|anthropic-|anthropics-|cc-plugin-)/.test(lower)) return true;
  if (['claude', 'anthropic', 'anthropics', 'claude-code', 'claude-mods'].includes(lower)) return true;
  if (/official/.test(lower) && /claude|anthropic/.test(lower)) return true;
  return false;
}

describe('plugin name vs Claude Code reserved names (#7267)', () => {
  const claudeManifest = JSON.parse(readFileSync(path.join(projectRoot, 'plugin/.claude-plugin/plugin.json'), 'utf-8')) as { name: string; version: string };
  const marketplace = JSON.parse(readFileSync(path.join(projectRoot, '.claude-plugin/marketplace.json'), 'utf-8')) as {
    plugins: Array<{ name: string; version: string; source: string }>;
    renames: Record<string, string>;
  };

  it('the Claude plugin manifest name is not one of Claude Code\'s reserved names', () => {
    expect(violatesClaudeCodeReservedNames(claudeManifest.name)).toBe(false);
  });

  it('the marketplace entry for this plugin matches the manifest name, so install ids line up', () => {
    const entry = marketplace.plugins.find((plugin) => plugin.source === './plugin');
    expect(entry).toBeDefined();
    expect(entry!.name).toBe(claudeManifest.name);
  });

  it('the marketplace renames the old id over, so pre-rename installs migrate', () => {
    expect(marketplace.renames['claude-mem']).toBe('cmem');
  });

  it('the MCP tool prefix follows the manifest name, so tool allowlists and deny hints stay valid across a rename', () => {
    // Claude Code names a plugin MCP server's tools mcp__plugin_<plugin name>_<server name>__.
    // The refresh runner's allowedTools and the read-gate deny hint derive from this constant;
    // pinning it to the manifest keeps them from outliving the next rename.
    expect(CLAUDE_MEM_MCP_TOOL_PREFIX).toBe(`mcp__plugin_${claudeManifest.name}_mcp-search__`);
  });
});
