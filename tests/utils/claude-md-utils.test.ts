import { describe, it, expect, mock, afterEach, afterAll, beforeEach } from 'bun:test';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, symlinkSync } from 'fs';
import path, { join } from 'path';
import { homedir, tmpdir } from 'os';

// Snapshot the real modules BEFORE mock.module mutates the live namespace, then
// re-register them in afterAll. bun's mock.module is process-global and
// mock.restore() does NOT undo it, so a partial logger mock here would
// otherwise leak into later test files (e.g. summarize-tag-stripping, which
// needs logger.dataIn).
import * as realLogger from '../../src/utils/logger.js';
import * as realWorkerUtils from '../../src/shared/worker-utils.js';
const realLoggerSnapshot = { ...realLogger };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };

const loggerWarnCalls: unknown[][] = [];
const loggerErrorCalls: unknown[][] = [];
const loggerDebugCalls: unknown[][] = [];

mock.module('../../src/utils/logger.js', () => ({
  logger: {
    info: () => {},
    debug: (...args: unknown[]) => { loggerDebugCalls.push(args); },
    warn: (...args: unknown[]) => { loggerWarnCalls.push(args); },
    error: (...args: unknown[]) => { loggerErrorCalls.push(args); },
    formatTool: (toolName: string, toolInput?: any) => toolInput ? `${toolName}(...)` : toolName,
  },
}));

mock.module('../../src/shared/worker-utils.js', () => ({
  getWorkerPort: () => 37777,
  getWorkerHost: () => '127.0.0.1',
  workerHttpRequest: (apiPath: string, options?: any) => {
    const url = `http://127.0.0.1:37777${apiPath}`;
    return globalThis.fetch(url, {
      method: options?.method ?? 'GET',
      headers: options?.headers,
      body: options?.body,
    });
  },
  clearPortCache: () => {},
  ensureWorkerRunning: () => Promise.resolve(true),
  fetchWithTimeout: (url: string, init: any, timeoutMs: number) => globalThis.fetch(url, init),
  buildWorkerUrl: (apiPath: string) => `http://127.0.0.1:37777${apiPath}`,
}));

afterAll(() => {
  mock.module('../../src/utils/logger.js', () => realLoggerSnapshot);
  mock.module('../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
});

import {
  replaceTaggedContent,
  formatTimelineForClaudeMd,
  writeClaudeMdToFolder,
  updateFolderClaudeMdFiles,
  getTargetFilename
} from '../../src/utils/claude-md-utils.js';
import { USER_SETTINGS_PATH } from '../../src/shared/paths.js';

let tempDir: string;
const originalFetch = global.fetch;

beforeEach(() => {
  tempDir = join(tmpdir(), `test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(tempDir, { recursive: true });
});

afterEach(() => {
  mock.restore();
  global.fetch = originalFetch;
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
});

describe('replaceTaggedContent', () => {
  it('should wrap new content in tags when existing content is empty', () => {
    const result = replaceTaggedContent('', 'New content here');

    expect(result).toBe('<claude-mem-context>\nNew content here\n</claude-mem-context>');
  });

  it('should replace only tagged section when existing content has tags', () => {
    const existingContent = 'User content before\n<claude-mem-context>\nOld generated content\n</claude-mem-context>\nUser content after';
    const newContent = 'New generated content';

    const result = replaceTaggedContent(existingContent, newContent);

    expect(result).toBe('User content before\n<claude-mem-context>\nNew generated content\n</claude-mem-context>\nUser content after');
  });

  it('should append tagged content with separator when no tags exist in existing content', () => {
    const existingContent = 'User written documentation';
    const newContent = 'Generated timeline';

    const result = replaceTaggedContent(existingContent, newContent);

    expect(result).toBe('User written documentation\n\n<claude-mem-context>\nGenerated timeline\n</claude-mem-context>');
  });

  it('should append when only opening tag exists (no matching end tag)', () => {
    const existingContent = 'Some content\n<claude-mem-context>\nIncomplete tag section';
    const newContent = 'New content';

    const result = replaceTaggedContent(existingContent, newContent);

    expect(result).toBe('Some content\n<claude-mem-context>\nIncomplete tag section\n\n<claude-mem-context>\nNew content\n</claude-mem-context>');
  });

  it('should append when only closing tag exists (no matching start tag)', () => {
    const existingContent = 'Some content\n</claude-mem-context>\nMore content';
    const newContent = 'New content';

    const result = replaceTaggedContent(existingContent, newContent);

    expect(result).toBe('Some content\n</claude-mem-context>\nMore content\n\n<claude-mem-context>\nNew content\n</claude-mem-context>');
  });

  it('replaces only the block when a closing tag comes before it, and does not grow on refresh', () => {
    // A closing tag taken for the end of the block copied the text between it
    // and the block, and kept the old block, on every refresh of an
    // auto-loaded CLAUDE.md or AGENTS.md.
    const before = 'Notes\n</claude-mem-context>\nKeep this line.\n';
    let content = `${before}<claude-mem-context>\nold\n</claude-mem-context>\n## After\n`;

    content = replaceTaggedContent(content, 'first refresh');
    content = replaceTaggedContent(content, 'second refresh');

    expect(content).toBe(`${before}<claude-mem-context>\nsecond refresh\n</claude-mem-context>\n## After\n`);
  });

  it('keeps the text after a dangling opening tag once a later refresh finds the block', () => {
    const appended = replaceTaggedContent('Some content\n<claude-mem-context>\nIncomplete tag section', 'first');

    expect(replaceTaggedContent(appended, 'second')).toBe(
      'Some content\n<claude-mem-context>\nIncomplete tag section\n\n<claude-mem-context>\nsecond\n</claude-mem-context>',
    );
  });

  it('should preserve newlines in new content', () => {
    const existingContent = '<claude-mem-context>\nOld content\n</claude-mem-context>';
    const newContent = 'Line 1\nLine 2\nLine 3';

    const result = replaceTaggedContent(existingContent, newContent);

    expect(result).toBe('<claude-mem-context>\nLine 1\nLine 2\nLine 3\n</claude-mem-context>');
  });
});

