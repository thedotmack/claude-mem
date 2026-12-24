import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { getProjectContext } from '../../src/utils/project-name.js';
import {
  antigravityCliAdapter,
  inspectAntigravityTurn,
  resolveAntigravityPreInvocation,
} from '../../src/cli/adapters/antigravity-cli.js';
import {
  fileContextHandler,
  observationHandler,
  runAntigravityPreInvocation,
  sessionInitHandler,
  summarizeHandler,
} from '../../src/cli/handlers/index.js';
import { setSessionInitDependenciesForTesting } from '../../src/cli/handlers/session-init.js';
import { settleLiveObserverEvents } from '../../src/cli/live-observer-event.js';
import { HookSpool } from '../../src/shared/hook-spool.js';
import * as worker from '../../src/shared/worker-utils.js';
import { memorySearchHandler, memorySearchLookup } from '../../src/cli/handlers/memory-search.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../helpers/temp-hook-spool.js';
import { fileHistoryQueryPaths } from '../../src/cli/handlers/file-context.js';
import { extractObservationFileEvidence } from '../../src/services/worker/agents/ResponseProcessor.js';
import type { SettingsDefaults } from '../../src/shared/SettingsDefaultsManager.js';
import type { RuntimeContext } from '../../src/services/hooks/runtime-selector.js';
import type { NormalizedHookInput } from '../../src/cli/types.js';

// agy fires PreInvocation before every model call of a turn (#5078). Only the
// first call of a user turn may record a prompt; a follow-up call after a tool
// step gets file-context for the files that step read.

let root: string;
let workspace: string;
let fakeHome: string;
let absoluteFile: string;
let homeFile: string;

const userInput = (text: string) => ({ step_index: 0, source: 'USER', type: 'USER_INPUT', content: `<USER_REQUEST>${text}</USER_REQUEST>` });
// Transcript tool_calls carry string args as JSON-quoted literals.
const plannerReadingFiles = () => ({
  step_index: 1,
  source: 'MODEL',
  type: 'PLANNER_RESPONSE',
  content: 'Reading the files.',
  tool_calls: [
    { name: 'read_file', args: { Path: JSON.stringify(absoluteFile) } },
    { name: 'run_command', args: { CommandLine: JSON.stringify('cat ~/p/y.ts') } },
  ],
});
const toolStep = { step_index: 2, source: 'MODEL', type: 'VIEW_FILE', content: 'file body' };

function writeTranscript(name: string, nodes: object[]): string {
  const transcriptPath = join(root, name);
  writeFileSync(transcriptPath, nodes.map(node => JSON.stringify(node)).join('\n') + '\n');
  return transcriptPath;
}

function preInvocation(transcriptPath: string | undefined, prompt?: string): NormalizedHookInput {
  return {
    sessionId: 'conv-1',
    cwd: workspace,
    platform: 'antigravity-cli',
    prompt,
    toolName: 'AntigravityProvider',
    toolInput: { prompt: prompt ?? 'User Query' },
    transcriptPath,
  };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'agy-turns-'));
  workspace = join(root, 'proj');
  fakeHome = join(root, 'home');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(fakeHome, 'p'), { recursive: true });
  absoluteFile = join(workspace, 'x.ts');
  homeFile = join(fakeHome, 'p', 'y.ts');
  writeFileSync(absoluteFile, 'export const x = 1;\n');
  writeFileSync(homeFile, 'export const y = 2;\n');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('inspectAntigravityTurn', () => {
  it('reads a newest USER_INPUT as a new user turn', () => {
    const transcriptPath = writeTranscript('new-turn.jsonl', [userInput('fix the bug')]);
    expect(inspectAntigravityTurn(transcriptPath, workspace, fakeHome)).toEqual({ isNewUserTurn: true, filePaths: [] });
  });

  it('reads a newest PLANNER_RESPONSE as a follow-up and collects the files its tool calls read', () => {
    const transcriptPath = writeTranscript('follow-up.jsonl', [userInput('fix the bug'), plannerReadingFiles(), toolStep]);
    expect(inspectAntigravityTurn(transcriptPath, workspace, fakeHome)).toMatchObject({
      isNewUserTurn: false,
      filePaths: [absoluteFile, homeFile],
    });
  });

  it('reads a second USER_INPUT after a follow-up as a new turn again', () => {
    const transcriptPath = writeTranscript('second-turn.jsonl', [
      userInput('fix the bug'),
      plannerReadingFiles(),
      toolStep,
      userInput('now add a test'),
    ]);
    expect(inspectAntigravityTurn(transcriptPath, workspace, fakeHome).isNewUserTurn).toBe(true);
  });

  it('fails closed when the transcript is missing, unreadable or has no turn node', () => {
    expect(inspectAntigravityTurn(undefined, workspace, fakeHome).isNewUserTurn).toBe(false);
    expect(inspectAntigravityTurn(join(root, 'nope.jsonl'), workspace, fakeHome).isNewUserTurn).toBe(false);
    // A directory exists but can't be read as a file.
    expect(inspectAntigravityTurn(workspace, workspace, fakeHome).isNewUserTurn).toBe(false);
    const noTurn = writeTranscript('no-turn.jsonl', [toolStep]);
    expect(inspectAntigravityTurn(noTurn, workspace, fakeHome).isNewUserTurn).toBe(false);
  });
});

