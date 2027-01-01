import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('a Lua method unfolds by its bare name and with a dot', () => {
  const source = [
    'local Account = {}',
    'function Account:deposit(amount)',
    '  self.balance = self.balance + amount',
    'end',
    'function Account.new(balance) return { balance = balance } end',
    'function app.Savings:close() return "savings" end',
    'local function close() return "local" end',
  ].join('\n');
  for (const name of ['deposit', 'Account.deposit', 'Account:deposit']) {
    expect(unfoldSymbol(source, 'account.lua', name)).toContain('self.balance + amount');
  }
  expect(unfoldSymbol(source, 'account.lua', 'Savings.close')).toContain('"savings"');
  expect(unfoldSymbol(source, 'account.lua', 'close')).toContain('"local"');
  expect(unfoldSymbol(source, 'account.lua', 'posit')).toBeNull();
}, 120000);
