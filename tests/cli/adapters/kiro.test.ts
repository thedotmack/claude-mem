import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import path from 'path';
import { getPlatformAdapter, kiroAdapter } from '../../../src/cli/adapters/index.js';
import { AdapterRejectedInput } from '../../../src/cli/adapters/errors.js';

// Real Kiro IDE 1.6.32 payloads, sanitized (tests/fixtures/hosts/kiro-hooks.json).
const fixture = JSON.parse(
  readFileSync(path.join(import.meta.dir, '..', '..', 'fixtures', 'hosts', 'kiro-hooks.json'), 'utf-8'),
);
const payloads = fixture.payloads;
const SESSION_ID = 'sess_00000000-0000-4000-8000-000000000001';
const PROJECT = '/Users/example/projects/kiro probe ws';
const PROBE = `${PROJECT}/probe.txt`;

function rejectionReason(raw: unknown): string | undefined {
  try {
    kiroAdapter.normalizeInput(raw);
  } catch (error) {
    if (error instanceof AdapterRejectedInput) return error.reason;
    throw error;
  }
  return undefined;
}

describe('kiroAdapter against real Kiro payloads', () => {
  test('is the adapter for the kiro platform', () => {
    expect(getPlatformAdapter('kiro')).toBe(kiroAdapter);
  });

  test('handles UserPromptSubmit before SessionStart for the same session, in fixture order', () => {
    const prompt = kiroAdapter.normalizeInput(payloads.UserPromptSubmit);
    const start = kiroAdapter.normalizeInput(payloads.SessionStart);
    expect(prompt.sessionId).toBe(SESSION_ID);
    expect(prompt.cwd).toBe(PROJECT);
    expect(prompt.prompt).toBe(payloads.UserPromptSubmit.prompt);
    expect(prompt.hookEventName).toBe('UserPromptSubmit');
    expect(start.sessionId).toBe(SESSION_ID);
    expect(start.cwd).toBe(PROJECT);
    expect(start.hookEventName).toBe('SessionStart');
  });

  test('maps execute_bash to Bash, keeps the native name, command and the plain-string response', () => {
    const payload = payloads.PostToolUseExecuteBash;
    const input = kiroAdapter.normalizeInput(payload);
    expect(input.toolName).toBe('Bash');
    expect(input.nativeToolName).toBe('execute_bash');
    expect(input.toolInput).toEqual(payload.tool_input);
    expect((input.toolInput as Record<string, unknown>).command).toBe('echo "hi"');
    expect(input.toolResponse).toBe('Output:\nhi\r\n\nExit Code: -1');
    expect(input.toolUseId).toBeUndefined();
  });

  test('maps read_file to Read and adds file_path, keeping path', () => {
    const input = kiroAdapter.normalizeInput(payloads.PostToolUseReadFile);
    expect(input.toolName).toBe('Read');
    expect(input.nativeToolName).toBe('read_file');
    expect(input.toolInput).toEqual({ ...payloads.PostToolUseReadFile.tool_input, file_path: `${PROJECT}/notes.txt` });
    expect(typeof input.toolResponse).toBe('string');
  });

  test('maps fs_write to Write and adds file_path and content, keeping Kiro fields', () => {
    const input = kiroAdapter.normalizeInput(payloads.PostToolUseFsWrite);
    expect(input.toolName).toBe('Write');
    expect(input.toolInput).toEqual({ path: PROBE, text: 'one', file_path: PROBE, content: 'one' });
  });

  test('maps str_replace to Edit and adds file_path, old_string and new_string, keeping Kiro fields', () => {
    const input = kiroAdapter.normalizeInput(payloads.PostToolUseStrReplace);
    expect(input.toolName).toBe('Edit');
    expect(input.toolInput).toEqual({
      path: PROBE, oldStr: 'one', newStr: 'two', replace_all: false,
      file_path: PROBE, old_string: 'one', new_string: 'two',
    });
  });

  test('does not change the payload it was given', () => {
    const payload = structuredClone(payloads.PostToolUseStrReplace);
    kiroAdapter.normalizeInput(payload);
    expect(payload).toEqual(payloads.PostToolUseStrReplace);
  });

  test('normalizes Stop and a hand-sent SessionEnd without throwing', () => {
    expect(kiroAdapter.normalizeInput(payloads.Stop).hookEventName).toBe('Stop');
    const end = kiroAdapter.normalizeInput({ ...payloads.Stop, hook_event_name: 'SessionEnd', reason: 'other' });
    expect(end.reason).toBe('other');
    expect(end.hookEventName).toBe('SessionEnd');
  });
});

