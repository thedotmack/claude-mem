import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, parse } from 'node:path';
import { nestedScopeBetween, readWorkspaceChats, workspaceScope } from '../../../src/services/history-import/workspace.js';

test('workspace discovery checks real checkout paths, nested repositories and exclusions', () => {
  const base = mkdtempSync(join(tmpdir(), 'dated-import-scope-'));
  try {
    const root = join(base, 'owner', 'app');
    const other = join(base, 'other', 'app');
    const sub = join(root, 'src');
    const privateDir = join(root, 'private');
    const nested = join(root, 'vendor', 'module');
    for (const dir of [other, sub, privateDir, join(nested, '.git')]) mkdirSync(dir, { recursive: true });
    const scope = workspaceScope(root, privateDir);
    expect(scope.accepts(root)).toBe(true);
    expect(scope.accepts(sub)).toBe(true);
    expect(scope.accepts(other)).toBe(false);
    expect(scope.accepts(join(root, 'missing'))).toBe(false);
    expect(scope.accepts('app')).toBe(false);
    expect(scope.accepts('')).toBe(false);
    expect(scope.accepts(privateDir)).toBe(false);
    expect(scope.accepts(nested)).toBe(false);
    const link = join(root, 'external');
    symlinkSync(other, link, process.platform === 'win32' ? 'junction' : 'dir');
    expect(scope.accepts(link)).toBe(false);
    expect(() => workspaceScope(homedir(), '')).toThrow();
    expect(() => workspaceScope(parse(root).root, '')).toThrow();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a live Claude Code session whose last line was cut off still yields its complete turns', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dated-import-torn-')));
  const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME,
    CLAUDE_MEM_EXCLUDED_PROJECTS: process.env.CLAUDE_MEM_EXCLUDED_PROJECTS };
  try {
    const workspace = join(base, 'app');
    const sessionDir = join(base, 'claude', 'projects', 'app');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(sessionDir, { recursive: true });
    mkdirSync(join(base, 'codex'));
    process.env.CLAUDE_CONFIG_DIR = join(base, 'claude');
    process.env.CODEX_HOME = join(base, 'codex');
    process.env.CLAUDE_MEM_EXCLUDED_PROJECTS = '';
    const now = Date.now();
    // Structural rows only: identity, cwd, time and a placeholder body.
    const turn = (uuid: string, type: 'user' | 'assistant', at: number) => JSON.stringify({
      type, sessionId: 'session-1', uuid, cwd: workspace, timestamp: new Date(at).toISOString(),
      message: { content: [{ type: 'text', text: 'row ' + uuid }] },
    });
    writeFileSync(join(sessionDir, 'session-1.jsonl'),
      [turn('u1', 'user', now - 3_000), turn('a1', 'assistant', now - 2_000), '{"type":"user","sessionId":"sess'].join('\n'));

    const result = await readWorkspaceChats(workspace, now);
    expect(result.unreadable).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.chats.flatMap(chat => chat.messages.map(message => message.id))).toEqual(['u1', 'a1']);
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    rmSync(base, { recursive: true, force: true });
  }
});

function flipDriveCase(filePath: string): string {
  if (!/^[A-Za-z]:/.test(filePath)) return filePath;
  const drive = filePath[0];
  return (drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase()) + filePath.slice(1);
}

test('workspace discovery canonicalizes path casing on case-insensitive filesystems', () => {
  const base = mkdtempSync(join(tmpdir(), 'dated-import-case-'));
  try {
    const plain = join(base, 'PlainApp');
    const plainSub = join(plain, 'Src');
    const plainAlt = join(base, 'plainapp');
    const plainSubAlt = join(plainAlt, 'src');
    mkdirSync(plainSub, { recursive: true });
    if (!existsSync(plainAlt)) return; // Case-sensitive filesystem (e.g. Linux ext4).

    // Non-git workspace: mismatched folder/drive casing must accept without hanging.
    const plainScope = workspaceScope(plain, '');
    expect(plainScope.accepts(plainAlt)).toBe(true);
    expect(plainScope.accepts(plainSubAlt)).toBe(true);
    if (process.platform === 'win32') {
      expect(plainScope.accepts(flipDriveCase(plain))).toBe(true);
      expect(plainScope.accepts(flipDriveCase(plainSub))).toBe(true);
    }

    // Git repository: opening with alternate casing (e.g. lowercase drive letter on Windows)
    // must still accept the repo root and its subdirectories instead of treating its own .git as nested.
    const repo = join(base, 'GitRepo');
    const repoSub = join(repo, 'src');
    mkdirSync(repoSub, { recursive: true });
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    const repoInput = process.platform === 'win32' ? flipDriveCase(repo) : join(base, 'gitrepo');
    const repoSubInput = join(repoInput, 'src');
    const repoScope = workspaceScope(repoInput, '');
    expect(repoScope.accepts(repoInput)).toBe(true);
    expect(repoScope.accepts(repoSubInput)).toBe(true);

    // Home directory guard must still reject alternate drive-letter casing on Windows.
    if (process.platform === 'win32') {
      expect(() => workspaceScope(flipDriveCase(homedir()), '')).toThrow();
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}, 5_000);

test('a membership walk that never meets the workspace root fails closed instead of looping', () => {
  const base = mkdtempSync(join(tmpdir(), 'dated-import-walk-'));
  try {
    const dir = join(base, 'app', 'src');
    mkdirSync(dir, { recursive: true });
    // A root that is no ancestor of dir: the walk reaches the filesystem root first.
    expect(nestedScopeBetween(join(base, 'App'), dir)).toBe(true);
    expect(nestedScopeBetween(join(base, 'app'), dir)).toBe(false);
    mkdirSync(join(base, 'app', 'src', '.git'));
    expect(nestedScopeBetween(join(base, 'app'), dir)).toBe(true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}, 5_000);
