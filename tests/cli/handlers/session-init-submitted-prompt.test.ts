import { afterEach, describe, expect, it } from 'bun:test';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  recordSessionPrompt,
  sessionInitHandler,
  setSessionInitDependenciesForTesting,
} from '../../../src/cli/handlers/session-init.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { normalizeSubmittedPrompt } from '../../../src/cli/adapters/claude-code.js';

// Qwen Code fires UserPromptSubmit before every supported model invocation,
// which on the core/headless path also covers ToolResult and Hook sends. Those
// carry no user text, so the session-init hook stored the `[media prompt]`
// placeholder for each one: 122 of 141 prompt rows fake in a single reported
// session, roughly one per tool round. Qwen sends `submitted_prompt` precisely
// to make the difference, and claude-mem never read it (#4215).
describe('normalizeSubmittedPrompt', () => {
  it('reports absence when the host does not send the field', () => {
    expect(normalizeSubmittedPrompt({ prompt: 'hello' })).toBeUndefined();
  });

  it('returns the submitted text when the host sends it', () => {
    expect(normalizeSubmittedPrompt({ prompt: '', submitted_prompt: 'ok commit and push' })).toBe('ok commit and push');
  });

  it('reports "not a user turn" when the host sends the field without text', () => {
    expect(normalizeSubmittedPrompt({ prompt: '', submitted_prompt: '' })).toBeNull();
    expect(normalizeSubmittedPrompt({ prompt: '', submitted_prompt: '   ' })).toBeNull();
    expect(normalizeSubmittedPrompt({ prompt: '', submitted_prompt: null })).toBeNull();
  });

  it('reports absence for a payload that is not an object', () => {
    expect(normalizeSubmittedPrompt(undefined)).toBeUndefined();
    expect(normalizeSubmittedPrompt(null)).toBeUndefined();
  });
});

describe('sessionInitHandler host-submitted prompt', () => {
  const cwd = join(tmpdir(), 'claude-mem-qwen-session-init-test');

  interface WorkerCall { apiPath: string; method: string; body: Record<string, unknown> }

  function install(workerCalls: WorkerCall[]): void {
    setSessionInitDependenciesForTesting({
      shouldTrackProject: () => true,
      loadFromFileOnce: () => ({ CLAUDE_MEM_SEMANTIC_INJECT: 'false' }),
      resolveRuntimeContext: () => ({ runtime: 'worker' }),
      isWorkerFallback: () => false,
      executeWithWorkerFallback: async (apiPath: string, method: string, body: unknown) => {
        workerCalls.push({ apiPath, method, body: body as Record<string, unknown> });
        return { sessionDbId: 42, promptNumber: 7 };
      },
    });
  }

  afterEach(() => {
    setSessionInitDependenciesForTesting();
  });

  it('stores no prompt at all when the host says the send was not user-submitted', async () => {
    const workerCalls: WorkerCall[] = [];
    install(workerCalls);

    const result = await sessionInitHandler.execute({
      sessionId: 'qwen-continuation-send',
      cwd,
      platform: 'claude-code',
      prompt: '',
      submittedPrompt: null,
    });

    expect(result.continue).toBe(true);
    expect(result.suppressOutput).toBe(true);
    // The placeholder is what flooded user_prompts; nothing is stored instead.
    expect(workerCalls).toEqual([]);
  });

  it('checks the submitted text for protocol messages when it differs from the event prompt', async () => {
    const workerCalls: WorkerCall[] = [];
    install(workerCalls);

    const report = '<agent-message>Finished</agent-message>';
    const input = { sessionId: 'host-submission', cwd, platform: 'claude-code' as const };
    await sessionInitHandler.execute({ ...input, prompt: report, submittedPrompt: 'Check the results' });
    await sessionInitHandler.execute({ ...input, prompt: 'tool result', submittedPrompt: report });

    expect(workerCalls.map(call => call.body.prompt)).toEqual(['Check the results']);
  });

  it('prefers the host-submitted text over the event prompt', async () => {
    const workerCalls: WorkerCall[] = [];
    install(workerCalls);

    // The two values must differ. With identical text this assertion still
    // passes if the handler stores the event `prompt`, which leaves the
    // precedence the fix introduces completely untested. Here the event
    // carries a tool result (the shape that used to become a fake prompt row)
    // while the host reports the text the human actually submitted.
    await sessionInitHandler.execute({
      sessionId: 'qwen-real-submission',
      cwd,
      platform: 'claude-code',
      prompt: '<tool_result>ok commit and push</tool_result>',
      submittedPrompt: 'ok commit and push',
    });

    expect(workerCalls).toHaveLength(1);
    expect(workerCalls[0].apiPath).toBe('/api/sessions/init');
    expect(workerCalls[0].body.prompt).toBe('ok commit and push');
    expect(workerCalls[0].body.prompt).not.toContain('tool_result');
  });

  it('still stores the media placeholder when the host sends no field at all', async () => {
    const workerCalls: WorkerCall[] = [];
    install(workerCalls);

    // An image-only submission on a host that does not distinguish (Claude
    // Code) has no text, and that case is exactly what #928 added the
    // placeholder for. It must not regress into a dropped session.
    await sessionInitHandler.execute({
      sessionId: 'image-only-submission',
      cwd,
      platform: 'claude-code',
      prompt: '',
    });

    expect(workerCalls).toHaveLength(1);
    expect(workerCalls[0].body.prompt).toBe('[media prompt]');
  });

  it('leaves an ordinary text submission untouched', async () => {
    const workerCalls: WorkerCall[] = [];
    install(workerCalls);

    await sessionInitHandler.execute({
      sessionId: 'plain-text-submission',
      cwd,
      platform: 'claude-code',
      prompt: 'please review the diff',
    });

    expect(workerCalls).toHaveLength(1);
    expect(workerCalls[0].body.prompt).toBe('please review the diff');
  });
});