describe('formatTimelineForClaudeMd', () => {
  it('should return empty string for empty input', () => {
    const result = formatTimelineForClaudeMd('');

    expect(result).toBe('');
  });

  it('should return empty string when no table rows exist', () => {
    const input = 'Just some plain text without table rows';

    const result = formatTimelineForClaudeMd(input);

    expect(result).toBe('');
  });

  it('should parse single observation row correctly', () => {
    const input = '| #123 | 4:30 PM | 🔵 | User logged in | ~100 |';

    const result = formatTimelineForClaudeMd(input);

    expect(result).toContain('#123');
    expect(result).toContain('4:30 PM');
    expect(result).toContain('🔵');
    expect(result).toContain('User logged in');
    expect(result).toContain('~100');
  });

  it('should parse ditto mark for repeated time correctly', () => {
    const input = `| #123 | 4:30 PM | 🔵 | First action | ~100 |
| #124 | ″ | 🔵 | Second action | ~150 |`;

    const result = formatTimelineForClaudeMd(input);

    expect(result).toContain('#123');
    expect(result).toContain('#124');
    expect(result).toContain('4:30 PM');
    expect(result).toContain('"');
  });

  it('keeps the by-file route\'s newest-first order across days', () => {
    // /api/search/by-file renders days and rows newest-first.
    const input = `### Oct 17, 2026

| ID | Time | T | Title | Read |
|----|------|---|-------|------|
| #4 | 5:00 PM | 🔵 | Newest | ~10 |
| #3 | 3:00 PM | 🔵 | Third | ~10 |

### Oct 16, 2026

| ID | Time | T | Title | Read |
|----|------|---|-------|------|
| #2 | 5:00 PM | 🔵 | Second | ~10 |
| #1 | 3:00 PM | 🔵 | Oldest | ~10 |`;

    const result = formatTimelineForClaudeMd(input);

    const ids = [...result.matchAll(/^\| (#\d+) \|/gm)].map(m => m[1]);
    expect(ids).toEqual(['#4', '#3', '#2', '#1']);
    expect(result.indexOf('### Oct 17, 2026')).toBeLessThan(result.indexOf('### Oct 16, 2026'));
  });

  it('should parse session ID format (#S123) correctly', () => {
    const input = '| #S123 | 4:30 PM | 🟣 | Session started | ~200 |';

    const result = formatTimelineForClaudeMd(input);

    expect(result).toContain('#S123');
    expect(result).toContain('4:30 PM');
    expect(result).toContain('🟣');
    expect(result).toContain('Session started');
  });

  it('keeps titles that contain a pipe intact', () => {
    // FormattingService writes titles (and session requests) verbatim, so a
    // `|` inside the title is part of the cell, not a column separator.
    const input = `| #7 | 3:00 PM | 🔵 | Parse a | b union types | ~120 | - |
| #8 | ″ | 🔵 | Default with a || b fallback | ~90 | - |
| #S9 | 3:05 PM | 🎯 | run ls | grep foo | - | - |
| #S13 | 3:05 PM | 🎯 | Show name | ~25 | - |

| ID | Time | T | Title | Read | Work |
|-----|------|---|-------|------|------|
| #10 | 3:06 PM | 🔵 | Compare old | ~25 | new | ~130 | 🔍 350 |
| #S11 | 3:08 PM | 🎯 | Show name | - | value | - | - |

| ID | Time | T | Title | Read |
|----|------|---|-------|------|
| #S12 | 3:09 PM | 🎯 | Estimate | ~25 | - |`;

    const result = formatTimelineForClaudeMd(input);

    expect(result).toContain('| #7 | 3:00 PM | 🔵 | Parse a | b union types | ~120 |');
    expect(result).toContain('| #8 | " | 🔵 | Default with a || b fallback | ~90 |');
    expect(result).toContain('| #S9 | 3:05 PM | 🎯 | run ls | grep foo | - |');
    expect(result).toContain('| #S13 | " | 🎯 | Show name | ~25 | - |');
    expect(result).toContain('| #10 | 3:06 PM | 🔵 | Compare old | ~25 | new | ~130 |');
    expect(result).toContain('| #S11 | 3:08 PM | 🎯 | Show name | - | value | - |');
    expect(result).toContain('| #S12 | 3:09 PM | 🎯 | Estimate | ~25 | - |');
  });
});

describe('writeClaudeMdToFolder', () => {
  it('should skip non-existent folders (fix for spurious directory creation)', () => {
    const folderPath = join(tempDir, 'non-existent-folder');
    const content = '# Recent Activity\n\nTest content';

    writeClaudeMdToFolder(folderPath, content);

    expect(existsSync(folderPath)).toBe(false);
    const claudeMdPath = join(folderPath, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(false);
  });

  it('should create CLAUDE.md in existing folder', () => {
    const folderPath = join(tempDir, 'existing-folder');
    mkdirSync(folderPath, { recursive: true });
    const content = '# Recent Activity\n\nTest content';

    writeClaudeMdToFolder(folderPath, content);

    const claudeMdPath = join(folderPath, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(true);

    const fileContent = readFileSync(claudeMdPath, 'utf-8');
    expect(fileContent).toContain('<claude-mem-context>');
    expect(fileContent).toContain('Test content');
    expect(fileContent).toContain('</claude-mem-context>');
  });

  it('should preserve user content outside tags', () => {
    const folderPath = join(tempDir, 'preserve-test');
    mkdirSync(folderPath, { recursive: true });

    const claudeMdPath = join(folderPath, 'CLAUDE.md');
    const userContent = 'User-written docs\n<claude-mem-context>\nOld content\n</claude-mem-context>\nMore user docs';
    writeFileSync(claudeMdPath, userContent);

    const newContent = 'New generated content';
    writeClaudeMdToFolder(folderPath, newContent);

    const fileContent = readFileSync(claudeMdPath, 'utf-8');
    expect(fileContent).toContain('User-written docs');
    expect(fileContent).toContain('New generated content');
    expect(fileContent).toContain('More user docs');
    expect(fileContent).not.toContain('Old content');
  });

  it('should not create nested directories (fix for spurious directory creation)', () => {
    const folderPath = join(tempDir, 'deep', 'nested', 'folder');
    const content = 'Nested content';

    writeClaudeMdToFolder(folderPath, content);

    const claudeMdPath = join(folderPath, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(false);
    expect(existsSync(join(tempDir, 'deep'))).toBe(false);
  });

  it('should not leave .tmp file after write (atomic write)', () => {
    const folderPath = join(tempDir, 'atomic-test');
    mkdirSync(folderPath, { recursive: true });
    const content = 'Atomic write test';

    writeClaudeMdToFolder(folderPath, content);

    const claudeMdPath = join(folderPath, 'CLAUDE.md');

    expect(existsSync(claudeMdPath)).toBe(true);
    // The temp name is random, so check the whole folder, not one fixed name.
    expect(readdirSync(folderPath).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('does not write through a planted CLAUDE.md.tmp symlink', () => {
    // A checkout can ship `CLAUDE.md.tmp` as a symlink to a file outside it;
    // the old fixed temp name was written through that link, clobbering the
    // target. (Symlinks need extra privilege on Windows.)
    const folderPath = join(tempDir, 'planted-tmp-symlink');
    mkdirSync(folderPath, { recursive: true });
    const outsideFile = join(tempDir, 'outside-target.txt');
    writeFileSync(outsideFile, 'precious contents');
    symlinkSync(outsideFile, join(folderPath, 'CLAUDE.md.tmp'));

    writeClaudeMdToFolder(folderPath, 'Generated content');

    expect(readFileSync(outsideFile, 'utf-8')).toBe('precious contents');
    expect(readFileSync(join(folderPath, 'CLAUDE.md'), 'utf-8')).toContain('Generated content');
  });
});

describe('issue #1165 - prevent CLAUDE.md inside .git directories', () => {
  it('should not write CLAUDE.md when folder is inside .git/', () => {
    const gitRefsFolder = join(tempDir, '.git', 'refs');
    mkdirSync(gitRefsFolder, { recursive: true });

    writeClaudeMdToFolder(gitRefsFolder, 'Should not be written');

    const claudeMdPath = join(gitRefsFolder, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(false);
  });

  it('should not write CLAUDE.md when folder is .git itself', () => {
    const gitFolder = join(tempDir, '.git');
    mkdirSync(gitFolder, { recursive: true });

    writeClaudeMdToFolder(gitFolder, 'Should not be written');

    const claudeMdPath = join(gitFolder, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(false);
  });

  it('should not write CLAUDE.md to deeply nested .git path', () => {
    const deepGitPath = join(tempDir, 'project', '.git', 'hooks');
    mkdirSync(deepGitPath, { recursive: true });

    writeClaudeMdToFolder(deepGitPath, 'Should not be written');

    const claudeMdPath = join(deepGitPath, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(false);
  });

  it('should still write CLAUDE.md to normal folders', () => {
    const normalFolder = join(tempDir, 'src', 'git-utils');
    mkdirSync(normalFolder, { recursive: true });

    writeClaudeMdToFolder(normalFolder, 'Should be written');

    const claudeMdPath = join(normalFolder, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(true);
  });
});

describe('updateFolderClaudeMdFiles', () => {
  it.each<[string, () => { paths: string[]; root?: string }]>([
    ['should skip when filePaths is empty', () => ({ paths: [], root: undefined })],
    ['should reject tilde paths', () => ({ paths: ['~/.claude-mem/logs/worker.log'], root: tempDir })],
    ['should reject URLs', () => ({ paths: ['https://example.com/file.ts'], root: tempDir })],
    ['should reject paths with spaces', () => ({ paths: ['PR #610 on thedotmack/CLAUDE.md'], root: tempDir })],
    ['should reject paths with hash symbols', () => ({ paths: ['issue#123/file.ts'], root: tempDir })],
    ['should reject path traversal outside project', () => ({ paths: ['../../../etc/passwd'], root: tempDir })],
    ['should reject absolute paths outside project root', () => ({ paths: ['/etc/passwd'], root: tempDir })],
    ['should reject paths with consecutive duplicate segments like frontend/frontend/', () => ({ paths: ['frontend/src/file.ts'], root: path.join(tempDir, 'frontend') })],
    ['should reject paths with consecutive duplicate segments like src/src/', () => ({ paths: ['src/components/file.ts'], root: path.join(tempDir, 'src') })],
    ['should skip folder when CLAUDE.md was read in observation', () => ({ paths: ['/project/src/utils/CLAUDE.md'], root: '/project' })],
    ['should skip folder when CLAUDE.md was modified in observation', () => ({ paths: ['/project/src/CLAUDE.md'], root: '/project' })],
    ['should handle relative CLAUDE.md paths with projectRoot', () => ({ paths: ['src/components/CLAUDE.md'], root: '/project' })],
    ['should skip node_modules directories', () => ({ paths: ['node_modules/lodash/index.js'], root: tempDir })],
    ['should skip .git directories', () => ({ paths: ['.git/refs/heads/main'], root: tempDir })],
    ['should skip Android res/ directories', () => ({ paths: ['app/src/main/res/layout/activity_main.xml'], root: tempDir })],
    ['should skip build/ directories', () => ({ paths: ['build/outputs/apk/debug/app-debug.apk'], root: tempDir })],
    ['should skip __pycache__/ directories', () => ({ paths: ['src/__pycache__/module.cpython-311.pyc'], root: tempDir })],
    ['should skip deeply nested unsafe directories', () => ({ paths: ['packages/frontend/node_modules/react/index.js'], root: tempDir })],
    ['should skip folder when CLAUDE.local.md was read in observation', () => ({ paths: ['/project/src/utils/CLAUDE.local.md'], root: '/project' })],
  ])('%s', async (_name, fixture) => {
    const { paths, root } = fixture();
    const fetchMock = mock(() => Promise.resolve({ ok: true } as Response));
    global.fetch = fetchMock;
    await updateFolderClaudeMdFiles(paths, 'test-project', root);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips project root and submodule roots only when CLAUDE_MEM_FOLDER_INCLUDE_ROOT_MD=false, and includes project root by default', async () => {
    const root = join(tempDir, 'git-project');
    mkdirSync(join(root, '.git'), { recursive: true });
    const prev = process.env.CLAUDE_MEM_FOLDER_INCLUDE_ROOT_MD;
    try {
      process.env.CLAUDE_MEM_FOLDER_INCLUDE_ROOT_MD = 'false';
      const skipFetch = mock(() => Promise.resolve({ ok: true } as Response));
      global.fetch = skipFetch;
      await updateFolderClaudeMdFiles([join(root, 'file.ts')], 'test-project', root);
      expect(skipFetch).not.toHaveBeenCalled();

      delete process.env.CLAUDE_MEM_FOLDER_INCLUDE_ROOT_MD;
      const includeFetch = mock(() => Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ content: [{ text: '| #1 | 1:00 PM | ◆ | Root update | ~10 |' }] }),
      } as Response));
      global.fetch = includeFetch;
      await updateFolderClaudeMdFiles([join(root, 'file.ts')], 'test-project', root);
      expect(includeFetch).toHaveBeenCalledTimes(1);
      expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toContain('Root update');
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_MEM_FOLDER_INCLUDE_ROOT_MD;
      else process.env.CLAUDE_MEM_FOLDER_INCLUDE_ROOT_MD = prev;
    }
  });

  it.each<[string, () => { paths: string[]; root?: string; folder: string }]>([
    ['should resolve relative paths using projectRoot', () => ({ paths: ['src/utils/file.ts'], root: '/home/user/my-project', folder: join('/home/user/my-project', 'src', 'utils') })],
    ['should accept absolute paths within projectRoot and use them directly', () => ({ paths: [join(tempDir, 'absolute-path-test', 'file.ts')], root: tempDir, folder: join(tempDir, 'absolute-path-test') })],
    ['should work without projectRoot for backward compatibility', () => ({ paths: [join(tempDir, 'backward-compat-test', 'file.ts')], root: undefined, folder: join(tempDir, 'backward-compat-test') })],
    ['should handle projectRoot with trailing slash correctly', () => ({ paths: ['src/utils/file.ts'], root: '/home/user/my-project/', folder: join('/home/user/my-project', 'src', 'utils') })],
    ['should deduplicate relative paths from same folder with projectRoot', () => ({ paths: ['src/utils/file1.ts', 'src/utils/file2.ts', 'src/utils/file3.ts'], root: '/home/user/project', folder: join('/home/user/project', 'src', 'utils') })],
    ['should handle empty string paths gracefully with projectRoot', () => ({ paths: ['', 'src/file.ts', ''], root: '/home/user/project', folder: join('/home/user/project', 'src') })],
    ['should accept absolute paths within project root', () => ({ paths: [path.join(tempDir, 'src', 'utils', 'file.ts')], root: tempDir, folder: join(tempDir, 'src', 'utils') })],
    ['should accept absolute paths when no projectRoot is provided', () => ({ paths: ['/home/user/valid/file.ts'], root: undefined, folder: '/home/user/valid' })],
    ['should accept valid relative paths', () => ({ paths: ['src/utils/logger.ts'], root: tempDir, folder: join(tempDir, 'src', 'utils') })],
    ['should allow paths with non-consecutive duplicate segments', () => ({ paths: ['src/components/src/utils/file.ts'], root: tempDir, folder: join(tempDir, 'src', 'components', 'src', 'utils') })],
    ['should accept a submodule inside the project', () => {
      const folder = join(tempDir, 'libs', 'ui');
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, '.git'), 'gitdir: ../../.git/modules/libs/ui\n');
      return { paths: ['libs/ui/index.ts'], root: tempDir, folder };
    }],
    ['should allow safe directories like src/', () => ({ paths: ['src/utils/file.ts'], root: tempDir, folder: join(tempDir, 'src', 'utils') })],
    ...['First Last', 'C#'].flatMap(name => ['absolute', 'relative'].map((kind): [string, () => { paths: string[]; root: string; folder: string }] => [
      `should accept the ${kind} path of an existing file below "${name}"`,
      () => {
        const root = kind === 'absolute' ? join(tempDir, name) : tempDir;
        const folder = join(tempDir, name, 'src');
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'file.ts'), '');
        return { paths: [kind === 'absolute' ? join(folder, 'file.ts') : `${name}/src/file.ts`], root, folder };
      },
    ])),
  ])('%s', async (_name, fixture) => {
    const { paths, root, folder } = fixture();
    const fetchMock = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ content: [{ text: '| #123 | 4:30 PM | 🔵 | Test observation | ~100 |' }] }),
    } as Response));
    global.fetch = fetchMock;
    await updateFolderClaudeMdFiles(paths, 'test-project', root);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callUrl = (fetchMock.mock.calls[0] as unknown[])[0] as string;
    expect(callUrl).toContain(encodeURIComponent(folder));
    expect(new URL(callUrl).searchParams.get('orderBy')).toBe('date_desc');
    expect(callUrl.replace('http://', '')).not.toContain('//');
  });

  it('should reject an absolute path that climbs out of projectRoot with ..', async () => {
    const fetchMock = mock(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ content: [] }) } as Response));
    global.fetch = fetchMock;
    const root = join(tempDir, 'project');
    // Built by hand: join() would normalize the `..` away before the check sees it.
    const climbing = [root, '..', 'outside', 'file.ts'].join(path.sep);
    await updateFolderClaudeMdFiles([climbing], 'test-project', root);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should fetch timeline and write CLAUDE.md', async () => {
    const folderPath = join(tempDir, 'api-test');
    mkdirSync(folderPath, { recursive: true }); 
    const filePath = join(folderPath, 'test.ts');

    const apiResponse = {
      content: [{
        text: '| #123 | 4:30 PM | 🔵 | Test observation | ~100 |'
      }]
    };

    global.fetch = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(apiResponse)
    } as Response));

    await updateFolderClaudeMdFiles([filePath], 'test-project');

    const claudeMdPath = join(folderPath, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(true);

    const content = readFileSync(claudeMdPath, 'utf-8');
    expect(content).toContain('Recent Activity');
    expect(content).toContain('#123');
    expect(content).toContain('Test observation');
  });

  it('should deduplicate folders from multiple files', async () => {
    const folderPath = join(tempDir, 'dedup-test');
    const file1 = join(folderPath, 'file1.ts');
    const file2 = join(folderPath, 'file2.ts');

    const apiResponse = {
      content: [{
        text: '| #123 | 4:30 PM | 🔵 | Test | ~100 |'
      }]
    };

    const fetchMock = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(apiResponse)
    } as Response));
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles([file1, file2], 'test-project');

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fetches folders concurrently, at most 8 at a time, and writes every folder', async () => {
    const folders = Array.from({ length: 20 }, (_, i) => join(tempDir, `pool-${i}`));
    for (const folder of folders) mkdirSync(folder, { recursive: true });

    let inFlight = 0;
    let maxInFlight = 0;
    const fetchMock = mock(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 5));
      inFlight--;
      return {
        ok: true,
        json: () => Promise.resolve({ content: [{ text: '| #123 | 4:30 PM | 🔵 | Test | ~100 |' }] })
      } as Response;
    });
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles(folders.map(folder => join(folder, 'file.ts')), 'test-project');

    expect(fetchMock).toHaveBeenCalledTimes(20);
    expect(maxInFlight).toBe(8);
    for (const folder of folders) {
      expect(existsSync(join(folder, 'CLAUDE.md'))).toBe(true);
    }
  });

  it('keeps the pool writing the other folders when one folder fails', async () => {
    const folders = Array.from({ length: 10 }, (_, i) => join(tempDir, `pool-fail-${i}`));
    for (const folder of folders) mkdirSync(folder, { recursive: true });
    const failing = folders[0];

    global.fetch = mock(async (url: string) => {
      await new Promise(resolve => setTimeout(resolve, 5));
      if (String(url).includes(encodeURIComponent(failing))) {
        return { ok: true, json: () => Promise.reject(new Error('Unexpected token')) } as Response;
      }
      return {
        ok: true,
        json: () => Promise.resolve({ content: [{ text: '| #123 | 4:30 PM | 🔵 | Test | ~100 |' }] })
      } as Response;
    });
    loggerDebugCalls.length = 0;

    await expect(updateFolderClaudeMdFiles(folders.map(folder => join(folder, 'file.ts')), 'pool-fail-project'))
      .resolves.toBeUndefined();

    expect(existsSync(join(failing, 'CLAUDE.md'))).toBe(false);
    for (const folder of folders.slice(1)) {
      expect(existsSync(join(folder, 'CLAUDE.md'))).toBe(true);
    }
    const finished = loggerDebugCalls.filter(args => args[1] === 'Finished CLAUDE.md updates');
    expect(finished.length).toBe(1);
    expect((finished[0][2] as { folderCount?: number }).folderCount).toBe(10);
  });

  it('should handle API errors gracefully (404 response)', async () => {
    const folderPath = join(tempDir, 'error-test');
    const filePath = join(folderPath, 'test.ts');

    global.fetch = mock(() => Promise.resolve({
      ok: false,
      status: 404
    } as Response));

    await expect(updateFolderClaudeMdFiles([filePath], 'test-project')).resolves.toBeUndefined();

    const claudeMdPath = join(folderPath, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(false);
  });

  it('should handle network errors gracefully (fetch throws)', async () => {
    const folderPath = join(tempDir, 'network-error-test');
    const filePath = join(folderPath, 'test.ts');

    global.fetch = mock(() => Promise.reject(new Error('Network error')));

    await expect(updateFolderClaudeMdFiles([filePath], 'test-project')).resolves.toBeUndefined();

    const claudeMdPath = join(folderPath, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(false);
  });

  it('should write CLAUDE.md to resolved projectRoot path', async () => {
    const subfolderPath = join(tempDir, 'project-root-write-test', 'src', 'utils');
    mkdirSync(subfolderPath, { recursive: true }); 

    const apiResponse = {
      content: [{
        text: '| #456 | 5:00 PM | 🔵 | Written to correct path | ~200 |'
      }]
    };

    global.fetch = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(apiResponse)
    } as Response));

    await updateFolderClaudeMdFiles(
      ['src/utils/file.ts'],
      'test-project',
      join(tempDir, 'project-root-write-test')
    );

    const claudeMdPath = join(subfolderPath, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(true);

    const content = readFileSync(claudeMdPath, 'utf-8');
    expect(content).toContain('Written to correct path');
    expect(content).toContain('#456');
  });
});

