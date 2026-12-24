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

test('subscripts that differ only in their return type have distinct names', () => {
  const source = 'struct Row {\n  subscript(i: Int) -> Int { 1 }\n  subscript(i: Int) -> String { "two" }\n}\n';
  expect(parseFile(source, 'Row.swift').symbols[0].children?.map(symbol => symbol.name))
    .toEqual(['subscript(i: Int) -> Int', 'subscript(i: Int) -> String']);
  expect(unfoldSymbol(source, 'Row.swift', 'Row.subscript(i: Int) -> String')).toContain('"two"');
  expect(unfoldSymbol(source, 'Row.swift', 'Row.subscript(i: Int)')).toContain('{ 1 }');
}, 120000);

test('a subscript requirement does not hide its default implementation', () => {
  const parts = ['protocol P {\n  subscript(i: Int) -> Int { get }\n}\n', 'extension P {\n  subscript(i: Int) -> Int { 42 }\n}\n'];
  for (const source of [parts.join(''), parts.reverse().join('')]) {
    expect(unfoldSymbol(source, 'P.swift', 'P.subscript(i: Int)')).toContain('42');
    expect(unfoldSymbol(source, 'P.swift', 'P.requirement subscript(i: Int)')).toContain('{ get }');
  }
}, 120000);
