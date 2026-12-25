import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const sources: Record<string, string> = {
  'store.rs': 'impl Store {\n    fn fetch(&self) {}\n}\nimpl api::Remote {\n    fn sync(&self) {}\n}\n',
  'stack.rs': 'impl<T> Stack<T> {\n    fn len(&self) -> u8 { 1 }\n}\n',
  'shop.php': '<?php\nclass Shop {\n  static function boot() {}\n}\n',
  'cache.rb': 'module App\n  class Cache\n    def reset; end\n  end\nend\n',
  'cart.cpp': 'struct Cart {\n  int total() { return 1; }\n};\n',
};
const cases: Array<[file: string, query: string, symbol: string]> = [
  ['store.rs', 'Store::fetch', 'Store.fetch'],
  ['store.rs', 'api::Remote::sync', 'api::Remote.sync'],
  ['stack.rs', 'Stack::len', 'Stack.len'],
  ['shop.php', 'Shop::boot', 'Shop.boot'],
  ['cache.rb', 'App::Cache', 'App.Cache'],
  ['cart.cpp', 'Cart::total', 'Cart.total'],
];

for (const [file, query, symbol] of cases) {
  test(`${file}: ${query} unfolds as the language writes it`, () => {
    expect(unfoldSymbol(sources[file], file, query)).toBe(unfoldSymbol(sources[file], file, symbol));
    expect(unfoldSymbol(sources[file], file, symbol)).not.toBeNull();
  }, 120000);
}

test('an unknown owner in a scope path is still a miss', () => {
  expect(unfoldSymbol(sources['store.rs'], 'store.rs', 'Other::fetch')).toBeNull();
}, 120000);
