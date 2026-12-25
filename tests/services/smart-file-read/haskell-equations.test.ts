import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

describe('Haskell functions written as several equations', () => {
  const source = [
    'module Main where',
    '',
    'size :: Tree -> Int',
    'size Leaf = 0',
    '-- both sides',
    'size (Node l r) = go l + go r',
    '  where',
    '    go Leaf = 1',
    '    go t = size t',
    '',
    'depth :: Tree -> Int',
    'depth _ = 1',
  ].join('\n');

  test('are one symbol that covers every equation', () => {
    const symbols = parseFile(source, 'Tree.hs').symbols;
    expect(symbols.map(symbol => symbol.name)).toEqual(['size', 'depth']);
    expect(symbols[0]).toMatchObject({ lineStart: 3, lineEnd: 8 });
    expect(symbols[0].children?.map(symbol => symbol.name)).toEqual(['go']);
    const body = unfoldSymbol(source, 'Tree.hs', 'size')!;
    expect(body).toContain('size Leaf = 0');
    expect(body).toContain('go t = size t');
  }, 120000);

  test('keep the methods of two instances apart', () => {
    const instances = 'instance Show A where\n  show x = "a"\ninstance Show B where\n  show y = "b"\n';
    expect(parseFile(instances, 'Show.hs').symbols.map(symbol => symbol.children?.[0].lineStart)).toEqual([1, 3]);
  }, 120000);

  test('keep one-line local helpers of adjacent functions apart', () => {
    const helpers = 'a z = let { go x = x } in go z\nb z = let { go x = x+1 } in go z\n';
    const symbols = parseFile(helpers, 'Helpers.hs').symbols;
    expect(symbols.map(symbol => `${symbol.name} ${symbol.children?.map(child => child.name).join(',')}`)).toEqual(['a go', 'b go']);
    expect(unfoldSymbol(helpers, 'Helpers.hs', 'b.go')).toContain('go x = x+1');
  }, 120000);

  test('a class default with several equations stays one method', () => {
    const typeclass = 'class Size a where\n  size :: Maybe a -> Int\n  size Nothing = 0\n  size (Just _) = 1\n';
    const [owner] = parseFile(typeclass, 'Size.hs').symbols;
    expect(owner.children?.map(symbol => symbol.name)).toEqual(['size']);
    expect(unfoldSymbol(typeclass, 'Size.hs', 'size')).toContain('size (Just _) = 1');
  }, 120000);

  test('join when the first one follows `let` on its line', () => {
    const local = 'outer x = let go 0 = 0\n              go n = n\n          in go x\n';
    expect(parseFile(local, 'Let.hs').symbols[0].children?.map(symbol => symbol.name)).toEqual(['go']);
    expect(unfoldSymbol(local, 'Let.hs', 'outer.go')).toContain('go n = n');
  }, 120000);

  test('join across a nested block comment', () => {
    const nested = 'size Nothing = 0\n{- outer {- inner -} still outer -}\nsize (Just _) = 1\n';
    expect(parseFile(nested, 'Nested.hs').symbols.map(symbol => symbol.name)).toEqual(['size']);
    // Removing the inner comment must not join the braces around it into a new marker.
    const braces = 'size Nothing = 0\n{- {{- inner -}- outer -}\nsize (Just _) = 1\n';
    expect(parseFile(braces, 'Braces.hs').symbols.map(symbol => symbol.name)).toEqual(['size']);
  }, 120000);
});