describe('issue #814 - reject consecutive duplicate path segments', () => {

  it('only checks duplicate segments from the project folder down', async () => {
    // A project checked out at a path like ~/code/app/app must still get folder CLAUDE.md files.
    const apiResponse = {
      content: [{ text: '| #123 | 4:30 PM | 🔵 | Test | ~100 |' }]
    };
    const fetchMock = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(apiResponse)
    } as Response));
    global.fetch = fetchMock;
    const projectRoot = join(tempDir, 'app', 'app');
    mkdirSync(join(projectRoot, 'src', 'utils'), { recursive: true });

    await updateFolderClaudeMdFiles(
      ['src/utils/file.ts'],
      'test-project',
      projectRoot
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(projectRoot, 'src', 'utils', 'CLAUDE.md'), 'utf-8')).toContain('#123');
  });

  it('writes to a folder that has the same name as its parent when it exists', async () => {
    global.fetch = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ content: [{ text: '| #123 | 4:30 PM | 🔵 | Test | ~100 |' }] })
    } as Response));
    const packageFolder = join(tempDir, 'mysite', 'mysite');
    mkdirSync(packageFolder, { recursive: true });

    await updateFolderClaudeMdFiles(['mysite/settings.py'], 'test-project', join(tempDir, 'mysite'));

    expect(readFileSync(join(packageFolder, 'CLAUDE.md'), 'utf-8')).toContain('#123');
  });
});

