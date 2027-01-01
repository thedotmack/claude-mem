import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile } from '../../../src/services/smart-file-read/parser.js';

const outline = (source: string) => parseFile(source, 'Shape.hs').symbols.map(symbol => [symbol.name, symbol.signature, symbol.jsdoc]);

describe('Haskell top-level functions', () => {
  test('show the type and the comment above it', () => {
    const source = [
      'module Shape where',
      '',
      '-- | The area of a shape.',
      'area :: Shape -> Double',
      'area (Circle r) = pi * r * r',
      'area (Square a) = a * a',
      '',
      'largest',
      '  :: [Shape]',
      '  -> Maybe Shape',
      '',
      '-- picks the first one',
      'largest = listToMaybe',
      '',
      '(<+>) :: Shape -> Shape -> Shape',
      'a <+> b = Both a b',
    ].join('\n');
    expect(outline(source)).toEqual([
      ['area', 'area :: Shape -> Double', '-- | The area of a shape.'],
      ['largest', 'largest :: [Shape] -> Maybe Shape', '-- picks the first one'],
      ['<+>', '(<+>) :: Shape -> Shape -> Shape', undefined],
    ]);
  }, 120000);

  test('without a type of their own keep their equation', () => {
    const source = 'first, second :: Int\nfirst = 1\nsecond = 2\nother :: Int\nthird x = x\n';
    expect(outline(source).map(([, signature]) => signature)).toEqual(['first = 1', 'second = 2', 'third x = x']);
  }, 120000);
});
