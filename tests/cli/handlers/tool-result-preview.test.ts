import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { claudeCodeAdapter } from '../../../src/cli/adapters/claude-code.js';
import { buildToolResultPreview, TOOL_RESULT_PREVIEW_CHARACTER_LIMIT } from '../../../src/cli/tool-result-preview.js';
import * as realHookSettings from '../../../src/shared/hook-settings.js';

const realHookSettingsSnapshot = { ...realHookSettings };
let mockSettings: Record<string, string> = {};
mock.module('../../../src/shared/hook-settings.js', () => ({ ...realHookSettingsSnapshot, loadFromFileOnce: () => mockSettings }));
afterAll(() => { mock.module('../../../src/shared/hook-settings.js', () => realHookSettingsSnapshot); });

const FAILURE_LINE = 'reconciliation mismatch: expected total 100 but found 99';
const importLog = (middle: string[], lineCount = 1_000) => [
  'Import completed.',
  ...Array.from({ length: lineCount }, (_, i) => `progress ${i}: imported batch ${i} successfully`),
  ...middle,
  ...Array.from({ length: lineCount }, (_, i) => `cleanup ${i}: no changes`),
  'Summary: 1000 rows processed',
].join('\n') + '\n';

let configDir: string;
let savedConfigDir: string | undefined;
beforeEach(() => {
  savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
  configDir = mkdtempSync(join(tmpdir(), 'claude-mem-preview-'));
  process.env.CLAUDE_CONFIG_DIR = configDir;
  mockSettings = { CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED: 'true' };
});
afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  rmSync(configDir, { recursive: true, force: true });
});

/** A Bash result as Claude Code 2.1.346 sends it once it saved the output to a file. */
function savedResult(text: string): { path: string; response: Record<string, unknown> } {
  const directory = join(configDir, 'projects', '-repo', 'session-1', 'tool-results');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'b1.txt');
  writeFileSync(path, text);
  return {
    path,
    response: {
      stdout: text.slice(0, 30_000), stderr: 'Shell cwd was reset to /repo', interrupted: false, isImage: false, noOutputExpected: false,
      persistedOutputPath: path, persistedOutputSize: Buffer.byteLength(text),
    },
  };
}
async function runHook(toolResponse: unknown, over: Record<string, unknown> = {}, platform = 'claude-code') {
  const { getEventHandler } = await import('../../../src/cli/handlers/index.js');
  const input = claudeCodeAdapter.normalizeInput({
    session_id: 'session-1', cwd: configDir, hook_event_name: 'PostToolUse', tool_name: 'Bash',
    tool_input: { command: 'npm run import' }, tool_response: toolResponse, tool_use_id: 'toolu_1', ...over,
  });
  input.platform = platform;
  const output = claudeCodeAdapter.formatOutput(await getEventHandler('tool-result-preview').execute(input));
  return (output as { hookSpecificOutput?: { updatedToolOutput?: Record<string, unknown> } }).hookSpecificOutput?.updatedToolOutput;
}

describe('Bash result preview hook', () => {
  it('shows a failure from the middle of a saved result and names the whole file', async () => {
    const text = importLog([FAILURE_LINE]);
    const { path, response } = savedResult(text);
    const updated = await runHook(response);
    const preview = String(updated?.stdout);

    expect(preview).toContain(FAILURE_LINE);
    const namedPath = preview.match(/bytes: (.+?) - read it/)![1];
    expect(namedPath).toEndWith(path.slice(path.indexOf('projects')));
    expect(readFileSync(namedPath, 'utf8')).toBe(text);
    // Claude Code cuts a result that still has these to its own 2,000 characters.
    expect(updated).not.toHaveProperty('persistedOutputPath');
    expect(updated).not.toHaveProperty('persistedOutputSize');
    expect(updated).toMatchObject({ stderr: 'Shell cwd was reset to /repo', interrupted: false, isImage: false });
  });

  it('counts a colored compiler warning and ignores failure words in passing test names', async () => {
    const warning = 'cart.c:2:7: \x1b[01;35m\x1b[Kwarning: \x1b[m\x1b[Kunused variable';
    const { response } = savedResult(importLog([
      '\x1b[32m✔ handles invalid input\x1b[0m',
      'test_failure \x1b[32mPASSED\x1b[0m [100%]',
      'loaded src/\x1b[33mwarning\x1b[0m.ts',
      warning,
    ]));
    const preview = String((await runHook(response))?.stdout);
    expect(preview).toContain('0 of 0 lines that read like failures and 1 of 1 warnings');
    expect(preview).toContain(warning);
  });

  it('leaves a result alone when it cannot be read back in full', async () => {
    const text = importLog([FAILURE_LINE]);
    const { path, response } = savedResult(text);
    // Not saved by Claude Code, whatever its size.
    expect(await runHook({ stdout: text, stderr: '' })).toBeUndefined();
    // Claude Code stopped saving before the end.
    expect(await runHook({ ...response, persistedOutputSize: Buffer.byteLength(text) + 1 })).toBeUndefined();
    const elsewhere = join(configDir, 'notes.txt');
    writeFileSync(elsewhere, text);
    expect(await runHook({ ...response, persistedOutputPath: elsewhere })).toBeUndefined();
    rmSync(path);
    expect(await runHook(response)).toBeUndefined();
  });

  it('does nothing unless the setting is exactly true', async () => {
    const { response } = savedResult(importLog([FAILURE_LINE]));
    for (const value of [undefined, 'false', '', 'TRUE', '1']) {
      mockSettings = value === undefined ? {} : { CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED: value };
      expect(await runHook(response)).toBeUndefined();
    }
  });

  it('runs the exclusions and private text first', async () => {
    const { response } = savedResult(importLog([FAILURE_LINE]));
    const on = mockSettings;
    for (const exclusion of [{ CLAUDE_MEM_SKIP_TOOLS: 'Bash' }, { CLAUDE_MEM_OBSERVER_ENABLED: 'false' }] as Array<Record<string, string>>) {
      mockSettings = { ...on, ...exclusion };
      expect(await runHook(response)).toBeUndefined();
    }
    mockSettings = on;
    expect(await runHook(savedResult(importLog([FAILURE_LINE, '<private>the secret</private>'])).response)).toBeUndefined();
  });

  it('touches no other tool and no other host', async () => {
    const { response } = savedResult(importLog([FAILURE_LINE]));
    expect(await runHook(response, { tool_name: 'Read' })).toBeUndefined();
    expect(await runHook(response, {}, 'codex')).toBeUndefined();
  });
});