describe('issue #859 - skip folders with active CLAUDE.md', () => {

  it('should process other folders even when one has active CLAUDE.md', async () => {
    const apiResponse = {
      content: [{ text: '| #123 | 4:30 PM | 🔵 | Test | ~100 |' }]
    };
    const fetchMock = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(apiResponse)
    } as Response));
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles(
      [
        '/project/src/utils/CLAUDE.md',  // Should skip /project/src/utils
        '/project/src/services/api.ts'   
      ],
      'test-project',
      '/project'
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callUrl = (fetchMock.mock.calls[0] as unknown[])[0] as string;
    expect(callUrl).toContain(encodeURIComponent('/project/src/services'));
    expect(callUrl).not.toContain(encodeURIComponent('/project/src/utils'));
  });

  it('should skip only the specific folder containing active CLAUDE.md', async () => {
    const apiResponse = {
      content: [{ text: '| #123 | 4:30 PM | 🔵 | Test | ~100 |' }]
    };
    const fetchMock = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(apiResponse)
    } as Response));
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles(
      [
        '/project/src/a/CLAUDE.md',
        '/project/src/b/CLAUDE.md',
        '/project/src/c/file.ts'
      ],
      'test-project',
      '/project'
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callUrl = (fetchMock.mock.calls[0] as unknown[])[0] as string;
    expect(callUrl).toContain(encodeURIComponent('/project/src/c'));
  });
});

