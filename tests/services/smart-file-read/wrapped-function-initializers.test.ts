import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

const source = [
  'export const increment = (((value) => {',
  '  return value + 1;',
  '}));',
  'let ordinary = (/* callable */ function internal(value) { return value; });',
  'var values = (function* inner() { yield 1; });',
  'const asyncArrow = (async (value) => await value);',
  'let asyncFunction = (async function () { return 2; });',
  'var asyncGenerator = (async function* () { yield 3; });',
  'const first = (() => 4), second = ((() => 5));',
  'const direct = () => 6;',
].join('\n');
const names = ['increment', 'ordinary', 'values', 'asyncArrow', 'asyncFunction', 'asyncGenerator', 'first', 'second', 'direct'];
const nonFunctions = [
  'const scalar = (42);',
  'let called = (() => 1)();',
  'var callback = wrap(() => 2);',
  'const chosen = flag ? (() => 3) : (() => 4);',
  'const sequence = (1, () => 5);',
].join('\n');

for (const extension of ['js', 'cjs', 'ts', 'tsx']) {
  describe(`wrapped function initializers in ${extension}`, () => {
    test('keeps variable identities through parentheses for every declaration and function form', () => {
      const file = parseFile(source, `initializers.${extension}`);
      expect(file.symbols.map(symbol => symbol.name)).toEqual(names);
      expect(file.symbols.every(symbol => symbol.kind === 'function')).toBe(true);
      expect(file.symbols.map(symbol => symbol.exported)).toEqual([true, false, false, false, false, false, false, false, false]);
      expect(file.symbols[0].signature).toBe('export const increment = (((value) =>');
      expect(file.symbols[0].lineStart).toBe(0);
      expect(file.symbols[0].lineEnd).toBe(2);
      const unfolded = unfoldSymbol(source, `initializers.${extension}`, 'increment');
      expect(unfolded).toContain('return value + 1;');
      expect(unfolded).not.toContain('let ordinary');
    }, 120000);

    test('does not treat other expression values, invoked functions or callbacks as function variables', () => {
      expect(parseFile(nonFunctions, `controls.${extension}`).symbols).toEqual([]);
    }, 120000);
  });
}

for (const extension of ['ts', 'tsx']) {
  test(`keeps function values through erased ${extension} expression wrappers`, () => {
    const code = [
      'type Mapper = (value: number) => number;',
      'export const asserted = ((value: number) => value + 1) as Mapper;',
      'let checked = ((value: number) => value + 2) satisfies Mapper;',
      'var nonNull = (((value: number) => value + 3))!;',
      'const specialized = ((<T,>(value: T) => value))<number>;',
      'const scalar = (42 as number);',
      'const invoked = (((value: number) => value + 4) as Mapper)(1);',
      ...(extension === 'ts' ? ['const angle = <Mapper>((value: number) => value + 5);'] : []),
    ].join('\n');
    expect(parseFile(code, `typed.${extension}`).symbols.map(symbol => symbol.name))
      .toEqual(['Mapper', 'asserted', 'checked', 'nonNull', 'specialized', ...(extension === 'ts' ? ['angle'] : [])]);
    expect(unfoldSymbol(code, `typed.${extension}`, 'checked')).toContain('satisfies Mapper;');
  }, 120000);
}

test('native batch search returns the bound variable name and an independently unfoldable source range', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'owned-wrapped-initializers-'));
  try {
    writeFileSync(join(directory, 'initializers.js'), source);
    const results = await searchCodebase(directory, 'increment');
    expect(results.matchingSymbols.map(symbol => [symbol.filePath, symbol.symbolName]))
      .toEqual([['initializers.js', 'increment']]);
    expect(unfoldSymbol(source, 'initializers.js', results.matchingSymbols[0].symbolName)).toContain('return value + 1;');
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 120000);
