import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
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
  runAntigravityPreInvocation,
  sessionInitHandler,
} from '../../src/cli/handlers/index.js';
import { setSessionInitDependenciesForTesting } from '../../src/cli/handlers/session-init.js';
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
    expect(inspectAntigravityTurn(transcriptPath, workspace, fakeHome)).toEqual({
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
    expect(resolved.toolInput).toEqual({ prompt: 'fix the bug', filePaths: [absoluteFile, homeFile] });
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
      ...(prompt ? [userInput(prompt)] : []), step, toolStep,
    ]);
    return runAntigravityPreInvocation({
      ...antigravityCliAdapter.normalizeInput({ conversationId: 'conv-1', workspacePaths: [workspace], transcriptPath, invocationNum: 2 }),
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
    expect(antigravityCliAdapter.formatOutput(result)).toEqual({ injectSteps: [{ ephemeralMessage: 'Rule\n\nHistory' }] });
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
    expect(antigravityCliAdapter.formatOutput(result)).toEqual({ injectSteps: [{ ephemeralMessage: 'Rule' }] });
  });

  it.each([{ tracked: false }, { server: true }, { prompt: '<private>hide this</private>' }])(
    'asks for no rules on excluded, server or private turns %j, and leaves the history alone', async options => {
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
    invocationNum: 2,
    initialNumSteps: 0,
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
