import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const cases: Array<[file: string, source: string]> = [
  ['a.py', 'class A:\n    def up(self):\n        def run():\n            return inner()\n        return run\n\n    def run(self):\n        return real()\n'],
  ['a.ts', 'class A {\n  up() {\n    function run() { inner(); }\n    run();\n  }\n  run() { real(); }\n}\n'],
  ['a.kt', 'class A {\n  fun up() {\n    fun run() { inner() }\n    run()\n  }\n  fun run() { real() }\n}\n'],
  ['a.scala', 'class A {\n  def up() = {\n    def run() = inner()\n    run()\n  }\n  def run() = real()\n}\n'],
];

for (const [file, source] of cases) {
  test(`${file}: a local function does not hide the method of the same name`, () => {
    expect(unfoldSymbol(source, file, 'A.run')).toContain('real()');
    expect(unfoldSymbol(source, file, 'run')).toContain('real()');
  }, 120000);
}

test('a top-level function wins over a local one, which stays reachable when it is alone', () => {
  const source = 'def up():\n    def run():\n        return inner()\n    def only():\n        return 1\n\ndef run():\n    return real()\n';
  expect(unfoldSymbol(source, 'top.py', 'run')).toContain('real()');
  expect(unfoldSymbol(source, 'top.py', 'only')).toContain('return 1');
}, 120000);

test('a local function of a getter does not hide a method either', () => {
  const source = 'class A {\n  get value() {\n    function run() { inner(); }\n    return run;\n  }\n  run() { real(); }\n}\n';
  expect(unfoldSymbol(source, 'getter.ts', 'A.run')).toContain('real()');
}, 120000);

test('a local function gives way to a method of a later class, and stays reachable through its owner', () => {
  const source = 'class A:\n    def up(self):\n        def run():\n            return inner()\n        return run\n\nclass B:\n    def run(self):\n        return real()\n';
  expect(unfoldSymbol(source, 'later.py', 'run')).toContain('real()');
  expect(unfoldSymbol(source, 'later.py', 'A.run')).toContain('inner()');
}, 120000);