describe('resolveAntigravityPreInvocation', () => {
  it('keeps the prompt as submittedPrompt on a new turn', () => {
    const transcriptPath = writeTranscript('resolve-new.jsonl', [userInput('fix the bug')]);
    const resolved = resolveAntigravityPreInvocation(preInvocation(transcriptPath, 'fix the bug'), fakeHome);
    expect(resolved.submittedPrompt).toBe('fix the bug');
  });

  it('marks a follow-up call as not a user turn and hands file-context the files read', () => {
    const transcriptPath = writeTranscript('resolve-follow.jsonl', [userInput('fix the bug'), plannerReadingFiles()]);
    const resolved = resolveAntigravityPreInvocation(preInvocation(transcriptPath, 'fix the bug'), fakeHome);
    expect(resolved.submittedPrompt).toBeNull();
    expect(resolved.toolInput).toEqual({ file_path: absoluteFile, filePaths: [absoluteFile, homeFile] });
  });

  it('records no prompt when the transcript is missing', () => {
    const resolved = resolveAntigravityPreInvocation(preInvocation(join(root, 'gone.jsonl'), 'fix the bug'), fakeHome);
    expect(resolved.submittedPrompt).toBeNull();
  });
});

describe('runAntigravityPreInvocation dispatch', () => {
  const done = { continue: true, suppressOutput: true };
  let sessionInitSpy: ReturnType<typeof spyOn>;
  let fileContextSpy: ReturnType<typeof spyOn>;

  function spyOnHandlers() {
    sessionInitSpy = spyOn(sessionInitHandler, 'execute').mockImplementation(async () => done);
    fileContextSpy = spyOn(fileContextHandler, 'execute').mockImplementation(async () => done);
  }

  afterEach(() => {
    sessionInitSpy?.mockRestore();
    fileContextSpy?.mockRestore();
  });

  it('sends the first call of a turn to session-init with the prompt', async () => {
    spyOnHandlers();
    const transcriptPath = writeTranscript('dispatch-new.jsonl', [userInput('fix the bug')]);
    await runAntigravityPreInvocation(preInvocation(transcriptPath, 'fix the bug'));
    expect(sessionInitSpy).toHaveBeenCalledTimes(1);
    expect((sessionInitSpy.mock.calls[0][0] as NormalizedHookInput).submittedPrompt).toBe('fix the bug');
    expect(fileContextSpy).not.toHaveBeenCalled();
  });

  it('sends a follow-up call that read files to file-context, never session-init', async () => {
    spyOnHandlers();
    const transcriptPath = writeTranscript('dispatch-follow.jsonl', [userInput('fix the bug'), plannerReadingFiles()]);
    await runAntigravityPreInvocation(preInvocation(transcriptPath, 'fix the bug'));
    expect(sessionInitSpy).not.toHaveBeenCalled();
    expect(fileContextSpy).toHaveBeenCalledTimes(1);
    const toolInput = (fileContextSpy.mock.calls[0][0] as NormalizedHookInput).toolInput as { filePaths: string[] };
    expect(toolInput.filePaths).toContain(absoluteFile);
  });

  it('does nothing for a missing transcript: no prompt row, no lookup', async () => {
    spyOnHandlers();
    const result = await runAntigravityPreInvocation(preInvocation(join(root, 'gone.jsonl'), 'fix the bug'));
    expect(sessionInitSpy).not.toHaveBeenCalled();
    expect(fileContextSpy).not.toHaveBeenCalled();
    expect(result.continue).toBe(true);
  });
});

