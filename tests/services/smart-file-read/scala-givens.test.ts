import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('Scala givens and extensions own their methods', () => {
  const source = [
    'given intOrd: Ordering[Int] with',
    '  def compare(a: Int, b: Int) = 1',
    '',
    'given Ordering[String] with',
    '  def compare(a: String, b: String) = 2',
    '',
    'extension (s: String)',
    '  def shout = 3',
    '',
    'given limit: Int = 4',
  ].join('\n');
  expect(parseFile(source, 'a.scala').symbols.map(symbol => [symbol.name, symbol.children?.map(child => child.name)])).toEqual([
    ['intOrd', ['compare']],
    ['given Ordering[String]', ['compare']],
    ['extension String', ['shout']],
    ['limit', []],
  ]);
  expect(unfoldSymbol(source, 'a.scala', 'given Ordering[String].compare')).toContain('= 2');
}, 120000);

test('an unnamed given does not share the name of its trait, and headers stop at the body', () => {
  const source = [
    'trait Show {',
    '  def show: String = "trait"',
    '}',
    'given Show with',
    '  def show = "given"',
    'extension (s: String)',
    '  def shout = { 3 }',
    '  def low = 4',
    'extension [T](x: List[T])(using',
    '    Ord[T])',
    '  def top = 1',
  ].join('\n');
  const symbols = parseFile(source, 'show.scala').symbols;
  expect(symbols.map(symbol => symbol.signature)).toEqual([
    'trait Show', 'given Show with', 'extension (s: String)', 'extension [T](x: List[T])(using Ord[T])',
  ]);
  expect(symbols[2].children?.map(child => child.name)).toEqual(['shout', 'low']);
  expect(unfoldSymbol(source, 'show.scala', 'given Show.show')).toContain('"given"');
  expect(unfoldSymbol(source, 'show.scala', 'Show.show')).toContain('"trait"');
}, 120000);
