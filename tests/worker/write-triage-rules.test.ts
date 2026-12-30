import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  evaluateWriteTriageRule as evaluate,
  hasToolErrorOrFailure,
  isProtectedMutatingTool,
} from '../../src/shared/write-triage-rules.js';

const read = {
  toolName: 'Read', toolInput: { file_path: 'src/a.ts', offset: 1, limit: 100 },
  toolResponse: 'const a = 42;', promptNumber: 1, cwd: '/repo', agentId: 'agent',
  branch: 'main', commitSha: 'abc',
};
const git = { ...read, toolName: 'Bash', toolInput: { command: 'git status' }, toolResponse: '' };

describe('write triage protection', () => {
  it.each([
    'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'write_file', 'edit_file', 'apply_patch',
    'replace_file_content', 'multi_replace_file_content', 'write_to_file', 'create_file',
    'delete_file', 'Patch', 'FileEdit',
  ])('keeps %s and invalidates a preceding read even on failure', toolName => {
    expect(isProtectedMutatingTool(toolName.toUpperCase())).toBe(true);
    const first = evaluate(read);
    for (const toolResponse of ['', { is_error: true }]) {
      const edit = evaluate({ ...read, toolName, toolResponse }, first.readFingerprint);
      expect(edit.action).toBe('keep');
      expect(edit.readFingerprint).toBeNull();
      expect(evaluate(read, edit.readFingerprint).action).toBe('keep');
    }
  });

  it('detects failures before dropping discovery, clean git or repeated reads', () => {
    for (const failure of [
      { is_error: true }, { isError: true }, { is_interrupt: true }, { isInterrupt: true },
      { interrupted: true }, { exitCode: -1 }, { exit_code: 1 }, { status: 2 },
      { error: 'denied' }, { error: {} }, { stderr: 'ERROR' }, { stderr: 'Traceback' },
      { stderr: 'Exception' }, { stderr: 'failed' },
    ]) {
      const output = { stdout: '', ...failure };
      for (const toolResponse of [output, JSON.stringify(output), JSON.stringify(JSON.stringify(output))]) {
        expect(hasToolErrorOrFailure('Bash', toolResponse)).toBe(true);
        for (const toolName of ['Glob', 'Bash', 'Read']) {
          const event = { ...(toolName === 'Bash' ? git : read), toolName, toolResponse };
          expect(evaluate(event, evaluate(event).readFingerprint).action).toBe('keep');
        }
      }
    }
  });

  it.each(['Exit code 1', 'Command failed', 'Error:', 'TypeError:', 'SyntaxError:', 'FAIL test', 'Traceback'])(
    'detects raw %s', text => {
      for (const toolResponse of [text, JSON.stringify(text), { stdout: text }]) {
        expect(hasToolErrorOrFailure('LS', toolResponse)).toBe(true);
        expect(evaluate({ ...read, toolName: 'LS', toolResponse }).action).toBe('keep');
      }
    },
  );

  it('keeps failures inside tool result blocks and stderr', () => {
    for (const toolResponse of [{ content: [{ text: 'Error: missing file' }] }, { stderr: 'Exit code 2' }]) {
      expect(evaluate({ ...git, toolName: 'Glob', toolResponse }).action).toBe('keep');
    }
  });

  it('does not mistake success flags or plain paths for failures', () => {
    expect(isProtectedMutatingTool('Read')).toBe(false);
    expect(hasToolErrorOrFailure('Bash', {
      stdout: 'Exit code 0', stderr: '', exitCode: 0, error: '', is_error: false, interrupted: false,
    })).toBe(false);
    expect(hasToolErrorOrFailure('Glob', 'src/error.ts')).toBe(false);
  });
});

