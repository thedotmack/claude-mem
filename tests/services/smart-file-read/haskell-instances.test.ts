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

test('a local helper of a class or instance method stays a function', () => {
  const source = [
    'class Size a where',
    '  size x = count x',
    '    where count y = 1',
    'instance Size Int where',
    '  size x = count x',
    '    where count y = 1',
  ].join('\n');
  const kinds = parseFile(source, 'Size.hs').symbols.map(symbol => symbol.children?.map(method => [method.kind, method.children?.map(local => `${local.kind} ${local.name}`)]));
  expect(kinds).toEqual([[['method', ['function count']]], [['method', ['function count']]]]);
}, 120000);
