/**
 * A real, interactive Claude Code on a terminal of its own, with a stand-in
 * for the model: every request stays on this computer and costs nothing.
 *
 * `claude plugin test` runs a mod against stubs, so it cannot say what Claude
 * Code itself does with a mod's `$` calls. A session can.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const API_KEY = 'sk-ant-api03-stand-in-for-the-model-of-a-test-session';

export interface ModelRequest {
  model: string;
  messages: Array<{ role: string; content: string | Array<Record<string, any>> }>;
  tools?: Array<{ name: string }>;
  stream?: boolean;
}

/** What the stand-in model says to a request: words, or a shell command to run. */
export type ModelAnswer = { text: string } | { toolUseId: string; command: string };

/** All the text of a request's conversation, tool calls and results included. */
export function conversationText(request: ModelRequest): string {
  return JSON.stringify(request.messages);
}

function answerStream(model: string, answer: ModelAnswer): string {
  const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const isTool = 'command' in answer;
  const events: Array<Record<string, unknown>> = [
    { type: 'message_start', message: { id: `msg_${crypto.randomUUID()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } },
    { type: 'content_block_start', index: 0, content_block: isTool ? { type: 'tool_use', id: answer.toolUseId, name: 'Bash', input: {} } : { type: 'text', text: '' } },
    {
      type: 'content_block_delta', index: 0,
      delta: isTool
        ? { type: 'input_json_delta', partial_json: JSON.stringify({ command: answer.command, description: 'Run the test command' }) }
        : { type: 'text_delta', text: answer.text },
    },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: isTool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ];
  return events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

export interface ClaudeCodeSession {
  /** Every request Claude Code made of the model, oldest first. */
  requests: ModelRequest[];
  /** Claude Code's own log of the session. */
  debugLog(): string;
  /** What the terminal showed, without its control codes. */
  screen(): string;
  /** Types words into the prompt box and leaves them there. */
  type(words: string): void;
  /** Types a prompt and presses Enter. */
  submit(prompt: string): Promise<void>;
  waitFor(what: string, isTrue: () => boolean, timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
}

export async function startClaudeCodeSession(options: {
  claudeBinary: string;
  pluginDirectory: string;
  env?: Record<string, string>;
  answer: (request: ModelRequest) => ModelAnswer;
}): Promise<ClaudeCodeSession> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'claude-code-session-')));
  const configDirectory = join(root, 'config');
  const workDirectory = join(root, 'work');
  const debugFile = join(root, 'debug.log');
  mkdirSync(configDirectory);
  mkdirSync(workDirectory);
  // Past the first-run screens: onboarding, the API key question and the folder's trust question.
  writeFileSync(join(configDirectory, '.claude.json'), JSON.stringify({
    hasCompletedOnboarding: true,
    theme: 'dark',
    customApiKeyResponses: { approved: [API_KEY.slice(-20)], rejected: [] },
    projects: { [workDirectory]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
  }));

  const requests: ModelRequest[] = [];
  const model = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (request.method !== 'POST' || !pathname.endsWith('/v1/messages')) {
        return pathname.endsWith('/count_tokens') ? Response.json({ input_tokens: 10 }) : new Response(null, { status: request.method === 'HEAD' ? 200 : 404 });
      }
      const body = await request.json() as ModelRequest;
      requests.push(body);
      const answer = options.answer(body);
      if (body.stream) return new Response(answerStream(body.model, answer), { headers: { 'content-type': 'text/event-stream' } });
      return Response.json({
        id: 'msg_whole', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null,
        content: [{ type: 'text', text: 'text' in answer ? answer.text : '' }], usage: { input_tokens: 10, output_tokens: 5 },
      });
    },
  });

  let shown = '';
  const decoder = new TextDecoder();
  // Nothing of the session that runs this test reaches the one it starts.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|CMEM)/.test(name)));
  const child = Bun.spawn([
    options.claudeBinary, '--plugin-dir', options.pluginDirectory, '--allowedTools', 'Bash(echo:*)', 'Bash(sleep:*)', '--debug-file', debugFile,
  ], {
    cwd: workDirectory,
    env: {
      ...inherited,
      HOME: root, USERPROFILE: root, TERM: 'xterm-256color', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
      CLAUDE_CONFIG_DIR: configDirectory, ANTHROPIC_API_KEY: API_KEY, ANTHROPIC_BASE_URL: `http://127.0.0.1:${model.port}`,
      DISABLE_AUTOUPDATER: '1', ...options.env,
    },
    terminal: { cols: 120, rows: 40, data: (_terminal, data) => { shown += decoder.decode(data, { stream: true }); } },
  });

  const screen = () => shown.replace(/\x1b\[(\d*)C/g, ' ').replace(/\x1b(?:\[[0-9;?<>=]*[a-zA-Z]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][A-Z0-9]|[=>78])/g, '');
  const debugLog = () => (existsSync(debugFile) ? readFileSync(debugFile, 'utf-8') : '');
  const waitFor = async (what: string, isTrue: () => boolean, timeoutMs = 45_000) => {
    const deadline = Date.now() + timeoutMs;
    while (!isTrue()) {
      if (child.exitCode !== null || Date.now() > deadline) {
        throw new Error(`Claude Code never got to: ${what}\n--- terminal\n${screen().slice(-3_000)}\n--- debug log\n${debugLog().split('\n').filter(line => /claude-mem|hooks-module|compact/i.test(line)).slice(-40).join('\n')}`);
      }
      await Bun.sleep(100);
    }
  };
  return {
    requests,
    debugLog,
    screen,
    waitFor,
    type: words => { child.terminal!.write(words); },
    submit: async prompt => {
      child.terminal!.write(prompt);
      // Enter in the same read as the words is taken for a pasted line break.
      await Bun.sleep(500);
      child.terminal!.write('\r');
    },
    close: async () => {
      child.kill();
      const forced = setTimeout(() => child.kill('SIGKILL'), 5_000);
      await child.exited;
      clearTimeout(forced);
      child.terminal!.close();
      model.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
