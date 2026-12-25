import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const outline = (source: string, file: string) =>
  parseFile(source, file).symbols.map(symbol => `${symbol.kind} ${symbol.name}`);

describe('type declarations are part of the outline', () => {
  test('C++ using aliases and concepts', () => {
    const source = 'using Id = int;\ntemplate <typename T>\nusing List = Vec<T>;\ntemplate <typename T>\nconcept Small = sizeof(T) < 8;\nusing std::swap;\n';
    expect(outline(source, 'types.cpp')).toEqual(['type Id', 'type List', 'type Small']);
    expect(unfoldSymbol(source, 'types.cpp', 'List')).toContain('template <typename T>\nusing List = Vec<T>;');
  }, 120000);

  test('Rust unions', () => {
    expect(outline('pub union Bits { int: u32, float: f32 }\n', 'bits.rs')).toEqual(['struct Bits']);
  }, 120000);

  test('Kotlin and Swift type aliases', () => {
    expect(outline('typealias Handler = (Event) -> Unit\nclass Event\n', 'a.kt')).toEqual(['type Handler', 'class Event']);
    expect(outline('typealias Handler = (Event) -> Void\nclass Event {}\n', 'a.swift')).toEqual(['type Handler', 'class Event']);
  }, 120000);

  test('Scala enums hold their methods, and type aliases are listed', () => {
    const source = 'type Id = Int\nenum Color {\n  case Red, Green\n  def hex: String = "#"\n}\n';
    const file = parseFile(source, 'color.scala');
    expect(file.symbols.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['type Id', 'enum Color']);
    expect(file.symbols[1].children?.map(symbol => symbol.name)).toEqual(['hex']);
  }, 120000);

  test('Python type statements', () => {
    expect(outline('type Id = int\ntype Pair[T] = tuple[T, T]\n', 'types.py')).toEqual(['type Id', 'type Pair']);
  }, 120000);
});
