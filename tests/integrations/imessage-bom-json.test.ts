import { afterAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from '../../src/shared/paths.js';
import { runImessageCommand, readConfig } from '../../src/npx-cli/commands/imessage.js';

const observerDir = join(DATA_DIR, 'imessage-observer');

afterAll(() => {
  rmSync(observerDir, { recursive: true, force: true });
});

beforeEach(() => {
  rmSync(observerDir, { recursive: true, force: true });
  mkdirSync(observerDir, { recursive: true });
});

describe('iMessage CLI JSON reads tolerate a UTF-8 BOM', () => {
  it('reads a BOM-prefixed config.json', () => {
    writeFileSync(join(observerDir, 'config.json'), '\uFEFF' + JSON.stringify({
      token: 'test-token-value', lineNumbers: ['+15550001234'],
    }));
    expect(readConfig()).toMatchObject({
      token: 'test-token-value', lineNumbers: ['+15550001234'],
    });
  });

  it('names a config.json that is not valid JSON instead of treating it as no setup', async () => {
    const path = join(observerDir, 'config.json');
    writeFileSync(path, '{ "onlyChats": ["chat-1"], }');
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await runImessageCommand('observe', [])).toBe(1);
      expect(error.mock.calls.flat().join('\n')).toContain(path);
      // Setup writes this file back, so reading it as empty would drop onlyChats.
      expect(await runImessageCommand('setup', ['--address', 'localhost:1', '--token', 'fake-' + 'token'])).toBe(1);
      expect(readFileSync(path, 'utf8')).toContain('onlyChats');
    } finally {
      error.mockRestore();
    }
  });

  it('lists chats from a BOM-prefixed chats.json', async () => {
    writeFileSync(join(observerDir, 'chats.json'), '\uFEFF' + JSON.stringify({
      chats: { 'g1': { project: 'proj-a', name: 'Team Chat' } },
    }));
    const log = spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await runImessageCommand('chats', [])).toBe(0);
      expect(log.mock.calls.flat().join('\n')).toContain('Team Chat');
    } finally {
      log.mockRestore();
    }
  });

  it('merges new contacts into a BOM-prefixed contacts.json instead of wiping it', () => {
    const childDataDir = mkdtempSync(join(tmpdir(), 'imessage-bom-child-'));
    const childObserverDir = join(childDataDir, 'imessage-observer');
    const contactsFile = join(childObserverDir, 'contacts.json');
    try {
      mkdirSync(childObserverDir, { recursive: true });
      writeFileSync(contactsFile, '\uFEFF' + JSON.stringify({ 'old@example.com': 'Old Name' }));
      const command = fileURLToPath(new URL('../fixtures/imessage/contacts-command.ts', import.meta.url));
      const result = spawnSync(process.execPath, [command, '--json'], {
        env: { ...process.env, CLAUDE_MEM_DATA_DIR: childDataDir },
        input: JSON.stringify({ 'new@example.com': 'New Name' }), encoding: 'utf8', timeout: 10_000,
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(readFileSync(contactsFile, 'utf8'))).toEqual({
        'old@example.com': 'Old Name',
        'new@example.com': 'New Name',
      });
    } finally {
      rmSync(childDataDir, { recursive: true, force: true });
    }
  });
});
