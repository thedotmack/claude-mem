import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'os';
import { join } from 'path';

import { extractFilePaths } from '../../../src/cli/adapters/codex-file-context.js';
import { codexAdapter } from '../../../src/cli/adapters/codex.js';

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'codex-file-context-'));
  writeFileSync(join(tmpDir, 'README.md'), 'readme');
  writeFileSync(join(tmpDir, 'src.ts'), 'source');
  writeFileSync(join(tmpDir, 'notes.txt'), 'notes');
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('extractFilePaths', () => {
  it('extracts existing files from Codex Bash read commands', () => {
    const paths = extractFilePaths('Bash', {
      command: 'cat README.md && head -n 20 src.ts && cat missing.md',
    }, tmpDir);

    expect(paths).toEqual(['README.md', 'src.ts']);
  });

  for (const [command, expected, output] of [
    ['cat > captured.txt README.md', ['README.md'], 'readme'],
    ['cat >| captured.txt README.md', ['README.md'], 'readme'],
    ['cat >> captured.txt src.ts', ['src.ts'], 'source'],
    ['> captured.txt cat README.md', ['README.md'], 'readme'],
    ['cat README.md > captured.txt src.ts', ['README.md', 'src.ts'], 'readmesource'],
    ['cat > captured.txt README.md && head -n 1 src.ts >> captured.txt', ['README.md', 'src.ts'], 'readmesource'],
  ] as const) {
    it.skipIf(process.platform === 'win32')(`keeps the files actually read across output redirection: ${command}`, () => {
      execFileSync('sh', ['-c', command], { cwd: tmpDir });
      expect(readFileSync(join(tmpDir, 'captured.txt'), 'utf8')).toBe(output);
      const normalized = codexAdapter.normalizeInput({
        hook_event_name: 'PreToolUse', session_id: 'redirect-session', cwd: tmpDir,
        tool_name: 'Bash', tool_input: { command },
      });
      expect((normalized.toolInput as { filePaths?: string[] }).filePaths).toEqual([...expected]);
      expect(extractFilePaths('Bash', { command }, tmpDir)).not.toContain('captured.txt');
    });
  }

  it.skipIf(process.platform === 'win32')('keeps a literal argv filename spelled like a redirection operator', () => {
    writeFileSync(join(tmpDir, '>'), 'literal filename');
    expect(extractFilePaths('Bash', { command: ['cat', '>', 'README.md'] }, tmpDir)).toEqual(['>', 'README.md']);
  });

  it('expands ~/ to the home directory, as the shell does, instead of resolving it under cwd', () => {
    // tmpDir stands in for the home directory; cwd is elsewhere.
    const paths = extractFilePaths('Bash', { command: 'cat ~/README.md ~/missing.md' }, '/nonexistent-cwd', tmpDir);

    expect(paths).toEqual([join(tmpDir, 'README.md')]);
  });

  it('does not consume cat boolean flags as file arguments', () => {
    const paths = extractFilePaths('Bash', {
      command: 'cat -n README.md',
    }, tmpDir);

    expect(paths).toEqual(['README.md']);
  });

  it('extracts plus-prefixed read operands', () => {
    writeFileSync(join(tmpDir, '+page.svelte'), 'synthetic page');
    expect(extractFilePaths('Bash', { command: 'cat +page.svelte' }, tmpDir)).toEqual(['+page.svelte']);
  });

  it.each(['my notes.md', 'notes;draft.md'])('preserves the %s operand in a read-command argv', (name) => {
    writeFileSync(join(tmpDir, name), 'contents');
    expect(extractFilePaths('Bash', { command: ['cat', name] }, tmpDir)).toEqual([name]);
  });

  it('still excludes plus-prefixed positioning options for tail', () => {
    writeFileSync(join(tmpDir, '+2'), 'not an operand');
    expect(extractFilePaths('Bash', { command: 'tail +2 README.md' }, tmpDir)).toEqual(['README.md']);
  });

  it('honors the option terminator before a hyphen-prefixed filename', () => {
    writeFileSync(join(tmpDir, '-notes.md'), 'literal filename');
    expect(extractFilePaths('Bash', { command: 'cat -- -notes.md' }, tmpDir)).toEqual(['-notes.md']);
  });

  it('keeps flag values before the terminator and filenames after it distinct', () => {
    writeFileSync(join(tmpDir, '-n'), 'literal filename');
    expect(extractFilePaths('Bash', { command: 'head -n 1 -- -n' }, tmpDir)).toEqual(['-n']);
  });

  it('treats a second terminator token as a filename once options have ended', () => {
    writeFileSync(join(tmpDir, '--'), 'literal filename');
    expect(extractFilePaths('Bash', { command: 'cat -- --' }, tmpDir)).toEqual(['--']);
  });

  it('resets option parsing at each shell command segment', () => {
    writeFileSync(join(tmpDir, '-notes.md'), 'literal filename');
    expect(extractFilePaths('Bash', { command: 'cat -- -notes.md && cat -n README.md' }, tmpDir))
      .toEqual(['-notes.md', 'README.md']);
  });

  it('ignores non-read Bash commands', () => {
    const paths = extractFilePaths('Bash', {
      command: 'rm README.md; echo src.ts',
    }, tmpDir);

    expect(paths).toEqual([]);
  });

  it('extracts MCP read tool path arrays', () => {
    const paths = extractFilePaths('mcp__local_filesystem__read_file', {
      paths: ['README.md', 'notes.txt', 'missing.txt'],
    }, tmpDir);

    expect(paths).toEqual(['README.md', 'notes.txt']);
  });

  it('extracts MCP exact read/view/cat tool names', () => {
    expect(extractFilePaths('mcp__fs__read', { path: 'README.md' }, tmpDir)).toEqual(['README.md']);
    expect(extractFilePaths('mcp__fs__view_files', { paths: ['README.md'] }, tmpDir)).toEqual(['README.md']);
  });

  it('ignores MCP tool names that only contain read verbs as a prefix', () => {
    expect(extractFilePaths('mcp__fs__read_write', { path: 'README.md' }, tmpDir)).toEqual([]);
    expect(extractFilePaths('mcp__server__readonly', { path: 'README.md' }, tmpDir)).toEqual([]);
  });

  // #3688: `parse` throws "Bad substitution" on `${}`. The throw escaped this
  // best-effort enrichment and reached the generic hook handler, which answers
  // BLOCKING_ERROR — so an ordinary shell command was blocked and the tool call
  // discarded, to add a convenience field.
  it('yields no paths instead of throwing on an unparseable substitution', () => {
    expect(() => extractFilePaths('Bash', { command: 'cat ${}' }, tmpDir)).not.toThrow();
    expect(extractFilePaths('Bash', { command: 'cat ${}' }, tmpDir)).toEqual([]);
  });
});

