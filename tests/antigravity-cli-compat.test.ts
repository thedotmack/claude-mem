import { describe, it, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { getPlatformAdapter } from '../src/cli/adapters/index.js';
import { isRecursiveMemoryTool, isExplicitMemoryWrite } from '../src/shared/memory-retrieval-tools.js';
import { antigravityCliAdapter } from '../src/cli/adapters/antigravity-cli.js';
import { extractLastAssistantModel, extractLastAssistantTurn, extractLastMessage } from '../src/shared/transcript-parser.js';
import {
  buildAntigravityHooksConfig,
  describeAntigravityHooks,
  healStaleAntigravityHooksConfig,
  mergeHooksIntoConfig,
  readInstalledAntigravityPluginVersion,
  removeClaudeMemHooks,
  toSpaceFreePath,
} from '../src/services/integrations/AntigravityCliHooksInstaller.js';

describe('AntigravityCliHooksInstaller - agy hooks.json schema', () => {
  const BUN = '/usr/local/bin/bun';
  const WORKER = '/home/u/.claude/plugins/marketplaces/thedotmack/plugin/scripts/worker-service.cjs';
  const h = (event: string) => ({ type: 'command', command: `${BUN} ${WORKER} hook antigravity-cli ${event}`, timeout: 30 });

  it('writes the exact named hook shapes and event mappings', () => {
    expect(buildAntigravityHooksConfig(BUN, WORKER)).toEqual({
      'claude-mem': {
        SessionStart: [h('context')],
        PreInvocation: [h('session-init')],
        PostToolUse: [{ matcher: '*', hooks: [h('observation')] }],
        PostInvocation: [h('observation')],
        Stop: [h('summarize')],
      },
    });
  });

  it('normalizes a Windows Bun path in the hook command', () => {
    const config = buildAntigravityHooksConfig(String.raw`C:\bun\bun.exe`, WORKER) as Record<string, any>;
    expect(config['claude-mem'].SessionStart[0].command).toBe(`C:/bun/bun.exe ${WORKER} hook antigravity-cli context`);
  });
});

describe('AntigravityCliHooksInstaller - merge/uninstall migrate and preserve', () => {
  const BUN = '/usr/local/bin/bun';
  const WORKER = '/home/u/.claude/plugins/marketplaces/thedotmack/plugin/scripts/worker-service.cjs';

  it('preserves other named hooks and replaces claude-mem idempotently', () => {
    const existing = {
      'lint-checker': { PostToolUse: [{ matcher: 'run_command', hooks: [{ command: './lint.sh' }] }] },
      'claude-mem': {
        SessionStart: [{ command: 'bun worker-service.cjs hook antigravity-cli context' }],
        PreInvocation: [{ command: 'bun worker-service.cjs hook antigravity-cli context' }],
        PreToolUse: [{ matcher: '*', hooks: [{ command: 'bun worker-service.cjs hook antigravity-cli observation' }] }],
      },
    } as unknown as Parameters<typeof mergeHooksIntoConfig>[0];

    const merged = mergeHooksIntoConfig(existing, buildAntigravityHooksConfig(BUN, WORKER)) as Record<string, any>;

    expect(merged['lint-checker']).toEqual(existing['lint-checker']);
    expect(merged['claude-mem'].SessionStart).toHaveLength(1);
    expect(merged['claude-mem'].SessionStart[0].command).toContain(WORKER);
    expect(merged['claude-mem'].PreInvocation).toHaveLength(1);
    expect(merged['claude-mem'].PreInvocation[0].command).toContain('session-init');
    expect(merged['claude-mem'].PreToolUse).toBeUndefined();

    const twice = mergeHooksIntoConfig(
      merged as unknown as Parameters<typeof mergeHooksIntoConfig>[0],
      buildAntigravityHooksConfig(BUN, WORKER),
    ) as Record<string, any>;
    expect(twice['claude-mem'].SessionStart).toHaveLength(1);
    expect(twice['claude-mem'].PostToolUse).toHaveLength(1);
  });

  it('migrates legacy event-keyed claude-mem entries and keeps others', () => {
    const existing = {
      PreInvocation: [{ matcher: '*', hooks: [{ name: 'claude-mem', type: 'command', command: '"/opt/bun" "/opt/worker-service.cjs" hook antigravity observation', timeout: 10000 }] }],
      PreToolUse: [{ matcher: '*', hooks: [{ name: 'claude-mem', type: 'command', command: '"/opt/bun" "/opt/worker-service.cjs" hook antigravity observation' }] }],
      'other-tool': { Stop: [{ command: './other.sh' }] },
    } as unknown as Parameters<typeof mergeHooksIntoConfig>[0];

    const merged = mergeHooksIntoConfig(existing, buildAntigravityHooksConfig(BUN, WORKER)) as Record<string, any>;

    expect(merged.PreInvocation).toBeUndefined();
    expect(merged.PreToolUse).toBeUndefined();
    expect(merged['other-tool']).toEqual(existing['other-tool']);
    expect(merged['claude-mem'].SessionStart).toHaveLength(1);
  });

  it('preserves custom commands during legacy migration and in-place stale hook repair', () => {
    const stale = { command: 'bun worker-service.cjs hook antigravity-cli context' };
    const custom = { command: './my-tool context' };
    const wrapped = { command: 'bun my-script.js --run /opt/hook-service.cjs hook antigravity-cli observation' };
    const legacy = { name: 'claude-mem', ...custom };
    const config = {
      'claude-mem': {
        PreInvocation: [custom, { ...stale, enabled: false }],
        PreToolUse: [{ matcher: '*', hooks: [wrapped, { command: 'bun hook-service.cjs hook antigravity-cli observation' }] }],
      },
      Stop: [{ hooks: [legacy, { name: 'claude-mem', command: 'bun worker-service.cjs hook antigravity-cli summarize' }] }],
    };
    const dir = mkdtempSync(join(tmpdir(), 'agy-stale-'));
    const file = join(dir, 'hooks.json');
    try {
      writeFileSync(file, JSON.stringify(config));
      expect(healStaleAntigravityHooksConfig(file)).toBe(true);
      const healed = JSON.parse(readFileSync(file, 'utf8'));
      expect(healed['claude-mem'].PreInvocation).toEqual([custom, { command: 'bun worker-service.cjs hook antigravity-cli session-init', enabled: false }]);
      expect(healed['claude-mem'].PreToolUse[0].hooks).toEqual([wrapped]);
      expect(healStaleAntigravityHooksConfig(file)).toBe(false);
      expect(removeClaudeMemHooks(healed).config.Stop).toEqual([{ hooks: [legacy] }]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('uninstall removes only claude-mem (named + legacy) and keeps other hooks', () => {
    const config = {
      'lint-checker': { PostToolUse: [{ matcher: 'run_command', hooks: [{ command: './lint.sh' }] }] },
      'claude-mem': {
        SessionStart: [{ command: 'bun worker-service.cjs hook antigravity-cli context' }],
        PreToolUse: [{ matcher: '*', hooks: [{ command: 'bun worker-service.cjs hook antigravity-cli observation' }] }],
      },
      PreToolUse: [{ matcher: '*', hooks: [{ name: 'claude-mem', command: 'bun worker-service.cjs hook antigravity-cli observation' }, { name: 'other', command: 'd' }] }],
    } as unknown as Parameters<typeof removeClaudeMemHooks>[0];

    const { config: cleaned, removed } = removeClaudeMemHooks(config) as { config: Record<string, any>; removed: number };

    expect(cleaned['claude-mem']).toBeUndefined();
    expect(cleaned['lint-checker']).toEqual((config as Record<string, any>)['lint-checker']);
    expect(cleaned.PreToolUse).toHaveLength(1);
    expect(cleaned.PreToolUse[0].hooks).toHaveLength(1);
    expect(cleaned.PreToolUse[0].hooks[0].name).toBe('other');
    expect(removed).toBe(3);
  });
});

describe('AntigravityCliHooksInstaller - status sees leftover legacy hooks (issue #4196)', () => {
  const BUN = '/usr/local/bin/bun';
  const WORKER = '/home/u/.claude/plugins/marketplaces/thedotmack/plugin/scripts/worker-service.cjs';

  it('counts legacy claude-mem handlers next to a current install, without touching the config', () => {
    const config = {
      ...buildAntigravityHooksConfig(BUN, WORKER),
      PreToolUse: [{ matcher: '*', hooks: [{ name: 'claude-mem', command: '"/opt/bun" "/opt/worker-service.cjs" hook antigravity observation' }, { name: 'other', command: 'keep' }] }],
      Stop: [{ matcher: '*', hooks: [{ name: 'claude-mem', command: '"/opt/bun" "/opt/worker-service.cjs" hook antigravity observation', timeout: 10000 }] }],
    } as unknown as Parameters<typeof describeAntigravityHooks>[0];

    const { installedEvents, legacyHandlerCount, hasStalePreInvocation } = describeAntigravityHooks(config);

    expect(installedEvents).toEqual(['SessionStart', 'PreInvocation', 'PostToolUse', 'PostInvocation', 'Stop']);
    expect(legacyHandlerCount).toBe(2);
    expect(hasStalePreInvocation).toBe(false);
    expect((config as Record<string, any>).PreToolUse[0].hooks).toHaveLength(2);
    expect((config as Record<string, any>).Stop).toHaveLength(1);
  });

  it('flags stale PreInvocation handler in named claude-mem config (issue #4911, #4912)', () => {
    const config = {
      'claude-mem': {
        PreInvocation: [{ command: 'bun worker-service.cjs hook antigravity-cli context' }],
        PostToolUse: [{ matcher: '*', hooks: [{ command: 'bun worker-service.cjs hook antigravity-cli observation' }] }],
      },
    } as unknown as Parameters<typeof describeAntigravityHooks>[0];

    const { installedEvents, legacyHandlerCount, hasStalePreInvocation } = describeAntigravityHooks(config);

    expect(hasStalePreInvocation).toBe(true);
    // The stale context handler is not the session-init mapping, so it isn't installed.
    expect(installedEvents).toEqual(['PostToolUse']);
    expect(legacyHandlerCount).toBe(0);
  });

  it('treats a PreInvocation routed to session-init as current, not stale (#5078)', () => {
    const config = {
      'claude-mem': {
        PreInvocation: [{ command: 'bun worker-service.cjs hook antigravity-cli session-init' }],
      },
    } as unknown as Parameters<typeof describeAntigravityHooks>[0];

    const { installedEvents, hasStalePreInvocation } = describeAntigravityHooks(config);

    expect(hasStalePreInvocation).toBe(false);
    expect(installedEvents).toEqual(['PreInvocation']);
  });

  it("does not count another tool's top-level event arrays as claude-mem leftovers", () => {
    const config = {
      Stop: [{ matcher: '*', hooks: [{ name: 'other', command: './other.sh' }] }],
    } as unknown as Parameters<typeof describeAntigravityHooks>[0];

    expect(describeAntigravityHooks(config)).toEqual({ installedEvents: [], legacyHandlerCount: 0, hasStalePreInvocation: false });
  });
});

describe('antigravityCliAdapter - normalizeInput (camelCase protojson stdin)', () => {
  it('falls back to process.cwd() when nothing provides a cwd', () => {
    const savedCwd = process.env.GEMINI_CWD;
    const savedProjectDir = process.env.GEMINI_PROJECT_DIR;
    const savedClaudeDir = process.env.CLAUDE_PROJECT_DIR;
    delete process.env.GEMINI_CWD;
    delete process.env.GEMINI_PROJECT_DIR;
    delete process.env.CLAUDE_PROJECT_DIR;
    try {
      const result = antigravityCliAdapter.normalizeInput({ conversationId: 'c' });
      expect(result.cwd).toBe(process.cwd());
    } finally {
      if (savedCwd !== undefined) process.env.GEMINI_CWD = savedCwd;
      if (savedProjectDir !== undefined) process.env.GEMINI_PROJECT_DIR = savedProjectDir;
      if (savedClaudeDir !== undefined) process.env.CLAUDE_PROJECT_DIR = savedClaudeDir;
    }
  });

  it('records a successful PostToolUse, which carries no error key (#5078)', () => {
    const result = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { name: 'Read', args: { path: '/tmp/x' } },
      stepIdx: 3,
    });
    expect(result.toolName).toBe('Read');
    expect(result.toolInput).toEqual({ path: '/tmp/x' });
    expect(result.toolResponse).toEqual({ status: 'completed' });
  });

  it('records a PostToolUse error from the error key', () => {
    const result = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { name: 'Bash', args: { command: 'boom' } },
      error: 'command failed',
    });
    expect(result.toolName).toBe('Bash');
    expect(result.toolResponse).toEqual({ is_error: true, error: 'command failed' });
  });

  it('preserves PostToolUse result output from agy 1.5+, including non-zero shell exits and error+result combinations', () => {
    const ok = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { id: 'call_1', name: 'run_command', args: { CommandLine: 'echo hi' } },
      stepIdx: 2,
      error: '',
      result: 'Command exited with code 0.\n\nCommand output:\nhi\r\n',
    });
    expect(ok.toolResponse).toBe('Command exited with code 0.\n\nCommand output:\nhi\r\n');
    expect(ok.toolUseId).toBe('c-step-2');

    const nonZero = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { id: 'call_2', name: 'run_command', args: { CommandLine: 'exit 7' } },
      stepIdx: 4,
      error: '',
      result: 'Command exited with code 7.\n\nCommand output:\nstderr detail\r\n',
    });
    expect(nonZero.toolResponse).toBe('Command exited with code 7.\n\nCommand output:\nstderr detail\r\n');

    const errWithResult = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { id: 'call_3', name: 'run_command', args: { CommandLine: 'fail' } },
      error: 'exit status 1',
      result: 'partial output',
    });
    expect(errWithResult.toolResponse).toEqual({
      is_error: true,
      error: 'exit status 1',
      result: 'partial output',
    });
    expect(errWithResult.toolUseId).toBe('c-call_3');

    const emptyResult = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      toolCall: { id: 'call_4', name: 'run_command', args: { CommandLine: 'true' } },
      error: '',
      result: '   ',
    });
    expect(emptyResult.toolResponse).toEqual({ status: 'completed' });
  });

  it('makes no observation for an invocation payload without a transcript (#5665)', () => {
    const result = antigravityCliAdapter.normalizeInput({
      workspacePaths: ['/tmp'],
      conversationId: 'c',
      invocationNum: 1,
      initialNumSteps: 0,
    });
    expect(result.toolName).toBeUndefined();
    expect(result.toolInput).toEqual({ prompt: 'User Query' });
    expect(result.toolResponse).toBeUndefined();
  });

  it('pulls prompt (USER_INPUT) and response (PLANNER_RESPONSE) from the transcript on an invocation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-transcript-'));
    const transcriptPath = join(dir, 'transcript.jsonl');
    writeFileSync(
      transcriptPath,
      [
        JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>fix the bug</USER_REQUEST>' }),
        JSON.stringify({ step_index: 1, source: 'MODEL', type: 'RUN_COMMAND', content: 'ls' }),
        JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'I fixed it.' }),
      ].join('\n') + '\n',
    );

    const result = antigravityCliAdapter.normalizeInput({
      workspacePaths: [dir],
      conversationId: 'c',
      transcriptPath,
      invocationNum: 0,
      initialNumSteps: 2,
    });

    expect(result.prompt).toBe('fix the bug');
    expect(result.toolInput).toEqual({ prompt: 'fix the bug' });
    expect(result.toolResponse).toEqual({ response: 'I fixed it.' });
  });
});

