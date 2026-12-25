import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('Haskell instances are listed by class and type, and own their methods', () => {
  const source = [
    'module Tree where',
    'instance Show a => Show (Tree a) where',
    '  show Leaf = "leaf"',
    '  show (Node l) = show l',
    'instance Show Color where',
    '  show = name',
    'instance Eq Color',
    'instance a :<: b where',
    '  inject = id',
  ].join('\n');
  const symbols = parseFile(source, 'Tree.hs').symbols;
  expect(symbols.map(symbol => [symbol.kind, symbol.name, symbol.children?.map(child => `${child.kind} ${child.name}`)])).toEqual([
    ['impl', 'Show (Tree a)', ['method show']],
    ['impl', 'Show Color', ['method show']],
    ['impl', 'Eq Color', []],
    ['impl', 'a :<: b', ['method inject']],
  ]);
  expect(symbols[0].signature).toBe('instance Show a => Show (Tree a) where');
  expect(unfoldSymbol(source, 'Tree.hs', 'Show Color.show')).toContain('show = name');
}, 120000);
