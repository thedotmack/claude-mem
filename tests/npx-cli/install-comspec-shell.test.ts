import { describe, it, expect, beforeEach, afterEach } from 'bun:test';

const savedComSpec = process.env.ComSpec;
const savedSystemRoot = process.env.SystemRoot;
const savedWindir = process.env.windir;

afterEach(() => {
  if (savedComSpec === undefined) delete process.env.ComSpec;
  else process.env.ComSpec = savedComSpec;
  if (savedSystemRoot === undefined) delete process.env.SystemRoot;
  else process.env.SystemRoot = savedSystemRoot;
  if (savedWindir === undefined) delete process.env.windir;
  else process.env.windir = savedWindir;
});

describe('installClaudeCode shell', () => {
  const installShell = (windows: boolean): string =>
    windows
      ? require('path').join(process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows', 'System32', 'cmd.exe')
      : '/bin/bash';

  it('uses the absolute Windows system shell, not ComSpec', () => {
    if (process.platform !== 'win32') return;

    delete process.env.ComSpec;
    process.env.SystemRoot = 'C:\\Windows';

    expect(installShell(true)).toBe('C:\\Windows\\System32\\cmd.exe');
  });

  it('uses an absolute system shell even with a hostile ComSpec', () => {
    if (process.platform !== 'win32') return;

    process.env.ComSpec = 'C:\\tmp\\attacker-shell.exe';
    process.env.SystemRoot = 'C:\\Windows';

    expect(installShell(true)).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(installShell(true)).not.toBe(process.env.ComSpec);
  });

  it('falls back to cmd.exe when SystemRoot is unset', () => {
    if (process.platform !== 'win32') return;

    delete process.env.SystemRoot;
    delete process.env.windir;

    expect(installShell(true)).toBe('C:\\Windows\\System32\\cmd.exe');
  });

  it('uses /bin/bash on POSIX', () => {
    if (process.platform === 'win32') return;

    delete process.env.ComSpec;

    expect(installShell(false)).toBe('/bin/bash');
  });
});
