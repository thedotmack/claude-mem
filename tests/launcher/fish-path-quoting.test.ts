import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  ensureLocalBinOnShellPath,
  shellPathSetupMarkerComment,
  type LauncherHostEnvironment,
  type LauncherInstallLogger,
} from '../../src/launcher/install-launcher.js';

// fish reads `set -gx PATH <word> $PATH` as a list assignment, and a bare word
// is split on whitespace and expanded for `$` and `(...)`. The installer wrote
// the directory unquoted, so a home directory with a space turned into two
// bogus PATH entries and a name with fish metacharacters made the installer's
// own line run something else at every shell start. The line is quoted now:
// single quotes, because fish expands variables and command substitutions
// inside double quotes as well.
//
// The host is constructed explicitly, so this file runs on every platform, and
// scratch homes live in the worktree, never the real HOME. The expectation is
// built by the rule below rather than by the production helper, so a change to
// that rule shows up here as a failure.

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const scratchParentDirectory = path.join(projectRoot, '.scratch', 'fish-path-quoting-tests');

/** The fish literal for a directory: single quotes, with `\\` and `\'` escaped. */
function fishLiteral(directory: string): string {
  return `'${directory.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function fishPathLine(directory: string): string {
  return `set -gx PATH ${fishLiteral(directory)} $PATH`;
}

/** A scratch home, optionally with a child directory whose name needs quoting. */
function makeScratchHome(childName = ''): { parent: string; home: string } {
  const parent = mkdtempSync(path.join(scratchParentDirectory, 'home-'));
  if (childName === '') return { parent, home: parent };
  const home = path.join(parent, childName);
  mkdirSync(home, { recursive: true });
  return { parent, home };
}

function fishHost(homeDirectory: string): LauncherHostEnvironment {
  return {
    homeDirectory,
    platform: 'darwin',
    environmentVariables: { PATH: '/usr/bin:/bin', SHELL: '/usr/bin/fish' },
  };
}

function recordingLogger(): LauncherInstallLogger & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    info: (line) => lines.push(`info: ${line}`),
    success: (line) => lines.push(`success: ${line}`),
    warn: (line) => lines.push(`warn: ${line}`),
  };
}

describe('the fish PATH line the installer appends is quoted', () => {
  let parent = '';
  let home = '';

  beforeAll(() => {
    mkdirSync(scratchParentDirectory, { recursive: true });
  });

  afterEach(() => {
    if (parent) rmSync(parent, { recursive: true, force: true });
    parent = '';
    home = '';
  });

  function scratch(childName = ''): string {
    const made = makeScratchHome(childName);
    parent = made.parent;
    home = made.home;
    return home;
  }

  function appendFor(directory: string): { config: string; written: string } {
    const config = path.join(directory, '.config', 'fish', 'config.fish');
    const outcome = ensureLocalBinOnShellPath({
      purposeLabel: 'claude-mem',
      logger: recordingLogger(),
      host: fishHost(directory),
    });
    expect(outcome).toBe('rc-file-updated');
    return { config, written: readFileSync(config, 'utf-8') };
  }

  it('quotes the directory so a space cannot split one PATH entry into two', () => {
    const directory = scratch('John Doe');
    const { config, written } = appendFor(directory);

    expect(written).toBe(
      `\n${shellPathSetupMarkerComment('claude-mem')}\n${fishPathLine(path.posix.join(directory, '.local', 'bin'))}\n`,
    );
    expect(readFileSync(config, 'utf-8')).toContain(fishLiteral(`${directory}/.local/bin`));
  });

  it('quotes fish metacharacters so the line cannot run another command', () => {
    const directory = scratch('(touch pwned)');
    const { written } = appendFor(directory);

    expect(written).toBe(
      `\n${shellPathSetupMarkerComment('claude-mem')}\n${fishPathLine(path.posix.join(directory, '.local', 'bin'))}\n`,
    );
    const pathWord = written.split('\n').find((line) => line.startsWith('set -gx PATH')) ?? '';
    expect(pathWord.slice('set -gx PATH '.length).startsWith("'")).toBe(true);
    expect(pathWord.endsWith(' $PATH')).toBe(true);
    expect(pathWord.replace(/'[^']*'/g, "''")).not.toContain('(');
  });

  it('keeps a single quote in the directory inside the quoted word', () => {
    const directory = scratch("o'brien");
    const { written } = appendFor(directory);

    expect(written).toBe(
      `\n${shellPathSetupMarkerComment('claude-mem')}\n${fishPathLine(path.posix.join(directory, '.local', 'bin'))}\n`,
    );
    expect(written).toContain("\\'brien");
  });

  it('appends the block to existing config.fish content', () => {
    const directory = scratch();
    const config = path.join(directory, '.config', 'fish', 'config.fish');
    mkdirSync(path.dirname(config), { recursive: true });
    writeFileSync(config, 'alias ll="ls -l"', 'utf-8');

    ensureLocalBinOnShellPath({
      purposeLabel: 'claude-mem',
      logger: recordingLogger(),
      host: fishHost(directory),
    });

    expect(readFileSync(config, 'utf-8')).toBe(
      `alias ll="ls -l"\n\n${shellPathSetupMarkerComment('claude-mem')}\n`
        + `${fishPathLine(path.posix.join(directory, '.local', 'bin'))}\n`,
    );
  });

  // The written word is the escaped one, so the "already configured" check has to
  // recognise the exact line the installer writes, not only the raw directory.
  it('does not append a second block to an rc it already wrote', () => {
    const directory = scratch("o'brien");
    appendFor(directory);
    const config = path.join(directory, '.config', 'fish', 'config.fish');
    const afterFirstRun = readFileSync(config, 'utf-8');

    const outcome = ensureLocalBinOnShellPath({
      purposeLabel: 'claude-mem',
      logger: recordingLogger(),
      host: fishHost(directory),
    });

    expect(outcome).toBe('rc-file-already-configured');
    expect(readFileSync(config, 'utf-8')).toBe(afterFirstRun);
    expect(afterFirstRun.split('set -gx PATH').length - 1).toBe(1);
  });

  it('escapes the fish quotes in the manual command a failed write prints', () => {
    const directory = scratch();
    const config = path.join(directory, '.config', 'fish', 'config.fish');
    // A directory where the config file has to go: the atomic write cannot land.
    mkdirSync(config, { recursive: true });
    const logger = recordingLogger();

    const outcome = ensureLocalBinOnShellPath({ purposeLabel: 'claude-mem', logger, host: fishHost(directory) });

    expect(outcome).toBe('rc-file-update-failed');
    const hint = logger.lines.find(line => line.includes('Run manually')) ?? '';
    // The line carries quotes of its own, so the hint closes, escapes and reopens
    // around each one instead of ending its own quoting early.
    expect(hint).toContain("echo 'set -gx PATH '\\''");
    expect(hint.split("'\\''").length - 1).toBe(2);
  });

  it('still recognizes an rc that already names the directory', () => {
    const directory = scratch();
    const config = path.join(directory, '.config', 'fish', 'config.fish');
    mkdirSync(path.dirname(config), { recursive: true });
    writeFileSync(config, `${fishPathLine(path.posix.join(directory, '.local', 'bin'))}\n`, 'utf-8');

    const outcome = ensureLocalBinOnShellPath({
      purposeLabel: 'claude-mem',
      logger: recordingLogger(),
      host: fishHost(directory),
    });

    expect(outcome).toBe('rc-file-already-configured');
  });
});

describe('the fish literal rule', () => {
  it('quotes a plain directory', () => {
    expect(fishLiteral('/home/user/.local/bin')).toBe("'/home/user/.local/bin'");
  });

  it('leaves a space inside the word', () => {
    expect(fishLiteral('/home/John Doe/.local/bin')).toBe("'/home/John Doe/.local/bin'");
  });

  it('escapes an apostrophe, which fish reads as a literal quote', () => {
    expect(fishLiteral("/home/o'brien/.local/bin")).toBe("'/home/o\\'brien/.local/bin'");
  });

  it('escapes a backslash, which fish would otherwise drop', () => {
    expect(fishLiteral('C:\\Users\\x/.local/bin')).toBe("'C:\\\\Users\\\\x/.local/bin'");
  });
});
