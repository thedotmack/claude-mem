import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import * as prompts from '@clack/prompts';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTelemetryCommand } from '../../src/npx-cli/commands/telemetry.js';
import { getTelemetryConfigPath, loadTelemetryConfig, recordTelemetryDecision } from '../../src/services/telemetry/consent.js';

const ENV_KEYS = ['CLAUDE_MEM_DATA_DIR', 'CLAUDE_MEM_TELEMETRY', 'DO_NOT_TRACK'] as const;
const originalEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
const originalIsTTY = process.stdin.isTTY;
let directory: string;
let spies: Array<{ mockRestore(): void }>;
let cancelled: string[];
let logged: string[];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'telemetry-command-'));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.CLAUDE_MEM_DATA_DIR = directory;
  process.stdin.isTTY = true;
  cancelled = [];
  logged = [];
  spies = [
    spyOn(prompts, 'intro').mockImplementation(() => {}),
    spyOn(prompts, 'note').mockImplementation(() => {}),
    spyOn(prompts, 'cancel').mockImplementation(message => { cancelled.push(String(message)); }),
    spyOn(prompts, 'confirm').mockResolvedValue(false),
    spyOn(console, 'log').mockImplementation(message => { logged.push(String(message)); }),
  ];
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
  process.stdin.isTTY = originalIsTTY;
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  rmSync(directory, { recursive: true, force: true });
});

it('declining enable says telemetry is still on when no opt-out is recorded', async () => {
  await runTelemetryCommand(['enable']);
  expect(existsSync(getTelemetryConfigPath())).toBe(false);
  expect(cancelled).toHaveLength(1);
  expect(cancelled[0]).toContain('still ON');
  expect(cancelled[0]).toContain('npx claude-mem telemetry disable');
});

it('declining enable says telemetry remains disabled after an opt-out', async () => {
  recordTelemetryDecision(false);
  await runTelemetryCommand(['enable']);
  expect(cancelled).toEqual(['Telemetry remains disabled. Nothing was written.']);
});

it('disable says when CLAUDE_MEM_TELEMETRY keeps telemetry on', async () => {
  process.env.CLAUDE_MEM_TELEMETRY = '1';
  await runTelemetryCommand(['disable']);
  expect(loadTelemetryConfig()?.enabled).toBe(false);
  expect(logged.join('\n')).toContain('still ON');
  expect(logged.join('\n')).toContain('CLAUDE_MEM_TELEMETRY environment variable');
  expect(logged.join('\n')).not.toContain('Telemetry disabled.');
});

it('disable confirms when nothing overrides the opt-out', async () => {
  await runTelemetryCommand(['disable']);
  expect(logged.join('\n')).toContain('Telemetry disabled.');
});
