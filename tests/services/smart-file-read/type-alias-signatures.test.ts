import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile } from '../../../src/services/smart-file-read/parser.js';

const cases: Array<[file: string, source: string, signature: string]> = [
  ['a.py', 'type Pair[T] = tuple[T, T]\n', 'type Pair[T] = tuple[T, T]'],
  ['a.cpp', 'using Id =\n  unsigned long;\n', 'using Id = unsigned long;'],
  ['a.kt', 'typealias Handler =\n  (Event) -> Unit\n', 'typealias Handler = (Event) -> Unit'],
  ['a.swift', 'typealias Handler =\n  (Event) -> Void\n', 'typealias Handler = (Event) -> Void'],
  ['a.scala', 'type Names =\n  Map[Int, String]\n', 'type Names = Map[Int, String]'],
  ['a.ts', 'export type State =\n  | "on"\n  | "off";\n', 'export type State = | "on" | "off";'],
  ['a.hs', 'type Names =\n  Map Int String\n', 'type Names = Map Int String'],
];

for (const [file, source, signature] of cases) {
  test(`${file}: the signature of a type alias includes the aliased type`, () => {
    expect(parseFile(source, file).symbols.map(symbol => symbol.signature.replace(/\s+/g, ' '))).toEqual([signature]);
  }, 120000);
}
