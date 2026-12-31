import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { memorySearchLookup } from '../../src/cli/handlers/memory-search.js';
import { shellReads } from '../../src/cli/read-command.js';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

describe('Bash memory lookup uses the native search pattern', () => {
  const cases: Array<{ command: string; flags: string[]; pattern: string; positional: boolean; bsdOnly?: boolean }> = [
    { command: 'rg', flags: ['--glob', '*.md'], pattern: 'timeout', positional: true },
    { command: 'rg', flags: ['-g', '*.md'], pattern: 'timeout', positional: true },
    { command: 'rg', flags: ['--max-count', '1'], pattern: 'timeout', positional: true },
    { command: 'rg', flags: ['-nm', '1'], pattern: 'timeout', positional: true },
    { command: 'rg', flags: ['--regexp=timeout'], pattern: 'timeout', positional: false },
    { command: 'rg', flags: ['-etimeout'], pattern: 'timeout', positional: false },
    { command: 'rg', flags: ['--'], pattern: '-timeout', positional: true },
    { command: 'grep', flags: ['-m', '1'], pattern: 'timeout', positional: true },
    { command: 'grep', flags: ['--regexp=timeout'], pattern: 'timeout', positional: false },
    { command: 'rg', flags: ['-M', '1000'], pattern: 'timeout', positional: true },
    { command: 'rg', flags: ['--max-depth', '1'], pattern: 'timeout', positional: true },
    { command: 'rg', flags: ['--regex-size-limit', '10M'], pattern: 'timeout', positional: true },
    { command: 'rg', flags: ['--field-match-separator', '::'], pattern: 'timeout', positional: true },
    { command: 'rg', flags: ['--column'], pattern: 'timeout', positional: true },
    { command: 'rg', flags: ['--no-column'], pattern: 'timeout', positional: true },
    { command: 'rg', flags: ['--vimgrep', '-e', 'timeout'], pattern: 'timeout', positional: false },
    { command: 'grep', flags: ['-d', 'skip'], pattern: 'timeout', positional: true },
    { command: 'grep', flags: ['--binary-files', 'text'], pattern: 'timeout', positional: true },
    { command: 'grep', flags: ['--context'], pattern: 'timeout', positional: true, bsdOnly: true },
    { command: 'grep', flags: ['--context=2'], pattern: 'timeout', positional: true },
    { command: 'rg', flags: ['-m1'], pattern: 'timeout', positional: true },
    { command: 'grep', flags: ['-e', 'timeout'], pattern: 'timeout', positional: false },
    { command: 'rg', flags: [], pattern: 'timeout', positional: true },
  ];

  for (const fixture of cases) {
    it(`${fixture.command} ${fixture.flags.join(' ')} preserves its pattern`, () => {
      const root = mkdtempSync(path.join(tmpdir(), 'cmem-pattern-'));
      directories.push(root);
      const notes = path.join(root, 'notes');
      mkdirSync(notes);
      const file = path.join(notes, 'feedback.md');
      writeFileSync(file, '-timeout preference\n');
      const args = [...fixture.flags, ...(fixture.positional ? [fixture.pattern] : []), file];
      if (Bun.which(fixture.command) && (!fixture.bsdOnly || Bun.spawnSync(['grep', '--version']).stdout.toString().includes('BSD grep'))) {
        const native = Bun.spawnSync([fixture.command, ...args], { stdout: 'pipe', stderr: 'pipe' });
        expect(native.exitCode).toBe(0);
        expect(native.stdout.toString()).toContain('-timeout preference');
        expect(native.stderr.toString()).toBe('');
      }
      const command = [fixture.command, ...args].map(value => `'${value.replace(/'/g, "'\\''")}'`).join(' ');
      expect(memorySearchLookup({ sessionId: 'pattern-fixture', cwd: root, toolName: 'Bash', toolInput: { command } }, [notes]))
        .toEqual({ query: fixture.pattern, memoryPath: file });
    });
  }

  it('recognizes the newer ripgrep short depth option without requiring native support', () => {
    for (const depth of ['-d 1', '-d1']) {
      expect(memorySearchLookup({ sessionId: 'pattern-fixture', cwd: '/project', toolName: 'Bash',
        toolInput: { command: `rg ${depth} timeout /notes/feedback.md` } }, ['/notes']))
        // memoryPath is resolved against the session cwd, so it is host-shaped
        // (D:\notes\... on Windows); a POSIX literal cannot match there.
        .toEqual({ query: 'timeout', memoryPath: path.resolve('/project', '/notes/feedback.md') });
    }
  });

  it.each([['timeout', 'retry'], ['retry', 'timeout']])('uses the first explicit pattern %s before %s', (first, second) => {
    expect(memorySearchLookup({ sessionId: 'pattern-fixture', cwd: '/project', toolName: 'Bash',
      toolInput: { command: `rg -e ${first} --regexp=${second} /notes/feedback.md` } }, ['/notes']))
      .toEqual({ query: first, memoryPath: path.resolve('/project', '/notes/feedback.md') });
  });

  it('preserves numeric patterns and literal argv around descriptor redirects', () => {
    for (const command of ['grep 2 >log /notes/topic.md', 'grep "2">log /notes/topic.md',
      'grep 2>&1 2 /notes/topic.md', ['grep', '2', '/notes/topic.md']]) {
      expect(memorySearchLookup({ sessionId: 'fd', cwd: '/project', toolName: 'Bash', toolInput: { command } }, ['/notes']))
        .toEqual({ query: '2', memoryPath: path.resolve('/project', '/notes/topic.md') });
    }
  });

  it('finds a memory file named from inside its folder', () => {
    expect(memorySearchLookup({ sessionId: 'cd', cwd: '/project', toolName: 'Bash',
      toolInput: { command: 'cd /notes && grep -n timeout feedback.md' } }, ['/notes']))
      .toEqual({ query: 'timeout', memoryPath: path.resolve('/project', '/notes/feedback.md') });
    expect(memorySearchLookup({ sessionId: 'cd', cwd: '/notes', toolName: 'Bash',
      toolInput: { command: 'cd /project && grep -n timeout feedback.md' } }, ['/notes'])).toBeNull();
  });

  it('uses the pattern belonging to the memory operand across commands and redirects', () => {
    expect(memorySearchLookup({ sessionId: 'segments', cwd: '/project', toolName: 'Bash',
      toolInput: { command: 'grep other src.ts > /notes/log.md && rg -e wanted > /notes/out.md /notes/feedback.md' } }, ['/notes']))
      .toEqual({ query: 'wanted', memoryPath: path.resolve('/project', '/notes/feedback.md') });
  });

  it.each([
    ['grep -n timeout /notes/*.md', 'timeout'],
    ['grep -rn --include=*.md timeout /notes', 'timeout'],
    ['rg -g *.md timeout /notes', 'timeout'],
    ['cat /notes/feedback_*.md', 'feedback'],
    ['cat /notes/*.md', 'preferences decisions corrections'],
  ])('keeps a memory lookup whose command has an unquoted wildcard: %s', (command, query) => {
    expect(memorySearchLookup({ sessionId: 'pattern-fixture', cwd: '/project', toolName: 'Bash', toolInput: { command } }, ['/notes'])?.query)
      .toBe(query);
  });

  it('does not read a wildcard that is only a redirection target', () => {
    expect(memorySearchLookup({ sessionId: 'pattern-fixture', cwd: '/project', toolName: 'Bash',
      toolInput: { command: 'cat src/a.ts > /notes/*.md' } }, ['/notes'])).toBeNull();
  });

  it('leaves a search outside configured memory roots alone', () => {
    expect(memorySearchLookup({ sessionId: 'pattern-fixture', cwd: '/project', toolName: 'Bash',
      toolInput: { command: "rg --glob '*.md' timeout /project/src" } }, ['/notes'])).toBeNull();
  });

  it('preserves Windows backslash paths in shellReads while keeping regex escapes intact', () => {
    const fakeHome = path.join('C:', 'Users', 'alice');
    expect(shellReads(String.raw`rg 'build cache' C:\Users\alice\notes`, fakeHome, 'win32'))
      .toEqual([{ files: ['C:/Users/alice/notes'], pattern: 'build cache' }]);
    expect(shellReads(String.raw`rg '\d+ timeout' C:\Users\alice\notes`, fakeHome, 'win32'))
      .toEqual([{ files: ['C:/Users/alice/notes'], pattern: String.raw`\d+ timeout` }]);
    expect(shellReads(String.raw`rg "\btimeout\b" "C:\Users\alice\my notes\feedback.md"`, fakeHome, 'win32'))
      .toEqual([{ files: ['C:/Users/alice/my notes/feedback.md'], pattern: String.raw`\btimeout\b` }]);
    expect(shellReads(String.raw`rg timeout \\server\share\notes`, fakeHome, 'win32'))
      .toEqual([{ files: ['//server/share/notes'], pattern: 'timeout' }]);
    expect(shellReads(String.raw`rg timeout ~\.codex\memories`, fakeHome, 'win32'))
      .toEqual([{ files: [path.join(fakeHome, '.codex', 'memories')], pattern: 'timeout' }]);
    expect(shellReads(String.raw`rg timeout ..\notes\feedback.md && grep timeout .\notes\a.md`, fakeHome, 'win32'))
      .toEqual([
        { files: ['../notes/feedback.md'], pattern: 'timeout' },
        { files: ['./notes/a.md'], pattern: 'timeout' },
      ]);
    expect(shellReads(String.raw`head -n 20 notes\feedback.md && tail -n 5 C:\notes\a.md && bat notes\b.md`, fakeHome, 'win32'))
      .toEqual([
        { files: ['notes/feedback.md'], pattern: undefined },
        { files: ['C:/notes/a.md'], pattern: undefined },
        { files: ['notes/b.md'], pattern: undefined },
      ]);
    expect(shellReads(String.raw`sed -n '1,10p' C:\notes\feedback.md`, fakeHome, 'win32'))
      .toEqual([{ files: ['C:/notes/feedback.md'], pattern: undefined }]);
    expect(shellReads(String.raw`cat my\ notes.md`, fakeHome, 'win32'))
      .toEqual([{ files: ['my notes.md'], pattern: undefined }]);

    // A double-quoted regex can start like a relative or a network path.
    for (const [quoted, pattern] of [[String.raw`.\d+ timeout`, String.raw`.\d+ timeout`], [String.raw`\\bfoo\\b`, String.raw`\bfoo\b`]]) {
      expect(shellReads(`rg "${quoted}" ${String.raw`C:\notes\a.md`}`, fakeHome, 'win32'))
        .toEqual([{ files: ['C:/notes/a.md'], pattern }]);
    }

    // POSIX mode must not rewrite backslashes in rg arguments.
    expect(shellReads(String.raw`rg '\d+ timeout' /notes/feedback.md`, '/home/alice', 'linux'))
      .toEqual([{ files: ['/notes/feedback.md'], pattern: String.raw`\d+ timeout` }]);
  });

  it.skipIf(process.platform !== 'win32')('resolves unquoted and double-quoted Windows paths in memorySearchLookup', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cmem-win-path-'));
    directories.push(root);
    const notes = path.join(root, 'my notes');
    mkdirSync(notes);
    const file = path.join(notes, 'feedback.md');
    writeFileSync(file, '123 timeout\n');

    expect(memorySearchLookup(
      { sessionId: 'win-path', cwd: root, toolName: 'Bash', toolInput: { command: `rg '\\d+ timeout' "${file}"` } },
      [notes],
    )).toEqual({ query: String.raw`\d+ timeout`, memoryPath: file });

    const plainNotes = path.join(root, 'notes');
    mkdirSync(plainNotes);
    const plainFile = path.join(plainNotes, 'feedback.md');
    writeFileSync(plainFile, 'build cache\n');
    expect(memorySearchLookup(
      { sessionId: 'win-path', cwd: root, toolName: 'Bash', toolInput: { command: `rg 'build cache' ${plainNotes}` } },
      [plainNotes],
    )).toEqual({ query: 'build cache', memoryPath: plainNotes });
    expect(memorySearchLookup(
      { sessionId: 'win-path', cwd: root, toolName: 'Bash', toolInput: { command: `head -n 10 ${plainFile}` } },
      [plainNotes],
    )).toEqual({ query: 'feedback', memoryPath: plainFile });
  });
});