describe('issue #912 - skip unsafe directories for CLAUDE.md generation', () => {

  it('only checks directory names below the project root', async () => {
    // A project that itself lives under ~/build or ~/res must still get folder CLAUDE.md files.
    for (const parent of ['build', 'res', 'node_modules']) {
      const apiResponse = {
        content: [{ text: '| #123 | 4:30 PM | 🔵 | Test | ~100 |' }]
      };
      const fetchMock = mock(() => Promise.resolve({
        ok: true,
        json: () => Promise.resolve(apiResponse)
      } as Response));
      global.fetch = fetchMock;
      const projectRoot = join(tempDir, parent, 'myapp');
      mkdirSync(join(projectRoot, 'src', 'utils'), { recursive: true });

      await updateFolderClaudeMdFiles(
        ['src/utils/file.ts'],
        'test-project',
        projectRoot
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(readFileSync(join(projectRoot, 'src', 'utils', 'CLAUDE.md'), 'utf-8')).toContain('#123');
    }
  });
});

describe('getTargetFilename', () => {
  it('should return CLAUDE.md by default', () => {
    const settings = { CLAUDE_MEM_FOLDER_USE_LOCAL_MD: 'false' } as any;
    expect(getTargetFilename(settings)).toBe('CLAUDE.md');
  });

  it('should return CLAUDE.local.md when USE_LOCAL_MD is true', () => {
    const settings = { CLAUDE_MEM_FOLDER_USE_LOCAL_MD: 'true' } as any;
    expect(getTargetFilename(settings)).toBe('CLAUDE.local.md');
  });

  it('should return CLAUDE.md when USE_LOCAL_MD is undefined', () => {
    const settings = {} as any;
    expect(getTargetFilename(settings)).toBe('CLAUDE.md');
  });
});

describe('CLAUDE.local.md support', () => {
  it('writes CLAUDE.local.md and preserves user content outside its tags', () => {
    const folderPath = join(tempDir, 'local-md-test');
    mkdirSync(folderPath, { recursive: true });
    const localMdPath = join(folderPath, 'CLAUDE.local.md');
    writeClaudeMdToFolder(folderPath, '# Recent Activity\n\nTest content', 'CLAUDE.local.md');
    expect(existsSync(localMdPath)).toBe(true);
    expect(existsSync(join(folderPath, 'CLAUDE.md'))).toBe(false);
    const initial = readFileSync(localMdPath, 'utf-8');
    expect(initial).toContain('<claude-mem-context>');
    expect(initial).toContain('Test content');
    expect(initial).toContain('</claude-mem-context>');

    writeFileSync(localMdPath, 'My personal notes\n<claude-mem-context>\nOld content\n</claude-mem-context>\nMore notes');
    writeClaudeMdToFolder(folderPath, 'New generated content', 'CLAUDE.local.md');
    const content = readFileSync(localMdPath, 'utf-8');
    expect(content).toContain('My personal notes');
    expect(content).toContain('New generated content');
    expect(content).toContain('More notes');
    expect(content).not.toContain('Old content');
  });

  it('should skip folder when either CLAUDE.md or CLAUDE.local.md was read', async () => {
    const apiResponse = {
      content: [{ text: '| #123 | 4:30 PM | 🔵 | Test | ~100 |' }]
    };
    const fetchMock = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(apiResponse)
    } as Response));
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles(
      [
        '/project/src/a/CLAUDE.md',          // Skip folder a (regular)
        '/project/src/b/CLAUDE.local.md',    // Skip folder b (local)
        '/project/src/c/file.ts'             
      ],
      'test-project',
      '/project'
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callUrl = (fetchMock.mock.calls[0] as unknown[])[0] as string;
    expect(callUrl).toContain(encodeURIComponent('/project/src/c'));
    expect(callUrl).not.toContain(encodeURIComponent('/project/src/a'));
    expect(callUrl).not.toContain(encodeURIComponent('/project/src/b'));
  });

  // Backslash is only a separator on Windows, where one batch can spell the same folder both ways.
  it.skipIf(process.platform !== 'win32')('should skip a folder whose active CLAUDE.md is spelled with the other separator', async () => {
    const fetchMock = mock(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ content: [] }) } as Response));
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles(
      ['C:\\project\\src\\a\\CLAUDE.md', 'C:/project/src/a/file.ts'],
      'test-project',
      'C:\\project'
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('skeleton CLAUDE.md deny-list (#2400)', () => {
  const ENV_KEY = 'CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST';
  let savedEnv: string | undefined;

  beforeEach(() => {
    savedEnv = process.env[ENV_KEY];
  });

  afterEach(() => {
    if (savedEnv === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = savedEnv;
    }
  });

  // API text with no parseable observation rows -> formatTimelineForClaudeMd
  // returns '' (empty/skeleton).
  const emptySkeletonResponse = {
    content: [{ text: 'no observation rows here' }],
  };

  it('does not create a new CLAUDE.md when the formatted timeline is empty', async () => {
    delete process.env[ENV_KEY];

    const folderPath = join(tempDir, 'empty-timeline');
    mkdirSync(folderPath, { recursive: true });
    const filePath = join(folderPath, 'file.ts');

    global.fetch = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(emptySkeletonResponse),
    } as Response));

    await updateFolderClaudeMdFiles([filePath], 'test-project', tempDir);

    expect(existsSync(join(folderPath, 'CLAUDE.md'))).toBe(false);
  });

  it('does NOT overwrite an existing CLAUDE.md with a skeleton when the folder matches the deny-list', async () => {
    process.env[ENV_KEY] = JSON.stringify(['**/transient']);

    const folderPath = join(tempDir, 'transient');
    mkdirSync(folderPath, { recursive: true });
    const claudeMdPath = join(folderPath, 'CLAUDE.md');
    const userContent = 'USER CONTENT — must be preserved';
    writeFileSync(claudeMdPath, userContent);
    const filePath = join(folderPath, 'file.ts');

    global.fetch = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(emptySkeletonResponse),
    } as Response));

    await updateFolderClaudeMdFiles([filePath], 'test-project', tempDir);

    // Deny-listed + empty/skeleton => injection suppressed, file untouched.
    expect(readFileSync(claudeMdPath, 'utf-8')).toBe(userContent);
  });

  it('still injects when the folder does NOT match the deny-list (default behavior unchanged)', async () => {
    process.env[ENV_KEY] = JSON.stringify(['**/some-other-dir']);

    const folderPath = join(tempDir, 'content-dir');
    mkdirSync(folderPath, { recursive: true });
    const filePath = join(folderPath, 'file.ts');

    global.fetch = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        content: [{ text: '| #123 | 4:30 PM | 🔵 | Real observation | ~100 |' }],
      }),
    } as Response));

    await updateFolderClaudeMdFiles([filePath], 'test-project', tempDir);

    const claudeMdPath = join(folderPath, 'CLAUDE.md');
    expect(existsSync(claudeMdPath)).toBe(true);
    expect(readFileSync(claudeMdPath, 'utf-8')).toContain('#123');
  });

  it('default (unset deny-list) preserves prior behavior — existing file gets the empty section rewritten', async () => {
    delete process.env[ENV_KEY];

    const folderPath = join(tempDir, 'no-denylist');
    mkdirSync(folderPath, { recursive: true });
    const claudeMdPath = join(folderPath, 'CLAUDE.md');
    writeFileSync(claudeMdPath, 'PRE-EXISTING');
    const filePath = join(folderPath, 'file.ts');

    global.fetch = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(emptySkeletonResponse),
    } as Response));

    await updateFolderClaudeMdFiles([filePath], 'test-project', tempDir);

    // With no deny-list, the existing file is still processed (the new guard is
    // a no-op), so the tagged context section is appended to the existing file.
    const content = readFileSync(claudeMdPath, 'utf-8');
    expect(content).toContain('PRE-EXISTING');
    expect(content).toContain('<claude-mem-context>');
  });
});

