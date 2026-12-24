import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexHooksCheck } from '../../src/npx-cli/commands/doctor.js';
import {
  readRegisteredMarketplace,
  removeLegacyCodexMcpSearchConfig,
  setTomlFeatureEnabled,
} from '../../src/services/integrations/CodexCliInstaller.js';
import { registeredServers } from '../../src/services/teambrain/connected-apps.js';
import {
  readTomlBooleanInTable,
  stripTomlComment,
  tomlConfigPaths,
  tomlStructuralLines,
} from '../../src/shared/codex-toml.js';

describe('codex-toml triple-quoted string scanning', () => {
  it('preserves literal hashes inside triple-quoted basic and literal strings while stripping real trailing comments', () => {
    const cases = [
      'features = { note = """say "hi" # ok""", hooks = true }',
      'features = { note = """say "a # b" ok""", hooks = true }',
      'features = { note = """5" # ok""", hooks = true }',
      "features = { note = '''it's # ok''', hooks = true }",
    ];

    for (const line of cases) {
      expect(stripTomlComment(line)).toBe(line);
      expect([...tomlConfigPaths(line, 4)]).toContainEqual({
        path: ['features', 'hooks'],
        value: 'true',
      });

      const commented = `${line} # trailing comment`;
      expect(stripTomlComment(commented)).toBe(`${line} `);
      expect([...tomlConfigPaths(commented, 4)]).toContainEqual({
        path: ['features', 'hooks'],
        value: 'true',
      });
    }
  });

  it('keeps commas and braces inside triple-quoted inline table values from splitting fields', () => {
    const featureCases = [
      'features = { note = """say "a, b" } ok""", hooks = true }',
      'features = { note = """5" wide""", hooks = true }',
      "features = { note = '''it's, } ok''', hooks = true }",
    ];

    for (const line of featureCases) {
      expect([...tomlConfigPaths(line, 4)]).toContainEqual({
        path: ['features', 'hooks'],
        value: 'true',
      });
    }

    const nested = 'mcp_servers = { claude-mem = { args = ["""say "a ] } , # ok" """], enabled = false } }';
    expect(stripTomlComment(nested)).toBe(nested);
    expect([...tomlConfigPaths(nested, 4)]).toContainEqual({
      path: ['mcp_servers', 'claude-mem', 'enabled'],
      value: 'false',
    });
  });

  it('handles one or two trailing quotes before closing triple-quote delimiters and escapes', () => {
    const cases = [
      'features = { note = """say "hi"""", hooks = true }',
      'features = { note = """say ""hi""""", hooks = true }',
      "features = { note = '''say 'hi''''', hooks = true }",
      String.raw`features = { note = """say \"\"\" # ok""", hooks = true }`,
      String.raw`features = { note = """path\\""", hooks = true }`,
      String.raw`features = { note = '''path\''', hooks = true }`,
      String.raw`features = { note = """say \"""", hooks = true }`,
    ];

    for (const line of cases) {
      const commented = `${line} # trailing`;
      expect(stripTomlComment(commented)).toBe(`${line} `);
      expect([...tomlConfigPaths(commented, 4)]).toContainEqual({
        path: ['features', 'hooks'],
        value: 'true',
      });
    }
  });

  it('preserves compatibility with single-line strings, empty strings, and multiline string blocks', () => {
    const singleLineCases = [
      String.raw`features = { note = "a \" # b, } '''", hooks = true }`,
      String.raw`features = { note = 'a \ # b, } """', hooks = true }`,
      `features = { a = "", b = '', c = """""", d = '''''', hooks = true }`,
    ];

    for (const line of singleLineCases) {
      const commented = `${line} # trailing`;
      expect(stripTomlComment(commented)).toBe(`${line} `);
      expect([...tomlConfigPaths(commented, 4)]).toContainEqual({
        path: ['features', 'hooks'],
        value: 'true',
      });
    }

    const commentWithTripleQuotes = [
      'note = """say "a # b" ok""" # comment with """',
      '[features]',
      'hooks = true',
      '',
    ].join('\n');
    expect(tomlStructuralLines(commentWithTripleQuotes.split('\n'))[0]).toBe('note = """say "a # b" ok""" ');
    expect(readTomlBooleanInTable(commentWithTripleQuotes, '[features]', 'hooks')).toBe(true);

    const multilineWithHashOnOpeningLine = [
      'note = """first " # not a comment',
      '[features]',
      'hooks = false',
      '"""',
      '[features]',
      'hooks = true',
      '',
    ].join('\n');
    expect(tomlStructuralLines(multilineWithHashOnOpeningLine.split('\n'))[0]).toBe('note = """first " # not a comment');
    expect(readTomlBooleanInTable(multilineWithHashOnOpeningLine, '[features]', 'hooks')).toBe(true);
  });
});

