import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import type { CodeSymbol } from '../../../src/services/smart-file-read/parser.js';

const tree = (symbols: CodeSymbol[] = []): unknown[] =>
  symbols.map(symbol => symbol.children?.length ? [symbol.name, tree(symbol.children)] : symbol.name);

const cases = [
  {
    file: 'Helpers.kt',
    source: 'val limit = 3\nval add = { a: Int, b: Int ->\n  a + b\n}\nprivate val twice = fun(x: Int): Int { return x * 2 }\nval cached by lazy { 1 }\nobject Hooks {\n  val onStart: () -> Unit = { start() }\n}\nfun run() { val local = { 1 } }',
    names: ['add', 'twice', ['Hooks', ['onStart']], 'run'],
    signature: 'val add =',
    body: 'a + b',
  },
  {
    file: 'Helpers.scala',
    source: 'val limit = 3\nval add = (a: Int, b: Int) => {\n  a + b\n}\nobject Hooks {\n  private val onStart = (n: Int) => n * 2\n  val size = 1\n}\ndef run() = { val local = (a: Int) => a; local(1) }',
    names: ['add', ['Hooks', ['onStart']], 'run'],
    signature: 'val add =',
    body: 'a + b',
  },
  {
    file: 'helpers.rb',
    source: 'LIMIT = 3\nADD = ->(a, b) do\n  a + b\nend\nTWICE = lambda { |a| a * 2 }\nclass Hooks\n  ON_START = proc { start }\n  NAMES = LIST.map { |x| x }\nend\ndef run; local = -> { 1 }; end',
    names: ['ADD', 'TWICE', ['Hooks', ['ON_START']], 'run'],
    signature: 'ADD = ->(a, b)',
    body: 'a + b',
  },
  {
    file: 'Helpers.swift',
    source: 'let limit = 3\nlet add = { (a: Int, b: Int) -> Int in\n  a + b\n}\nclass Hooks {\n  var onStart: () -> Void = { start() }\n  let made = { 1 }()\n}\nfunc run() { let local = { 1 } }',
    names: ['add', ['Hooks', ['onStart']], 'run'],
    signature: 'let add =',
    body: 'a + b',
  },
];

for (const { file, source, names, signature, body } of cases) {
  test(`${file}: a constant that holds a function is part of the outline`, () => {
    const symbols = parseFile(source, file).symbols;
    expect(tree(symbols)).toEqual(names);
    expect(symbols[0].kind).toBe('function');
    expect(symbols[0].signature).toStartWith(signature);
    expect(symbols[0].signature).not.toContain(body);
    expect(unfoldSymbol(source, file, symbols[0].name)).toContain(body);
  }, 120000);
}

test('two Swift closures in one declaration are not listed twice', () => {
  const names = parseFile('let a = { 1 }, b = { 2 }\nlet c = {}', 'pair.swift').symbols.map(symbol => symbol.name);
  expect(names).toEqual(['c']);
}, 120000);
