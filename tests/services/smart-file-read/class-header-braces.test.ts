import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile } from '../../../src/services/smart-file-read/parser.js';

const cases: [string, string, string[]][] = [
  ['types.ts', 'interface Options<T = {}> extends Base { a: T }\nexport class View<T = {}> extends mix({ a: 1 }) implements Shown { }\nabstract class Row<T extends { id: string }> { }\nclass Plain { }',
    ['interface Options<T = {}> extends Base', 'export class View<T = {}> extends mix({ a: 1 }) implements Shown', 'abstract class Row<T extends { id: string }>', 'class Plain']],
  ['mixin.js', 'export default class View extends mix({ a: 1 }) { }', ['export default class View extends mix({ a: 1 })']],
  ['Types.java', '@Uses({A.class, B.class}) class User extends Base { }\n@Uses({A.class}) interface Port { }\n@Uses({A.class}) enum Mode { ON }\n@Uses({A.class}) record Point(int x) { }',
    ['@Uses({A.class, B.class}) class User extends Base', '@Uses({A.class}) interface Port', '@Uses({A.class}) enum Mode', '@Uses({A.class}) record Point(int x)']],
  ['Types.kt', 'class Button(val onClick: () -> Unit = { }, val size: Int) : View({ 1 }) {\n  fun draw() { }\n}\nobject Main : View({ }) { }\nclass Bare(val a: Int)',
    ['class Button(val onClick: () -> Unit = { }, val size: Int) : View({ 1 })', 'object Main : View({ })', 'class Bare(val a: Int)']],
  ['Types.scala', 'class Button(f: Int => Int = { x => x }) extends View { def a = 1 }\nobject Main extends View({ 1 }) { }\nclass Bare(a: Int)',
    ['class Button(f: Int => Int = { x => x }) extends View', 'object Main extends View({ 1 })', 'class Bare(a: Int)']],
  ['types.rs', 'struct Buffer<T = [u8; { 3 }]> { a: T }\nstruct Pair(i32, i32);\ntrait Sized<const N: usize = { 1 }> { }\nimpl Sized<{ 1 }> for Pair { }',
    ['struct Buffer<T = [u8; { 3 }]>', 'struct Pair(i32, i32);', 'trait Sized<const N: usize = { 1 }>', 'impl Sized<{ 1 }> for Pair']],
];

for (const [file, source, signatures] of cases) {
  test(`${file}: braces inside a class header stay in its signature`, () => {
    expect(parseFile(source, file).symbols.map(symbol => symbol.signature)).toEqual(signatures);
  }, 120000);
}
