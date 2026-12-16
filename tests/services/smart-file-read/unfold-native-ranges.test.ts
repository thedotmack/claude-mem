import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

const fixtures = [
  {
    file: 'inline.js', symbol: 'selected',
    source: 'function first() { return 1; } function selected() { return 2; } function last() { return 3; }',
    expected: 'function selected() { return 2; }',
  },
  {
    file: 'unicode.ts', symbol: 'selected',
    source: 'const café = "🙂"; export default function selected() {\n  return 2;\n} function last() { return 3; }',
    expected: 'export default function selected() {\n  return 2;\n}',
  },
  {
    file: 'methods.ts', symbol: 'Box.selected',
    source: 'export class Box { first() { return 1; } selected() { return 2; } last() { return 3; } }',
    expected: 'selected() { return 2; }',
  },
  {
    file: 'methods.java', symbol: 'Box.selected',
    source: 'class Box { int first() { return 1; } int selected() { return 2; } int last() { return 3; } }',
    expected: 'int selected() { return 2; }',
  },
  {
    file: 'abstract.ts', symbol: 'Box.selected',
    source: 'abstract class Box { abstract first(): number; abstract selected(): number; abstract last(): number; }',
    expected: 'abstract selected(): number;',
  },
  {
    file: 'methods.cpp', symbol: 'Box.selected',
    source: 'class Box { int first() { return 1; } int selected() { return 2; } int last() { return 3; } };',
    expected: 'int selected() { return 2; }',
  },
  {
    file: 'templates.cpp', symbol: 'selected',
    source: 'int first() { return 1; } template <typename T> T selected(T value) { return value; } int last() { return 3; }',
    expected: 'template <typename T> T selected(T value) { return value; }',
  },
  {
    file: 'methods.rb', symbol: 'Box#selected',
    source: 'class Box; def first; 1; end; def selected; 2; end; def last; 3; end; end',
    expected: 'def selected; 2; end',
  },
  {
    file: 'functions.lua', symbol: 'selected',
    source: 'function first() return 1 end; function selected() return 2 end; function last() return 3 end',
    expected: 'function selected() return 2 end',
  },
];

describe('native unfold source boundaries', () => {
  for (const fixture of fixtures) {
    test(`unfolds only the selected declaration in ${fixture.file}`, () => {
      const unfolded = unfoldSymbol(fixture.source, fixture.file, fixture.symbol)!;
      expect(unfolded.split('\n').slice(1).join('\n')).toBe(fixture.expected);
    }, 120000);
  }

  test('native search results select their source without same-line neighbours', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'claude-mem-unfold-ranges-'));
    try {
      for (const fixture of fixtures) writeFileSync(join(dir, fixture.file), fixture.source);
      const result = await searchCodebase(dir, 'selected');
      expect(result.matchingSymbols.length).toBe(fixtures.length);
      for (const match of result.matchingSymbols) {
        const fixture = fixtures.find(candidate => candidate.file === match.filePath)!;
        const unfolded = unfoldSymbol(fixture.source, fixture.file, match.symbolName)!;
        expect(unfolded.split('\n').slice(1).join('\n')).toBe(fixture.expected);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);

  test('keeps preceding documentation, indentation and Python decorators', () => {
    const source = 'class Box:\n    # Method documentation.\n    @staticmethod\n    def selected():\n        return 2\n\n    def other():\n        return 3';
    const unfolded = unfoldSymbol(source, 'documented.py', 'Box.selected')!;
    expect(unfolded.split('\n').slice(1).join('\n')).toBe(
      '    # Method documentation.\n    @staticmethod\n    def selected():\n        return 2',
    );
  }, 120000);

  test('does not attach another same-line declaration\'s preceding comment', () => {
    const source = '// About first only.\nfunction first() { return 1; } function selected() { return 2; }';
    const unfolded = unfoldSymbol(source, 'comments.js', 'selected')!;
    expect(unfolded).toContain('L2-2');
    expect(unfolded.split('\n').slice(1).join('\n')).toBe('function selected() { return 2; }');
  }, 120000);

  test('keeps disjoint Haskell signature and default ranges free of intervening methods', () => {
    const source = 'class Box a where { selected :: a -> a; other :: a -> a; selected x = x }';
    const unfolded = unfoldSymbol(source, 'methods.hs', 'Box.selected')!;
    expect(unfolded).toContain('selected :: a -> a');
    expect(unfolded).toContain('selected x = x');
    expect(unfolded).not.toContain('other ::');
    expect(unfolded).not.toContain('class Box');
  }, 120000);

  for (const source of [
    '#[inline] pub fn selected() {}',
    '#[derive(Debug)] /* retained */ #[repr(C)] pub struct selected { value: i32 }',
    '#[allow(dead_code)]\n#[derive(Debug)] pub enum selected { First, Second }',
  ]) {
    test(`keeps Rust attributes belonging to ${source.split('\n').at(-1)}`, () => {
      const unfolded = unfoldSymbol(source, 'attributes.rs', 'selected')!;
      expect(unfolded.split('\n').slice(1).join('\n')).toBe(source);
    }, 120000);
  }

  test('keeps Rust attributes on the selected method without a neighbouring attribute', () => {
    const source = 'impl Box { #[inline] fn first() {} #[allow(dead_code)] /* retained */ #[inline] fn selected() {} }';
    const unfolded = unfoldSymbol(source, 'attributes.rs', 'Box.selected')!;
    expect(unfolded.split('\n').slice(1).join('\n'))
      .toBe('#[allow(dead_code)] /* retained */ #[inline] fn selected() {}');
  }, 120000);

  for (const previous of ['#[inline] fn first() {}', '#![allow(dead_code)]']) {
    test(`does not attach ${previous} to the next Rust function`, () => {
      const source = `${previous}\nfn selected() {}`;
      const unfolded = unfoldSymbol(source, 'attributes.rs', 'selected')!;
      expect(unfolded.split('\n').slice(1).join('\n')).toBe('fn selected() {}');
    }, 120000);
  }

  for (const [file, source] of [
    ['structure.c', 'struct Box { int x; };'],
    ['union.c', 'union Box { int x; float y; };'],
    ['enum.c', 'enum Box { First, Second };'],
    ['structure.cpp', 'struct Box { int x; };'],
    ['class.cpp', 'class Box { int x; };'],
    ['union.cpp', 'union Box { int x; float y; };'],
    ['enum.cpp', 'enum class Box { First, Second };'],
    ['comment.cpp', 'class Box { int x; } /* retained */;'],
    ['template.cpp', 'template <typename T> class Box { T x; };'],
  ]) {
    test(`keeps the declaration terminator in ${file}`, () => {
      const unfolded = unfoldSymbol(source, file, 'Box')!;
      expect(unfolded.split('\n').slice(1).join('\n')).toBe(source);
    }, 120000);
  }

  for (const [symbol, declaration, implementation] of [
    ['TBox.Selected', 'type TBox = class procedure Selected; end;', 'procedure TBox.Selected; begin WriteLn(2); end;'],
    ['Selected', 'procedure Selected;', 'procedure Selected; begin WriteLn(2); end;'],
  ]) {
    test(`keeps the same-line Pascal implementation for ${symbol}`, () => {
      const source = `unit Box;\ninterface\n${declaration}\nimplementation\n${implementation}\nend.`;
      const unfolded = unfoldSymbol(source, 'methods.pas', symbol)!;
      expect(unfolded.split('\n').slice(1).join('\n')).toBe(implementation);
    }, 120000);
  }
});
