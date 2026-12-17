import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { type CursorMcpConfig } from '../src/utils/cursor-utils';
// Cursor's mcp.json is written through the Library (CursorHooksInstaller → wire-gateway/library).
import { configureCursorMcpFile as configureCursorMcp } from '../src/services/integrations/CursorHooksInstaller';

describe('Cursor MCP Configuration', () => {
  let tempDir: string;
  let mcpJsonPath: string;
  const mcpServerPath = '/path/to/mcp-server.cjs';

  beforeEach(() => {
    tempDir = join(tmpdir(), `cursor-mcp-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    mcpJsonPath = join(tempDir, '.cursor', 'mcp.json');
  });

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  describe('configureCursorMcp', () => {

    it('adds claude-mem server with correct structure', () => {
      configureCursorMcp(mcpJsonPath, mcpServerPath);

      const config: CursorMcpConfig = JSON.parse(readFileSync(mcpJsonPath, 'utf-8'));

      expect(config.mcpServers).toBeDefined();
      expect(config.mcpServers['claude-mem']).toBeDefined();
      expect(config.mcpServers['claude-mem'].command).toBe('node');
      expect(config.mcpServers['claude-mem'].args).toEqual([mcpServerPath]);
    });

    it('updates existing claude-mem server path', () => {
      configureCursorMcp(mcpJsonPath, '/old/path.cjs');

      const newPath = '/new/path.cjs';
      configureCursorMcp(mcpJsonPath, newPath);

      const config: CursorMcpConfig = JSON.parse(readFileSync(mcpJsonPath, 'utf-8'));

      expect(config.mcpServers['claude-mem'].args).toEqual([newPath]);
    });

    it('adds to a commented (JSONC) mcp.json in place, keeping the user\'s comments and servers', () => {
      mkdirSync(join(tempDir, '.cursor'), { recursive: true });
      const userConfig = `{
  // my servers
  "mcpServers": { "github": { "command": "npx", "args": ["github-mcp"] } },
}`;
      writeFileSync(mcpJsonPath, userConfig);

      configureCursorMcp(mcpJsonPath, mcpServerPath);
      const written = readFileSync(mcpJsonPath, 'utf-8');
      expect(written).toContain('// my servers');
      expect(written).toContain('"github": { "command": "npx", "args": ["github-mcp"] }');
      expect(written).toContain(JSON.stringify(mcpServerPath));
    });

    it('refuses to overwrite an mcp.json that is not JSON at all', () => {
      mkdirSync(join(tempDir, '.cursor'), { recursive: true });
      writeFileSync(mcpJsonPath, '{ not json');

      expect(() => configureCursorMcp(mcpJsonPath, mcpServerPath)).toThrow(/left as it is/);
      expect(readFileSync(mcpJsonPath, 'utf-8')).toBe('{ not json');
    });

    it('handles mcp.json with missing mcpServers key', () => {
      mkdirSync(join(tempDir, '.cursor'), { recursive: true });
      writeFileSync(mcpJsonPath, '{}');

      configureCursorMcp(mcpJsonPath, mcpServerPath);

      const config: CursorMcpConfig = JSON.parse(readFileSync(mcpJsonPath, 'utf-8'));
      expect(config.mcpServers['claude-mem']).toBeDefined();
    });
  });

});
