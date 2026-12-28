import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('Swift macro declarations are listed', () => {
  const source = [
    '@freestanding(expression)',
    'public macro stringify<T>(_ value: T) -> (T, String) = #externalMacro(module: "Macros", type: "StringifyMacro")',
  ].join('\n');
  const symbols = parseFile(source, 'Macros.swift').symbols;
  expect(symbols.map(symbol => [symbol.kind, symbol.name])).toEqual([['macro', 'stringify']]);
  expect(symbols[0].signature).toContain('public macro stringify<T>(_ value: T) -> (T, String)');
  expect(unfoldSymbol(source, 'Macros.swift', 'stringify')).toContain('StringifyMacro');
}, 120000);