describe('folder list settings saved in settings.json', () => {
  const KEYS = ['CLAUDE_MEM_FOLDER_MD_EXCLUDE', 'CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST'] as const;
  let savedSettings: string | null;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedSettings = existsSync(USER_SETTINGS_PATH) ? readFileSync(USER_SETTINGS_PATH, 'utf-8') : null;
    for (const key of KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    if (savedSettings === null) rmSync(USER_SETTINGS_PATH, { force: true });
    else writeFileSync(USER_SETTINGS_PATH, savedSettings, 'utf-8');
    for (const key of KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  // settings.json is hand-edited JSON, so a list may be saved as a list or as its JSON text.
  it.each<[string, (folder: string) => unknown]>([
    ['a JSON list', folder => [folder]],
    ['the JSON text of a list', folder => JSON.stringify([folder])],
  ])('CLAUDE_MEM_FOLDER_MD_EXCLUDE written as %s excludes the folder', async (_form, value) => {
    const folderPath = join(tempDir, 'XcodeApp');
    writeFileSync(USER_SETTINGS_PATH, JSON.stringify({ CLAUDE_MEM_FOLDER_MD_EXCLUDE: value(folderPath) }), 'utf-8');
    const fetchMock = mock(() => Promise.resolve({ ok: true } as Response));
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles([join(folderPath, 'ContentView.swift')], 'test-project', tempDir);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(existsSync(join(folderPath, 'CLAUDE.md'))).toBe(false);
  });

  it('CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST written as a JSON list keeps a skeleton out', async () => {
    writeFileSync(USER_SETTINGS_PATH, JSON.stringify({ CLAUDE_MEM_FOLDER_MD_SKELETON_DENYLIST: ['**/transient'] }), 'utf-8');
    const folderPath = join(tempDir, 'transient');
    mkdirSync(folderPath, { recursive: true });
    const claudeMdPath = join(folderPath, 'CLAUDE.md');
    writeFileSync(claudeMdPath, 'USER CONTENT');
    global.fetch = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ content: [{ text: 'no observation rows here' }] }),
    } as Response));

    await updateFolderClaudeMdFiles([join(folderPath, 'file.ts')], 'test-project', tempDir);

    expect(readFileSync(claudeMdPath, 'utf-8')).toBe('USER CONTENT');
  });
});

describe('observation count setting in updateFolderClaudeMdFiles (#5507)', () => {
  const ENV_KEY = 'CLAUDE_MEM_CONTEXT_OBSERVATIONS';
  let savedEnv: string | undefined;

  beforeEach(() => {
    savedEnv = process.env[ENV_KEY];
  });

  afterEach(() => {
    if (savedEnv === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = savedEnv;
    }
  });

  const apiResponse = {
    content: [{ text: '| #123 | 4:30 PM | 🔵 | Test observation | ~100 |' }],
  };

  it('fetches and writes nothing when the count is 0', async () => {
    process.env[ENV_KEY] = '0';
    const folderPath = join(tempDir, 'zero-count');
    const fetchMock = mock(() => Promise.resolve({ ok: true, json: () => Promise.resolve(apiResponse) } as Response));
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles([join(folderPath, 'test.ts')], 'test-project');

    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(existsSync(join(folderPath, 'CLAUDE.md'))).toBe(false);
  });

  it('passes a configured nonzero count through as the fetch limit', async () => {
    process.env[ENV_KEY] = '7';
    const folderPath = join(tempDir, 'seven-count');
    const fetchMock = mock((_url: string) => Promise.resolve({ ok: true, json: () => Promise.resolve(apiResponse) } as Response));
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles([join(folderPath, 'test.ts')], 'test-project');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('&limit=7&');
  });
});

