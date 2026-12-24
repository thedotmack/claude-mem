import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const cases = [
  {
    file: 'handler.go',
    source: 'package a\n\nvar limit = 3\n\nvar handle = func(x int) int {\n\treturn x\n}\n\nvar (\n\tclean Hook = func() {}\n\tsize = 1\n)\n\nfunc run() { local := func() {}; local() }',
    names: ['handle', 'clean', 'run'],
    signature: 'var handle = func(x int) int',
    body: 'return x',
  },
  {
    file: 'helpers.php',
    source: '<?php\n$limit = 3;\n$add = function (int $a) use ($limit): int {\n    return $a + $limit;\n};\n$twice = fn ($a) => $a * 2;\nfunction run() { $local = fn () => 1; return $local; }',
    names: ['$add', '$twice', 'run'],
    signature: '$add = function (int $a) use ($limit): int',
    body: 'return $a + $limit;',
  },
  {
    file: 'helpers.cpp',
    source: 'const int limit = 3;\nauto add = [](int a, int b) -> int {\n  return a + b;\n};\nnamespace util {\nstatic const auto twice = [](int a) { return a * 2; };\n}\nint run() { auto local = []() { return 1; }; return local(); }',
    names: ['add', 'util', 'twice', 'run'],
    signature: 'auto add = [](int a, int b) -> int',
    body: 'return a + b;',
  },
  {
    file: 'helpers.py',
    source: 'limit = 3\nadd = lambda a, b: a + b\ntwice: Fn = lambda a: a * 2\ndef run():\n    local = lambda: 1\n    return local()',
    names: ['add', 'twice', 'run'],
    signature: 'add = lambda a, b',
    body: 'a + b',
  },
];

for (const { file, source, names, signature, body } of cases) {
  test(`${file}: a function assigned to a top-level variable is part of the outline`, () => {
    const symbols = parseFile(source, file).symbols;
    expect(symbols.flatMap(symbol => [symbol, ...(symbol.children ?? [])]).map(symbol => symbol.name)).toEqual(names);
    expect(symbols[0].kind).toBe('function');
    expect(symbols[0].signature).toBe(signature);
    expect(unfoldSymbol(source, file, names[0])).toContain(body);
  }, 120000);
}
