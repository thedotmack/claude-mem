import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { CURSOR_CONTEXT_PENDING, cursorContextFile, writeContextFile } from '../../src/utils/cursor-utils.js';

const hookCommandModule = fileURLToPath(new URL('../../src/cli/hook-command.ts', import.meta.url));
const TIMELINE = 'Timeline entry about the cedar parser';

/**
 * Real hook processes, as Cursor starts them, against a stub worker. Cursor
 * runs every matching hook from every source and joins their
 * additional_context, so what matters is how often the timeline appears in all
 * of them together with the always-applied rule file.
 */
describe('Cursor timeline delivery', () => {
  let root: string;
  let checkout: string;
  let worker: ReturnType<typeof Bun.serve>;
  let workerAnswers: boolean;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'cursor-context-once-')));
    checkout = join(root, 'cedar');
    mkdirSync(checkout);
    mkdirSync(join(root, 'data'));
    workerAnswers = true;
    worker = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: request => {
        if (!new URL(request.url).pathname.startsWith('/api/context/inject')) return Response.json({ status: 'ok' });
        return workerAnswers ? new Response(TIMELINE) : new Response('unavailable', { status: 503 });
      },
    });
  });

  afterEach(() => {
    worker.stop(true);
    rmSync(root, { force: true, recursive: true });
  });

  /** Runs one context hook and returns the context it gives the agent. */
  async function hook(event: string, options: { conversation?: string; claudePlugin?: boolean } = {}): Promise<string> {
    const { conversation = 'conversation-1', claudePlugin = false } = options;
    const child = Bun.spawn([
      process.execPath, '-e',
      `const { hookCommand } = await import(${JSON.stringify(hookCommandModule)}); await hookCommand(process.env.TEST_HOOK_PLATFORM, 'context');`,
    ], {
      cwd: checkout,
      stdin: new Blob([JSON.stringify({
        hook_event_name: event, conversation_id: conversation, session_id: conversation,
        cwd: checkout, workspace_roots: [checkout],
      })]),
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        PATH: process.env.PATH, HOME: root, USERPROFILE: root,
        CLAUDE_MEM_DATA_DIR: join(root, 'data'),
        CLAUDE_MEM_WORKER_URL: `http://127.0.0.1:${worker.port}`,
        TEST_HOOK_PLATFORM: claudePlugin ? 'claude-code' : 'cursor',
        CURSOR_VERSION: '3.23.23',
        ...(claudePlugin ? { CURSOR_PLUGIN_ROOT: join(root, 'plugin') } : {}),
      },
    });
    const [stdout] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    const output = JSON.parse(stdout);
    // What the agent reads. The Claude plugin's reply also has a systemMessage,
    // the banner for the person, which shows the timeline as well.
    return output.additional_context ?? output.hookSpecificOutput?.additionalContext ?? '';
  }

  const copies = (...texts: string[]) => texts.join('\n').split(TIMELINE).length - 1;
  const rule = () => readFileSync(cursorContextFile(checkout), 'utf8');

  function registerRule(workspacePath = checkout): void {
    writeFileSync(join(root, 'data', 'cursor-projects.json'), JSON.stringify({
      cedar: { workspacePath, installedAt: '2026-12-12T00:00:00.000Z' },
    }));
  }

  it('gives a new conversation the timeline from the hook when there is no rule', async () => {
    expect(copies(await hook('sessionStart'))).toBe(1);
    expect(copies(await hook('sessionStart', { conversation: 'conversation-2' }))).toBe(1);
  });

  it('gives it once when user, project and Claude plugin hooks all run together', async () => {
    const outputs = await Promise.all([
      hook('sessionStart'), hook('sessionStart'), hook('SessionStart', { claudePlugin: true }),
    ]);
    expect(copies(...outputs)).toBe(1);
  });

  it('counts the Claude plugin Cursor loads as that one delivery', async () => {
    expect(copies(await hook('SessionStart', { claudePlugin: true }))).toBe(1);
    expect(copies(await hook('sessionStart'))).toBe(0);
  });

  it('gives it once to an older install whose context hook runs on every prompt', async () => {
    const outputs = [await hook('beforeSubmitPrompt'), await hook('beforeSubmitPrompt'), await hook('beforeSubmitPrompt')];
    expect(copies(outputs[0])).toBe(1);
    expect(copies(...outputs)).toBe(1);
  });

  it('leaves the timeline to the rule when the rule holds it', async () => {
    registerRule();
    writeContextFile(checkout, TIMELINE);
    expect(copies(await hook('sessionStart'), rule())).toBe(1);
  });

  it('delivers it when the rule is still waiting, missing or not refreshed for this checkout', async () => {
    registerRule();
    expect(copies(await hook('sessionStart', { conversation: 'missing' }))).toBe(1);
    writeContextFile(checkout, CURSOR_CONTEXT_PENDING);
    expect(copies(await hook('sessionStart', { conversation: 'waiting' }), rule())).toBe(1);
    const other = join(root, 'other-checkout');
    mkdirSync(other);
    registerRule(other);
    writeContextFile(checkout, 'An old copy nothing refreshes');
    expect(copies(await hook('sessionStart', { conversation: 'elsewhere' }), rule())).toBe(1);
  });

  it('lets the next hook deliver it when the worker could not answer the first', async () => {
    workerAnswers = false;
    expect(copies(await hook('beforeSubmitPrompt'))).toBe(0);
    workerAnswers = true;
    expect(copies(await hook('beforeSubmitPrompt'))).toBe(1);
  });
});
