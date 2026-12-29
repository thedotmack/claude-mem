/**
 * Endless Mode in a real Claude Code session: the shipped hooks module, a
 * stand-in model and a stand-in worker, all on this computer. It holds what
 * the mod's own checks cannot: that Claude Code lets the mod answer the
 * compaction it asks for (issue #8349: it did not, and wrote a summary).
 *
 * Runs where CI installs a Claude Code with mods
 * (CLAUDE_MEM_TEST_HOOKS_MODULE_ENGINE=1).
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationText, startClaudeCodeSession, type ClaudeCodeSession, type ModelRequest } from '../helpers/claude-code-session.js';
import { buildHooksModulePlugin } from '../helpers/hooks-module-plugin.js';

const SUMMARY_REQUEST = /create a detailed summary|summary of the conversation/i;
const ROW = '#12 3:04p the marker command ran';

/** The first look for observations comes 3 seconds after a turn. */
const PAST_THE_FIRST_LOOK_MS = 6_000;

const holdsTools = (request: ModelRequest) => (request.tools?.length ?? 0) > 0;
const promptRequest = (session: ClaudeCodeSession, prompt: string) =>
  session.requests.find(request => holdsTools(request) && conversationText(request).includes(prompt));
const isSummaryRequest = (request: ModelRequest) => SUMMARY_REQUEST.test(JSON.stringify(request.messages.at(-1)));

describe.skipIf(process.env.CLAUDE_MEM_TEST_HOOKS_MODULE_ENGINE !== '1')('Endless Mode in a Claude Code session', () => {
  const plugin = mkdtempSync(join(tmpdir(), 'endless-mode-session-plugin-'));
  let worker: ReturnType<typeof Bun.serve>;
  let session: ClaudeCodeSession;

  beforeAll(async () => {
    await buildHooksModulePlugin(plugin);
    worker = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        const { toolUseIds } = await request.json() as { toolUseIds: string[] };
        return Response.json({ captured: toolUseIds, observations: toolUseIds.map(toolUseId => ({ toolUseId, observationId: 12, row: ROW })) });
      },
    });
    session = await startClaudeCodeSession({
      claudeBinary: 'claude',
      pluginDirectory: plugin,
      env: { CLAUDE_MEM_ENDLESS_MODE_ENABLED: 'true', CLAUDE_MEM_WORKER_PORT: String(worker.port) },
      answer: request => {
        if (isSummaryRequest(request)) return { text: '<summary>A SUMMARY BY THE MODEL</summary>' };
        const text = conversationText(request);
        return holdsTools(request) && text.includes('FIRST PROMPT') && !text.includes('MARKER_RESULT') && !text.includes(ROW)
          ? { toolUseId: 'toolu_marker', command: 'sleep 3; echo MARKER_RESULT' }
          : { text: 'WORDS OF THE MODEL.' };
      },
    });
  }, 60_000);

  afterAll(async () => {
    await session?.close();
    worker?.stop(true);
    rmSync(plugin, { recursive: true, force: true });
  }, 30_000);

  it('folds observed tool work into its timeline row, and no model writes a summary', async () => {
    await session.waitFor('its prompt', () => /❯|for shortcuts/.test(session.screen()));
    await Bun.sleep(1_500);
    await session.submit('FIRST PROMPT, run the marker command');
    await session.waitFor('the command', () => session.requests.some(request => holdsTools(request) && conversationText(request).includes('FIRST PROMPT')));
    await Bun.sleep(1_000);
    await session.submit('TYPED WHILE CLAUDE WORKED');
    await session.waitFor('the end of the first turn', () => promptRequest(session, 'toolu_marker') !== undefined);
    // A fold that went to the summarizer ends in a warning instead.
    await session.waitFor('its fold', () => /Endless Mode (?:folded|is off)/.test(session.debugLog()));

    await session.submit('SECOND PROMPT');
    await session.waitFor('the second turn', () => promptRequest(session, 'SECOND PROMPT') !== undefined);
    const second = conversationText(promptRequest(session, 'SECOND PROMPT')!);
    expect(second).not.toContain('A SUMMARY BY THE MODEL');
    expect(second).toContain('FIRST PROMPT, run the marker command');
    expect(second).toContain('WORDS OF THE MODEL.');
    expect(second).toContain('TYPED WHILE CLAUDE WORKED');
    expect(second).toContain(ROW);
    expect(second).not.toContain('toolu_marker');
    expect(session.requests.filter(isSummaryRequest)).toEqual([]);
  }, 120_000);

  it('asks for no compaction after a turn with no tool work', async () => {
    await Bun.sleep(PAST_THE_FIRST_LOOK_MS);
    await session.submit('THIRD PROMPT');
    await session.waitFor('the third turn', () => promptRequest(session, 'THIRD PROMPT') !== undefined);
    expect(conversationText(promptRequest(session, 'THIRD PROMPT')!).split('<command-name>/compact').length - 1).toBe(1);
  }, 60_000);

  it('leaves the person\'s own /compact to Claude Code', async () => {
    await Bun.sleep(1_500);
    await session.submit('/compact');
    await session.waitFor('a summary by the model', () => session.requests.some(isSummaryRequest));
    expect(session.requests.filter(isSummaryRequest)).toHaveLength(1);
  }, 60_000);
});
