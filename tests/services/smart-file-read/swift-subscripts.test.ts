import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('Swift subscripts are part of the outline, one per parameter list', () => {
  const source = 'struct Grid {\n  subscript(row: Int) -> Int {\n    get { 1 }\n  }\n  subscript(at key: String) -> Int { 2 }\n}\n';
  const [grid] = parseFile(source, 'Grid.swift').symbols;
  expect(grid.children?.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['method subscript(row: Int)', 'method subscript(at key: String)']);
  expect(grid.children?.[0].signature).toBe('subscript(row: Int) -> Int');
  expect(unfoldSymbol(source, 'Grid.swift', 'Grid.subscript(at key: String)')).toContain('{ 2 }');
}, 120000);