describe('antigravityCliAdapter - native camelCase and toolCall support', () => {
  it('normalizes Antigravity CLI camelCase conversationId, workspacePaths, and toolCall', () => {
    const result = antigravityCliAdapter.normalizeInput({
      conversationId: 'conv-12345',
      workspacePaths: ['/path/to/project'],
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'npm test' },
      },
    });

    expect(result.sessionId).toBe('conv-12345');
    expect(result.cwd).toBe('/path/to/project');
    expect(result.toolName).toBe('run_command');
    expect(result.toolInput).toEqual({ CommandLine: 'npm test', command: 'npm test' });
  });

  it('normalizes Antigravity CLI Stop event termination payload', () => {
    const result = antigravityCliAdapter.normalizeInput({
      conversationId: 'conv-999',
      workspacePaths: ['/path/to/project'],
      transcriptPath: '/path/to/transcript.jsonl',
      terminationReason: 'model_stop',
    });

    expect(result.sessionId).toBe('conv-999');
    expect(result.cwd).toBe('/path/to/project');
    expect(result.transcriptPath).toBe('/path/to/transcript.jsonl');
  });
});

describe('platform-source - antigravity-cli support', () => {
  it('normalizes antigravity, agy, and antigravity-cli to antigravity-cli', async () => {
    const { normalizePlatformSource, sortPlatformSources } = await import('../src/shared/platform-source.js');
    expect(normalizePlatformSource('antigravity')).toBe('antigravity-cli');
    expect(normalizePlatformSource('agy')).toBe('antigravity-cli');
    expect(normalizePlatformSource('antigravity-cli')).toBe('antigravity-cli');
    expect(normalizePlatformSource('ANTIGRAVITY')).toBe('antigravity-cli');

    expect(normalizePlatformSource('Antigravity CLI')).toBe('antigravity-cli');

    const sorted = sortPlatformSources(['cursor', 'antigravity-cli', 'codex', 'claude']);
    expect(sorted).toEqual(['claude', 'codex', 'antigravity-cli', 'cursor']);
  });

  it('matches whole tokens only, so unrelated names are left alone', async () => {
    const { normalizePlatformSource } = await import('../src/shared/platform-source.js');
    expect(normalizePlatformSource('legacy-agy-tool')).toBe('legacy-agy-tool');
    expect(normalizePlatformSource('agyle')).toBe('agyle');
  });


});

