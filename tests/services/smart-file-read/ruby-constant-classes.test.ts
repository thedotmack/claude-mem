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
