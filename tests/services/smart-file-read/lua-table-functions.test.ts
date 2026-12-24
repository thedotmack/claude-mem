import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('functions in a Lua table are part of the outline', () => {
  const source = [
    'local M = {',
    '  open = function(path)',
    '    return path',
    '  end,',
    '  limit = 3,',
    '}',
    'return { setup = function(opts) return opts end }',
  ].join('\n');
  const symbols = parseFile(source, 'plugin.lua').symbols;
  expect(symbols.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['function open', 'function setup']);
  expect(symbols[0].signature).toBe('open = function(path)');
  expect(unfoldSymbol(source, 'plugin.lua', 'setup')).toContain('return opts end');
}, 120000);