describe('low-value tool events', () => {
  it.each(['Glob', 'LS', 'list_dir', 'find_by_name'])('skips successful %s', toolName => {
    expect(evaluate({ ...read, toolName }).action).toBe('skip');
  });

  it.each(['Bash', 'run_command', 'exec_command', 'PowerShell'])('skips only clean Git checks in %s', toolName => {
    for (const command of [
      'git status', 'git status -s', 'git status --short', 'git status --porcelain',
      'git diff', 'git diff --stat', 'git diff --cached',
    ]) {
      const toolInput = JSON.stringify(toolName === 'exec_command' ? { cmd: command } : { command });
      for (const toolResponse of ['', '  \n', JSON.stringify({ stdout: '', exitCode: 0 })]) {
        expect(evaluate({ ...git, toolName, toolInput, toolResponse }).action).toBe('skip');
      }
    }
  });

  it('keeps ambiguous commands, changed files and missing output', () => {
    for (const command of ['git status; touch a', 'git diff && git add .', 'git status\ngit commit', 'git diff a', 'git add .']) {
      expect(evaluate({ ...git, toolInput: { command } }).action).toBe('keep');
    }
    for (const toolResponse of [' M a.ts', 'Branches have diverged\nnothing to commit, working tree clean', { stdout: '?? x' }, { stdout: '', stderr: 'warning' }, {}, undefined]) {
      expect(evaluate({ ...git, toolResponse }).action).toBe('keep');
    }
    expect(evaluate({ ...git, toolName: 'other' }).action).toBe('keep');
    expect(evaluate({ ...git, toolResponse: 'On branch main\nnothing to commit, working tree clean\n' }).action).toBe('skip');
  });
});

describe('consecutive read fingerprint', () => {
  it.each(['Read', 'read_file', 'view_file'])('keeps the first %s and skips identical successors', toolName => {
    const event = { ...read, toolName };
    const first = evaluate(event);
    expect(first.action).toBe('keep');
    expect(first.readFingerprint?.outputHash).toBe(createHash('sha256').update(read.toolResponse).digest('hex'));
    const second = evaluate({ ...event, toolInput: JSON.stringify(event.toolInput) }, first.readFingerprint);
    expect(second.action).toBe('skip');
    expect(evaluate(event, second.readFingerprint).action).toBe('skip');
  });

  it('requires a match on every context, range, path and output field', () => {
    const first = evaluate(read);
    for (const change of [
      { promptNumber: 2 }, { cwd: '/other' }, { agentId: 'other' }, { branch: 'other' },
      { commitSha: 'def' }, { toolResponse: read.toolResponse + ' ' },
      ...[{ offset: 2 }, { limit: 99 }, { file_path: 'other.ts' }].map(fields => ({
        toolInput: { ...read.toolInput, ...fields },
      })),
    ]) {
      expect(evaluate({ ...read, ...change }, first.readFingerprint).action).toBe('keep');
    }
  });

  it('normalizes serialized objects and stops matching after an intervening event', () => {
    const first = evaluate({ ...read, toolResponse: { file: { text: 'x', lines: 1 } } });
    const next = { ...read, toolResponse: JSON.stringify({ file: { lines: 1, text: 'x' } }) };
    expect(evaluate(next, first.readFingerprint).action).toBe('skip');
    for (const event of [git, { ...read, toolName: 'Grep' }, { ...read, toolInput: {} }]) {
      expect(evaluate(next, evaluate(event, first.readFingerprint).readFingerprint).action).toBe('keep');
    }
  });

  it('protects Gemini replace, MCP write tools, and Codex/string failure formats', () => {
    for (const toolName of ['replace', 'apply_diff', 'mcp__filesystem__write_file', 'mcp__fs__edit_file']) {
      expect(evaluate({ ...read, toolName }).action).toBe('keep');
    }
    for (const toolResponse of [
      'Process exited with code 1',
      { metadata: { exit_code: 1 } },
      { success: false, stdout: '' },
      { exit_code: '1' },
      { status: 'error' },
    ]) {
      expect(evaluate({ ...git, toolResponse }).action).toBe('keep');
    }
  });
});
