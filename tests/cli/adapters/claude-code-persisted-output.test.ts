import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { claudeCodeAdapter } from '../../../src/cli/adapters/claude-code.js';
import { buildObservationPrompt } from '../../../src/sdk/prompts.js';
import { stripMemoryTags } from '../../../src/utils/tag-stripping.js';

// Claude Code cuts a Bash result over `bashOutputMaxChars` (30,000 by default),
// writes the whole output under <config>/projects/<project>/<session>/tool-results/,
// and sends the cut stdout with persistedOutputPath and persistedOutputSize (#6282).
const HARNESS_CAP = 30_000;
const FINAL_LINE = 'Tests: 3 failed, 412 passed';
const fullOutput = `${'x'.repeat(50_000)}\n${FINAL_LINE}\n`;

let configDir: string;
let savedConfigDir: string | undefined;

beforeEach(() => {
  savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
  configDir = mkdtempSync(join(tmpdir(), 'claude-mem-persisted-output-'));
  process.env.CLAUDE_CONFIG_DIR = configDir;
});

afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  rmSync(configDir, { recursive: true, force: true });
});

function writeOutput(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'b3utdentl.txt');
  writeFileSync(file, fullOutput);
  return file;
}

function postToolUse(persistedOutputPath: string) {
  return {
    session_id: 's1',
    cwd: '/tmp',
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'npm test' },
    tool_response: {
      stdout: fullOutput.slice(0, HARNESS_CAP),
      stderr: '',
      interrupted: false,
      isImage: false,
      persistedOutputPath,
      persistedOutputSize: fullOutput.length,
    },
  };
}

describe('claudeCodeAdapter.normalizeInput — persistedOutputPath', () => {
  it('ends stdout with the end of the persisted file and marks the cut', () => {
    const file = writeOutput(join(configDir, 'projects', '-tmp', 's1', 'tool-results'));
    const stdout = (claudeCodeAdapter.normalizeInput(postToolUse(file)).toolResponse as { stdout: string }).stdout;

    expect(stdout.endsWith(`${FINAL_LINE}\n`)).toBe(true);
    const note = stdout.match(/^<harness-cut [^>]*\/>\n/)![0];
    expect(note).toContain(`original_size_bytes="${fullOutput.length}"`);
    expect(stdout.slice(note.length).startsWith('x'.repeat(1_000))).toBe(true);
    const marker = stdout.match(/\n\.\.\. <elided [^>]*reason="harness-cut" \/> \.\.\.\n/)![0];
    expect(stdout.length).toBe(HARNESS_CAP + note.length + marker.length);
    const elided = Number(marker.match(/bytes="(\d+)"/)![1]);
    expect(note).toContain(`elided_bytes="${elided}"`);
    expect(stdout.length - note.length - marker.length + elided).toBe(fullOutput.length);
  });

  it('puts the final line of the real output into the observer prompt', () => {
    const file = writeOutput(join(configDir, 'projects', '-tmp', 's1', 'tool-results'));
    const input = claudeCodeAdapter.normalizeInput(postToolUse(file));
    const prompt = buildObservationPrompt({
      id: 1,
      tool_name: 'Bash',
      tool_input: JSON.stringify(input.toolInput),
      tool_output: JSON.stringify(input.toolResponse),
      created_at_epoch: Date.now(),
    });

    expect(prompt).toContain(FINAL_LINE);
    // The prompt drops the middle of the field, where the cut point is; the note on the cut survives at its head.
    expect(prompt).toContain(`original_size_bytes=\\"${fullOutput.length}\\"`);
    expect(prompt).toContain('<harness-cut ');
  });

  it('ignores a path outside Claude Code tool-results', () => {
    const file = writeOutput(join(configDir, 'elsewhere', 'tool-results'));
    const payload = postToolUse(file);
    expect(claudeCodeAdapter.normalizeInput(payload).toolResponse).toEqual(payload.tool_response);
  });

  it('keeps the cut stdout when the file is missing', () => {
    mkdirSync(join(configDir, 'projects'), { recursive: true });
    const payload = postToolUse(join(configDir, 'projects', '-tmp', 's1', 'tool-results', 'gone.txt'));
    expect(claudeCodeAdapter.normalizeInput(payload).toolResponse).toEqual(payload.tool_response);
  });
});

