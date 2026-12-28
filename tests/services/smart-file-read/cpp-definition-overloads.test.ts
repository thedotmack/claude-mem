import { expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

const source = [
  'namespace api {',
  'int score(int value) { return value + 1; }',
  'double score(double value) { return value * 2; }',
  'struct Box {',
  '  int get() { return 3; }',
  '  int get() const { return 4; }',
  '  int ref() & { return 7; }',
  '  int ref() && { return 8; }',
  '};',
  'int single(int value) { return value; }',
  '}',
  'int Box::size(int count) { return count + 5; }',
  'int Box::size(double count) { return count + 6; }',
].join('\n');

test('C++ overloaded definitions retain native parameters and method qualifiers', () => {
  const file = parseFile(source, 'score.cpp');
  expect(file.symbols.map(symbol => symbol.name)).toEqual(['api', 'Box::size(int count)', 'Box::size(double count)']);
  const api = file.symbols[0];
  expect(api.children?.map(symbol => symbol.name)).toEqual(['score(int value)', 'score(double value)', 'Box', 'single']);
  expect(api.children?.find(symbol => symbol.name === 'Box')?.children?.map(symbol => symbol.name)).toEqual(['get()', 'get() const', 'ref() &', 'ref() &&']);
}, 120000);

test('every overloaded definition unfolds to its own body while bare aliases remain usable', () => {
  for (const [name, body] of [
    ['api.score(int value)', 'return value + 1;'],
    ['api.score(double value)', 'return value * 2;'],
    ['api.Box.get()', 'return 3;'],
    ['api.Box.get() const', 'return 4;'],
    ['api.Box.ref() &', 'return 7;'],
    ['api.Box.ref() &&', 'return 8;'],
    ['Box::size(int count)', 'return count + 5;'],
    ['Box::size(double count)', 'return count + 6;'],
  ]) {
    expect(unfoldSymbol(source, 'score.cpp', name)).toContain(body);
  }
  expect(unfoldSymbol(source, 'score.cpp', 'api.score')).toContain('return value + 1;');
  expect(unfoldSymbol(source, 'score.cpp', 'api.single')).toContain('return value;');
}, 120000);

test('C++ definition search results independently select the matching implementation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'cm-cpp-overloads-'));
  try {
    writeFileSync(join(directory, 'score.cpp'), source);
    const hits = (await searchCodebase(directory, 'score')).matchingSymbols;
    expect(hits.map(hit => hit.symbolName)).toEqual(['api.score(int value)', 'api.score(double value)']);
    expect(new Set(hits.map(hit => unfoldSymbol(source, 'score.cpp', hit.symbolName))).size).toBe(2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 120000);

test('matching prototypes do not hide overload bodies or change single-definition identities', () => {
  const declarations = [
    'int score(int value);',
    'double score(double value);',
    'int score(int value) { return value + 1; }',
    'double score(double value) { return value * 2; }',
    'int single(int value);',
    'int single(int value) { return value + 3; }',
  ].join('\n');
  expect(parseFile(declarations, 'score.cpp').symbols.map(symbol => symbol.name)).toEqual([
    'score(int value)', 'score(double value)', 'definition score(int value)', 'definition score(double value)',
    'single(int value)', 'single',
  ]);
  const prototype = unfoldSymbol(declarations, 'score.cpp', 'score(int value)');
  expect(prototype).toContain('int score(int value);');
  expect(prototype).not.toContain('return value + 1;');
  expect(unfoldSymbol(declarations, 'score.cpp', 'definition score(double value)')).toContain('return value * 2;');
  expect(unfoldSymbol(declarations, 'score.cpp', 'score')).toContain('return value + 1;');
  expect(unfoldSymbol(declarations, 'score.cpp', 'single')).toContain('return value + 3;');
}, 120000);
