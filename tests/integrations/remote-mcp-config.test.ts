import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DEFAULT_REMOTE_MCP_URL,
  connectDetectedRemoteAgents,
  normalizeRemoteAgentId,
} from '../../src/services/integrations/remote-mcp-config.js';

const TOKEN = 'cm_pro_readonly_mcp_token_123456';
let homeDir: string;

beforeEach(() => {
  homeDir = mkdtempSync(path.join(tmpdir(), 'cmem-remote-mcp-'));
});

afterEach(() => {
  rmSync(homeDir, { recursive: true, force: true });
});

describe('remote-mcp-config safe auto-connect across all 8 detected agents', () => {
  it('normalizes Core IDE aliases cleanly', () => {
    expect(normalizeRemoteAgentId('codex-cli')).toBe('codex');
    expect(normalizeRemoteAgentId('copilot-vscode')).toBe('vscode');
    expect(normalizeRemoteAgentId('antigravity-cli')).toBe('antigravity');
    expect(normalizeRemoteAgentId('unknown-agent')).toBeNull();
  });

  it('merges all 8 agents without clobbering existing servers or local claude-mem, creates .bak.cmem, and sets 0600', () => {
    // Seed existing sibling + local `claude-mem` servers across agents.
    mkdirSync(path.join(homeDir, '.cursor'), { recursive: true });
    writeFileSync(path.join(homeDir, '.cursor', 'mcp.json'), JSON.stringify({
      mcpServers: {
        'claude-mem': { command: '/usr/local/bin/node', args: ['/path/to/mcp-server.cjs'] },
        postgres: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-postgres'] },
      },
    }, null, 2));

    mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
    writeFileSync(path.join(homeDir, '.codex', 'config.toml'), [
      '# user comment stays',
      'model = "gpt-5"',
      '',
      '[mcp_servers.existing_tool]',
      'command = "python3"',
      '',
    ].join('\n'));

    mkdirSync(path.join(homeDir, '.gemini', 'antigravity'), { recursive: true });
    mkdirSync(path.join(homeDir, '.gemini', 'config'), { recursive: true });
    mkdirSync(path.join(homeDir, '.config', 'opencode'), { recursive: true });
    writeFileSync(path.join(homeDir, '.config', 'opencode', 'opencode.json'), JSON.stringify({
      mcp: { 'claude-mem': { type: 'local', command: ['node', '/mcp-server.cjs'] } },
    }, null, 2));

    const receipts = connectDetectedRemoteAgents({
      agents: ['claude-code', 'cursor', 'codex-cli', 'antigravity', 'windsurf', 'copilot-vscode', 'opencode', 'gemini-cli'],
      mcpToken: TOKEN,
      accountKind: 'cloud_sync',
      homeDir,
      env: {},
      platform: 'darwin',
    });

    expect(receipts).toHaveLength(8);
    expect(receipts.every((r) => r.status === 'connected')).toBe(true);

    // Cursor preserved both local `claude-mem` and sibling `postgres`, created backup, mode 0600.
    const cursorPath = path.join(homeDir, '.cursor', 'mcp.json');
    const cursorJson = JSON.parse(readFileSync(cursorPath, 'utf8'));
    expect(cursorJson.mcpServers['claude-mem'].command).toBe('/usr/local/bin/node');
    expect(cursorJson.mcpServers.postgres.command).toBe('npx');
    expect(cursorJson.mcpServers.cmem).toEqual({
      url: DEFAULT_REMOTE_MCP_URL,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(existsSync(`${cursorPath}.bak.cmem`)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(cursorPath).mode & 0o777).toBe(0o600);
    }

    // Claude Code
    const claudeJson = JSON.parse(readFileSync(path.join(homeDir, '.claude.json'), 'utf8'));
    expect(claudeJson.mcpServers.cmem).toEqual({
      type: 'http',
      url: DEFAULT_REMOTE_MCP_URL,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });

    // Codex TOML preserved comments + sibling table
    const codexToml = readFileSync(path.join(homeDir, '.codex', 'config.toml'), 'utf8');
    expect(codexToml).toContain('# user comment stays');
    expect(codexToml).toContain('[mcp_servers.existing_tool]');
    expect(codexToml).toContain('[mcp_servers.cmem]');
    expect(codexToml).toContain(`url = "${DEFAULT_REMOTE_MCP_URL}"`);
    expect(codexToml).toContain(`http_headers = { "Authorization" = "Bearer ${TOKEN}" }`);

    // Antigravity (both existing directories updated with serverUrl)
    for (const sub of ['antigravity', 'config']) {
      const agy = JSON.parse(readFileSync(path.join(homeDir, '.gemini', sub, 'mcp_config.json'), 'utf8'));
      expect(agy.mcpServers.cmem).toEqual({
        serverUrl: DEFAULT_REMOTE_MCP_URL,
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
    }

    // Windsurf
    const ws = JSON.parse(readFileSync(path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'), 'utf8'));
    expect(ws.mcpServers.cmem).toEqual({
      serverUrl: DEFAULT_REMOTE_MCP_URL,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });

    // VS Code uses top-level `servers` (not `mcpServers`)
    const vscodePath = path.join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'mcp.json');
    const vscode = JSON.parse(readFileSync(vscodePath, 'utf8'));
    expect(vscode.servers.cmem).toEqual({
      type: 'http',
      url: DEFAULT_REMOTE_MCP_URL,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(vscode.mcpServers).toBeUndefined();

    // OpenCode V1
    const oc = JSON.parse(readFileSync(path.join(homeDir, '.config', 'opencode', 'opencode.json'), 'utf8'));
    expect(oc.mcp['claude-mem'].type).toBe('local');
    expect(oc.mcp.cmem).toEqual({
      type: 'remote',
      url: DEFAULT_REMOTE_MCP_URL,
      headers: { Authorization: `Bearer ${TOKEN}` },
      enabled: true,
    });

    // Gemini CLI uses `httpUrl`
    const gem = JSON.parse(readFileSync(path.join(homeDir, '.gemini', 'settings.json'), 'utf8'));
    expect(gem.mcpServers.cmem).toEqual({
      httpUrl: DEFAULT_REMOTE_MCP_URL,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });

    // Idempotent second run updates token cleanly
    const second = connectDetectedRemoteAgents({
      agents: ['cursor', 'codex'],
      mcpToken: 'cm_pro_rotated_token_999',
      accountKind: 'cloud_sync',
      homeDir,
      env: {},
      platform: 'darwin',
    });
    expect(second.map((r) => r.status)).toEqual(['updated', 'updated']);
    expect(readFileSync(path.join(homeDir, '.codex', 'config.toml'), 'utf8')).toContain('cm_pro_rotated_token_999');
  });

  it('never writes static or unauthenticated URLs for TeamBrain seat-only accounts', () => {
    const receipts = connectDetectedRemoteAgents({
      agents: ['cursor', 'claude-code', 'codex'],
      mcpToken: TOKEN,
      accountKind: 'teambrain_seat',
      homeDir,
      env: {},
      platform: 'darwin',
    });
    expect(receipts.every((r) => r.status === 'needs_oauth')).toBe(true);
    expect(existsSync(path.join(homeDir, '.cursor', 'mcp.json'))).toBe(false);
    expect(existsSync(path.join(homeDir, '.claude.json'))).toBe(false);
    expect(existsSync(path.join(homeDir, '.codex', 'config.toml'))).toBe(false);
  });

  it('preserves custom cmem endpoints (JSON & TOML) and skips JSONC files with comments', () => {
    mkdirSync(path.join(homeDir, '.cursor'), { recursive: true });
    writeFileSync(path.join(homeDir, '.cursor', 'mcp.json'), JSON.stringify({
      mcpServers: { cmem: { url: 'https://staging.example.com/api/mcp' } },
    }, null, 2));

    mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
    const customToml = '[mcp_servers.cmem]\nurl = "https://staging.example.com/api/mcp"\n';
    writeFileSync(path.join(homeDir, '.codex', 'config.toml'), customToml);

    mkdirSync(path.join(homeDir, '.gemini'), { recursive: true });
    const jsonc = '{\n  // keep my comment\n  "mcpServers": {},\n}\n';
    writeFileSync(path.join(homeDir, '.gemini', 'settings.json'), jsonc);

    const receipts = connectDetectedRemoteAgents({
      agents: ['cursor', 'codex', 'gemini-cli'],
      mcpToken: TOKEN,
      accountKind: 'pro',
      homeDir,
      env: {},
      platform: 'darwin',
    });

    expect(receipts.map((r) => [r.normalizedId, r.status])).toEqual([
      ['cursor', 'preserved_custom'],
      ['codex', 'preserved_custom'],
      ['gemini-cli', 'skipped_jsonc'],
    ]);
    expect(JSON.parse(readFileSync(path.join(homeDir, '.cursor', 'mcp.json'), 'utf8')).mcpServers.cmem.url)
      .toBe('https://staging.example.com/api/mcp');
    expect(readFileSync(path.join(homeDir, '.codex', 'config.toml'), 'utf8')).toBe(customToml);
    expect(readFileSync(path.join(homeDir, '.gemini', 'settings.json'), 'utf8')).toBe(jsonc);
  });

  it('supports OpenCode V2 mcp.servers layout', () => {
    mkdirSync(path.join(homeDir, '.config', 'opencode'), { recursive: true });
    writeFileSync(path.join(homeDir, '.config', 'opencode', 'opencode.json'), JSON.stringify({
      mcp: { servers: { 'claude-mem': { type: 'local', command: ['node', '/mcp.cjs'] } } },
    }, null, 2));

    const [receipt] = connectDetectedRemoteAgents({
      agents: ['opencode'],
      mcpToken: TOKEN,
      accountKind: 'cloud_sync',
      homeDir,
      env: {},
      platform: 'linux',
    });
    expect(receipt.status).toBe('connected');
    const oc = JSON.parse(readFileSync(path.join(homeDir, '.config', 'opencode', 'opencode.json'), 'utf8'));
    expect(oc.mcp.servers.cmem).toEqual({
      type: 'remote',
      url: DEFAULT_REMOTE_MCP_URL,
      headers: { Authorization: `Bearer ${TOKEN}` },
      enabled: true,
    });
  });
});