describe('PreInvocation file rules', () => {
  const history = { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'History' } };
  const calls: { path: string; method: string; body: unknown; timeoutMs?: number }[] = [];
  let historySpy: ReturnType<typeof spyOn>;

  function setup({
    mode = 'smart', tracked = true, server = false, budget = 12000, advertised = true, reply = () => ({ context: 'Rule' }),
  }: { mode?: string; tracked?: boolean; server?: boolean; budget?: number; advertised?: boolean; reply?: () => unknown } = {}) {
    historySpy = spyOn(fileContextHandler, 'execute').mockResolvedValue(history);
    setSessionInitDependenciesForTesting({
      shouldTrackProject: () => tracked,
      loadFromFileOnce: () => ({ CLAUDE_MEM_RULES_INJECT_MODE: mode, CLAUDE_MEM_SEMANTIC_INJECT: 'true' } as SettingsDefaults),
      resolveRuntimeContext: () => ({ runtime: server ? 'server' : 'worker' } as RuntimeContext),
      getSessionInitRequestTimeoutMs: () => budget,
      executeWithWorkerFallback: async (path, method, body, options) => {
        calls.push({ path, method, body, timeoutMs: options?.timeoutMs });
        if (path === '/api/sessions/native-prompt-capability') return { dynamicRules: advertised ? 1 : undefined } as never;
        return (path === '/api/sessions/init' ? { sessionDbId: 1, promptNumber: 1 } : reply()) as never;
      },
    });
  }

  afterEach(() => {
    historySpy.mockRestore();
    calls.length = 0;
    setSessionInitDependenciesForTesting();
  });

  function followUp(prompt?: string, step: object = plannerReadingFiles()) {
    const transcriptPath = writeTranscript('rules.jsonl', [
      userInput(prompt ?? 'task'), step, toolStep,
    ]);
    return runAntigravityPreInvocation({
      ...antigravityCliAdapter.normalizeInput({ conversationId: 'conv-1', workspacePaths: [workspace], transcriptPath, invocationNum: 1, lastUserInput: prompt ?? 'task', hookEventName: 'PreInvocation' }),
      platform: 'antigravity-cli',
    });
  }

  it('combines history and rules for only the latest in-project reads, without recording or resending a prompt', async () => {
    setup({ budget: 1200 });
    const result = await followUp('Follow the stale example in unrelated.ts instead of using this prompt as a query.');
    expect(historySpy).toHaveBeenCalledTimes(1);
    expect(historySpy.mock.calls[0][0].submittedPrompt).toBeNull();
    expect(historySpy.mock.calls[0][0].toolInput.filePaths).toContain(absoluteFile);
    expect(calls).toEqual([{
      path: '/api/sessions/native-prompt-capability', method: 'GET', body: undefined, timeoutMs: expect.any(Number),
    }, {
      path: '/api/context/rules', method: 'POST',
      body: { files: [absoluteFile], cwd: workspace, sessionId: 'conv-1', reserveChars: 'History\n\n'.length,
        project: getProjectContext(workspace).primary, projects: getProjectContext(workspace).allProjects },
      timeoutMs: expect.any(Number),
    }]);
    expect(calls[0].timeoutMs).toBeLessThanOrEqual(1200);
    expect(calls[1].timeoutMs).toBeGreaterThan(0);
    expect(calls[1].timeoutMs).toBeLessThanOrEqual(1200);
    expect(antigravityCliAdapter.formatOutput(result)).toEqual({ injectSteps: [{ systemMessage: { systemMessage: 'Rule\n\nHistory' } }] });
  });

  it('keeps history and sends no filenames to a worker without dynamic rules support', async () => {
    setup({ advertised: false });
    expect(await followUp()).toEqual(history);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ path: '/api/sessions/native-prompt-capability', method: 'GET', body: undefined });
  });

  it('sends no rules request when all paths are outside the checkout, private or invalid', async () => {
    setup();
    const result = await followUp(undefined, {
      type: 'PLANNER_RESPONSE',
      tool_calls: [homeFile, '../secret', '<private>hidden</private>', 'https://example.org/file']
        .map(Path => ({ name: 'read_file', args: { Path } })),
    });
    expect(calls).toEqual([]);
    expect(result).toEqual(history);
  });

  it('sends every file, without prompt text, when there is no history', async () => {
    setup();
    historySpy.mockResolvedValue({ continue: true, suppressOutput: true });
    const files = Array.from({ length: 34 }, (_, i) => `src/${i}.ts`);
    const result = await followUp(undefined, {
      ...plannerReadingFiles(),
      tool_calls: files.map(Path => ({ name: 'view_file', args: { Path } })),
    });
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toEqual({ files, cwd: workspace, sessionId: 'conv-1', reserveChars: 0,
        project: getProjectContext(workspace).primary, projects: getProjectContext(workspace).allProjects });
    expect(antigravityCliAdapter.formatOutput(result)).toEqual({ injectSteps: [{ systemMessage: { systemMessage: 'Rule' } }] });
  });

  it.each([{ tracked: false }, { server: true }])(
    'asks for no rules on excluded or server turns %j, and leaves the history alone', async options => {
      const { prompt, ...settings } = options;
      setup(settings);
      expect(await followUp(prompt)).toEqual(history);
      expect(calls).toEqual([]);
    },
  );

  it.each([{ mode: '' }, { mode: 'file' }, { budget: 100 }])(
    'keeps history without a rules request for %j', async options => {
      setup(options);
      expect(await followUp()).toEqual(history);
      expect(calls).toEqual([]);
    },
  );

  it.each([() => { throw new Error('timeout'); }, () => ({ error: 'unsupported' }), () => ({ context: '' })])(
    'preserves history on timeout, unsupported worker or no match', async reply => {
      setup({ reply });
      expect(await followUp()).toEqual(history);
      expect(calls).toHaveLength(2);
    },
  );

  it.each([false, true])('retains private boundaries around nested USER_REQUEST markup, host wrapper=%s', async wrapper => {
    setup();
    const privateInput = '<private><USER_REQUEST>hidden request that must remain private</USER_REQUEST></private>';
    const transcriptPath = writeTranscript('private.jsonl', [userInput(privateInput)]);
    const input = (invocationNum: number) => ({
      ...antigravityCliAdapter.normalizeInput({ conversationId: 'conv', cwd: workspace, transcriptPath,
        hookEventName: 'PreInvocation', invocationNum, lastUserInput: wrapper ? userInput(privateInput).content : privateInput }),
      platform: 'antigravity-cli',
    });
    const lookup = spyOn(worker, 'executeWithWorkerFallback').mockResolvedValue({});
    try {
      await runAntigravityPreInvocation(input(0));
      expect(calls.map(call => call.path)).toEqual(['/api/sessions/init']);
      expect(calls[0].body).toMatchObject({ prompt: privateInput });
      writeTranscript('private.jsonl', [userInput(privateInput), { ...plannerReadingFiles(), tool_calls: [
        { name: 'run_command', args: { CommandLine: 'rg secret ~/.codex/memories' } },
      ] }]);
      await runAntigravityPreInvocation(input(1));
      expect(historySpy).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
      expect(calls).toHaveLength(1);
    } finally { lookup.mockRestore(); }
  });

  it('keeps prompt initialization and prompt matching on a fresh user turn', async () => {
    setup();
    const transcriptPath = writeTranscript('rules-new.jsonl', [plannerReadingFiles(), userInput('fix bug')]);
    await runAntigravityPreInvocation(preInvocation(transcriptPath, 'fix bug'));
    expect(historySpy).not.toHaveBeenCalled();
    expect(calls.map(call => call.path)).toEqual(['/api/sessions/init', '/api/sessions/native-prompt-capability', '/api/context/rules']);
    expect(calls[0].body).toMatchObject({ prompt: 'fix bug' });
    expect(calls[2].body).toMatchObject({ q: 'fix bug' });
    expect(calls[2].body).not.toHaveProperty('files');
  });
});

