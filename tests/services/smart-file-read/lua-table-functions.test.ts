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
  expect(symbols.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['function M.open', 'function setup']);
  expect(symbols[0].signature).toBe('open = function(path)');
  expect(unfoldSymbol(source, 'plugin.lua', 'setup')).toContain('return opts end');
}, 120000);

test('functions under a bracketed key are listed with that key', () => {
  const source = [
    'local handlers = {',
    '  ["textDocument/hover"] = function(err) return err end,',
    '  [1] = function() end,',
    '  [vim.ESC] = function() end,',
    '  ["my lsp"] = { stop = function() return "stopped" end },',
    '  [name()] = function() end,',
    '}',
    'handlers["late"] = function() end',
    'return { ["<leader>q"] = function() vim.cmd("q") end }',
  ].join('\n');
  expect(parseFile(source, 'lsp.lua').symbols.map(symbol => symbol.name)).toEqual([
    'handlers["textDocument/hover"]', 'handlers[1]', 'handlers[vim.ESC]', 'handlers["my lsp"].stop', 'handlers["late"]', '["<leader>q"]',
  ]);
  expect(unfoldSymbol(source, 'lsp.lua', 'handlers["textDocument/hover"]')).toContain('return err');
  expect(unfoldSymbol(source, 'lsp.lua', 'stop')).toContain('"stopped"');
}, 120000);

test('functions with one name in several Lua tables stay apart', () => {
  const source = [
    'local A = { open = function() return 1 end }',
    'B.io = { open = function() return 2 end, file = { open = function() return 3 end } }',
    'function A.close() return 4 end',
  ].join('\n');
  expect(parseFile(source, 'tables.lua').symbols.map(symbol => symbol.name)).toEqual(['A.open', 'B.io.open', 'B.io.file.open', 'A.close']);
  expect(unfoldSymbol(source, 'tables.lua', 'B.io.open')).toContain('return 2');
  expect(unfoldSymbol(source, 'tables.lua', 'B.io.file.open')).toContain('return 3');
}, 120000);
