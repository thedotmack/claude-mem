import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('Zig error sets are part of the outline', () => {
  const source = [
    'const std = @import("std");',
    '/// What parsing can fail with.',
    'pub const ParseError = error{',
    '    Bad,',
    '    Worse,',
    '};',
    'const Limit = 3;',
    'const Point = struct { x: i32 };',
  ].join('\n');
  const symbols = parseFile(source, 'parse.zig').symbols;
  expect(symbols.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['enum ParseError', 'class Point']);
  expect(symbols[0].jsdoc).toContain('What parsing can fail with.');
  expect(unfoldSymbol(source, 'parse.zig', 'ParseError')).toContain('Worse,');
}, 120000);