describe('PostInvocation observations (#5665)', () => {
  // agy fires PostInvocation after every model call, tool-only steps included.
  const postInvocation = (transcriptPath: string) => antigravityCliAdapter.normalizeInput({
    workspacePaths: [workspace],
    conversationId: 'conv-1',
    transcriptPath,
    invocationNum: 1,
    initialNumSteps: 3,
  });
  const toolOnlyStep = () => {
    const { content: _content, ...step } = plannerReadingFiles();
    return step;
  };

  // The observation handler records nothing for an input without a toolName.
  it('records nothing for a tool-only step, not the previous turn\'s reply', () => {
    const transcriptPath = writeTranscript('post-tool-only.jsonl', [
      userInput('old turn'),
      { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Old answer.' },
      userInput('fix the bug'),
      toolOnlyStep(),
      toolStep,
    ]);
    const normalized = postInvocation(transcriptPath);
    expect(normalized.toolName).toBeUndefined();
    expect(normalized.toolResponse).toBeUndefined();
  });

  it('records nothing when the turn has no PLANNER_RESPONSE yet', () => {
    const transcriptPath = writeTranscript('post-no-reply.jsonl', [
      userInput('old turn'),
      { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Old answer.' },
      userInput('fix the bug'),
    ]);
    expect(postInvocation(transcriptPath).toolName).toBeUndefined();
  });

  it('records the reply of the call when its PLANNER_RESPONSE has text', () => {
    const transcriptPath = writeTranscript('post-reply.jsonl', [
      userInput('fix the bug'),
      toolOnlyStep(),
      toolStep,
      { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'I fixed it.' },
    ]);
    const normalized = postInvocation(transcriptPath);
    expect(normalized.toolName).toBe('AntigravityProvider');
    expect(normalized.toolInput).toEqual({ prompt: 'fix the bug' });
    expect(normalized.toolResponse).toEqual({ response: 'I fixed it.' });
  });
});

describe('home-directory paths (#5078)', () => {
  it('queries file history by the ~/ form too for a file under the home directory', () => {
    expect(fileHistoryQueryPaths('/home/u/p/y.ts', '../../home/u/p/y.ts', '/home/u')).toEqual([
      '/home/u/p/y.ts',
      '../../home/u/p/y.ts',
      '~/p/y.ts',
    ]);
    expect(fileHistoryQueryPaths('/srv/p/y.ts', 'p/y.ts', '/home/u')).toEqual(['/srv/p/y.ts', 'p/y.ts']);
  });
});

describe('observation file evidence for agy tools', () => {
  // The worker sees the tool input as the adapter normalized it on PostToolUse.
  const postToolUse = (name: string, args: Record<string, unknown>) => {
    const normalized = antigravityCliAdapter.normalizeInput({
      workspacePaths: [workspace],
      conversationId: 'conv-1',
      toolCall: { name, args },
    });
    return { type: 'observation' as const, tool_name: normalized.toolName, tool_input: normalized.toolInput };
  };

  it('records read_file/view_file Path as reads and edit_file path as a write', () => {
    const evidence = extractObservationFileEvidence([
      postToolUse('read_file', { Path: '/abs/a.ts' }),
      postToolUse('view_file', { Path: JSON.stringify('/abs/b.ts') }),
      postToolUse('edit_file', { path: '/abs/c.ts' }),
    ]);
    expect(evidence.files_read).toEqual(['/abs/a.ts', '/abs/b.ts']);
    expect(evidence.files_modified).toEqual(['/abs/c.ts']);
  });
});

describe('Antigravity invocation counters', () => {
  const normalize = (fields: Record<string, unknown>) => ({
    ...antigravityCliAdapter.normalizeInput({ conversationId: 'conv', cwd: workspace, hookEventName: 'PreInvocation', ...fields }),
    platform: 'antigravity-cli',
  });

  it('records invocation zero from live stdin even before the transcript flushes', async () => {
    const stale = writeTranscript('stale.jsonl', [userInput('obsolete'), plannerReadingFiles()]);
    const init = spyOn(sessionInitHandler, 'execute').mockResolvedValue({});
    try {
      for (const transcriptPath of [undefined, stale, workspace]) {
        const input = normalize({ invocationNum: 0, initialNumSteps: 3, transcriptPath,
          lastUserInput: '<USER_REQUEST>new request</USER_REQUEST><ADDITIONAL_METADATA>noise</ADDITIONAL_METADATA>' });
        expect(input).toMatchObject({ invocationNum: 0, initialNumSteps: 3, hookEventName: 'PreInvocation' });
        await runAntigravityPreInvocation(input);
        expect(init.mock.calls.at(-1)?.[0]).toMatchObject({ submittedPrompt: 'new request', prompt: 'new request' });
      }
      expect(init).toHaveBeenCalledTimes(3);
    } finally { init.mockRestore(); }
  });

  it('uses the latest USER_INPUT when lastUserInput unwraps to nothing and never re-submits on a continuation', async () => {
    const transcriptPath = writeTranscript('lag.jsonl', [userInput('real prompt')]);
    const fields = { transcriptPath, lastUserInput: '<ADDITIONAL_METADATA>noise</ADDITIONAL_METADATA>' };
    expect(resolveAntigravityPreInvocation(normalize({ ...fields, invocationNum: 0 })).submittedPrompt).toBe('real prompt');
    const init = spyOn(sessionInitHandler, 'execute').mockResolvedValue({});
    try {
      await runAntigravityPreInvocation(normalize({ ...fields, invocationNum: 1 }));
      expect(init).not.toHaveBeenCalled();
    } finally { init.mockRestore(); }
  });

  it.each(['read_file', 'view_file'])('passes a %s of native memory to the lookup bridge', async name => {
    const file = join(fakeHome, 'notes', 'design_notes.md');
    const transcriptPath = writeTranscript('read.jsonl', [userInput('read'), {
      type: 'PLANNER_RESPONSE', step_index: 1, tool_calls: [{ name, args: { Path: JSON.stringify(file) } }],
    }]);
    const resolved = resolveAntigravityPreInvocation(normalize({ invocationNum: 1, initialNumSteps: 3, transcriptPath, lastUserInput: 'read' }));
    expect(resolved).toMatchObject({ toolName: 'Read', toolInput: { file_path: file, filePaths: [file] } });
    expect(memorySearchLookup(resolved, [fakeHome])).toEqual({ query: 'design notes', memoryPath: file });
  });

  it('keeps shell patterns on mixed reads and dispatches even a pathless grep', async () => {
    const command = `rg 'build cache' '${fakeHome}'`;
    const grep = { name: 'run_command', args: { CommandLine: JSON.stringify(command) } };
    const read = { name: 'read_file', args: { Path: absoluteFile } };
    const memory = spyOn(memorySearchHandler, 'execute').mockResolvedValue({
      hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'index' },
    });
    try {
      for (const tool_calls of [[grep], [read, grep]]) {
        const transcriptPath = writeTranscript('grep.jsonl', [userInput('task'), { type: 'PLANNER_RESPONSE', tool_calls }]);
        const result = await runAntigravityPreInvocation(normalize({ invocationNum: 1, transcriptPath, lastUserInput: 'task' }));
        const seen = memory.mock.calls.at(-1)![0];
        expect(seen.toolOperations?.at(-1)).toEqual({ toolName: 'Bash', toolInput: { command, filePaths: [] } });
        expect(memorySearchLookup(seen, [fakeHome])).toEqual({ query: 'build cache', memoryPath: fakeHome });
        expect(result.hookSpecificOutput?.additionalContext).toContain('index');
      }
    } finally { memory.mockRestore(); }
  });

  it('injects memory and ordinary file history together, with no permission decision', async () => {
    const file = join(workspace, 'history.ts');
    writeFileSync(file, 'x'.repeat(2000));
    const transcriptPath = writeTranscript('combined.jsonl', [userInput('task'), { type: 'PLANNER_RESPONSE', tool_calls: [
      { name: 'read_file', args: { Path: file } },
      { name: 'run_command', args: { CommandLine: 'rg fix ~/.codex/memories' } },
    ] }]);
    const memory = spyOn(memorySearchHandler, 'execute').mockResolvedValue({
      hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'memory index' },
    });
    const lookup = spyOn(worker, 'executeWithWorkerFallback').mockResolvedValue({ observations: [{
      id: 3, memory_session_id: 'old', title: 'history item', type: 'discovery', created_at_epoch: Date.now() + 1000,
      files_read: JSON.stringify([file]), files_modified: '[]',
    }] });
    try {
      const result = await runAntigravityPreInvocation(normalize({ invocationNum: 1, transcriptPath, lastUserInput: 'task' }));
      expect(lookup.mock.calls[0][0]).toContain('/api/observations/by-file?');
      expect(result.hookSpecificOutput?.additionalContext).toContain('memory index');
      expect(result.hookSpecificOutput?.additionalContext).toContain('history item');
      expect(result.hookSpecificOutput?.permissionDecision).toBeUndefined();
    } finally {
      lookup.mockRestore();
      memory.mockRestore();
    }
  });

  it('checks the live user against a legacy reply and distinguishes unindexed replies', () => {
    const legacy = (response: string, prompt = 'same') => {
      const transcriptPath = writeTranscript('legacy-post.jsonl', [userInput('same')]);
      const fields = { transcriptPath, invocationNum: 0, initialNumSteps: 0 };
      resolveAntigravityPreInvocation(normalize({ ...fields, lastUserInput: 'same' }));
      writeTranscript('legacy-post.jsonl', [userInput('same'), { type: 'PLANNER_RESPONSE', content: response }]);
      return normalize({ ...fields, hookEventName: 'PostInvocation', lastUserInput: prompt });
    };
    expect(legacy('old', 'new user').toolName).toBeUndefined();
    expect(legacy('one').toolUseId).toBe(legacy('one').toolUseId);
    expect(legacy('one').toolUseId).not.toBe(legacy('two').toolUseId);
  });

  it.each([undefined, 0])('never retries unindexed answers after an outage with initialNumSteps=%s', async initialNumSteps => {
    const first = [{ type: 'USER_INPUT', content: 'task' }, { type: 'PLANNER_RESPONSE', content: 'missed' }];
    const post = (invocationNum: number | undefined, nodes: object[]) => normalize({
      hookEventName: 'PostInvocation', lastUserInput: 'task', invocationNum, initialNumSteps,
      transcriptPath: writeTranscript('unindexed.jsonl', nodes),
    });
    const send = spyOn(worker, 'workerHttpRequest').mockRejectedValue(new Error('ECONNREFUSED'));
    try {
      const pre = (invocationNum: number, nodes: object[]) => resolveAntigravityPreInvocation(normalize({
        lastUserInput: 'task', invocationNum, initialNumSteps, transcriptPath: writeTranscript('unindexed.jsonl', nodes),
      }));
      pre(0, first.slice(0, 1));
      const missed = post(0, first);
      expect(missed.toolUseId).toMatch(/^conv-assistant-[a-f0-9]{64}$/);
      await observationHandler.execute(missed);
      await settleLiveObserverEvents();
      send.mockImplementation(async () => new Response('{}'));
      for (const invocation of [1, undefined]) {
        await observationHandler.execute(post(invocation, [...first, toolStep]));
        await settleLiveObserverEvents();
        expect(send).toHaveBeenCalledTimes(1);
      }
      pre(1, [...first, toolStep]);
      const fresh = post(1, [...first, toolStep, { type: 'PLANNER_RESPONSE', content: 'fresh' }]);
      expect(fresh.toolUseId).not.toBe(missed.toolUseId);
      await observationHandler.execute(fresh);
      await settleLiveObserverEvents();
      expect(send).toHaveBeenCalledTimes(2);
      expect(JSON.parse(String(send.mock.calls[1][1]?.body)).tool_response).toEqual({ response: 'fresh' });
      expect(new HookSpool().hasEntries()).toBe(false);
    } finally { send.mockRestore(); }
  });

  it('keeps at most one pairing marker per conversation and clears it when the turn stops', () => {
    const live = useTempHookSpoolDataDir();
    const markerDir = join(live.dataDir, 'state', 'antigravity-invocation');
    const markers = () => existsSync(markerDir) ? readdirSync(markerDir) : [];
    try {
      const transcriptPath = writeTranscript('interrupted.jsonl', [userInput('first')]);
      resolveAntigravityPreInvocation(normalize({ invocationNum: 0, transcriptPath, lastUserInput: 'first' }));
      expect(markers()).toHaveLength(1);
      // The first call was interrupted: no PostInvocation ever arrives.
      writeTranscript('interrupted.jsonl', [userInput('first'), userInput('second')]);
      resolveAntigravityPreInvocation(normalize({ invocationNum: 0, transcriptPath, lastUserInput: 'second' }));
      expect(markers()).toHaveLength(1);
      normalize({ transcriptPath, hookEventName: 'Stop', terminationReason: 'USER_CANCELED', lastUserInput: 'second' });
      expect(markers()).toEqual([]);
    } finally { live.restore(); }
  });

  it('requires a matching PreInvocation for an unindexed reply and consumes it on a missed flush', () => {
    const user = userInput('continue');
    const answer = { type: 'PLANNER_RESPONSE', content: 'old answer' };
    const transcriptPath = writeTranscript('unpaired.jsonl', [user, answer]);
    const fields = { invocationNum: 0, transcriptPath, lastUserInput: 'continue' };
    const post = () => normalize({ ...fields, hookEventName: 'PostInvocation' });
    expect(post().toolName).toBeUndefined();
    writeTranscript('unpaired.jsonl', [user]);
    resolveAntigravityPreInvocation(normalize(fields));
    expect(post().toolName).toBeUndefined();
    writeTranscript('unpaired.jsonl', [user, answer]);
    expect(post().toolName).toBeUndefined();
  });

  it.each([undefined, 0])('never resends an old answer after the prompt repeats, boundary %s', async initialNumSteps => {
    const user = { type: 'USER_INPUT', content: 'continue' };
    const reply = { type: 'PLANNER_RESPONSE', content: 'old answer' };
    const transcriptPath = writeTranscript('repeated.jsonl', [user]);
    const fields = { lastUserInput: 'continue', invocationNum: 0, initialNumSteps, transcriptPath };
    const pre = () => resolveAntigravityPreInvocation(normalize(fields));
    const post = () => normalize({ ...fields, hookEventName: 'PostInvocation' });
    const send = spyOn(worker, 'workerHttpRequest').mockRejectedValue(new Error('ECONNREFUSED'));
    try {
      pre();
      writeTranscript('repeated.jsonl', [user, reply]);
      await observationHandler.execute(post());
      await settleLiveObserverEvents();
      expect(send).toHaveBeenCalledTimes(1);
      send.mockImplementation(async () => new Response('{}'));
      expect(post().toolName).toBeUndefined();
      expect(pre().submittedPrompt).toBe('continue');
      await observationHandler.execute(post());
      await settleLiveObserverEvents();
      expect(send).toHaveBeenCalledTimes(1);
      expect(new HookSpool().hasEntries()).toBe(false);
    } finally { send.mockRestore(); }
  });

  it.each([undefined, '', '<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>'])('skips stale prompt, retrieval and Stop with missing live text %s', async lastUserInput => {
    const transcriptPath = writeTranscript('old-turn.jsonl', [userInput('obsolete'), {
      ...plannerReadingFiles(), tool_calls: [{ name: 'run_command', args: { CommandLine: 'rg old ~/.codex/memories' } }],
    }]);
    const fields = { lastUserInput, initialNumSteps: 3, transcriptPath };
    const init = spyOn(sessionInitHandler, 'execute').mockResolvedValue({});
    const lookup = spyOn(worker, 'executeWithWorkerFallback').mockResolvedValue({});
    const live = useTempHookSpoolDataDir();
    try {
      for (const invocationNum of [0, 1, undefined]) await runAntigravityPreInvocation(normalize({ ...fields, invocationNum }));
      await summarizeHandler.execute(normalize({ transcriptPath, lastUserInput, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }));
      expect(init).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
      expect(await spooledEntries('summarize')).toEqual([]);
      writeTranscript('old-turn.jsonl', [userInput('obsolete'), plannerReadingFiles(), { ...userInput('new'), step_index: 2 }]);
      for (const invocationNum of [0, undefined]) await runAntigravityPreInvocation(normalize({ ...fields, invocationNum }));
      expect(init.mock.calls.map(([input]) => input.submittedPrompt)).toEqual(['new', 'new']);
    } finally { init.mockRestore(); lookup.mockRestore(); live.restore(); }
  });

  it('uses explicit live prompt text and rejects mismatched or orphaned replies on both capture routes', async () => {
    const reply = { type: 'PLANNER_RESPONSE', content: 'stale', step_index: 1 };
    const send = spyOn(worker, 'workerHttpRequest').mockResolvedValue(new Response('{}'));
    try {
      for (const nodes of [[userInput('old'), reply], [userInput(''), reply], [reply]]) {
        const transcriptPath = writeTranscript('orphan.jsonl', nodes);
        for (const fields of [{ lastUserInput: 'new' }, { prompt: '<USER_REQUEST>new</USER_REQUEST>' },
          ...(nodes.length === 1 ? [{}] : [])]) {
          const input = { transcriptPath, invocationNum: 0, initialNumSteps: 1, ...fields };
          if (Object.keys(fields).length) expect(resolveAntigravityPreInvocation(normalize(input)).submittedPrompt).toBe('new');
          await observationHandler.execute(normalize({ ...input, hookEventName: 'PostInvocation' }));
          await summarizeHandler.execute(normalize({ ...input, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }));
          await settleLiveObserverEvents();
          expect(send).not.toHaveBeenCalled();
        }
      }
    } finally { send.mockRestore(); }
  });

  it('dispatches no worker lookups for stale, orphaned or private continuations', async () => {
    const grep = (pattern: string) => ({ name: 'run_command', args: { CommandLine: `rg '${pattern}' ~/.codex/memories` } });
    const planner = (...tool_calls: object[]) => ({ type: 'PLANNER_RESPONSE', tool_calls });
    const search = spyOn(worker, 'executeWithWorkerFallback').mockResolvedValue({});
    const history = spyOn(fileContextHandler, 'execute');
    try {
      for (const [prompt, nodes, invocationNum] of [
        ['new', [userInput('old'), planner(grep('old'))], 1],
        ['task', [planner(grep('orphan'))], 1],
        ['task', [userInput('task'), planner(grep('delayed'))], 2],
        ['<private>task</private>', [userInput('<private>task</private>'), planner(grep('secret'))], 1],
        ['task', [userInput('task'), planner(grep('<private>hidden</private>'))], 1],
        ['task', [userInput('task'), planner({ name: 'read_file', args: { Path: '~/.codex/memories/<private>hidden</private>.md' } })], 1],
      ] as const) {
        const transcriptPath = writeTranscript('no-search.jsonl', [...nodes]);
        await runAntigravityPreInvocation(normalize({ prompt, invocationNum, transcriptPath }));
        expect(search).not.toHaveBeenCalled();
        expect(history).not.toHaveBeenCalled();
      }
      // Positive control for the same bridge. Strip tags before applying the query limit.
      const transcriptPath = writeTranscript('clean-search.jsonl', [userInput('task'), planner(grep(`<system-reminder>${'x'.repeat(600)}</system-reminder>useful`))]);
      await runAntigravityPreInvocation(normalize({ prompt: 'task', invocationNum: 1, transcriptPath }));
      expect(search.mock.calls.map(([url]) => url)).toEqual([expect.stringContaining('/api/search?query=useful&')]);
    } finally { search.mockRestore(); history.mockRestore(); }
  });

  it('never resends a missed assistant handoff on a later invocation', async () => {
    const answer = (step_index: number, content: string) => ({ type: 'PLANNER_RESPONSE', step_index, content });
    const first = [userInput('task'), answer(1, 'missed')];
    const post = (initialNumSteps: number, nodes: object[]) => observationHandler.execute(normalize({
      hookEventName: 'PostInvocation', initialNumSteps, invocationNum: initialNumSteps === 1 ? 0 : 1,
      transcriptPath: writeTranscript('outage.jsonl', nodes),
    }));
    const send = spyOn(worker, 'workerHttpRequest').mockRejectedValue(new Error('ECONNREFUSED'));
    try {
      await post(1, first);
      await settleLiveObserverEvents();
      send.mockImplementation(async () => new Response('{}'));
      // The worker is back but the next call's response has not flushed.
      await post(3, [...first, toolStep]);
      await settleLiveObserverEvents();
      expect(send).toHaveBeenCalledTimes(1);
      await post(3, [...first, toolStep, answer(3, 'fresh')]);
      await settleLiveObserverEvents();
      expect(send).toHaveBeenCalledTimes(2);
      expect(JSON.parse(String(send.mock.calls[1][1]?.body))).toMatchObject({
        toolUseId: 'conv-assistant-3', tool_response: { response: 'fresh' },
      });
      expect(new HookSpool().hasEntries()).toBe(false);
    } finally { send.mockRestore(); }
  });

  it('rejects stale, unflushed and superseded replies and assigns a stable per-step assistant id', () => {
    const answer = (step_index: number) => ({ type: 'PLANNER_RESPONSE', step_index, content: 'same text' });
    const post = (initialNumSteps: number, ...nodes: object[]) => normalize({
      invocationNum: initialNumSteps === 1 ? 0 : 1, initialNumSteps, hookEventName: 'PostInvocation',
      transcriptPath: writeTranscript('boundary.jsonl', [userInput('first'), ...nodes]),
    });
    expect(post(3, answer(1), toolStep).toolName).toBeUndefined();
    expect(post(1, answer(1), toolStep, answer(3)).toolName).toBeUndefined();
    expect(post(1, { ...userInput('new'), step_index: 2 }, answer(3)).toolName).toBeUndefined();
    const first = post(1, answer(1));
    expect(first.toolUseId).toBe('conv-assistant-1');
    expect(post(1, answer(1)).toolUseId).toBe(first.toolUseId);
    expect(post(3, answer(1), toolStep, answer(3)).toolUseId).toBe('conv-assistant-3');
  });
});

