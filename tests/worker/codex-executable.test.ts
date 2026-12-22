import { describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexPosixFallbackPaths, resolveCodexExecutable } from '../../src/services/worker/codex-executable.js';

describe('resolveCodexExecutable', () => {
  it('leaves an explicit executable path alone', () => {
    expect(resolveCodexExecutable('/opt/codex/bin/codex', { platform: 'darwin' })).toBe('/opt/codex/bin/codex');
    expect(resolveCodexExecutable('./codex', { platform: 'linux' })).toBe('./codex');
  });

  it('leaves the default name for Windows to resolve as a shim', () => {
    expect(resolveCodexExecutable('codex', { platform: 'win32' })).toBe('codex');
  });

  it('returns the first executable codex in PATH order and ignores relative entries', () => {
    const seen: string[] = [];
    const resolved = resolveCodexExecutable('codex', {
      platform: 'darwin',
      env: { PATH: 'relative/bin:/Users/me/bin:/opt/tools/bin:/opt/homebrew/bin' },
      home: '/Users/me',
      isExecutable: candidate => {
        seen.push(candidate);
        return candidate === '/opt/tools/bin/codex' || candidate === '/opt/homebrew/bin/codex';
      },
    });
    expect(resolved).toBe('/opt/tools/bin/codex');
    expect(seen).toEqual(['/Users/me/bin/codex', '/opt/tools/bin/codex']);
  });

  it('falls back to common install locations when PATH is minimal (#7281)', () => {
    const installed = new Set(['/Users/me/.local/bin/codex']);
    const resolved = resolveCodexExecutable('codex', {
      platform: 'darwin',
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      home: '/Users/me',
      isExecutable: candidate => installed.has(candidate),
    });
    expect(resolved).toBe('/Users/me/.local/bin/codex');
  });

  it('probes the Homebrew and app bundle locations after ~/.local/bin', () => {
    const fallbacks = codexPosixFallbackPaths('/Users/me');
    expect(fallbacks[0]).toBe('/Users/me/.local/bin/codex');
    for (const candidate of [
      '/opt/homebrew/bin/codex',
      '/usr/local/bin/codex',
      '/home/linuxbrew/.linuxbrew/bin/codex',
      '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    ]) {
      expect(fallbacks).toContain(candidate);
      expect(resolveCodexExecutable('codex', {
        platform: 'darwin',
        env: { PATH: '/usr/bin:/bin' },
        home: '/Users/me',
        isExecutable: path => path === candidate,
      })).toBe(candidate);
    }
  });

  it('keeps the bare name when nothing is installed', () => {
    expect(resolveCodexExecutable('codex', {
      platform: 'linux',
      env: { PATH: '/usr/bin:/bin' },
      home: '/home/me',
      isExecutable: () => false,
    })).toBe('codex');
  });

  it.skipIf(process.platform === 'win32')('finds a real executable on PATH and skips a non-executable one', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'codex-bin-'));
    try {
      const plain = join(scratch, 'plain');
      const runnable = join(scratch, 'runnable');
      mkdirSync(plain);
      mkdirSync(runnable);
      writeFileSync(join(plain, 'codex'), '#!/bin/sh\n');
      chmodSync(join(plain, 'codex'), 0o644);
      writeFileSync(join(runnable, 'codex'), '#!/bin/sh\n');
      chmodSync(join(runnable, 'codex'), 0o755);
      expect(resolveCodexExecutable('codex', {
        platform: 'linux',
        env: { PATH: `${plain}:${runnable}:/nonexistent/bin` },
        home: '/nonexistent-home',
      })).toBe(join(runnable, 'codex'));
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