// The worker strips private blocks and secrets from the response it is sent, so
// the cut made here must not part a block from its closing tag or a key from its
// BEGIN line.
describe('claudeCodeAdapter.normalizeInput — private text in a persisted output', () => {
  function normalize(output: string | Buffer, hostStdout = output.toString().slice(0, HARNESS_CAP)) {
    const dir = join(configDir, 'projects', '-tmp', 's1', 'tool-results');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'b1.txt');
    writeFileSync(file, output);
    const payload = postToolUse(file);
    Object.assign(payload.tool_response, { stdout: hostStdout, persistedOutputSize: Buffer.byteLength(output) });
    return claudeCodeAdapter.normalizeInput(payload).toolResponse as { stdout: string };
  }
  // What the worker stores and sends to the observer (ingestObservation).
  const workerText = (response: unknown) => stripMemoryTags(JSON.stringify(response));
  const privateBlock = (chars: number) => `<private>${'S'.repeat(chars)}</private>`;
  const sizes = (stdout: string) => ({
    original: Number(stdout.match(/original_size_bytes="(\d+)"/)![1]),
    elided: Number(stdout.match(/elided_bytes="(\d+)"/)![1]),
  });

  it('removes a private block that opens before the kept end', () => {
    const output = `${'a'.repeat(32_000)}${privateBlock(6_000)}${'z'.repeat(100)}\n${FINAL_LINE}\n`;
    const response = normalize(output);

    expect(workerText(response)).not.toContain('SSSSSSSS');
    expect(response.stdout.endsWith(`z\n${FINAL_LINE}`)).toBe(true);
    // The sizes describe the output without the private block.
    const cleaned = stripMemoryTags(output);
    const { original, elided } = sizes(response.stdout);
    expect(original).toBe(cleaned.length);
    const kept = response.stdout.replace(/^<harness-cut [^\n]*\n/, '').replace(/\n\.\.\. <elided [^\n]*\n/, '');
    expect(kept.length + elided).toBe(cleaned.length);
  });

  it('removes a private block whose closing tag the new cut would leave out', () => {
    const output = `${'a'.repeat(24_000)}${privateBlock(4_000)}${'z'.repeat(20_000)}`;

    expect(workerText(normalize(output))).not.toContain('SSSSSSSS');
  });

  it('returns what is left, uncut, when it fits where the host stdout did', () => {
    const output = `start\n${privateBlock(60_000)}\n${FINAL_LINE}\n`;

    expect(normalize(output).stdout).toBe(`start\n\n${FINAL_LINE}`);
  });

  it('redacts a private key whose BEGIN line falls in the cut middle', () => {
    const body = Array.from({ length: 50 }, (_, i) => `KEYBODY${String(i).padStart(2, '0')}${'Ab3/'.repeat(13)}`);
    const key = ['-----BEGIN ' + 'RSA PRIVATE KEY-----', ...body, '-----END ' + 'RSA PRIVATE KEY-----'].join('\n');
    const output = `${'log line\n'.repeat(4_000)}${key}\n${'z'.repeat(3_000)}`;

    expect(workerText(normalize(output))).not.toContain('KEYBODY');
  });

  // With nothing to remove, the head is the host's, the end is the file's own
  // last bytes and the sizes are the file's.
  it('keeps the bytes and sizes of an output with nothing private', () => {
    const output = `\n  ${'€'.repeat(40_000)}\n`; // 3 header bytes, 3 per euro sign, 1 newline
    const hostStdout = output.slice(0, HARNESS_CAP);
    const note = '<harness-cut original_size_bytes="120004" elided_bytes="39612" kept="head and end" />\n';
    const marker = '\n... <elided bytes="39612" reason="harness-cut" /> ...\n';

    expect(normalize(output).stdout).toBe(`${note}${hostStdout.slice(0, 25_200)}${marker}${'€'.repeat(1_599)}\n`);
  });

  it('counts the file bytes of an output that is not valid UTF-8', () => {
    const output = Buffer.concat([Buffer.alloc(40_000, 'x'), Buffer.from([0xff, 0xfe]), Buffer.from('\n')]);

    expect(sizes(normalize(output).stdout).original).toBe(40_003);
  });
});
