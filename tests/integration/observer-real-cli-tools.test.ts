/**
 * The Observer's real Claude Code child starts with no tools.
 *
 * `tests/security/observer-tool-enforcement.test.ts` proves that `--tools=`
 * reaches the child's argv, using a stand-in CLI. That proves what we send. It
 * does not prove what the installed CLI does with it: a CLI release could add a
 * tool that `--tools=` leaves on (the #6478 question, about Skill, Workflow,
 * CronCreate, RemoteTrigger and PushNotification), and the argv test would
 * still pass.
 *
 * This test starts the real `claude` binary with the Observer's hardened
 * options, through the same spawn factory the worker uses, and reads the
 * `tools` array from the child's `system/init` event. That array must be empty.
 * A control run with `--tools Read,Grep,Glob` must report exactly those three,
 * so an empty array cannot come from the probe failing to read the field.
 *
 * No request leaves the machine. The child gets a throwaway config dir, a
 * placeholder API key and an unreachable base URL, and the query is aborted
 * once the init event arrives (it is emitted before the first API call).
 * The test is skipped when no `claude` binary is installed (set
 * CLAUDE_MEM_REAL_CLAUDE_PATH to point at one).
 */
import { describe, it, expect } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { query, type SDKMessage, type Options } from '@anthropic-ai/claude-agent-sdk';
import { buildHardenedSdkOptions } from '../../src/sdk/hardened-options.js';
import { createSdkSpawnFactory } from '../../src/supervisor/process-registry.js';

function findRealClaude(): string | null {
  const explicit = process.env.CLAUDE_MEM_REAL_CLAUDE_PATH;
  if (explicit) return existsSync(explicit) ? explicit : null;
  if (process.platform === 'win32') return null;
  const found = Bun.which('claude');
  return found && existsSync(found) ? found : null;
}

const REAL_CLAUDE = findRealClaude();
const INIT_TIMEOUT_MS = 60_000;

/** Tools a toolless Observer must never hold, named so a failure says which one leaked. */
const ACTING_TOOLS = [
  'Bash', 'Write', 'Edit', 'Read', 'Agent', 'Task', 'Workflow', 'Skill',
  'SendMessage', 'ListAgents', 'CronCreate', 'RemoteTrigger', 'PushNotification',
  'ToolSearch', 'WebFetch', 'WebSearch',
];

/** An env that cannot reach the user's account, config, plugins or the network. */
function isolatedEnv(configDir: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: configDir,
    CLAUDE_CONFIG_DIR: configDir,
    ANTHROPIC_API_KEY: 'sk-ant-placeholder-not-a-real-key',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  };
}

/** Run a query until its system/init event and return that event's tool list. */
async function initTools(options: Options): Promise<string[]> {
  const abortController = options.abortController ?? new AbortController();
  const timer = setTimeout(() => abortController.abort(), INIT_TIMEOUT_MS);
  let tools: string[] | null = null;
  try {
    const run = query({ prompt: 'observe', options: { ...options, abortController } });
    try {
      for await (const message of run as AsyncIterable<SDKMessage>) {
        if (message.type === 'system' && message.subtype === 'init') {
          tools = [...message.tools];
          break;
        }
      }
    } catch (error) {
      // Before the init event, an error means the CLI or SDK refused the options: report it.
      if (tools === null) throw error;
      // After it, the abort (or the unreachable API) ends the stream; the init event is all we need.
    }
  } finally {
    clearTimeout(timer);
    abortController.abort();
  }
  if (tools === null) throw new Error('the real Claude CLI never emitted a system/init event');
  return tools;
}

describe('the real Claude CLI honours the Observer tool lockdown (#6478)', () => {
  it.skipIf(!REAL_CLAUDE)(
    'the Observer child reports an empty tools array in its init event',
    async () => {
      const configDir = mkdtempSync(join(tmpdir(), 'claude-mem-real-cli-'));
      const sessionDbId = 2_000_000 + process.pid;
      try {
        const tools = await initTools(buildHardenedSdkOptions({
          source: 'Observer',
          sessionDbId,
          model: 'haiku',
          env: isolatedEnv(configDir),
          cwd: configDir,
          pathToClaudeCodeExecutable: REAL_CLAUDE!,
          spawnClaudeCodeProcess: createSdkSpawnFactory(sessionDbId),
        }));
        for (const tool of ACTING_TOOLS) expect(tools).not.toContain(tool);
        expect(tools).toEqual([]);
      } finally {
        rmSync(configDir, { recursive: true, force: true });
      }
    },
    INIT_TIMEOUT_MS + 10_000,
  );

  it.skipIf(!REAL_CLAUDE)(
    'control: an explicit allowlist is reported verbatim, so the probe reads the real field',
    async () => {
      const configDir = mkdtempSync(join(tmpdir(), 'claude-mem-real-cli-'));
      const sessionDbId = 3_000_000 + process.pid;
      try {
        const hardened = buildHardenedSdkOptions({
          source: 'Observer',
          sessionDbId,
          model: 'haiku',
          env: isolatedEnv(configDir),
          cwd: configDir,
          pathToClaudeCodeExecutable: REAL_CLAUDE!,
          spawnClaudeCodeProcess: createSdkSpawnFactory(sessionDbId),
        });
        const tools = await initTools({ ...hardened, tools: ['Read', 'Grep', 'Glob'], disallowedTools: [] });
        expect([...tools].sort()).toEqual(['Glob', 'Grep', 'Read']);
      } finally {
        rmSync(configDir, { recursive: true, force: true });
      }
    },
    INIT_TIMEOUT_MS + 10_000,
  );
});
