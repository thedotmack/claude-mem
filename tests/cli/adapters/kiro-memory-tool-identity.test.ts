import { expect, test } from 'bun:test';
import { kiroAdapter } from '../../../src/cli/adapters/kiro.js';
import { isRecursiveMemoryTool, isExplicitMemoryWrite } from '../../../src/shared/memory-retrieval-tools.js';

function classifyPostToolUse(tool_name: string) {
  const input = kiroAdapter.normalizeInput({
    session_id: 'kiro-session', hook_event_name: 'PostToolUse', cwd: process.cwd(),
    tool_name, tool_input: { query: 'build notes' }, tool_response: 'Found build notes.',
  });
  return {
    recursive: isRecursiveMemoryTool(input.toolName!),
    explicitWrite: isExplicitMemoryWrite(input.toolName!),
  };
}

test('Kiro recall results from the installed server are excluded from observation capture', () => {
  expect(classifyPostToolUse('mcp_claude-mem_search')).toEqual({ recursive: true, explicitWrite: false });
  expect(classifyPostToolUse('mcp_claude-mem_get_observations')).toEqual({ recursive: true, explicitWrite: false });
});

test('Kiro does not observe the echo of its own explicit memory write', () => {
  expect(classifyPostToolUse('mcp_claude-mem_save_memory')).toEqual({ recursive: false, explicitWrite: true });
});

test('Kiro still captures a different MCP server’s search', () => {
  expect(classifyPostToolUse('mcp_github_search')).toEqual({ recursive: false, explicitWrite: false });
});
