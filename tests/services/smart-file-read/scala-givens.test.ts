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
    ['Ordering[String]', ['compare']],
    ['String', ['shout']],
    ['limit', []],
  ]);
  expect(unfoldSymbol(source, 'a.scala', 'Ordering[String].compare')).toContain('= 2');
}, 120000);
