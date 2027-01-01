import { hookHostPlatform } from '../../../src/cli/hook-command.js';
import { describe, it, expect } from 'bun:test';
import { claudeCodeAdapter } from '../../../src/cli/adapters/claude-code.js';
import { extractObservationFileEvidence } from '../../../src/services/worker/agents/ResponseProcessor.js';
import { shellCommandOf } from '../../../src/shared/shell-command-skip.js';

describe('claudeCodeAdapter.normalizeInput — Grok Build camelCase', () => {
  const base = { sessionId: 's1', cwd: '/tmp' };

  it('reads camelCase fields when snake_case is absent', () => {
    const normalized = claudeCodeAdapter.normalizeInput({
      ...base,
      userPrompt: 'hello',
      toolName: 'read_file',
      toolInput: { target_file: 'C:/src/a.ts' },
      toolResult: { ok: true },
      toolUseId: 'tu1',
      transcriptPath: 'C:/t.jsonl',
      lastAssistantMessage: 'done',
      stopHookActive: true,
      agentId: 'agent-1',
      agentType: 'general',
    });
    expect(normalized.sessionId).toBe('s1');
    expect(normalized.prompt).toBe('hello');
    expect(normalized.toolName).toBe('read_file');
    expect(normalized.toolInput).toEqual({ target_file: 'C:/src/a.ts', file_path: 'C:/src/a.ts' });
    expect(normalized.toolResponse).toEqual({ ok: true });
    expect(normalized.toolUseId).toBe('tu1');
    expect(normalized.transcriptPath).toBe('C:/t.jsonl');
    expect(normalized.lastAssistantMessage).toBe('done');
    expect(normalized.stopHookActive).toBeUndefined();
    expect(normalized.agentId).toBe('agent-1');
    expect(normalized.agentType).toBe('general');
  });

  it('keeps a non-empty snake_case value ahead of camelCase', () => {
    const toolInput = { file_path: 'snake.ts', target_file: 'other.ts' };
    const normalized = claudeCodeAdapter.normalizeInput({
      session_id: 'snake',
      sessionId: 'camel',
      cwd: '/tmp',
      prompt: 'snake-prompt',
      userPrompt: 'camel-prompt',
      tool_name: 'Read',
      toolName: 'read_file',
      tool_input: toolInput,
      toolInput: { target_file: 'camel.ts' },
      tool_response: 'snake-out',
      toolResult: 'camel-out',
      tool_use_id: 'snake-id',
      toolUseId: 'camel-id',
      transcript_path: 'snake.jsonl',
      transcriptPath: 'camel.jsonl',
      last_assistant_message: 'snake-last',
      lastAssistantMessage: 'camel-last',
      stop_hook_active: false,
      stopHookActive: true,
      agent_id: 'snake-agent',
      agentId: 'camel-agent',
      agent_type: 'snake-type',
      subagentType: 'camel-type',
    });
    expect(normalized.sessionId).toBe('snake');
    expect(normalized.prompt).toBe('snake-prompt');
    expect(normalized.toolName).toBe('Read');
    expect(normalized.toolInput).toBe(toolInput);
    expect(normalized.toolResponse).toBe('snake-out');
    expect(normalized.toolUseId).toBe('snake-id');
    expect(normalized.transcriptPath).toBe('snake.jsonl');
    expect(normalized.lastAssistantMessage).toBe('snake-last');
    expect(normalized.stopHookActive).toBeUndefined();
    expect(normalized.agentId).toBe('snake-agent');
    expect(normalized.agentType).toBe('snake-type');
  });

  it('falls through an empty snake string and copies filePath or path onto file_path for read_file', () => {
    const fromFilePath = claudeCodeAdapter.normalizeInput({
      ...base,
      tool_name: '',
      toolName: 'read_file',
      tool_input: { file_path: '', filePath: 'from-camel.ts' },
    });
    expect(fromFilePath.toolName).toBe('read_file');
    expect(fromFilePath.toolInput).toEqual({ file_path: 'from-camel.ts', filePath: 'from-camel.ts' });

    const fromPath = claudeCodeAdapter.normalizeInput({
      ...base,
      toolName: 'read_file',
      toolInput: { path: 'from-path.ts' },
    });
    expect(fromPath.toolInput).toEqual({ path: 'from-path.ts', file_path: 'from-path.ts' });

    const fromTarget = claudeCodeAdapter.normalizeInput({ ...base, toolName: 'read_file', toolInput: { target_file: 'a.ts' } });
    expect(fromTarget.toolInput).toEqual({ target_file: 'a.ts', file_path: 'a.ts' });
  });

  // Payload shapes from Grok Build's user guide (10-hooks.md) and its SearchReplaceOutput type.
  it('captures the shell and edit tools under the names capture knows', () => {
    for (const toolName of ['run_terminal_command', 'run_terminal_cmd']) {
      const shell = claudeCodeAdapter.normalizeInput({ ...base, toolName, toolInput: { command: 'gh auth token' } });
      expect(shell.nativeToolName).toBe(toolName);
      expect(shellCommandOf(shell.toolName!, shell.toolInput)).toBe('gh auth token');
    }
    const modified = (toolResult: unknown) => {
      const edit = claudeCodeAdapter.normalizeInput({
        ...base, toolName: 'search_replace', toolResult,
        toolInput: { file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' },
      });
      return extractObservationFileEvidence([{
        type: 'observation', tool_name: edit.toolName, tool_input: edit.toolInput, tool_response: edit.toolResponse,
      }]).files_modified;
    };
    expect(modified({ type: 'SearchReplace', EditsApplied: { old_string: 'a', new_string: 'b' } })).toEqual(['/repo/src/a.ts']);
    expect(modified({ type: 'SearchReplace', NoMatchesFound: { message: 'not found', file_path: '/repo/src/a.ts' } })).toEqual([]);
  });

  it('leaves Claude Code Grep and Glob input alone: their path is a directory, not a file read', () => {
    for (const tool_name of ['Grep', 'Glob']) {
      const tool_input = { pattern: 'x', path: 'src' };
      const normalized = claudeCodeAdapter.normalizeInput({ session_id: 's1', cwd: '/tmp', tool_name, tool_input });
      expect(normalized.toolInput).toBe(tool_input);
      expect((normalized.toolInput as Record<string, unknown>).file_path).toBeUndefined();
    }
  });

  it('ignores stopHookActive so a blocked stop cannot drop later summaries', () => {
    expect(claudeCodeAdapter.normalizeInput({ ...base, stopHookActive: true }).stopHookActive).toBeUndefined();
    expect(claudeCodeAdapter.normalizeInput({ ...base, stopHookActive: false }).stopHookActive).toBeUndefined();
    expect(claudeCodeAdapter.normalizeInput({ ...base, stopHookActive: 'yes' }).stopHookActive).toBeUndefined();
  });

  it('uses subagentType when agent_type and agentType are absent', () => {
    expect(claudeCodeAdapter.normalizeInput({ ...base, subagentType: 'explore' }).agentType).toBe('explore');
  });
});

describe('Claude-compatible hook attribution', () => {
  it('recognizes Cursor marketplace hooks without relabeling a Claude terminal', () => {
    const cursor = { CURSOR_VERSION: '2.0', CURSOR_PLUGIN_ROOT: '/cursor/plugins/legacy' };
    expect(hookHostPlatform('claude-code', cursor)).toBe('cursor');
    expect(hookHostPlatform('claude-code', { CURSOR_VERSION: '2.0' })).toBe('claude-code');
    expect(hookHostPlatform('claude-code', { ...cursor, GROK_HOOK_EVENT: 'PostToolUse' })).toBe('grok-build');
  });
});
