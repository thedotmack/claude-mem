import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join, delimiter, relative } from 'path';
import { findCodexExecutablePath, codexCommonPaths, findExecutableInCommonPaths, findExecutableOnPath } from '../../src/npx-cli/install/tool-path.js';

describe.skipIf(process.platform === 'win32')('findCodexExecutablePath with a configured path', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'codex-tool-path-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  function writeCodex(mode: number): string {
    const path = join(directory, 'codex');
    writeFileSync(path, '#!/bin/sh\nexit 0\n');
    chmodSync(path, mode);
    return path;
  }

  it('accepts an executable file', () => {
    const path = writeCodex(0o755);
    expect(findCodexExecutablePath(path)).toBe(path);
  });

  it('rejects a file that exists but is not executable', () => {
    expect(findCodexExecutablePath(writeCodex(0o644))).toBeNull();
  });

  it('rejects a directory', () => {
    const path = join(directory, 'codex-directory');
    mkdirSync(path);
    expect(findCodexExecutablePath(path)).toBeNull();
  });

  it('rejects a ~ path even when the file exists, because the worker spawns it unexpanded', () => {
    const home = mkdtempSync(join(homedir(), '.codex-tool-path-'));
    try {
      const path = join(home, 'codex');
      writeFileSync(path, '#!/bin/sh\nexit 0\n');
      chmodSync(path, 0o755);
      expect(findCodexExecutablePath(`~/${relative(homedir(), path)}`)).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === 'win32')('codexCommonPaths', () => {
  it('includes the user-local install location', () => {
    expect(codexCommonPaths()).toContain(join(homedir(), '.local', 'bin', 'codex'));
  });
});

describe.skipIf(process.platform === 'win32')('findExecutableInCommonPaths', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'codex-common-paths-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('returns the first executable candidate', () => {
    const path = join(directory, 'codex');
    writeFileSync(path, '#!/bin/sh\nexit 0\n');
    chmodSync(path, 0o755);
    expect(findExecutableInCommonPaths([join(directory, 'missing'), path])).toBe(path);
  });

  it('skips a file that exists but is not executable', () => {
    const path = join(directory, 'codex');
    writeFileSync(path, '#!/bin/sh\nexit 0\n');
    chmodSync(path, 0o644);
    expect(findExecutableInCommonPaths([path])).toBeNull();
  });

  it('returns null when no candidate exists', () => {
    expect(findExecutableInCommonPaths([join(directory, 'missing-codex')])).toBeNull();
    expect(findExecutableInCommonPaths([])).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('findExecutableOnPath', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'codex-on-path-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  function envWithPaths(...dirs: string[]): NodeJS.ProcessEnv {
    return { PATH: dirs.join(delimiter) };
  }

  it('returns the bare name when a PATH directory holds an executable file', () => {
    const path = join(directory, 'codex');
    writeFileSync(path, '#!/bin/sh\nexit 0\n');
    chmodSync(path, 0o755);
    expect(findExecutableOnPath('codex', envWithPaths(join(directory, 'missing'), directory))).toBe('codex');
  });

  it('skips a PATH entry whose file exists but is not executable', () => {
    const path = join(directory, 'codex');
    writeFileSync(path, '#!/bin/sh\nexit 0\n');
    chmodSync(path, 0o644);
    expect(findExecutableOnPath('codex', envWithPaths(directory))).toBeNull();
  });

  it('returns null when no PATH directory has the command', () => {
    expect(findExecutableOnPath('codex', envWithPaths(directory))).toBeNull();
    expect(findExecutableOnPath('codex', envWithPaths())).toBeNull();
    expect(findExecutableOnPath('codex', {})).toBeNull();
  });
});
