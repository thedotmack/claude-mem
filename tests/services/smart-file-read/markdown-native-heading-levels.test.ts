import { describe, expect, test as bunTest } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeTest as test } from './native-prerequisite.js';
import { formatFoldedView, parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

describe('native Markdown heading markers', () => {
  for (const indent of [0, 1, 2, 3]) {
    for (const level of [1, 2, 3, 4, 5, 6]) {
      test(`keeps level ${level} after ${indent} leading spaces`, () => {
        const source = `${' '.repeat(indent)}${'#'.repeat(level)} Heading\n\nbody\n`;
        const headings = parseFile(source, 'heading.md').symbols.filter(s => s.kind === 'section');
        expect(headings.map(s => s.signature)).toEqual([`${'#'.repeat(level)} Heading`]);
      }, 120000);
    }
  }

  for (const [source, expected] of [
    ['> ### Quoted\n>\n> body\n', '### Quoted'],
    ['- #### Listed\n\n  body\n', '#### Listed'],
    ['> Setext\n> ------\n>\n> body\n', '## Setext'],
    ['- Setext\n  ------\n\n  body\n', '## Setext'],
  ]) {
    test(`uses the parsed marker for ${JSON.stringify(source.split('\n')[0])}`, () => {
      expect(parseFile(source, 'container.md').symbols.filter(s => s.kind === 'section').map(s => s.signature)).toEqual([expected]);
    }, 120000);
  }

  test('unfolds an indented section through its children and stops at its sibling', () => {
    const source = '# Root\n\nintro\n\n ## Branch\n\nbranch body\n\n   ### Leaf\n\nleaf body\n\n  ## Sibling\n\nsibling body\n\n# Next\n\nnext body';
    const branch = unfoldSymbol(source, 'tree.md', 'Branch');
    expect(branch).toContain('branch body');
    expect(branch).toContain('leaf body');
    expect(branch).not.toContain('Sibling');
    const root = unfoldSymbol(source, 'tree.md', 'Root');
    expect(root).toContain('sibling body');
    expect(root).not.toContain('# Next');
    const folded = formatFoldedView(parseFile(source, 'tree.md'));
    expect(folded.split('\n').some(line => line.startsWith('      ### Leaf'))).toBe(true);
  }, 120000);

  test('a quoted heading belongs to its quote, not the surrounding section', () => {
    const source = '# Intro\n\n> # Reply\n> Quoted text\n\nAfter the quote\n\n# Next\nOther text';
    const intro = unfoldSymbol(source, 'guide.md', 'Intro');
    expect(intro).toContain('After the quote');
    expect(intro).not.toContain('# Next');
    expect(unfoldSymbol(source, 'guide.md', 'Reply')).toBe('<!-- 📍 guide.md L3-4 -->\n> # Reply\n> Quoted text');
  }, 120000);

  test('a setext heading in a list item stops before its sibling', () => {
    const source = '# Steps\n\n> - First\n>   =====\n>   Details\n> - Second\n\nAfter the list';
    expect(unfoldSymbol(source, 'guide.md', 'Steps')).toContain('After the list');
    expect(unfoldSymbol(source, 'guide.md', 'First')).toBe('<!-- 📍 guide.md L3-5 -->\n> - First\n>   =====\n>   Details');
  }, 120000);

  test('the final line of a quote can end at EOF without a newline', () => {
    const source = '> # Reply\n> Café';
    expect(unfoldSymbol(source, 'guide.md', 'Reply')).toBe('<!-- 📍 guide.md L1-2 -->\n' + source);
  }, 120000);

  test('batched search retains the native level in its folded results', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'native-heading-levels-'));
    try {
      writeFileSync(join(dir, 'guide.md'), '# Guide\n\n   ### Configuration\n\nconfiguration details\n');
      const result = await searchCodebase(dir, 'Configuration');
      expect(result.matchingSymbols.find(s => s.symbolName === 'Configuration')?.signature).toBe('### Configuration');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);

  bunTest('formatFoldedView keeps heading-level parity for pre-heading, same-line, and unsorted symbols', () => {
    const sorted = formatFoldedView({
      filePath: 'guide.md',
      language: 'markdown',
      imports: [],
      totalLines: 20,
      foldedTokenEstimate: 0,
      symbols: [
        { name: 'sh', kind: 'code', signature: '```sh', lineStart: 0, lineEnd: 1, exported: true },
        { name: 'Top', kind: 'section', signature: '# Top', lineStart: 2, lineEnd: 2, exported: true },
        { name: 'Sub', kind: 'section', signature: '### Sub', lineStart: 4, lineEnd: 4, exported: true },
        // Same lineStart as `### Sub` must inherit `# Top` (strictly earlier lineStart).
        { name: 'ref.md', kind: 'reference', signature: '[ref](ref.md)', lineStart: 4, lineEnd: 4, exported: true },
        { name: 'ts', kind: 'code', signature: '```ts', lineStart: 6, lineEnd: 8, exported: true },
      ],
    });
    const sortedLines = sorted.split('\n');
    expect(sortedLines[1].startsWith('  ```sh')).toBe(true);
    expect(sortedLines[4].startsWith('    ↗ ref.md')).toBe(true);
    expect(sortedLines[5].startsWith('        ```ts')).toBe(true);

    // Unsorted symbol arrays must fall back to the same containing-heading lookup.
    const unsorted = formatFoldedView({
      filePath: 'guide.md',
      language: 'markdown',
      imports: [],
      totalLines: 20,
      foldedTokenEstimate: 0,
      symbols: [
        { name: 'ts', kind: 'code', signature: '```ts', lineStart: 10, lineEnd: 12, exported: true },
        { name: 'H2', kind: 'section', signature: '## H2', lineStart: 3, lineEnd: 3, exported: true },
      ],
    });
    expect(unsorted.split('\n')[1].startsWith('      ```ts')).toBe(true);
  });

  test('parseFile preserves export flags and prefixes across nested and many TypeScript exports', () => {
    const declarations = [
      'export namespace Outer {',
      '  export function innerExported() { return 1; }',
      '  function innerPrivate() { return 2; }',
      '}',
      ...Array.from({ length: 120 }, (_, i) =>
        i % 2 === 0
          ? `export function fn_${i}() { return ${i}; }`
          : `function local_${i}() { return ${i}; }`),
    ].join('\n');
    const parsed = parseFile(declarations, 'exports.ts');
    const byName = new Map(parsed.symbols.map(s => [s.name, s]));
    const outer = byName.get('Outer');
    expect(outer?.exported).toBe(true);
    expect(outer?.signature.startsWith('export ')).toBe(true);
    const innerExported = outer?.children?.find(c => c.name === 'innerExported');
    const innerPrivate = outer?.children?.find(c => c.name === 'innerPrivate');
    expect(innerExported?.exported).toBe(true);
    expect(innerExported?.signature.startsWith('export ')).toBe(true);
    // Inside `export namespace Outer`, `innerPrivate` is enclosed by the outer export statement,
    // so `isExported` stays true while its signature does not get a spurious `export ` prefix.
    expect(innerPrivate?.exported).toBe(true);
    expect(innerPrivate?.signature.startsWith('export ')).toBe(false);
    expect(byName.get('fn_0')?.exported).toBe(true);
    expect(byName.get('fn_0')?.signature.startsWith('export ')).toBe(true);
    expect(byName.get('local_1')?.exported).toBe(false);
    expect(byName.get('local_1')?.signature.startsWith('export ')).toBe(false);
  }, 120000);
});
