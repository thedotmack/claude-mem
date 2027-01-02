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
  ['a.go', 'type Handler func(args map[string]interface{}) error\n', 'type Handler func(args map[string]interface{}) error'],
  ['set.go', 'type Set map[string]struct{}\n', 'type Set map[string]struct{}'],
  ['point.go', 'type Point struct {\n\tTags map[string]struct{}\n}\n', 'type Point struct'],
  ['empty.ts', 'type Loader = (options: {}) => Promise<void>;\n', 'type Loader = (options: {}) => Promise<void>;'],
  ['callback.ts', 'export type OnSave = (event: { id: number }) => void;\n', 'export type OnSave = (event: { id: number }) => void;'],
  ['generic.ts', 'type IdOf<T extends { id: string }> =\n  T["id"];\n', 'type IdOf<T extends { id: string }> = T["id"];'],
  ['record.ts', 'type Users = Record<string, { name: string }>;\n', 'type Users = Record<string, { name: string }>;'],
  ['props.ts', 'type Props = Base<A> & {\n  onSave: (id: string) => void;\n};\n', 'type Props = Base<A> &'],
  ['callback.go', 'type Handler func(in struct{ ID int }) (out string, err error)\n', 'type Handler func(in struct{ ID int }) (out string, err error)'],
  ['a.hs', 'type Names =\n  Map Int String\n', 'type Names = Map Int String'],
];

for (const [file, source, signature] of cases) {
  test(`${file}: the signature of a type alias includes the aliased type`, () => {
    expect(parseFile(source, file).symbols.map(symbol => symbol.signature.replace(/\s+/g, ' '))).toEqual([signature]);
  }, 120000);
}
