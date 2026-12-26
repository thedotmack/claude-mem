import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('C++ template specializations are part of the outline and own their members', () => {
  const source = [
    'template <typename T> struct Hash;',
    'template <> struct Hash<Key> {',
    '  int get() const { return 1; }',
    '};',
    'template <typename T> class Hash<T*> {',
    '  int get() const { return 2; }',
    '};',
  ].join('\n');
  expect(parseFile(source, 'hash.cpp').symbols.map(symbol => [symbol.kind, symbol.name, symbol.children?.map(child => child.name)]))
    .toEqual([['struct', 'Hash<Key>', ['get']], ['class', 'Hash<T*>', ['get']]]);
  expect(unfoldSymbol(source, 'hash.cpp', 'Hash<T*>.get')).toContain('return 2');
}, 120000);