describe('session-init dynamic rules compatibility', () => {
  const turn = {
    sessionId: 'rules-session',
    cwd: join(tmpdir(), 'claude-mem-rule-hook'),
    platform: 'codex',
    prompt: 'Review the project source files',
  };
  const init = '/api/sessions/init';
  const probe = '/api/sessions/native-prompt-capability';
  const rules = '/api/context/rules';
  const semantic = '/api/context/semantic';
  const calls: { path: string; method: string; body: unknown }[] = [];

  function install(capability: () => unknown, { semanticEnabled = true, mode = 'smart' }: { semanticEnabled?: boolean; mode?: string } = {}) {
    setSessionInitDependenciesForTesting({
      shouldTrackProject: () => true,
      loadFromFileOnce: () => ({
        ...SettingsDefaultsManager.getAllDefaults(),
        CLAUDE_MEM_SEMANTIC_INJECT: String(semanticEnabled),
        // These cases are about rules and semantic context; top of mind has its own (session-init-top-of-mind).
        CLAUDE_MEM_TOP_OF_MIND: 'false',
        ...(mode ? { CLAUDE_MEM_RULES_INJECT_MODE: mode } : {}),
      }),
      resolveRuntimeContext: () => ({ runtime: 'worker' }),
      getSessionInitRequestTimeoutMs: () => 10_000,
      executeWithWorkerFallback: async (path, method, body) => {
        calls.push({ path, method, body });
        if (path === init) return { sessionDbId: 42, promptNumber: 1 } as never;
        if (path === probe) return capability() as never;
        return { context: path === rules ? 'Applicable rule' : 'Semantic context' } as never;
      },
    });
  }

  afterEach(() => {
    calls.length = 0;
    setSessionInitDependenciesForTesting();
  });

  it.each(['', 'file', 'Smarter'])('asks for no rules with the shipped default or anything but smart (%j)', async mode => {
    install(() => ({ nativePromptId: 1, dynamicRules: 1 }), { mode });
    const result = await sessionInitHandler.execute(turn);
    expect(calls.map(call => call.path)).toEqual([init, semantic]);
    expect(result.hookSpecificOutput?.additionalContext).toBe('Semantic context');
  });

  it('asks for none where Windsurf could not show them', async () => {
    install(() => ({ dynamicRules: 1 }), { semanticEnabled: false });
    await sessionInitHandler.execute({ ...turn, platform: 'windsurf' });
    expect(calls.map(call => call.path)).toEqual([init]);
  });

  it('puts advertised rules above semantic context and reserves the room it takes', async () => {
    install(() => ({ nativePromptId: 1, dynamicRules: 1 }));
    const result = await sessionInitHandler.execute(turn);
    expect(calls.map(call => call.path)).toEqual([init, semantic, probe, rules]);
    expect(calls[2]).toEqual({ path: probe, method: 'GET', body: undefined });
    expect(calls[3]).toMatchObject({ method: 'POST', body: {
      q: turn.prompt, cwd: turn.cwd, sessionId: turn.sessionId, reserveChars: 'Semantic context\n\n'.length,
    } });
    expect(result.hookSpecificOutput?.additionalContext).toBe('Applicable rule\n\nSemantic context');
  });

  it.each([
    () => ({ nativePromptId: 1 }),
    () => 'Not Found',
    () => { throw new Error('probe timed out'); },
  ])('preserves semantic injection when dynamic rules support is unavailable', async capability => {
    install(capability);
    const result = await sessionInitHandler.execute(turn);
    expect(calls.map(call => call.path)).toEqual([init, semantic, probe]);
    expect(result.hookSpecificOutput?.additionalContext).toBe('Semantic context');
  });

  it('keeps private spans out of the rules query', async () => {
    install(() => ({ dynamicRules: 1 }), { semanticEnabled: false });
    await sessionInitHandler.execute({ ...turn, prompt: turn.prompt + ' <private>hidden.ts</private>' });
    expect(calls.find(call => call.path === rules)?.body).toMatchObject({ q: turn.prompt });
  });

  it('leaves session rule matches available for the live hook when the watcher anchors a prompt', async () => {
    install(() => ({ dynamicRules: 1 }), { semanticEnabled: false });
    await recordSessionPrompt(turn);
    expect(calls.map(call => call.path)).toEqual([init]);
  });
});
