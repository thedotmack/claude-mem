import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configureCursorMcp, writeCursorRegistry } from '../../src/utils/cursor-utils.js';

// Cursor's mcp.json holds every MCP server the user configured. The installer
// reads it, adds claude-mem and writes it back; an interrupted in-place write
// would truncate the file and cost the user all of those servers, which is what
// the parse guard in configureCursorMcp already tries to prevent. A temp file
// plus rename replaces the file, so a reader sees either the old bytes or the
// new ones. Same check as tests/integrations/windsurf-config-atomic-writes.
describe('Cursor user config is written atomically', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'cursor-atomic-'));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  const replaced = (before: ReturnType<typeof statSync>, after: ReturnType<typeof statSync>) =>
    before.ino !== after.ino || before.birthtimeMs !== after.birthtimeMs;

  it('replaces mcp.json instead of truncating it in place', () => {
    const mcpJsonPath = path.join(tmp, '.cursor', 'mcp.json');
    mkdirSync(path.dirname(mcpJsonPath), { recursive: true });
    writeFileSync(mcpJsonPath, `${JSON.stringify({
      mcpServers: { 'my-server': { command: 'node', args: ['/opt/my-server.js'] } },
    }, null, 2)}\n`);

    const before = statSync(mcpJsonPath);
    configureCursorMcp(mcpJsonPath, '/opt/claude-mem/mcp-server.cjs');
    const after = statSync(mcpJsonPath);

    expect(replaced(before, after)).toBe(true);
    // The user's other servers survive the rewrite.
    expect(JSON.parse(readFileSync(mcpJsonPath, 'utf-8'))).toEqual({
      mcpServers: {
        'my-server': { command: 'node', args: ['/opt/my-server.js'] },
        'claude-mem': { command: 'node', args: ['/opt/claude-mem/mcp-server.cjs'] },
      },
    });
  });

  it('replaces the project registry instead of truncating it in place', () => {
    const registryFile = path.join(tmp, '.claude-mem', 'cursor-projects.json');
    writeCursorRegistry(registryFile, {
      first: { workspacePath: '/tmp/first', installedAt: '2026-01-01T00:00:00.000Z' },
    });

    const before = statSync(registryFile);
    writeCursorRegistry(registryFile, {
      first: { workspacePath: '/tmp/first', installedAt: '2026-01-01T00:00:00.000Z' },
      second: { workspacePath: '/tmp/second', installedAt: '2026-01-02T00:00:00.000Z' },
    });
    const after = statSync(registryFile);

    expect(replaced(before, after)).toBe(true);
    expect(Object.keys(JSON.parse(readFileSync(registryFile, 'utf-8')))).toEqual(['first', 'second']);
  });
});
