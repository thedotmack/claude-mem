import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const cases: Array<[file: string, source: string, owner: string]> = [
  ['A.java', 'class A {\n  void up() {\n    Runnable r = new Runnable() {\n      public void run() { inner(); }\n    };\n  }\n  void run() { real(); }\n}\n', 'new Runnable()'],
  ['E.java', 'enum A {\n  ONE {\n    void run() { inner(); }\n  };\n  void run() { real(); }\n}\n', 'ONE'],
  ['A.kt', 'class A {\n  val r = object : Runnable {\n    override fun run() { inner() }\n  }\n  fun run() { real() }\n}\n', 'object : Runnable'],
  ['A.scala', 'class A {\n  val r = new Runnable {\n    def run() = inner()\n  }\n  def run() = real()\n}\n', 'new Runnable'],
  ['A.php', '<?php\nclass A {\n  function up() { return new class extends B { function run() { inner(); } }; }\n  function run() { real(); }\n}\n', 'class extends B'],
  ['A.ts', 'class A {\n  static r = class extends B {\n    run() { inner(); }\n  };\n  run() { real(); }\n}\n', 'class extends B'],
  ['A.js', 'class A {\n  up() {\n    return class extends B {\n      run() { inner(); }\n    };\n  }\n  run() { real(); }\n}\n', 'class extends B'],
];

for (const [file, source, owner] of cases) {
  test(`${file}: a method of an anonymous class does not hide the method of the class around it`, () => {
    const [outer] = parseFile(source, file).symbols;
    expect(outer.children?.find(child => child.children?.length)?.name).toBe(owner);
    expect(unfoldSymbol(source, file, 'A.run')).toContain('real()');
    expect(unfoldSymbol(source, file, `A.${owner}.run`)).toContain('inner()');
  }, 120000);
}

test('a class assigned to a variable is still listed once', () => {
  const source = 'export const A = class {\n  run() {}\n};\nexport default class {\n  go() {}\n}\n';
  expect(parseFile(source, 'a.ts').symbols.map(symbol => [symbol.name, symbol.children?.map(child => child.name)]))
    .toEqual([['A', ['run']], ['default', ['go']]]);
}, 120000);