describe('kiroAdapter tool input fields', () => {
  const normalize = (tool_name: string, tool_input: unknown) =>
    kiroAdapter.normalizeInput({ session_id: 's', cwd: PROJECT, tool_name, tool_input });

  test('keeps an existing file_path and adds none when path is not a string', () => {
    expect(normalize('read_file', { path: '/a', file_path: '/b' }).toolInput).toEqual({ path: '/a', file_path: '/b' });
    expect(normalize('read_file', { path: 42 }).toolInput).toEqual({ path: 42 });
  });

  test.each([undefined, null, 'text', ['/a']])('passes a file tool input of %p through unchanged', (toolInput) => {
    expect(normalize('fs_write', toolInput).toolInput).toEqual(toolInput);
  });

  test('leaves the input of other tools unchanged', () => {
    const toolInput = { path: '/a', text: 'x', oldStr: 'o', newStr: 'n' };
    expect(normalize('fs_append', toolInput).toolInput).toEqual(toolInput);
    expect(normalize('list_directory', toolInput).toolInput).toEqual(toolInput);
  });
});

describe('kiroAdapter tool names', () => {
  const normalize = (tool_name: string) => kiroAdapter.normalizeInput({ session_id: 's', cwd: PROJECT, tool_name });

  test.each([
    ['read_file', 'Read'], ['fs_write', 'Write'], ['str_replace', 'Edit'], ['execute_bash', 'Bash'],
    ['grep_search', 'Grep'], ['file_search', 'Glob'], ['web_fetch', 'WebFetch'], ['remote_web_search', 'WebSearch'],
  ])('maps %s to %s', (kiroName, claudeName) => {
    expect(normalize(kiroName).toolName).toBe(claudeName);
    expect(normalize(kiroName).nativeToolName).toBe(kiroName);
  });

  test.each(['mcp_github_search', 'execute_pwsh', 'fs_append', 'list_directory', 'task_create', 'constructor', '__proto__'])(
    'passes %s through unchanged', (toolName) => {
      const input = normalize(toolName);
      expect(input.toolName).toBe(toolName);
      expect(JSON.parse(JSON.stringify(input)).toolName).toBe(toolName);
    },
  );
});

describe('kiroAdapter session id and cwd', () => {
  test.each([
    ['missing', { cwd: PROJECT }],
    ['empty', { cwd: PROJECT, session_id: '' }],
  ])('rejects a %s session_id', (_label, payload) => {
    expect(rejectionReason(payload)).toBe('missing_session_id');
  });

  test.each([['empty', ''], ['not a string', 42]])('rejects an %s cwd', (_label, cwd) => {
    expect(rejectionReason({ session_id: 's', cwd })).toBe('invalid_cwd');
  });

  test('falls back to process.cwd() when the payload has no cwd', () => {
    expect(kiroAdapter.normalizeInput({ session_id: 's' }).cwd).toBe(process.cwd());
  });
});

describe('kiroAdapter.formatOutput', () => {
  test('prints the context as plain text', () => {
    const result = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'memory' } };
    expect(kiroAdapter.formatOutput(result)).toBe('memory');
  });

  test('prints nothing without context', () => {
    expect(kiroAdapter.formatOutput({})).toBe('');
    expect(kiroAdapter.formatOutput({ continue: true, suppressOutput: true })).toBe('');
    expect(kiroAdapter.formatOutput({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: '' } })).toBe('');
  });
});
