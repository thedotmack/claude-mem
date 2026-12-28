import { describe, expect, it } from 'bun:test';
import { registerEndlessMode } from '../../src/mods/endless-mode/register.js';
import { FOLD_COMMAND_ARGS } from '../../src/mods/endless-mode/fold.js';
import type { SessionMessage } from '../../src/mods/endless-mode/mod-api.js';

type Hook = ($: any, e: any, next: (e: any) => Promise<any>) => Promise<any>;

const CONTEXT = 'SessionStart hook additional context: the timeline';

/**
 * registerEndlessMode() against a stand-in for Claude Code: a `/compact` runs
 * the mod's `session.compact` hook over the conversation and installs what it
 * answers, and `next` there is Claude Code's summarizer. A compaction the mod
 * asked for with `$.session.compact()` would pass its own hook by, as Claude
 * Code has it (issue #8349). tests/integration/endless-mode-session.test.ts
 * holds the same against Claude Code itself.
 */
function harness(options: {
  env?: Record<string, string>; surfaces?: string[]; version?: string; dropsContext?: boolean; isTurnRunning?: boolean;
  /** An organization's own mod sends compactions past the mod's hook. */
  isHookPassedBy?: boolean;
  sentPicture?: boolean;
} = {}) {
  const hooks = new Map<string, Hook>();
  const catches = new Map<string, Hook>();
  registerEndlessMode(((event: string, ...rest: any[]) => {
    hooks.set(event, rest.at(-1));
    return { catch: (handler: Hook) => { catches.set(event, handler); } };
  }) as any);

  const messages: SessionMessage[] = [
    { role: 'user', text: 'go', toolUses: [], handle: 'h1' },
    { role: 'assistant', text: '', toolUses: [{ tool_use_id: 'toolu_1', tool: 'Bash' }], handle: 'h2' },
    { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'toolu_1' }], handle: 'h3' },
    { role: 'assistant', text: 'Done.', toolUses: [], handle: 'h4' },
  ];
  const state = {
    messages, observations: [] as unknown[], status: 200, hasContext: true,
    summaries: 0, compactions: 0, lookups: [] as any[], appended: [] as string[], debug: [] as string[], warned: [] as string[], captured: ['toolu_1'], sessionStartHooksRun: 0,
    timers: [] as Array<{ ms: number; fn: () => void }>,
  };
  const env: Record<string, string> = { HOME: '/home/ada', CLAUDE_MEM_ENDLESS_MODE_ENABLED: 'true', CLAUDE_MEM_WORKER_PORT: '37700', ...options.env };
  const compact = async (trigger: string, instructions?: string) => {
    const event = { trigger, instructions, messages: state.messages };
    const summarize = async () => { state.summaries += 1; return { messages: [{ role: 'user' as const, text: 'a summary', toolUses: [] }] }; };
    // The mod hears only a `/compact`, as its matcher says.
    const result = trigger === 'manual' && !options.isHookPassedBy ? await hooks.get('session.compact')!($, event, summarize) : await summarize() as any;
    if (!result.skip) {
      state.compactions += 1;
      state.messages = result.messages;
      if (options.dropsContext) state.hasContext = false;
      await sessionStart('compact');
    }
    return result;
  };
  const sessionStart = (source: string) =>
    hooks.get('classic.SessionStart')!($, { session_id: 's1', source }, async () => { state.sessionStartHooksRun += 1; return {}; });
  const $ = {
    env: { get: async (name: string) => env[name] },
    fs: { exists: async () => false, read: async () => '' },
    session: {
      id: async () => 's1',
      version: async () => ({ version: options.version ?? '2.1.358' }),
      surfaces: async () => options.surfaces ?? ['terminal'],
      messages: async (form?: { as: 'api' }) => (form
        ? [{ role: 'user', content: [...(state.hasContext ? [{ type: 'text', text: CONTEXT }] : []), { type: 'text', text: 'go' }] },
          ...state.messages.flatMap(message => message.toolUses.map(call => ({ role: 'assistant', content: [{ type: 'tool_use', id: call.tool_use_id }] }))),
          ...(options.sentPicture ? [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1' }, { type: 'image' }] }] : [])]
        : state.messages),
      info: async () => ({ state: { status: options.isTurnRunning ? 'busy' : 'idle' } }),
      append: async (input: any) => { state.appended.push(input.message.content[0].text); },
    },
    command: {
      run: async ({ command, args }: { command: string; args: string }) => {
        if (command !== 'compact') throw new Error(`unknown command ${command}`);
        await compact('manual', args);
      },
    },
    http: {
      fetch: async (url: string, init: any) => {
        state.lookups.push({ url, body: JSON.parse(init.body) });
        return { status: state.status, ok: state.status === 200, text: JSON.stringify({ captured: state.captured, observations: state.observations }) };
      },
    },
    clock: { after: (ms: number, fn: () => void) => { state.timers.push({ ms, fn }); } },
    ui: { log: (text: string, to?: { to: string }) => { (to ? state.debug : state.warned).push(text); } },
  };
  const settle = () => new Promise(resolve => setTimeout(resolve, 2));
  return {
    state, compact, sessionStart, catches, $,
    turnEnds: async (event: object = {}) => {
      await hooks.get('turn.complete')!($, { isAborted: false, reason: 'answer', ...event }, async () => ({ text: '' }));
    },
    /** Runs the next try that is waiting; its wait in ms. */
    nextTry: async () => {
      const timer = state.timers.shift();
      timer?.fn();
      await settle();
      return timer?.ms;
    },
  };
}

const OBSERVED = [{ toolUseId: 'toolu_1', observationId: 12, row: '#12 3:04p ran it' }];

describe('Endless Mode hooks', () => {
  it('folds an observed turn with no model call, and runs no SessionStart hook for it', async () => {
    const { state, sessionStart, turnEnds, nextTry } = harness();
    await sessionStart('startup');
    state.observations = OBSERVED;
    await turnEnds();
    expect(await nextTry()).toBe(3_000);
    expect(state.messages.map(message => message.text)).toEqual(['go', '<claude-mem-timeline>\n#12 3:04p ran it\n</claude-mem-timeline>', 'Done.']);
    expect(state.summaries).toBe(0);
    expect(state.sessionStartHooksRun).toBe(1);
    expect(state.lookups).toEqual([{ url: 'http://127.0.0.1:37700/api/wire/tool-observations', body: { platformSource: 'claude', contentSessionId: 's1', toolUseIds: ['toolu_1'] } }]);
    expect(state.appended).toEqual([]);
    expect(state.debug).toEqual(['claude-mem Endless Mode folded 1 tool calls into 1 timeline rows']);
    // Only the wait for the fold's SessionStart is left.
    expect(state.timers.map(timer => timer.ms)).toEqual([5_000]);
  });

  it('tries again until the observation lands, then stops for this turn', async () => {
    const { state, sessionStart, turnEnds, nextTry } = harness();
    await sessionStart('startup');
    await turnEnds();
    expect(await nextTry()).toBe(3_000);
    expect(await nextTry()).toBe(7_000);
    state.observations = OBSERVED;
    expect(await nextTry()).toBe(20_000);
    expect(state.compactions).toBe(1);
    expect(state.timers.map(timer => timer.ms)).toEqual([5_000]);
  });

  it('gives up after its last try and never compacts with nothing to fold', async () => {
    const { state, sessionStart, turnEnds, nextTry } = harness();
    await sessionStart('startup');
    await turnEnds();
    for (let tries = 0; tries < 4; tries += 1) await nextTry();
    expect(state.timers).toEqual([]);
    expect(state.compactions).toBe(0);
    expect(state.summaries).toBe(0);
  });

  it('a newer turn takes over from the tries of the one before it', async () => {
    const { state, sessionStart, turnEnds, nextTry } = harness();
    await sessionStart('startup');
    await turnEnds();
    await turnEnds();
    state.observations = OBSERVED;
    await nextTry();
    expect(state.lookups).toEqual([]);
    await nextTry();
    expect(state.compactions).toBe(1);
  });

  it('a turn the person stopped ends the tries of the turn before it', async () => {
    const { state, sessionStart, turnEnds, nextTry } = harness();
    await sessionStart('startup');
    await turnEnds();
    await turnEnds({ reason: 'aborted', isAborted: true });
    state.observations = OBSERVED;
    await nextTry();
    expect(state.lookups).toEqual([]);
    expect(state.timers).toEqual([]);
  });

  it('asks for one compaction and no more where its hook is passed by, and says so', async () => {
    const { state, sessionStart, turnEnds, nextTry } = harness({ isHookPassedBy: true });
    await sessionStart('startup');
    state.observations = OBSERVED;
    await turnEnds();
    await nextTry();
    expect(state.summaries).toBe(1);
    expect(state.warned[0]).toContain('Endless Mode is off until Claude Code restarts');
    expect(state.warned[0]).toContain('Claude Code compacted this conversation itself');
    state.timers.length = 0;
    await turnEnds();
    expect(state.timers).toEqual([]);
  });

  it('says the conversation is as it was where another plugin refuses the compaction', async () => {
    const { state, sessionStart, turnEnds, nextTry, $ } = harness();
    await sessionStart('startup');
    state.observations = OBSERVED;
    $.command.run = async () => {};
    await turnEnds();
    await nextTry();
    expect(state.messages).toHaveLength(4);
    expect(state.warned).toEqual([expect.stringContaining('Your conversation is as it was.')]);
  });

  it('leaves the calls a fork brought from its parent, and a conversation with a picture sent mid-turn', async () => {
    const fork = harness();
    await fork.sessionStart('fork');
    fork.state.messages = [
      { role: 'user', text: 'before', toolUses: [] },
      { role: 'assistant', text: '', toolUses: [{ tool_use_id: 'toolu_parent', tool: 'Bash' }] },
      { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'toolu_parent' }] },
      ...fork.state.messages,
    ];
    fork.state.observations = OBSERVED;
    await fork.turnEnds();
    await fork.nextTry();
    expect(fork.state.messages.flatMap(message => message.toolUses.map(call => call.tool_use_id))).toEqual(['toolu_parent']);

    const picture = harness({ sentPicture: true });
    await picture.sessionStart('startup');
    picture.state.observations = OBSERVED;
    await picture.turnEnds();
    await picture.nextTry();
    expect(picture.state.compactions).toBe(0);
  });

  it('puts back the context of SessionStart hooks when the compaction dropped it', async () => {
    const { state, sessionStart, turnEnds, nextTry } = harness({ dropsContext: true });
    await sessionStart('startup');
    state.observations = OBSERVED;
    await turnEnds();
    await nextTry();
    expect(state.appended).toEqual([CONTEXT]);
  });

  it('leaves every other compaction and the SessionStart after it to Claude Code', async () => {
    const { state, sessionStart, compact, turnEnds, nextTry } = harness();
    await sessionStart('startup');
    for (const trigger of ['manual', 'auto', 'plugin']) await compact(trigger);
    await compact('manual', 'keep the test names');
    await compact('manual', FOLD_COMMAND_ARGS);
    expect(state.summaries).toBe(5);
    expect(state.sessionStartHooksRun).toBe(6);
    state.messages = [{ role: 'user', text: 'go', toolUses: [] }, { role: 'assistant', text: '', toolUses: [{ tool_use_id: 'toolu_1', tool: 'Bash' }] }];
    state.observations = OBSERVED;
    await turnEnds();
    await nextTry();
    expect(state.sessionStartHooksRun).toBe(6);
    expect(state.summaries).toBe(5);
    await compact('manual');
    expect(state.sessionStartHooksRun).toBe(7);
  });

  it('does nothing when off, in a -p run, for a subagent, or where Claude Code passes its hooks by', async () => {
    const quiet = async (options: Parameters<typeof harness>[0], event: object = {}, isHeard = true) => {
      const { state, sessionStart, turnEnds } = harness(options);
      if (isHeard) await sessionStart('startup');
      await turnEnds(event);
      return state.timers.length;
    };
    expect(await quiet({})).toBe(1);
    expect(await quiet({ env: { CLAUDE_MEM_ENDLESS_MODE_ENABLED: 'false' } })).toBe(0);
    expect(await quiet({ surfaces: [] })).toBe(0);
    expect(await quiet({}, { agentId: 'agent-1' })).toBe(0);
    expect(await quiet({}, {}, false)).toBe(0);
    expect(await quiet({ version: '2.1.346' })).toBe(0);
    expect(await quiet({}, { reason: 'aborted', isAborted: true })).toBe(0);
  });

  it('the person\'s own /compact stays theirs while a fold is under way', async () => {
    const { state, sessionStart, turnEnds, nextTry, compact, $ } = harness();
    await sessionStart('startup');
    state.observations = OBSERVED;
    const run = $.command.run;
    $.command.run = async input => {
      await compact('manual', 'keep the test names');
      await run(input);
    };
    await turnEnds();
    await nextTry();
    expect(state.summaries).toBe(1);
    expect(state.messages.map(message => message.text)).toEqual(['a summary']);
    expect(state.warned).toEqual([]);
  });

  it('a turn with no new tool work asks for no compaction', async () => {
    const { state, sessionStart, turnEnds, nextTry } = harness();
    await sessionStart('startup');
    state.observations = OBSERVED;
    await turnEnds();
    await nextTry();
    state.timers.length = 0;
    await turnEnds();
    await nextTry();
    expect(state.compactions).toBe(1);
    expect(state.lookups).toHaveLength(1);
    expect(state.timers).toEqual([]);
  });

  it('a running turn or a worker that is down leaves the conversation as it is', async () => {
    const running = harness({ isTurnRunning: true });
    await running.sessionStart('startup');
    running.state.observations = OBSERVED;
    await running.turnEnds();
    await running.nextTry();
    expect(running.state.messages).toHaveLength(4);
    expect(running.state.compactions).toBe(0);
    expect(running.state.timers.map(timer => timer.ms)).toEqual([7_000]);

    const down = harness();
    await down.sessionStart('startup');
    down.state.status = 503;
    await down.turnEnds();
    await down.nextTry();
    expect(down.state.messages).toHaveLength(4);
    expect(down.state.timers).toHaveLength(1);
  });

  it('if its hook fails in its own fold, the compaction is skipped, never summarized', async () => {
    const { state, sessionStart, turnEnds, nextTry, $, catches } = harness();
    await sessionStart('startup');
    state.observations = OBSERVED;
    let answer: unknown;
    $.command.run = async ({ args }) => {
      answer = await catches.get('session.compact')!($, { trigger: 'manual', instructions: args, messages: [] }, async () => { state.summaries += 1; return {}; });
    };
    await turnEnds();
    await nextTry();
    expect(answer).toHaveProperty('skip');
    expect(state.warned).toEqual([]);
    expect(state.summaries).toBe(0);
  });
});
