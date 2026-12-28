import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('a method of a generic Go type unfolds by the plain type name', () => {
  const source = 'package a\n\nfunc (s *Stack[T]) Len() int { return 1 }\n\nfunc (m Map[K, V]) Len() int { return 2 }\n';
  expect(unfoldSymbol(source, 'a.go', 'Stack.Len')).toContain('return 1');
  expect(unfoldSymbol(source, 'a.go', 'Map.Len')).toContain('return 2');
  expect(unfoldSymbol(source, 'a.go', 'Map[K, V].Len')).toContain('return 2');
}, 120000);

test('a method of a generic Rust type unfolds by the plain type name', () => {
  const source = 'impl<T> Stack<T> {\n    fn len(&self) -> u8 { 1 }\n}\nimpl<K, V> Map<K, V> {\n    fn len(&self) -> u8 { 2 }\n}\n';
  expect(unfoldSymbol(source, 'a.rs', 'Stack.len')).toContain('{ 1 }');
  expect(unfoldSymbol(source, 'a.rs', 'Map.len')).toContain('{ 2 }');
  expect(unfoldSymbol(source, 'a.rs', 'Map<K, V>.len')).toContain('{ 2 }');
}, 120000);

test('spaces and non-ASCII letters in a generic owner do not break the plain name', () => {
  expect(unfoldSymbol('package a\n\nfunc (s *Stack [T]) Len() int { return 1 }\n', 'a.go', 'Stack.Len')).toContain('return 1');
  expect(unfoldSymbol('impl<T> Stack <T> {\n    fn len(&self) -> u8 { 1 }\n}\n', 'a.rs', 'Stack.len')).toContain('{ 1 }');
  expect(unfoldSymbol('impl<T> Café<T> {\n    fn len(&self) -> u8 { 1 }\n}\n', 'a.rs', 'Café.len')).toContain('{ 1 }');
}, 120000);