describe('antigravityCliAdapter - formatOutput (strict protojson stdout)', () => {
  it('emits {} for a successful result', () => {
    expect(antigravityCliAdapter.formatOutput({ continue: true, suppressOutput: true })).toEqual({});
  });

  it('emits injectSteps for a context-injection result and strips ANSI', () => {
    expect(antigravityCliAdapter.formatOutput({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '\u001b[31mpast context\u001b[0m' },
    })).toEqual({ injectSteps: [{ systemMessage: { systemMessage: 'past context' } }] });
  });

  it('emits a deny decision when the result blocks', () => {
    expect(antigravityCliAdapter.formatOutput({ continue: false, reason: 'nope' })).toEqual({ decision: 'deny', reason: 'nope' });
  });
});

describe('transcript-parser - Antigravity PLANNER_RESPONSE / USER_INPUT nodes', () => {
  function writeTranscript(lines: object[]): string {
    const dir = mkdtempSync(join(tmpdir(), 'agy-parser-'));
    const p = join(dir, 'transcript.jsonl');
    writeFileSync(p, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return p;
  }

  it('extracts the last PLANNER_RESPONSE as the assistant message', () => {
    const p = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'hello' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'first answer' },
      { type: 'RUN_COMMAND', source: 'MODEL', content: 'ls -la' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'final answer' },
    ]);
    expect(extractLastMessage(p, 'assistant')).toBe('final answer');
  });

  it('extracts the last USER_INPUT as the user message', () => {
    const p = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'first request' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'ok' },
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'second request' },
    ]);
    expect(extractLastMessage(p, 'user')).toBe('second request');
  });

  it('does not treat MODEL-sourced tool nodes as assistant text', () => {
    const p = writeTranscript([
      { type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'the real answer' },
      { type: 'VIEW_FILE', source: 'MODEL', content: 'file contents that must be ignored' },
    ]);
    expect(extractLastMessage(p, 'assistant')).toBe('the real answer');
  });

  it('extracts the newest top-level model from Antigravity PLANNER_RESPONSE entries', () => {
    const p = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'hello' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-3.8-flash', content: 'first' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-4-neon-high', content: 'second' },
    ]);
    expect(extractLastAssistantModel(p)).toBe('gemini-4-neon-high');
    expect(extractLastAssistantTurn(p, true)).toEqual({ text: 'second', model: 'gemini-4-neon-high' });
  });

  it('synthesizes a fallback description when Antigravity ends on tool-only PLANNER_RESPONSE entries, and prefers real text when present', () => {
    const toolOnly = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'check files' },
      {
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        model: 'gemini-4-neon-high',
        tool_calls: [
          { name: 'read_file', args: { Path: '"/home/user/project/app.ts"' } },
          { name: 'run_command', args: { CommandLine: '"bun test"' } },
        ],
      },
    ]);
    expect(extractLastAssistantTurn(toolOnly, true)).toEqual({
      text: '[Session ended mid-task. Last tools used: read_file(/home/user/project/app.ts), run_command(bun test)]',
      model: 'gemini-4-neon-high',
    });

    const withEarlierText = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'check files' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-4-neon-high', content: 'Summary before final tool.' },
      {
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        model: 'gemini-4-neon-high',
        tool_calls: [{ name: 'run_command', args: { CommandLine: '"bun test"' } }],
      },
    ]);
    expect(extractLastMessage(withEarlierText, 'assistant')).toBe('Summary before final tool.');
  });

  it('strips <private> blocks from Antigravity tool-only commands and paths before 60-char truncation', () => {
    const privatePastCutoff = writeTranscript([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'run secret command' },
      {
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        model: 'gemini-4-neon-high',
        tool_calls: [
          {
            name: 'run_command',
            args: {
              CommandLine: JSON.stringify(
                'echo prefix <private>SENSITIVE_TOKEN_EXTENDING_PAST_SIXTY_CHARACTER_BOUNDARY_1234567890</private> suffix',
              ),
            },
          },
          {
            name: 'run_command',
            args: { CommandLine: JSON.stringify('<private>ONLY_PRIVATE_SECRET_COMMAND</private>') },
          },
          {
            name: 'read_file',
            args: { Path: JSON.stringify('/tmp/<private>secret-dir</private>/notes.md') },
          },
        ],
      },
    ]);
    const extracted = extractLastAssistantTurn(privatePastCutoff, true);
    expect(extracted.model).toBe('gemini-4-neon-high');
    expect(extracted.text).not.toContain('<private>');
    expect(extracted.text).not.toContain('SENSITIVE_TOKEN');
    expect(extracted.text).not.toContain('ONLY_PRIVATE_SECRET');
    expect(extracted.text).not.toContain('secret-dir');
    expect(extracted.text).toBe(
      '[Session ended mid-task. Last tools used: run_command(echo prefix  suffix), run_command, read_file(/tmp//notes.md)]',
    );
  });
});

