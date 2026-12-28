import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { summarizeHandler } from '../../../src/cli/handlers/summarize.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import * as hookSettings from '../../../src/shared/hook-settings.js';
import * as worker from '../../../src/shared/worker-utils.js';
import { HookSpool } from '../../../src/shared/hook-spool.js';
import { WORKER_JSON_BODY_LIMIT_BYTES } from '../../../src/shared/worker-http-limits.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../../helpers/temp-hook-spool.js';

let temp: ReturnType<typeof useTempHookSpoolDataDir>;
let spies: ReturnType<typeof spyOn>[];
let settings: ReturnType<typeof SettingsDefaultsManager.getAllDefaults>;
let url: string;
let transcriptPath: string;
beforeEach(() => {
  temp = useTempHookSpoolDataDir();
  settings = SettingsDefaultsManager.getAllDefaults();
  url = 'http://127.0.0.1:37777';
  spies = [
    spyOn(hookSettings, 'loadFromFileOnce').mockImplementation(() => settings),
    spyOn(worker, 'getWorkerHost').mockImplementation(() => new URL(url).hostname),
    spyOn(worker, 'getWorkerBaseUrl').mockImplementation(() => url),
  ];
  transcriptPath = join(temp.dataDir, 'session.jsonl');
});

afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  temp.restore();
});

const row = (type: string, content: unknown) => JSON.stringify({ type, sessionId: 'one', message: { role: type, content } });

describe('Stop without a final reply from the host', () => {
  for (const platform of ['claude-code', 'cursor']) {
    it(`does not send the previous answer for a tool-only ${platform} turn`, async () => {
      const entry = (role: string, content: unknown) => platform === 'cursor'
        ? JSON.stringify({ role, message: { content } })
        : row(role, content);
      writeFileSync(transcriptPath, [
        entry('user', 'Test login'),
        entry('assistant', [{ type: 'text', text: 'Login tests passed.' }]),
        entry('user', [{ type: 'text', text: 'Now test checkout' }]),
        entry('assistant', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'bun test checkout' } }]),
        entry('user', [{ type: 'tool_result', tool_use_id: 't1', content: '1 failed' }]),
      ].join('\n'));
      await summarizeHandler.execute({
        sessionId: 'one', cwd: temp.dataDir, platform, transcriptPath,
        lastAssistantMessage: platform === 'cursor' ? undefined : '',
      });
      const entries = await spooledEntries('summarize');
      expect(entries).toHaveLength(1);
      expect(entries[0].payload).toHaveProperty('lastAssistantMessage',
        '[Session ended mid-task. Last tools used: Bash(bun test checkout)]');
    });
  }

  it('skips the handoff when only the previous request has an answer', async () => {
    writeFileSync(transcriptPath, [
      row('user', 'Test login'), row('assistant', 'Login tests passed.'), row('user', 'Now test checkout'),
    ].join('\n'));
    await summarizeHandler.execute({
      sessionId: 'one', cwd: temp.dataDir, platform: 'claude-code', transcriptPath, lastAssistantMessage: ' ',
    });
    expect(await spooledEntries('summarize')).toHaveLength(0);
  });
});

async function stop(reply = 'Done.', middle = row('assistant', 'Working.')) {
  writeFileSync(transcriptPath, [row('user', 'Run tests'), middle, row('assistant', reply)].join('\n'));
  const result = await summarizeHandler.execute({
    sessionId: 'one', cwd: temp.dataDir, platform: 'claude-code', transcriptPath, lastAssistantMessage: reply,
  });
  expect(result.continue).toBe(true);
  const entries = await spooledEntries('summarize');
  expect(entries.length).toBe(1);
  const payload = entries[0].payload;
  expect(payload).toHaveProperty('lastAssistantMessage', reply);
  expect(payload).not.toHaveProperty('transcriptPath');
  return payload;
}

describe('Layer 3 archive on the live Stop handoff', () => {
  it('sends the current turn to a local worker by default and writes no spool file', async () => {
    expect(await stop()).toMatchObject({ transcriptTurn: { partial: false, events: [
      { role: 'user', text: 'Run tests' }, { role: 'assistant', text: 'Working.' }, { role: 'assistant', text: 'Done.' },
    ] } });
    expect(await new HookSpool().entries()).toHaveLength(0);
  });

  for (const [reason, overrides] of [
    ['archive disabled', { CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED: 'false' }],
    ['transcript capture disabled', { CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED: 'false' }],
    ['remote transport', { CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: 'http' }],
    ['custom worker URL', { CLAUDE_MEM_WORKER_URL: 'https://example.org' }],
  ] as const) {
    it('sends only the summary with ' + reason, async () => {
      Object.assign(settings, overrides);
      expect(await stop()).not.toHaveProperty('transcriptTurn');
    });
  }

  it('checks the actual destination even when remote spool detection is overridden', async () => {
    url = 'https://example.org';
    settings.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT = 'filesystem';
    expect(await stop()).not.toHaveProperty('transcriptTurn');
  });

  it('preserves the summary if the combined request exceeds the worker limit', async () => {
    const large = 'x'.repeat(WORKER_JSON_BODY_LIMIT_BYTES / 2);
    expect(await stop(large)).not.toHaveProperty('transcriptTurn');
  });

  it('preserves the summary if the source is malformed', async () => {
    expect(await stop('Done.', '{malformed')).not.toHaveProperty('transcriptTurn');
  });

  it('preserves the summary if a tool ID exceeds the event schema limit', async () => {
    const invalid = row('assistant', [{ type: 'tool_use', name: 'Edit', id: 'x'.repeat(513), input: {} }]);
    expect(await stop('Done.', invalid)).not.toHaveProperty('transcriptTurn');
  });
});