describe('updateFolderClaudeMdFiles failure visibility and retry (#6182 follow-up)', () => {
  const goodResponse = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ content: [{ text: '| #123 | 4:30 PM | 🔵 | Test observation | ~100 |' }] }),
  } as Response);

  const errorLogsFor = (folderPath: string) =>
    loggerErrorCalls.filter(args => (args[2] as { folderPath?: string })?.folderPath === folderPath);
  const retryLogsFor = (folderPath: string) =>
    loggerWarnCalls.filter(args => String(args[1]).includes('Retrying CLAUDE.md update') && (args[2] as { folderPath?: string })?.folderPath === folderPath);

  beforeEach(() => {
    loggerWarnCalls.length = 0;
    loggerErrorCalls.length = 0;
  });

  it('logs a per-folder failure with the folder path and still updates the other folders', async () => {
    const folderA = join(tempDir, 'retry-json-a');
    const folderB = join(tempDir, 'retry-json-b');
    mkdirSync(folderA, { recursive: true });
    mkdirSync(folderB, { recursive: true });

    global.fetch = mock((url: string) => {
      if (String(url).includes(encodeURIComponent(folderA))) {
        return Promise.resolve({ ok: true, json: () => Promise.reject(new Error('Unexpected token')) } as Response);
      }
      return goodResponse();
    });

    await expect(updateFolderClaudeMdFiles(
      [join(folderA, 'a.ts'), join(folderB, 'b.ts')],
      'retry-json-project'
    )).resolves.toBeUndefined();

    expect(existsSync(join(folderB, 'CLAUDE.md'))).toBe(true);
    expect(existsSync(join(folderA, 'CLAUDE.md'))).toBe(false);
    const failures = errorLogsFor(folderA);
    expect(failures.length).toBe(1);
    expect(String(failures[0][1])).toContain('Failed to update');
    expect((failures[0][2] as { errorMessage?: string }).errorMessage).toContain('Unexpected token');
  });

  it('retries a failed folder on the next observation for it and clears the mark on success', async () => {
    const folderA = join(tempDir, 'retry-flow-a');
    mkdirSync(folderA, { recursive: true });

    let failA = true;
    global.fetch = mock((url: string) => {
      if (failA && String(url).includes(encodeURIComponent(folderA))) {
        return Promise.resolve({ ok: true, json: () => Promise.reject(new Error('Unexpected token')) } as Response);
      }
      return goodResponse();
    });

    // First observation: the update fails and the folder is remembered.
    await updateFolderClaudeMdFiles([join(folderA, 'a.ts')], 'retry-flow-project');
    expect(existsSync(join(folderA, 'CLAUDE.md'))).toBe(false);
    expect(retryLogsFor(folderA).length).toBe(0);

    // Next observation for the folder: the retry is logged as a retry and succeeds.
    failA = false;
    await updateFolderClaudeMdFiles([join(folderA, 'a.ts')], 'retry-flow-project');
    expect(retryLogsFor(folderA).length).toBe(1);
    expect(existsSync(join(folderA, 'CLAUDE.md'))).toBe(true);

    // A later observation no longer logs a retry: the success cleared the mark.
    loggerWarnCalls.length = 0;
    await updateFolderClaudeMdFiles([join(folderA, 'a.ts')], 'retry-flow-project');
    expect(retryLogsFor(folderA).length).toBe(0);
  });

  it('logs and remembers a folder whose write fails, without blocking other folders', async () => {
    const folderA = join(tempDir, 'retry-write-a');
    const folderB = join(tempDir, 'retry-write-b');
    // A directory where the CLAUDE.md file belongs: the read inside the write throws.
    mkdirSync(join(folderA, 'CLAUDE.md'), { recursive: true });
    mkdirSync(folderB, { recursive: true });

    global.fetch = mock(() => goodResponse());

    await expect(updateFolderClaudeMdFiles(
      [join(folderA, 'a.ts'), join(folderB, 'b.ts')],
      'retry-write-project'
    )).resolves.toBeUndefined();

    expect(existsSync(join(folderB, 'CLAUDE.md'))).toBe(true);
    expect(errorLogsFor(folderA).length).toBe(1);

    // Remove the blockage: the next observation for the folder retries and writes.
    rmSync(join(folderA, 'CLAUDE.md'), { recursive: true, force: true });
    await updateFolderClaudeMdFiles([join(folderA, 'a.ts')], 'retry-write-project');
    expect(retryLogsFor(folderA).length).toBe(1);
    expect(readFileSync(join(folderA, 'CLAUDE.md'), 'utf-8')).toContain('Recent Activity');
  });

  it('caps the remembered failures per project, dropping the oldest marks first', async () => {
    const project = 'retry-cap-project';
    const folderCount = 102;
    const folders: string[] = [];
    for (let i = 0; i < folderCount; i++) {
      const folder = join(tempDir, `retry-cap-${i}`);
      mkdirSync(folder, { recursive: true });
      folders.push(folder);
    }

    // Every folder's update fails, so every folder gets marked.
    global.fetch = mock(() => Promise.resolve({
      ok: true,
      json: () => Promise.reject(new Error('Unexpected token')),
    } as Response));
    await updateFolderClaudeMdFiles(
      folders.map(folder => join(folder, 'f.ts')),
      project
    );
    for (const folder of folders) {
      expect(errorLogsFor(folder).length).toBe(1);
    }

    // The cap keeps the newest 100 marks: the two oldest folders were
    // dropped, so touching them again runs the update without a retry log,
    // while the newest folder is still remembered and logged as a retry.
    global.fetch = mock(() => goodResponse());
    loggerWarnCalls.length = 0;
    await updateFolderClaudeMdFiles(
      [join(folders[0], 'f.ts'), join(folders[folderCount - 1], 'f.ts')],
      project
    );
    expect(retryLogsFor(folders[0]).length).toBe(0);
    expect(retryLogsFor(folders[folderCount - 1]).length).toBe(1);
    expect(existsSync(join(folders[0], 'CLAUDE.md'))).toBe(true);
    expect(existsSync(join(folders[folderCount - 1], 'CLAUDE.md'))).toBe(true);
  });
});

