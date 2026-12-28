import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('a CSS @scope block is listed under its limits and owns its rules', () => {
  const source = 'img { border: 0 }\n@scope (.card) to (.body) {\n  img { border: 1px solid black }\n}\n';
  const symbols = parseFile(source, 'card.css').symbols;
  expect(symbols.map(symbol => symbol.name)).toEqual(['img', '@scope (.card) to (.body)']);
  expect(symbols[1].children?.map(symbol => symbol.name)).toEqual(['img']);
  expect(unfoldSymbol(source, 'card.css', '@scope (.card) to (.body)')).toContain('1px solid black');
}, 120000);