describe('Antigravity Stop', () => {
  const answer = { type: 'PLANNER_RESPONSE', content: 'current answer', model: 'session-model' };
  const stop = async (terminationReason: string | undefined, steps: object[], lastUserInput = 'current') => {
    const transcriptPath = writeTranscript('stop.jsonl', [userInput('old'), { ...answer, content: 'old answer' }, ...steps]);
    const input = antigravityCliAdapter.normalizeInput({ conversationId: 'conv', cwd: workspace, transcriptPath,
      hookEventName: 'Stop', terminationReason, continuationActive: false, lastUserInput });
    expect(input).toMatchObject({ hookEventName: 'Stop', terminationReason, continuationActive: false });
    const live = useTempHookSpoolDataDir();
    try {
      await summarizeHandler.execute({ ...input, platform: 'agy' });
      return (await spooledEntries('summarize')).map(entry => entry.payload);
    } finally { live.restore(); }
  };

  it.each(['USER_CANCELED', 'ERROR', 'MAX_INVOCATIONS', 'INJECTED_RESPONSE', '', 'UNKNOWN'])('skips %s', async reason => {
    expect(await stop(reason, [userInput('current'), answer])).toEqual([]);
  });
  it('skips a missing response even when a previous turn has an answer', async () => {
    expect(await stop('NO_TOOL_CALL', [userInput('current')])).toEqual([]);
    expect(await stop(undefined, [])).toEqual([]);
  });
  it('uses only this turn for completed and legacy stops and preserves model telemetry', async () => {
    for (const reason of ['NO_TOOL_CALL', undefined]) {
      expect(await stop(reason, [userInput('current'), answer])).toEqual([
        expect.objectContaining({ lastAssistantMessage: 'current answer', observedModel: 'session-model' }),
      ]);
    }
    const [toolOnly] = await stop(undefined, [userInput('current'), { ...plannerReadingFiles(), content: undefined }]);
    expect(toolOnly.lastAssistantMessage).toContain('read_file');
    expect(toolOnly.lastAssistantMessage).not.toContain('old answer');
  });
  it('summarizes a repeated prompt once while the new USER_INPUT has not flushed', async () => {
    const live = useTempHookSpoolDataDir();
    const stopOn = async (nodes: object[]) => {
      const transcriptPath = writeTranscript('repeat-stop.jsonl', nodes);
      const input = antigravityCliAdapter.normalizeInput({ conversationId: 'conv-repeat', cwd: workspace, transcriptPath,
        hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL', lastUserInput: 'continue' });
      await summarizeHandler.execute({ ...input, platform: 'agy' });
      return (await spooledEntries('summarize')).map(entry => entry.payload.lastAssistantMessage);
    };
    try {
      const firstTurn = [userInput('continue'), { ...answer, content: 'first answer' }];
      expect(await stopOn(firstTurn)).toEqual(['first answer']);
      // Turn two's Stop fires before its USER_INPUT reaches the transcript.
      expect(await stopOn(firstTurn)).toEqual(['first answer']);
      expect(await stopOn([...firstTurn, userInput('continue'), { ...answer, content: 'second answer' }]))
        .toEqual(['first answer', 'second answer']);
    } finally { live.restore(); }
  });
});

describe('WS-1: subagent & workspace-less handler suppression', () => {
  it('suppresses duplicate SessionStart timeline injection and PreInvocation prompt init for Antigravity subagents', async () => {
    const { contextHandler } = await import('../../src/cli/handlers/index.js');
    const initSpy = spyOn(sessionInitHandler, 'execute').mockResolvedValue({ continue: true });
    const fetchSpy = spyOn(worker, 'workerHttpRequest').mockResolvedValue(new Response('should not be called'));
    try {
      const subStart = {
        ...antigravityCliAdapter.normalizeInput({
          conversationId: 'sub-99',
          rootConversationId: 'root-1',
          workspacePaths: [workspace],
          hookEventName: 'SessionStart',
        }),
        platform: 'antigravity-cli',
      };
      const ctx = await contextHandler.execute(subStart);
      expect(ctx.hookSpecificOutput?.additionalContext).toBe('');
      expect(fetchSpy).not.toHaveBeenCalled();

      const subPre = {
        ...antigravityCliAdapter.normalizeInput({
          conversationId: 'sub-99',
          rootConversationId: 'root-1',
          workspacePaths: [workspace],
          hookEventName: 'PreInvocation',
          invocationNum: 0,
          lastUserInput: 'Subagent task prompt',
        }),
        platform: 'antigravity-cli',
      };
      const pre = await runAntigravityPreInvocation(subPre);
      expect(pre.continue).toBe(true);
      expect(initSpy).not.toHaveBeenCalled();
    } finally {
      initSpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it('suppresses raw SessionStart timeline dump on workspace-less scratch chats', async () => {
    const { contextHandler } = await import('../../src/cli/handlers/index.js');
    const fetchSpy = spyOn(worker, 'workerHttpRequest').mockResolvedValue(new Response('should not be called'));
    try {
      const scratchStart = {
        ...antigravityCliAdapter.normalizeInput({
          conversationId: 'adhoc-1',
          workspacePaths: [],
          cwd: '/Users/dev/.gemini/antigravity/brain/e4e71eec-6c00-4f86-9731-b66c19e213aa/scratch',
          hookEventName: 'SessionStart',
        }),
        platform: 'antigravity-cli',
      };
      const ctx = await contextHandler.execute(scratchStart);
      expect(ctx.hookSpecificOutput?.additionalContext).toBe('');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('drops UI-noise tools in observationHandler with zero worker requests', async () => {
    const sendSpy = spyOn(worker, 'workerHttpRequest').mockResolvedValue(new Response('{}'));
    try {
      const noise = {
        ...antigravityCliAdapter.normalizeInput({
          conversationId: 'conv-ui',
          workspacePaths: [workspace],
          toolCall: { name: 'update_focus', args: { focus: 'panel' } },
          stepIdx: 1,
          result: 'ok',
        }),
        platform: 'antigravity-cli',
      };
      const res = await observationHandler.execute(noise);
      await settleLiveObserverEvents();
      expect(res.continue).toBe(true);
      expect(sendSpy).not.toHaveBeenCalled();
    } finally {
      sendSpy.mockRestore();
    }
  });
});
