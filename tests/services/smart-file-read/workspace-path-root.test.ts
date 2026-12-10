import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse, relative } from 'node:path';
import { resolveWithinWorkspace } from '../../../src/services/smart-file-read/workspace-path.js';

describe('filesystem-root workspaces', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'cmem-root-workspace-'));
  const file = join(workspace, 'note.txt');
  let root: string;

  beforeAll(() => {
    writeFileSync(file, 'fixture');
    root = parse(realpathSync(workspace)).root;
  });

  afterAll(() => rmSync(workspace, { recursive: true, force: true }));

  it('allows an existing file under the filesystem root', async () => {
    expect(await resolveWithinWorkspace(file, root)).toBe(realpathSync(file));
  });

  it('allows a relative path under the filesystem root', async () => {
    const target = realpathSync(file);
    expect(await resolveWithinWorkspace(relative(root, target), root)).toBe(target);
  });

  it('preserves the missing-file path under the filesystem root', async () => {
    const missing = join(realpathSync(workspace), 'missing.txt');
    expect(await resolveWithinWorkspace(missing, root)).toBe(missing);
  });

  it('still refuses a sibling whose name starts with the workspace name', async () => {
    const sibling = `${workspace}-sibling`;
    mkdirSync(sibling);
    try {
      await expect(resolveWithinWorkspace(sibling, workspace)).rejects.toThrow(/Access denied/);
    } finally {
      rmSync(sibling, { recursive: true, force: true });
    }
  });

  it('still refuses a directory link that escapes a non-root workspace', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'cmem-root-outside-'));
    try {
      writeFileSync(join(outside, 'secret.txt'), 'outside');
      // Windows junctions exercise realpath containment without requiring
      // the privilege needed to create a file symlink.
      symlinkSync(outside, join(workspace, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
      await expect(resolveWithinWorkspace('escape/secret.txt', workspace)).rejects.toThrow(/Access denied/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
