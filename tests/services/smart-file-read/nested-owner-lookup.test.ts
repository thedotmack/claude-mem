import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const cases: [string, string, Record<string, string>][] = [
  ['store.hpp', 'namespace app::db {\nclass Store {\n  void reset() { clear(); }\n};\n}', { 'Store.reset': 'clear();', 'Store::reset': 'clear();', 'db::Store::reset': 'clear();' }],
  ['store.rb', 'module App\n  class Store\n    def reset; clear; end\n    def self.open; make; end\n  end\nend', { 'Store#reset': 'clear', 'Store.open': 'make' }],
  ['store.ts', 'namespace App { export class Store { reset() { clear(); } } }', { 'Store.reset': 'clear();' }],
  ['store.rs', 'mod db {\n  impl Store { fn reset(&self) { clear() } }\n}', { 'Store.reset': 'clear()', 'Store::reset': 'clear()' }],
  ['Store.java', 'class App { class Store { void reset(int a) { one(); } void reset() { two(); } } }', { 'Store.reset': 'one();' }],
  ['store.sql', 'CREATE FUNCTION app.reset() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;', { reset: 'app.reset' }],
];

for (const [file, source, lookups] of cases) {
  test(`${file}: a symbol unfolds without the namespace around its owner`, () => {
    for (const [name, body] of Object.entries(lookups)) expect(unfoldSymbol(source, file, name)).toContain(body);
  }, 120000);
}

test('a full path comes before a shorter one, and part of a name does not match', () => {
  const source = 'namespace App { export class Store { reset() { inner(); } } }\nclass Store { reset() { outer(); } }';
  expect(unfoldSymbol(source, 'both.ts', 'Store.reset')).toContain('outer();');
  expect(unfoldSymbol(source, 'both.ts', 'ore.reset')).toBeNull();
  expect(unfoldSymbol('.card { a: b }', 'card.css', 'card')).toBeNull();
}, 120000);
