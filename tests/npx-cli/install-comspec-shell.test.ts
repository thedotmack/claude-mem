import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { claudeCodeInstallCommand } from '../../src/npx-cli/commands/install.js';

describe('installClaudeCode shell', () => {
  const savedComSpec = process.env.ComSpec;

  afterEach(() => {
    if (savedComSpec === undefined) delete process.env.ComSpec;
    else process.env.ComSpec = savedComSpec;
  });

  it('Windows install command is independent of ComSpec', () => {
    if (process.platform !== 'win32') return; // Windows-only concern
    delete process.env.ComSpec;
    const withoutComSpec = claudeCodeInstallCommand(true);
    process.env.ComSpec = 'C:\\tmp\\attacker-shell.exe';
    const withComSpec = claudeCodeInstallCommand(true);
    expect(withoutComSpec).toBe(withComSpec);
    expect(withoutComSpec).toBe('powershell -ExecutionPolicy ByPass -c "irm https://claude.ai/install.ps1 | iex"');
  });

  it('POSIX install command is independent of ComSpec', () => {
    delete process.env.ComSpec;
    const withoutComSpec = claudeCodeInstallCommand(false);
    process.env.ComSpec = '/tmp/attacker-shell';
    const withComSpec = claudeCodeInstallCommand(false);
    expect(withComSpec).toBe(withoutComSpec);
    expect(withComSpec).toBe('set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash');
    expect(withComSpec).not.toContain('/tmp/attacker-shell');
  });
});
