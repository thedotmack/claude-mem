import { describe, expect, it } from 'bun:test';
import { mcpAppFromTool } from '../../src/shared/mcp-app.js';

const names = { connectors: new Map<string, string>(), servers: ['google', 'google drive', 'Linear'] };
const key = (tool: string, platform?: string) => mcpAppFromTool(tool, names, platform)?.key ?? null;

describe('the app behind a tool call', () => {
  it('finds the registered app in names that do not mark where it ends, longest first', () => {
    expect(key('mcp_google_drive_search', 'kiro')).toBe('google-drive');
    expect(key('mcp_google_search', 'gemini')).toBe('google');
    expect(key('linear_list_issues', 'opencode')).toBe('linear');
    expect(key('slack__read_channel')).toBe('slack');
  });
  it('never files an unregistered app under another one', () => {
    expect(key('mcp_googlex_search', 'kiro')).toBe('googlex-search');
    expect(key('slack_read_channel', 'opencode')).toBe('slack-read-channel');
  });
  it('leaves built-in tools and claude-mem alone', () => {
    for (const tool of ['apply_patch', 'assistant_message', 'plan_exit', 'Bash', 'webfetch', 'claude_mem_search']) expect(key(tool, 'opencode')).toBeNull();
    expect(key('mcp_claude_mem_search', 'kiro')).toBeNull();
    expect(key('execute_pwsh', 'kiro')).toBeNull();
  });
});
