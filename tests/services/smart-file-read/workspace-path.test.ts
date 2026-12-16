import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { resolveWithinWorkspace } from '../../../src/services/smart-file-read/workspace-path.js';

describe('resolveWithinWorkspace (#3861)', () => {
  const workspace = join(tmpdir(), `claude-mem-ws-${process.pid}-${Date.now()}`);
  const insideFile = join(workspace, 'src', 'app.ts');
  const outsideDir = join(tmpdir(), `claude-mem-outside-${process.pid}-${Date.now()}`);
  const outsideFile = join(outsideDir, 'secret.txt');
  const escapeLink = join(workspace, 'escape-link');

  beforeAll(() => {
    mkdirSync(join(workspace, 'src'), { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(insideFile, 'export const ok = 1;\n');
    writeFileSync(outsideFile, 'super-secret\n');
    symlinkSync(outsideFile, escapeLink);
  });

  afterAll(() => {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });

  it('allows a file inside the workspace', async () => {
    const resolved = await resolveWithinWorkspace('src/app.ts', workspace);
    expect(resolved).toBe(realpathSync(insideFile));
  });

  it('allows the workspace root itself', async () => {
    const resolved = await resolveWithinWorkspace(workspace, workspace);
    expect(resolved).toBe(realpathSync(workspace));
  });

  it('denies an absolute path outside the workspace', async () => {
    await expect(resolveWithinWorkspace(outsideFile, workspace))
      .rejects.toThrow(/Access denied/);
  });

  it('denies a parent-directory traversal', async () => {
    await expect(resolveWithinWorkspace('../secret.txt', workspace))
      .rejects.toThrow(/Access denied/);
  });

  it('denies an in-workspace symlink that realpaths outside', async () => {
    await expect(resolveWithinWorkspace('escape-link', workspace))
      .rejects.toThrow(/Access denied/);
  });

  it('denies an in-workspace symlink whose missing leaf resolves outside via an existing ancestor', async () => {
    // The link target directory exists but the leaf does not: realpath of the
    // whole path fails, so containment must compare the realpath of the
    // deepest existing ancestor instead of falling back to the lexical path
    // (which still sits under the workspace root).
    const missingLeafLink = join(workspace, 'missing-leaf-link');
    try { symlinkSync(join(outsideDir, 'not-yet-created.txt'), missingLeafLink); }
    catch { return; } // symlink creation unavailable on this host; nothing to prove
    await expect(resolveWithinWorkspace('missing-leaf-link', workspace))
      .rejects.toThrow(/Access denied/);
  });

  it('denies a missing file under an in-workspace directory symlink that points outside', async () => {
    const dirLink = join(workspace, 'outside-dir-link');
    try { symlinkSync(outsideDir, dirLink); }
    catch { return; } // symlink creation unavailable on this host; nothing to prove
    await expect(resolveWithinWorkspace('outside-dir-link/not-yet-created.txt', workspace))
      .rejects.toThrow(/Access denied/);
  });

  it('allows a dangling symlink whose missing target stays inside the workspace', async () => {
    const insideDangling = join(workspace, 'inside-dangling-link');
    try { symlinkSync(join(workspace, 'src', 'later.ts'), insideDangling); }
    catch { return; } // symlink creation unavailable on this host; nothing to prove
    expect(await resolveWithinWorkspace('inside-dangling-link', workspace))
      .toBe(join(realpathSync(workspace), 'src', 'later.ts'));
  });

  it('allows a missing file under a real directory, so the read gets its own ENOENT', async () => {
    expect(await resolveWithinWorkspace('src/not-written-yet.ts', workspace))
      .toBe(join(realpathSync(workspace), 'src', 'not-written-yet.ts'));
  });

  it('surfaces the filesystem error for a path through a file', async () => {
    await expect(resolveWithinWorkspace('src/app.ts/inner', workspace))
      .rejects.toMatchObject({ code: 'ENOTDIR' });
  });

  it('denies a home-relative credential path', async () => {
    await expect(resolveWithinWorkspace('~/.ssh/id_rsa', workspace))
      .rejects.toThrow(/Access denied/);
  });

  it('rejects an empty path', async () => {
    await expect(resolveWithinWorkspace('   ', workspace))
      .rejects.toThrow(/file_path is required/);
  });
});
