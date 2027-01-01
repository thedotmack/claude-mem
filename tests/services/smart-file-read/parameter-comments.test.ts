import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

describe('line comments between parameters', () => {
  const cases: Array<[file: string, source: string, signature: string]> = [
    ['a.ts', 'export function f(\n  a: number, // first\n  // alone\n  b: string,\n): void {}\n', 'export function f( a: number, b: string, ): void'],
    ['a.js', 'function f(\n  a, // first\n  b\n) {}\n', 'function f( a, b )'],
    ['a.py', 'def f(\n    a: int,  # first: one\n    *args,\n    **kw,\n):\n    return 1\n', 'def f( a: int, *args, **kw, )'],
    ['a.go', 'package a\nfunc F(\n\ta int, // first\n\tb string,\n) error {\n\treturn nil\n}\n', 'func F( a int, b string, ) error'],
    ['a.rs', 'fn f(\n    a: u8, // first\n    b: u8,\n) -> u8 { 1 }\n', 'fn f( a: u8, b: u8, ) -> u8'],
    ['a.cpp', 'int f(int a, // first\n      int b) { return 1; }\n', 'int f(int a, int b)'],
    ['a.php', '<?php\nfunction f(\n  int $a, // first\n  int $b, # second\n): int { return 1; }\n', 'function f( int $a, int $b, ): int'],
    ['a.kt', 'fun f(\n  a: Int, // first\n  b: Int,\n): Int { return 1 }\n', 'fun f( a: Int, b: Int, ): Int'],
    ['a.swift', 'func f(\n  a: Int, // first\n  b: Int\n) -> Int { 1 }\n', 'func f( a: Int, b: Int ) -> Int'],
    ['a.rb', 'def f(\n  a, # first\n  b\n)\nend\n', 'def f( a, b )'],
    ['a.lua', 'function f(\n  a, -- first\n  b\n) end\n', 'function f( a, b )'],
    ['a.zig', 'fn f(\n  a: u8, // first\n  b: u8,\n) u8 { return 1; }\n', 'fn f( a: u8, b: u8, ) u8'],
  ];
  for (const [file, source, signature] of cases) {
    test(`do not hide the parameters after them in ${file}`, () => {
      expect(parseFile(source, file).symbols.map(symbol => symbol.signature)).toEqual([signature]);
      expect(unfoldSymbol(source, file, parseFile(source, file).symbols[0].name)).toContain('first');
    }, 120000);
  }

  test('keep a default value that only looks like a comment, and the doc comment above', () => {
    const source = '/** Doc. */\nfunction f(url = "http://x/#a", /* retries */ n = 1) {}\n';
    const [symbol] = parseFile(source, 'b.ts').symbols;
    expect(symbol.signature).toBe('function f(url = "http://x/#a", /* retries */ n = 1)');
    expect(symbol.jsdoc).toBe('/** Doc. */');
  }, 120000);

  test('stay out of the name of a Java constructor', () => {
    const source = 'class G {\n  G(int a, // first\n    int b) { }\n}\n';
    expect(parseFile(source, 'G.java').symbols[0].children?.map(symbol => symbol.name)).toEqual(['G(int a, int b)']);
  }, 120000);
});
