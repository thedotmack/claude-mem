import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeStrayClaudeMemPaths } from '../../src/npx-cli/commands/uninstall.js';

describe('uninstall: cached package and MCP logs', () => {
  let fixture: string;
  let originalConfigDir: string | undefined;

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'claude-mem-uninstall-caches-'));
    originalConfigDir = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = join(fixture, 'claude');
  });

  afterEach(() => {
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir;
    rmSync(fixture, { recursive: true, force: true });
  });

  it.each([
    ['darwin', ['home', 'Library', 'Caches', 'claude-cli-nodejs']],
    ['win32', ['local', 'claude-cli-nodejs', 'Cache']],
    ['linux', ['xdg', 'claude-cli-nodejs']],
  ] as const)('removes only claude-mem from the caches on %s', (platform, cache) => {
    const npm = join(fixture, 'npm', '_npx', 'abc', 'node_modules');
    const logs = join(fixture, ...cache, 'my-project');
    const ours = [join(npm, 'claude-mem'), join(logs, 'mcp-logs-plugin-claude-mem-mcp-search')];
    const others = [join(npm, 'other'), join(logs, 'mcp-logs-github')];
    for (const dir of [...ours, ...others]) mkdirSync(dir, { recursive: true });

    const env = {
      npm_config_cache: join(fixture, 'npm'),
      LOCALAPPDATA: join(fixture, 'local'),
      XDG_CACHE_HOME: join(fixture, 'xdg'),
    };
    expect(removeStrayClaudeMemPaths(join(fixture, 'home'), env, platform)).toBe(2);

    expect([...ours, ...others].map((dir) => existsSync(dir))).toEqual([false, false, true, true]);
  });
});
