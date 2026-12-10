import { expect, it } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { commandRequestsHelp } from '../../src/npx-cli/help-gate.js';
import { runCloudCommand } from '../../src/npx-cli/commands/cloud.js';
import { runLoginCommand } from '../../src/npx-cli/commands/login.js';

const HELP_AWARE = new Set(['install', 'login', 'cloud']);

it('treats help on install, login, and cloud trial as help before any command runs', () => {
  expect(commandRequestsHelp('login', ['login', '--help'], HELP_AWARE)).toBe(true);
  expect(commandRequestsHelp('cloud', ['cloud', 'trial', '--help'], HELP_AWARE)).toBe(true);
  expect(commandRequestsHelp('install', ['install', '--help'], HELP_AWARE)).toBe(true);
  expect(commandRequestsHelp('install', ['install', '--yes', '--email', 'ada@example.com', '--json', '--help'], HELP_AWARE)).toBe(true);
  expect(commandRequestsHelp('install', ['install', '--yes', '--email', 'ada@example.com'], HELP_AWARE)).toBe(false);
});

it('prints login and cloud trial help without a request or a saved pairing', async () => {
  const data = mkdtempSync(join(tmpdir(), 'agent-help-'));
  const previous = process.env.CLAUDE_MEM_DATA_DIR;
  process.env.CLAUDE_MEM_DATA_DIR = data;
  let fetches = 0;
  const lines: string[] = [];
  const original = globalThis.fetch;
  const log = console.log;
  const error = console.error;
  console.log = (...values: unknown[]) => { lines.push(values.map(String).join(' ')); };
  console.error = (...values: unknown[]) => { lines.push(values.map(String).join(' ')); };
  globalThis.fetch = (async () => {
    fetches += 1;
    throw new Error('help must not use the network');
  }) as typeof fetch;
  try {
    const login = await runLoginCommand(['--help']);
    const loginWithEmail = await runLoginCommand(['--email', 'ada@example.com', '--help']);
    const trial = await runCloudCommand(['trial', '--help']);
    const cloud = await runCloudCommand(['--help']);
    const output = lines.join('\n');
    expect(login).toBe(0);
    expect(loginWithEmail).toBe(0);
    expect(trial).toBe(0);
    expect(cloud).toBe(0);
    expect(fetches).toBe(0);
    expect(output.toLowerCase()).not.toContain('code sent');
    expect(output.toLowerCase()).not.toContain('code was sent');
    expect(existsSync(join(data, 'agent-pairing.json'))).toBe(false);
  } finally {
    console.log = log;
    console.error = error;
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = previous;
    rmSync(data, { recursive: true, force: true });
  }
});
