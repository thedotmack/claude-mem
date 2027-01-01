import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const source = [
  'class Totals(x: Int):',
  '  def add(n: Int): Int =',
  '    val y = 1',
  '    y + n // inner',
  '    // still add',
  '',
  '  // Doubles it.',
  '  def double(n: Int): Int =',
  '    n * 2',
  '',
  '  /** Triples it.',
  '    * Twice. */',
  '  def triple = 3',
  '',
  '// The entry point.',
  'def start(x: Int): Int =',
  '  x + 1',
  '',
  'def last = 1',
].join('\n');

test('an indented Scala 3 body ends before the comment of the next declaration', () => {
  const symbols = parseFile(source, 'Totals.scala').symbols;
  const range = (symbol: (typeof symbols)[number]) => `${symbol.name} L${symbol.lineStart + 1}-${symbol.lineEnd + 1}`;
  expect(symbols.flatMap(symbol => [range(symbol), ...(symbol.children ?? []).map(range)])).toEqual([
    'Totals L1-13', 'add L2-5', 'double L8-9', 'triple L13-13', 'start L16-17', 'last L19-19',
  ]);
}, 120000);

test('unfolding a Scala 3 method leaves the next one out', () => {
  expect(unfoldSymbol(source, 'Totals.scala', 'add')).toBe(
    '// 📍 Totals.scala L2-5\n  def add(n: Int): Int =\n    val y = 1\n    y + n // inner\n    // still add',
  );
  expect(unfoldSymbol(source, 'Totals.scala', 'double')).toEndWith('\n  // Doubles it.\n  def double(n: Int): Int =\n    n * 2');
}, 120000);
