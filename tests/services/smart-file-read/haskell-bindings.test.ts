import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('Haskell bindings without arguments and infix operators are part of the outline', () => {
  const source = 'main :: IO ()\nmain = do\n  print answer\n\nanswer = 42\n\nx <+> y = x\n\nsize Leaf = 0\nsize t = go t\n  where\n    limit = 9\n    go _ = limit\n';
  const symbols = parseFile(source, 'Main.hs').symbols;
  expect(symbols.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['function main', 'function answer', 'function <+>', 'function size']);
  // A local value stays out: only the helpers of a function are listed.
  expect(symbols[3].children?.map(symbol => symbol.name)).toEqual(['go']);
  expect(unfoldSymbol(source, 'Main.hs', 'main')).toContain('print answer');
  expect(unfoldSymbol(source, 'Main.hs', '<+>')).toContain('x <+> y = x');
}, 120000);

test('an operator of a typeclass is one method with its type and its default', () => {
  const source = 'class Join a where\n  (<+>) :: a -> a -> a\n  x <+> y = x\n';
  const [owner] = parseFile(source, 'Join.hs').symbols;
  expect(owner.children?.map(symbol => symbol.name)).toEqual(['(<+>)']);
  expect(owner.children?.[0].signature).toBe('(<+>) :: a -> a -> a');
  expect(unfoldSymbol(source, 'Join.hs', 'Join.(<+>)')).toContain('x <+> y = x');
}, 120000);