// agy splits hook commands on spaces, so the installer writes the 8.3 short
// form of a Windows path that has one. The lookup ran `for %~I`, which cmd
// rejects at the command line, so it never shortened anything.
describe.skipIf(process.platform !== 'win32')('toSpaceFreePath on Windows', () => {
  it('returns the 8.3 short path Windows reports for a path with a space', () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-short-'));
    try {
      const dir = join(root, 'with space');
      mkdirSync(dir);
      const file = join(dir, 'bun.exe');
      writeFileSync(file, '');
      const expected = spawnSync('powershell.exe', ['-NoProfile', '-Command',
        '(New-Object -ComObject Scripting.FileSystemObject).GetFile($env:P).ShortPath'],
        { encoding: 'utf-8', env: { ...process.env, P: file } }).stdout.trim();
      // A volume with 8.3 names disabled has no short form; the raw path comes back.
      // Windows paths compare case-insensitively; cmd and the COM object differ in case.
      expect(toSpaceFreePath(file).toLowerCase()).toBe((expected.includes(' ') ? file : expected).toLowerCase());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not let cmd.exe expand a %VAR% inside the path', () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-short-'));
    try {
      const dir = join(root, 'with space %CD%');
      mkdirSync(dir);
      const file = join(dir, 'bun.exe');
      writeFileSync(file, '');
      const expected = spawnSync('powershell.exe', ['-NoProfile', '-Command',
        '(New-Object -ComObject Scripting.FileSystemObject).GetFile($env:P).ShortPath'],
        { encoding: 'utf-8', env: { ...process.env, P: file } }).stdout.trim();
      // A volume without 8.3 names reports the long path; either way the answer
      // must be this file's own name, never `%CD%` expanded into the path.
      expect(toSpaceFreePath(file).toLowerCase()).toBe((expected.includes(' ') ? file : expected).toLowerCase());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('Antigravity active hooks and strict envelopes', () => {
  it('ignores disabled hooks and empty or disabled grouped handlers', () => {
    const config = buildAntigravityHooksConfig('bun', '/plugin/hook-service.cjs');
    const named = config['claude-mem'];
    named.enabled = false;
    expect(describeAntigravityHooks(config).installedEvents).toEqual([]);
    named.enabled = true;
    named.PostToolUse = [{ matcher: '*', hooks: [] }];
    named.Stop = [{ command: ' ' }];
    expect(describeAntigravityHooks(config).installedEvents).toEqual(['SessionStart', 'PreInvocation', 'PostInvocation']);
    named.PostToolUse = [{ matcher: '*', hooks: [{ command: 'test', enabled: false }] }] as any;
    expect(describeAntigravityHooks(config).installedEvents).not.toContain('PostToolUse');
  });

  it('routes aliases and prefers a valid native cwd in multi-root workspaces', () => {
    for (const alias of ['antigravity', 'antigravity-cli', 'agy', 'antigravity-ide']) {
      expect(getPlatformAdapter(alias)).toBe(antigravityCliAdapter);
    }
    const workspacePaths = ['/first', '/second'];
    expect(antigravityCliAdapter.normalizeInput({ cwd: '/second', workspacePaths }).cwd).toBe('/second');
    for (const cwd of [undefined, null, '', '   ', 123, 'relative', '/invalid\0path']) {
      expect(antigravityCliAdapter.normalizeInput({ cwd, workspacePaths }).cwd).toBe('/first');
    }
  });

  it.each(['mcp_claude-mem_search', 'mcp_claude-mem-ro_search', 'mcp_claude-mem_claude-mem_search',
    'mcp_claude-mem_save_memory', 'mcp_claude-mem_claude-mem_save_memory'])('classifies %s like lazy MCP', name => {
    const tool = name.endsWith('_search') ? 'search' : 'save_memory';
    const server = name.slice(4, -tool.length - 1);
    const args = { text: 'sample' };
    const eager = antigravityCliAdapter.normalizeInput({ toolCall: { name, args } });
    const lazy = antigravityCliAdapter.normalizeInput({ toolCall: { name: 'call_mcp_tool',
      args: { ServerName: server, ToolName: tool, Arguments: args } } });
    expect(eager.toolName).toBe(lazy.toolName);
    expect(eager.nativeToolName).toBe(name);
    expect(eager.toolInput).toEqual(lazy.toolInput);
    expect(isRecursiveMemoryTool(eager.toolName!)).toBe(tool === 'search');
    expect(isExplicitMemoryWrite(eager.toolName!)).toBe(tool === 'save_memory');
    expect(antigravityCliAdapter.normalizeInput({ toolCall: { name: 'mcp_other_search' } }).toolName).toBe('mcp_other_search');
  });

  it('drops injected text on capture-only routes and always lets Stop end', () => {
    const result = { systemMessage: 'unexpected text', continue: false, reason: 'ignored' };
    for (const event of ['observation', 'PostToolUse', 'PostInvocation']) {
      expect(antigravityCliAdapter.formatOutput(result, event)).toEqual({});
    }
    expect(antigravityCliAdapter.formatOutput(result, 'summarize')).toEqual({ decision: '' });
  });

  it('uses the CLI route for legacy Stop and capture stdout, including early returns', () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-stdout-'));
    try {
      for (const [event, output] of [['summarize', '{"decision":""}'], ['observation', '{}']]) {
        const run = spawnSync(process.execPath, [join(import.meta.dir, '../src/cli/hook-entry.ts'), 'hook', 'agy', event], {
          input: JSON.stringify({ conversationId: 'test', cwd: home }), encoding: 'utf8',
          env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: home, CLAUDE_MEM_DATA_DIR: home },
        });
        expect(run.status).toBe(0);
        expect(run.stdout.trim()).toBe(output);
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it('recognizes both legacy (no logo) and current (with logo) managed Antigravity plugin manifests', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-manifest-'));
    const manifestPath = join(dir, 'plugin.json');
    try {
      writeFileSync(manifestPath, JSON.stringify({
        name: 'claude-mem',
        description: 'Project memory, search and session capture for Antigravity.',
        version: '17.18.0',
      }));
      expect(readInstalledAntigravityPluginVersion(manifestPath)).toBe('17.18.0');

      writeFileSync(manifestPath, JSON.stringify({
        name: 'claude-mem',
        description: 'Project memory, search and session capture for Antigravity.',
        logo: 'assets/logo.svg',
        version: '18.4.0',
      }));
      expect(readInstalledAntigravityPluginVersion(manifestPath)).toBe('18.4.0');

      writeFileSync(manifestPath, JSON.stringify({
        name: 'claude-mem',
        description: 'Custom user plugin.',
        version: '1.0.0',
      }));
      expect(readInstalledAntigravityPluginVersion(manifestPath)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('WS-1: Antigravity adapter & capture hygiene', () => {
  it('maps subagent rootConversationId to parent sessionId and sets agentId without colliding toolUseId', () => {
    const child = antigravityCliAdapter.normalizeInput({
      conversationId: 'sub-conv-42',
      rootConversationId: 'root-conv-1',
      workspacePaths: ['/tmp/repo'],
      toolCall: { name: 'read_file', args: { Path: '/tmp/repo/index.ts' } },
      stepIdx: 2,
    });
    expect(child.sessionId).toBe('root-conv-1');
    expect(child.agentId).toBe('sub-conv-42');
    expect(child.agentType).toBe('subagent');
    expect(child.toolUseId).toBe('sub-conv-42-step-2');

    const root = antigravityCliAdapter.normalizeInput({
      conversationId: 'root-conv-1',
      rootConversationId: 'root-conv-1',
      workspacePaths: ['/tmp/repo'],
      toolCall: { name: 'read_file', args: { Path: '/tmp/repo/index.ts' } },
      stepIdx: 2,
    });
    expect(root.sessionId).toBe('root-conv-1');
    expect(root.agentId).toBeUndefined();
    expect(root.agentType).toBeUndefined();
    expect(root.toolUseId).toBe('root-conv-1-step-2');
  });

  it('filters Antigravity UI-noise tools and read-only manage_task actions while keeping mutating manage_task', () => {
    for (const noiseTool of ['update_focus', 'update_steps', 'ask_question', 'list_plugin_accounts']) {
      const result = antigravityCliAdapter.normalizeInput({
        conversationId: 'c',
        workspacePaths: ['/tmp'],
        toolCall: { name: noiseTool, args: {} },
        stepIdx: 1,
        result: 'ok',
      });
      expect(result.toolName).toBeUndefined();
      expect(result.toolResponse).toBeUndefined();
      expect(result.toolUseId).toBeUndefined();
    }

    for (const action of ['list', 'status', 'LIST', 'Status']) {
      const skipped = antigravityCliAdapter.normalizeInput({
        conversationId: 'c',
        workspacePaths: ['/tmp'],
        toolCall: { name: 'manage_task', args: { Action: action } },
        stepIdx: 2,
        result: '[]',
      });
      expect(skipped.toolName).toBeUndefined();
    }

    for (const action of ['kill', 'send_input']) {
      const kept = antigravityCliAdapter.normalizeInput({
        conversationId: 'c',
        workspacePaths: ['/tmp'],
        toolCall: { name: 'manage_task', args: { Action: action, TaskId: 't-1' } },
        stepIdx: 3,
        result: 'done',
      });
      expect(kept.toolName).toBe('manage_task');
      expect(kept.toolResponse).toBe('done');
    }
  });

  it('normalizes cmem plugin-namespaced eager MCP tools and classifies recursive reads vs save_memory', () => {
    for (const name of ['mcp_cmem_search', 'mcp_cmem_cmem_search', 'mcp_cmem_cmem_timeline', 'mcp_cmem_cmem_get_observations', 'mcp_cmem_smart_outline']) {
      const res = antigravityCliAdapter.normalizeInput({
        conversationId: 'c',
        workspacePaths: ['/tmp'],
        toolCall: { name, args: { query: 'auth' } },
      });
      expect(isRecursiveMemoryTool(res.toolName!)).toBe(true);
    }
    const save = antigravityCliAdapter.normalizeInput({
      conversationId: 'c',
      workspacePaths: ['/tmp'],
      toolCall: { name: 'mcp_cmem_cmem_save_memory', args: { text: 'Use bun test' } },
    });
    expect(save.toolName).toBe('mcp__cmem_cmem__save_memory');
    expect(isExplicitMemoryWrite(save.toolName!)).toBe(true);
    expect(isRecursiveMemoryTool(save.toolName!)).toBe(false);
  });

  it('falls back from missing transcript_full.jsonl to sibling transcript.jsonl', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-transcript-fallback-'));
    try {
      const compact = join(dir, 'transcript.jsonl');
      const full = join(dir, 'transcript_full.jsonl');
      writeFileSync(compact, JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'hello' }) + '\n');

      const fallback = antigravityCliAdapter.normalizeInput({
        conversationId: 'c',
        workspacePaths: [dir],
        transcriptPath: full,
      });
      expect(fallback.transcriptPath).toBe(compact);

      writeFileSync(full, JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'full' }) + '\n');
      const preferred = antigravityCliAdapter.normalizeInput({
        conversationId: 'c',
        workspacePaths: [dir],
        transcriptPath: full,
      });
      expect(preferred.transcriptPath).toBe(full);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects workspace-less brain scratch chats and scopes them to antigravity-general', async () => {
    const { getProjectContext, isAntigravityBrainScratchPath } = await import('../src/utils/project-name.js');
    const scratchCwd = '/Users/dev/.gemini/antigravity/brain/e4e71eec-6c00-4f86-9731-b66c19e213aa/scratch';
    expect(isAntigravityBrainScratchPath(scratchCwd)).toBe(true);
    expect(isAntigravityBrainScratchPath('/Users/dev/repos/scratch')).toBe(false);
    expect(getProjectContext(scratchCwd).primary).toBe('antigravity-general');

    const workspaceLess = antigravityCliAdapter.normalizeInput({
      conversationId: 'c-adhoc',
      workspacePaths: [],
      cwd: scratchCwd,
      hookEventName: 'SessionStart',
    });
    expect(workspaceLess.workspaceLess).toBe(true);

    const withWorkspace = antigravityCliAdapter.normalizeInput({
      conversationId: 'c-proj',
      workspacePaths: ['/tmp/my-repo'],
      cwd: scratchCwd,
      hookEventName: 'SessionStart',
    });
    expect(withWorkspace.workspaceLess).toBeUndefined();
  });

  it('redacts secrets, strips <private>, and deterministically caps >8KB PostToolUse results pre-spool', () => {
    const fakeGh = 'ghp_1234567890abcdef1234567890abcdef1234';
    const fakeOpenAi = 'sk-proj1234567890abcdefghijklmnop';
    const large = `HEAD_MARKER ${fakeGh} <private>SECRET_BLOCK_CONTENT</private> ${'x'.repeat(16_000)} ${fakeOpenAi} TAIL_MARKER`;
    const res = antigravityCliAdapter.normalizeInput({
      conversationId: 'c-redact',
      workspacePaths: ['/tmp'],
      toolCall: { name: 'run_command', args: { CommandLine: 'printenv' } },
      stepIdx: 5,
      result: large,
    });
    const out = String(res.toolResponse);
    expect(out).toContain('HEAD_MARKER');
    expect(out).toContain('TAIL_MARKER');
    expect(out).toContain('<elided reason="oversize" />');
    expect(out).not.toContain(fakeGh);
    expect(out).not.toContain(fakeOpenAi);
    expect(out).not.toContain('SECRET_BLOCK_CONTENT');
    expect(out.length).toBeLessThan(9_000);
  });

  it('supports optional metadata.user_markdown behind CLAUDE_MEM_ANTIGRAVITY_USER_MARKDOWN', () => {
    const prev = process.env.CLAUDE_MEM_ANTIGRAVITY_USER_MARKDOWN;
    try {
      delete process.env.CLAUDE_MEM_ANTIGRAVITY_USER_MARKDOWN;
      const plain = antigravityCliAdapter.formatOutput({
        hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '# Memory\nLine two' },
      }, 'context') as any;
      expect(plain).toEqual({ injectSteps: [{ systemMessage: { systemMessage: '# Memory\nLine two' } }] });

      process.env.CLAUDE_MEM_ANTIGRAVITY_USER_MARKDOWN = 'true';
      const rich = antigravityCliAdapter.formatOutput({
        hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '# Memory\nLine two' },
      }, 'context') as any;
      expect(rich.injectSteps[0].systemMessage.systemMessage).toBe('# Memory\nLine two');
      expect(rich.injectSteps[0].systemMessage.metadata.user_markdown).toContain('CMEM Memory Context');
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_MEM_ANTIGRAVITY_USER_MARKDOWN;
      else process.env.CLAUDE_MEM_ANTIGRAVITY_USER_MARKDOWN = prev;
    }
  });

  it('prefers workspacePaths[0] over brain scratch cwd, wires detected surface into platform, and sanitizes direct tool_response', () => {
    const fakeSecret = 'ghp_abcdef1234567890abcdef1234567890abcd';
    const normalized = antigravityCliAdapter.normalizeInput({
      conversationId: 'conv-surface',
      workspacePaths: ['/tmp/real-workspace'],
      cwd: '/Users/dev/.gemini/antigravity/brain/e4e71eec-6c00-4f86-9731-b66c19e213aa/scratch',
      transcriptPath: '/Users/dev/.gemini/antigravity/brain/e4e71eec-6c00-4f86-9731-b66c19e213aa/transcript.jsonl',
      toolCall: { name: 'run_command', args: { CommandLine: 'env' } },
      stepIdx: 4,
      tool_response: `BEGIN ${fakeSecret} <private>SECRET_NOTES</private> ${'B'.repeat(10_000)} TAIL`,
    });
    expect(normalized.cwd).toBe('/tmp/real-workspace');
    expect(normalized.workspaceLess).toBeUndefined();
    expect(normalized.platform).toBe('antigravity-app');
    const resp = normalized.toolResponse as string;
    expect(resp).toContain('BEGIN');
    expect(resp).toContain('TAIL');
    expect(resp).toContain('<elided reason="oversize" />');
    expect(resp).not.toContain(fakeSecret);
    expect(resp).not.toContain('SECRET_NOTES');
  });
});
