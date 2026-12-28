import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveWithinWorkspace } from '../../../src/services/smart-file-read/workspace-path.js';

// A workspace at the home directory itself would let smart_outline,
// smart_unfold and smart_search read ~/.ssh and every other file the user owns,
// the same over-broad shape as the filesystem root (#3861).
describe('home-directory workspaces', () => {
  const links = mkdtempSync(join(tmpdir(), 'cmem-home-link-'));
  const project = mkdtempSync(join(homedir(), '.cmem-home-project-'));

  afterAll(() => {
    rmSync(links, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  });

  it('refuses the file tools when the workspace is the home directory', async () => {
    await expect(resolveWithinWorkspace('.ssh/id_rsa', homedir())).rejects.toThrow(/home directory/);
  });

  it('refuses a workspace that is a link to the home directory', async () => {
    const linkToHome = join(links, 'home');
    symlinkSync(homedir(), linkToHome, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(resolveWithinWorkspace('.ssh/id_rsa', linkToHome)).rejects.toThrow(/home directory/);
  });

  it('still serves a project directory inside home', async () => {
    writeFileSync(join(project, 'note.txt'), 'fixture');
    await expect(resolveWithinWorkspace('note.txt', project)).resolves.toEndWith('note.txt');
  });
});
