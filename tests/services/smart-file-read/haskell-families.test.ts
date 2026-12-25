import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('Haskell type families, data families and foreign imports are listed', () => {
  const source = [
    'module Codec where',
    '-- | The key of a container.',
    'type family Key c where',
    '  Key Text = Int',
    'data family Vector a',
    'foreign import ccall "math.h sin" c_sin :: Double -> Double',
    'class Codec a where',
    '  type Encoded a',
    '  encode :: a -> Encoded a',
  ].join('\n');
  const symbols = parseFile(source, 'Codec.hs').symbols;
  expect(symbols.map(symbol => [symbol.kind, symbol.name])).toEqual([['type', 'Key'], ['type', 'Vector'], ['function', 'c_sin'], ['class', 'Codec']]);
  expect(symbols[3].children?.map(symbol => symbol.name)).toEqual(['Encoded', 'encode']);
  expect(symbols[2].signature).toBe('foreign import ccall "math.h sin" c_sin :: Double -> Double');
  expect(unfoldSymbol(source, 'Codec.hs', 'Key')).toContain('Key Text = Int');
}, 120000);
