import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { makeFolderChildMatcher } from '../../src/cli/claude-md-commands.js';

// Windows-shaped evidence, checked on any OS (no path on disk is touched).
describe('folder CLAUDE.md evidence matcher (Windows paths)', () => {
  const isChild = makeFolderChildMatcher('src\\Auth', 'C:\\repo');

  it('accepts a direct child whose folder differs only in case', () => {
    expect(isChild('C:\\repo\\src\\Auth\\login.ts')).toBe(true);
    expect(isChild('c:\\Repo\\SRC\\auth\\login.ts')).toBe(true);
  });

  it('accepts the same folder in another checkout of the project', () => {
    expect(isChild('D:\\old-clone\\src\\Auth\\login.ts')).toBe(true);
  });

  it('rejects a same-named folder nested inside this checkout, and deeper files', () => {
    expect(isChild('C:\\repo\\packages\\widget\\src\\Auth\\button.ts')).toBe(false);
    expect(isChild('C:\\repo\\src\\Auth\\nested\\deep.ts')).toBe(false);
  });

  // On Windows `C:` means the current directory on C:, not the drive root.
  it.if(process.platform === 'win32')('accepts a missing clone on the same drive when run from inside the checkout', () => {
    const checkout = realpathSync(mkdtempSync(join(tmpdir(), 'claude-mem-folder-drive-')));
    const previous = process.cwd();
    try {
      process.chdir(checkout);
      const clone = `${checkout.slice(0, 2)}\\no-such-claude-mem-clone\\src\\auth\\login.ts`;
      expect(makeFolderChildMatcher('src/auth', checkout)(clone)).toBe(true);
    } finally {
      process.chdir(previous);
      rmSync(checkout, { recursive: true, force: true });
    }
  });
});

describe('folder CLAUDE.md evidence matcher (checkout reached through a symlink)', () => {
  it("does not read the link's own name as part of a longer folder", () => {
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'claude-mem-folder-link-')));
    try {
      const checkout = join(work, 'checkout');
      mkdirSync(join(checkout, 'auth'), { recursive: true });
      mkdirSync(join(checkout, 'src', 'auth'), { recursive: true });
      symlinkSync(checkout, join(work, 'src'), 'junction');
      const file = join(work, 'src', 'auth', 'top.ts');
      expect(makeFolderChildMatcher('auth', checkout)(file)).toBe(true);
      expect(makeFolderChildMatcher('src/auth', checkout)(file)).toBe(false);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
