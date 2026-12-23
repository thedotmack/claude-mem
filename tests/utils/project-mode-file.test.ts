import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { logger } from '../../src/utils/logger.js';
import { PROJECT_MODE_FILE, readProjectModeId } from '../../src/utils/project-mode-file.js';

/**
 * #1468 / #2037: a project picks its observer mode in `.claude-mem.json`.
 * Anything wrong with the file means "use the global mode", never an error.
 */

const dirs: string[] = [];
let warn: ReturnType<typeof spyOn>;

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'claude-mem-project-mode-'));
  dirs.push(dir);
  return dir;
}

function writeProjectFile(dir: string, contents: string): void {
  writeFileSync(path.join(dir, PROJECT_MODE_FILE), contents);
}

beforeEach(() => {
  warn = spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('readProjectModeId', () => {
  it('reads the mode a project picked', () => {
    const project = tempDir();
    writeProjectFile(project, JSON.stringify({ mode: 'code--gstack', other: true }));
    expect(readProjectModeId(project)).toBe('code--gstack');
  });

  it('reads a file saved with a UTF-8 byte order mark', () => {
    const project = tempDir();
    writeProjectFile(project, '\uFEFF' + JSON.stringify({ mode: 'code--gstack' }));
    expect(readProjectModeId(project)).toBe('code--gstack');
    writeProjectFile(project, '\uFEFF');
    expect(readProjectModeId(project)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('finds the project file from a subfolder, up to the checkout root', () => {
    const project = tempDir();
    mkdirSync(path.join(project, '.git'));
    const nested = path.join(project, 'packages', 'web', 'src');
    mkdirSync(nested, { recursive: true });
    writeProjectFile(project, JSON.stringify({ mode: 'gstack' }));
    expect(readProjectModeId(nested)).toBe('gstack');
  });

  it('uses the nearest file when a subproject has its own', () => {
    const project = tempDir();
    const sub = path.join(project, 'docs-site');
    mkdirSync(sub, { recursive: true });
    writeProjectFile(project, JSON.stringify({ mode: 'gstack' }));
    writeProjectFile(sub, JSON.stringify({ mode: 'code--chill' }));
    expect(readProjectModeId(sub)).toBe('code--chill');
  });

  it('does not look above the checkout root', () => {
    const outer = tempDir();
    const checkout = path.join(outer, 'repo');
    mkdirSync(path.join(checkout, '.git'), { recursive: true });
    writeProjectFile(outer, JSON.stringify({ mode: 'gstack' }));
    expect(readProjectModeId(checkout)).toBeUndefined();
  });

  it('never reads the file in the home folder or another stop folder', () => {
    const home = tempDir();
    const project = path.join(home, 'work', 'app');
    mkdirSync(project, { recursive: true });
    writeProjectFile(home, JSON.stringify({ mode: 'gstack' }));
    expect(readProjectModeId(project, [home])).toBeUndefined();
    expect(readProjectModeId(home, [home])).toBeUndefined();
    // Without the home stop, the same folders would pick the file up.
    expect(readProjectModeId(project, [])).toBe('gstack');
  });

  it('stops at a stop folder reached through a symlink', () => {
    if (process.platform === 'win32') return; // creating a directory link needs privileges here
    const home = path.join(tempDir(), 'home');
    mkdirSync(home, { recursive: true });
    writeProjectFile(home, JSON.stringify({ mode: 'gstack' }));
    const linkedStop = path.join(tempDir(), 'home-link');
    symlinkSync(home, linkedStop, 'dir');
    const project = path.join(home, 'work', 'app');
    mkdirSync(project, { recursive: true });
    // macOS $TMPDIR is /var/folders/..., a link to /private/var/folders/...: the
    // walk is on physical folders, so a stop given by its link must count too.
    expect(readProjectModeId(project, [linkedStop])).toBeUndefined();
  });

  it('falls back to the global mode when there is no file', () => {
    const project = tempDir();
    mkdirSync(path.join(project, '.git'));
    expect(readProjectModeId(project)).toBeUndefined();
    expect(readProjectModeId(undefined)).toBeUndefined();
    expect(readProjectModeId('')).toBeUndefined();
  });

  it('treats an empty file as a project marker, not a mode', () => {
    const project = tempDir();
    writeProjectFile(project, '  \n');
    expect(readProjectModeId(project)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  for (const [label, contents] of [
    ['broken JSON', '{ "mode": '],
    ['an invalid mode id', JSON.stringify({ mode: '../code' })],
    ['a mode that is not a string', JSON.stringify({ mode: 42 })],
    ['an array', JSON.stringify(['gstack'])],
  ] as const) {
    it(`falls back to the global mode and warns for ${label}`, () => {
      const project = tempDir();
      writeProjectFile(project, contents);
      expect(readProjectModeId(project)).toBeUndefined();
      expect(warn).toHaveBeenCalled();
    });
  }

  it('ignores a file with no mode field without warning', () => {
    const project = tempDir();
    writeProjectFile(project, JSON.stringify({ somethingElse: 1 }));
    expect(readProjectModeId(project)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not read an oversized file', () => {
    const project = tempDir();
    writeProjectFile(project, JSON.stringify({ mode: 'gstack', pad: 'x'.repeat(70 * 1024) }));
    expect(readProjectModeId(project)).toBeUndefined();
  });

  it('never opens a project file that is not a regular file', () => {
    const project = tempDir();
    mkdirSync(path.join(project, PROJECT_MODE_FILE));
    expect(readProjectModeId(project)).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32' || !existsSync('/dev/zero'))('does not read a link to an endless device', () => {
    const project = tempDir();
    symlinkSync('/dev/zero', path.join(project, PROJECT_MODE_FILE));
    expect(readProjectModeId(project)).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });
});
