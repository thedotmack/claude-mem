import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { reportGrokBotStatus } from '../../src/npx-cli/commands/grok-bot-status.js';
import { inspectGrokBotWatches } from '../../src/services/integrations/GrokBotStatus.js';
import type { WatchTarget } from '../../src/services/transcripts/types.js';

let scratch: string;
let root: string;

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'cmem-grok-status-'));
  root = path.join(scratch, 'agent-transcripts');
});

afterEach(() => {
  rmSync(scratch, { force: true, recursive: true });
});

function watch(seat: string, project: string): WatchTarget {
  return { name: 'grok-bot', schema: 'grok-bot', path: path.join(root, seat, '*.jsonl'), project };
}

test('reports live file metadata per bot without reading contents or counting another identity checkpoint', () => {
  const directory = path.join(root, 'bot-1');
  mkdirSync(directory, { recursive: true });
  const first = path.join(directory, 'last-turn.jsonl');
  const older = path.join(directory, 'older-turn.jsonl');
  writeFileSync(first, 'this is not parsed');
  writeFileSync(older, '{}');
  writeFileSync(path.join(directory, 'unrelated.txt'), 'ignored');
  utimesSync(first, 1710000060, 1710000060);
  utimesSync(older, 1710000000, 1710000000);

  const { bots, uninspectedWatches } = inspectGrokBotWatches(
    [watch('bot-1', 'chosen'), watch('*', 'catchall')],
    { offsets: { [first]: statSync(first).size, [older]: 2 }, fileIdentities: { [older]: 'different:file' } },
  );
  expect(uninspectedWatches).toEqual([]);
  expect(bots).toEqual([{
    agentId: 'bot-1',
    directory,
    project: 'chosen',
    count: 2,
    latestWrite: new Date(1710000060000).toISOString(),
    checkpointCount: 1,
    readable: true,
  }]);
});

test('shows a missing transcript directory for a bot covered by a catch-all watch', () => {
  const { bots } = inspectGrokBotWatches([watch('*', 'catchall')], { offsets: {} }, 'new-bot');
  expect(bots).toMatchObject([{ agentId: 'new-bot', readable: false, count: 0, latestWrite: null, checkpointCount: 0 }]);
  expect(existsSync(root)).toBe(false);
});

test('a status check neither creates a missing config nor accepts a path as an agent ID', async () => {
  const config = path.join(scratch, 'missing.json');
  expect(await reportGrokBotStatus(['--config', config])).toBe(0);
  expect(existsSync(config)).toBe(false);
  expect(await reportGrokBotStatus(['--agent', '../outside'])).toBe(1);
});

test('checks only scoped stored tool metadata for the selected bot and never prints payloads', async () => {
  mkdirSync(path.join(root, 'bot-1'), { recursive: true });
  const config = path.join(scratch, 'watch.json');
  writeFileSync(config, JSON.stringify({
    version: 1,
    stateFile: path.join(scratch, 'state.json'),
    schemas: { 'grok-bot': { name: 'grok-bot', events: [] } },
    watches: [watch('bot-1', 'chosen'), watch('*', 'catchall')],
  }));
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const fetchStub = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input));
    expect(url.pathname).toBe('/api/tool-uses');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      agentId: 'bot-1', project: 'chosen', platformSource: 'grok-bot', limit: '1',
    });
    return Response.json({ toolUses: [{
      id: 42, created_at: '2026-12-09T00:00:00Z', agent_id: 'bot-1', platform_source: 'grok-bot',
      project: 'chosen', tool_input: 'test transcript content must not be printed',
    }] });
  });
  try {
    expect(await reportGrokBotStatus(['--config', config, '--agent', 'bot-1'])).toBe(0);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    const output = log.mock.calls.flat().join('\n');
    expect(output).toContain('Latest stored tool event: #42');
    expect(output).not.toContain('test transcript content must not be printed');
  } finally {
    fetchStub.mockRestore();
    log.mockRestore();
  }
});