describe('Codex read-only file context', () => {
  it.each([
    "sed -n '1,20p' README.md", "sed -n -e '5,$p' -- README.md", "sed -n '/TODO/p' README.md",
    'rg -n --glob src.ts notes.txt README.md', 'rg -e src.ts -- README.md',
    'grep -in -A 2 notes.txt README.md', 'grep -nefoo README.md', 'grep --regexp=notes.txt README.md',
    'Get-Content README.md', 'get-content -Raw -LiteralPath README.md -Encoding utf8',
    'Get-Content -Path README.md -TotalCount 10', 'rg x README.md > notes.txt',
    'gc README.md', 'type README.md', 'grep --include=*.md foo README.md',
  ])('keeps only the read operand of %s', command => {
    expect(extractFilePaths('Bash', { command }, tmpDir)).toEqual(['README.md']);
  });

  it.each([
    'sed -i -n 1p README.md', 'sed -n "1w notes.txt" README.md', 'sed -n "p;w notes.txt" README.md',
    'sed -n -f src.ts README.md', 'rg README.md', 'rg --files README.md', 'rg --pre src.ts x README.md',
    'grep -e README.md > notes.txt', 'grep --unknown src.ts notes.txt README.md', 'Set-Content README.md src.ts',
    'sed -n 1p README.md\nrm notes.txt', 'Get-Content > README.md', 'Get-Content -OutFile README.md', 'echo hi >> README.md',
  ])('does not mistake patterns, options or writes for reads in %s', command => {
    expect(extractFilePaths('Bash', { command }, tmpDir)).toEqual([]);
  });

  it('preserves a PowerShell path with separators and spaces', () => {
    writeFileSync(join(tmpDir, 'my notes.txt'), 'example');
    expect(extractFilePaths('Bash', { command: String.raw`Get-Content ".\my notes.txt"` }, tmpDir)).toEqual(['./my notes.txt']);
  });

  it('uses the exact same MCP read matcher in the installed hook and the extractor', async () => {
    const { MCP_FILE_READER } = await import('../../../src/cli/read-command.js');
    const { hooks } = JSON.parse(readFileSync(join(import.meta.dir, '../../../plugin/hooks/codex-hooks.json'), 'utf8'));
    const matcher = hooks.PreToolUse[0].matcher;
    expect(matcher).toContain(MCP_FILE_READER.source);
    for (const name of ['read_text_file', 'read_multiple_files', 'read_file', 'view', 'cat', 'read_text_file_write', 'write_file']) {
      const tool = `mcp__filesystem__${name}`;
      const reader = !name.includes('write');
      expect(new RegExp(matcher).test(tool)).toBe(reader);
      expect(extractFilePaths(tool, { path: 'README.md' }, tmpDir)).toEqual(reader ? ['README.md'] : []);
    }
  });

  it.each(['review_only', 'tool_target_is_remote'])('skips all local context for %s', async flag => {
    const { fileContextHandler } = await import('../../../src/cli/handlers/file-context.js');
    const raw = { session_id: 'remote', cwd: tmpDir, hook_event_name: 'PreToolUse', tool_name: 'Bash',
      tool_input: { command: 'cat README.md', file_path: 'src.ts' }, [flag]: true };
    const input = codexAdapter.normalizeInput(raw);
    expect(input.toolInput).toEqual(raw.tool_input);
    expect(await fileContextHandler.execute(input)).toEqual({ continue: true, suppressOutput: true });
    const local = codexAdapter.normalizeInput({ ...raw, [flag]: 'false' });
    expect(local.toolInput).toMatchObject({ filePaths: ['README.md'] });
  });
});
