import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('a Ruby constant assigned a class with a block owns the methods in it', () => {
  const source = [
    'class User',
    '  Point = Struct.new(:x) do',
    '    def label; "point"; end',
    '  end',
    '  NotFound = Class.new(StandardError) { def message; "missing"; end }',
    '  Pair = Data.define(:a) do',
    '    def swap; end',
    '  end',
    '  LIST = Array.new(3) do',
    '    1',
    '  end',
    '  def message; "user"; end',
    'end',
  ].join('\n');
  const [user] = parseFile(source, 'user.rb').symbols;
  expect(user.children?.map(symbol => [symbol.name, symbol.children?.map(child => child.name)])).toEqual([
    ['Point', ['label']], ['NotFound', ['message']], ['Pair', ['swap']], ['message', undefined],
  ]);
  expect(user.children?.[0].signature).toBe('Point = Struct.new(:x)');
  expect(unfoldSymbol(source, 'user.rb', 'User#message')).toContain('"user"');
}, 120000);

test('a constant assigned a class without a block is listed too', () => {
  const source = [
    'module Billing',
    '  # The card was declined.',
    '  CardDeclined = Class.new(StandardError)',
    '  Price = Struct.new(:amount, :currency, keyword_init: true)',
    '  Point = Data.define(:x, :y)',
    '  CLIENT = Client.new(1)',
    '  def self.charge; end',
    'end',
  ].join('\n');
  const [billing] = parseFile(source, 'billing.rb').symbols;
  expect(billing.children?.map(symbol => [symbol.kind, symbol.name, symbol.signature])).toEqual([
    ['class', 'CardDeclined', 'CardDeclined = Class.new(StandardError)'],
    ['class', 'Price', 'Price = Struct.new(:amount, :currency, keyword_init: true)'],
    ['class', 'Point', 'Point = Data.define(:x, :y)'],
    ['method', 'self.charge', 'def self.charge'],
  ]);
  expect(unfoldSymbol(source, 'billing.rb', 'CardDeclined')).toContain('The card was declined.');
}, 120000);

test('scoped constants and calls without arguments work the same way', () => {
  const source = 'class User\n  Missing = ::Class.new(StandardError) { def message; "missing"; end }\n  User::Helpers = Module.new do\n    def help; end\n  end\n  def message; "user"; end\nend\n';
  const [user] = parseFile(source, 'scoped.rb').symbols;
  expect(user.children?.map(symbol => [symbol.name, symbol.children?.map(child => child.name)])).toEqual([
    ['Missing', ['message']], ['User::Helpers', ['help']], ['message', undefined],
  ]);
  expect(user.children?.[1].signature).toBe('User::Helpers = Module.new');
  expect(unfoldSymbol(source, 'scoped.rb', 'User#message')).toContain('"user"');
}, 120000);
