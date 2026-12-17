import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { initGitRepo, isOutsideTempRoots, outsideTempDir } from './hermetic.js';

describe('isOutsideTempRoots', () => {
  it('rejects a path under a temp root at a path boundary', () => {
    expect(isOutsideTempRoots('/tmp/witness', ['/tmp'])).toBe(false);
    expect(isOutsideTempRoots('/tmp', ['/tmp'])).toBe(false);
    expect(isOutsideTempRoots('/anything', ['/'])).toBe(false);
    expect(isOutsideTempRoots('/var/tmp/witness', ['/tmp'])).toBe(true);
    expect(isOutsideTempRoots('/home/operator/tmp/witness', ['/tmp'])).toBe(true);
    expect(isOutsideTempRoots('/home/operator/witness', ['/tmp', '/var/tmp'])).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('canonicalizes a symlinked root', () => {
    const real = mkdtempSync(join(tmpdir(), 'hermetic-real-'));
    const parent = mkdtempSync(join(tmpdir(), 'hermetic-link-'));
    const link = join(parent, 'link');
    symlinkSync(real, link);
    try {
      expect(isOutsideTempRoots(join(real, 'witness'), [link])).toBe(false);
      expect(isOutsideTempRoots(join(parent, 'witness'), [link])).toBe(true);
    } finally {
      rmSync(real, { recursive: true, force: true });
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe('outsideTempDir', () => {
  it('refuses to hand out a directory inside an allowed root', () => {
    expect(() => outsideTempDir('witness', ['/'])).toThrow(/inside a system temp root/);
  });

  it('hands out an existing directory outside the given roots', () => {
    const dir = outsideTempDir('witness', [tmpdir()]);
    try {
      expect(existsSync(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails closed when the home directory is inside an allowed root', () => {
    expect(() => outsideTempDir('witness', [homedir()])).toThrow(/inside a system temp root/);
  });
});

describe('initGitRepo', () => {
  it('creates info/exclude even with an empty git template', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hermetic-git-'));
    const template = mkdtempSync(join(tmpdir(), 'hermetic-template-'));
    const saved = process.env.GIT_TEMPLATE_DIR;
    process.env.GIT_TEMPLATE_DIR = template;
    try {
      initGitRepo(dir);
      expect(existsSync(join(dir, '.git', 'info', 'exclude'))).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.GIT_TEMPLATE_DIR;
      else process.env.GIT_TEMPLATE_DIR = saved;
      rmSync(dir, { recursive: true, force: true });
      rmSync(template, { recursive: true, force: true });
    }
  });
});
