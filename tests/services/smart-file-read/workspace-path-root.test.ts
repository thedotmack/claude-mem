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

  // A stdio MCP server started with cwd at the filesystem root has no project:
  // treating the root as the workspace would let the file tools read the whole
  // disk (#3861), so the tools refuse and the message names the fix.
  it('refuses an existing file when the workspace is the filesystem root', async () => {
    await expect(resolveWithinWorkspace(file, root)).rejects.toThrow(/filesystem root/);
  });

  it('refuses a relative path when the workspace is the filesystem root', async () => {
    await expect(resolveWithinWorkspace(relative(root, realpathSync(file)), root)).rejects.toThrow(/filesystem root/);
  });

  it('refuses a missing file when the workspace is the filesystem root', async () => {
    await expect(resolveWithinWorkspace(join(realpathSync(workspace), 'missing.txt'), root)).rejects.toThrow(/filesystem root/);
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
