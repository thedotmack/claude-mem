import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

const fixtures = [
  {
    filename: 'Operators.swift',
    operator: '⊕',
    source: `infix operator ⊕
struct Vector {
  static func +(lhs: Vector, rhs: Vector) -> Vector { return lhs }
  static prefix func -(value: Vector) -> Vector { return value }
  static func ⊕(lhs: Vector, rhs: Vector) -> Vector { return rhs }
  func ordinary() -> Int { return 1 }
}
protocol Addable {
  static func +(lhs: Self, rhs: Self) -> Self
  static func ⊕(lhs: Self, rhs: Self) -> Self
}`,
    methods: ['+', '-', '⊕', 'ordinary'],
    signature: 'static func ⊕(lhs: Vector, rhs: Vector) -> Vector',
    implemented: 'return rhs',
    requirement: 'static func ⊕(lhs: Self, rhs: Self) -> Self',
  },
  {
    filename: 'Operators.scala',
    operator: '++',
    source: `class Vector {
  def +(other: Vector): Vector = this
  def unary_- : Vector = this
  def ++(other: Vector): Vector = other
  def ordinary(): Int = 1
}
trait Addable {
  def +(other: Addable): Addable
  def ++(other: Addable): Addable
}`,
    methods: ['+', 'unary_-', '++', 'ordinary'],
    signature: 'def ++(other: Vector): Vector =',
    implemented: '= other',
    requirement: 'def ++(other: Addable): Addable',
  },
];

describe('native operator method names', () => {
  for (const fixture of fixtures) {
    test(`retains native operator names and ordinary methods in ${fixture.filename}`, () => {
      const parsed = parseFile(fixture.source, fixture.filename);
      const methods = parsed.symbols.find(symbol => symbol.name === 'Vector')!.children!;
      expect(methods.map(symbol => symbol.name)).toEqual(fixture.methods);
      expect(methods.find(symbol => symbol.name === fixture.operator)!.signature).toBe(fixture.signature);
      const requirements = parsed.symbols.find(symbol => symbol.name === 'Addable')!.children!;
      expect(requirements.map(symbol => symbol.name)).toEqual(['requirement +', `requirement ${fixture.operator}`]);
      expect(requirements.every(symbol => symbol.kind === 'method')).toBe(true);
    }, 120000);

    test(`native search and unfold retain implemented and required operators in ${fixture.filename}`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'claude-mem-operator-methods-'));
      try {
        writeFileSync(join(dir, fixture.filename), fixture.source);
        const result = await searchCodebase(dir, fixture.operator);
        expect(result.matchingSymbols.map(symbol => symbol.symbolName).sort())
          .toEqual([`Addable.requirement ${fixture.operator}`, `Vector.${fixture.operator}`]);
        for (const match of result.matchingSymbols) {
          const unfolded = unfoldSymbol(fixture.source, fixture.filename, match.symbolName)!;
          if (match.symbolName === `Vector.${fixture.operator}`) {
            expect(unfolded).toContain(fixture.implemented);
            expect(unfolded).not.toContain(fixture.requirement);
          } else {
            expect(unfolded).toContain(fixture.requirement);
            expect(unfolded).not.toContain(fixture.implemented);
          }
          expect(unfolded).not.toContain('ordinary');
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 120000);
  }
});
