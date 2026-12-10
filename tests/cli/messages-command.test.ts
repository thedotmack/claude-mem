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
  'In-session messages are off by default (CLAUDE_MEM_MESSAGES).',
  '  status                    Show whether they are enabled and which were dispatched locally',
  '  enable                    Turn them on (writes CLAUDE_MEM_MESSAGES=on to settings.json)',
  '  disable                   Turn them off (writes CLAUDE_MEM_MESSAGES=off to settings.json)',
  '  acknowledge <message-id>  Record a local acknowledgment for a dispatched message',
].join('\n');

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

it('enables, disables and reports in-session messages through settings.json (#6517)', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'cmem-message-toggle-'));
  const previousDir = process.env.CLAUDE_MEM_DATA_DIR;
  const previousMessagesEnv = process.env.CLAUDE_MEM_MESSAGES;
  const settingsPath = join(dataDir, 'settings.json');
  const stdout = spyOn(process.stdout, 'write').mockImplementation(() => true);
  const stderr = spyOn(process.stderr, 'write').mockImplementation(() => true);
  process.env.CLAUDE_MEM_DATA_DIR = dataDir;
  delete process.env.CLAUDE_MEM_MESSAGES;
  try {
    expect(runMessagesCommand(['status', 'extra'])).toBe(1);
    expect(stderr).toHaveBeenLastCalledWith(usage + '\n');
    expect(runMessagesCommand(['status'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith('In-session messages: disabled (CLAUDE_MEM_MESSAGES=off, from default)\n');
    expect(existsSync(settingsPath)).toBe(false);

    expect(runMessagesCommand(['enable', 'extra'])).toBe(1);
    expect(stderr).toHaveBeenLastCalledWith(usage + '\n');
    expect(runMessagesCommand(['enable'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`In-session messages are now enabled (${settingsPath}).\n`);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).CLAUDE_MEM_MESSAGES).toBe('on');
    expect(runMessagesCommand(['status'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`In-session messages: enabled (CLAUDE_MEM_MESSAGES=on, from ${settingsPath})\n`);

    expect(dispatchClaudeMemMessage(id, dataDir)).toBe(true);
    expect(runMessagesCommand(['status'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`In-session messages: enabled (CLAUDE_MEM_MESSAGES=on, from ${settingsPath})\nDispatched: ${id}\n`);

    expect(runMessagesCommand(['disable'])).toBe(0);
    expect(JSON.parse(readFileSync(settingsPath, 'utf8')).CLAUDE_MEM_MESSAGES).toBe('off');
    expect(runMessagesCommand(['status'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`In-session messages: disabled (CLAUDE_MEM_MESSAGES=off, from ${settingsPath})\nDispatched: ${id}\n`);

    // The environment overrides the file, the same precedence the hook reads.
    process.env.CLAUDE_MEM_MESSAGES = 'on';
    expect(runMessagesCommand(['status'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`In-session messages: enabled (CLAUDE_MEM_MESSAGES=on, from environment)\nDispatched: ${id}\n`);
    delete process.env.CLAUDE_MEM_MESSAGES;

    writeFileSync(settingsPath, '{not json');
    expect(runMessagesCommand(['status'])).toBe(0);
    expect(stdout).toHaveBeenLastCalledWith(`In-session messages: disabled (CLAUDE_MEM_MESSAGES=off, from default (unreadable ${settingsPath}))\nDispatched: ${id}\n`);
    expect(runMessagesCommand(['enable'])).toBe(1);
    const lastError = String(stderr.mock.calls[stderr.mock.calls.length - 1]?.[0]);
    expect(lastError).toContain('Could not update');
    expect(lastError).toContain(settingsPath);
  } finally {
    if (previousDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = previousDir;
    if (previousMessagesEnv === undefined) delete process.env.CLAUDE_MEM_MESSAGES;
    else process.env.CLAUDE_MEM_MESSAGES = previousMessagesEnv;
    stdout.mockRestore();
    stderr.mockRestore();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