describe('buildToolResultPreview', () => {
  const build = (fullOutput: string) => buildToolResultPreview({ fullOutput, fullOutputPath: '/saved/b1.txt' });

  it('says how much is missing and marks every gap with its line numbers', () => {
    const text = importLog([FAILURE_LINE]);
    const lines = text.trimEnd().split('\n');
    const preview = build(text);
    expect(preview).toContain(`of ${lines.length} lines of this Bash result, with 1 of 1 lines that read like failures and 0 of 0 warnings.`);

    const body = preview.split('\n').slice(2);
    const covered: number[] = [];
    for (const row of body) {
      const gap = row.match(/^\[lines? (\d+)(?:-(\d+))? left out\]$/);
      if (gap) for (let line = Number(gap[1]); line <= Number(gap[2] ?? gap[1]); line++) covered.push(line);
      else { covered.push(covered.length + 1); expect(row).toBe(lines[covered.length - 1]); }
    }
    expect(covered).toEqual(lines.map((_, index) => index + 1));
    expect(Number(preview.match(/preview: (\d+) of/)![1])).toBe(body.filter(row => !row.startsWith('[line')).length);
  });

  it('never grows past the limit, and counts the failures it leaves out', () => {
    for (const failureCount of [0, 1, 40, 500]) {
      const failures = Array.from({ length: failureCount }, (_, i) => `✗ page ${i} of the catalog: expected ${i} rows but got none`);
      const preview = build(importLog(failures));
      expect(preview.length).toBeLessThanOrEqual(TOOL_RESULT_PREVIEW_CHARACTER_LIMIT);
      const shown = preview.split('\n').filter(line => line.startsWith('✗')).length;
      expect(preview).toContain(`with ${shown} of ${failureCount} lines that read like failures`);
    }
  });

  it('does not let warnings or recovered errors crowd out the failure that matters', () => {
    const failure = `AssertionError: ${'the totals of the two reports are different '.repeat(5)}`;
    const warnings = Array.from({ length: 400 }, (_, i) => `warning: module ${i} uses a deprecated field`);
    expect(build(importLog([...warnings, failure, ...warnings]))).toContain(failure);
    const recovered = Array.from({ length: 400 }, (_, i) => `ERROR connection to shard ${i} timed out, retrying`);
    expect(build(importLog([...recovered, FAILURE_LINE, ...recovered]))).toContain(FAILURE_LINE);
    // In words no rule knows.
    expect(build(importLog([...warnings, 'row 4812 kept its old price', ...warnings]))).toContain('row 4812 kept its old price');
  });

  it('cuts a long line around what matched and says how much is gone', () => {
    const line = `${'a '.repeat(2_000)}error: the price column is empty ${'b '.repeat(2_000)}`;
    const preview = build(importLog([line]));
    expect(preview).toContain('error: the price column is empty');
    expect(preview).toMatch(/\[\d+ characters left out\] +a .* b +\[\d+ characters left out\]/);
  });

  it('cuts a colored line around the match in the original text', () => {
    const warning = 'wa\x1b[33mrning\x1b[0m: unused variable';
    const line = '\x1b[2m.\x1b[0m '.repeat(100) + warning + ' more'.repeat(100);
    const preview = build(importLog([line]));
    expect(preview).toContain('1 of 1 warnings');
    expect(preview).toContain(warning);
  });

  it('does not count a clean report, a passing check or a file name as a failure', () => {
    for (const line of [
      'Found 0 errors in 12 files', '0 failed, 12 passed', 'no warnings', 'errors: 0', 'exit code 0', '{"errors": [], "failed": false}',
      '✓ shows the timeout error', 'test reports_failure ... ok', 'tests/test_errors.py::test_failure PASSED [ 50%]', 'compiled src/errors/failure.ts',
    ]) expect(build(importLog([line])), line).toContain('0 of 0 lines that read like failures and 0 of 0 warnings');
    for (const line of [
      'Found 10 errors in 12 files', '1 failed, 12 passed', 'exit code 1', 'exited with status 137', 'src/a.ts(1,2): error TS2322: wrong type',
      '(fail) cart > adds up', 'NullPointerException at Cart.java', 'open /srv/prices.csv: permission denied',
    ]) expect(build(importLog([line])), line).toContain('1 of 1 lines that read like failures');
  });
});
