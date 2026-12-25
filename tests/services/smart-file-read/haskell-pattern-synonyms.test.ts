import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('Haskell pattern synonyms are listed once, in every form', () => {
  const source = [
    'module Expr where',
    'pattern Zero :: Expr',
    'pattern Zero = Lit 0',
    'pattern Neg x = Unary Minus x',
    'pattern Add x y = Binary Plus x y',
    'pattern Loop i from to body = For i from to body',
    'pattern x :+ y <- Binary Plus x y where',
    '  x :+ y = simplify x y',
    'pattern Point {px, py} = (px, py)',
  ].join('\n');
  expect(parseFile(source, 'Expr.hs').symbols.map(symbol => symbol.name)).toEqual(['Zero', 'Neg', 'Add', 'Loop',':+', 'Point']);
  expect(unfoldSymbol(source, 'Expr.hs', ':+')).toContain('simplify x y');
}, 120000);
