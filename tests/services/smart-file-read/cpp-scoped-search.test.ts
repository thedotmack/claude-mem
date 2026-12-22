import { afterAll, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const source = `namespace Local {
int reset() { return 1; }
}
namespace Remote {
namespace Inner {
int reset() { return 2; }
struct Store {
  int reset() { return 3; }
};
}
}
namespace Separate { int reset(); }
int Separate::reset() { return 4; }
namespace Compact::Nested {
int reset() { return 5; }
}
`;
const root = mkdtempSync(join(tmpdir(), 'cm-cpp-scoped-search-'));
writeFileSync(join(root, 'stores.cpp'), source);
afterAll(() => rmSync(root, { recursive: true, force: true }));

for (const [query, identity, body] of [
  ['Local::reset', 'Local.reset', 'return 1'],
  ['Remote::Inner::reset', 'Remote.Inner.reset', 'return 2'],
  ['Remote::Inner::Store::reset', 'Remote.Inner.Store.reset', 'return 3'],
  ['::Remote::Inner::reset', 'Remote.Inner.reset', 'return 2'],
  ['Remote::Inner::res', 'Remote.Inner.reset', 'return 2'],
  ['Compact::Nested::reset', 'Compact::Nested.reset', 'return 5'],
]) {
  test(`finds ${query} within a one-result budget`, async () => {
    const result = await searchCodebase(root, query, { maxResults: 1 });
    expect(result.matchingSymbols.map(symbol => symbol.symbolName)).toEqual([identity]);
    expect(unfoldSymbol(source, 'stores.cpp', result.matchingSymbols[0].symbolName)).toContain(body);
  }, 120000);
}

test('keeps existing bare, dotted and out-of-line C++ queries', async () => {
  for (const [query, identity] of [
    ['reset', 'Local.reset'],
    ['Remote.Inner.reset', 'Remote.Inner.reset'],
    ['Separate::reset', 'Separate::reset'],
  ]) {
    const result = await searchCodebase(root, query, { maxResults: 1 });
    expect(result.matchingSymbols.map(symbol => symbol.symbolName)).toEqual([identity]);
  }
}, 120000);

test('does not split C++ scope separators for other languages', async () => {
  const otherRoot = mkdtempSync(join(tmpdir(), 'cm-non-cpp-scoped-search-'));
  try {
    writeFileSync(join(otherRoot, 'plain.js'), 'function Local() {}\nfunction reset() {}\n');
    const result = await searchCodebase(otherRoot, 'Local::reset');
    expect(result.totalSymbolsFound).toBe(2);
    expect(result.matchingSymbols).toEqual([]);
  } finally { rmSync(otherRoot, { recursive: true, force: true }); }
}, 120000);

test('an empty C++ name query retains only existing literal signature matches', async () => {
  const result = await searchCodebase(root, '::');
  expect(result.matchingSymbols.map(symbol => symbol.symbolName)).toEqual(['Separate::reset']);
}, 120000);