describe('public consumers with triple-quoted Codex config values', () => {
  let root: string;
  let codexHome: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cmem-toml-triple-quotes-'));
    codexHome = join(root, '.codex');
    mkdirSync(codexHome, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('codexHooksCheck honors enabled = false and detects claude-mem after triple-quoted fields', () => {
    const check = () => codexHooksCheck({
      codexHome,
      launcherPath: join(root, 'bin', 'claude-mem'),
      platform: 'linux',
    });

    for (const disabled of [
      'mcp_servers.claude-mem = { note = """say "a # b" ok""", enabled = false }\n',
      "mcp_servers.claude-mem = { note = '''it's disabled''', enabled = false }\n",
    ]) {
      writeFileSync(join(codexHome, 'config.toml'), disabled);
      expect(check()).toBeNull();
    }

    for (const enabled of [
      'mcp_servers = { other = { note = """5" # note""" }, claude-mem = { command = "claude-mem" } }\n',
      "mcp_servers = { other = { note = '''it's, local''' }, claude-mem = { command = \"claude-mem\" } }\n",
    ]) {
      writeFileSync(join(codexHome, 'config.toml'), enabled);
      expect(check()?.status).toBe('warn');
    }
  });

  it('registeredServers discovers Codex MCP servers after triple-quoted inline table fields', () => {
    writeFileSync(
      join(codexHome, 'config.toml'),
      'mcp_servers = { linear = { note = """say "a # b" ok""" }, figma = { note = \'\'\'it\'s, local\'\'\' }, sentry = { command = "npx" } }\n',
    );

    const servers = registeredServers({ home: root, env: {}, platform: 'linux' });
    expect(servers.map((server) => server.name).sort()).toEqual(['figma', 'linear', 'sentry']);
  });
});

describe('codex-toml multiline array and container scanning', () => {
  it('keeps reading and updating keys after multiline nested arrays in the same table', () => {
    const content = [
      '[features]',
      'matrix = [',
      '  ["a", "b"],',
      '  ["other"]',
      ']',
      'hooks = false',
      '',
    ].join('\n');

    expect((Bun.TOML.parse(content) as any).features.hooks).toBe(false);
    expect(readTomlBooleanInTable(content, '[features]', 'hooks')).toBe(false);

    const enabled = setTomlFeatureEnabled(content, 'hooks', true);
    expect((Bun.TOML.parse(enabled) as any).features.hooks).toBe(true);
    expect(enabled).toBe(content.replace('hooks = false', 'hooks = true'));
    expect(setTomlFeatureEnabled(enabled, 'hooks', true)).toBe(enabled);
  });

  it('does not treat a nested array element like ["features"] as a table header when inserting a key', () => {
    const content = [
      '[sandbox]',
      'commands = [',
      '  ["features"]',
      ']',
      '',
    ].join('\n');

    expect((Bun.TOML.parse(content) as any).sandbox.commands).toEqual([['features']]);
    expect(readTomlBooleanInTable(content, '[features]', 'hooks')).toBeUndefined();

    const updated = setTomlFeatureEnabled(content, 'hooks', true);
    const parsed = Bun.TOML.parse(updated) as any;
    expect(parsed.sandbox.commands).toEqual([['features']]);
    expect(parsed.features.hooks).toBe(true);
  });

  it('handles multiline strings inside multiline arrays, quoted bracket keys, and bracketed comments', () => {
    const content = [
      '[features]',
      '"[rule]" = [ # open array with [ in comment',
      '  """',
      '  ]',
      '  [other]',
      '  """,',
      '  ["nested", "] still in string"],',
      ']',
      'hooks = true',
      '',
    ].join('\n');

    expect((Bun.TOML.parse(content) as any).features.hooks).toBe(true);
    expect(readTomlBooleanInTable(content, '[features]', 'hooks')).toBe(true);

    const withInlineStringClosingArray = [
      '[features]',
      'notes = ["""',
      'hello',
      '"""]',
      'hooks = true',
      '',
    ].join('\n');
    expect((Bun.TOML.parse(withInlineStringClosingArray) as any).features.hooks).toBe(true);
    expect(readTomlBooleanInTable(withInlineStringClosingArray, '[features]', 'hooks')).toBe(true);
  });

  it('ignores malformed header lines without poisoning subsequent tables', () => {
    const withMalformedHeader = [
      '[unclosed',
      '[features]',
      'hooks = true',
      '',
    ].join('\n');
    expect(readTomlBooleanInTable(withMalformedHeader, '[features]', 'hooks')).toBe(true);
  });

  it('switches tables properly after a multiline nested array and updates dotted or CRLF-commented keys in place', () => {
    const switchedTable = [
      '[features]',
      'matrix = [',
      '  ["a", "b"],',
      ']',
      '[other]',
      'hooks = true',
      '',
    ].join('\n');
    expect(readTomlBooleanInTable(switchedTable, '[features]', 'hooks')).toBeUndefined();
    expect(readTomlBooleanInTable(switchedTable, '[other]', 'hooks')).toBe(true);

    const dottedAfterArray = [
      'rules = [',
      '  ["features"],',
      ']',
      'features.hooks = false',
      '',
    ].join('\n');
    const dottedUpdated = setTomlFeatureEnabled(dottedAfterArray, 'hooks', true);
    expect(dottedUpdated).toBe(dottedAfterArray.replace('features.hooks = false', 'features.hooks = true'));
    expect((Bun.TOML.parse(dottedUpdated) as any).features.hooks).toBe(true);

    const crlfCommented = '[features]\r\nmatrix = [\r\n  ["other"]\r\n]\r\nhooks = false # keep me\r\n';
    expect(setTomlFeatureEnabled(crlfCommented, 'hooks', true)).toBe(
      '[features]\r\nmatrix = [\r\n  ["other"]\r\n]\r\nhooks = true # keep me\r\n',
    );
  });

  it('reads marketplace fields after multiline nested arrays', () => {
    const marketplace = [
      '[marketplaces.claude-mem-local]',
      'tags = [',
      '  ["nested"],',
      ']',
      'source = "/tmp/my-marketplace"',
      'source_type = "local"',
      '',
    ].join('\n');
    expect(readRegisteredMarketplace(marketplace, 'claude-mem-local')).toEqual({
      source: '/tmp/my-marketplace',
      sourceType: 'local',
    });
  });

  it('removes legacy claude-mem mcp-search blocks with multiline args and nested arrays', () => {
    const legacyWithMultilineArgs = [
      '[mcp_servers.mcp-search]',
      'command = "node"',
      'args = [',
      '  "/tmp/claude-mem/scripts/mcp-server.cjs",',
      ']',
      'pairs = [',
      '  ["other"]',
      ']',
      '',
      '[features]',
      'hooks = true',
      '',
    ].join('\n');
    expect(Bun.TOML.parse(legacyWithMultilineArgs)).toHaveProperty(['mcp_servers', 'mcp-search']);
    const cleaned = removeLegacyCodexMcpSearchConfig(legacyWithMultilineArgs);
    expect(cleaned).toBe('[features]\nhooks = true\n');
    expect(Bun.TOML.parse(cleaned)).toEqual({ features: { hooks: true } });
  });

  it('keeps non-claude-mem mcp-search blocks when claude-mem appears only in comments or multiline string continuations', () => {
    const commentOnly = [
      '[mcp_servers.mcp-search]',
      'command = "python"',
      'args = [',
      '  "server.py", # not claude-mem',
      ']',
      '',
    ].join('\n');
    expect(removeLegacyCodexMcpSearchConfig(commentOnly)).toBe(commentOnly);

    const multilineProse = [
      '[mcp_servers.mcp-search]',
      'command = "python"',
      'args = ["server.py", """',
      '--exclude=claude-mem',
      '"""]',
      '[features]',
      'hooks = true',
      '',
    ].join('\n');
    expect(Bun.TOML.parse(multilineProse)).toHaveProperty(['mcp_servers', 'mcp-search']);
    expect(removeLegacyCodexMcpSearchConfig(multilineProse)).toBe(multilineProse);
  });

  it('refuses to delete legacy mcp-search blocks when an unclosed array or table prevents locating boundaries', () => {
    for (const unclosed of [
      '[mcp_servers.mcp-search]\ncommand = "node"\nargs = ["claude-mem/scripts/mcp-server.cjs"]\nbad = [\n[features]\nhooks = true\n',
      '[mcp_servers.mcp-search]\ncommand = "node"\nargs = ["claude-mem/scripts/mcp-server.cjs"]\nbad = {\n[features]\nhooks = true\n',
    ]) {
      expect(removeLegacyCodexMcpSearchConfig(unclosed)).toBe(unclosed);
    }
  });
});
