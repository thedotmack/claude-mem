import { expect, it, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMessagesCommand } from '../../src/cli/messages-command.js';
import { dispatchClaudeMemMessage } from '../../src/shared/claude-mem-messages.js';

const id = 'holiday-cloud-sync-2026';
const usage = [
  'Usage: claude-mem messages <command>',
  '',
  'The "Messages from Claude-Mem" note is on by default.',
  '  status                    Show whether it is on and which messages were dispatched locally',
  '  enable                    Turn it on (writes CLAUDE_MEM_WELCOME_HINT_ENABLED=true to settings.json)',
  '  disable                   Turn it off (writes CLAUDE_MEM_WELCOME_HINT_ENABLED=false to settings.json)',
  '  acknowledge <message-id>  Record a local acknowledgment for a dispatched message',
  '',
  'CLAUDE_MEM_WELCOME_HINT_ENABLED also controls the first-run welcome hint.',
].join('\n');
const sharedNote = 'CLAUDE_MEM_WELCOME_HINT_ENABLED also controls the first-run welcome hint.';

it('records only a dispatched message, preserving the first receipt on retry', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'cmem-message-cli-'));
  const previousDir = process.env.CLAUDE_MEM_DATA_DIR;
  const receiptPath = join(dataDir, 'messages-from-claude-mem', id + '.acknowledged.json');
  const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
  const stderr = spyOn(process.stderr, 'write').mockImplementation(() => true);
  process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  try {
    expect(runMessagesCommand(['acknowledge', '../not-a-message'])).toBe(1);
    expect(stderr).toHaveBeenLastCalledWith('Unknown Claude-Mem message.\n');
    expect(runMessagesCommand(['acknowledge', id])).toBe(1);
    expect(stderr).toHaveBeenLastCalledWith('This Claude-Mem message has not been dispatched on this installation.\n');
    expect(stdout).not.toHaveBeenCalled();
    expect(existsSync(receiptPath)).toBe(false);

    expect(dispatchClaudeMemMessage(id, dataDir)).toBe(true);
    expect(runMessagesCommand(['acknowledge', id, 'extra'])).toBe(1);
    expect(stderr).toHaveBeenLastCalledWith(usage + '\n');
    expect(existsSync(receiptPath)).toBe(false);
    expect(runMessagesCommand(['acknowledge', id])).toBe(0);
    expect(stdout).toHaveBeenCalledWith(`Acknowledged Claude-Mem message ${id}.\n`);
    const saved = readFileSync(receiptPath, 'utf8');
    const receipt = JSON.parse(saved);
    expect(receipt.id).toBe(id);
    expect(Number.isFinite(Date.parse(receipt.acknowledgedAt))).toBe(true);
    expect(runMessagesCommand(['acknowledge', id])).toBe(0);
    expect(readFileSync(receiptPath, 'utf8')).toBe(saved);
    expect(runMessagesCommand(['--help'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(usage + '\n');

    const invalidDir = join(dataDir, 'file-instead-of-directory');
    writeFileSync(invalidDir, '');
    process.env.CLAUDE_MEM_DATA_DIR = invalidDir;
    stdout.mockClear();
    expect(runMessagesCommand(['acknowledge', id])).toBe(1);
    expect(stderr).toHaveBeenLastCalledWith('Could not record the acknowledgment on this installation.\n');
    expect(stdout).not.toHaveBeenCalled();
  } finally {
    if (previousDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = previousDir;
    stdout.mockRestore();
    stderr.mockRestore();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it('turns the Messages from Claude-Mem note off and on through the existing opt-out (#6517)', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'cmem-message-toggle-'));
  const previousDir = process.env.CLAUDE_MEM_DATA_DIR;
  const previousEnv = process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED;
  const settingsPath = join(dataDir, 'settings.json');
  const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
  const stderr = spyOn(process.stderr, 'write').mockImplementation(() => true);
  process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  delete process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED;
  try {
    expect(runMessagesCommand(['status', 'extra'])).toBe(1);
    expect(stderr).toHaveBeenLastCalledWith(usage + '\n');
    // On by default: the CLI never defaults the note off.
    expect(runMessagesCommand(['status'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`Messages from Claude-Mem: enabled (CLAUDE_MEM_WELCOME_HINT_ENABLED=true, from default)\n${sharedNote}\n`);
    expect(existsSync(settingsPath)).toBe(false);

    expect(runMessagesCommand(['disable', 'extra'])).toBe(1);
    expect(stderr).toHaveBeenLastCalledWith(usage + '\n');
    expect(runMessagesCommand(['disable'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`Messages from Claude-Mem are now disabled (${settingsPath}). ${sharedNote}\n`);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).CLAUDE_MEM_WELCOME_HINT_ENABLED).toBe('false');
    expect(runMessagesCommand(['status'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`Messages from Claude-Mem: disabled (CLAUDE_MEM_WELCOME_HINT_ENABLED=false, from ${settingsPath})\n${sharedNote}\n`);

    expect(dispatchClaudeMemMessage(id, dataDir)).toBe(true);
    expect(runMessagesCommand(['enable'])).toBe(0);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).CLAUDE_MEM_WELCOME_HINT_ENABLED).toBe('true');
    expect(runMessagesCommand(['status'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`Messages from Claude-Mem: enabled (CLAUDE_MEM_WELCOME_HINT_ENABLED=true, from ${settingsPath})\n${sharedNote}\nDispatched: ${id}\n`);

    // The environment overrides the file, the same precedence the hook reads.
    process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED = 'false';
    expect(runMessagesCommand(['status'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`Messages from Claude-Mem: disabled (CLAUDE_MEM_WELCOME_HINT_ENABLED=false, from environment)\n${sharedNote}\nDispatched: ${id}\n`);
    delete process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED;

    writeFileSync(settingsPath, '{not json');
    expect(runMessagesCommand(['status'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`Messages from Claude-Mem: enabled (CLAUDE_MEM_WELCOME_HINT_ENABLED=true, from default (unreadable ${settingsPath}))\n${sharedNote}\nDispatched: ${id}\n`);
    expect(runMessagesCommand(['disable'])).toBe(1);
    const lastError = String(stderr.mock.calls[stderr.mock.calls.length - 1]?.[0]);
    expect(lastError).toContain('Could not update');
    expect(lastError).toContain(settingsPath);
  } finally {
    if (previousDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = previousDir;
    if (previousEnv === undefined) delete process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED;
    else process.env.CLAUDE_MEM_WELCOME_HINT_ENABLED = previousEnv;
    stdout.mockRestore();
    stderr.mockRestore();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
