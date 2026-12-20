import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexHooksCheck } from '../../src/npx-cli/commands/doctor.js';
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
