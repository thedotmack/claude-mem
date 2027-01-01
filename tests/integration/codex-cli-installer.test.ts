import { describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  hasDeprecatedCodexHooksFlag,
  isStaleLocalMarketplace,
  readAndStripContextTags,
  readRegisteredMarketplace,
  removeLegacyCodexMcpSearchConfig,
  setTomlFeatureEnabled,
  setTomlPluginEnabled,
} from '../../src/services/integrations/CodexCliInstaller.js';

describe('Codex hook flag migration notice', () => {
  it('detects the deprecated feature assignment without rewriting the config', () => {
    const directory = mkdtempSync(join(tmpdir(), 'codex-old-hooks-flag-'));
    try {
      const config = join(directory, 'config.toml');
      const oldFlag = 'features.codex_hooks = false # kept until migration';
      writeFileSync(config, oldFlag);
      expect(hasDeprecatedCodexHooksFlag(config)).toBe(true);
      expect(readFileSync(config, 'utf8')).toBe(oldFlag);
      writeFileSync(config, '[features]\n# codex_hooks = true\nhooks = true');
      expect(hasDeprecatedCodexHooksFlag(config)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('Codex legacy AGENTS.md context cleanup', () => {
  it('strips only the old block when the user text mentions a closing tag before it', () => {
    const directory = mkdtempSync(join(tmpdir(), 'codex-agents-md-'));
    const consoleLog = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const agentsMdPath = join(directory, 'AGENTS.md');
      writeFileSync(
        agentsMdPath,
        '# My rules\n\nNever edit the </claude-mem-context> tag by hand.\n\n<claude-mem-context>\nstale memory\n</claude-mem-context>\n\n## After\n',
      );

      readAndStripContextTags(agentsMdPath);

      expect(readFileSync(agentsMdPath, 'utf-8'))
        .toBe('# My rules\n\nNever edit the </claude-mem-context> tag by hand.\n\n## After\n');
    } finally {
      consoleLog.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('Codex marketplace staleness detection', () => {
  const CONFIG = [
    '[marketplaces.claude-mem-local]',
    'last_updated = "2026-06-24T23:24:37Z"',
    'source_type = "local"',
    'source = "/gone/worktrees/night-parsnip"',
    '',
    '[marketplaces.openai-bundled]',
    'source_type = "local"',
    'source = "/present/openai-bundled"',
    '',
  ].join('\n');

  it('reads the registered source and source_type for a marketplace', () => {
    expect(readRegisteredMarketplace(CONFIG, 'claude-mem-local')).toEqual({
      source: '/gone/worktrees/night-parsnip',
      sourceType: 'local',
    });
  });

  it('does not bleed into the next marketplace section', () => {
    expect(readRegisteredMarketplace(CONFIG, 'openai-bundled')).toEqual({
      source: '/present/openai-bundled',
      sourceType: 'local',
    });
  });

  it('returns null when the marketplace is not registered', () => {
    expect(readRegisteredMarketplace(CONFIG, 'never-added')).toBeNull();
  });

  it('reads a quoted marketplace header', () => {
    const quoted = '[marketplaces."claude-mem-local"]\nsource = "/somewhere"\n';
    expect(readRegisteredMarketplace(quoted, 'claude-mem-local')?.source).toBe('/somewhere');
  });

  it('reads the single-quoted source Codex writes for a Windows path', () => {
    const windows = [
      '[marketplaces.claude-mem-local]',
      'source_type = "local"',
      "source = 'C:\\Users\\me\\old checkout' # moved",
      '',
    ].join('\n');
    const entry = readRegisteredMarketplace(windows, 'claude-mem-local');
    expect(entry).toEqual({ source: 'C:\\Users\\me\\old checkout', sourceType: 'local' });
    expect(isStaleLocalMarketplace(entry, () => false)).toBe(true);
  });

  it('recognizes headers and values with trailing comments', () => {
    const commented = [
      '[marketplaces.claude-mem-local] # added by claude-mem',
      'source_type = "local" # local checkout',
      'source = "/repo/#hash-dir" # moved later',
      '',
    ].join('\n');
    expect(readRegisteredMarketplace(commented, 'claude-mem-local')).toEqual({
      source: '/repo/#hash-dir',
      sourceType: 'local',
    });
  });

  it('ignores a header-looking line inside a multiline string', () => {
    const multiline = [
      'notes = """',
      '[marketplaces.claude-mem-local]',
      'source = "/not/real"',
      '"""',
      '',
    ].join('\n');
    expect(readRegisteredMarketplace(multiline, 'claude-mem-local')).toBeNull();
  });

  it('flags a local source whose directory is gone', () => {
    const entry = readRegisteredMarketplace(CONFIG, 'claude-mem-local');
    expect(isStaleLocalMarketplace(entry, () => false)).toBe(true);
  });

  it('leaves a healthy local source alone', () => {
    const entry = readRegisteredMarketplace(CONFIG, 'claude-mem-local');
    expect(isStaleLocalMarketplace(entry, () => true)).toBe(false);
  });

  it('never treats a git source as stale', () => {
    // Git/npm sources are fetched into a cache, so their `source` is a URL that
    // will never exist on disk; removing them would break a working install.
    const gitConfig = [
      '[marketplaces.claude-mem-local]',
      'source_type = "git"',
      'source = "https://github.com/thedotmack/claude-mem.git"',
      '',
    ].join('\n');
    const entry = readRegisteredMarketplace(gitConfig, 'claude-mem-local');

    expect(isStaleLocalMarketplace(entry, () => false)).toBe(false);
  });

  it('is a no-op when the marketplace is absent or sourceless', () => {
    expect(isStaleLocalMarketplace(null, () => false)).toBe(false);
    expect(isStaleLocalMarketplace({ source: null, sourceType: 'local' }, () => false)).toBe(false);
  });
});

describe('Codex CLI installer config repair', () => {
  it('adds claude-mem plugin enablement when missing', () => {
    const result = setTomlPluginEnabled('model = "gpt-5.5"\n', 'claude-mem@claude-mem-local', true);

    expect(result).toContain('[plugins."claude-mem@claude-mem-local"]');
    expect(result).toContain('enabled = true');
  });

  it('updates existing plugin enablement in place', () => {
    const input = [
      '[plugins."claude-mem@thedotmack"]',
      'enabled = true',
      '',
      '[marketplaces.claude-mem-local]',
      'source_type = "git"',
      '',
    ].join('\n');

    const result = setTomlPluginEnabled(input, 'claude-mem@thedotmack', false);

    expect(result).toContain('[plugins."claude-mem@thedotmack"]\nenabled = false');
    expect(result).toContain('[marketplaces.claude-mem-local]');
  });

  it('inserts enabled into an existing plugin section without touching the next section', () => {
    const input = [
      '[plugins."claude-mem@claude-mem-local"]',
      '',
      '[hooks.state]',
      '',
    ].join('\n');

    const result = setTomlPluginEnabled(input, 'claude-mem@claude-mem-local', true);

    expect(result).toContain('[plugins."claude-mem@claude-mem-local"]\nenabled = true\n');
    expect(result).toContain('[hooks.state]');
  });

  it('enables the current Codex hooks feature flag', () => {
    const input = [
      '[features]',
      'shell_snapshot = true',
      '',
      '[plugins."claude-mem@claude-mem-local"]',
      'enabled = true',
      '',
    ].join('\n');

    const result = setTomlFeatureEnabled(input, 'hooks', true);

    expect(result).toContain('[features]\nhooks = true\nshell_snapshot = true');
    expect(result).toContain('[plugins."claude-mem@claude-mem-local"]');
    expect(result).not.toContain('codex_hooks');
  });

  it('removes stale legacy claude-mem mcp-search config', () => {
    const input = [
      'model = "gpt-5.5"',
      '',
      '[mcp_servers.playwright]',
      'command = "npx"',
      '',
      '[mcp_servers.mcp-search]',
      'command = "node"',
      'args = ["/Users/alexnewman/.codex/plugins/cache/claude-mem-local/claude-mem/12.7.5/scripts/mcp-server.cjs"]',
      '',
      '[plugins."claude-mem@claude-mem-local"]',
      'enabled = true',
      '',
    ].join('\n');

    const result = removeLegacyCodexMcpSearchConfig(input);

    expect(result).toContain('[mcp_servers.playwright]');
    expect(result).toContain('[plugins."claude-mem@claude-mem-local"]');
    expect(result).not.toContain('[mcp_servers.mcp-search]');
    expect(result).not.toContain('12.7.5/scripts/mcp-server.cjs');
  });

  it('removes child tables for the stale legacy mcp-search config', () => {
    const input = [
      '[mcp_servers.mcp-search]',
      'command = "node"',
      'args = ["/tmp/claude-mem/scripts/mcp-server.cjs"]',
      '',
      '[mcp_servers.mcp-search.tools.search]',
      'approval_mode = "approve"',
      '',
      '[features]',
      'hooks = true',
      '',
    ].join('\n');

    const result = removeLegacyCodexMcpSearchConfig(input);

    expect(result).not.toContain('mcp-search');
    expect(result).toContain('[features]\nhooks = true');
  });

  it.each([
    '[[skills.config]]',
    '[[ "skills" . config ]] # disabled skills',
    '[projects."/home/me/app/[slug]"]',
    "['mcp_servers' . 'mcp-search-2']",
  ])('keeps the unrelated table %s that follows the stale config', (header) => {
    const stale = [
      '[mcp_servers.mcp-search]',
      'command = "node"',
      'args = ["/tmp/claude-mem/scripts/mcp-server.cjs"]',
      '',
      '[[mcp_servers.mcp-search.tools]]',
      'name = "search"',
      '',
    ].join('\n');
    const unrelated = [header, 'path = "/tmp/mine"', 'enabled = false', ''].join('\n');

    expect(Bun.TOML.parse(`${stale}\n${unrelated}`)).toHaveProperty(['mcp_servers', 'mcp-search']);
    expect(removeLegacyCodexMcpSearchConfig(`${stale}\n${unrelated}`)).toBe(unrelated);
  });

  describe('leaves everything around the stale config as written', () => {
    const stale = [
      '[mcp_servers.mcp-search]',
      'command = "node"',
      'args = ["/tmp/claude-mem/scripts/mcp-server.cjs"]',
      '',
    ].join('\n');
    const plugins = '[plugins."claude-mem@claude-mem-local"]\nenabled = true\n';

    it('keeps the comment above the next table', () => {
      const before = '[features]\nhooks = true\n';
      const after = '\n# Off on purpose: it broke our review flow.\n[mcp_servers.playwright]\nenabled = false\n';

      expect(removeLegacyCodexMcpSearchConfig(`${before}\n${stale}${after}`)).toBe(before + after);
    });

    it('keeps blank lines inside multi-line instructions and between other tables', () => {
      const before = 'developer_instructions = """\nBe brief.\n\n\nUse tabs.\n"""\n\n\n[tui]\ntheme = "dark"\n';

      expect(removeLegacyCodexMcpSearchConfig(`${before}\n${stale}\n${plugins}`)).toBe(`${before}\n${plugins}`);
    });

    it('keeps a CRLF file valid when the stale config is its last table', () => {
      const input = `${plugins}\n${stale}`.replace(/\n/g, '\r\n');

      const result = removeLegacyCodexMcpSearchConfig(input);

      expect(result).toBe(plugins.replace(/\n/g, '\r\n'));
      expect(Bun.TOML.parse(result)).toEqual({ plugins: { 'claude-mem@claude-mem-local': { enabled: true } } });
    });

    it('keeps a server of the same name that only a comment links to claude-mem', () => {
      const input = `[mcp_servers.mcp-search]\ncommand = "python" # not the claude-mem one\nargs = ["server.py"]\n\n# claude-mem\n${plugins}`;

      expect(removeLegacyCodexMcpSearchConfig(input)).toBe(input);
    });
  });

  it('does not add a leading newline when the stale config starts the file', () => {
    const input = [
      '[mcp_servers.mcp-search]',
      'command = "node"',
      'args = ["/tmp/claude-mem/scripts/mcp-server.cjs"]',
      '',
      '[features]',
      'hooks = true',
      '',
    ].join('\n');

    const result = removeLegacyCodexMcpSearchConfig(input);

    expect(result.startsWith('\n')).toBe(false);
    expect(result).toStartWith('[features]');
  });

  it('preserves non-claude-mem mcp-search config', () => {
    const input = [
      '[mcp_servers.mcp-search]',
      'command = "python"',
      'args = ["server.py"]',
      '',
    ].join('\n');

    expect(removeLegacyCodexMcpSearchConfig(input)).toBe(input);
  });
});
