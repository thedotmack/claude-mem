import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('a Scala package object is listed and owns its members', () => {
  const source = 'package app\n\npackage object util {\n  type Id = Long\n  def clamp(x: Int) = x max 0\n}\n';
  const symbols = parseFile(source, 'package.scala').symbols;
  expect(symbols.map(symbol => symbol.signature)).toEqual(['package object util']);
  expect(symbols[0].children?.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['type Id', 'method clamp']);
  expect(unfoldSymbol(source, 'package.scala', 'util.clamp')).toContain('x max 0');
}, 120000);