describe('Windows path normalization, root guards, and tilde excludes in updateFolderClaudeMdFiles', () => {
  const ENV_EXCLUDE = 'CLAUDE_MEM_FOLDER_MD_EXCLUDE';
  let savedExclude: string | undefined;

  const okResponse = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ content: [{ text: '| #123 | 4:30 PM | 🔵 | Test observation | ~100 |' }] }),
  } as Response);

  beforeEach(() => {
    savedExclude = process.env[ENV_EXCLUDE];
    process.env[ENV_EXCLUDE] = '[]';
  });

  afterEach(() => {
    if (savedExclude === undefined) {
      delete process.env[ENV_EXCLUDE];
    } else {
      process.env[ENV_EXCLUDE] = savedExclude;
    }
  });

  it('accepts Windows drive-letter and folder-case differences against projectRoot and deduplicates the folder', async () => {
    const fetchMock = mock(() => okResponse());
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles(
      ['c:\\cmem-win-repo\\src\\a.ts', 'C:\\Cmem-Win-Repo\\SRC\\b.ts'],
      'test-project',
      'C:\\cmem-win-repo'
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callUrl = (fetchMock.mock.calls[0] as unknown[])[0] as string;
    expect(new URL(callUrl).searchParams.get('filePath')?.toLowerCase()).toBe('c:\\cmem-win-repo\\src');

    fetchMock.mockClear();
    await updateFolderClaudeMdFiles(
      ['D:\\cmem-win-repo\\src\\a.ts', 'c:\\cmem-win-repo-other\\src\\a.ts'],
      'test-project',
      'C:\\cmem-win-repo'
    );
    expect(fetchMock).not.toHaveBeenCalled();

    if (process.platform !== 'win32') {
      fetchMock.mockClear();
      await updateFolderClaudeMdFiles(['/Cmem-Posix-Repo/src/a.ts'], 'test-project', '/cmem-posix-repo');
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it('skips a folder when an active CLAUDE.md or CLAUDE.local.md differs in drive, folder, or filename casing on Windows', async () => {
    const fetchMock = mock(() => okResponse());
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles(
      ['c:\\cmem-win-repo\\src\\CLAUDE.md', 'C:\\cmem-win-repo\\src\\a.ts'],
      'test-project',
      'C:\\cmem-win-repo'
    );
    expect(fetchMock).not.toHaveBeenCalled();

    await updateFolderClaudeMdFiles(
      ['C:\\Cmem-Win-Repo\\SRC\\claude.md', 'c:/cmem-win-repo/src/a.ts'],
      'test-project',
      'C:\\cmem-win-repo'
    );
    expect(fetchMock).not.toHaveBeenCalled();

    await updateFolderClaudeMdFiles(
      ['c:\\cmem-win-repo\\src\\Claude.Local.md', 'C:\\cmem-win-repo\\src\\a.ts'],
      'test-project',
      'C:\\cmem-win-repo'
    );
    expect(fetchMock).not.toHaveBeenCalled();

    if (process.platform !== 'win32') {
      await updateFolderClaudeMdFiles(
        ['/cmem-posix-repo/src/claude.md', '/cmem-posix-repo/src/a.ts'],
        'test-project',
        '/cmem-posix-repo'
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const callUrl = (fetchMock.mock.calls[0] as unknown[])[0] as string;
      expect(new URL(callUrl).searchParams.get('filePath')).toBe('/cmem-posix-repo/src');
    }
  });

  it('matches CLAUDE_MEM_FOLDER_MD_EXCLUDE case-insensitively on Windows and expands tilde home paths', async () => {
    const fetchMock = mock(() => okResponse());
    global.fetch = fetchMock;

    process.env[ENV_EXCLUDE] = JSON.stringify(['C:\\cmem-win-repo\\secret']);
    await updateFolderClaudeMdFiles(
      ['c:\\cmem-win-repo\\secret\\a.ts', 'c:\\cmem-win-repo\\SECRET\\nested\\b.ts'],
      'test-project',
      'C:\\cmem-win-repo'
    );
    expect(fetchMock).not.toHaveBeenCalled();

    await updateFolderClaudeMdFiles(
      ['c:\\cmem-win-repo\\secret-other\\a.ts'],
      'test-project',
      'C:\\cmem-win-repo'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockClear();
    const home = homedir();
    process.env[ENV_EXCLUDE] = JSON.stringify(['~/cmem-tilde-exclude-fixture']);
    await updateFolderClaudeMdFiles(
      ['cmem-tilde-exclude-fixture/a.ts', 'cmem-tilde-exclude-fixture/sub/b.ts'],
      'test-project',
      home
    );
    expect(fetchMock).not.toHaveBeenCalled();

    await updateFolderClaudeMdFiles(
      ['cmem-tilde-exclude-other/a.ts'],
      'test-project',
      home
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockClear();
    process.env[ENV_EXCLUDE] = JSON.stringify(['C:\\']);
    await updateFolderClaudeMdFiles(
      ['c:\\cmem-win-repo\\src\\a.ts'],
      'test-project',
      'C:\\cmem-win-repo'
    );
    expect(fetchMock).not.toHaveBeenCalled();

    await updateFolderClaudeMdFiles(
      ['D:\\cmem-win-repo\\src\\a.ts'],
      'test-project',
      'D:\\cmem-win-repo'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    if (process.platform !== 'win32') {
      fetchMock.mockClear();
      process.env[ENV_EXCLUDE] = JSON.stringify(['/cmem-posix-repo/secret']);
      await updateFolderClaudeMdFiles(
        ['/cmem-posix-repo/Secret/a.ts'],
        'test-project',
        '/cmem-posix-repo'
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('treats Windows drive roots like POSIX root without rejecting children under drive-root projects', async () => {
    const fetchMock = mock(() => okResponse());
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles(['C:\\file.ts'], 'test-project', 'C:\\');
    await updateFolderClaudeMdFiles(['C:\\file.ts'], 'test-project');
    expect(fetchMock).not.toHaveBeenCalled();

    await updateFolderClaudeMdFiles(['c:\\cmem-win-src\\a.ts'], 'test-project', 'C:\\');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callUrl = (fetchMock.mock.calls[0] as unknown[])[0] as string;
    expect(new URL(callUrl).searchParams.get('filePath')?.toLowerCase()).toBe('c:\\cmem-win-src');

    fetchMock.mockClear();
    await updateFolderClaudeMdFiles(['D:\\cmem-win-src\\a.ts'], 'test-project', 'C:\\');
    expect(fetchMock).not.toHaveBeenCalled();

    if (process.platform !== 'win32') {
      fetchMock.mockClear();
      await updateFolderClaudeMdFiles(['/file.ts'], 'test-project', '/');
      expect(fetchMock).not.toHaveBeenCalled();

      await updateFolderClaudeMdFiles(['/cmem-posix-src/a.ts'], 'test-project', '/');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const posixUrl = (fetchMock.mock.calls[0] as unknown[])[0] as string;
      expect(new URL(posixUrl).searchParams.get('filePath')).toBe('/cmem-posix-src');
    }
  });

  it('handles case-variant unsafe directories on Windows while allowing projects checked out under them', async () => {
    const fetchMock = mock(() => okResponse());
    global.fetch = fetchMock;

    await updateFolderClaudeMdFiles(
      ['c:\\cmem-win-repo\\Node_Modules\\pkg\\index.js'],
      'test-project',
      'C:\\cmem-win-repo'
    );
    expect(fetchMock).not.toHaveBeenCalled();

    await updateFolderClaudeMdFiles(
      ['c:\\build\\cmem-win-app\\src\\a.ts'],
      'test-project',
      'C:\\build\\cmem-win-app'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callUrl = (fetchMock.mock.calls[0] as unknown[])[0] as string;
    expect(new URL(callUrl).searchParams.get('filePath')?.toLowerCase()).toBe('c:\\build\\cmem-win-app\\src');
  });
});
